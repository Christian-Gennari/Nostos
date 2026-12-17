/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { BOOK_FORMAT_LABEL } from '../core/book-format';
import type { Book, EditionSummaryDto } from '../core/dtos/book.dtos';
import { NOSTOS_CONCEPTS } from '../ui/icon/nostos-concepts';
import type { NostosIconName } from '../ui/icon/nostos-icons';

/**
 * The formats a WORK is available in, drawn by the Library's card and row.
 *
 * Why this lives outside `Library`: both views show the same thing — a work with
 * several editions names every edition's format as a glyph, each button opening
 * that edition and bringing its cover to the front of the stack — and the shelf
 * used to own the mapping, the glyph list and the tooltip sentence inside a
 * 1,400-line component. It is pure data: given a book and its other editions,
 * which editions exist and in what order. Nothing here reads a signal or touches
 * the DOM.
 */

/** The four shapes a Nostos book can be, as the badge groups them. */
export type WorkFormatType = 'audio' | 'epub' | 'pdf' | 'physical';

export interface WorkFormatGlyph {
  type: WorkFormatType;
  /** A Nostos glyph NAME, not icon data: the badge asks for an icon, it does not own one. */
  icon: NostosIconName;
  label: string;
  /** The edition this glyph stands for: opens it and fronts its cover on hover. */
  editionId: string;
  /** The button's accessible name, e.g. "Open the audiobook edition". */
  openLabel: string;
}

/** The shelf's fixed format order: audio, ebook, PDF, physical. */
const FORMAT_ORDER: readonly WorkFormatType[] = ['audio', 'epub', 'pdf', 'physical'];

/**
 * Every glyph a badge can draw, in the order the shelf has always drawn them.
 *
 * Format icons come from the semantic registry, so a format means the same glyph
 * here, in the book row and in the audio reader.
 */
const WORK_FORMAT_GLYPHS: Readonly<
  Record<WorkFormatType, { icon: NostosIconName; label: string; openLabel: string }>
> = {
  audio: { icon: NOSTOS_CONCEPTS.audiobook, label: 'Audiobook', openLabel: 'Open the audiobook edition' },
  epub: {
    icon: NOSTOS_CONCEPTS.ebook,
    label: BOOK_FORMAT_LABEL.ebook,
    openLabel: 'Open the ebook edition',
  },
  pdf: { icon: NOSTOS_CONCEPTS.pdf, label: 'PDF', openLabel: 'Open the PDF edition' },
  physical: {
    icon: NOSTOS_CONCEPTS.physical,
    label: 'Physical book',
    openLabel: 'Open the physical book edition',
  },
};

/**
 * One glyph per edition, so a work with two EPUBs still lets the reader reach
 * either one. A work with a great many editions keeps the badge (and its touch
 * hit area) a capsule: after this many editions the remaining ones stay in the
 * stack's sibling order but have no glyph of their own.
 */
export const MAX_EDITION_GLYPHS = 5;

/**
 * Which of the four shapes one edition is. The book's own `type` wins, then the
 * declared format, then the file extension: a PDF is an ebook with a `.pdf` file,
 * and the shelf has always drawn it as a PDF.
 */
export function workFormatType(edition: Book | EditionSummaryDto): WorkFormatType {
  const type = edition.type.toLowerCase();
  const format = 'format' in edition ? edition.format?.trim().toLowerCase() : undefined;
  const extension = edition.fileName?.split('.').pop()?.trim().toLowerCase();

  if (type === 'audiobook' || type === 'audio' || format === 'audiobook' || format === 'audio') {
    return 'audio';
  }
  if (type === 'physical' || format === 'physical') return 'physical';
  if (extension === 'pdf' || format === 'pdf' || type === 'pdf') return 'pdf';
  return 'epub';
}

/** Position of a format in the shelf's fixed glyph order. */
export function workFormatRank(type: WorkFormatType): number {
  return FORMAT_ORDER.indexOf(type);
}

/**
 * The other editions in the stable order the stack and the glyphs use: format
 * order (audio, ebook, PDF, physical) then id, so the server's row order cannot
 * reshuffle a stack between reloads. The primary edition is never in this list;
 * callers put it in front themselves.
 */
export function sortOtherEditions(book: Book): EditionSummaryDto[] {
  const others = [...(book.otherEditions ?? [])].filter((edition) => edition.id !== book.id);
  return others.sort(
    (a, b) =>
      workFormatRank(workFormatType(a)) - workFormatRank(workFormatType(b)) ||
      a.id.localeCompare(b.id),
  );
}

/** The primary edition followed by its siblings in their stable order. */
export function workEditions(book: Book): (Book | EditionSummaryDto)[] {
  return [book, ...sortOtherEditions(book)];
}

/** The formats this work is available in, as the badge draws them. */
export function workFormatGlyphs(book: Book): WorkFormatGlyph[] {
  return workEditions(book)
    .map((edition, index) => ({ edition, index, type: workFormatType(edition) }))
    .sort(
      (a, b) => workFormatRank(a.type) - workFormatRank(b.type) || a.index - b.index,
    )
    .slice(0, MAX_EDITION_GLYPHS)
    .map(({ edition, type }) => ({
      type,
      ...WORK_FORMAT_GLYPHS[type],
      editionId: edition.id,
    }));
}

/** The badge's tooltip: "Available in Audiobook, Ebook" (one per format, shelf order). */
export function workFormatsTooltip(book: Book): string {
  const present = new Set(workEditions(book).map((edition) => workFormatType(edition)));
  const labels = FORMAT_ORDER.filter((type) => present.has(type)).map(
    (type) => WORK_FORMAT_GLYPHS[type].label,
  );
  return `Available in ${labels.join(', ')}`;
}
