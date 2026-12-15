import { SyncMapCueDto } from '../../core/dtos/sync-map.dtos';
import { lookupSyncCueAtMs } from '../read-along/read-along-sync.types';
import { PdfPageContent } from './pdf-read-aloud';
import {
  PdfReadAlongSync,
  PdfReadAlongSyncHost,
  pdfCuePageNumber,
  pdfSyncCueKey,
  resolvePdfCueSpan,
} from './pdf-read-along-sync';
import {
  PdfPageGeometry,
  PdfTextItem,
  PageRect,
  buildPdfPageText,
} from './pdf-read-aloud-text';

const GEOMETRY: PdfPageGeometry = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };

function page(lines: string[]): PdfPageContent {
  const items: PdfTextItem[] = lines.map((str, index) => ({
    str,
    transform: [12, 0, 0, 12, 50, 700 - index * 20],
    width: str.length * 6,
    height: 12,
    hasEOL: true,
  }));
  return { items, geometry: GEOMETRY };
}

function makeCue(overrides: Partial<SyncMapCueDto> = {}): SyncMapCueDto {
  return {
    startMs: 1_000,
    endMs: 4_000,
    spineIndex: 0,
    resourceHref: 'pdf-page',
    startOffset: 0,
    endOffset: 'Call me Ishmael.'.length,
    globalStartOffset: 0,
    globalEndOffset: 'Call me Ishmael.'.length,
    confidence: 0.98,
    pageIndex: 0,
    normalizedOffset: 0,
    anchorText: 'Call me Ishmael.',
    ...overrides,
  };
}

function setup(pages: Array<PdfPageContent | null>, startPage = 1) {
  const calls = {
    loads: [] as number[],
    turns: [] as number[],
    marks: [] as Array<{ page: number; rects: PageRect[] }>,
    cleared: 0,
  };
  let current = startPage;
  const host: PdfReadAlongSyncHost = {
    pageCount: () => pages.length,
    currentPage: () => current,
    loadPage: async (pageNumber) => {
      calls.loads.push(pageNumber);
      return pages[pageNumber - 1] ?? null;
    },
    goToPage: (pageNumber) => {
      calls.turns.push(pageNumber);
      current = pageNumber;
    },
    showMark: (pageNumber, rects) => calls.marks.push({ page: pageNumber, rects }),
    clearMark: () => calls.cleared++,
  };
  return { sync: new PdfReadAlongSync(host), calls, setCurrent: (page: number) => (current = page) };
}

describe('PdfReadAlongSync cue resolution', () => {
  it('maps zero-based pageIndex cues to one-based PDF pages and finds the active cue by audio time', () => {
    const cue = makeCue({ pageIndex: 2, spineIndex: 2 });
    expect(pdfCuePageNumber(cue)).toBe(3);
    expect(pdfCuePageNumber(makeCue({ pageIndex: null, spineIndex: 4 }))).toBe(5);
    expect(pdfSyncCueKey(cue)).toContain('2:');

    const cues = [
      makeCue({ startMs: 1_000, endMs: 3_000, pageIndex: 0 }),
      makeCue({ startMs: 5_000, endMs: 7_000, pageIndex: 1, anchorText: 'Second page words.' }),
    ];
    expect(lookupSyncCueAtMs(cues, 5_500)?.pageIndex).toBe(1);
    expect(lookupSyncCueAtMs(cues, 4_000)).toBeNull();
  });

  it('uses the normalized offset when it matches the anchor text in local page text', () => {
    const pageText = buildPdfPageText(page(['Call me Ishmael.', 'Some years ago.']).items, GEOMETRY);
    const span = resolvePdfCueSpan(pageText, makeCue());

    expect(span).toEqual({ start: 0, length: 'Call me Ishmael.'.length });
  });

  it('falls back to anchor text when backend offsets differ from the local pdf.js text', () => {
    const pageText = buildPdfPageText(
      page(['Running header', 'The patient traveller carried a golden lantern.']).items,
      GEOMETRY,
    );
    const cue = makeCue({
      normalizedOffset: 2,
      startOffset: 2,
      endOffset: 16,
      anchorText: 'patient traveller carried',
    });

    const span = resolvePdfCueSpan(pageText, cue);
    expect(span).not.toBeNull();
    expect(pageText.text.slice(span!.start, span!.start + span!.length)).toBe(
      'patient traveller carried',
    );
    expect(span!.start).toBeGreaterThan(10);
  });

  it('does not highlight a different passage when both offset and anchor miss', () => {
    const pageText = buildPdfPageText(page(['Call me Ishmael.']).items, GEOMETRY);
    const cue = makeCue({ normalizedOffset: 0, endOffset: 5, anchorText: 'Nothing like this exists' });
    expect(resolvePdfCueSpan(pageText, cue)).toBeNull();
  });
});

