import { SyncMapCueDto } from '../../core/dtos/sync-map.dtos';
import { lookupSyncCueAtMs } from '../read-along/read-along-sync.types';
import { ReadAloudEpubContent } from './epub-read-aloud';
import { EpubReadAlongSync, EpubReadAlongSyncHost } from './epub-read-along-sync';

function makeSection(index: number, html: string): ReadAloudEpubContent {
  const document = new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');
  return {
    sectionIndex: index,
    document,
    cfiFromRange: (range: Range) => `epubcfi(/6/${(index + 1) * 2}!/4:${range.toString()})`,
  };
}

function makeCue(overrides: Partial<SyncMapCueDto>): SyncMapCueDto {
  return {
    startMs: 1000,
    endMs: 4000,
    spineIndex: 0,
    resourceHref: 'ch1.xhtml',
    startOffset: 0,
    endOffset: 16,
    globalStartOffset: 0,
    globalEndOffset: 16,
    confidence: 0.97,
    ...overrides,
  };
}

describe('lookupSyncCueAtMs', () => {
  const cues: SyncMapCueDto[] = [
    makeCue({ startMs: 1000, endMs: 4000, startOffset: 0, endOffset: 16 }),
    makeCue({ startMs: 4400, endMs: 8000, startOffset: 17, endOffset: 42 }),
    makeCue({ startMs: 15000, endMs: 19000, startOffset: 43, endOffset: 75 }),
  ];

  it('finds the containing cue via binary search', () => {
    expect(lookupSyncCueAtMs(cues, 2500)?.startMs).toBe(1000);
    expect(lookupSyncCueAtMs(cues, 4400)?.startMs).toBe(4400);
    expect(lookupSyncCueAtMs(cues, 18999)?.startMs).toBe(15000);
  });

  it('bridges brief inter-sentence pauses without flickering off, but returns null inside real gaps', () => {
    // 400ms gap between cue 0 (end 4000) and cue 1 (start 4400) -> holds cue 0
    expect(lookupSyncCueAtMs(cues, 4200)?.startMs).toBe(1000);

    // 7000ms gap between cue 1 (end 8000) and cue 2 (start 15000) -> null
    expect(lookupSyncCueAtMs(cues, 11000)).toBeNull();
    // Before intro -> null
    expect(lookupSyncCueAtMs(cues, 200)).toBeNull();
  });
});

