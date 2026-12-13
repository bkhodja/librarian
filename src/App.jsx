import React, { useState, useEffect } from 'react';
import BookDetailModal from './components/BookDetailModal';
import BookCard from './components/BookCard';
import Combobox from './components/Combobox';
import StatusNote, { useStatus } from './components/StatusNote';
import BulkActionsModal from './components/BulkActionsModal';
import CollectionsSidebar from './components/CollectionsSidebar';
import FullTextSearch from './components/FullTextSearch';
import CrossBookCompare from './components/CrossBookCompare';
import LibraryChat from './components/LibraryChat';
import MagazineFolder, { compareIssues, foldersFrom } from './components/MagazineFolder';
import DeleteConfirmDialog, { describeItems } from './components/DeleteConfirmDialog';
import ReadingProgress from './components/ReadingProgress';
import ReadingStatsDashboard from './components/ReadingStatsDashboard';
import PDFViewer from './components/PDFViewer';
import EpubViewer from './components/EpubViewer';
import DuplicateManager from './components/DuplicateManager';
import PreferencesModal from './components/PreferencesModal';
import useDarkMode from './hooks/useDarkMode';

const PAGE_SIZE = 60;

// The whole library is fetched in one go because filtering, sorting and the
// filter dropdowns all work across the full set in the browser; a page of
// results would give wrong facets and a wrong sort order. The listing is
// lightweight (about 1KB per book) and only PAGE_SIZE cards are rendered at a
// time, so the cost is the transfer, not the DOM.
const LIBRARY_FETCH_LIMIT = 100000;

const SEEN_KEY = 'librarian:booksSeenAt';

const FILTER_INPUT =
  'h-7 rounded-md border border-hairline bg-surface px-2 text-xs text-ink placeholder:text-ink-muted transition-colors hover:border-ink-faint focus:border-accent focus:outline-none';

// Filter value for "no known year". Same idea as UNTAGGED below.
const NO_YEAR = '__no_year__';

// The year a book is filed under: for a magazine the year of the issue, read
// from its name, which says more than whatever the PDF claims.
const yearOf = (book) =>
  (book.kind === 'magazine' && book.issue_year) || book.publication_year || null;

// Filter value for "has no tags at all". Not a real tag — storing one would
// make the book tagged, and it would show up as a subject everywhere else.
const UNTAGGED = '__untagged__';

// Books added within this window are worth pointing out on the card.
const NEW_BOOK_DAYS = 3;

const startOfDay = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : new Date(date.getFullYear(), date.getMonth(), date.getDate());
};

/** "Today", "Yesterday", then a written date. */
function dayLabel(value) {
  const day = startOfDay(value);
  if (!day) return 'Date unknown';

  const today = startOfDay(new Date());
  const days = Math.round((today - day) / 86400000);

  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;

  return day.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric'
  });
}

