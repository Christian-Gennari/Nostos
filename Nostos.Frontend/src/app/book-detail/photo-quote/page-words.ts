import { OcrWord } from './page-ocr';

/** Words `from`..`to` of a page, inclusive. */
export interface WordRange {
  from: number;
  to: number;
}

const SENTENCE_END = /[.!?…]["'”’»)\]]*$/;
const INITIAL = /^["'“‘«(]*\p{Lu}\.$/u;
const TITLES = new Set([
  'mr.', 'mrs.', 'ms.', 'dr.', 'st.', 'prof.', 'hr.', 'fr.', 'nr.', 'no.', 'vol.', 'cf.', 't.ex.', 'bl.a.', 'e.g.', 'i.e.',
]);

function endsSentence(words: readonly OcrWord[], index: number): boolean {
  const word = words[index];
  const next = words[index + 1];
  if (!next || next.paragraph !== word.paragraph) return true;
  if (!SENTENCE_END.test(word.text)) return false;
  if (INITIAL.test(word.text) || TITLES.has(word.text.toLowerCase())) return false;
  // "Oh!" she said: the sentence goes on in lower case.
  return !/^[^\p{L}\p{N}]*\p{Ll}/u.test(next.text);
}

/** The sentence that holds the word at `index`. */
export function sentenceAt(words: readonly OcrWord[], index: number): WordRange {
  let from = index;
  while (from > 0 && !endsSentence(words, from - 1)) from--;
  let to = index;
  while (to < words.length - 1 && !endsSentence(words, to)) to++;
  return { from, to };
}

/** Every sentence of the page, in order. */
export function sentences(words: readonly OcrWord[]): WordRange[] {
  const found: WordRange[] = [];
  for (let next = 0; next < words.length; next = found[found.length - 1].to + 1) found.push(sentenceAt(words, next));
  return found;
}

/**
 * What a tap on a word marks: its whole sentence. A tap outside what is marked
 * keeps everything up to there, one inside narrows it to that sentence, and a
 * tap on the only marked sentence lets it go.
 */
export function tapWord(words: readonly OcrWord[], marked: WordRange | null, index: number): WordRange | null {
  const sentence = sentenceAt(words, index);
  if (!marked) return sentence;
  if (marked.from === sentence.from && marked.to === sentence.to) return null;
  if (index >= marked.from && index <= marked.to) return sentence;
  return { from: Math.min(marked.from, sentence.from), to: Math.max(marked.to, sentence.to) };
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** A word broken over two lines: "inter-" and "ests". */
function isBroken(word: OcrWord, next: OcrWord | undefined): boolean {
  return (
    !!next &&
    next.line !== word.line &&
    next.paragraph === word.paragraph &&
    /\p{L}[-\u00AD‐]$/u.test(word.text) &&
    /^\p{Ll}/u.test(next.text)
  );
}

/** Equal, or one letter apart when the word is long enough for a misread. */
function alike(one: string, other: string): boolean {
  if (one === other) return true;
  const [short, long] = one.length <= other.length ? [one, other] : [other, one];
  if (short.length < 4 || long.length - short.length > 1) return false;
  let same = 0;
  while (same < short.length && short[same] === long[same]) same++;
  return short.slice(short.length === long.length ? same + 1 : same) === long.slice(same + 1);
}

const MATCH = 2;
const MISS = -1;
const MAX_LOST = 2;

/**
 * Where `quote` stands among the words of the page, or null when it does not
 * stand there. The quote can come from an ebook while the words were read from
 * a photo, so a few that differ do not matter.
 */
export function findOnPage(words: readonly OcrWord[], quote: string): WordRange | null {
  // A broken word counts as one, held by both halves.
  const page: { text: string; from: number; to: number }[] = [];
  for (let i = 0; i < words.length; i++) {
    const broken = isBroken(words[i], words[i + 1]);
    const text = plain(words[i].text + (broken ? words[i + 1].text : ''));
    if (text) page.push({ text, from: i, to: broken ? i + 1 : i });
    if (broken) i++;
  }
  const wanted = quote.split(/\s+/).map(plain).filter(Boolean);
  if (page.length === 0 || wanted.length === 0) return null;

  // Smith-Waterman: the stretch of the page that agrees with the quote best.
  interface Cell {
    score: number;
    start: number;
    /** How many words of the quote came before the first that agreed. */
    head: number;
    agreed: number;
  }
  const none: Cell = { score: 0, start: -1, head: 0, agreed: 0 };
  let above: Cell[] = Array(wanted.length + 1).fill(none);
  let best = none;
  let end = -1;
  let tail = 0;
  for (let row = 0; row < page.length; row++) {
    const cells: Cell[] = [none];
    for (let column = 1; column <= wanted.length; column++) {
      const same = alike(page[row].text, wanted[column - 1]);
      const before = above[column - 1];
      const across: Cell = {
        score: before.score + (same ? MATCH : MISS),
        start: before.score === 0 ? row : before.start,
        head: before.score === 0 ? column - 1 : before.head,
        agreed: before.agreed + (same ? 1 : 0),
      };
      const skipPage = { ...above[column], score: above[column].score + MISS };
      const skipQuote = { ...cells[column - 1], score: cells[column - 1].score + MISS };
      const cell = [across, skipPage, skipQuote].reduce((a, b) => (b.score > a.score ? b : a));
      cells.push(cell.score > 0 ? cell : none);
      if (cell.score > best.score) {
        best = cell;
        end = row;
        tail = wanted.length - column;
      }
    }
    above = cells;
  }
  if (end < 0 || best.agreed * 2 < wanted.length) return null;
  // A misread word at either end belongs to the quote all the same.
  const first = Math.max(0, best.start - (best.head <= MAX_LOST ? best.head : 0));
  const last = Math.min(page.length - 1, end + (tail <= MAX_LOST ? tail : 0));
  return { from: page[first].from, to: page[last].to };
}

/** A pen stroke is a little taller than the letters, and starts a little before them. */
const STROKE_HEIGHT = 1.25;
const STROKE_END = 0.25;

/** One line of a highlight: its corners in the photo's pixels, and how long it is. */
export interface PenStroke {
  points: string;
  length: number;
}

/** The pen's way over the marked words, line by line and as level as each line is. */
export function penStrokes(words: readonly OcrWord[], marked: WordRange, width: number, height: number): PenStroke[] {
  const lines = new Map<number, { left: number; right: number; x: number; y: number; height: number }[]>();
  for (let i = marked.from; i <= marked.to; i++) {
    const box = words[i]?.box;
    if (!box) continue;
    const left = box.left * width;
    const right = box.right * width;
    const top = box.top * height;
    const bottom = box.bottom * height;
    const line = lines.get(words[i].line) ?? [];
    line.push({ left, right, x: (left + right) / 2, y: (top + bottom) / 2, height: bottom - top });
    lines.set(words[i].line, line);
  }
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  return [...lines.values()].map((boxes) => {
    const x = mean(boxes.map((box) => box.x));
    const y = mean(boxes.map((box) => box.y));
    const spread = boxes.reduce((sum, box) => sum + (box.x - x) ** 2, 0);
    // A hand-held photo is never quite level.
    const slope =
      boxes.length < 3 || spread === 0 ? 0 : boxes.reduce((sum, box) => sum + (box.x - x) * (box.y - y), 0) / spread;
    const half = (boxes.map((box) => box.height).sort((a, b) => a - b)[boxes.length >> 1] * STROKE_HEIGHT) / 2;
    const from = boxes[0].left - half * STROKE_END;
    const to = boxes[boxes.length - 1].right + half * STROKE_END;
    const at = (px: number, side: number) => `${px.toFixed(1)},${(y + slope * (px - x) + side * half).toFixed(1)}`;
    return { points: [at(from, -1), at(to, -1), at(to, 1), at(from, 1)].join(' '), length: to - from };
  });
}

/** Where the whole photo is drawn in a view, in pixels, and how tall the part to scroll is. */
export interface PhotoFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  pageHeight: number;
}

/** Room around the text, as a part of the photo. */
const TEXT_MARGIN = 0.03;
/** Past this width the lines stay as wide as a book's. */
const WIDEST_TEXT = 560;

/**
 * The part of the photo to show: as wide as the text and at least as tall as
 * the view, so the table and the facing page stay out of sight.
 */
export function framePhoto(
  words: readonly OcrWord[],
  photo: { width: number; height: number },
  view: { width: number; height: number },
): PhotoFrame {
  const boxes = words.flatMap((word) => word.box ?? []);
  const text = boxes.length
    ? {
        left: Math.max(0, Math.min(...boxes.map((box) => box.left)) - TEXT_MARGIN),
        top: Math.max(0, Math.min(...boxes.map((box) => box.top)) - TEXT_MARGIN),
        right: Math.min(1, Math.max(...boxes.map((box) => box.right)) + TEXT_MARGIN),
        bottom: Math.min(1, Math.max(...boxes.map((box) => box.bottom)) + TEXT_MARGIN),
      }
    : { left: 0, top: 0, right: 1, bottom: 1 };
  const clamp = (value: number, most: number) => Math.min(Math.max(0, value), Math.max(0, most));

  const wide = Math.min(1, (text.right - text.left) * Math.max(1, view.width / WIDEST_TEXT));
  const left = clamp((text.left + text.right - wide) / 2, 1 - wide);
  const width = view.width / wide;
  const height = (width * photo.height) / photo.width;

  let top = text.top;
  let tall = text.bottom - text.top;
  if (tall * height < view.height) {
    tall = Math.min(1, view.height / height);
    top = clamp((text.top + text.bottom - tall) / 2, 1 - tall);
  }
  return { left: 0 - left * width, top: 0 - top * height, width, height, pageHeight: tall * height };
}
