import { OcrWord } from './page-ocr';
import { findOnPage, framePhoto, penStrokes, sentenceAt, sentences, tapWord } from './page-words';

/** Lines of a page; an empty line starts a paragraph. */
function page(...lines: string[]): OcrWord[] {
  const words: OcrWord[] = [];
  let paragraph = 0;
  lines.forEach((text, line) => {
    if (!text) paragraph++;
    text.split(' ').filter(Boolean).forEach((word, i) => {
      const left = 0.2 + i * 0.05;
      const box = { left, top: 0.2 + line * 0.05, right: left + 0.04, bottom: 0.23 + line * 0.05 };
      words.push({ text: word, confidence: 90, paragraph, line, box });
    });
  });
  return words;
}

const dreams = page(
  'But these are all golden dreams. Oh, tell',
  'me, who was it first announced his own inter-',
  'ests? "No!" cried Mr. Smith. He left.',
  '',
  'A new page',
);
const text = (range: { from: number; to: number } | null) =>
  range && dreams.slice(range.from, range.to + 1).map((word) => word.text).join(' ');

describe('a page by sentences (issue #2085)', () => {
  it('finds the whole sentence, over lines, titles and speech', () => {
    expect(text(sentenceAt(dreams, 9))).toBe('Oh, tell me, who was it first announced his own inter- ests?');
    expect(sentences(dreams).map(text)).toEqual([
      'But these are all golden dreams.',
      'Oh, tell me, who was it first announced his own inter- ests?',
      '"No!" cried Mr. Smith.',
      'He left.',
      'A new page',
    ]);
  });

  it('a tap marks, a second keeps more, one inside narrows and one on the last lets go', () => {
    const first = tapWord(dreams, null, 2);
    expect(text(first)).toBe('But these are all golden dreams.');
    const both = tapWord(dreams, first, 8);
    expect(both).toEqual({ from: 0, to: sentenceAt(dreams, 8).to });
    expect(tapWord(dreams, both, 1)).toEqual(first);
    expect(tapWord(dreams, first, 1)).toBeNull();
  });

  it('finds a quote from the ebook among misread and broken words', () => {
    expect(text(findOnPage(dreams, 'who was it first anounced his own interests?'))).toBe(
      'who was it first announced his own inter- ests?',
    );
    const ends = page('Before. Bur these are all golden dreamt After');
    expect(findOnPage(ends, 'But these are all golden days.')).toEqual({ from: 1, to: 6 });
    expect(findOnPage(dreams, 'Something else that is not here at all')).toBeNull();
    expect(findOnPage([], 'Oh')).toBeNull();
  });
});

describe('the photo in view (issue #2085)', () => {
  it('draws one stroke for each line', () => {
    const strokes = penStrokes(dreams, sentenceAt(dreams, 9), 1000, 1000);
    expect(strokes.length).toBe(3);
    expect(strokes[0].points.split(' ').length).toBe(4);
  });

  it('closes in on the text and fills the view', () => {
    const frame = framePhoto(dreams, { width: 1000, height: 1500 }, { width: 400, height: 600 });
    expect(frame.width).toBeGreaterThan(400);
    expect(frame.left).toBeLessThan(0);
    expect(frame.pageHeight).toBeGreaterThanOrEqual(599.9);
    expect(framePhoto([], { width: 1000, height: 1500 }, { width: 400, height: 600 })).toMatchObject({ left: 0, width: 400 });
  });
});
