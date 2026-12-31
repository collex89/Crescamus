// Catholic spiritual classics, self-hosted and offline-capable, one JSON
// file per chapter (see scripts/build-classics.mjs). Same lazy-per-
// chapter approach as the Bible (src/lib/bible.js): Vite code-splits each
// chapter into its own chunk, so opening a book only ever downloads the
// chapter actually being read, not the whole work.
import { BOOKS_LIBRARY } from '../data/booksLibrary';

export { BOOKS_LIBRARY };

const bookModules = import.meta.glob('../data/books/*/*.json');

// Resolves to { title, summary?, blocks, refs }, which BookChapter renders.
export async function loadBookChapter(bookId, chapterNum) {
  const importer = bookModules[`../data/books/${bookId}/${chapterNum}.json`];
  if (!importer) return null;
  const mod = await importer();
  return mod.default;
}

// Chapters are stored and saved as one running number, but a book in several
// parts numbers them afresh in each: chapter 26 of The Imitation of Christ is
// Book Two, Chapter 1. Books without parts keep the running number.
export function chapterPlace(book, chapterNum) {
  let first = 1;
  for (const part of book?.parts || []) {
    if (chapterNum < first + part.count) return { part, number: chapterNum - first + 1 };
    first += part.count;
  }
  return { part: null, number: chapterNum };
}

export function chapterLabel(book, chapterNum) {
  const { part, number } = chapterPlace(book, chapterNum);
  const chapter = `${book?.chapterWord || 'Chapter'} ${number}`;
  return part ? `${part.title}, ${chapter}` : chapter;
}

// ---- links to a book: /book/<id> or /book/<id>/<chapter> --------------------
// Like call links, the target is parked in localStorage so it survives
// signing in (including the round trip through Google) before the book opens.

const PENDING_KEY = 'crescamus-pending-book';
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export function bookLink(book, chapterNum) {
  return `${window.location.origin}/book/${book.id}${chapterNum ? `/${chapterNum}` : ''}`;
}

export function captureBookLinkFromUrl() {
  const match = window.location.pathname.match(/^\/book\/([a-z0-9-]+)(?:\/(\d+))?\/?$/);
  if (!match) return;
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ id: match[1], chapter: Number(match[2]) || null, at: Date.now() }));
  } catch {
    /* private mode: the link just won't survive a sign-in */
  }
  window.history.replaceState(null, '', '/');
}

// { book, chapter } for a link still waiting to be opened; chapter is null
// for a link to the whole book.
export function pendingBook() {
  try {
    const { id, chapter, at } = JSON.parse(localStorage.getItem(PENDING_KEY)) || {};
    const book = BOOKS_LIBRARY.find((b) => b.id === id);
    if (!book || Date.now() - at > PENDING_TTL_MS) return null;
    return { book, chapter: chapter >= 1 && chapter <= book.totalChapters ? chapter : null };
  } catch {
    return null;
  }
}

export function clearPendingBook() {
  try { localStorage.removeItem(PENDING_KEY); } catch { /* private mode */ }
}
