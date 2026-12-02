const fs = require('fs').promises;
const path = require('path');
const sharp = require('sharp');
const { fromPath } = require('pdf2pic');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

// Ghostscript can sit on a pathological PDF indefinitely, and the caller's
// batch waits on every promise in it.
const CONVERT_TIMEOUT_MS = Number(process.env.THUMBNAIL_TIMEOUT_MS) || 120000;

class ThumbnailGeneratorPdf2pic {
  constructor() {
    this.thumbnailsDir = path.join(process.cwd(), 'public', 'thumbnails');
    this.jobSequence = 0;
    this.initializeThumbnailsDir();
  }

  async initializeThumbnailsDir() {
    try {
      await fs.mkdir(this.thumbnailsDir, { recursive: true });
    } catch (error) {
      console.error('Error creating thumbnails directory:', error);
    }
  }

  /**
   * Generate thumbnail for a PDF using pdf2pic (requires Ghostscript)
   */
  async generateThumbnail(pdfPath, bookId) {
    try {
      // pdf2pic opens a ReadStream internally and its 'error' event has no
      // listener, so a missing file crashes the process instead of rejecting.
      // Check first rather than letting it get that far.
      try {
        await fs.access(pdfPath);
      } catch {
        console.error(`Skipping thumbnail for book ${bookId}: file not found at ${pdfPath}`);
        return { success: false, missing: true, error: 'File not found' };
      }

      console.log(`Generating PDF thumbnail for book ${bookId}...`);

      // The temp name must be unique per job, not per book. pdf2pic stats
      // its output file from inside a raw callback, so if two jobs for the
      // same book overlap — the watcher's processing and the periodic sweep,
      // or two server processes — the first to finish deletes the file and
      // the second's stat throws an uncaught exception that kills the server.
      const tempName = `temp_book_${bookId}_${process.pid}_${++this.jobSequence}`;

      // Configure pdf2pic
      const options = {
        density: 100,       // DPI for the conversion
        saveFilename: tempName,
        savePath: this.thumbnailsDir,
        format: 'png',
        width: 600,        // Larger initial size for better quality
        height: 800
      };

      const converter = fromPath(pdfPath, options);

      // Convert the first page to PNG
      const result = await this.withTimeout(converter(1), pdfPath);

      if (result && result.path) {
        // Now resize and convert to JPEG using sharp
        const tempPath = result.path;
        const thumbnailPath = path.join(this.thumbnailsDir, `book_${bookId}.jpg`);

        await sharp(tempPath)
          .resize(300, 400, {
            fit: 'contain',
            background: { r: 255, g: 255, b: 255, alpha: 1 }
          })
          .jpeg({ quality: 85 })
          .toFile(thumbnailPath);

        // Delete the temporary file
        try {
          await fs.unlink(tempPath);
        } catch (e) {
          // Ignore if temp file doesn't exist
        }

        const finalThumbnail = `/thumbnails/book_${bookId}.jpg`;
        console.log(`PDF thumbnail generated: ${finalThumbnail}`);

        return {
          success: true,
          thumbnail: finalThumbnail,
          thumbnailPath,
          path: thumbnailPath
        };
      } else {
        throw new Error('Failed to convert PDF page');
      }
    } catch (error) {
      console.error(`Error generating PDF thumbnail for book ${bookId}:`, error.message);

      // Ghostscript gives up on PDFs the system reads without complaint: ones
      // encrypted with an empty password ("This file requires a password"),
      // some damaged catalogues. Ask macOS before settling for a placeholder.
      const rendered = await this.renderWithSystem(pdfPath, bookId);
      if (rendered) return rendered;

      // Create a placeholder image on error
      try {
        const thumbnailPath = path.join(this.thumbnailsDir, `book_${bookId}.jpg`);

        await sharp(this.placeholderSvg(bookId))
          .jpeg({ quality: 85 })
          .toFile(thumbnailPath);

        return {
          success: true,
          thumbnail: `/thumbnails/book_${bookId}.jpg`,
          thumbnailPath,
          path: thumbnailPath,
          isPlaceholder: true
        };
      } catch (fallbackError) {
        console.error('Fallback thumbnail generation also failed:', fallbackError);
        return {
          success: false,
          error: error.message
        };
      }
    }
  }

