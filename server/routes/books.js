const express = require('express');
const router = express.Router();
const { db } = require('../database/init');
const thumbnailGenerator = require('../services/thumbnailGeneratorPdf2pic');

/**
 * Columns returned by the book listing. Deliberately not b.* — manual_metadata
 * holds the raw PDF info blob and accounted for 2.8MB of a 3.3MB response
 * despite nothing in the UI reading it, and ocr_text is unbounded. Both are
 * still available from GET /api/books/:id.
 */
const LIST_COLUMNS = [
  'b.id', 'b.title', 'b.author', 'b.language', 'b.file_path', 'b.file_size',
  'b.page_count', 'b.pdf_type', 'b.ocr_confidence', 'b.needs_review',
  'b.date_added', 'b.last_modified', 'b.last_opened', 'b.thumbnail_path',
  'b.publication_year', 'b.isbn', 'b.publisher', 'b.edition', 'b.description',
  'b.categories', 'b.average_rating', 'b.thumbnail_url', 'b.metadata_source',
  'b.ocr_status', 'b.is_adult', 'b.kind', 'b.series'
].join(', ');
const metadataEnricher = require('../services/bookMetadataEnricher');
const { removeBooks, removeBook } = require('../services/bookRemoval');
const { groupMagazines, issueDate } = require('../services/magazines');
const fs = require('fs');
const path = require('path');

/**
 * Attach what a card needs beyond the row itself: the cover URL, tags and
 * reading progress, each fetched in one query for the whole page. Every
 * endpoint that returns books for the grid goes through this — the
 * collection view used to return bare rows, so shelves showed no covers.
 */
function decorateBooks(books) {
  const bookIds = books.map(b => b.id);
  const placeholders = bookIds.map(() => '?').join(',');

  // Group tags by book_id
  const tagsByBook = {};
  if (bookIds.length > 0) {
    const allTags = db.prepare(`
      SELECT bt.book_id, t.name
      FROM book_tags bt
      INNER JOIN tags t ON bt.tag_id = t.id
      WHERE bt.book_id IN (${placeholders})
    `).all(...bookIds);

    allTags.forEach(({ book_id, name }) => {
      if (!tagsByBook[book_id]) {
        tagsByBook[book_id] = [];
      }
      tagsByBook[book_id].push(name);
    });
  }

  // Reading progress in the same round trip. Each card used to fetch its own
  // progress, so rendering a page of the library fired one request per book.
  let progressByBook = {};
  if (bookIds.length > 0) {
    const rows = db.prepare(`
      SELECT book_id, current_page, total_pages, percentage, last_read,
             started_reading, finished_reading, reading_time_minutes
      FROM reading_progress
      WHERE book_id IN (${placeholders})
    `).all(...bookIds);

    progressByBook = Object.fromEntries(rows.map(row => [row.book_id, row]));
  }

  // Whether the text has been extracted decides what the book can do:
  // summaries, questions and page search all need it. The card shows the
  // gap so nobody wonders why those are empty.
  let pagesByBook = {};
  if (bookIds.length > 0) {
    const rows = db.prepare(`
      SELECT book_id, COUNT(*) AS pages
      FROM book_pages
      WHERE book_id IN (${placeholders})
      GROUP BY book_id
    `).all(...bookIds);
    pagesByBook = Object.fromEntries(rows.map(row => [row.book_id, row.pages]));
  }

  // Magazine issues carry the folder they are shown in and when they came
  // out. The folder depends on every other issue (editions of one magazine
  // share it), so it is worked out over the whole section: a thousand rows.
  let magazineOf = null;
  if (books.some(book => book.kind === 'magazine')) {
    magazineOf = groupMagazines(
      db.prepare("SELECT id, series, file_path, title FROM books WHERE kind = 'magazine'").all()
    );
  }

  books.forEach(book => {
    if (magazineOf && book.kind === 'magazine') {
      const folder = magazineOf.get(book.id);
      const issued = issueDate(book);
      book.magazine = folder?.name || book.series || 'Magazine';
      book.magazine_key = folder?.key || '';
      book.issue_sort = issued.sort;
      book.issue_number = issued.issue;
      book.issue_label = issued.label;
      book.issue_year = issued.year;
      book.issue_estimated = issued.estimated;
    }
    if (book.thumbnail_path) {
      book.thumbnail_url = `http://localhost:3001${book.thumbnail_path}`;
    }
    book.tags = tagsByBook[book.id] || [];
    book.indexed_pages = pagesByBook[book.id] || 0;
    book.readingProgress = progressByBook[book.id] || {
      book_id: book.id,
      current_page: 0,
      total_pages: book.page_count || 0,
      percentage: 0,
      reading_time_minutes: 0,
      last_read: null,
      started_reading: null,
      finished_reading: null
    };
  });

  return books;
}