function App() {
  const { isDark, toggleDarkMode } = useDarkMode();
  const [books, setBooks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBook, setSelectedBook] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Collections state
  const [selectedCollection, setSelectedCollection] = useState(null);
  // Books or magazines. The sidebar's views (all, recently added, currently
  // reading) apply within a section; a stored collection holds either.
  const [section, setSection] = useState('book');
  const loadTicket = React.useRef(0);
  const isStoredCollection = typeof selectedCollection === 'number';
  // One magazine's folder, open: every edition's issues, by the folder's key.
  const selectedMagazine = typeof selectedCollection === 'string' && selectedCollection.startsWith('magazine:')
    ? selectedCollection.slice('magazine:'.length)
    : null;
  const [collectionBooks, setCollectionBooks] = useState([]);

  // Multi-select states
  const [selectedBookIds, setSelectedBookIds] = useState(new Set());
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [isBulkActionsModalOpen, setIsBulkActionsModalOpen] = useState(false);

  // Full-text search state
  const [showFullTextSearch, setShowFullTextSearch] = useState(false);
  const [showCompare, setShowCompare] = useState(false);

  // Reading stats state
  const [showReadingStats, setShowReadingStats] = useState(false);

  // Library chat panel
  const [showLibraryChat, setShowLibraryChat] = useState(false);

  // A book the chat recommends may be outside the current filters, so it is
  // fetched when it is not in the grid.
  const openBookById = async (id) => {
    let book = books.find((b) => b.id === id);
    if (!book) {
      try {
        const response = await fetch(`/api/books/${id}`);
        if (!response.ok) return;
        book = await response.json();
      } catch {
        return;
      }
    }
    setSelectedBook(book);
    setIsModalOpen(true);
  };

  // PDF Viewer state
  const [pdfViewerOpen, setPdfViewerOpen] = useState(false);
  const [currentPdfBook, setCurrentPdfBook] = useState(null);

  // ePUB Viewer state
  const [epubViewerOpen, setEpubViewerOpen] = useState(false);
  const [currentEpubBook, setCurrentEpubBook] = useState(null);

  const [collectionsRefreshKey, setCollectionsRefreshKey] = useState(0);

  // Preferences modal state
  const [isPreferencesOpen, setIsPreferencesOpen] = useState(false);

  // Number of cards actually rendered. Mounting the whole library at once
  // meant hundreds of cards and images before anything appeared; render a
  // screenful and extend as the sentinel below the grid scrolls into view.
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [totalBooks, setTotalBooks] = useState(0);
  const appStatus = useStatus();

  // Constraints an interpreted question adds that the filter bar has no
  // control for. Kept separate so the visible controls still say what they
  // say, and one "clear" puts everything back.
  const [askConstraints, setAskConstraints] = useState(null);
  const [asking, setAsking] = useState(false);

  // When the library was last looked at, so "Recently Added" can say how many
  // books have arrived since. Per-viewer and cosmetic, so localStorage rather
  // than a column on the database.
  const [booksSeenAt, setBooksSeenAt] = useState(() => {
    try {
      return localStorage.getItem(SEEN_KEY) || null;
    } catch {
      return null;
    }
  });
  const loadMoreRef = React.useRef(null);

  // User preferences state
  const [userPreferences, setUserPreferences] = useState({
    hide_adult_content: false,
    default_view_mode: 'grid',
    default_sort_by: 'date_added',
    default_sort_order: 'desc',
    books_per_page: 50
  });

  // Advanced filtering states
  const [selectedTag, setSelectedTag] = useState('');
  const [selectedAuthor, setSelectedAuthor] = useState('');
  const [selectedFileType, setSelectedFileType] = useState('');
  const [selectedLanguage, setSelectedLanguage] = useState('');
  const [selectedYear, setSelectedYear] = useState('');
  const [sortBy, setSortBy] = useState('title'); // title, date_added, file_size
  const [sortOrder, setSortOrder] = useState('asc'); // asc, desc

  // Calculate stats
  const unprocessedCount = books.filter(book =>
    !book.language || book.language === 'Not scanned'
  ).length;

  // Function to open PDF externally
  const handleOpenPDF = async (bookId) => {
    try {
      const response = await fetch(`/api/books/${bookId}/open`, {
        method: 'POST'
      });
      if (!response.ok) {
        console.error('Failed to open PDF');
      }
    } catch (error) {
      console.error('Error opening PDF:', error);
    }
  };

  // Function to open book in appropriate viewer
  const handleReadBook = (book) => {
    // Determine file type from extension
    const ext = book.file_path?.split('.').pop()?.toLowerCase();

    if (ext === 'pdf') {
      setCurrentPdfBook(book);
      setPdfViewerOpen(true);
    } else if (ext === 'epub') {
      setCurrentEpubBook(book);
      setEpubViewerOpen(true);
    }

    setIsModalOpen(false); // Close detail modal if open
  };

  // Legacy function for backward compatibility
  const handleReadPDF = handleReadBook;

  // Extract unique values for filters
  const tagCounts = React.useMemo(() => {
    const counts = new Map();
    for (const book of books) {
      for (const tag of book.tags || []) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }

    // Ordered by name, not by count. Counts change under the user — the
    // background tagger revises them whenever books are added — and a list
    // that reshuffles while it is open is hard to read. Alphabetical is stable
    // and easy to scan; the count beside each tag still says how many books
    // it will show.
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [books]);

  const untaggedCount = React.useMemo(
    () => books.filter((b) => !b.tags || b.tags.length === 0).length,
    [books]
  );

  const allTags = React.useMemo(() => tagCounts.map(([tag]) => tag), [tagCounts]);
  const allAuthors = [...new Set(books.map(book => book.author).filter(Boolean))].sort();
  const allFileTypes = [...new Set(books.map(book => {
    const ext = book.file_path?.split('.').pop()?.toLowerCase();
    return ext;
  }).filter(Boolean))].sort();
  const allLanguages = [...new Set(books.map(book => book.language).filter(Boolean))].sort();

  // Years newest first, each with how many books it holds.
  const { yearCounts, noYearCount } = React.useMemo(() => {
    const counts = new Map();
    let none = 0;
    for (const book of books) {
      const year = yearOf(book);
      if (year) counts.set(year, (counts.get(year) || 0) + 1);
      else none += 1;
    }
    return { yearCounts: [...counts.entries()].sort((a, b) => b[0] - a[0]), noYearCount: none };
  }, [books]);

  // Enhanced filtering and sorting
  const filteredAndSortedBooks = React.useMemo(() => {
    // Apply filters
    let filtered = books.filter(book => {
      // Search query filter
      const query = searchQuery.toLowerCase();
      const matchesSearch = !query ||
        (book.title || '').toLowerCase().includes(query) ||
        (book.author || '').toLowerCase().includes(query);

      // Tag filter
      const matchesTags =
        !selectedTag ||
        (selectedTag === UNTAGGED
          ? !book.tags || book.tags.length === 0
          : book.tags?.includes(selectedTag));

      // Author filter
      const matchesAuthor = !selectedAuthor ||
        book.author === selectedAuthor;

      // File type filter
      const bookFileType = book.file_path?.split('.').pop()?.toLowerCase();
      const matchesFileType = !selectedFileType ||
        bookFileType === selectedFileType;

      // Language filter
      const matchesLanguage = !selectedLanguage ||
        book.language === selectedLanguage;

      // Year filter
      const bookYear = yearOf(book);
      const matchesYear = !selectedYear ||
        (selectedYear === NO_YEAR ? !bookYear : String(bookYear) === selectedYear);

      // Adult content filter
      const matchesAdultFilter = !userPreferences.hide_adult_content ||
        !book.is_adult || book.is_adult === 0;

      // Extra constraints from an interpreted question.
      let matchesAsk = true;
      if (askConstraints) {
        const { yearFrom, yearTo, addedWithinDays, tags: askTags } = askConstraints;
        const year = bookYear;

        if (yearFrom && (!year || year < yearFrom)) matchesAsk = false;
        if (yearTo && (!year || year > yearTo)) matchesAsk = false;

        if (addedWithinDays) {
          const cutoff = Date.now() - addedWithinDays * 86400000;
          if (!book.date_added || new Date(book.date_added).getTime() < cutoff) matchesAsk = false;
        }

        // More than one subject can be asked for; the bar holds only one.
        if (askTags && askTags.length > 1) {
          if (!askTags.every((t) => book.tags?.includes(t))) matchesAsk = false;
        }
      }

      return matchesSearch && matchesTags && matchesAuthor && matchesFileType && matchesLanguage && matchesYear && matchesAdultFilter && matchesAsk;
    });

    // Apply sorting
    filtered.sort((a, b) => {
      let compareValue = 0;

      switch (sortBy) {
        case 'title':
          compareValue = (a.title || '').localeCompare(b.title || '');
          break;
        case 'date_added':
          compareValue = new Date(a.date_added || 0) - new Date(b.date_added || 0);
          break;
        case 'file_size':
          compareValue = (a.file_size || 0) - (b.file_size || 0);
          break;
        case 'author':
          compareValue = (a.author || '').localeCompare(b.author || '');
          break;
        default:
          compareValue = 0;
      }

      return sortOrder === 'asc' ? compareValue : -compareValue;
    });

    // Newest first is the whole point of this view, so it ignores the sort
    // control rather than letting a stale "Title A-Z" hide what just arrived.
    if (selectedCollection === 'recently-added') {
      return [...filtered].sort(
        (a, b) => new Date(b.date_added || 0) - new Date(a.date_added || 0)
      );
    }

    // A magazine's issues read newest first, by the date in each name.
    if (selectedMagazine) {
      return [...filtered].sort(compareIssues);
    }

    return filtered;
  }, [books, searchQuery, selectedTag, selectedAuthor, selectedFileType, selectedLanguage, selectedYear, sortBy, sortOrder, userPreferences, selectedCollection, askConstraints]);

  const visibleBooks = React.useMemo(
    () => filteredAndSortedBooks.slice(0, visibleCount),
    [filteredAndSortedBooks, visibleCount]
  );

  const isRecentView = selectedCollection === 'recently-added';

  // Magazines open on folders, one per magazine. Searching or filtering
  // looks for issues, so it shows issues.
  const filtersActive = Boolean(
    searchQuery || selectedTag || selectedAuthor || selectedFileType || selectedLanguage || selectedYear || askConstraints
  );
  const showFolders = section === 'magazine' && !selectedCollection && !filtersActive;
  const [folderSort, setFolderSort] = useState('latest');
  const [folderFilter, setFolderFilter] = useState('');

  const magazineFolders = React.useMemo(() => {
    if (!showFolders) return [];
    const folders = foldersFrom(filteredAndSortedBooks);
    const wanted = folderFilter.trim().toLowerCase();
    const shown = wanted ? folders.filter((f) => f.name.toLowerCase().includes(wanted)) : folders;
    const byName = (a, b) => a.name.replace(/^the\s+/i, '').localeCompare(b.name.replace(/^the\s+/i, ''));
    return shown.sort(folderSort === 'name'
      ? byName
      : (a, b) => compareIssues(a.latest, b.latest) || byName(a, b));
  }, [showFolders, filteredAndSortedBooks, folderSort, folderFilter]);

  // Books added since the library was last opened.
  const unseenCount = React.useMemo(() => {
    if (!booksSeenAt) return 0;
    const since = new Date(booksSeenAt).getTime();
    return books.filter((b) => b.date_added && new Date(b.date_added).getTime() > since).length;
  }, [books, booksSeenAt]);

  // In the recent view the grid is broken into days, so a daily habit of
  // adding books reads as a timeline rather than one long undifferentiated
  // run of covers. Grouping the already-sliced list keeps it compatible with
  // the incremental rendering below.
  const booksByDay = React.useMemo(() => {
    if (!isRecentView) return null;

    // How many books each day holds in total. Counted over the whole filtered
    // list rather than the rendered slice, so a day still reads "375 books"
    // when only the first 60 have been drawn.
    const totals = new Map();
    for (const book of filteredAndSortedBooks) {
      const label = dayLabel(book.date_added);
      totals.set(label, (totals.get(label) || 0) + 1);
    }

    const groups = [];
    let current = null;

    for (const book of visibleBooks) {
      const label = dayLabel(book.date_added);
      if (!current || current.label !== label) {
        current = { label, books: [], total: totals.get(label) || 0 };
        groups.push(current);
      }
      current.books.push(book);
    }

    return groups;
  }, [isRecentView, visibleBooks, filteredAndSortedBooks]);

  // Opening the view marks the library as seen, which clears the badge.
  useEffect(() => {
    if (!isRecentView) return;

    const now = new Date().toISOString();
    try {
      localStorage.setItem(SEEN_KEY, now);
    } catch {
      // Private browsing or blocked storage: the badge simply stays put.
    }
    setBooksSeenAt(now);
  }, [isRecentView, books.length]);

  // A new filter or sort should start from the top again.
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, selectedTag, selectedAuthor, selectedFileType, selectedLanguage, selectedYear, sortBy, sortOrder, selectedCollection, section]);

  // Extend the rendered slice when the sentinel below the grid comes into view.
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setVisibleCount((count) => count + PAGE_SIZE);
        }
      },
      { rootMargin: '400px' }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleBooks.length, filteredAndSortedBooks.length]);

  // Fetch user preferences on mount
  useEffect(() => {
    const fetchPreferences = async () => {
      try {
        const response = await fetch('/api/preferences');
        const data = await response.json();
        setUserPreferences(data);
      } catch (error) {
        console.error('Failed to fetch preferences:', error);
      }
    };

    fetchPreferences();
  }, []);

  useEffect(() => {
    // Auto-refresh to pick up books added by background tasks. The initial
    // load is handled by the selectedCollection effect below.
    const refreshInterval = setInterval(() => {
      loadBooks();
    }, 30000); // Refresh every 30 seconds

    // Set up listeners for Electron menu events if available
    if (window.electronAPI) {
      window.electronAPI.onImportBooks(() => {
        console.log('Import books triggered');
        // TODO: Implement import functionality
      });

      window.electronAPI.onScanLibrary(() => {
        console.log('Scan library triggered');
        loadBooks(); // Just refresh the book list
      });

      window.electronAPI.onOpenPreferences(() => {
        console.log('Open preferences triggered');
        // TODO: Implement preferences modal
      });

      return () => {
        clearInterval(refreshInterval);
        // Cleanup listeners
        window.electronAPI.removeAllListeners('import-books');
        window.electronAPI.removeAllListeners('scan-library');
        window.electronAPI.removeAllListeners('open-preferences');
      };
    }

    return () => {
      clearInterval(refreshInterval);
    };
  }, [selectedCollection, section]);

  const handleScanLibrary = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/scan?fast=true', {
        method: 'POST',
      });
      const data = await response.json();
      console.log('Scan completed:', data);
      // Reload books after scan
      await loadBooks();
    } catch (error) {
      console.error('Scan failed:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateThumbnails = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/books/thumbnails/batch', {
        method: 'POST',
      });

      if (response.ok) {
        const data = await response.json();
        console.log('Thumbnail generation started:', data);

        // Refresh books after a delay to show new thumbnails
        setTimeout(() => {
          loadBooks();
        }, 5000);
      } else {
        console.error('Failed to generate thumbnails');
      }
    } catch (error) {
      console.error('Error generating thumbnails:', error);
    } finally {
      setLoading(false);
    }
  };

  /**
   * Read the search box as a question and set the filters it means. The
   * filters stay visible in the bar afterwards, so the interpretation can be
   * seen, adjusted or undone rather than being an opaque ranking.
   */
  const handleAsk = async () => {
    const question = searchQuery.trim();
    if (!question) return;

    setAsking(true);
    try {
      const response = await fetch(
        `/api/ai-tags/interpret?q=${encodeURIComponent(question)}`
      );
      if (!response.ok) {
        appStatus.error('The local model is not available. Is Ollama running?');
        return;
      }

      const { filters, unmatched } = await response.json();

      setSelectedTag(filters.tags?.[0] || '');
      setSelectedLanguage(filters.language || '');
      setSelectedFileType(filters.fileType || '');
      setSelectedAuthor(filters.author && allAuthors.includes(filters.author) ? filters.author : '');
      if (filters.sortBy) setSortBy(filters.sortBy);
      if (filters.sortOrder) setSortOrder(filters.sortOrder);

      // The text box becomes the remaining free-text match, or clears when the
      // question was fully expressed as filters.
      setSearchQuery(filters.text || (filters.author && !allAuthors.includes(filters.author) ? filters.author : ''));

      setAskConstraints({
        tags: filters.tags || [],
        yearFrom: filters.yearFrom,
        yearTo: filters.yearTo,
        addedWithinDays: filters.addedWithinDays
      });

      const applied = [
        filters.tags?.length ? filters.tags.join(' + ') : null,
        filters.language,
        filters.fileType,
        filters.author,
        filters.yearFrom ? `from ${filters.yearFrom}` : null,
        filters.yearTo ? `to ${filters.yearTo}` : null,
        filters.addedWithinDays ? `added in the last ${filters.addedWithinDays} days` : null
      ].filter(Boolean);

      if (applied.length === 0 && !filters.text) {
        appStatus.info(`Could not turn "${question}" into a filter — try naming a subject, author or year.`);
      } else {
        appStatus.info(
          `Showing: ${applied.join(' · ') || filters.text}` +
          (unmatched?.length ? `\nNot applied: ${unmatched.join(', ')}` : '')
        );
      }
    } catch (error) {
      console.error('Interpretation failed:', error);
      appStatus.error('Could not reach the server to interpret that');
    } finally {
      setAsking(false);
    }
  };

  const handleProcessBooks = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/process/batch?limit=10', {
        method: 'POST',
      });
      const data = await response.json();
      if (data.errors) {
        appStatus.error(`Processed ${data.processed} book(s), ${data.errors} failed`);
      } else {
        appStatus.success(`Processed ${data.processed} book(s)`);
      }
      // Reload books after processing
      await loadBooks();
    } catch (error) {
      console.error('Processing failed:', error);
      appStatus.error('Could not reach the server to process books');
    } finally {
      setLoading(false);
    }
  };

  const loadBooks = async () => {
    // Only the latest load may fill the grid. Switching from books to
    // magazines started a 5,000-book request and then a 200-item one; the
    // big one finished last and put the books back.
    const ticket = ++loadTicket.current;
    const stale = () => ticket !== loadTicket.current;
    try {
      // Handle special "currently-reading" collection
      if (selectedCollection === 'currently-reading') {
        // First get all books that have reading progress
        const progressResponse = await fetch('/api/progress/reading/all?status=reading');
        const progressData = await progressResponse.json();
        if (stale()) return;

        // The API returns books directly with progress data, just use them
        if (progressData.length > 0) {
          // Fetch full book details for the currently reading books
          const bookIds = progressData.map(item => item.id);
          const booksResponse = await fetch(`/api/books?limit=${LIBRARY_FETCH_LIMIT}&kind=${section}`);
          const booksData = await booksResponse.json();
        if (stale()) return;

          // Filter to only currently reading books and merge with progress
          const booksWithProgress = booksData.books
            .filter(book => bookIds.includes(book.id))
            .map(book => {
              const progress = progressData.find(p => p.id === book.id);
              return {
                ...book,
                readingProgress: {
                  current_page: progress.current_page,
                  total_pages: progress.total_pages,
                  percentage: progress.percentage,
                  last_read: progress.last_read,
                  started_reading: progress.started_reading,
                  reading_status: progress.reading_status
                }
              };
            });

          setBooks(booksWithProgress);
          setCollectionBooks(booksWithProgress);
        } else {
          // No books currently being read
          setBooks([]);
          setCollectionBooks([]);
        }
      } else if (selectedCollection === 'recently-added') {
        // A view over the whole section rather than a stored collection.
        const response = await fetch(`/api/books?limit=${LIBRARY_FETCH_LIMIT}&kind=${section}`);
        const data = await response.json();
        if (stale()) return;
        setBooks(data.books || []);
        setTotalBooks(data.pagination?.total ?? (data.books || []).length);
        setCollectionBooks([]);
      } else if (selectedMagazine) {
        // Every issue of one magazine, whatever the edition. Which folder an
        // issue is in is worked out by the server over the whole section.
        const response = await fetch(`/api/books?limit=${LIBRARY_FETCH_LIMIT}&kind=magazine`);
        const data = await response.json();
        if (stale()) return;
        const issues = (data.books || []).filter((b) => b.magazine_key === selectedMagazine);
        setBooks(issues);
        setTotalBooks(issues.length);
        setCollectionBooks([]);
      } else if (selectedCollection) {
        // Regular collection
        const response = await fetch(`/api/collections/${selectedCollection}`);
        const data = await response.json();
        if (stale()) return;
        console.log('Loaded collection books:', data);
        setBooks(data.books || []);
        setCollectionBooks(data.books || []);
      } else {
        // Everything in the section
        const response = await fetch(`/api/books?limit=${LIBRARY_FETCH_LIMIT}&kind=${section}`);
        const data = await response.json();
        if (stale()) return;
        setBooks(data.books || []);
        setTotalBooks(data.pagination?.total ?? (data.books || []).length);
        setCollectionBooks([]);
      }
    } catch (error) {
      if (stale()) return;
      console.error('Failed to load books:', error);
      setBooks([]);
      setCollectionBooks([]);
    }
  };

  // Multi-select functions
  const toggleBookSelection = (bookId, event) => {
    if (event) {
      event.stopPropagation();
    }

    const newSelection = new Set(selectedBookIds);
    if (newSelection.has(bookId)) {
      newSelection.delete(bookId);
    } else {
      newSelection.add(bookId);
    }

    setSelectedBookIds(newSelection);

    // Enable selection mode if any book is selected
    if (newSelection.size > 0 && !isSelectionMode) {
      setIsSelectionMode(true);
    } else if (newSelection.size === 0) {
      setIsSelectionMode(false);
    }
  };

  const selectAllVisible = () => {
    const newSelection = new Set(filteredAndSortedBooks.map(book => book.id));
    setSelectedBookIds(newSelection);
    setIsSelectionMode(true);
  };

  const clearSelection = () => {
    setSelectedBookIds(new Set());
    setIsSelectionMode(false);
  };

  // Books or magazine issues waiting on the delete confirmation, or null.
  const [deleteTargets, setDeleteTargets] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const askToDelete = (items) => {
    if (items.length > 0) setDeleteTargets(items);
  };

  const askToDeleteSelection = () => {
    const byId = new Map(books.map((b) => [b.id, b]));
    askToDelete([...selectedBookIds].map((id) => byId.get(id) || { id, title: `#${id}` }));
  };

  const confirmDelete = async () => {
    const items = deleteTargets;
    const ids = items.map((item) => item.id);
    setDeleting(true);
    try {
      const response = await fetch('/api/books/bulk/delete', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookIds: ids })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        appStatus.error(data.error || 'Could not delete');
        return;
      }

      const gone = new Set(ids.filter((id) => !data.failed?.some((f) => f.id === id)));
      setBooks((current) => current.filter((b) => !gone.has(b.id)));
      setSelectedBookIds((current) => new Set([...current].filter((id) => !gone.has(id))));
      if (selectedBook && gone.has(selectedBook.id)) {
        setIsModalOpen(false);
        setSelectedBook(null);
      }
      if (data.failed?.length) {
        appStatus.error(`Deleted ${data.deleted}; ${data.failed.length} could not be removed (${data.failed[0].error || 'unknown error'})`);
      } else {
        appStatus.success(`Deleted ${describeItems(items).replace(/^this /, '1 ')}; moved to the Trash`);
        clearSelection();
      }
      setCollectionsRefreshKey((k) => k + 1); // section counts in the sidebar
      loadBooks();
    } catch {
      appStatus.error('Could not reach the server');
    } finally {
      setDeleting(false);
      setDeleteTargets(null);
    }
  };

  const handleBulkAction = async (action, params) => {
    const bookIds = Array.from(selectedBookIds);

    try {
      switch (action) {
        case 'addTags':
          const addTagsResponse = await fetch('/api/books/bulk/tags', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bookIds, tags: params.tags })
          });

          if (addTagsResponse.ok) {
            await loadBooks(); // Reload to show updated tags
            clearSelection();
          }
          break;

        case 'delete':
          // The same confirmation as the Delete button, listing what goes.
          askToDeleteSelection();
          break;

        default:
          console.log('Unknown bulk action:', action);
      }
    } catch (error) {
      console.error('Bulk action failed:', error);
    }
  };

  // Remove a book from the current collection
  const removeBookFromCollection = async (bookId) => {
    if (!selectedCollection) return;

    try {
      const response = await fetch(`/api/collections/${selectedCollection}/books/${bookId}`, {
        method: 'DELETE'
      });

      if (response.ok) {
        await loadBooks(); // Reload to update the list
      } else {
        const detail = await response.json().catch(() => ({}));
        appStatus.error(detail.error || 'Could not remove that book from the shelf');
      }
    } catch (error) {
      console.error('Failed to remove book from collection:', error);
      appStatus.error('Could not reach the server');
    }
  };

  // Also covers the initial load, so no separate mount effect is needed.
  useEffect(() => {
    loadBooks();
  }, [selectedCollection, section]);

  const renderBookCard = (book) => (
              <BookCard
                key={book.id}
                book={book}
                isSelected={selectedBookIds.has(book.id)}
                onSelect={isSelectionMode || selectedBookIds.size > 0 ? (id, checked) => {
                  if (checked) {
                    setSelectedBookIds(new Set([...selectedBookIds, id]));
                  } else {
                    const newSet = new Set(selectedBookIds);
                    newSet.delete(id);
                    setSelectedBookIds(newSet);
                  }
                } : null}
                onDoubleClick={() => handleReadPDF(book)}
                onDelete={(item) => askToDelete([item])}
                onClick={() => {
                  if (isSelectionMode) {
                    const newSet = new Set(selectedBookIds);
                    if (newSet.has(book.id)) {
                      newSet.delete(book.id);
                    } else {
                      newSet.add(book.id);
                    }
                    setSelectedBookIds(newSet);
                  } else {
                    setSelectedBook(book);
                    setIsModalOpen(true);
                  }
                }}
                onRemoveFromCollection={isStoredCollection ? removeBookFromCollection : null}
                selectedCollection={selectedCollection}
                newForDays={NEW_BOOK_DAYS}
              />
  );

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      {/* Collections Sidebar */}
      <CollectionsSidebar
        key={collectionsRefreshKey}
        selectedCollection={selectedCollection}
        section={section}
        onSelect={(nextSection, collection) => {
          setSection(nextSection);
          setSelectedCollection(collection);
        }}
        unseenCount={unseenCount}
        selectedBookIds={selectedBookIds}
        isSelectionMode={isSelectionMode}
        onBooksAdded={() => {
          // Refresh when books are added from sidebar
          loadBooks();
          setCollectionsRefreshKey(prev => prev + 1);
        }}
      />

      {/* Main Content */}
      <div className="flex-1">
        {/* Header */}
        <header className="sticky top-0 z-50 border-b border-hairline bg-surface/85 shadow-bar backdrop-blur-md">
        <div className="px-6 py-3 lg:px-8">
          <div className="flex items-center justify-between">
            <h1 className="flex items-baseline gap-2 text-lg font-semibold tracking-tight text-ink">
              Librarian
              {(selectedCollection || section === 'magazine') && (
                <span className="text-sm font-normal text-ink-faint">
                  / {[
                    section === 'magazine' && !isStoredCollection && 'Magazines',
                    selectedCollection === 'recently-added' && 'Recently Added',
                    selectedCollection === 'currently-reading' && 'Currently Reading',
                    selectedMagazine && (books[0]?.magazine || ''),
                    isStoredCollection && 'Collection'
                  ].filter(Boolean).join(' / ')}
                </span>
              )}
            </h1>
            <div className="flex items-center gap-1.5">
              {/* Multi-select controls */}
              {isSelectionMode && (
                <div className="flex items-center space-x-2">
                  <span className="text-sm font-medium text-accent-ink">
                    {selectedBookIds.size} selected
                  </span>
                  <button
                    onClick={selectAllVisible}
                    className="px-3 py-1 text-sm bg-accent-soft text-blue-700 rounded hover:bg-blue-200"
                  >
                    Select All
                  </button>
                  <button
                    onClick={clearSelection}
                    className="px-3 py-1 text-sm bg-surface-sunken text-ink-muted rounded hover:bg-surface-hover"
                  >
                    Clear
                  </button>
                  <button
                    onClick={() => setIsBulkActionsModalOpen(true)}
                    disabled={selectedBookIds.size === 0}
                    className="px-3 py-1 text-sm bg-emerald-600 text-white rounded hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Bulk Actions
                  </button>

                </div>
              )}

              {/* Duplicate Manager */}
              <DuplicateManager
                onLibraryChanged={() => {
                  loadBooks();
                  setCollectionsRefreshKey((k) => k + 1);
                }}
              />

              {/* Full-text search toggle */}
              <button
                onClick={() => setShowFullTextSearch(!showFullTextSearch)}
                className={showFullTextSearch ? 'flex h-8 w-8 items-center justify-center rounded-md bg-accent-soft text-accent-ink transition-colors' : 'flex h-8 w-8 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink'}
                title={showFullTextSearch ? 'Close full-text search' : 'Open full-text search'}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 16h8M8 12h8m-8-4h4M3 5a2 2 0 012-2h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5z" />
                </svg>
              </button>

              {/* Cross-book comparison toggle */}
              <button
                onClick={() => setShowCompare(!showCompare)}
                className={showCompare ? 'flex h-8 w-8 items-center justify-center rounded-md bg-accent-soft text-accent-ink transition-colors' : 'flex h-8 w-8 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink'}
                title={showCompare ? 'Close cross-book comparison' : 'Compare how your books explain a topic'}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.746 0 3.332.477 4.5 1.253v13C19.832 18.477 18.246 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                </svg>
              </button>

              {/* Library chat toggle */}
              <button
                onClick={() => setShowLibraryChat(!showLibraryChat)}
                className={showLibraryChat ? 'flex h-8 w-8 items-center justify-center rounded-md bg-accent-soft text-accent-ink transition-colors' : 'flex h-8 w-8 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink'}
                title={showLibraryChat ? 'Close the library chat' : 'Chat with your library: what to read, and in what order'}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
                </svg>
              </button>

              {/* Reading stats toggle */}
              <button
                onClick={() => setShowReadingStats(!showReadingStats)}
                className={showReadingStats ? 'flex h-8 w-8 items-center justify-center rounded-md bg-accent-soft text-accent-ink transition-colors' : 'flex h-8 w-8 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink'}
                title={showReadingStats ? 'Close reading statistics' : 'Open reading statistics'}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                </svg>
              </button>

              {/* Preferences button */}
              <button
                onClick={() => setIsPreferencesOpen(true)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                title="Preferences"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </button>

              {/* Dark mode toggle */}
              <button
                onClick={toggleDarkMode}
                className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {isDark ? (
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M10 2a1 1 0 011 1v1a1 1 0 11-2 0V3a1 1 0 011-1zm4 8a4 4 0 11-8 0 4 4 0 018 0zm-.464 4.95l.707.707a1 1 0 001.414-1.414l-.707-.707a1 1 0 00-1.414 1.414zm2.12-10.607a1 1 0 010 1.414l-.706.707a1 1 0 11-1.414-1.414l.707-.707a1 1 0 011.414 0zM17 11a1 1 0 100-2h-1a1 1 0 100 2h1zm-7 4a1 1 0 011 1v1a1 1 0 11-2 0v-1a1 1 0 011-1zM5.05 6.464A1 1 0 106.465 5.05l-.708-.707a1 1 0 00-1.414 1.414l.707.707zm1.414 8.486l-.707.707a1 1 0 01-1.414-1.414l.707-.707a1 1 0 011.414 1.414zM4 11a1 1 0 100-2H3a1 1 0 000 2h1z" clipRule="evenodd" />
                  </svg>
                ) : (
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                    <path d="M17.293 13.293A8 8 0 016.707 2.707a8.001 8.001 0 1010.586 10.586z" />
                  </svg>
                )}
              </button>

              <span className="hidden shrink-0 text-xs tabular-nums text-ink-faint sm:inline">
                {loading
                  ? 'Loading…'
                  /* Say how many are showing whenever that differs from the
                     library's size. Reporting only the total made a working
                     filter look like it had done nothing — hiding 39 adult
                     books still read as "834 books". */
                  : showFolders
                    ? `${magazineFolders.length} magazines · ${filteredAndSortedBooks.length} issues`
                  : filteredAndSortedBooks.length !== (totalBooks || books.length)
                    ? `${filteredAndSortedBooks.length} of ${totalBooks || books.length}`
                    : `${totalBooks || books.length} ${section === 'magazine' && !isStoredCollection ? 'issues' : 'books'}`}
              </span>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  placeholder="Search, or ask…"
                  title="Type words to match, or a question like &quot;russian books about business&quot; and press Ask"
                  className="h-8 w-56 rounded-md border border-hairline bg-surface-sunken px-3 text-sm text-ink placeholder:text-ink-faint focus:border-accent focus:bg-surface focus:outline-none"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleAsk(); }}
                />
                <button
                  onClick={handleAsk}
                  disabled={asking || !searchQuery.trim()}
                  title="Read the box as a question and set the filters it means"
                  className="h-8 shrink-0 rounded-md px-2.5 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-soft disabled:opacity-40"
                >
                  {asking ? 'Reading…' : 'Ask'}
                </button>
              </div>
              <button
                onClick={() => setIsSelectionMode(!isSelectionMode)}
                className={`h-8 shrink-0 rounded-md px-3 text-sm font-medium transition-colors ${isSelectionMode ? 'bg-accent text-white' : 'text-ink-muted hover:bg-surface-hover hover:text-ink'}`}
              >
                {isSelectionMode ? '✓ Selecting' : 'Select'}
              </button>
              {/* Always here: starts a selection, then deletes it (asks first). */}
              <button
                onClick={() => {
                  if (isSelectionMode && selectedBookIds.size > 0) {
                    askToDeleteSelection();
                  } else {
                    setIsSelectionMode(true);
                    appStatus.info('Click the books or magazines to delete, then press Delete again.');
                  }
                }}
                className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors ${
                  isSelectionMode && selectedBookIds.size > 0
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'text-red-600 ring-1 ring-red-300 hover:bg-red-500/10 dark:text-red-400 dark:ring-red-500/40'
                }`}
                title={isSelectionMode && selectedBookIds.size > 0
                  ? `Delete the ${selectedBookIds.size} selected (asks first)`
                  : 'Choose books or magazines to delete'}
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                Delete{isSelectionMode && selectedBookIds.size > 0 ? ` (${selectedBookIds.size})` : ''}
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Filter Bar - Also sticky below the header */}
      <div className="sticky top-[3.25rem] z-40 border-b border-hairline bg-canvas/90 px-6 py-2 backdrop-blur-md lg:px-8">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {/* Tag Filter */}
          {allTags.length > 0 && (
            <Combobox
              className="w-44"
              inputClassName={FILTER_INPUT}
              value={selectedTag}
              onChange={setSelectedTag}
              placeholder="All tags"
              title="Filter by subject tag — type to find one"
              options={[
                ...(untaggedCount > 0
                  ? [{ value: UNTAGGED, label: '— untagged', count: untaggedCount }]
                  : []),
                ...tagCounts.map(([tag, count]) => ({ value: tag, label: tag, count }))
              ]}
            />
          )}

          {/* Author Filter */}
          {allAuthors.length > 0 && (
            <Combobox
              className="w-44"
              inputClassName={FILTER_INPUT}
              value={selectedAuthor}
              onChange={setSelectedAuthor}
              placeholder="All authors"
              title="Filter by author — type to find one"
              options={allAuthors.map((author) => ({ value: author, label: author }))}
            />
          )}

          {/* File Type Filter */}
          <Combobox
            className="w-24"
            inputClassName={FILTER_INPUT}
            value={selectedFileType}
            onChange={setSelectedFileType}
            placeholder="All types"
            title="Filter by file type"
            options={allFileTypes.map((type) => ({ value: type, label: type.toUpperCase() }))}
          />

          {/* Language Filter */}
          {allLanguages.length > 0 && (
            <Combobox
              className="w-32"
              inputClassName={FILTER_INPUT}
              value={selectedLanguage}
              onChange={setSelectedLanguage}
              placeholder="All languages"
              title="Filter by language"
              options={allLanguages.map((lang) => ({ value: lang, label: lang }))}
            />
          )}

          {/* Year Filter */}
          {yearCounts.length > 0 && (
            <Combobox
              className="w-24"
              inputClassName={FILTER_INPUT}
              value={selectedYear}
              onChange={setSelectedYear}
              placeholder="All years"
              title={section === 'magazine' ? 'Filter by the year of the issue' : 'Filter by publishing year'}
              options={[
                ...(noYearCount > 0 ? [{ value: NO_YEAR, label: '— no year', count: noYearCount }] : []),
                ...yearCounts.map(([year, count]) => ({ value: String(year), label: String(year), count }))
              ]}
            />
          )}

          {/* Sort Options */}
          <div className="flex items-center gap-1.5">
            <select
              className="h-7 max-w-[12rem] rounded-md border border-hairline bg-surface px-2 text-xs text-ink transition-colors hover:border-ink-faint focus:border-accent focus:outline-none"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="title">Title</option>
              <option value="author">Author</option>
              <option value="date_added">Date Added</option>
              <option value="file_size">File Size</option>
            </select>
            <button
              onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
              className="flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-surface text-ink-muted transition-colors hover:border-ink-faint hover:text-ink"
              title={`Sort ${sortOrder === 'asc' ? 'Descending' : 'Ascending'}`}
            >
              {sortOrder === 'asc' ? '↑' : '↓'}
            </button>
          </div>

          {/* Clear Filters */}
          {(selectedTag || selectedAuthor || selectedFileType || selectedLanguage || selectedYear || askConstraints) && (
            <button
              onClick={() => {
                setSelectedTag('');
                setSelectedAuthor('');
                setSelectedFileType('');
                setSelectedLanguage('');
                setSelectedYear('');
                setAskConstraints(null);
                appStatus.clear();
              }}
              className="h-7 rounded-md px-2.5 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-soft"
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      {appStatus.status && (
        <div className="px-6 pt-3 lg:px-8">
          <StatusNote status={appStatus.status} onDismiss={appStatus.clear} />
        </div>
      )}

      {/* Full-text Search Section */}
      {showFullTextSearch && (
        <div className="px-6 py-4 lg:px-8">
          <FullTextSearch
            isDark={isDark}
            onSearchResults={(results) => {
              // Optional: Handle search results
              console.log('Full-text search results:', results);
            }}
          />
        </div>
      )}

      {/* Cross-book Comparison Section */}
      {showCompare && (
        <div className="px-6 py-4 lg:px-8">
          <CrossBookCompare />
        </div>
      )}

      {/* Reading Statistics Section */}
      {showReadingStats && (
        <div className="px-6 py-4 lg:px-8">
          <ReadingStatsDashboard isDark={isDark} />
        </div>
      )}

      {/* Main Content */}
      <main className="px-6 py-6 lg:px-8">
        {loading ? (
          <div className="flex items-center justify-center h-64">
            <div className="text-sm text-ink-muted">Scanning library…</div>
          </div>
        ) : !books || books.length === 0 ? (
          <div className="text-center py-16">
            <div className="text-sm text-ink-muted">Loading library…</div>
          </div>
        ) : filteredAndSortedBooks.length === 0 ? (
          <div className="text-center py-16">
            <div className="text-sm text-ink-muted">No books match your filters.</div>
          </div>
        ) : showFolders ? (
          <div>
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <input
                type="search"
                value={folderFilter}
                onChange={(e) => setFolderFilter(e.target.value)}
                placeholder="Find a magazine…"
                className="w-56 rounded-md border border-hairline bg-surface px-3 py-1.5 text-sm text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
              />
              <div className="flex overflow-hidden rounded-md border border-hairline text-xs" role="group" aria-label="Order of the folders">
                {[['latest', 'Latest issue'], ['name', 'A–Z']].map(([value, label]) => (
                  <button
                    key={value}
                    onClick={() => setFolderSort(value)}
                    aria-pressed={folderSort === value}
                    className={`px-3 py-1.5 transition-colors ${folderSort === value
                      ? 'bg-accent-soft font-medium text-accent-ink'
                      : 'bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {magazineFolders.length === 0 ? (
              <div className="py-16 text-center text-sm text-ink-muted">No magazine matches “{folderFilter}”.</div>
            ) : (
              <div className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8 lg:gap-x-4">
                {magazineFolders.map((folder) => (
                  <MagazineFolder
                    key={folder.key}
                    folder={folder}
                    onOpen={() => setSelectedCollection(`magazine:${folder.key}`)}
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          booksByDay ? (
            /* Newest first, split by the day each book arrived. */
            <div className="space-y-8">
              {booksByDay.map((group) => (
                <section key={group.label}>
                  <div className="mb-3 flex items-baseline gap-3">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                      {group.label}
                    </h2>
                    <span className="text-2xs tabular-nums text-ink-faint">
                      {group.total} {section === 'magazine'
                        ? (group.total === 1 ? 'issue' : 'issues')
                        : (group.total === 1 ? 'book' : 'books')}
                    </span>
                    <span className="h-px flex-1 bg-hairline" />
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8 lg:gap-4">
                    {group.books.map(renderBookCard)}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div>
              {selectedMagazine && (
                <div className="mb-4 flex items-baseline gap-3">
                  <button
                    onClick={() => setSelectedCollection(null)}
                    className="rounded-md border border-hairline bg-surface px-2.5 py-1 text-xs text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                  >
                    ← All magazines
                  </button>
                  <h2 className="text-base font-semibold text-ink">{books[0]?.magazine}</h2>
                  <span className="text-2xs tabular-nums text-ink-faint">
                    {filteredAndSortedBooks.length} {filteredAndSortedBooks.length === 1 ? 'issue' : 'issues'}, newest first
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8 lg:gap-4">
                {visibleBooks.map(renderBookCard)}
              </div>
            </div>
          )
        )}

        {!loading && !showFolders && visibleBooks.length < filteredAndSortedBooks.length && (
          <div ref={loadMoreRef} className="py-10 text-center text-xs text-ink-faint">
            Loading more books…
          </div>
        )}
      </main>

      {/* Library chat: stays mounted, so closing it keeps the conversation */}
      <LibraryChat
        isOpen={showLibraryChat}
        onClose={() => setShowLibraryChat(false)}
        onOpenBook={openBookById}
      />

      {deleteTargets && (
        <DeleteConfirmDialog
          items={deleteTargets}
          busy={deleting}
          onCancel={() => setDeleteTargets(null)}
          onConfirm={confirmDelete}
        />
      )}

      {/* Book Detail Modal */}
      <BookDetailModal
        book={selectedBook}
        isOpen={isModalOpen}
        allTags={allTags}
        onClose={() => {
          setIsModalOpen(false);
          setSelectedBook(null);
        }}
        onUpdate={(updatedBook) => {
          // Update the book in the list
          setBooks(prevBooks =>
            prevBooks.map(book =>
              book.id === updatedBook.id ? updatedBook : book
            )
          );
          // Update selected book if still open
          if (selectedBook?.id === updatedBook.id) {
            setSelectedBook(updatedBook);
          }
        }}
        onRead={() => handleReadPDF(selectedBook)}
        onDelete={() => askToDelete([selectedBook])}
        onCollectionChange={() => {
          // Reload books and refresh sidebar
          loadBooks();
          setCollectionsRefreshKey(prev => prev + 1);
        }}
      />

      <BulkActionsModal
        isOpen={isBulkActionsModalOpen}
        onClose={() => setIsBulkActionsModalOpen(false)}
        selectedBooks={Array.from(selectedBookIds)}
        onBulkAction={handleBulkAction}
        allTags={allTags}
      />

      {/* PDF Viewer */}
      <PDFViewer
        key={currentPdfBook?.id ?? 'closed'}
        book={currentPdfBook}
        filePath={currentPdfBook?.file_path}
        isOpen={pdfViewerOpen}
        onClose={() => {
          setPdfViewerOpen(false);
          setCurrentPdfBook(null);
        }}
        isDark={isDark}
      />

      {/* ePUB Viewer */}
      {epubViewerOpen && currentEpubBook && (
        <EpubViewer
          bookId={currentEpubBook.id}
          filePath={currentEpubBook.file_path}
          onClose={() => {
            setEpubViewerOpen(false);
            setCurrentEpubBook(null);
            loadBooks(); // Refresh to show updated progress
          }}
        />
      )}

      {/* Preferences Modal */}
      <PreferencesModal
        isOpen={isPreferencesOpen}
        onClose={() => setIsPreferencesOpen(false)}
        onSaved={(saved) => setUserPreferences(saved)}
      />
      </div>
    </div>
  );
}

export default App;