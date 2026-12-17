/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import type { Book, BookLookupMetadata } from '../core/dtos/book.dtos';
import { mergeLookupIntoEdit } from './lookup-merge';

function emptyBook(overrides: Partial<Book> = {}): Book {
  return {
    id: 'book-1',
    title: 'The Republic',
    subtitle: null,
    author: 'Plato',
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
    fileName: 'republic.epub',
    coverUrl: null,
    collectionIds: [],
    lastLocation: null,
    progressPercent: 0,
    lastReadAt: null,
    rating: 0,
    isFavorite: false,
    personalReview: null,
    finishedAt: null,
    editionDescription: null,
    editionSubtitle: null,
    firstPublished: null,
    ...overrides,
  };
}

function lookup(overrides: Partial<BookLookupMetadata> = {}): BookLookupMetadata {
  return {
    title: 'The Republic',
    subtitle: null,
    author: 'Plato',
    editor: null,
    translator: null,
    narrator: null,
    description: null,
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
    firstPublished: null,
    ...overrides,
  };
}

describe('mergeLookupIntoEdit', () => {
  it('fills empty edition and book fields from the lookup', () => {
    const result = mergeLookupIntoEdit(
      emptyBook(),
      lookup({
        description: 'A dialogue on justice.',
        subtitle: 'A new translation',
        categories: 'Philosophy, Politics',
        series: 'Penguin Classics',
        volumeNumber: '2',
        firstPublished: '380 BC',
        publisher: 'Penguin',
        placeOfPublication: 'London',
        publishedDate: '2000',
        edition: 'Penguin Classics',
        pageCount: 176,
        language: 'eng',
        isbn: '9780140449136',
      }),
    );

    expect(result.patch).toEqual({
      description: 'A dialogue on justice.',
      subtitle: 'A new translation',
      categories: 'Philosophy, Politics',
      series: 'Penguin Classics',
      volumeNumber: '2',
      firstPublished: '380 BC',
      publisher: 'Penguin',
      placeOfPublication: 'London',
      publishedDate: '2000',
      edition: 'Penguin Classics',
      pageCount: 176,
      language: 'English',
      isbn: '9780140449136',
    });
    expect(result.filled).toEqual(Object.keys(result.patch));
  });

  it('never replaces what the reader wrote on the book or the edition', () => {
    const result = mergeLookupIntoEdit(
      emptyBook({
        description: 'My own blurb',
        editionDescription: 'About my copy',
        subtitle: 'My subtitle',
        editionSubtitle: 'My edition subtitle',
        categories: 'My genres',
        series: 'My series',
        volumeNumber: '1',
        firstPublished: '390 BC',
        publisher: 'My publisher',
        placeOfPublication: 'My place',
        publishedDate: '1999',
        edition: 'My edition',
        pageCount: 300,
        language: 'German',
        isbn: '9780000000002',
        editor: 'My editor',
        translator: 'My translator',
        narrator: 'My narrator',
        asin: 'B000000001',
        duration: '2:00:00',
      }),
      lookup({
        description: 'Provider blurb',
        subtitle: 'Provider subtitle',
        categories: 'Provider genres',
        series: 'Provider series',
        volumeNumber: '9',
        firstPublished: '380 BC',
        publisher: 'Provider publisher',
        placeOfPublication: 'Provider place',
        publishedDate: '2000',
        edition: 'Provider edition',
        pageCount: 176,
        language: 'eng',
        isbn: '9780140449136',
        editor: 'Provider editor',
        translator: 'Provider translator',
        narrator: 'Provider narrator',
        asin: 'B000000002',
        duration: '3:00:00',
      }),
    );

    expect(result).toEqual({ patch: {}, filled: [] });
  });

  it('puts the lookup description on the edition when the book already has one', () => {
    const result = mergeLookupIntoEdit(
      emptyBook({ description: 'The reader wrote this.' }),
      lookup({ description: 'A provider blurb for this edition.' }),
    );

    expect(result.patch).toEqual({
      editionDescription: 'A provider blurb for this edition.',
    });
    expect(result.filled).toEqual(['editionDescription']);
  });

  it('keeps the reader description when the edition already has its own blurb', () => {
    const result = mergeLookupIntoEdit(
      emptyBook({
        description: 'The reader wrote this.',
        editionDescription: 'This edition has its own blurb.',
      }),
      lookup({ description: 'A provider blurb.' }),
    );

    expect(result).toEqual({ patch: {}, filled: [] });
  });

  it('puts the lookup subtitle on the edition when the book already has one', () => {
    const result = mergeLookupIntoEdit(
      emptyBook({ subtitle: 'The reader subtitle' }),
      lookup({ subtitle: 'A provider subtitle for this edition' }),
    );

    expect(result.patch).toEqual({
      editionSubtitle: 'A provider subtitle for this edition',
    });
    expect(result.filled).toEqual(['editionSubtitle']);
  });

  it('fills book fields only when the book has none', () => {
    const result = mergeLookupIntoEdit(
      emptyBook({ categories: 'Fiction', volumeNumber: '1' }),
      lookup({
        categories: 'Philosophy',
        series: 'Classics',
        volumeNumber: '4',
        firstPublished: '380 BC',
      }),
    );

    expect(result.patch).toEqual({
      series: 'Classics',
      firstPublished: '380 BC',
    });
    expect(result.filled).toEqual(['series', 'firstPublished']);
  });

  it('ignores blank lookup values and does not fill a blank page count', () => {
    const result = mergeLookupIntoEdit(
      emptyBook(),
      lookup({
        description: '   ',
        subtitle: '',
        publisher: '  ',
        publishedDate: '',
        pageCount: 0,
        language: ' ',
        isbn: '',
      }),
    );

    expect(result).toEqual({ patch: {}, filled: [] });
  });

  it('sanitizes the lookup ISBN and published date', () => {
    const result = mergeLookupIntoEdit(
      emptyBook(),
      lookup({
        isbn: '978-0-14-044913-6',
        publishedDate: '2000',
      }),
    );

    expect(result.patch).toEqual({
      isbn: '9780140449136',
      publishedDate: '2000',
    });
  });
});