// IMPORTANT: Bulk routes must come BEFORE /:id routes to avoid route matching issues

// Bulk operations

// Bulk add tags to multiple books
router.post('/bulk/tags', (req, res) => {
  try {
    const { bookIds, tags } = req.body;

    if (!bookIds || !Array.isArray(bookIds) || bookIds.length === 0) {
      return res.status(400).json({ error: 'Book IDs are required' });
    }

    if (!tags || !Array.isArray(tags) || tags.length === 0) {
      return res.status(400).json({ error: 'Tags are required' });
    }

    // Start a transaction for better performance
    const transaction = db.transaction(() => {
      for (const tagName of tags) {
        // First ensure tag exists
        let tagRecord = db.prepare('SELECT * FROM tags WHERE name = ?').get(tagName);

        if (!tagRecord) {
          const result = db.prepare('INSERT INTO tags (name) VALUES (?)').run(tagName);
          tagRecord = { id: result.lastInsertRowid, name: tagName };
        }

        // Add tag to each book
        for (const bookId of bookIds) {
          try {
            db.prepare('INSERT INTO book_tags (book_id, tag_id) VALUES (?, ?)').run(bookId, tagRecord.id);
          } catch (err) {
            // Ignore duplicate entries
            if (!err.message.includes('UNIQUE constraint failed')) {
              throw err;
            }
          }
        }
      }
    });

    transaction();

    res.json({
      message: `Successfully added ${tags.length} tag(s) to ${bookIds.length} book(s)`,
      bookIds,
      tags
    });
  } catch (error) {
    console.error('Error bulk adding tags:', error);
    res.status(500).json({ error: 'Failed to add tags' });
  }
});

// Bulk remove tags from multiple books
router.delete('/bulk/tags', (req, res) => {
  try {
    const { bookIds, tagIds } = req.body;

    if (!bookIds || !Array.isArray(bookIds) || bookIds.length === 0) {
      return res.status(400).json({ error: 'Book IDs are required' });
    }

    let query = 'DELETE FROM book_tags WHERE book_id IN (' + bookIds.map(() => '?').join(',') + ')';
    const params = [...bookIds];

    if (tagIds && Array.isArray(tagIds) && tagIds.length > 0) {
      query += ' AND tag_id IN (' + tagIds.map(() => '?').join(',') + ')';
      params.push(...tagIds);
    }

    const result = db.prepare(query).run(...params);

    res.json({
      message: `Removed tags from ${bookIds.length} book(s)`,
      removed: result.changes
    });
  } catch (error) {
    console.error('Error bulk removing tags:', error);
    res.status(500).json({ error: 'Failed to remove tags' });
  }
});

// Bulk delete books
router.delete('/bulk/delete', async (req, res) => {
  try {
    const { bookIds } = req.body;

    if (!bookIds || !Array.isArray(bookIds) || bookIds.length === 0) {
      return res.status(400).json({ error: 'Book IDs are required' });
    }

    const results = await removeBooks(bookIds);
    const deleted = results.filter((r) => r.removed).length;
    const failed = results.filter((r) => !r.removed);

    res.json({
      message: `Deleted ${deleted} book(s); files moved to the Trash` +
        (failed.length ? `; ${failed.length} could not be removed` : ''),
      deleted,
      failed
    });
  } catch (error) {
    console.error('Error bulk deleting books:', error);
    res.status(500).json({ error: 'Failed to delete books' });
  }
});

