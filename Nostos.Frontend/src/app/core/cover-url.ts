/**
 * The URL of a book's cover image, or of a resized thumbnail when `width` is
 * given. Null when the book has no cover.
 *
 * The book's `coverVersion` rides along as `v`: it changes whenever the cover's
 * bytes change, so the server lets the browser cache a versioned URL for good,
 * and a replaced cover arrives under a new URL instead of reverting to the
 * cached one. Without a version the URL is revalidated on every use.
 */
export function coverImageUrl(
  book: { coverUrl: string | null; coverVersion?: string | null } | null | undefined,
  width?: number,
): string | null {
  const base = book?.coverUrl;
  if (!base) return null;

  const params = new URLSearchParams();
  if (width) params.set('width', String(width));
  if (book.coverVersion) params.set('v', book.coverVersion);

  const path = width ? `${base}/thumbnail` : base;
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * The cover URL of a sibling edition named only by its id and cover version.
 * `coverVersion` null means the edition has no cover at all (the server omits
 * it for a coverless edition), so there is nothing to request.
 */
export function editionCoverImageUrl(
  editionId: string,
  coverVersion: string | null | undefined,
  width?: number,
): string | null {
  if (!coverVersion) return null;
  return coverImageUrl({ coverUrl: `/api/books/${editionId}/cover`, coverVersion }, width);
}

/** What a surface draws for a book: its own image, a sibling's, or none (a generated cover). */
export interface ResolvedCover {
  src: string | null;
  /** The image belongs to another edition of the same book. */
  borrowed: boolean;
}

interface CoverEdition {
  id: string;
  type?: string | null;
  coverVersion?: string | null;
}

/** The fields a cover is resolved from; `Book` satisfies it. */
interface CoverBook {
  id: string;
  coverUrl: string | null;
  coverVersion?: string | null;
  otherEditions?: readonly CoverEdition[] | null;
}

/**
 * The cover an edition without one borrows from its siblings, or null. A
 * book-shaped cover is preferred to an audiobook's, which is usually square;
 * then the id decides, so the choice holds still between reloads.
 */
export function borrowedCoverUrl(
  editions: readonly CoverEdition[] | null | undefined,
  editionId: string,
  width?: number,
): string | null {
  const isAudio = (edition: CoverEdition) => /^audio/i.test(edition.type ?? '');
  const lender = (editions ?? [])
    .filter((edition) => edition.id !== editionId && !!edition.coverVersion)
    .sort((a, b) => Number(isAudio(a)) - Number(isAudio(b)) || (a.id < b.id ? -1 : 1))[0];
  return lender ? editionCoverImageUrl(lender.id, lender.coverVersion, width) : null;
}

/**
 * A book's cover for display: its own, else a sibling edition's. Neither means
 * `BookCoverComponent` draws a generated cover. Resolved when shown and never
 * stored, so an upload or a removal is right at once on every edition. Where
 * the question is whether THIS edition has a cover (change, remove), read
 * `book.coverUrl` instead.
 */
export function resolveBookCover(book: CoverBook | null | undefined, width?: number): ResolvedCover {
  const own = coverImageUrl(book, width);
  if (own || !book) return { src: own, borrowed: false };
  const src = borrowedCoverUrl(book.otherEditions, book.id, width);
  return { src, borrowed: !!src };
}
