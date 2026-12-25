import { describe, expect, it } from 'vitest';

import type { Book, EditionSummaryDto } from '../core/dtos/book.dtos';
import {
  currentProgressLabel,
  openBookProgressLabel,
  resolveHomeDesk,
  type HomeBook,
} from './home-books';

function makeBook(overrides: Partial<Book> & { id: string }): Book {
  return {
    title: 'A Book',
    subtitle: null,
    author: 'An Author',
    editor: null,
    translator: null,
    narrator: null,
    description: null,
    type: 'ebook',
    edition: null,
    asin: null,
    duration: null,
    isbn: null,
    publisher: null,
    placeOfPublication: null,
    publishedDate: null,
    pageCount: null,
    language: null,
    categories: null,
    series: null,
    volumeNumber: null,
    createdAt: '2026-01-01T00:00:00Z',
    hasFile: true,
    fileName: 'book.epub',
    coverUrl: `/api/books/${overrides.id}/cover`,
    coverVersion: 'v1',
    collectionIds: [],
    lastLocation: null,
    progressPercent: 10,
    lastReadAt: '2026-12-01T10:00:00Z',
    rating: 0,
    isFavorite: false,
    personalReview: null,
    finishedAt: null,
    status: 0,
    ...overrides,
    id: overrides.id,
  };
}

function edition(overrides: Partial<EditionSummaryDto> & { id: string }): EditionSummaryDto {
  return {
    type: 'ebook',
    format: 'ebook',
    progressPercent: 0,
    finishedAt: null,
    lastReadAt: null,
    hasFile: true,
    fileName: 'book.epub',
    narrator: null,
    duration: null,
    edition: null,
    title: 'A Book',
    author: 'An Author',
    coverVersion: 'v1',
    ...overrides,
  };
}

function labels(books: readonly HomeBook[]): string[] {
  return books.map((book) => book.title);
}