// Bulk update metadata
router.put('/bulk/update', (req, res) => {
  try {
    const { bookIds, updates } = req.body;

    if (!bookIds || !Array.isArray(bookIds) || bookIds.length === 0) {
      return res.status(400).json({ error: 'Book IDs are required' });
    }

    if (!updates || Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'Updates are required' });
    }

    // Build dynamic update query
    const allowedFields = ['author', 'language'];
    const updateFields = [];
    const params = [];

    for (const [field, value] of Object.entries(updates)) {
      if (allowedFields.includes(field) && value !== undefined) {
        updateFields.push(`${field} = ?`);
        params.push(value);
      }
    }

    if (updateFields.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update' });
    }

    // Execute update for each book
    const transaction = db.transaction(() => {
      const query = `UPDATE books SET ${updateFields.join(', ')}, last_modified = CURRENT_TIMESTAMP WHERE id = ?`;
      const stmt = db.prepare(query);

      for (const bookId of bookIds) {
        stmt.run(...params, bookId);
      }
    });

    transaction();

    res.json({
      message: `Successfully updated ${bookIds.length} book(s)`,
      bookIds,
      updates
    });
  } catch (error) {
    console.error('Error bulk updating books:', error);
    res.status(500).json({ error: 'Failed to update books' });
  }
});

// Individual book routes