describe('PdfReadAlongSync', () => {
  it('highlights the active cue on the current page with PdfReadAloud rectangles', async () => {
    const { sync, calls } = setup([page(['Call me Ishmael. Some years ago.'])]);
    sync.setActive(true);

    await sync.presentCue(makeCue(), true);

    expect(calls.turns).toEqual([]);
    expect(calls.marks).toHaveLength(1);
    expect(calls.marks[0].page).toBe(1);
    expect(calls.marks[0].rects.length).toBeGreaterThan(0);
    expect(calls.marks[0].rects[0].width).toBeGreaterThan(0);
    expect(calls.marks[0].rects[0].height).toBeGreaterThan(0);
  });

  it('turns pages automatically when the cue moves to another page and clears the old mark', async () => {
    const { sync, calls } = setup(
      [
        page(['Page one starts the story.']),
        page(['Page two continues the story with more words.']),
      ],
      1,
    );
    sync.setActive(true);

    await sync.presentCue(
      makeCue({
        pageIndex: 0,
        normalizedOffset: 0,
        endOffset: 'Page one starts the story.'.length,
        anchorText: 'Page one starts the story.',
      }),
      true,
    );
    expect(calls.turns).toEqual([]);
    expect(calls.marks.at(-1)!.page).toBe(1);

    await sync.presentCue(
      makeCue({
        pageIndex: 1,
        startMs: 4_000,
        normalizedOffset: 0,
        endOffset: 20,
        anchorText: 'Page two continues',
      }),
      true,
    );

    expect(calls.turns).toEqual([2]);
    expect(calls.loads).toContain(2);
    expect(calls.marks.at(-1)!.page).toBe(2);
    expect(calls.marks.at(-1)!.rects.length).toBeGreaterThan(0);

    sync.end();
    expect(calls.cleared).toBeGreaterThanOrEqual(1);
  });

  it('never turns pages or highlights off-page cues while detached (followPage = false)', async () => {
    const { sync, calls } = setup(
      [page(['Page one text.']), page(['Page two text.'])],
      1,
    );
    sync.setActive(true);

    await sync.presentCue(
      makeCue({
        pageIndex: 1,
        normalizedOffset: 0,
        endOffset: 8,
        anchorText: 'Page two',
      }),
      false,
    );

    expect(calls.turns).toEqual([]);
    expect(calls.marks).toEqual([]);
    expect(calls.cleared).toBeGreaterThan(0);
  });

  it('reports user page moves only while active and resolves the cue on the visible page', async () => {
    const { sync, setCurrent } = setup([page(['Page one text.']), page(['Page two text.'])], 2);
    sync.notifyUserMoved();
    expect(sync.userMoved()).toBe(0);

    sync.setActive(true);
    sync.notifyUserMoved();
    expect(sync.userMoved()).toBe(1);

    const cues = [
      makeCue({ pageIndex: 0, startMs: 1_000 }),
      makeCue({ pageIndex: 1, startMs: 5_000, anchorText: 'Page two text.' }),
    ];
    expect(sync.cueAtVisiblePage(cues)?.startMs).toBe(5_000);
    setCurrent(1);
    expect(sync.cueAtVisiblePage(cues)?.startMs).toBe(1_000);
  });

  it('handles missing pdf.js page content calmly and can retry once it loads', async () => {
    let available = false;
    const marks: Array<{ page: number; rects: PageRect[] }> = [];
    const sync = new PdfReadAlongSync({
      pageCount: () => 1,
      currentPage: () => 1,
      loadPage: async () => (available ? page(['Call me Ishmael.']) : null),
      goToPage: () => undefined,
      showMark: (pageNumber, rects) => marks.push({ page: pageNumber, rects }),
      clearMark: () => undefined,
    });
    sync.setActive(true);

    await sync.presentCue(makeCue(), true);
    expect(marks).toEqual([]);

    available = true;
    await sync.presentCue(makeCue(), true);
    expect(marks).toHaveLength(1);
    expect(marks[0].page).toBe(1);
  });
});