describe('resolveHomeDesk', () => {
  it('takes the newest book as current and up to four others newest first', () => {
    const desk = resolveHomeDesk([
      makeBook({ id: 'b1', title: 'First', lastReadAt: '2026-12-05T10:00:00Z' }),
      makeBook({ id: 'b2', title: 'Second', lastReadAt: '2026-12-04T10:00:00Z' }),
      makeBook({ id: 'b3', title: 'Third', lastReadAt: '2026-12-03T10:00:00Z' }),
      makeBook({ id: 'b4', title: 'Fourth', lastReadAt: '2026-12-02T10:00:00Z' }),
      makeBook({ id: 'b5', title: 'Fifth', lastReadAt: '2026-12-01T10:00:00Z' }),
    ]);

    expect(desk.current?.id).toBe('b1');
    expect(labels(desk.open)).toEqual(['Second', 'Third', 'Fourth', 'Fifth']);
  });

  it('uses the last-read ready edition when the grouped representative is importing', () => {
    const importing = makeBook({
      id: 'importing',
      status: 1,
      hasFile: false,
      fileName: null,
      progressPercent: 0,
      lastReadAt: null,
      otherEditions: [
        edition({
          id: 'older',
          progressPercent: 20,
          lastReadAt: '2026-12-01T10:00:00Z',
          coverVersion: 'v-old',
        }),
        edition({
          id: 'ready',
          progressPercent: 40,
          lastReadAt: '2026-12-20T10:00:00Z',
          coverVersion: 'v-new',
          fileName: 'ready.epub',
        }),
      ],
    });
    const desk = resolveHomeDesk([importing]);

    expect(desk.current?.id).toBe('ready');
    expect(desk.current?.progressPercent).toBe(40);
    expect(desk.current?.coverSrc).toContain('/api/books/ready/cover/thumbnail');
    expect(desk.current?.coverSrc).toContain('v=v-new');
    expect(desk.open).toEqual([]);
  });

  it('leaves out books that are only importing', () => {
    const desk = resolveHomeDesk([
      makeBook({
        id: 'importing-only',
        status: 2,
        hasFile: false,
        fileName: null,
        progressPercent: 0,
        lastReadAt: null,
        otherEditions: [],
      }),
    ]);

    expect(desk.current).toBeNull();
    expect(desk.open).toEqual([]);
  });

  it('does not choose a download-only or fileless edition over a readable one for an importing work', () => {
    const importing = makeBook({
      id: 'importing',
      status: 1,
      hasFile: false,
      progressPercent: 0,
      lastReadAt: null,
      otherEditions: [
        edition({
          id: 'download-only',
          fileName: 'book.mobi',
          progressPercent: 30,
          lastReadAt: '2026-12-21T10:00:00Z',
        }),
        edition({
          id: 'readable',
          fileName: 'book.epub',
          progressPercent: 10,
          lastReadAt: '2026-12-01T10:00:00Z',
        }),
      ],
    });

    expect(resolveHomeDesk([importing]).current?.id).toBe('readable');
  });

  it('re-sorts resolved importing works by the chosen edition’s last read', () => {
    const importing = makeBook({
      id: 'importing',
      title: 'Importing Work',
      status: 1,
      hasFile: false,
      progressPercent: 0,
      lastReadAt: null,
      otherEditions: [
        edition({
          id: 'older-ready',
          progressPercent: 30,
          lastReadAt: '2026-11-01T10:00:00Z',
        }),
      ],
    });
    const newer = makeBook({
      id: 'newer',
      title: 'Newer',
      lastReadAt: '2026-12-20T10:00:00Z',
    });

    const desk = resolveHomeDesk([importing, newer]);
    expect(desk.current?.id).toBe('newer');
    expect(desk.open.map((book) => book.id)).toEqual(['older-ready']);
  });

  it('never keeps a finished edition as open', () => {
    const desk = resolveHomeDesk([
      makeBook({
        id: 'finished',
        finishedAt: '2026-12-01T00:00:00Z',
        lastReadAt: '2026-12-01T00:00:00Z',
      }),
    ]);
    expect(desk.current).toBeNull();
  });
});

describe('Home progress labels', () => {
  const book = (overrides: Partial<HomeBook>): HomeBook => ({
    id: 'b1',
    title: 'Book',
    author: 'Author',
    type: 'ebook',
    fileName: 'book.epub',
    hasFile: true,
    progressPercent: 0,
    lastReadAt: null,
    finishedAt: null,
    coverSrc: null,
    format: { format: 'Ebook', concept: 'ebook' },
    readable: true,
    ...overrides,
  });

  it('says Not started when there is no progress', () => {
    expect(currentProgressLabel(book({ progressPercent: 0 }))).toBe('Not started');
    expect(openBookProgressLabel(book({ progressPercent: 0 }))).toBe('Not started');
  });

  it('rounds the current book percent and names audiobooks clearly', () => {
    expect(currentProgressLabel(book({ progressPercent: 7.6 }))).toBe('8% read');
    expect(
      currentProgressLabel(
        book({ format: { format: 'Audiobook', concept: 'audiobook' }, progressPercent: 31 }),
      ),
    ).toBe('31% listened');
  });

  it('writes the format label and rounded percent on open rows', () => {
    expect(openBookProgressLabel(book({ progressPercent: 30.6 }))).toBe('Ebook · 31%');
    expect(
      openBookProgressLabel(
        book({ format: { format: 'Audiobook', concept: 'audiobook' }, progressPercent: 31 }),
      ),
    ).toBe('Audiobook · 31%');
    expect(
      openBookProgressLabel(
        book({ format: { format: 'PDF', concept: 'pdf' }, progressPercent: 55 }),
      ),
    ).toBe('PDF · 55%');
    expect(
      openBookProgressLabel(
        book({ format: { format: 'Physical', concept: 'physical' }, progressPercent: 12 }),
      ),
    ).toBe('Physical · 12%');
  });
});
