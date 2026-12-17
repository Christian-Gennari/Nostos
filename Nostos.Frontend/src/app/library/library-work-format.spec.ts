import {
  MAX_EDITION_GLYPHS,
  workFormatGlyphs,
  workFormatType,
  workFormatsTooltip,
} from './library-work-format';
import type { Book, EditionSummaryDto } from '../core/dtos/book.dtos';

const edition = (overrides: Record<string, unknown>) => overrides as unknown as EditionSummaryDto;

describe('library work formats', () => {
  it('names one edition format from its type, then its declared format, then its file', () => {
    expect(workFormatType(edition({ type: 'audiobook' }))).toBe('audio');
    expect(workFormatType(edition({ type: 'audio', format: null }))).toBe('audio');
    expect(workFormatType(edition({ type: 'physical' }))).toBe('physical');
    expect(workFormatType(edition({ type: 'ebook', fileName: 'paper.pdf' }))).toBe('pdf');
    expect(workFormatType(edition({ type: 'ebook', format: 'pdf' }))).toBe('pdf');
    expect(workFormatType(edition({ type: 'ebook', fileName: 'book.epub' }))).toBe('epub');
  });

  it('draws one glyph per edition in the shelf’s fixed format order, each naming its edition', () => {
    const audiobook = edition({ id: 'audio-1', type: 'audiobook' });
    const glyphs = workFormatGlyphs({
      id: 'book-1',
      type: 'ebook',
      fileName: null,
      otherEditions: [
        { id: 'pdf-1', type: 'ebook', fileName: 'notes.pdf' },
        audiobook,
        { id: 'epub-2', type: 'ebook', fileName: null },
      ],
    } as unknown as Book);

    expect(glyphs.map((glyph) => glyph.type)).toEqual(['audio', 'epub', 'epub', 'pdf']);
    expect(glyphs.map((glyph) => glyph.icon)).toEqual([
      'headphones',
      'book-open',
      'book-open',
      'file-text',
    ]);
    expect(glyphs.map((glyph) => glyph.editionId)).toEqual([
      'audio-1',
      'book-1',
      'epub-2',
      'pdf-1',
    ]);
    expect(glyphs.map((glyph) => glyph.label)).toEqual(['Audiobook', 'Ebook', 'Ebook', 'PDF']);
    expect(glyphs.map((glyph) => glyph.openLabel)).toEqual([
      'Open the audiobook edition',
      'Open the ebook edition',
      'Open the ebook edition',
      'Open the PDF edition',
    ]);
  });

  it('names each format once in the tooltip even when two editions share it', () => {
    const twoEbooks = {
      id: 'book-1',
      type: 'ebook',
      fileName: null,
      otherEditions: [
        { id: 'audio-1', type: 'audiobook' },
        { id: 'epub-2', type: 'ebook', fileName: null },
      ],
    } as unknown as Book;

    expect(workFormatsTooltip(twoEbooks)).toBe('Available in Audiobook, Ebook');
  });

  it('caps the glyphs at MAX_EDITION_GLYPHS so a many-edition badge stays a capsule', () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      edition({ id: `e${index}`, type: 'ebook' }),
    );
    const glyphs = workFormatGlyphs({
      id: 'book-1',
      type: 'ebook',
      fileName: null,
      otherEditions: many,
    } as unknown as Book);

    expect(MAX_EDITION_GLYPHS).toBe(5);
    expect(glyphs).toHaveLength(MAX_EDITION_GLYPHS);
    expect(new Set(glyphs.map((glyph) => glyph.editionId)).size).toBe(MAX_EDITION_GLYPHS);
  });

  it('names a single-format work once, and its tooltip reads as a sentence', () => {
    const single = {
      id: 'book-1',
      type: 'ebook',
      fileName: null,
      otherEditions: [],
    } as unknown as Book;

    expect(workFormatGlyphs(single).map((glyph) => glyph.type)).toEqual(['epub']);
    expect(workFormatGlyphs(single)[0].editionId).toBe('book-1');
    expect(workFormatsTooltip(single)).toBe('Available in Ebook');
  });

  it('survives a work whose editions list is missing', () => {
    expect(
      workFormatGlyphs({ id: 'p1', type: 'physical' } as unknown as Book).map((g) => g.type),
    ).toEqual(['physical']);
  });
});