// Get all books with pagination and filtering
router.get('/', (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const offset = (page - 1) * limit;

    // Filter parameters
    const search = req.query.search || '';
    const tags = req.query.tags ? req.query.tags.split(',') : [];
    const author = req.query.author || '';
    const fileType = req.query.fileType || '';
    const language = req.query.language || '';
    // Books or magazines; both when absent. A series is one magazine's issues.
    const kind = ['book', 'magazine'].includes(req.query.kind) ? req.query.kind : '';
    const series = req.query.series || '';
    const sortBy = req.query.sortBy || 'date_added';
    const sortOrder = req.query.sortOrder?.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';

    let query = `SELECT DISTINCT ${LIST_COLUMNS} FROM books b WHERE 1=1`;
    const params = [];

    // Search filter
    if (search) {
      query += ' AND (b.title LIKE ? OR b.author LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }

    // Author filter
    if (author) {
      query += ' AND b.author = ?';
      params.push(author);
    }

    // File type filter
    if (fileType) {
      query += ' AND LOWER(SUBSTR(b.file_path, -LENGTH(?))) = LOWER(?)';
      params.push(`.${fileType}`, `.${fileType}`);
    }

    // Language filter
    if (language) {
      query += ' AND b.language = ?';
      params.push(language);
    }

    if (kind) {
      query += ' AND b.kind = ?';
      params.push(kind);
    }

    if (series) {
      query += ' AND b.series = ?';
      params.push(series);
    }

    // Tags filter (if we have tags in the query)
    if (tags.length > 0) {
      query = `SELECT DISTINCT ${LIST_COLUMNS} FROM books b
               INNER JOIN book_tags bt ON b.id = bt.book_id
               INNER JOIN tags t ON bt.tag_id = t.id
               WHERE 1=1`;

      if (search) {
        query += ' AND (b.title LIKE ? OR b.author LIKE ?)';
      }
      if (author) {
        query += ' AND b.author = ?';
      }
      if (fileType) {
        query += ' AND LOWER(SUBSTR(b.file_path, -LENGTH(?))) = LOWER(?)';
      }
      if (language) {
        query += ' AND b.language = ?';
      }
      if (kind) {
        query += ' AND b.kind = ?';
      }
      if (series) {
        query += ' AND b.series = ?';
      }

      query += ' AND t.name IN (' + tags.map(() => '?').join(',') + ')';
      query += ' GROUP BY b.id HAVING COUNT(DISTINCT t.name) = ?';
      params.push(...tags, tags.length);
    }

    // Sorting
    const validSortColumns = ['title', 'author', 'date_added', 'file_size'];
    const sortColumn = validSortColumns.includes(sortBy) ? sortBy : 'date_added';
    query += ` ORDER BY b.${sortColumn} ${sortOrder} LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const books = db.prepare(query).all(...params);

    decorateBooks(books);

    // Get total count for pagination
    let countQuery = 'SELECT COUNT(*) as total FROM books WHERE 1=1';
    const countParams = [];

    if (search) {
      countQuery += ' AND (title LIKE ? OR author LIKE ?)';
      countParams.push(`%${search}%`, `%${search}%`);
    }

    if (language) {
      countQuery += ' AND language = ?';
      countParams.push(language);
    }

    if (kind) {
      countQuery += ' AND kind = ?';
      countParams.push(kind);
    }

    if (series) {
      countQuery += ' AND series = ?';
      countParams.push(series);
    }

    const { total } = db.prepare(countQuery).get(...countParams);

    res.json({
      books,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Error fetching books:', error);
    res.status(500).json({ error: 'Failed to fetch books' });
  }
});

/** How many books and how many magazines, for the sidebar. */
router.get('/sections', (req, res) => {
  try {
    const counts = Object.fromEntries(
      db.prepare('SELECT kind, COUNT(*) AS n FROM books GROUP BY kind').all().map((r) => [r.kind, r.n])
    );
    res.json({ book: counts.book || 0, magazine: counts.magazine || 0 });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', (req, res) => {
  try {
    const book = db.prepare('SELECT * FROM books WHERE id = ?').get(req.params.id);

    if (!book) {
      return res.status(404).json({ error: 'Book not found' });
    }

    // Get tags
    const tags = db.prepare(`
      SELECT t.* FROM tags t
      JOIN book_tags bt ON t.id = bt.tag_id
      WHERE bt.book_id = ?
    `).all(req.params.id);

    // Get categories
    const categories = db.prepare(`
      SELECT c.* FROM categories c
      JOIN book_categories bc ON c.id = bc.category_id
      WHERE bc.book_id = ?
    `).all(req.params.id);

    res.json({ ...book, tags, categories });
  } catch (error) {
    console.error('Error fetching book:', error);
    res.status(500).json({ error: 'Failed to fetch book' });
  }
});

// Add new book manually
router.post('/', (req, res) => {
  try {
    const { title, author, language, file_path, publication_year, isbn, publisher, edition, description, tags = [], categories = [] } = req.body;

    if (!file_path) {
      return res.status(400).json({ error: 'File path is required' });
    }

    const result = db.prepare(`
      INSERT INTO books (title, author, language, file_path, publication_year, isbn, publisher, edition, description, manual_metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(title, author, language, file_path, publication_year, isbn, publisher, edition, description, JSON.stringify(req.body));

    const bookId = result.lastInsertRowid;

    // Add tags
    if (tags.length > 0) {
      const insertTag = db.prepare('INSERT INTO book_tags (book_id, tag_id) VALUES (?, ?)');
      tags.forEach(tagId => {
        insertTag.run(bookId, tagId);
      });
    }

    // Add categories
    if (categories.length > 0) {
      const insertCategory = db.prepare('INSERT INTO book_categories (book_id, category_id) VALUES (?, ?)');
      categories.forEach(categoryId => {
        insertCategory.run(bookId, categoryId);
      });
    }

    res.status(201).json({ id: bookId, message: 'Book added successfully' });
  } catch (error) {
    console.error('Error adding book:', error);
    res.status(500).json({ error: 'Failed to add book' });
  }
});

// Update book metadata
router.put('/:id', (req, res) => {
  try {
    const { title, author, language, publication_year, isbn, publisher, edition, description, tags, categories, thumbnail_path, is_adult } = req.body;
    const bookId = Number(req.params.id);

    const exists = db.prepare('SELECT 1 FROM books WHERE id = ?').get(bookId);
    if (!exists) return res.status(404).json({ error: 'Book not found' });

    // Build UPDATE query dynamically to only update provided fields
    const updateFields = [];
    const values = [];

    if (title !== undefined) { updateFields.push('title = ?'); values.push(title); }
    if (author !== undefined) { updateFields.push('author = ?'); values.push(author); }
    if (language !== undefined) { updateFields.push('language = ?'); values.push(language); }
    if (publication_year !== undefined) { updateFields.push('publication_year = ?'); values.push(publication_year); }
    if (isbn !== undefined) { updateFields.push('isbn = ?'); values.push(isbn); }
    if (publisher !== undefined) { updateFields.push('publisher = ?'); values.push(publisher); }
    if (edition !== undefined) { updateFields.push('edition = ?'); values.push(edition); }
    if (description !== undefined) { updateFields.push('description = ?'); values.push(description); }
    if (thumbnail_path !== undefined) { updateFields.push('thumbnail_path = ?'); values.push(thumbnail_path); }
    if (is_adult !== undefined) { updateFields.push('is_adult = ?'); values.push(is_adult); }

    /**
     * Tags arrive as names, because that is how every other endpoint here
     * reports them — the listing has always served `tags: ["python"]`, so a
     * client that edits a book and sends it back naturally returns names. This
     * route used to treat them as row ids and insert them straight into
     * book_tags, which fails the foreign key. Numeric ids are still accepted,
     * since older callers may send those.
     */
    const resolveTagIds = (input) => {
      const findByName = db.prepare('SELECT id FROM tags WHERE name = ?');
      const findById = db.prepare('SELECT id FROM tags WHERE id = ?');
      const insertTag = db.prepare('INSERT INTO tags (name) VALUES (?)');

      const ids = [];
      for (const entry of input) {
        const value = typeof entry === 'object' && entry !== null ? (entry.id ?? entry.name) : entry;
        if (value === null || value === undefined || value === '') continue;

        if (typeof value === 'number' || /^\d+$/.test(String(value))) {
          const row = findById.get(Number(value));
          if (row) ids.push(row.id);
          continue;
        }

        const name = String(value).trim();
        if (!name) continue;

        const existing = findByName.get(name);
        ids.push(existing ? existing.id : insertTag.run(name).lastInsertRowid);
      }

      return [...new Set(ids)];
    };

    const resolveCategoryIds = (input) => {
      const findById = db.prepare('SELECT id FROM categories WHERE id = ?');
      const findByName = db.prepare('SELECT id FROM categories WHERE name = ?');

      const ids = [];
      for (const entry of input) {
        const value = typeof entry === 'object' && entry !== null ? (entry.id ?? entry.name) : entry;
        if (value === null || value === undefined || value === '') continue;

        const row = (typeof value === 'number' || /^\d+$/.test(String(value)))
          ? findById.get(Number(value))
          : findByName.get(String(value).trim());

        if (row) ids.push(row.id);
      }

      return [...new Set(ids)];
    };

    /**
     * One transaction. Previously the metadata update ran, then the tag
     * replacement deleted the book's tags and threw on the insert — leaving
     * the book half-updated with every tag gone, while the caller was told the
     * save had failed.
     */
    const save = db.transaction(() => {
      if (updateFields.length > 0) {
        updateFields.push('last_modified = CURRENT_TIMESTAMP');
        db.prepare(`UPDATE books SET ${updateFields.join(', ')} WHERE id = ?`)
          .run(...values, bookId);
      }

      if (Array.isArray(tags)) {
        const ids = resolveTagIds(tags);
        db.prepare('DELETE FROM book_tags WHERE book_id = ?').run(bookId);
        const link = db.prepare('INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)');
        for (const tagId of ids) link.run(bookId, tagId);
      }

      if (Array.isArray(categories)) {
        const ids = resolveCategoryIds(categories);
        db.prepare('DELETE FROM book_categories WHERE book_id = ?').run(bookId);
        const link = db.prepare('INSERT OR IGNORE INTO book_categories (book_id, category_id) VALUES (?, ?)');
        for (const categoryId of ids) link.run(bookId, categoryId);
      }
    });

    save();

    // Return the updated book with its tags, so the client does not have to
    // re-fetch to see what it just saved.
    const updatedBook = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId);
    updatedBook.tags = db.prepare(`
      SELECT t.name FROM tags t
      JOIN book_tags bt ON bt.tag_id = t.id
      WHERE bt.book_id = ?
    `).all(bookId).map((r) => r.name);

    res.json(updatedBook);
  } catch (error) {
    console.error('Error updating book:', error);
    res.status(500).json({ error: 'Failed to update book' });
  }
});

