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
