import { borrowedCoverUrl, coverImageUrl, resolveBookCover } from './cover-url';

describe('coverImageUrl', () => {
  const book = { coverUrl: '/api/books/b1/cover', coverVersion: 'abc123' };

  it('is null without a cover', () => {
    expect(coverImageUrl(null)).toBeNull();
    expect(coverImageUrl({ coverUrl: null, coverVersion: 'abc123' })).toBeNull();
  });

  it('names the cover version so the image can be cached for good', () => {
    expect(coverImageUrl(book)).toBe('/api/books/b1/cover?v=abc123');
  });

  it('asks for a thumbnail of the given width', () => {
    expect(coverImageUrl(book, 320)).toBe('/api/books/b1/cover/thumbnail?width=320&v=abc123');
  });

  it('falls back to the revalidated URL when the book carries no version', () => {
    expect(coverImageUrl({ coverUrl: '/api/books/b1/cover' })).toBe('/api/books/b1/cover');
    expect(coverImageUrl({ coverUrl: '/api/books/b1/cover', coverVersion: null }, 640)).toBe(
      '/api/books/b1/cover/thumbnail?width=640',
    );
  });
});

describe('resolveBookCover', () => {
  const ebook = { id: 'b', type: 'ebook', coverVersion: 'v2' };
  const audio = { id: 'a', type: 'audiobook', coverVersion: 'v1' };

  it('prefers the edition\'s own cover', () => {
    const book = { id: 'x', coverUrl: '/api/books/x/cover', coverVersion: 'v0', otherEditions: [ebook] };
    expect(resolveBookCover(book)).toEqual({ src: '/api/books/x/cover?v=v0', borrowed: false });
  });

  it('borrows a sibling\'s, a book-shaped one before an audiobook\'s', () => {
    const book = { id: 'x', coverUrl: null, otherEditions: [audio, ebook] };
    expect(resolveBookCover(book, 320)).toEqual({
      src: '/api/books/b/cover/thumbnail?width=320&v=v2',
      borrowed: true,
    });
  });

  it('has no image when no edition has one, and never lends an edition its own', () => {
    const book = { id: 'x', coverUrl: null, otherEditions: [{ id: 'y', coverVersion: null }] };
    expect(resolveBookCover(book)).toEqual({ src: null, borrowed: false });
    expect(resolveBookCover(null)).toEqual({ src: null, borrowed: false });
    expect(borrowedCoverUrl([ebook], 'b')).toBeNull();
  });
});
