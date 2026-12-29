import type { Book } from '../core/dtos/book.dtos';
import { UNKNOWN_BOOK, formatOf, type BookFormat } from '../core/book-format';
import { canOpenReader } from '../core/book-readability';
import { READING_STATUS_LABEL } from '../core/reading-status';
import { borrowedCoverUrl, editionCoverImageUrl, resolveBookCover } from '../core/cover-url';

/** The API page Home asks for: the current book plus up to four others. */
export const HOME_BOOK_PAGE_SIZE = 5;
/** The open books below the current one. */
export const HOME_OPEN_BOOK_LIMIT = 4;

export interface HomeBook {
  id: string;
  title: string;
  author: string | null;
  type: string;
  fileName: string | null;
  hasFile: boolean;
  progressPercent: number;
  lastReadAt: string | null;
  finishedAt: string | null;
  coverSrc: string | null;
  format: BookFormat;
  /** True when Book Detail's rule offers the reader for this edition. */
  readable: boolean;
}

export interface HomeDesk {
  current: HomeBook | null;
  open: HomeBook[];
}

interface EditionCandidate {
  id: string;
  type: string;
  fileName: string | null;
  format?: string | null;
  hasFile: boolean;
  progressPercent: number;
  lastReadAt: string | null;
  finishedAt: string | null;
  hasPlace: boolean;
  coverVersion: string | null;
  title?: string | null;
  author?: string | null;
  isRepresentative: boolean;
}

/** Downloading (1) and Transcoding (2) are the importing life-cycle states. */
export function isImportingStatus(status: number | null | undefined): boolean {
  return status === 1 || status === 2;
}

function openCandidate(candidate: EditionCandidate): boolean {
  if (candidate.finishedAt) return false;
  return (
    (candidate.progressPercent ?? 0) > 0 ||
    !!candidate.lastReadAt ||
    candidate.hasPlace
  );
}

/** A candidate the reader can actually read, or a paper book tracked by page. */
function readableCandidate(candidate: EditionCandidate): boolean {
  return canOpenReader(candidate) || candidate.type.toLowerCase() === 'physical';
}

function readTime(candidate: EditionCandidate): number {
  const time = candidate.lastReadAt ? Date.parse(candidate.lastReadAt) : NaN;
  return Number.isFinite(time) ? time : -Infinity;
}

function resolveEdition(item: Book): EditionCandidate | null {
  // The grouped API picks an importing edition as a work's representative so
  // the Library can show its progress. Home never shows an importing edition;
  // it uses the work's last-read ready edition instead.
  const editions: EditionCandidate[] = [
    {
      id: item.id,
      type: item.type,
      fileName: item.fileName,
      hasFile: item.hasFile,
      progressPercent: item.progressPercent ?? 0,
      lastReadAt: item.lastReadAt ?? null,
      finishedAt: item.finishedAt ?? null,
      hasPlace: !!item.lastLocation,
      coverVersion: item.coverVersion ?? null,
      title: item.title,
      author: item.author,
      isRepresentative: true,
    },
    ...(item.otherEditions ?? [])
      .filter((edition) => edition.id !== item.id)
      .map<EditionCandidate>((edition) => ({
        id: edition.id,
        type: edition.type,
        fileName: edition.fileName ?? null,
        format: edition.format ?? null,
        hasFile: edition.hasFile,
        progressPercent: edition.progressPercent ?? 0,
        lastReadAt: edition.lastReadAt ?? null,
        finishedAt: edition.finishedAt ?? null,
        hasPlace: edition.hasPlace === true,
        coverVersion: edition.coverVersion ?? null,
        title: edition.title,
        author: edition.author,
        isRepresentative: false,
      })),
  ].filter(
    (candidate) => !(candidate.isRepresentative && isImportingStatus(item.status)),
  );

  // EditionSummaryDto has no status field, so a sibling's import state is not
  // known here; only the representative's status can be checked.
  const open = editions.filter(openCandidate);
  if (open.length === 0) return null;

  const importingRepresentative = isImportingStatus(item.status);
  const readable = open.filter(readableCandidate);
  const pool = readable.length > 0 ? readable : importingRepresentative ? [] : open;
  if (pool.length === 0) return null;

  return pool.sort((a, b) => {
    const aRead = readTime(a);
    const bRead = readTime(b);
    if (aRead !== bRead) return bRead - aRead;
    if (a.progressPercent !== b.progressPercent) {
      return b.progressPercent - a.progressPercent;
    }
    if (a.isRepresentative !== b.isRepresentative) return a.isRepresentative ? -1 : 1;
    return a.id.localeCompare(b.id);
  })[0];
}