// Update book's page offset
router.put('/:id/page-offset', (req, res) => {
  try {
    const bookId = parseInt(req.params.id);
    const { pageOffset } = req.body;

    const result = db.prepare('UPDATE books SET page_offset = ? WHERE id = ?').run(pageOffset, bookId);

    if (result.changes === 0) {
      return res.status(404).json({ error: 'Book not found' });
    }

    res.json({ success: true, pageOffset });
  } catch (error) {
    console.error('Error updating page offset:', error);
    res.status(500).json({ error: 'Failed to update page offset' });
  }
});

// Delete book
router.delete('/:id', async (req, res) => {
  try {
    const result = await removeBook(req.params.id);

    if (!result.removed) {
      return res.status(404).json({ error: result.error || 'Book not found' });
    }

    res.json({ message: 'Book deleted; file moved to the Trash', trashed: result.trashed });
  } catch (error) {
    console.error('Error deleting book:', error);
    res.status(500).json({ error: 'Failed to delete book' });
  }
});

// Get collections for a book
router.get('/:id/collections', (req, res) => {
  const { id } = req.params;

  try {
    const collections = db.prepare(`
      SELECT c.id, c.name, c.icon, c.color
      FROM collections c
      JOIN book_collections cb ON c.id = cb.collection_id
      WHERE cb.book_id = ?
      ORDER BY c.name
    `).all(id);

    res.json({ collections });
  } catch (error) {
    console.error('Error fetching book collections:', error);
    res.status(500).json({ error: 'Failed to fetch book collections' });
  }
});

