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

  it('shrinks the type for long titles and long words', () => {
    expect(coverTitleSize('Walden')).toBe(13);
    expect(coverTitleSize('Antidisestablishmentarianism')).toBeLessThan(6.1);
    expect(coverTitleSize('A very long title that runs on for well over forty-five characters')).toBe(9.5);
  });
});
