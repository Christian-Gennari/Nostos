import { OcrWord, printedPage, selectionText, tesseractLanguage, textBounds, toWords, withoutSpecks } from './page-ocr';

describe('photo quote OCR helpers (issue #1292)', () => {
  it('maps a book language to a Tesseract language, English by default', () => {
    expect(tesseractLanguage('en')).toBe('eng');
    expect(tesseractLanguage('en-GB')).toBe('eng');
    expect(tesseractLanguage('sv')).toBe('swe');
    expect(tesseractLanguage('Swedish')).toBe('swe');
    expect(tesseractLanguage('deu')).toBe('deu');
    expect(tesseractLanguage('nb_NO')).toBe('nor');
    expect(tesseractLanguage(null)).toBe('eng');
    expect(tesseractLanguage('klingon')).toBe('eng');
  });

  it('keeps the page words in reading order with their paragraph and line', () => {
    const words = toWords([
      {
        paragraphs: [
          { lines: [{ words: [{ text: 'The', confidence: 96 }, { text: 'time', confidence: 91 }] }, { words: [{ text: 'of', confidence: 40 }] }] },
          { lines: [{ words: [{ text: ' ', confidence: 0 }, { text: 'Next.', confidence: 88 }] }] },
        ],
      },
    ]);

    expect(words).toEqual([
      { text: 'The', confidence: 96, paragraph: 0, line: 0 },
      { text: 'time', confidence: 91, paragraph: 0, line: 0 },
      { text: 'of', confidence: 40, paragraph: 0, line: 1 },
      { text: 'Next.', confidence: 88, paragraph: 1, line: 2 },
    ]);
    expect(toWords(null)).toEqual([]);
  });

  it('leaves out specks beside the lines, but not a page number or a short word', () => {
    const line = (row: number, ...parts: [string, number, number][]): OcrWord[] =>
      parts.map(([text, left, right]) => {
        const box = { left, top: 0.1 + row * 0.03, right, bottom: 0.12 + row * 0.03 };
        return { text, confidence: 90, paragraph: 0, line: row, box };
      });
    const words = [
      ...line(0, ['UNDERGROUND', 0.2, 0.5], ['21', 0.85, 0.88]),
      ...line(1, ['&', 0.01, 0.02], ['i', 0.025, 0.03], ['I', 0.2, 0.21], ['went', 0.23, 0.3], ['to', 0.31, 0.33], ['|', 0.9, 0.91]),
      ...line(2, ['.', 0.5, 0.51]),
    ];
    expect(withoutSpecks(words, 1.4).map((word) => word.text)).toEqual(['UNDERGROUND', '21', 'I', 'went', 'to']);
  });

  it('places a word on the whole photo, past the crop', () => {
    const word = { text: 'The', confidence: 96, bbox: { x0: 0, y0: 50, x1: 100, y1: 100 } };
    const crop = { x: 100, y: 50, width: 800, height: 900 };
    const [placed] = toWords([{ paragraphs: [{ lines: [{ words: [word] }] }] }], { crop, width: 1000, height: 1000 });
    expect(placed.box).toEqual({ left: 0.1, top: 0.1, right: 0.2, bottom: 0.15 });
  });

  const page: OcrWord[] = [
    { text: 'They', confidence: 90, paragraph: 0, line: 0 },
    { text: 'waited', confidence: 90, paragraph: 0, line: 0 },
    { text: 'by', confidence: 90, paragraph: 0, line: 0 },
    { text: 'the', confidence: 90, paragraph: 0, line: 0 },
    { text: 'moun-', confidence: 90, paragraph: 0, line: 0 },
    { text: 'tain', confidence: 90, paragraph: 0, line: 1 },
    { text: 'pass.', confidence: 90, paragraph: 0, line: 1 },
    { text: 'Nobody', confidence: 90, paragraph: 1, line: 2 },
    { text: 'came.', confidence: 90, paragraph: 1, line: 2 },
  ];

  it('joins the selected words as the book has them', () => {
    expect(selectionText(page, 0, 6)).toBe('They waited by the mountain pass.');
    expect(selectionText(page, 6, 1)).toBe('waited by the mountain pass.');
    expect(selectionText(page, 5, 8)).toBe('tain pass.\n\nNobody came.');
    expect(selectionText(page, 4, 4)).toBe('moun-');
  });

  it('keeps a hyphen that is not a line break, and one before a capital', () => {
    const words: OcrWord[] = [
      { text: 'well-', confidence: 90, paragraph: 0, line: 0 },
      { text: 'Known', confidence: 90, paragraph: 0, line: 1 },
    ];
    expect(selectionText(words, 0, 1)).toBe('well- Known');
  });

  it('crops a photo to its text block', () => {
    const width = 100;
    const height = 100;
    const grey = new Uint8ClampedArray(width * height).fill(230);
    // A block of "text" from x 30–69, y 40–59 on a light page.
    for (let y = 40; y < 60; y++) for (let x = 30; x < 70; x += 2) grey[y * width + x] = 20;

    const crop = textBounds(grey, width, height);
    expect(crop.x).toBeLessThanOrEqual(30);
    expect(crop.x).toBeGreaterThan(20);
    expect(crop.y).toBeLessThanOrEqual(40);
    expect(crop.x + crop.width).toBeGreaterThanOrEqual(69);
    expect(crop.y + crop.height).toBeGreaterThanOrEqual(60);
    expect(crop.width).toBeLessThan(60);
  });

  it('keeps the whole photo when nothing stands out', () => {
    const grey = new Uint8ClampedArray(64 * 64).fill(200);
    expect(textBounds(grey, 64, 64)).toEqual({ x: 0, y: 0, width: 64, height: 64 });
  });
});

describe('printedPage', () => {
  const line = (n: number, ...texts: string[]): OcrWord[] =>
    texts.map((text) => ({ text, confidence: 90, paragraph: n, line: n }));
  const body = [1, 2, 3, 4].flatMap((n) => line(n, 'seven', '1864', 'words'));

  it('reads the number in a running header or a footer', () => {
    expect(printedPage([...line(0, 'NOTES', 'FROM', 'UNDERGROUND', '21'), ...body], 18)).toBe(21);
    expect(printedPage([...line(0, 'VII'), ...body, ...line(9, '22')], 18)).toBe(22);
  });

  it('does not take a chapter number, a year or a doubtful reading for the page', () => {
    expect(printedPage([...line(0, '7'), ...body], 143)).toBeNull();
    expect(printedPage([...line(0, 'St', 'Petersburg', '1864'), ...body], 18)).toBeNull();
    expect(printedPage([{ text: '21', confidence: 40, paragraph: 0, line: 0 }, ...body], 18)).toBeNull();
  });

  it('without a page to compare with, takes only a running header or a lone last line', () => {
    expect(printedPage([...line(0, 'NOTES', 'FROM', 'UNDERGROUND', '21'), ...body], null, 136)).toBe(21);
    expect(printedPage([...body, ...line(9, '22')], null, 136)).toBe(22);
    expect(printedPage([...line(0, '7'), ...body], null, 136)).toBeNull();
    expect(printedPage([...line(0, 'St', 'Petersburg', '1864'), ...body], null)).toBeNull();
    expect(printedPage([...line(0, 'NOTES', '210'), ...body], null, 136)).toBeNull();
  });
});