// Get tags for a book
router.get('/:id/tags', (req, res) => {
  try {
    const tags = db.prepare(`
      SELECT t.id, t.name, t.color FROM tags t
      JOIN book_tags bt ON t.id = bt.tag_id
      WHERE bt.book_id = ?
    `).all(req.params.id);

    res.json({ tags });
  } catch (error) {
    console.error('Error fetching book tags:', error);
    res.status(500).json({ error: 'Failed to fetch tags' });
  }
});

// Add tag to book
router.post('/:id/tags', (req, res) => {
  try {
    const { tag } = req.body;

    if (!tag) {
      return res.status(400).json({ error: 'Tag name is required' });
    }

    // First try to find existing tag
    let tagRecord = db.prepare('SELECT * FROM tags WHERE name = ?').get(tag);

    // If tag doesn't exist, create it
    if (!tagRecord) {
      const result = db.prepare('INSERT INTO tags (name) VALUES (?)').run(tag);
      tagRecord = { id: result.lastInsertRowid, name: tag };
    }

    // Add tag to book (ignore if already exists)
    try {
      db.prepare('INSERT INTO book_tags (book_id, tag_id) VALUES (?, ?)').run(req.params.id, tagRecord.id);
    } catch (err) {
      // Tag already exists for this book, that's okay
      if (!err.message.includes('UNIQUE constraint failed')) {
        throw err;
      }
    }

    res.json({ message: 'Tag added successfully', tag: tagRecord });
  } catch (error) {
    console.error('Error adding tag:', error);
    res.status(500).json({ error: 'Failed to add tag' });
  }
});

// Remove tag from book
router.delete('/:id/tags/:tagId', (req, res) => {
  try {
    const result = db.prepare('DELETE FROM book_tags WHERE book_id = ? AND tag_id = ?')
      .run(req.params.id, req.params.tagId);

    if (result.changes === 0) {
      return res.status(404).json({ error: 'Tag not found for this book' });
    }

    res.json({ message: 'Tag removed successfully' });
  } catch (error) {
    console.error('Error removing tag:', error);
    res.status(500).json({ error: 'Failed to remove tag' });
  }
});

// Generate thumbnail for a book
router.post('/:id/thumbnail', async (req, res) => {
  try {
    const book = db.prepare('SELECT id, file_path FROM books WHERE id = ?').get(req.params.id);

    if (!book) {
      return res.status(404).json({ error: 'Book not found' });
    }

    const result = await thumbnailGenerator.generateThumbnail(book.file_path, book.id);

    if (result.success) {
      // Update book record with thumbnail path
      db.prepare('UPDATE books SET thumbnail_path = ? WHERE id = ?')
        .run(result.thumbnail, book.id);

      res.json({
        message: 'Thumbnail generated successfully',
        thumbnail: result.thumbnail
      });
    } else {
      res.status(500).json({ error: 'Failed to generate thumbnail' });
    }
  } catch (error) {
    console.error('Error generating thumbnail:', error);
    res.status(500).json({ error: 'Failed to generate thumbnail' });
  }
});

