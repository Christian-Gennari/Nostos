/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { formatOf } from './book-format';
import type { Book } from './dtos/book.dtos';

/** What the reader chose when an edition flips to Finished. */
export type FinishEditionsChoice = 'all' | 'only' | 'cancel';

/** The three-way question's wording, shared by every surface that finishes an edition. */
export interface FinishEditionsPrompt {
  heading: string;
  description: string;
  confirmLabel: string;
  secondaryLabel: string;
  cancelLabel: string;
}

/** The fields the wording needs, from either a full Book or an edition summary. */
export interface FinishEditionFacts {
  id: string;
  type: string;
  format?: string | null;
  fileName?: string | null;
  edition?: string | null;
  publishedDate?: string | null;
  finishedAt?: string | null;
}

/** The fields the decision needs: a book and the editions beside it. */
export interface FinishEditionsBookFacts {
  id: string;
  otherEditions?: readonly FinishEditionFacts[] | null;
}

/**
 * The other editions that have not been finished yet. The edition on screen is
 * never one of them, even if a hand-built book lists it in `otherEditions`.
 */
export function unfinishedOtherEditions<E extends { id: string; finishedAt?: string | null }>(
  book: { id: string; otherEditions?: readonly E[] | null },
): E[] {
  return (book.otherEditions ?? []).filter(
    (edition) => edition.id !== book.id && !edition.finishedAt,
  );
}

/** Every edition id "Finish all editions" marks finished: this one, then the unfinished others. */
export function finishTargetIds(book: {
  id: string;
  otherEditions?: readonly { id: string; finishedAt?: string | null }[] | null;
}): string[] {
  return [...new Set([book.id, ...unfinishedOtherEditions(book).map((edition) => edition.id)])];
}

/**
 * Display names for a list of editions, as the book page names formats.
 * A shared format gets its edition/year detail (or a copy number) so two
 * Ebooks never read as "Ebook and Ebook".
 */
export function editionLabels(editions: readonly FinishEditionFacts[]): string[] {
  const base = editions.map(
    (edition) =>
      formatOf({ type: edition.type, format: edition.format, fileName: edition.fileName }).format,
  );
  const counts = new Map<string, number>();
  for (const name of base) counts.set(name, (counts.get(name) ?? 0) + 1);

  const seen = new Map<string, number>();
  return base.map((name, index) => {
    if ((counts.get(name) ?? 0) === 1) return name;
    const edition = editions[index].edition?.trim();
    const year = editions[index].publishedDate?.match(/\b(\d{4})\b/)?.[1];
    const detail = edition || year;
    if (detail) return `${name} (${detail})`;
    const copy = (seen.get(name) ?? 0) + 1;
    seen.set(name, copy);
    return `${name} ${copy}`;
  });
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The wording for the "Finish the other editions too?" question, or null when nothing asks. */
export function finishEditionsPrompt(book: FinishEditionsBookFacts): FinishEditionsPrompt | null {
  const others = unfinishedOtherEditions(book);
  if (others.length === 0) return null;
  const names = editionLabels(others);
  return {
    heading: 'Finish the other editions too?',
    description: `${joinNames(names)} ${names.length === 1 ? 'is' : 'are'} not finished.`,
    confirmLabel: 'Finish all editions',
    secondaryLabel: 'Only this edition',
    cancelLabel: 'Cancel',
  };
}

/**
 * Applies the optimistic "finished" state to a book and its edition summaries.
 * Untouched books (such as unrelated shelf rows) are returned as the same ref.
 */
export function markEditionsFinished(
  book: Book,
  ids: readonly string[],
  finishedAt: string,
): Book {
  const targets = new Set(ids);
  const bookChanged =
    targets.has(book.id) && (!book.finishedAt || book.progressPercent !== 100);
  const nextBook = bookChanged
    ? {
        ...book,
        finishedAt: book.finishedAt ?? finishedAt,
        progressPercent: 100,
      }
    : book;

  let otherChanged = false;
  const nextOthers = book.otherEditions?.map((edition) => {
    if (!targets.has(edition.id)) return edition;
    if (edition.finishedAt && edition.progressPercent === 100) return edition;
    otherChanged = true;
    return {
      ...edition,
      finishedAt: edition.finishedAt ?? finishedAt,
      progressPercent: 100,
    };
  });

  if (!bookChanged && !otherChanged) return book;
  return {
    ...nextBook,
    ...(otherChanged && nextOthers ? { otherEditions: nextOthers } : {}),
  };
}

/** One edition write's answer, named so responses can be matched back to their edition. */
export interface FinishedEditionUpdate {
  id: string;
  book: Book;
}

/**
 * Reconciles server answers onto a book (and, for a shelf row, onto any
 * sibling rows' summaries). When a response is not for this row and no
 * summary changed, the input row stays the same reference.
 */
export function mergeFinishedUpdates(
  book: Book,
  updates: readonly FinishedEditionUpdate[],
): Book {
  const byId = new Map(updates.map((update) => [update.id, update.book]));
  const self = byId.get(book.id);

  let otherChanged = false;
  const nextOthers = book.otherEditions?.map((edition) => {
    const updated = byId.get(edition.id);
    if (!updated) return edition;
    const finishedAt = updated.finishedAt ?? edition.finishedAt;
    const progressPercent = updated.finishedAt ? 100 : updated.progressPercent;
    if (finishedAt === edition.finishedAt && progressPercent === edition.progressPercent) {
      return edition;
    }
    otherChanged = true;
    return { ...edition, finishedAt, progressPercent };
  });

  if (!self && !otherChanged) return book;
  const base = self ?? book;
  if (book.otherEditions) {
    return {
      ...base,
      otherEditions: otherChanged && nextOthers ? nextOthers : book.otherEditions,
    };
  }
  return base;
}