function resolveHomeBook(item: Book): HomeBook | null {
  const chosen = resolveEdition(item);
  if (!chosen) return null;

  const format = formatOf({
    type: chosen.type,
    format: chosen.format ?? null,
    fileName: chosen.fileName,
  });
  const coverSrc = chosen.isRepresentative
    ? resolveBookCover(item, 320).src
    : editionCoverImageUrl(chosen.id, chosen.coverVersion, 320) ??
      borrowedCoverUrl([item, ...(item.otherEditions ?? [])], chosen.id, 320);
  const title = item.title?.trim() || chosen.title?.trim() || UNKNOWN_BOOK;
  const author = item.author?.trim() || chosen.author?.trim() || null;

  return {
    id: chosen.id,
    title,
    author,
    type: chosen.type,
    fileName: chosen.fileName,
    hasFile: chosen.hasFile,
    progressPercent: chosen.progressPercent,
    lastReadAt: chosen.lastReadAt,
    finishedAt: chosen.finishedAt,
    coverSrc,
    format,
    readable: canOpenReader(chosen),
  };
}

/**
 * Turn the reading-sorted, work-grouped page into Home's desk: the newest
 * reading book first, then up to four others, newest first. Importing-only
 * works are left out entirely.
 */
export function resolveHomeDesk(items: readonly Book[]): HomeDesk {
  const resolved = items
    .slice(0, HOME_BOOK_PAGE_SIZE)
    .map((item, index) => ({ book: resolveHomeBook(item), index }))
    .filter((entry): entry is { book: HomeBook; index: number } => entry.book !== null)
    .sort((a, b) => {
      const aRead = a.book.lastReadAt ? Date.parse(a.book.lastReadAt) : NaN;
      const bRead = b.book.lastReadAt ? Date.parse(b.book.lastReadAt) : NaN;
      const aTime = Number.isFinite(aRead) ? aRead : -Infinity;
      const bTime = Number.isFinite(bRead) ? bRead : -Infinity;
      if (aTime !== bTime) return bTime - aTime;
      return a.index - b.index;
    })
    .map((entry) => entry.book);

  return {
    current: resolved[0] ?? null,
    open: resolved.slice(1, 1 + HOME_OPEN_BOOK_LIMIT),
  };
}

function roundedProgress(percent: number): number {
  return Math.min(100, Math.max(0, Math.round(percent)));
}

/** "8% read", "31% listened" or "Not started". */
export function currentProgressLabel(
  book: Pick<HomeBook, 'format' | 'progressPercent' | 'finishedAt'>,
): string {
  if (book.finishedAt) return 'Finished';
  if (!(book.progressPercent > 0)) return READING_STATUS_LABEL.notstarted;
  const percent = roundedProgress(book.progressPercent);
  return book.format.concept === 'audiobook' ? `${percent}% listened` : `${percent}% read`;
}

/** "Ebook · 31%", or "Not started". */
export function openBookProgressLabel(
  book: Pick<HomeBook, 'format' | 'progressPercent' | 'finishedAt'>,
): string {
  if (book.finishedAt) return `${book.format.format} · Finished`;
  if (!(book.progressPercent > 0)) return READING_STATUS_LABEL.notstarted;
  return `${book.format.format} · ${roundedProgress(book.progressPercent)}%`;
}