describe('EpubReadAlongSync', () => {
  it('highlights the active sentence and turns pages when the cue leaves the visible page', async () => {
    const ch1 = makeSection(0, '<p>Call me Ishmael. Some years ago I sailed the quiet sea.</p>');
    const ch2 = makeSection(1, '<p>The night was calm and clear.</p>');
    let rendered: ReadAloudEpubContent[] = [ch1];
    let visible = true;

    const host: EpubReadAlongSyncHost = {
      renderedContents: () => rendered,
      readingViewRect: () => null,
      spineItems: () => [
        { index: 0, href: 'Text/ch1.xhtml' },
        { index: 1, href: 'Text/ch2.xhtml' },
      ],
      displaySection: vi.fn(async (index: number) => {
        rendered = index === 1 ? [ch2] : [ch1];
        return true;
      }),
      displayHref: vi.fn(async (href: string) => {
        rendered = href.includes('ch2') ? [ch2] : [ch1];
        return true;
      }),
      displayCfi: vi.fn(async () => undefined),
      isRangeVisible: vi.fn(() => visible),
      showMark: vi.fn(),
      clearMark: vi.fn(),
    };

    const sync = new EpubReadAlongSync(host);
    sync.setActive(true);

    // Sentence 1 on visible page: highlights without turning page
    await sync.presentCue(
      makeCue({ spineIndex: 0, resourceHref: 'Text/ch1.xhtml', startOffset: 0, endOffset: 16 }),
      true,
    );
    expect(host.displayCfi).not.toHaveBeenCalled();
    expect(host.showMark).toHaveBeenCalledWith('epubcfi(/6/2!/4:Call me Ishmael.)');

    // Sentence 2 off-screen in same chapter: calls displayCfi then highlights
    visible = false;
    await sync.presentCue(
      makeCue({ startMs: 4200, endMs: 9000, spineIndex: 0, resourceHref: 'Text/ch1.xhtml', startOffset: 17, endOffset: 56 }),
      true,
    );
    expect(host.displayCfi).toHaveBeenCalledWith('epubcfi(/6/2!/4:Some years ago I sailed the quiet sea.)');
    expect(host.showMark).toHaveBeenCalledWith('epubcfi(/6/2!/4:Some years ago I sailed the quiet sea.)');

    // Sentence 3 in chapter 2: switches section via displayHref and highlights
    visible = true;
    await sync.presentCue(
      makeCue({ startMs: 10000, endMs: 14000, spineIndex: 1, resourceHref: 'Text/ch2.xhtml', startOffset: 0, endOffset: 30 }),
      true,
    );
    expect(host.displayHref).toHaveBeenCalledWith('Text/ch2.xhtml');
    expect(host.showMark).toHaveBeenCalledWith('epubcfi(/6/4!/4:The night was calm and clear.)');

    // Stopping clears mark
    sync.end();
    expect(host.clearMark).toHaveBeenCalled();
  });

  it('never turns pages or switches chapters while detached (followPage = false)', async () => {
    const ch1 = makeSection(0, '<p>Call me Ishmael. Some years ago I sailed the quiet sea.</p>');

    const host: EpubReadAlongSyncHost = {
      renderedContents: () => [ch1],
      readingViewRect: () => null,
      spineItems: () => [
        { index: 0, href: 'ch1.xhtml' },
        { index: 1, href: 'ch2.xhtml' },
      ],
      displaySection: vi.fn(async () => true),
      displayHref: vi.fn(async () => true),
      displayCfi: vi.fn(async () => undefined),
      isRangeVisible: vi.fn(() => false),
      showMark: vi.fn(),
      clearMark: vi.fn(),
    };

    const sync = new EpubReadAlongSync(host);
    sync.setActive(true);

    // Off-screen cue in same chapter while detached: does not turn page
    await sync.presentCue(
      makeCue({ spineIndex: 0, resourceHref: 'ch1.xhtml', startOffset: 0, endOffset: 16 }),
      false,
    );
    expect(host.displayCfi).not.toHaveBeenCalled();

    // Cue in chapter 2 while user browses chapter 1: clears mark and does not navigate
    await sync.presentCue(
      makeCue({ startMs: 20000, endMs: 25000, spineIndex: 1, resourceHref: 'ch2.xhtml', startOffset: 0, endOffset: 10 }),
      false,
    );
    expect(host.displayHref).not.toHaveBeenCalled();
    expect(host.displaySection).not.toHaveBeenCalled();
    expect(host.clearMark).toHaveBeenCalled();
  });

  it('increments userMoved only while active and resolves the visible page cue for Play from here', () => {
    const ch1 = makeSection(0, '<p>Call me Ishmael. Some years ago I sailed the quiet sea.</p>');
    const host: EpubReadAlongSyncHost = {
      renderedContents: () => [ch1],
      readingViewRect: () => null,
      spineItems: () => [{ index: 0, href: 'ch1.xhtml' }],
      displaySection: vi.fn(async () => true),
      displayHref: vi.fn(async () => true),
      displayCfi: vi.fn(async () => undefined),
      isRangeVisible: vi.fn(() => true),
      showMark: vi.fn(),
      clearMark: vi.fn(),
    };

    const sync = new EpubReadAlongSync(host);
    sync.notifyUserMoved();
    expect(sync.userMoved()).toBe(0);

    sync.setActive(true);
    sync.notifyUserMoved();
    expect(sync.userMoved()).toBe(1);

    const cues = [
      makeCue({ startMs: 1000, endMs: 3000, spineIndex: 0, startOffset: 0, endOffset: 16 }),
      makeCue({ startMs: 3500, endMs: 7000, spineIndex: 0, startOffset: 17, endOffset: 56 }),
    ];
    expect(sync.cueAtVisiblePage(cues)?.startMs).toBe(1000);
  });

  it('reports presented-visible when detached cue is on screen and does not cache failed highlights', async () => {
    const ch1 = makeSection(0, '<p>Call me Ishmael. Some years ago I sailed the quiet sea.</p>');
    let cfiFail = true;
    const content = {
      ...ch1,
      cfiFromRange: (range: Range) => (cfiFail ? '' : ch1.cfiFromRange(range)),
    };
    const host: EpubReadAlongSyncHost = {
      renderedContents: () => [content],
      readingViewRect: () => null,
      spineItems: () => [{ index: 0, href: 'ch1.xhtml' }],
      displaySection: vi.fn(async () => true),
      displayHref: vi.fn(async () => true),
      displayCfi: vi.fn(async () => undefined),
      isRangeVisible: vi.fn(() => true),
      showMark: vi.fn(),
      clearMark: vi.fn(),
    };

    const sync = new EpubReadAlongSync(host);
    sync.setActive(true);
    const cue = makeCue({ startMs: 1000, endMs: 3000, spineIndex: 0, startOffset: 0, endOffset: 16 });

    // First attempt fails (empty CFI) and must NOT be cached as presented.
    expect(await sync.presentCue(cue, false)).toBe('failed');
    expect(host.showMark).not.toHaveBeenCalled();

    // Retry with same cue succeeds and reports presented-visible for auto-reattach.
    cfiFail = false;
    expect(await sync.presentCue(cue, false)).toBe('presented-visible');
    expect(host.showMark).toHaveBeenCalledTimes(1);
  });
});