  /**
   * The first page as macOS renders it (sips, which uses the same PDF engine
   * as Preview). Returns the usual result, or null if it cannot either.
   */
  async renderWithSystem(pdfPath, bookId) {
    if (process.platform !== 'darwin') return null;
    const tempPath = path.join(this.thumbnailsDir, `temp_sips_${bookId}_${process.pid}_${++this.jobSequence}.png`);
    try {
      await execFileAsync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '800', pdfPath, '--out', tempPath], {
        timeout: CONVERT_TIMEOUT_MS
      });
      const thumbnailPath = path.join(this.thumbnailsDir, `book_${bookId}.jpg`);
      await sharp(tempPath)
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .resize(300, 400, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
        .jpeg({ quality: 85 })
        .toFile(thumbnailPath);
      console.log(`PDF thumbnail generated by the system renderer: /thumbnails/book_${bookId}.jpg`);
      return {
        success: true,
        thumbnail: `/thumbnails/book_${bookId}.jpg`,
        thumbnailPath,
        path: thumbnailPath,
        renderer: 'sips'
      };
    } catch (error) {
      console.error(`System renderer also failed for book ${bookId}:`, String(error.stderr || error.message).trim().split('\n').pop());
      return null;
    } finally {
      await fs.unlink(tempPath).catch(() => {});
    }
  }

  /** The stand-in cover drawn when no renderer can open the file. */
  placeholderSvg(bookId) {
    const svg = `
          <svg width="300" height="400" xmlns="http://www.w3.org/2000/svg">
            <rect width="300" height="400" fill="#f5f5f5"/>
            <rect x="20" y="20" width="260" height="360" fill="#fff" stroke="#ddd" stroke-width="2"/>
            <text x="150" y="50" font-family="Arial, sans-serif" font-size="14" font-weight="bold" text-anchor="middle" fill="#333">PDF</text>
            <line x1="40" y1="80" x2="260" y2="80" stroke="#e0e0e0" stroke-width="1"/>
            <line x1="40" y1="110" x2="260" y2="110" stroke="#e0e0e0" stroke-width="1"/>
            <line x1="40" y1="140" x2="260" y2="140" stroke="#e0e0e0" stroke-width="1"/>
            <line x1="40" y1="170" x2="260" y2="170" stroke="#e0e0e0" stroke-width="1"/>
            <line x1="40" y1="200" x2="260" y2="200" stroke="#e0e0e0" stroke-width="1"/>
            <line x1="40" y1="230" x2="200" y2="230" stroke="#e0e0e0" stroke-width="1"/>
            <rect x="40" y="260" width="100" height="80" fill="#f0f0f0" stroke="#ddd" stroke-width="1"/>
            <text x="150" y="360" font-family="Arial, sans-serif" font-size="10" text-anchor="middle" fill="#999">Book ${bookId}</text>
          </svg>
        `;
    return Buffer.from(svg);
  }

  /**
   * Whether a book's cover on disk is the stand-in. A placeholder is recorded
   * like a real cover so a hopeless file is not retried on every sweep; this
   * is how a repair pass finds them again.
   */
  async isPlaceholder(bookId) {
    try {
      const onDisk = await fs.readFile(path.join(this.thumbnailsDir, `book_${bookId}.jpg`));
      if (onDisk.length > 8000) return false;
      const standIn = await sharp(this.placeholderSvg(bookId)).jpeg({ quality: 85 }).toBuffer();
      return onDisk.equals(standIn);
    } catch {
      return false;
    }
  }

  withTimeout(promise, pdfPath) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Ghostscript took longer than ${CONVERT_TIMEOUT_MS / 1000}s on ${path.basename(pdfPath)}`));
      }, CONVERT_TIMEOUT_MS);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  async thumbnailExists(bookId) {
    try {
      const thumbnailPath = path.join(this.thumbnailsDir, `book_${bookId}.jpg`);
      await fs.access(thumbnailPath);
      return true;
    } catch {
      return false;
    }
  }

  getThumbnailPath(bookId) {
    return `/thumbnails/book_${bookId}.jpg`;
  }

  async deleteThumbnail(bookId) {
    try {
      const thumbnailPath = path.join(this.thumbnailsDir, `book_${bookId}.jpg`);
      await fs.unlink(thumbnailPath);
      return true;
    } catch (error) {
      console.error(`Error deleting thumbnail for book ${bookId}:`, error);
      return false;
    }
  }

  async generateBatch(books, progressCallback) {
    const results = [];
    const total = books.length;

    for (let i = 0; i < total; i++) {
      const book = books[i];

      // Always regenerate thumbnails in batch mode
      // This ensures we get actual PDF thumbnails, not placeholders
      const result = await this.generateThumbnail(book.file_path, book.id);
      results.push({
        bookId: book.id,
        ...result
      });

      if (progressCallback) {
        progressCallback({
          current: i + 1,
          total,
          currentBook: book,
          result: results[results.length - 1]
        });
      }

      // Add a small delay to avoid overwhelming the system
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    return results;
  }
}

module.exports = new ThumbnailGeneratorPdf2pic();