// Generate thumbnails for all books
router.post('/thumbnails/batch', async (req, res) => {
  try {
    // Get books that don't have thumbnails yet
    // First check which books don't have actual thumbnail files
    const allBooks = db.prepare('SELECT id, file_path FROM books').all();
    const booksWithoutThumbnails = [];

    for (const book of allBooks) {
      const thumbnailPath = path.join(__dirname, '../../public/thumbnails', `book_${book.id}.jpg`);
      if (!fs.existsSync(thumbnailPath)) {
        booksWithoutThumbnails.push(book);
      }
    }

    // Process up to 50 books that don't have thumbnails
    const books = booksWithoutThumbnails.slice(0, 50);

    res.json({
      message: 'Thumbnail generation started',
      count: books.length
    });

    // Generate thumbnails in the background
    thumbnailGenerator.generateBatch(books, (progress) => {
      console.log(`Generating thumbnails: ${progress.current}/${progress.total}`);
    }).then(results => {
      // Update database with results
      results.forEach(result => {
        if (result.success && !result.skipped) {
          db.prepare('UPDATE books SET thumbnail_path = ? WHERE id = ?')
            .run(result.thumbnail, result.bookId);
        }
      });
      console.log('Batch thumbnail generation complete');
    });
  } catch (error) {
    console.error('Error in batch thumbnail generation:', error);
    res.status(500).json({ error: 'Failed to start thumbnail generation' });
  }
});

// Open PDF file
router.post('/:id/open', (req, res) => {
  try {
    const book = db.prepare('SELECT file_path FROM books WHERE id = ?').get(req.params.id);

    if (!book) {
      return res.status(404).json({ error: 'Book not found' });
    }

    // Update last opened timestamp
    db.prepare('UPDATE books SET last_opened = CURRENT_TIMESTAMP WHERE id = ?').run(req.params.id);

    // Use platform-specific command to open PDF
    const { exec } = require('child_process');
    const platform = process.platform;

    let command;
    if (platform === 'darwin') {
      // macOS
      command = `open "${book.file_path}"`;
    } else if (platform === 'win32') {
      // Windows
      command = `start "" "${book.file_path}"`;
    } else {
      // Linux
      command = `xdg-open "${book.file_path}"`;
    }

    exec(command, (error) => {
      if (error) {
        console.error('Error opening file:', error);
        return res.status(500).json({ error: 'Failed to open PDF file' });
      }
      res.json({ message: 'PDF opened successfully' });
    });
  } catch (error) {
    console.error('Error opening PDF:', error);
    res.status(500).json({ error: 'Failed to open PDF' });
  }
});

// Metadata enrichment endpoints

// Enrich single book metadata
router.post('/:id/enrich', async (req, res) => {
  try {
    const bookId = req.params.id;
    const { source, forceRefresh } = req.body;

    const enrichedBook = await metadataEnricher.enrichBook(bookId, {
      source,
      forceRefresh
    });

    if (enrichedBook) {
      res.json({
        success: true,
        book: enrichedBook,
        message: 'Metadata enriched successfully'
      });
    } else {
      res.json({
        success: false,
        message: 'No additional metadata found'
      });
    }
  } catch (error) {
    console.error('Metadata enrichment error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Bulk enrich metadata for multiple books
router.post('/bulk/enrich', async (req, res) => {
  try {
    const { bookIds, source } = req.body;

    if (!bookIds || !Array.isArray(bookIds) || bookIds.length === 0) {
      return res.status(400).json({ error: 'Book IDs are required' });
    }

    // Start enrichment in background and return immediately
    res.json({
      success: true,
      message: `Started enriching metadata for ${bookIds.length} books`
    });

    // Run enrichment asynchronously
    metadataEnricher.enrichMultipleBooks(bookIds, { source })
      .then(results => {
        console.log(`Metadata enrichment complete: ${results.success.length} succeeded, ${results.failed.length} failed`);
      })
      .catch(error => {
        console.error('Bulk metadata enrichment error:', error);
      });
  } catch (error) {
    console.error('Bulk enrichment error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

module.exports = router;
module.exports.decorateBooks = decorateBooks;