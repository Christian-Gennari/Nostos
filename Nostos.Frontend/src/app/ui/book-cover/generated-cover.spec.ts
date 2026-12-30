import { coverCloth, coverMonogram, coverTitleSize } from './generated-cover';

describe('generated cover', () => {
  // The Android app asserts the same table (GeneratedCoverTest.kt).
  it('binds a title in the same cloth on every surface', () => {
    expect(['Meditations', 'Walden', 'The Brothers Karamazov', 'Röda rummet', '罪と罰'].map(coverCloth)).toEqual(
      [7, 3, 6, 5, 6],
    );
    expect(coverCloth('  the  BROTHERS Karamazov ')).toBe(coverCloth('The Brothers Karamazov'));
  });

  it('takes the first letter or digit as the monogram', () => {
    expect(coverMonogram('“walden”')).toBe('W');
    expect(coverMonogram('1984')).toBe('1');
    expect(coverMonogram('…')).toBe('…');
  });

  it('skips a leading article in the monogram', () => {
    const titles = ['The Old Man and the Sea', 'The Metamorphosis', 'A Room of One’s Own', '“The Dead”', 'Den allvarsamma leken', 'L’Étranger'];
    expect(titles.map(coverMonogram)).toEqual(['O', 'M', 'R', 'D', 'A', 'É']);
    // Not an article: the whole title, part of a word, or an initial.
    expect(['The', 'A', 'Theogony', 'Ansichten', 'A. B. C.'].map(coverMonogram)).toEqual(['T', 'A', 'T', 'A', 'A']);
  });

  it('shrinks the type for long titles and long words', () => {
    expect(coverTitleSize('Walden')).toBe(13);
    expect(coverTitleSize('Antidisestablishmentarianism')).toBeLessThan(6.1);
    expect(coverTitleSize('A very long title that runs on for well over forty-five characters')).toBe(9.5);
  });
});
