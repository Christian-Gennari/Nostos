import { describe, expect, it } from 'vitest';

import { canOpenReader, isDownloadOnlyBook } from './book-readability';

describe('book readability', () => {
  it('opens an edition with a file the reader can open', () => {
    expect(canOpenReader({ type: 'ebook', fileName: 'book.epub', hasFile: true })).toBe(true);
    expect(canOpenReader({ type: 'ebook', fileName: 'book.pdf', hasFile: true })).toBe(true);
    expect(canOpenReader({ type: 'audiobook', fileName: 'book.m4b', hasFile: true })).toBe(true);
    expect(canOpenReader({ type: 'audiobook', fileName: null, hasFile: true })).toBe(true);
  });

  it('keeps paper books and editions without a file on the book page', () => {
    expect(canOpenReader({ type: 'physical', fileName: null, hasFile: false })).toBe(false);
    expect(canOpenReader({ type: 'ebook', fileName: null, hasFile: false })).toBe(false);
    expect(canOpenReader(null)).toBe(false);
  });

  it('keeps download-only files on the book page', () => {
    for (const fileName of ['notes.txt', 'book.mobi', 'book.azw3', 'BOOK.MOBI']) {
      expect(isDownloadOnlyBook({ type: 'ebook', fileName, hasFile: true })).toBe(true);
      expect(canOpenReader({ type: 'ebook', fileName, hasFile: true })).toBe(false);
    }
    expect(isDownloadOnlyBook({ type: 'audiobook', fileName: 'x.mobi', hasFile: true })).toBe(false);
  });
});
