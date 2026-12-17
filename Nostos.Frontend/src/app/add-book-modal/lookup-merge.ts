/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Book, BookLookupMetadata, UpdateBookDto } from '../core/dtos/book.dtos';
import { languageName, sanitizeDate, sanitizeIsbn } from './book-form';

export interface LookupMergeResult {
  patch: Partial<UpdateBookDto>;
  filled: string[];
}

function text(value: string | null | undefined): string | null {
  const clean = value?.trim();
  return clean ? clean : null;
}

function blank(value: string | null | undefined): boolean {
  return value == null || value.trim() === '';
}

function blankCount(value: number | null | undefined): boolean {
  return value == null || !Number.isFinite(value) || value <= 0;
}

/**
 * Merge an ISBN lookup into an existing book for "Edit book" (#1926).
 *
 * A provider lookup describes the edition being looked up, but it never
 * replaces what the reader wrote:
 * - A description fills the book's description when the book has none;
 *   otherwise it fills the edition's own "About this edition" description when
 *   the edition has none. A subtitle follows the same rule with `subtitle` /
 *   `editionSubtitle`.
 * - Other book fields (`categories`, `series`, `volumeNumber`,
 *   `firstPublished`) fill only when the book's resolved value is empty.
 * - Edition fields (`publisher`, `placeOfPublication`, `publishedDate`,
 *   `edition`, `pageCount`, `language`, `isbn`, `editor`, `translator`,
 *   `narrator`, `asin`, `duration`) fill only when this edition's value is
 *   empty.
 *
 * Returns the update patch and the names of the fields it filled, in patch
 * order. Callers apply the patch through the normal book update path.
 */
export function mergeLookupIntoEdit(
  book: Book,
  lookup: BookLookupMetadata,
): LookupMergeResult {
  const patch: Partial<UpdateBookDto> = {};
  const filled: string[] = [];

  function fill<K extends keyof UpdateBookDto>(
    field: K,
    value: UpdateBookDto[K],
  ): void {
    patch[field] = value;
    filled.push(field);
  }

  const description = text(lookup.description);
  if (description) {
    if (blank(book.description)) {
      fill('description', description);
    } else if (blank(book.editionDescription)) {
      fill('editionDescription', description);
    }
  }

  const subtitle = text(lookup.subtitle);
  if (subtitle) {
    if (blank(book.subtitle)) {
      fill('subtitle', subtitle);
    } else if (blank(book.editionSubtitle)) {
      fill('editionSubtitle', subtitle);
    }
  }

  const categories = text(lookup.categories);
  if (categories && blank(book.categories)) {
    fill('categories', categories);
  }

  const series = text(lookup.series);
  if (series && blank(book.series)) {
    fill('series', series);
  }

  const volumeNumber = text(lookup.volumeNumber);
  if (volumeNumber && blank(book.volumeNumber)) {
    fill('volumeNumber', volumeNumber);
  }

  const firstPublished = text(lookup.firstPublished);
  if (firstPublished && blank(book.firstPublished)) {
    fill('firstPublished', firstPublished);
  }

  const publisher = text(lookup.publisher);
  if (publisher && blank(book.publisher)) {
    fill('publisher', publisher);
  }

  const placeOfPublication = text(lookup.placeOfPublication);
  if (placeOfPublication && blank(book.placeOfPublication)) {
    fill('placeOfPublication', placeOfPublication);
  }

  const rawPublishedDate = text(lookup.publishedDate);
  const publishedDate = rawPublishedDate ? sanitizeDate(rawPublishedDate) : null;
  if (publishedDate && blank(book.publishedDate)) {
    fill('publishedDate', publishedDate);
  }

  const edition = text(lookup.edition);
  if (edition && blank(book.edition)) {
    fill('edition', edition);
  }

  if (lookup.pageCount != null && !blankCount(lookup.pageCount) && blankCount(book.pageCount)) {
    fill('pageCount', lookup.pageCount);
  }

  const rawLanguage = text(lookup.language);
  const language = rawLanguage ? languageName(rawLanguage) : null;
  if (language && blank(book.language)) {
    fill('language', language);
  }

  const rawIsbn = text(lookup.isbn);
  const isbn = rawIsbn ? sanitizeIsbn(rawIsbn) : null;
  if (isbn && blank(book.isbn)) {
    fill('isbn', isbn);
  }

  const editor = text(lookup.editor);
  if (editor && blank(book.editor)) {
    fill('editor', editor);
  }

  const translator = text(lookup.translator);
  if (translator && blank(book.translator)) {
    fill('translator', translator);
  }

  const narrator = text(lookup.narrator);
  if (narrator && blank(book.narrator)) {
    fill('narrator', narrator);
  }

  const asin = text(lookup.asin);
  if (asin && blank(book.asin)) {
    fill('asin', asin);
  }

  const duration = text(lookup.duration);
  if (duration && blank(book.duration)) {
    fill('duration', duration);
  }

  return { patch, filled };
}
