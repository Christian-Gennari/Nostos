/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { coverImageUrl, editionCoverImageUrl } from '../core/cover-url';
import type { Book, EditionSummaryDto } from '../core/dtos/book.dtos';
import { bookCoverFormat, type BookCoverFormat } from '../ui/book-cover/book-cover.component';
import { sortOtherEditions } from './library-work-format';

/** At most front + two editions behind it; a fourth shows only in the glyphs. */
export const MAX_STACK_LAYERS = 3;

export interface EditionStackLayer {
  editionId: string;
  /** The 320px cover URL, or null when this edition has no cover (placeholder). */
  coverUrl: string | null;
  title: string;
  format: BookCoverFormat | null;
  isPrimary: boolean;
}

/** True when the work has at least one edition beside the card's own book. */
export function hasEditionStack(book: Book): boolean {
  return sortOtherEditions(book).length > 0;
}

/** Number of steps behind the front cover (1 for two editions, 2 for three or more). */
export function editionStackDepth(book: Book): number {
  if (!hasEditionStack(book)) return 0;
  return Math.min(1 + sortOtherEditions(book).length, MAX_STACK_LAYERS) - 1;
}

/** The cover URL for one edition in the stack, at the shelf's thumbnail width. */
function layerCoverUrl(edition: Book | EditionSummaryDto, isPrimary: boolean): string | null {
  if (isPrimary) {
    const primary = edition as Book;
    return primary.coverUrl ? coverImageUrl(primary, 320) : null;
  }
  return editionCoverImageUrl((edition as EditionSummaryDto).id, (edition as EditionSummaryDto).coverVersion, 320);
}

/**
 * The layers of a card's cover stack, front first, at most three.
 *
 * The front is the primary edition unless a glyph is being previewed, in which
 * case that glyph's edition comes forward. Behind it sit the remaining editions
 * in their stable order (the primary first once it is no longer in front, then
 * the sorted siblings). An edition without a cover keeps its place with the
 * same placeholder a single card uses, so hovering its glyph still brings that
 * edition to the front and the stack depth never jumps.
 */
export function editionStackLayers(book: Book, frontEditionId?: string | null): EditionStackLayer[] {
  const others = sortOtherEditions(book);
  if (!others.length) return [];

  const all: (Book | EditionSummaryDto)[] = [book, ...others];
  const frontId =
    frontEditionId && all.some((edition) => edition.id === frontEditionId) ? frontEditionId : book.id;
  const ordered = [
    ...all.filter((edition) => edition.id === frontId),
    ...all.filter((edition) => edition.id !== frontId),
  ].slice(0, MAX_STACK_LAYERS);

  return ordered.map((edition) => {
    const isPrimary = 'otherEditions' in edition;
    const summary = edition as EditionSummaryDto;
    const primary = edition as Book;
    return {
      editionId: edition.id,
      coverUrl: layerCoverUrl(edition, isPrimary),
      title: isPrimary ? primary.title : summary.title || book.title,
      format: bookCoverFormat(edition),
      isPrimary,
    };
  });
}
