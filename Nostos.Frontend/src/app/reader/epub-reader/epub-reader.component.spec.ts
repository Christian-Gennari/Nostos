import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Observable, Subject, delay, of, throwError } from 'rxjs';
import ePub from 'epubjs';

import { NotesService } from '../../core/services/notes.service';
import { BooksService } from '../../core/services/books.service';
import { ThemeService } from '../../core/services/theme.service';
import {
  DEFAULT_TYPOGRAPHY,
  EPUB_FONT_OPTIONS,
  EpubReader,
  findTocItemForHref,
  fontFamilyFromStored,
  libronFontFaceCss,
  marginInsetPercent,
  markFloatedIllustrations,
  markGlyphElements,
  progressLabel,
  createEpubTocHrefResolver,
  resolveEpubTocHref,
  resolveGroundedEpubResourceHref,
  spinePercentFrom,
  typographyCss,
} from './epub-reader.component';
import { EpubAnnotationManager } from './epub-annotation-manager';
import { EpubFileCacheService } from './epub-file-cache.service';
import { EpubLazyResources } from './epub-lazy-resources';
import type { ReaderSourceTarget } from '../reader.interface';

vi.mock('epubjs', () => ({ default: vi.fn() }));
/** The file cache has its own spec; here every open is a download of no bytes. */
const SERIALIZE_HOOKS = { hooks: { serialize: { register: vi.fn() } } };
const epubFiles = {
  load: vi.fn(() => Promise.resolve({ bytes: new ArrayBuffer(0), fromCache: false })),
  forget: vi.fn(() => Promise.resolve()),
};

/**
 * Highlight-mode wiring of the EPUB reader (issue #16), "Minimal Section A
 * specs" items 14-16: manager init before display, single propagation of mode
 * changes, and manager cleanup before book/rendition destruction.
 */
describe('EpubReader annotation manager lifecycle (issue #16)', () => {
  let fixture: ComponentFixture<EpubReader>;
  let log: string[];
  let lastRendition: any;
  /** Each book's `open` call, and what the next ones answer. */
  let opens: unknown[][];
  let openResults: (() => Promise<void>)[];
  let lastSearchSectionUnload: ReturnType<typeof vi.fn>;

  const notesService = {
    list: vi.fn(() => of([])),
    create: vi.fn(() => of({ id: 'n1' } as never)),
  };
  const booksService = {
    getLocations: vi.fn(() => of({ locations: null })),
    saveLocations: vi.fn(() => of(null)),
    updateProgress: vi.fn(() => of(null)),
    get: vi.fn(() => of({ lastLocation: null })),
  };

  const createFakeBook = () => {
    const searchDocument = document.implementation.createHTMLDocument('Search fixture');
    searchDocument.body.innerHTML =
      '<p>Entering Trans<em>ylva</em>nia tonight.</p><p>Transylvania again.</p>';
    const renderedContents = {
      document: searchDocument,
      section: { href: 'chapter-2.xhtml' },
      cfiFromRange: vi.fn(() => 'epubcfi(/6/4!/4/2:0,/4/2:12)'),
      window: searchDocument.defaultView,
    };
    lastSearchSectionUnload = vi.fn();

    const rendition = {
      hooks: { content: { register: vi.fn(() => log.push('content-hook')) } },
      on: vi.fn(),
      off: vi.fn(),
      annotations: { highlight: vi.fn(), underline: vi.fn(), add: vi.fn(), remove: vi.fn() },
      getContents: vi.fn(() => [renderedContents]),
      views: vi.fn(() => []),
      getRange: vi.fn(),
      themes: { register: vi.fn(), select: vi.fn(), fontSize: vi.fn() },
      display: vi.fn(() => {
        log.push('display');
        return Promise.resolve();
      }),
      resize: vi.fn(),
      next: vi.fn(),
      prev: vi.fn(),
      currentLocation: vi.fn(() => ({ start: { cfi: 'epubcfi(/6)' } })),
    };
    const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    const book = {
      renderTo: vi.fn(() => rendition),
      ready: Promise.resolve({ navigation: { toc: [] } }),
      loaded: { metadata: Promise.resolve({ language: 'en' }) },
      on: vi.fn((type: string, cb: (...args: unknown[]) => void) => {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(cb);
        return book;
      }),
      off: vi.fn(),
      emit: (type: string) => (listeners[type] ?? []).forEach((cb) => cb()),
      locations: {
        load: vi.fn(),
        generate: vi.fn(() => Promise.resolve()),
        save: vi.fn(),
        length: () => 0,
        percentageFromCfi: () => 0,
        locationFromCfi: () => 0,
      },
      navigation: { toc: [] },
      spine: {
        ...SERIALIZE_HOOKS,
        spineItems: [
          {
            href: 'chapter-2.xhtml',
            index: 2,
            linear: true,
            load: vi.fn(() => Promise.resolve(searchDocument.documentElement)),
            unload: lastSearchSectionUnload,
          },
        ],
      },
      load: vi.fn(() => Promise.resolve(searchDocument.documentElement)),
      open: vi.fn((...args: unknown[]) => {
        opens.push(args);
        return openResults.shift()?.() ?? Promise.resolve();
      }),
      destroy: vi.fn(() => log.push('book-destroy')),
    };
    return { book, rendition, emit: book.emit };
  };

  beforeEach(async () => {
    log = [];
    opens = [];
    openResults = [];
    vi.mocked(ePub).mockImplementation(() => {
      const fake = createFakeBook();
      lastRendition = fake.rendition;
      return fake.book as never;
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    await TestBed.configureTestingModule({
      imports: [EpubReader],
      providers: [
        { provide: NotesService, useValue: notesService },
        { provide: BooksService, useValue: booksService },
        { provide: EpubFileCacheService, useValue: epubFiles },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function setupComponent() {
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    // Settle book.ready + rendition.display() + service subscriptions.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  describe('a click on a saved highlight', () => {
    const CFI = 'epubcfi(/6/4!/4/2/1:0)';

    async function wire(hits: unknown[]) {
      await setupComponent();
      const reader = fixture.componentInstance as unknown as {
        annotationManager: { highlightsAt: ReturnType<typeof vi.fn> };
        registerContentsInteraction(contents: unknown): void;
        highlightActivated: { subscribe(fn: (value: unknown) => void): void };
        surfaceInteracted: { subscribe(fn: () => void): void };
      };
      const doc = document.implementation.createHTMLDocument('Section');
      doc.body.innerHTML = '<p>Sing, goddess, <a href="#n1">the anger</a></p>';
      // jsdom cannot follow the link; the reader's routing is what is tested.
      doc.addEventListener('click', (event) => event.preventDefault());
      const highlightsAt = vi.fn(() => hits);
      reader.annotationManager.highlightsAt = highlightsAt;
      reader.registerContentsInteraction({ document: doc, window: doc.defaultView });

      const activated = vi.fn();
      const surface = vi.fn();
      reader.highlightActivated.subscribe(activated);
      reader.surfaceInteracted.subscribe(surface);
      const click = (target: Element) =>
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 20, clientY: 10 }));
      return { doc, highlightsAt, activated, surface, click };
    }

    it('opens the highlight instead of toggling the chrome', async () => {
      const hits = [{ identifier: CFI, anchor: null }];
      const { doc, highlightsAt, activated, surface, click } = await wire(hits);

      click(doc.querySelector('p')!);

      expect(highlightsAt).toHaveBeenCalledWith(expect.anything(), 20, 10);
      expect(activated).toHaveBeenCalledWith(hits);
      expect(surface).not.toHaveBeenCalled();
    });

    it('leaves a click with no highlight under it to the chrome', async () => {
      const { doc, activated, surface, click } = await wire([]);
      click(doc.querySelector('p')!);
      expect(activated).not.toHaveBeenCalled();
      expect(surface).toHaveBeenCalledTimes(1);
    });

    it('lets the book’s own link have its click', async () => {
      const { doc, highlightsAt, activated, click } = await wire([{ identifier: CFI, anchor: null }]);
      click(doc.querySelector('a')!);
      expect(highlightsAt).not.toHaveBeenCalled();
      expect(activated).not.toHaveBeenCalled();
    });
  });

  it('applies a grounded CFI received before the opening display settles', async () => {
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();

    await fixture.componentInstance.goToSource({
      type: 'epub',
      epubCfi: 'epubcfi(/6/8!/4/2:0)',
      epubResourceHref: 'chapter-2.xhtml',
      epubSpineIndex: 2,
      epubTextOffset: 120,
      excerpt: 'Grounded passage',
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lastRendition.display).toHaveBeenCalledWith('epubcfi(/6/8!/4/2:0)');
  });


  it('routes a legacy archive-root locator through the resolved epub.js spine href', async () => {
    await setupComponent();
    lastRendition.display.mockImplementation((target?: string) => {
      log.push('display');
      return target === 'OEBPS/chapter-2.xhtml'
        ? Promise.reject(new Error('No Section Found'))
        : Promise.resolve();
    });

    await fixture.componentInstance.goToSource({
      type: 'epub',
      epubResourceHref: 'OEBPS/chapter-2.xhtml',
      epubSpineIndex: 2,
      epubTextOffset: null,
      excerpt: 'Legacy grounded passage',
    });
    fixture.detectChanges();

    expect(lastRendition.display).toHaveBeenCalledWith('OEBPS/chapter-2.xhtml');
    expect(lastRendition.display).toHaveBeenCalledWith('chapter-2.xhtml');
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
  });

  it('searches the full EPUB spine, including text split by inline markup, and unloads source DOM', async () => {
    await setupComponent();

    await fixture.componentInstance.search('Transylvania');

    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'ready',
      current: 1,
      total: 2,
    });
    expect(lastRendition.display).toHaveBeenCalledWith('chapter-2.xhtml');
    expect(lastSearchSectionUnload).toHaveBeenCalledTimes(1);

    await fixture.componentInstance.nextSearchResult();
    expect(fixture.componentInstance.searchState().current).toBe(2);
    await fixture.componentInstance.nextSearchResult();
    expect(fixture.componentInstance.searchState().current).toBe(1);
    await fixture.componentInstance.previousSearchResult();
    expect(fixture.componentInstance.searchState().current).toBe(2);

    fixture.componentInstance.clearSearch();
    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'idle',
      current: 0,
      total: 0,
    });
  });

  it('ignores an EPUB search result that finishes after search has been cleared', async () => {
    await setupComponent();
    const component = fixture.componentInstance;
    expect(component.searchAvailable()).toBe(true);

    let resolveCorpus!: (value: Array<{ href: string; index: number; text: string }>) => void;
    const pendingCorpus = new Promise<Array<{ href: string; index: number; text: string }>>(
      (resolve) => { resolveCorpus = resolve; },
    );
    (component as any).searchController.corpus = null;
    (component as any).searchController.corpusPromise = pendingCorpus;
    const displayCallsBeforeSearch = lastRendition.display.mock.calls.length;

    const pendingSearch = component.search('Transylvania');
    component.clearSearch();
    resolveCorpus([{ href: 'chapter-2.xhtml', index: 2, text: 'Transylvania' }]);
    await pendingSearch;

    expect(component.searchState()).toEqual({
      status: 'idle',
      current: 0,
      total: 0,
    });
    expect(lastRendition.display).toHaveBeenCalledTimes(displayCallsBeforeSearch);
  });

  it('shows a calm visible state when a grounded EPUB resource cannot be resolved', async () => {
    await setupComponent();
    lastRendition.display.mockImplementation((target?: string) => {
      log.push('display');
      return target === 'missing.xhtml'
        ? Promise.reject(new Error('No Section Found'))
        : Promise.resolve();
    });

    await fixture.componentInstance.goToSource({
      type: 'epub',
      epubResourceHref: 'missing.xhtml',
      epubSpineIndex: 7,
      epubTextOffset: 12,
      excerpt: 'Missing grounded passage',
    });
    fixture.detectChanges();

    const status = fixture.nativeElement.querySelector(
      '.source-navigation-status',
    ) as HTMLElement | null;
    expect(status).not.toBeNull();
    expect(status!.textContent).toContain("Could not locate this passage in the EPUB.");
    expect(fixture.componentInstance.errorMessage()).toBeNull();
  });

  it('initializes the annotation manager before rendition.display()', async () => {
    const initSpy = vi
      .spyOn(EpubAnnotationManager.prototype, 'init')
      .mockImplementation(() => {
        log.push('manager-init');
      });

    await setupComponent();

    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(log.indexOf('content-hook')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('manager-init')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('manager-init')).toBeLessThan(log.indexOf('display'));
    // The content hook is registered before display so the opening section is wired.
    expect(log.indexOf('content-hook')).toBeLessThan(log.indexOf('display'));
  });

  describe('saved highlights come from the notes the shell read (#1319)', () => {
    const saved = [
      { id: 'a', bookId: 'book-1', content: '', cfiRange: 'epubcfi(/6/4!/4/2/1:0)', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'b', bookId: 'book-1', content: 'x', cfiRange: undefined, createdAt: '2026-01-02T00:00:00Z' },
    ];

    async function open(notes: typeof saved | null) {
      const restore = vi.spyOn(EpubAnnotationManager.prototype, 'restoreHighlights').mockImplementation(() => {});
      notesService.list.mockClear();
      fixture = TestBed.createComponent(EpubReader);
      fixture.componentRef.setInput('bookId', 'book-1');
      if (notes) fixture.componentRef.setInput('notes', notes);
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
      return restore;
    }

    it('draws the notes it is given and does not fetch the list itself', async () => {
      const restore = await open(saved);

      expect(notesService.list).not.toHaveBeenCalled();
      expect(restore).toHaveBeenCalledTimes(1);
      expect(restore).toHaveBeenCalledWith(saved);
    });

    it('waits for the notes when they arrive after the book is showing, then draws them once', async () => {
      const restore = await open(null);
      expect(restore).not.toHaveBeenCalled();

      fixture.componentRef.setInput('notes', saved);
      fixture.detectChanges();
      expect(restore).toHaveBeenCalledTimes(1);

      // A note that joins the list later is drawn on its own; a removal draws nothing.
      const arrived = { ...saved[0], id: 'c' };
      fixture.componentRef.setInput('notes', [...saved, arrived]);
      fixture.detectChanges();
      expect(restore).toHaveBeenCalledTimes(2);
      expect(restore).toHaveBeenLastCalledWith([arrived]);

      fixture.componentRef.setInput('notes', saved);
      fixture.detectChanges();
      expect(restore).toHaveBeenCalledTimes(2);
      expect(notesService.list).not.toHaveBeenCalled();
    });

    it('announces a saved highlight with the note the save returned', async () => {
      await open(saved);
      const emitted = vi.fn();
      fixture.componentInstance.noteCreated.subscribe(emitted);
      const manager = (fixture.componentInstance as unknown as {
        annotationManager: { onNoteCreated: (note: unknown) => void };
      }).annotationManager;

      manager.onNoteCreated({ id: 'fresh' });

      expect(emitted).toHaveBeenCalledWith({ id: 'fresh' });
    });
  });

  it('destroys the annotation manager before the book/rendition', async () => {
    const destroySpy = vi
      .spyOn(EpubAnnotationManager.prototype, 'destroy')
      .mockImplementation(() => {
        log.push('manager-destroy');
      });

    await setupComponent();
    fixture.destroy();

    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(log.indexOf('manager-destroy')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('manager-destroy')).toBeLessThan(log.indexOf('book-destroy'));
  });

  it('surfaces the EPUB failure state when the file cannot be read', async () => {
    epubFiles.load.mockRejectedValueOnce(new Error('The book file answered 500.'));
    await setupComponent();
    const updatesBefore = booksService.updateProgress.mock.calls.length;
    fixture.detectChanges();

    const overlay = fixture.nativeElement.querySelector('.error-overlay') as HTMLElement | null;
    expect(overlay).not.toBeNull();
    expect(overlay!.textContent).toContain('Could not open this EPUB');
    expect([...overlay!.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([
      'Back',
      'Try again',
    ]);
    // A failed open must not report progress: the write barrier stays closed.
    expect(booksService.updateProgress.mock.calls.length).toBe(updatesBefore);

    // Retry attempts the load again (re-locking progress writes first).
    const ePubCallsBefore = vi.mocked(ePub).mock.calls.length;
    (overlay!.querySelectorAll('button')[1] as HTMLButtonElement).click();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vi.mocked(ePub).mock.calls.length).toBe(ePubCallsBefore + 1);
  });

  it('generates missing locations only once the first page is up (#1316)', async () => {
    booksService.getLocations.mockReturnValueOnce(throwError(() => new Error('404')));
    let showPage!: () => void;
    let book!: {
      locations: { generate: ReturnType<typeof vi.fn> };
      renderTo: () => { display: ReturnType<typeof vi.fn> };
    };
    const make = vi.mocked(ePub).getMockImplementation()!;
    vi.mocked(ePub).mockImplementationOnce(() => {
      book = make() as unknown as typeof book;
      book
        .renderTo()
        .display.mockReturnValue(new Promise<void>((resolve) => (showPage = resolve)));
      return book as never;
    });
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(book.locations.generate).not.toHaveBeenCalled();

    showPage();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(book.locations.generate).toHaveBeenCalledTimes(1);
  });

  it('holds a resize until the first page is up, then applies it (#1316)', async () => {
    let showPage!: () => void;
    let display!: ReturnType<typeof vi.fn>;
    const make = vi.mocked(ePub).getMockImplementation()!;
    vi.mocked(ePub).mockImplementationOnce(() => {
      const book = make() as unknown as { renderTo: () => { display: typeof display } };
      display = book.renderTo().display;
      display.mockReturnValue(new Promise<void>((resolve) => (showPage = resolve)));
      return book as never;
    });
    vi.useFakeTimers();
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    const resizes = () => lastRendition.resize.mock.calls.length;
    const reader = fixture.componentInstance as unknown as { resizeSubject$: { next(): void } };

    reader.resizeSubject$.next();
    await vi.advanceTimersByTimeAsync(400);
    expect(resizes()).toBe(0);

    showPage();
    await vi.advanceTimersByTimeAsync(400);
    expect(resizes()).toBe(1);
    vi.useRealTimers();
  });

  describe('opening the file (#1316)', () => {
    const notAnEpub = () => Promise.reject(new Error('End of data reached'));

    it('hands the bytes from the cache to epub.js, with no URL for it to fetch', async () => {
      const bytes = new ArrayBuffer(8);
      epubFiles.load.mockResolvedValueOnce({ bytes, fromCache: false });
      vi.mocked(ePub).mockClear();

      await setupComponent();

      expect(vi.mocked(ePub).mock.calls).toEqual([[{}]]);
      expect(opens).toEqual([[bytes, 'binary']]);
    });

    it('lays the first page out at the size the page has once the file is here', async () => {
      let arrive!: (file: { bytes: ArrayBuffer; fromCache: boolean }) => void;
      epubFiles.load.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
      await setupComponent();
      const page = fixture.nativeElement.querySelector('#epub-page') as HTMLElement;
      Object.defineProperty(page, 'clientWidth', { value: 1178 });
      Object.defineProperty(page, 'clientHeight', { value: 744 });
      lastRendition.settings = { width: 1280, height: 744 };

      arrive({ bytes: new ArrayBuffer(8), fromCache: false });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(lastRendition.settings).toEqual({ width: 1178, height: 744 });
    });

    it('shows the failure state for a downloaded file that does not open', async () => {
      openResults = [notAnEpub];

      await setupComponent();
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.error-overlay')).not.toBeNull();
      expect(epubFiles.forget).not.toHaveBeenCalled();
    });

    it('drops a kept copy that does not open and downloads the book instead', async () => {
      epubFiles.load.mockResolvedValueOnce({ bytes: new ArrayBuffer(8), fromCache: true });
      openResults = [notAnEpub];
      vi.mocked(ePub).mockClear();

      await setupComponent();
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();

      expect(epubFiles.forget).toHaveBeenCalledExactlyOnceWith('book-1');
      expect(vi.mocked(ePub)).toHaveBeenCalledTimes(2);
      expect(fixture.nativeElement.querySelector('.error-overlay')).toBeNull();
    });

    it('gives up after one retry when the fresh file does not open either', async () => {
      const keptCopy = { bytes: new ArrayBuffer(8), fromCache: true };
      epubFiles.load.mockResolvedValueOnce(keptCopy).mockResolvedValueOnce(keptCopy);
      openResults = [notAnEpub, notAnEpub];
      vi.mocked(ePub).mockClear();

      await setupComponent();
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();

      expect(vi.mocked(ePub)).toHaveBeenCalledTimes(2);
      expect(fixture.nativeElement.querySelector('.error-overlay')).not.toBeNull();
    });

    it('does not open a file that arrives after the reader has gone', async () => {
      let arrive!: (file: { bytes: ArrayBuffer; fromCache: boolean }) => void;
      epubFiles.load.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));

      await setupComponent();
      fixture.destroy();
      arrive({ bytes: new ArrayBuffer(8), fromCache: false });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(opens).toEqual([]);
    });

    it('releases the unpacked assets with the book', async () => {
      const destroy = vi.spyOn(EpubLazyResources.prototype, 'destroy');
      await setupComponent();

      fixture.destroy();

      expect(destroy).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * Theme-following normalization: both Nostos themes are registered once per
 * rendition via `rendition.themes` and the one matching the app theme is
 * selected at rendition creation (before first display), and every newly
 * rendered chapter inherits it. The fake rendition's `themes` object mimics
 * the verified epub.js 0.3.93 Themes behavior: an inject hook registered on
 * `hooks.content` injects the CURRENT theme's rules and body class into
 * every new contents.
 */
describe('EpubReader theme-following normalization', () => {
  let fixture: ComponentFixture<EpubReader>;
  let log: string[];
  let contentHooks: ((contents: any) => void)[];
  let hookRegistrations: number;
  let renditions: any[];
  let books: any[];

  const notesService = {
    list: vi.fn(() => of([])),
    create: vi.fn(() => of({ id: 'n1' } as never)),
  };
  const booksService = {
    getLocations: vi.fn(() => of({ locations: null })),
    saveLocations: vi.fn(() => of(null)),
    updateProgress: vi.fn(() => of(null)),
    get: vi.fn(() => of({ lastLocation: null })),
  };

  const makeContents = () => {
    const doc = new DOMParser().parseFromString(
      '<html><head></head><body></body></html>',
      'text/html',
    );
    return { document: doc, window, content: doc.body };
  };

  const createFakeBook = () => {
    contentHooks = [];

    const themes = {
      rules: {} as Record<string, Record<string, Record<string, string>>>,
      registered: [] as string[],
      selected: [] as string[],
      current: 'default',
      fontSize: vi.fn(),
      register(name: string, rules: any) {
        themes.rules[name] = rules;
        themes.registered.push(name);
        log.push(`register:${name}`);
      },
      select(name: string) {
        themes.selected.push(name);
        themes.current = name;
        log.push(`select:${name}`);
      },
    };

    const rendition = {
      hooks: {
        content: {
          register: vi.fn((cb: (contents: any) => void) => {
            contentHooks.push(cb);
            hookRegistrations++;
          }),
        },
      },
      themes,
      on: vi.fn(),
      off: vi.fn(),
      annotations: { highlight: vi.fn(), add: vi.fn(), remove: vi.fn() },
      getContents: vi.fn(() => []),
      views: vi.fn(() => []),
      getRange: vi.fn(),
      display: vi.fn(() => {
        log.push('display');
        return Promise.resolve();
      }),
      resize: vi.fn(),
      next: vi.fn(),
      prev: vi.fn(),
      currentLocation: vi.fn(() => ({ start: { cfi: 'epubcfi(/6/4)' } })),
    };

    // Mimic epub.js Themes' constructor hook: every new contents document
    // receives the CURRENT theme's rules (injected stylesheet) and the
    // theme class on the body.
    rendition.hooks.content.register((contents: any) => {
      const active = themes.current;
      if (themes.rules[active]) {
        const style = contents.document.createElement('style');
        style.id = `epubjs-inserted-css-${active}`;
        style.textContent = `${active} ${JSON.stringify(themes.rules[active])}`;
        contents.document.head.appendChild(style);
        contents.document.body.classList.add(active);
      }
    });

    const book = {
      renderTo: vi.fn(() => {
        renditions.push(rendition);
        return rendition;
      }),
      ready: Promise.resolve({ navigation: { toc: [] } }),
      loaded: { metadata: Promise.resolve({ language: 'en' }) },
      on: vi.fn(),
      off: vi.fn(),
      locations: {
        load: vi.fn(),
        generate: vi.fn(() => Promise.resolve()),
        save: vi.fn(),
        length: () => 0,
        percentageFromCfi: () => 0,
        locationFromCfi: () => 0,
      },
      navigation: { toc: [] },
      spine: SERIALIZE_HOOKS,
      open: vi.fn(() => Promise.resolve()),
      destroy: vi.fn(() => log.push('book-destroy')),
    };
    books.push(book);
    return { book, rendition, themes };
  };

  beforeEach(async () => {
    log = [];
    renditions = [];
    books = [];
    hookRegistrations = 0;
    localStorage.clear();
    vi.mocked(ePub).mockImplementation(() => createFakeBook().book as never);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    await TestBed.configureTestingModule({
      imports: [EpubReader],
      providers: [
        { provide: NotesService, useValue: notesService },
        { provide: BooksService, useValue: booksService },
        { provide: EpubFileCacheService, useValue: epubFiles },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function setupComponent() {
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    // Settle book.ready + rendition.display() + service subscriptions + effects.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('registers both normalizations exactly once and selects the app theme before first display', async () => {
    await setupComponent();

    const themes = renditions[0].themes;
    expect(themes.registered).toEqual(['nostos-light', 'nostos-sepia', 'nostos-mist', 'nostos-study', 'nostos-dark']);
    expect(log.filter((l) => l.startsWith('register:')).length).toBe(5);
    // The eager selection at rendition creation happens BEFORE display().
    // The test env has no stored choice and no dark OS preference: light.
    expect(log.indexOf('select:nostos-light')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('select:nostos-light')).toBeLessThan(log.indexOf('display'));
    expect(themes.current).toBe('nostos-light');
    // The registered rules are the light tokens (white surface, dark ink,
    // publisher-color normalization, link + selection colors).
    const rules = themes.rules['nostos-light'];
    expect(rules.body.background).toBe('#ffffff !important');
    expect(rules.body.color).toBe('#1a1a1a !important');
    expect(rules['body *'].color).toBe('inherit !important');
    expect(rules['a:any-link'].color).toBe('#526d87 !important');
    // The dark rules mirror the dark tokens (slate ground, silver ink).
    const dark = themes.rules['nostos-dark'];
    expect(dark.body.background).toBe('#121318 !important');
    expect(dark.body.color).toBe('#f0f1f4 !important');
    // Sepia's page is its reading paper, the richer cream, with brown-black ink;
    // Writer's Study's is the warm desk with cream ink (#1074).
    expect(themes.rules['nostos-sepia'].body.background).toBe('#fbf4e5 !important');
    expect(themes.rules['nostos-sepia'].body.color).toBe('#2f241a !important');
    expect(themes.rules['nostos-study'].body.background).toBe('#1a1814 !important');
    expect(themes.rules['nostos-mist'].body.background).toBe('#1e2026 !important');
  });

  it('a chapter rendered after the eager selection inherits the app-theme rules', async () => {
    await setupComponent();

    // Simulate a new section: epub.js fires every registered content hook
    // with the new contents document.
    const contents = makeContents();
    contentHooks.forEach((hook) => hook(contents));

    expect(contents.document.body.classList.contains('nostos-light')).toBe(true);
    const themeStyle = contents.document.getElementById('epubjs-inserted-css-nostos-light');
    expect(themeStyle).not.toBeNull();
    expect(themeStyle!.textContent).toContain('#ffffff');
  });

  it('a stored dark theme selects the dark normalization before first display', async () => {
    localStorage.setItem('nostos.theme', 'dark');
    await setupComponent();

    const themes = renditions[0].themes;
    expect(themes.current).toBe('nostos-dark');
    expect(log.indexOf('select:nostos-dark')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('select:nostos-dark')).toBeLessThan(log.indexOf('display'));

    const contents = makeContents();
    contentHooks.forEach((hook) => hook(contents));
    expect(contents.document.body.classList.contains('nostos-dark')).toBe(true);
  });

  it('an in-book theme switch is colour-only: same rendition, no re-display, no reflow (#651)', async () => {
    await setupComponent();
    const rendition = renditions[0];
    const themes = rendition.themes;
    const displays = log.filter((entry) => entry === 'display').length;
    themes.fontSize.mockClear();
    rendition.resize.mockClear();

    TestBed.inject(ThemeService).setChoice('dark');
    fixture.detectChanges();

    expect(themes.current).toBe('nostos-dark');
    expect(renditions).toHaveLength(1);
    expect(log.filter((entry) => entry === 'display').length).toBe(displays);
    expect(themes.fontSize).not.toHaveBeenCalled();
    expect(rendition.resize).not.toHaveBeenCalled();

    // A section loaded after the switch arrives in the new theme, with no
    // old-theme frame.
    const contents = makeContents();
    contentHooks.forEach((hook) => hook(contents));
    expect(contents.document.body.classList.contains('nostos-dark')).toBe(true);
    expect(contents.document.body.classList.contains('nostos-light')).toBe(false);

    TestBed.inject(ThemeService).setChoice('sepia');
    fixture.detectChanges();
    expect(themes.current).toBe('nostos-sepia');
    expect(renditions).toHaveLength(1);

    TestBed.inject(ThemeService).setChoice('light');
    fixture.detectChanges();
    expect(themes.current).toBe('nostos-light');
    expect(renditions).toHaveLength(1);
  });

  it('font size persists reader-wide and adopts the old per-book value', async () => {
    await setupComponent();

    const component = fixture.componentInstance;
    component.zoomIn();
    component.zoomIn();
    expect(localStorage.getItem('nostos.epub-font-size')).toBe('120');
    expect(localStorage.getItem('nostos.epub-font-size.book-1')).toBeNull();

    // A legacy per-book value is adopted when no reader-wide size exists.
    localStorage.removeItem('nostos.epub-font-size');
    localStorage.setItem('nostos.epub-font-size.book-2', '130');
    fixture.destroy();
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-2');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(localStorage.getItem('nostos.epub-font-size')).toBe('130');
    expect(renditions[1].themes.fontSize).toHaveBeenCalledWith('130%');
  });

  it('coalesces a burst of text-size steps into two re-paginations', async () => {
    await setupComponent();
    vi.useFakeTimers();
    try {
      const component = fixture.componentInstance;
      const themes = renditions[0].themes;
      themes.fontSize.mockClear();

      // Five steps, the way a reader hunts for a comfortable size. Each apply
      // re-paginates the whole section and widens its strip, so applying once
      // per click is what makes this feel slow — measured on a real chapter:
      // 1.2s still re-laying-out after the last of five clicks, with the strip
      // growing 11.9k -> 29.5k px.
      for (let i = 0; i < 5; i++) component.zoomIn();

      // Leading edge: the first step lands immediately (a lone step stays 32ms).
      expect(themes.fontSize).toHaveBeenCalledTimes(1);
      expect(themes.fontSize).toHaveBeenLastCalledWith('110%');

      // …and the rest collapse into ONE trailing apply at the final size.
      vi.advanceTimersByTime(300);
      expect(themes.fontSize).toHaveBeenCalledTimes(2);
      expect(themes.fontSize).toHaveBeenLastCalledWith('150%');
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips the trailing apply when it would repaint the same size', async () => {
    await setupComponent();
    vi.useFakeTimers();
    try {
      const component = fixture.componentInstance;
      const themes = renditions[0].themes;
      themes.fontSize.mockClear();

      component.zoomIn();
      expect(themes.fontSize).toHaveBeenCalledTimes(1);

      // The quiet-window apply fires with the value it already applied — a
      // second full re-pagination that would buy nothing.
      vi.advanceTimersByTime(300);
      expect(themes.fontSize).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces rapid typography changes the same way', async () => {
    await setupComponent();
    vi.useFakeTimers();
    try {
      const component = fixture.componentInstance;
      const applied = vi.spyOn(
        (component as unknown as { typographyController: { applyTypographyToOpenContents(): void } })
          .typographyController,
        'applyTypographyToOpenContents',
      );

      component.setTypography({ fontFamily: 'sans' });
      expect(applied).toHaveBeenCalledTimes(1); // leading edge
      component.setTypography({ fontFamily: 'mono' });
      component.setTypography({ fontFamily: 'publisher' });
      expect(applied).toHaveBeenCalledTimes(1); // deferred, not once per click

      vi.advanceTimersByTime(300);
      expect(applied).toHaveBeenCalledTimes(2); // one apply, at the end
      expect(component.typography().fontFamily).toBe('publisher');
    } finally {
      vi.useRealTimers();
    }
  });

  it('annotation styles stay visible alongside the eager theme normalization', async () => {
    await setupComponent();

    const contents = makeContents();
    contentHooks.forEach((hook) => hook(contents));

    // Light normalization styles AND annotation styles coexist in the same
    // contents head.
    expect(contents.document.getElementById('epubjs-inserted-css-nostos-light')).not.toBeNull();
    const annotationStyle = Array.from(contents.document.head.querySelectorAll('style')).find(
      (s) => s.textContent?.includes('user-select: text'),
    );
    expect(annotationStyle).toBeDefined();
    expect(annotationStyle!.textContent).toContain('user-select: text');

    // The `.epubjs-hl*` fill rules that used to live here were DEAD CODE: the
    // highlight marks are built in a pane SVG in the PARENT document, so a rule
    // inside the contents document cannot reach them. The colour is passed to
    // epub.js as an explicit fill instead (issue #225 §1.6).
    expect(contents.document.head.textContent).not.toContain('.epubjs-hl');
  });

  it('reopening the reader keeps no stale rendition or duplicate effects', async () => {
    await setupComponent();
    const firstRendition = renditions[0];

    fixture.destroy();

    // Reopen: a fresh component instance builds a fresh rendition.
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(renditions.length).toBe(2);
    const secondRendition = renditions[1];

    // Exactly two content hooks per rendition (themes inject + component).
    expect(hookRegistrations).toBe(4);

    // Each rendition registered every Nostos theme exactly once.
    const all = ['nostos-light', 'nostos-sepia', 'nostos-mist', 'nostos-study', 'nostos-dark'];
    expect(firstRendition.themes.registered).toEqual(all);
    expect(secondRendition.themes.registered).toEqual(all);
  });

  /**
   * Issue #225 §1.2. The rendition reports its opening section as soon as it
   * lays out; the saved position arrives from the Book the shell passed down.
   * Persisting the opening section is what silently reset a reader's position.
   */
  it('never persists the opening section over the saved position', async () => {
    const OPENING_CFI = 'epubcfi(/6/2!/4/1:0)';

    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', { id: 'book-1', lastLocation: OPENING_CFI } as never);
    fixture.detectChanges();

    const writesBefore = booksService.updateProgress.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 1100));

    // The restore was applied (from the input, with no second GET) …
    expect(renditions[0].display).toHaveBeenCalledWith(OPENING_CFI);
    expect(booksService.get).not.toHaveBeenCalled();

    // … and neither the opening section nor where the unconfirmed restore
    // left the page is written over the saved position (#1271).
    const writes = booksService.updateProgress.mock.calls.slice(writesBefore);
    expect(writes).toEqual([]);
  });

  /**
   * Issue #225 §1.5. The contents document is an iframe: a key pressed while
   * reading never reaches the shell's document listener.
   */
  it('forwards Ctrl/Cmd+F pressed inside the EPUB iframe to the shell', async () => {
    await setupComponent();

    const contents = makeContents();
    contentHooks.forEach((hook) => hook(contents));
    const emit = vi.spyOn(fixture.componentInstance.searchRequested, 'emit');

    const ctrl = new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    contents.document.dispatchEvent(ctrl);

    expect(ctrl.defaultPrevented).toBe(true);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('turns pages from keys pressed inside the contents document', async () => {
    await setupComponent();

    const contents = makeContents();
    contentHooks.forEach((hook) => hook(contents));

    const rendition = renditions[0];
    const press = (key: string, init: KeyboardEventInit = {}) =>
      contents.document.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );

    press('ArrowRight');
    press('PageDown');
    press(' ');
    expect(rendition.next).toHaveBeenCalledTimes(3);

    press('ArrowLeft');
    press('PageUp');
    press(' ', { shiftKey: true });
    expect(rendition.prev).toHaveBeenCalledTimes(3);

    // A text field inside the book keeps its own key semantics.
    const input = contents.document.createElement('input');
    contents.document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    // An unhandled key changes nothing either.
    press('a');

    expect(rendition.next).toHaveBeenCalledTimes(3);
  });
});

describe('typographyCss', () => {
  it('keeps the publisher typeface on Publisher but applies spacing', () => {
    const css = typographyCss({ fontFamily: 'publisher', lineHeight: 1.6, margin: 'normal' });
    expect(css).not.toContain('font-family');
    expect(css).toContain(
      'body,body p,body blockquote,body li,body dt,body dd,body figcaption,body caption,body td,body th{line-height:1.6 !important;}',
    );
    // Text size stays owned by epub.js, and margins stay on our own viewer
    // (see marginInsetPercent). typographyCss must not fight either control.
    expect(css).not.toContain('font-size');
    expect(css).not.toContain('padding');
  });

  it('overrides explicit publisher fonts on normal reading text and headings', () => {
    const css = typographyCss({ fontFamily: 'sans', lineHeight: 2.0, margin: 'wide' });
    expect(css).toContain(
      'body,body p,body blockquote,body li,body dt,body dd,body figcaption,body caption,body td,body th,body h1,body h2,body h3,body h4,body h5,body h6,',
    );
    expect(css).toContain(
      '{font-family:system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;}',
    );
    expect(css).toContain('line-height:2 !important');
    expect(css).not.toContain('font-size');
    expect(css).not.toContain('padding');
    expect(typographyCss({ fontFamily: 'mono', lineHeight: 1.6, margin: 'normal' })).toContain(
      'font-family:ui-monospace, SFMono-Regular, monospace !important',
    );
  });

  it('does not flatten directly styled code, preformatted text or icon glyph fonts', () => {
    const publisher = document.createElement('style');
    publisher.textContent =
      'p,h2{font-family:"PublisherSerif";line-height:1.2}' +
      'pre,code{font-family:"PublisherCode"}' +
      '.book-icon{font-family:"PublisherIcons"}';

    const nostos = document.createElement('style');
    nostos.textContent = typographyCss({ fontFamily: 'sans', lineHeight: 1.8, margin: 'normal' });

    const host = document.createElement('div');
    host.innerHTML =
      '<p data-testid="prose">Text <code data-testid="code">x</code>' +
      '<span class="book-icon" data-testid="icon">\ue000</span></p>' +
      '<h2 data-testid="heading">Heading</h2>' +
      '<pre data-testid="pre">const x = 1;</pre>';

    document.head.append(publisher, nostos);
    document.body.appendChild(host);
    markGlyphElements(document);

    try {
      const prose = host.querySelector<HTMLElement>('[data-testid="prose"]')!;
      const heading = host.querySelector<HTMLElement>('[data-testid="heading"]')!;
      const code = host.querySelector<HTMLElement>('[data-testid="code"]')!;
      const pre = host.querySelector<HTMLElement>('[data-testid="pre"]')!;
      const icon = host.querySelector<HTMLElement>('[data-testid="icon"]')!;

      expect(getComputedStyle(prose).fontFamily).toContain('system-ui');
      expect(getComputedStyle(heading).fontFamily).toContain('system-ui');
      // jsdom 31's CSS engine resolves a unitless line-height to the used pixel
      // value; older jsdom echoed the unitless number. Compare the ratio to the
      // computed font size so the assertion means the same thing either way.
      const proseStyle = getComputedStyle(prose);
      const lineHeight = parseFloat(proseStyle.lineHeight);
      const fontSize = parseFloat(proseStyle.fontSize);
      expect(fontSize).toBeGreaterThan(0);
      const ratio = proseStyle.lineHeight.endsWith('px') ? lineHeight / fontSize : lineHeight;
      expect(ratio).toBeCloseTo(1.8, 5);
      expect(getComputedStyle(code).fontFamily).toContain('PublisherCode');
      expect(getComputedStyle(pre).fontFamily).toContain('PublisherCode');
      expect(getComputedStyle(icon).fontFamily).toContain('PublisherIcons');
    } finally {
      host.remove();
      nostos.remove();
      publisher.remove();
    }
  });

  it('reaches running text inside publisher-styled inline elements', () => {
    // The Curley Spinoza conversion: every text run is a span that names its own font.
    const publisher = document.createElement('style');
    publisher.textContent =
      '.S-DefaultFontStyle{font-family:"Times New Roman"}' +
      'strong{font-family:Arial}' +
      '.ref{font-family:"PublisherSerif"}';

    const nostos = document.createElement('style');
    nostos.textContent = typographyCss({ fontFamily: 'sans', lineHeight: 1.6, margin: 'normal' });

    const host = document.createElement('div');
    host.innerHTML =
      '<p><strong data-testid="label">Post. 1</strong>' +
      '<span class="S-DefaultFontStyle" data-testid="run">: The human body ' +
      '<a class="ref" href="#" data-testid="link">IIP13</a></span>' +
      '<code><span class="S-DefaultFontStyle" data-testid="in-code">x</span></code></p>';

    document.head.append(publisher, nostos);
    document.body.appendChild(host);
    markGlyphElements(document);

    try {
      const font = (id: string) =>
        getComputedStyle(host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!).fontFamily;
      expect(font('run')).toContain('system-ui');
      expect(font('label')).toContain('system-ui');
      expect(font('link')).toContain('system-ui');
      expect(font('in-code')).toContain('Times New Roman');
    } finally {
      host.remove();
      nostos.remove();
      publisher.remove();
    }
  });

  it('takes publisher-floated illustrations out of the float on a narrow page only', () => {
    const publisher = document.createElement('style');
    publisher.textContent = '.floatl{float:left;margin-right:1em}';
    const host = document.createElement('div');
    host.innerHTML =
      '<img class="floatl" data-testid="img" alt="" width="40" height="40">' +
      '<p class="floatl" data-testid="text">floated text without a picture</p>' +
      '<p data-testid="plain">plain</p>';
    document.head.append(publisher);
    document.body.appendChild(host);
    markFloatedIllustrations(document);

    try {
      const has = (id: string) =>
        host.querySelector(`[data-testid="${id}"]`)!.hasAttribute('data-nostos-float');
      expect(has('img')).toBe(true);
      expect(has('text')).toBe(false);
      expect(has('plain')).toBe(false);

      for (const fontFamily of ['libron', 'publisher'] as const) {
        const css = typographyCss({ fontFamily, lineHeight: 1.6, margin: 'normal' });
        expect(css).toContain('@media (max-width:480px){[data-nostos-float]{float:none !important;');
      }
    } finally {
      host.remove();
      publisher.remove();
    }
  });

  it('sets Libron with a conventional serif fallback', () => {
    const css = typographyCss({ fontFamily: 'libron', lineHeight: 1.6, margin: 'normal' });
    expect(css).toContain(
      'font-family:"Libron", Georgia, "Times New Roman", Times, serif !important',
    );
  });
});

describe('EPUB typeface model (issue #670)', () => {
  it('defaults to Libron and keeps the other defaults', () => {
    expect(DEFAULT_TYPOGRAPHY).toEqual({ fontFamily: 'libron', lineHeight: 1.6, margin: 'normal' });
  });

  it('offers exactly Libron, Publisher, Sans, Mono, in that order', () => {
    expect(EPUB_FONT_OPTIONS).toEqual([
      { value: 'libron', label: 'Libron' },
      { value: 'publisher', label: 'Publisher' },
      { value: 'sans', label: 'Sans' },
      { value: 'mono', label: 'Mono' },
    ]);
  });

  it('migrates stored values and falls back to Libron for anything unknown', () => {
    expect(fontFamilyFromStored('default')).toBe('publisher');
    expect(fontFamilyFromStored('serif')).toBe('libron');
    expect(fontFamilyFromStored('sans')).toBe('sans');
    expect(fontFamilyFromStored('mono')).toBe('mono');
    expect(fontFamilyFromStored('libron')).toBe('libron');
    expect(fontFamilyFromStored('publisher')).toBe('publisher');
    for (const bad of ['comic-sans', '', 'toString', 'constructor', undefined, null, 3, {}]) {
      expect(fontFamilyFromStored(bad)).toBe('libron');
    }
  });

  it('declares the four bundled Libron faces against app-absolute URLs', () => {
    const css = libronFontFaceCss('https://nostos.example/app/');
    const faces = css.split('@font-face').filter(Boolean);
    expect(faces).toHaveLength(4);
    const expected = [
      ['normal', 400, 'Libron-Regular.woff2'],
      ['italic', 400, 'Libron-Italic.woff2'],
      ['normal', 700, 'Libron-Bold.woff2'],
      ['italic', 700, 'Libron-BoldItalic.woff2'],
    ] as const;
    expected.forEach(([style, weight, file], i) => {
      expect(faces[i]).toContain('font-family:"Libron"');
      expect(faces[i]).toContain(`font-style:${style};`);
      expect(faces[i]).toContain(`font-weight:${weight};`);
      expect(faces[i]).toContain(
        `src:url("https://nostos.example/app/fonts/libron/${file}") format("woff2")`,
      );
    });
    // Bundled with the app: no third-party font host.
    expect(css).not.toMatch(/googleapis|gstatic|jsdelivr|unpkg/);
  });
});

describe('marginInsetPercent', () => {
  it('maps the presets to outer margins, narrow being the book as published', () => {
    expect(marginInsetPercent('narrow')).toBe(0);
    expect(marginInsetPercent('normal')).toBe(4);
    expect(marginInsetPercent('wide')).toBe(8);
  });
});

describe('EpubReader typography persistence', () => {
  let fixture: ComponentFixture<EpubReader>;

  const notesService = {
    list: vi.fn(() => of([])),
    create: vi.fn(() => of({ id: 'n1' } as never)),
  };
  const booksService = {
    getLocations: vi.fn(() => of({ locations: null })),
    saveLocations: vi.fn(() => of(null)),
    updateProgress: vi.fn(() => of(null)),
    get: vi.fn(() => of({ lastLocation: null })),
  };

  function makeDocument() {
    const doc = new DOMParser().parseFromString(
      '<html><head></head><body></body></html>',
      'text/html',
    );
    return doc;
  }

  beforeEach(async () => {
    localStorage.clear();
    vi.mocked(ePub).mockImplementation(
      () =>
        ({
          renderTo: () => ({
            hooks: { content: { register: vi.fn() } },
            themes: { register: vi.fn(), select: vi.fn(), fontSize: vi.fn() },
            on: vi.fn(),
            off: vi.fn(),
            getContents: () => [],
            display: vi.fn(() => Promise.resolve()),
            resize: vi.fn(),
          }),
          ready: Promise.resolve({ navigation: { toc: [] } }),
          loaded: { metadata: Promise.resolve({ language: 'en' }) },
          on: vi.fn(),
          off: vi.fn(),
          locations: {
            load: vi.fn(),
            generate: vi.fn(() => Promise.resolve()),
            save: vi.fn(),
            length: () => 0,
            percentageFromCfi: () => 0,
            locationFromCfi: () => 0,
          },
          navigation: { toc: [] },
          spine: SERIALIZE_HOOKS,
          open: vi.fn(() => Promise.resolve()),
          destroy: vi.fn(),
        }) as never,
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    await TestBed.configureTestingModule({
      imports: [EpubReader],
      providers: [
        { provide: NotesService, useValue: notesService },
        { provide: BooksService, useValue: booksService },
        { provide: EpubFileCacheService, useValue: epubFiles },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-9');
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('persists one reader-wide preference and restores it on open', () => {
    const component = fixture.componentInstance;
    component.setTypography({ fontFamily: 'sans', lineHeight: 1.8 });
    // One key for the whole reader, not per book.
    expect(JSON.parse(localStorage.getItem('nostos.epub-typography')!)).toEqual({
      fontFamily: 'sans',
      lineHeight: 1.8,
      margin: 'normal',
    });
    expect(localStorage.getItem('nostos.epub-typography.book-9')).toBeNull();

    // Reopen: the remembered typography is restored, not the defaults.
    component.loadBook('book-9');
    expect(component.typography()).toEqual({
      fontFamily: 'sans',
      lineHeight: 1.8,
      margin: 'normal',
    });
  });

  it('adopts a per-book value written by an earlier version, once', () => {
    const component = fixture.componentInstance;
    localStorage.clear();
    localStorage.setItem(
      'nostos.epub-typography.book-9',
      JSON.stringify({ fontFamily: 'mono', lineHeight: 2, margin: 'wide' }),
    );

    component.loadBook('book-9');

    // The book's own choice is honoured…
    expect(component.typography()).toEqual({ fontFamily: 'mono', lineHeight: 2, margin: 'wide' });
    // …and becomes the reader-wide preference for every other book.
    expect(JSON.parse(localStorage.getItem('nostos.epub-typography')!)).toEqual({
      fontFamily: 'mono',
      lineHeight: 2,
      margin: 'wide',
    });
  });

  it('opens in Libron when no preference has been saved', () => {
    expect(localStorage.getItem('nostos.epub-typography')).toBeNull();
    expect(fixture.componentInstance.typography()).toEqual({
      fontFamily: 'libron',
      lineHeight: 1.6,
      margin: 'normal',
    });
  });

  it.each([
    ['default', 'publisher'],
    ['serif', 'libron'],
    ['sans', 'sans'],
    ['mono', 'mono'],
  ])('reads a saved "%s" typeface as %s and keeps the rest of the preference', (saved, now) => {
    const component = fixture.componentInstance;
    localStorage.setItem(
      'nostos.epub-typography',
      JSON.stringify({ fontFamily: saved, lineHeight: 1.8, margin: 'wide' }),
    );

    component.loadBook('book-9');

    expect(component.typography()).toEqual({ fontFamily: now, lineHeight: 1.8, margin: 'wide' });
  });

  it('migrates a per-book value written under the old names too', () => {
    const component = fixture.componentInstance;
    localStorage.setItem(
      'nostos.epub-typography.book-9',
      JSON.stringify({ fontFamily: 'default', lineHeight: 2, margin: 'wide' }),
    );

    component.loadBook('book-9');

    expect(component.typography().fontFamily).toBe('publisher');
    expect(JSON.parse(localStorage.getItem('nostos.epub-typography')!).fontFamily).toBe(
      'publisher',
    );
  });

  it('ignores an invalid stored preference rather than trusting it', () => {
    const component = fixture.componentInstance;
    localStorage.clear();
    localStorage.setItem(
      'nostos.epub-typography',
      JSON.stringify({ fontFamily: 'comic-sans', lineHeight: 7, margin: 'enormous' }),
    );

    component.loadBook('book-9');

    expect(component.typography()).toEqual({
      fontFamily: 'libron',
      lineHeight: DEFAULT_TYPOGRAPHY.lineHeight,
      margin: 'normal',
    });
  });

  it('reset restores the Nostos defaults, Libron included', () => {
    const component = fixture.componentInstance;
    component.setTypography({ fontFamily: 'mono', margin: 'wide' });
    component.zoomIn();
    component.resetTypography();
    expect(component.typography()).toEqual({
      fontFamily: 'libron',
      lineHeight: 1.6,
      margin: 'normal',
    });
    expect(JSON.parse(localStorage.getItem('nostos.epub-typography')!).fontFamily).toBe('libron');
    expect(component.fontSizePercent()).toBe(100);
    expect(localStorage.getItem('nostos.epub-font-size')).toBe('100');
  });

  it('writes the rules into newly rendered sections', () => {
    const component = fixture.componentInstance;
    component.setTypography({ fontFamily: 'libron', lineHeight: 2.0, margin: 'narrow' });

    const doc = makeDocument();
    (component as unknown as { typographyController: { upsertTypographyStyle: (d: Document) => void } })
      .typographyController.upsertTypographyStyle(doc);
    const style = doc.getElementById('nostos-typography');
    expect(style?.textContent).toContain(
      'font-family:"Libron", Georgia, "Times New Roman", Times, serif !important',
    );
    expect(style?.textContent).not.toContain('padding');
  });

  it('gives every section the Libron faces, once, ahead of the typography rules', () => {
    const component = fixture.componentInstance;
    const upsert = (d: Document) =>
      (component as unknown as { typographyController: { upsertTypographyStyle: (d: Document) => void } })
        .typographyController.upsertTypographyStyle(d);

    // Two sections, as epub.js renders them: each is its own document.
    const [first, second] = [makeDocument(), makeDocument()];
    for (const doc of [first, second]) {
      upsert(doc);
      const fonts = doc.getElementById('nostos-reader-fonts');
      expect(fonts?.textContent).toBe(libronFontFaceCss(document.baseURI));
      expect(fonts?.textContent?.match(/@font-face/g)).toHaveLength(4);
      // The faces are declared before the rule that asks for them.
      expect(fonts?.nextElementSibling?.id).toBe('nostos-typography');
    }

    // The faces stay available whatever is selected, and a repaint of an open
    // section does not stack a second copy.
    component.setTypography({ fontFamily: 'publisher' });
    upsert(first);
    expect(first.querySelectorAll('#nostos-reader-fonts')).toHaveLength(1);
    expect(first.getElementById('nostos-typography')?.textContent).not.toContain('font-family');
  });

  it('repaints open sections in place on a typeface change, without re-displaying', () => {
    const component = fixture.componentInstance;
    const rendition = (component as unknown as {
      rendition: { display: ReturnType<typeof vi.fn>; getContents: () => unknown };
    }).rendition;
    const doc = makeDocument();
    rendition.getContents = () => [{ document: doc }];
    const displaysBefore = rendition.display.mock.calls.length;
    const progressBefore = booksService.updateProgress.mock.calls.length;

    vi.useFakeTimers();
    try {
      for (const fontFamily of ['publisher', 'sans', 'mono', 'libron'] as const) {
        component.setTypography({ fontFamily });
        vi.runAllTimers();
        expect(doc.getElementById('nostos-typography')?.textContent).toBe(
          typographyCss({ ...DEFAULT_TYPOGRAPHY, fontFamily }),
        );
      }
    } finally {
      vi.useRealTimers();
    }

    // The reading position is epub.js's to keep across the re-layout: the
    // reader neither navigates nor writes a new position for a typeface change.
    expect(rendition.display.mock.calls.length).toBe(displaysBefore);
    expect(booksService.updateProgress.mock.calls.length).toBe(progressBefore);
  });

  it('resizes the rendition into the padded page box when the margin changes', () => {
    const component = fixture.componentInstance;
    const rendition = (component as unknown as {
      rendition: { resize: ReturnType<typeof vi.fn> } | null;
    }).rendition;
    expect(rendition).toBeTruthy();

    // jsdom reports 0 for layout boxes, so give the page box a size.
    const page = fixture.nativeElement.querySelector('#epub-page') as HTMLElement;
    expect(page).toBeTruthy();
    Object.defineProperty(page, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(page, 'clientHeight', { value: 600, configurable: true });

    vi.useFakeTimers();
    try {
      component.setTypography({ margin: 'wide' });
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }

    // The margin is padding on our viewer, so epub.js has to be told the page
    // got smaller — nothing is written into the book.
    expect(rendition!.resize).toHaveBeenCalledWith(800, 600);
  });

});

/**
 * Issue #225 §1.3 and §1.4. The progress pill used to read "30% • 3h 43m left"
 * on the strength of one location being treated as one minute, and a book whose
 * locations were still generating sat on "Calculating…" for ever.
 */
describe('reader progress reporting (issue #225 §1.3, §1.4)', () => {
  it('reports the percentage and the chapter, never a time estimate', () => {
    expect(progressLabel(30, 'Chapter 3')).toBe('30% • Chapter 3');
    expect(progressLabel(0, null)).toBe('0%');
    expect(progressLabel(100, '')).toBe('100%');
  });

  it('falls back to the spine position as a floor, never a guess', () => {
    expect(spinePercentFrom(0, 10)).toBe(0);
    expect(spinePercentFrom(5, 10)).toBe(50);
    expect(spinePercentFrom(9, 10)).toBe(90);
    // Without a spine index or a spine length there is nothing honest to show.
    expect(spinePercentFrom(null, 10)).toBe(0);
    expect(spinePercentFrom(3, null)).toBe(0);
    expect(spinePercentFrom(0, 0)).toBe(0);
    expect(spinePercentFrom(undefined, undefined)).toBe(0);
  });
});

describe('findTocItemForHref', () => {
  const toc = [
    {
      label: 'Part One',
      target: 'part1.xhtml',
      children: [{ label: 'Chapter 1', target: 'ch1.xhtml#start', children: [] }],
    },
    { label: 'Chapter 2', target: 'ch2.xhtml', children: [] },
  ];

  it('matches on the section and ignores the fragment', () => {
    expect(findTocItemForHref(toc, 'ch1.xhtml#anything')?.label).toBe('Chapter 1');
    expect(findTocItemForHref(toc, 'ch2.xhtml')?.label).toBe('Chapter 2');
    expect(findTocItemForHref(toc, 'part1.xhtml')?.label).toBe('Part One');
  });

  it('returns null when the TOC cannot place the section', () => {
    expect(findTocItemForHref(toc, 'nope.xhtml')).toBeNull();
    expect(findTocItemForHref(toc, null)).toBeNull();
    expect(findTocItemForHref([], 'ch1.xhtml')).toBeNull();
  });
});

describe('resolveEpubTocHref', () => {
  // Root OPF, content and nav in a subfolder: nav hrefs are relative to the nav.
  const spine = [
    { href: 'e978/xhtml/intro.xhtml', index: 0 },
    { href: 'e978/xhtml/chapter01.xhtml', index: 1 },
  ];

  it('resolves an href relative to a nav document in another folder than the OPF', () => {
    expect(resolveEpubTocHref('intro.xhtml', 'e978/xhtml/nav.xhtml', spine)).toBe(
      'e978/xhtml/intro.xhtml',
    );
    expect(resolveEpubTocHref('chapter01.xhtml#sec2', 'e978/xhtml/nav.xhtml', spine)).toBe(
      'e978/xhtml/chapter01.xhtml#sec2',
    );
  });

  it('resolves NCX hrefs and dot segments the same way', () => {
    expect(resolveEpubTocHref('../xhtml/intro.xhtml', 'e978/toc/toc.ncx', spine)).toBe(
      'e978/xhtml/intro.xhtml',
    );
    expect(resolveEpubTocHref('e978/xhtml/intro.xhtml', 'toc.ncx', spine)).toBe(
      'e978/xhtml/intro.xhtml',
    );
  });

  it('keeps an href that already names a spine item', () => {
    expect(resolveEpubTocHref('e978/xhtml/intro.xhtml#a', 'e978/xhtml/nav.xhtml', spine)).toBe(
      'e978/xhtml/intro.xhtml#a',
    );
  });

  it('returns the href unchanged when no spine item matches', () => {
    expect(resolveEpubTocHref('missing.xhtml#x', 'e978/xhtml/nav.xhtml', spine)).toBe(
      'missing.xhtml#x',
    );
    expect(resolveEpubTocHref('#local', 'e978/xhtml/nav.xhtml', spine)).toBe('#local');
    expect(resolveEpubTocHref('intro.xhtml', undefined, [])).toBe('intro.xhtml');
  });

  it('prefers the file beside the nav over a same-named one beside the OPF', () => {
    const twins = [
      { href: 'intro.xhtml', index: 0 },
      { href: 'text/intro.xhtml', index: 1 },
    ];
    for (const items of [twins, [...twins].reverse()]) {
      expect(resolveEpubTocHref('intro.xhtml#a', 'text/nav.xhtml', items)).toBe(
        'text/intro.xhtml#a',
      );
      expect(resolveEpubTocHref('../intro.xhtml#a', 'text/nav.xhtml', items)).toBe('intro.xhtml#a');
    }
  });

  it('keeps a parent-folder spine item apart from a same-named one in the OPF folder', () => {
    // OPF and nav in EPUB/: ../chapter.xhtml and chapter.xhtml are different files.
    const parentFirst = [
      { href: '../chapter.xhtml', index: 0 },
      { href: 'chapter.xhtml', index: 1 },
    ];
    const parentLast = [parentFirst[1], parentFirst[0]];
    const sub = { href: 'sub.xhtml', index: 2 };
    for (const items of [parentFirst, parentLast]) {
      expect(resolveEpubTocHref('chapter.xhtml#sec2', 'nav.xhtml', items)).toBe(
        'chapter.xhtml#sec2',
      );
      expect(resolveEpubTocHref('../chapter.xhtml#sec2', 'nav.xhtml', items)).toBe(
        '../chapter.xhtml#sec2',
      );
      expect(resolveEpubTocHref('../sub.xhtml', 'toc/nav.xhtml', [...items, sub])).toBe(
        'sub.xhtml',
      );
      expect(resolveEpubTocHref('../../chapter.xhtml#a', 'toc/nav.xhtml', items)).toBe(
        '../chapter.xhtml#a',
      );
    }
  });

  it('indexes the spine once for a whole TOC', () => {
    const big = Array.from({ length: 3000 }, (_, i) => ({
      href: `e978/xhtml/part${i}.xhtml`,
      index: i,
    }));
    let hrefReads = 0;
    const counted = big.map((item) => ({
      get href() {
        hrefReads++;
        return item.href;
      },
      index: item.index,
    }));
    const resolve = createEpubTocHrefResolver('e978/xhtml/nav.xhtml', counted);
    const readsAfterBuild = hrefReads;
    for (let i = 0; i < 3000; i++) {
      expect(resolve(`part${i}.xhtml#s`)).toBe(`e978/xhtml/part${i}.xhtml#s`);
    }
    expect(hrefReads).toBe(readsAfterBuild);
  });
});

describe('resolveGroundedEpubResourceHref', () => {
  const nestedSpine = [
    { href: 'xhtml/chapter015.html', index: 14 },
    { href: 'xhtml/chapter016.html', index: 15 },
  ];

  it('keeps a canonical root-OPF manifest href exact', () => {
    expect(
      resolveGroundedEpubResourceHref('xhtml/chapter015.html', 14, nestedSpine),
    ).toBe('xhtml/chapter015.html');
  });

  it('resolves a legacy archive-root href for a nested OPF to the exact spine item', () => {
    expect(
      resolveGroundedEpubResourceHref(
        'TheIdeaofJustice/xhtml/chapter015.html',
        14,
        nestedSpine,
      ),
    ).toBe('xhtml/chapter015.html');
  });

  it('accepts the new canonical nested-OPF locator without adding the package directory', () => {
    expect(
      resolveGroundedEpubResourceHref('xhtml/chapter016.html', 15, nestedSpine),
    ).toBe('xhtml/chapter016.html');
  });

  it('fails closed when a suffix could refer to more than one spine resource', () => {
    const ambiguous = [
      { href: 'volume1/xhtml/chapter01.html', index: 1 },
      { href: 'volume2/xhtml/chapter01.html', index: 2 },
    ];

    expect(
      resolveGroundedEpubResourceHref('xhtml/chapter01.html', null, ambiguous),
    ).toBeNull();
  });

  it('fails closed when the structural path matches but the grounded spine index disagrees', () => {
    expect(
      resolveGroundedEpubResourceHref(
        'TheIdeaofJustice/xhtml/chapter015.html',
        99,
        nestedSpine,
      ),
    ).toBeNull();
  });

  it('returns null for a missing resource instead of guessing', () => {
    expect(
      resolveGroundedEpubResourceHref('unknown/missing.xhtml', null, nestedSpine),
    ).toBeNull();
  });
});

/**
 * PR #582. A resolved `rendition.display(cfi)` is not a settled display:
 * epub.js re-lays-out once the container size is known and then re-displays
 * the view's last seen location (`Rendition.onResized`). On the reported book
 * (*The Idea of Justice*, spine 22, offset 9202) the stale re-display arrived
 * 23 ms after the grounded CFI and silently won: the reader ended at the
 * section start and that position was persisted as reading progress. These
 * specs reproduce that shape with the fake rendition — display the grounded
 * target, then fire the resize/reflow that reports the stale location — and
 * assert the reader stays on (or is returned to) the target, that exactly one
 * controlled retry is used, and that progress writes are held until the target
 * is confirmed.
 */
describe('EpubReader grounded-source settle protection (PR #582)', () => {
  const TARGET_CFI = 'epubcfi(/6/46!/4/36[the0002422]/2[p326]/1:0)';
  const STALE_CFI = 'epubcfi(/6/46!/4/2[the0002366]/1:0)';
  const NEW_TARGET_CFI = 'epubcfi(/6/48!/4/2:0)';
  const USER_CFI = 'epubcfi(/6/50[user]!/4/1:0)';
  const HREF = 'xhtml/chapter015.html';
  const OPENING_CFI = 'epubcfi(/6/2[cover]!/4/1:0)';

  let fixture: ComponentFixture<EpubReader>;
  let contents: any;
  let rendition: any;
  let listeners: Record<string, Array<(...args: unknown[]) => void>>;
  let resizeObservers: Array<() => void>;
  /** What the fake rendition reports as the active location. */
  let liveCfi: string;
  /** Where the re-derived target range would sit; null = no measurable layout. */
  let rangeRect: DOMRect | null;
  /** Width of the rendered section's frame; a paginated section is one wide frame. */
  let sectionWidth = 800;

  const rect = (left: number, top: number, right: number, bottom: number) =>
    ({ left, top, right, bottom, width: right - left, height: bottom - top }) as DOMRect;
  const pageRect = () => rect(0, 0, 800, 600);
  /** The passage's first character inside the visible page box. */
  const onPage = () => rect(96, 48, 140, 72);
  /** The "one page short" shape measured from the defect: past the right edge. */
  const offPage = () => rect(880, 48, 940, 72);

  const notesService = {
    list: vi.fn(() => of([])),
    create: vi.fn(() => of({ id: 'n1' } as never)),
  };
  const booksService = {
    getLocations: vi.fn(() => of({ locations: null })),
    saveLocations: vi.fn(() => of(null)),
    updateProgress: vi.fn((_bookId: string, _location: string, _percentage: number) => of(null)),
    get: vi.fn(() => of({ lastLocation: null })),
  };

  const groundedTarget = (overrides: Partial<ReaderSourceTarget> = {}): ReaderSourceTarget => ({
    type: 'epub',
    epubCfi: TARGET_CFI,
    epubResourceHref: HREF,
    epubSpineIndex: 22,
    epubTextOffset: 4,
    excerpt: 'The cited passage begins here',
    ...overrides,
  });

  const makeRange = () =>
    ({
      setStart: vi.fn(),
      collapse: vi.fn(),
      // jsdom has no Range geometry: absence means "cannot measure" to the
      // component, which then falls back to the reported location.
      getBoundingClientRect: rangeRect ? () => rangeRect as DOMRect : undefined,
    }) as unknown as Range;

  const displayCallsFor = (cfi: string) =>
    rendition.display.mock.calls.filter(([target]: [string?]) => target === cfi).length;

  const emitRelocated = (cfi: string) => {
    liveCfi = cfi;
    (listeners['relocated'] ?? []).forEach((callback) =>
      callback({ start: { cfi, href: HREF, index: 22 } }),
    );
  };

  const emitResized = () => {
    (listeners['resized'] ?? []).forEach((callback) => callback());
  };

  const progressWritesWith = (cfi: string) =>
    booksService.updateProgress.mock.calls.filter(([, location]) => location === cfi);

  beforeEach(async () => {
    localStorage.clear();
    listeners = {};
    resizeObservers = [];
    liveCfi = OPENING_CFI;
    rangeRect = null;

    const doc = document.implementation.createHTMLDocument('chapter');
    doc.body.innerHTML =
      '<p>The cited passage begins here and continues to the end of the paragraph.</p>' +
      '<p>A following paragraph stays put.</p>';
    vi.spyOn(doc, 'createRange').mockImplementation(() => makeRange());

    sectionWidth = 800;
    const frame = { getBoundingClientRect: () => rect(0, 0, sectionWidth, 600) };
    contents = {
      document: doc,
      window: { frameElement: frame },
      section: { href: HREF },
      range: vi.fn(() => makeRange()),
      cfiFromRange: vi.fn(() => TARGET_CFI),
    };

    rendition = {
      hooks: { content: { register: vi.fn() } },
      themes: { register: vi.fn(), select: vi.fn(), fontSize: vi.fn() },
      on: vi.fn((type: string, callback: (...args: unknown[]) => void) => {
        (listeners[type] ??= []).push(callback);
      }),
      off: vi.fn((type: string, callback: (...args: unknown[]) => void) => {
        listeners[type] = (listeners[type] ?? []).filter((entry) => entry !== callback);
      }),
      annotations: { highlight: vi.fn(), add: vi.fn(), remove: vi.fn() },
      getContents: vi.fn(() => [contents]),
      views: vi.fn(() => []),
      getRange: vi.fn(),
      display: vi.fn(() => Promise.resolve()),
      resize: vi.fn(),
      next: vi.fn(),
      prev: vi.fn(),
      currentLocation: vi.fn(() => ({ start: { cfi: liveCfi, href: HREF, index: 22 } })),
    };

    const book = {
      renderTo: vi.fn(() => rendition),
      ready: Promise.resolve({ navigation: { toc: [] } }),
      loaded: { metadata: Promise.resolve({ language: 'en' }) },
      on: vi.fn(),
      off: vi.fn(),
      locations: {
        load: vi.fn(),
        generate: vi.fn(() => Promise.resolve()),
        save: vi.fn(),
        length: () => 0,
        percentageFromCfi: () => 0,
        locationFromCfi: () => 0,
      },
      navigation: { toc: [] },
      spine: { ...SERIALIZE_HOOKS, spineItems: [{ href: HREF, index: 22 }] },
      open: vi.fn(() => Promise.resolve()),
      destroy: vi.fn(),
    };

    vi.mocked(ePub).mockImplementation(() => book as never);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resizeObservers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    await TestBed.configureTestingModule({
      imports: [EpubReader],
      providers: [
        { provide: NotesService, useValue: notesService },
        { provide: BooksService, useValue: booksService },
        { provide: EpubFileCacheService, useValue: epubFiles },
      ],
    }).compileComponents();

    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openReader() {
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    // Settle `book.ready`, the opening display, and the service subscriptions.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    // Flush the opening progress write so later assertions only see new ones.
    await vi.advanceTimersByTimeAsync(1100);
    booksService.updateProgress.mockClear();

    const page = fixture.nativeElement.querySelector('#epub-page') as HTMLElement;
    Object.defineProperty(page, 'getBoundingClientRect', {
      configurable: true,
      value: () => pageRect(),
    });
  }

  it('applies a source that arrives while the saved position is being restored (#844)', async () => {
    // The opening display has passed the point where it takes a queued source
    // and is restoring the saved position when the shell hands the landing over.
    let finishRestore!: () => void;
    rendition.display.mockImplementation((target?: string) =>
      target === STALE_CFI
        ? new Promise<void>((resolve) => (finishRestore = resolve))
        : Promise.resolve(),
    );

    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', { id: 'book-1', lastLocation: STALE_CFI } as never);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(displayCallsFor(STALE_CFI)).toBe(1);

    await fixture.componentInstance.goToSource(groundedTarget());
    expect(displayCallsFor(TARGET_CFI)).toBe(0);

    finishRestore();
    await vi.advanceTimersByTimeAsync(0);

    // Not stranded: the reader goes on to the place it was asked for.
    expect(displayCallsFor(TARGET_CFI)).toBe(1);
  });

  it('confirms a grounded target that stays in the reading view and persists it', async () => {
    await openReader();
    rangeRect = onPage();

    await fixture.componentInstance.goToSource(groundedTarget());

    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    // Settle quiet → verify (in view) → confirm; then the debounced write.
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(1100);

    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
    expect(booksService.updateProgress).toHaveBeenCalledWith(
      'book-1',
      TARGET_CFI,
      expect.any(Number),
    );
    expect(progressWritesWith(STALE_CFI)).toEqual([]);
  });

  it('underlines the sentence of a landing from another edition, until the next page turn (#844)', async () => {
    await openReader();
    // Real ranges: the mark is a span of the page's own text.
    vi.mocked(contents.document.createRange).mockRestore();
    rendition.annotations.underline = vi.fn();

    await fixture.componentInstance.goToSource(
      groundedTarget({ epubCfi: null, epubTextOffset: 30, markSentence: true }),
    );
    emitRelocated(TARGET_CFI);
    expect(rendition.annotations.underline).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(400);

    expect(rendition.annotations.underline).toHaveBeenCalledTimes(1);
    expect(rendition.annotations.underline.mock.calls[0][0]).toBe(TARGET_CFI);
    const marked = contents.cfiFromRange.mock.calls.at(-1)[0] as Range;
    expect(marked.toString()).toBe(
      'The cited passage begins here and continues to the end of the paragraph.',
    );

    fixture.componentInstance.next();
    expect(rendition.annotations.remove).toHaveBeenCalledWith(TARGET_CFI, 'underline');
  });

  it('does not underline an ordinary grounded source', async () => {
    await openReader();
    vi.mocked(contents.document.createRange).mockRestore();
    rendition.annotations.underline = vi.fn();

    await fixture.componentInstance.goToSource(groundedTarget({ epubCfi: null, epubTextOffset: 30 }));
    emitRelocated(TARGET_CFI);
    await vi.advanceTimersByTimeAsync(400);

    expect(rendition.annotations.underline).not.toHaveBeenCalled();
  });

  it('reasserts the target once when the reflow re-displays the stale section start', async () => {
    await openReader();
    rangeRect = onPage();
    await fixture.componentInstance.goToSource(groundedTarget());
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    // The initial settle: a resize re-lays-out and re-displays the section
    // start (the measured defect), moving the target out of view.
    rangeRect = offPage();
    emitRelocated(STALE_CFI);
    emitResized();

    expect(progressWritesWith(STALE_CFI)).toEqual([]);

    await vi.advanceTimersByTimeAsync(400); // quiet → verify → displaced
    expect(displayCallsFor(TARGET_CFI)).toBe(2); // exactly one controlled retry

    rangeRect = onPage(); // the retry landed on the target again
    await vi.advanceTimersByTimeAsync(400); // verify → confirmed
    await vi.advanceTimersByTimeAsync(1100); // debounced confirmed write

    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
    expect(booksService.updateProgress).toHaveBeenCalledWith(
      'book-1',
      TARGET_CFI,
      expect.any(Number),
    );
    expect(progressWritesWith(STALE_CFI)).toEqual([]);
  });

  it('protects a stored-CFI locator through the rendition location when there is no geometry', async () => {
    await openReader();
    rangeRect = null; // no measurable layout: only the CFI can vouch for the target

    await fixture.componentInstance.goToSource(
      groundedTarget({ epubTextOffset: null, epubCfi: TARGET_CFI }),
    );
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    // Displaced: the rendition still reports the section start.
    liveCfi = STALE_CFI;
    await vi.advanceTimersByTimeAsync(400);
    expect(displayCallsFor(TARGET_CFI)).toBe(2);

    liveCfi = TARGET_CFI; // the retry landed on target
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(1100);

    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
    expect(booksService.updateProgress).toHaveBeenCalledWith(
      'book-1',
      TARGET_CFI,
      expect.any(Number),
    );
    expect(progressWritesWith(STALE_CFI)).toEqual([]);
  });

  it('holds progress writes closed while settling and persists only the confirmed target', async () => {
    await openReader();
    rangeRect = onPage();
    await fixture.componentInstance.goToSource(groundedTarget());

    // epub.js's reflow reports the stale location while the target is being
    // protected: it must not become a reading-progress write.
    emitRelocated(STALE_CFI);
    await vi.advanceTimersByTimeAsync(999); // quiet fired at 400; write debounce pending
    expect(booksService.updateProgress).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500); // confirmed at 400 + 1000 ms debounce
    expect(booksService.updateProgress).toHaveBeenCalledWith(
      'book-1',
      TARGET_CFI,
      expect.any(Number),
    );
    expect(progressWritesWith(STALE_CFI)).toEqual([]);
  });

  it('lets a manual page turn cancel the pending settle and the reassert', async () => {
    await openReader();
    rangeRect = offPage();
    await fixture.componentInstance.goToSource(groundedTarget());
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    emitResized(); // settle in flight
    fixture.componentInstance.next();

    expect(rendition.next).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(displayCallsFor(TARGET_CFI)).toBe(1); // no delayed reassert
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();

    // Normal persistence resumes for the reader's own navigation.
    emitRelocated(USER_CFI);
    await vi.advanceTimersByTimeAsync(1100);
    expect(booksService.updateProgress).toHaveBeenCalledWith(
      'book-1',
      USER_CFI,
      expect.any(Number),
    );
  });

  it('does not let an older settle override a newer grounded navigation', async () => {
    await openReader();
    rangeRect = offPage();
    await fixture.componentInstance.goToSource(groundedTarget());
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    // The first navigation is still settling when a new grounded target lands.
    emitResized();
    rangeRect = onPage();
    await fixture.componentInstance.goToSource(
      groundedTarget({ epubCfi: NEW_TARGET_CFI, epubTextOffset: null, epubSpineIndex: 23 }),
    );

    await vi.advanceTimersByTimeAsync(5000);

    expect(displayCallsFor(TARGET_CFI)).toBe(1); // the superseded settle never reasserted it
    expect(displayCallsFor(NEW_TARGET_CFI)).toBe(1);
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
    expect(booksService.updateProgress).toHaveBeenCalledWith(
      'book-1',
      NEW_TARGET_CFI,
      expect.any(Number),
    );
  });

  it('restarts the settle window on rendition resizes and on the reader resize stream', async () => {
    await openReader();
    rangeRect = offPage();
    await fixture.componentInstance.goToSource(groundedTarget());
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    await vi.advanceTimersByTimeAsync(300);
    emitResized(); // epub.js re-layout at t=300 restarts the quiet window
    await vi.advanceTimersByTimeAsync(300); // t=600: would be a verdict without the restart
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    resizeObservers.forEach((callback) => callback()); // reader resize stream at t=600
    await vi.advanceTimersByTimeAsync(300); // t=900
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    await vi.advanceTimersByTimeAsync(100); // t=1000 = last restart + quiet window
    expect(displayCallsFor(TARGET_CFI)).toBe(2); // displaced → one reassert

    rangeRect = onPage();
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(1100);
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
    expect(booksService.updateProgress).toHaveBeenCalledWith(
      'book-1',
      TARGET_CFI,
      expect.any(Number),
    );
  });

  it('reaches a verdict at the bounded deadline even when resizes never stop', async () => {
    await openReader();
    rangeRect = offPage();
    await fixture.componentInstance.goToSource(groundedTarget());
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    // Resizes every 300 ms: the quiet window never elapses on its own, so the
    // bounded deadline is what must produce the (single) verdict.
    for (let step = 0; step < 7; step++) {
      await vi.advanceTimersByTimeAsync(300);
      emitResized();
    }
    // t≈2100 — the 2000 ms deadline fired mid-stream.
    expect(displayCallsFor(TARGET_CFI)).toBe(2);
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();

    await vi.advanceTimersByTimeAsync(3000); // stop the churn: the retry fails closed
    expect(displayCallsFor(TARGET_CFI)).toBe(2);
    expect(fixture.componentInstance.sourceNavigationMessage()).toBe(
      "Could not locate this passage in the EPUB.",
    );
  });

  it('retries once more when the section was laid out again after the target was displayed', async () => {
    await openReader();
    // A first open at phone width: fonts arrive, the section is paginated
    // again, and the display and its retry were both computed too early.
    sectionWidth = 42120;
    rangeRect = offPage();
    await fixture.componentInstance.goToSource(groundedTarget());

    await vi.advanceTimersByTimeAsync(400); // verdict → reassert
    expect(displayCallsFor(TARGET_CFI)).toBe(2);

    sectionWidth = 67492; // the layout the reader will keep
    await vi.advanceTimersByTimeAsync(400); // verdict → not there, but laid out again
    expect(displayCallsFor(TARGET_CFI)).toBe(3);
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();

    rangeRect = onPage();
    await vi.advanceTimersByTimeAsync(400); // verdict → confirmed
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();

    await vi.advanceTimersByTimeAsync(5000);
    expect(displayCallsFor(TARGET_CFI)).toBe(3);
  });

  it('fails closed when the retry after a new layout does not establish the target either', async () => {
    await openReader();
    sectionWidth = 42120;
    rangeRect = offPage();
    await fixture.componentInstance.goToSource(groundedTarget());

    await vi.advanceTimersByTimeAsync(400);
    sectionWidth = 67492;
    await vi.advanceTimersByTimeAsync(400);
    expect(displayCallsFor(TARGET_CFI)).toBe(3);

    sectionWidth = 70000; // even another layout earns no fourth display
    await vi.advanceTimersByTimeAsync(400);

    expect(fixture.componentInstance.sourceNavigationMessage()).toBe(
      "Could not locate this passage in the EPUB.",
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(displayCallsFor(TARGET_CFI)).toBe(3);
  });

  it('fails closed with the existing message after exactly one controlled retry', async () => {
    await openReader();
    rangeRect = offPage(); // the passage never makes it onto the visible page
    await fixture.componentInstance.goToSource(groundedTarget());
    expect(displayCallsFor(TARGET_CFI)).toBe(1);

    await vi.advanceTimersByTimeAsync(400); // verdict → reassert
    expect(displayCallsFor(TARGET_CFI)).toBe(2);
    expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();

    await vi.advanceTimersByTimeAsync(400); // verdict → fail closed
    fixture.detectChanges();

    expect(fixture.componentInstance.sourceNavigationMessage()).toBe(
      "Could not locate this passage in the EPUB.",
    );
    const status = fixture.nativeElement.querySelector(
      '.source-navigation-status',
    ) as HTMLElement | null;
    expect(status).not.toBeNull();
    expect(status!.textContent).toContain("Could not locate this passage in the EPUB.");

    await vi.advanceTimersByTimeAsync(5000);
    expect(displayCallsFor(TARGET_CFI)).toBe(2); // no further retries
    expect(progressWritesWith(STALE_CFI)).toEqual([]);
  });

  describe('keeping the page while a passage is marked (#1270)', () => {
    /** The pending selection starts exactly where TARGET_CFI points. */
    const SELECTION_RANGE = 'epubcfi(/6/46!/4/36[the0002422]/2[p326],/1:0,/1:24)';

    /** What the annotation manager does when a phone selection settles. */
    function captureSelection() {
      const manager = (fixture.componentInstance as any).annotationManager;
      manager.pendingHighlight = {
        cfiRange: SELECTION_RANGE,
        selectedText: 'The cited passage begins',
        contents: { ...contents, window: { ...contents.window, getSelection: () => null } },
        touch: true,
      };
      manager.onSelectionCaptured('The cited passage begins', null);
    }

    /** The reader box changes size (the keyboard, the browser toolbar). */
    async function resizeReader() {
      resizeObservers.forEach((callback) => callback());
      await vi.advanceTimersByTimeAsync(350); // the resize debounce
    }

    it('saves no relocation while the passage is offered', async () => {
      await openReader();
      captureSelection();

      emitRelocated(STALE_CFI);
      await vi.advanceTimersByTimeAsync(3000);

      expect(booksService.updateProgress).not.toHaveBeenCalled();
    });

    it('brings the passage back after a re-layout and writes nothing', async () => {
      await openReader();
      captureSelection();

      rangeRect = offPage();
      await resizeReader();
      expect(rendition.resize).toHaveBeenCalled();
      expect(displayCallsFor(TARGET_CFI)).toBe(1);
      emitRelocated(STALE_CFI); // epub.js re-displays its stale location

      rangeRect = onPage();
      await vi.advanceTimersByTimeAsync(400); // settle → confirmed
      fixture.componentInstance.discardHighlight();
      await vi.advanceTimersByTimeAsync(3000);

      expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
      expect(booksService.updateProgress).not.toHaveBeenCalled();
    });

    it('covers the keyboard closing just after Save, then lets moves be saved again', async () => {
      await openReader();
      captureSelection();
      fixture.componentInstance.discardHighlight();

      // The keyboard closes after the bar is gone: still inside the grace window.
      rangeRect = onPage();
      await resizeReader();
      expect(displayCallsFor(TARGET_CFI)).toBe(1);
      emitRelocated(STALE_CFI);
      await vi.advanceTimersByTimeAsync(400); // confirmed
      await vi.advanceTimersByTimeAsync(1100); // grace window over
      expect(booksService.updateProgress).not.toHaveBeenCalled();

      // A later resize is the reader's own business again.
      await resizeReader();
      expect(displayCallsFor(TARGET_CFI)).toBe(1);

      fixture.componentInstance.next();
      emitRelocated(USER_CFI);
      await vi.advanceTimersByTimeAsync(1100);
      expect(booksService.updateProgress).toHaveBeenCalledWith('book-1', USER_CFI, expect.any(Number));
    });

    it('lets a page turn end the anchor at once', async () => {
      await openReader();
      captureSelection();

      fixture.componentInstance.next();
      emitRelocated(USER_CFI);
      await vi.advanceTimersByTimeAsync(1100);
      expect(booksService.updateProgress).toHaveBeenCalledWith('book-1', USER_CFI, expect.any(Number));

      await resizeReader();
      expect(displayCallsFor(TARGET_CFI)).toBe(0);
    });

    it('leaves the page alone when nothing is resized', async () => {
      await openReader();
      captureSelection();
      fixture.componentInstance.discardHighlight();
      await vi.advanceTimersByTimeAsync(3000);

      expect(rendition.display).not.toHaveBeenCalledWith(TARGET_CFI);
      expect(booksService.updateProgress).not.toHaveBeenCalled();
    });
  });

  describe('restoring the saved position on open (#1271)', () => {
    /** Open a book whose saved position is TARGET_CFI, with page geometry from the start. */
    async function openAtSavedPosition() {
      fixture = TestBed.createComponent(EpubReader);
      fixture.componentRef.setInput('bookId', 'book-1');
      fixture.componentRef.setInput('book', { id: 'book-1', lastLocation: TARGET_CFI } as never);
      fixture.detectChanges();
      const page = fixture.nativeElement.querySelector('#epub-page') as HTMLElement;
      Object.defineProperty(page, 'getBoundingClientRect', {
        configurable: true,
        value: () => pageRect(),
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
    }

    it('opens on the saved page, not on the first section (#1316)', async () => {
      rangeRect = onPage();
      await openAtSavedPosition();

      expect(rendition.display.mock.calls[0]).toEqual([TARGET_CFI]);
    });

    it('still opens the book when the saved position no longer resolves', async () => {
      rendition.display.mockImplementationOnce(() => Promise.reject(new Error('No Section Found')));
      rangeRect = onPage();
      await openAtSavedPosition();

      expect(rendition.display.mock.calls[1]).toEqual([]);
      expect(fixture.componentInstance.errorMessage()).toBeNull();
    });

    it('keeps the restored page through the opening re-layout and writes nothing', async () => {
      rangeRect = onPage();
      await openAtSavedPosition();
      expect(displayCallsFor(TARGET_CFI)).toBe(2); // the opening display, and the restore

      // The opening re-layout re-displays the long section's start.
      rangeRect = offPage();
      emitRelocated(STALE_CFI);
      emitResized();
      await vi.advanceTimersByTimeAsync(400); // quiet → verify → displaced → reassert
      expect(displayCallsFor(TARGET_CFI)).toBe(3);

      rangeRect = onPage();
      await vi.advanceTimersByTimeAsync(400); // confirmed
      await vi.advanceTimersByTimeAsync(3000);

      expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
      // The saved position is already right: opening writes nothing at all.
      expect(booksService.updateProgress).not.toHaveBeenCalled();
    });

    it('holds every progress write until the restore is confirmed', async () => {
      rangeRect = onPage();
      await openAtSavedPosition();

      // Opening churn while settling never reaches the backend …
      emitRelocated(STALE_CFI);
      emitResized();
      await vi.advanceTimersByTimeAsync(1300);
      expect(booksService.updateProgress).not.toHaveBeenCalled();

      // … and once confirmed, the reader's own moves are saved as usual.
      fixture.componentInstance.next();
      emitRelocated(USER_CFI);
      await vi.advanceTimersByTimeAsync(1100);
      expect(booksService.updateProgress).toHaveBeenCalledTimes(1);
      expect(booksService.updateProgress).toHaveBeenCalledWith('book-1', USER_CFI, expect.any(Number));
    });

    it('judges the restore only after the book fonts have loaded (#1364)', async () => {
      // The typeface arrives after the first layout and moves the text without
      // a resize: the passage is on the page at the quiet point, and not after.
      let fontsLoaded!: () => void;
      const ready = new Promise<void>((resolve) => (fontsLoaded = resolve));
      Object.defineProperty(contents.document, 'fonts', {
        configurable: true,
        value: { status: 'loading', ready },
      });
      rangeRect = onPage();
      await openAtSavedPosition();
      emitRelocated(STALE_CFI);
      await vi.advanceTimersByTimeAsync(400); // quiet, but fonts still loading
      expect(displayCallsFor(TARGET_CFI)).toBe(2); // the opening display, and the restore

      rangeRect = offPage(); // the fonts moved the text
      fontsLoaded();
      await vi.advanceTimersByTimeAsync(0);
      expect(displayCallsFor(TARGET_CFI)).toBe(3); // verified on the new layout, re-asserted

      rangeRect = onPage();
      await vi.advanceTimersByTimeAsync(1000);
      expect(booksService.updateProgress).not.toHaveBeenCalled();
    });

    it('does not save the spread start when locations arrive after a confirmed open (#1364)', async () => {
      // The saved CFI is on the second page of a spread, so epub.js reports the
      // spread's first page as the start. Locations arrive later than the
      // restore; refreshing the pill from them must not write that start.
      booksService.getLocations.mockReturnValueOnce(
        of({ locations: '["x"]' }).pipe(delay(5000)) as never,
      );
      rangeRect = onPage();
      await openAtSavedPosition();
      emitRelocated(STALE_CFI);
      await vi.advanceTimersByTimeAsync(400); // confirmed
      await vi.advanceTimersByTimeAsync(6000); // locations loaded, pill refreshed

      expect(booksService.updateProgress).not.toHaveBeenCalled();

      // Once the reader has moved, the refined percentage is saved with the move.
      fixture.componentInstance.next();
      emitRelocated(USER_CFI);
      await vi.advanceTimersByTimeAsync(1100);
      expect(booksService.updateProgress).toHaveBeenCalledTimes(1);
      expect(booksService.updateProgress).toHaveBeenCalledWith('book-1', USER_CFI, expect.any(Number));
    });

    it('lets a page turn during the settle win over the re-assert', async () => {
      rangeRect = offPage();
      await openAtSavedPosition();
      expect(displayCallsFor(TARGET_CFI)).toBe(2); // the opening display, and the restore

      emitResized(); // settle in flight
      fixture.componentInstance.next();
      emitRelocated(USER_CFI);
      await vi.advanceTimersByTimeAsync(5000);

      expect(rendition.next).toHaveBeenCalledTimes(1);
      expect(displayCallsFor(TARGET_CFI)).toBe(2); // the opening display, and the restore // not snapped back
      expect(booksService.updateProgress).toHaveBeenCalledWith('book-1', USER_CFI, expect.any(Number));
      expect(progressWritesWith(TARGET_CFI)).toEqual([]);
    });

    it('a failed restore unlocks without writing and shows no passage message', async () => {
      rangeRect = offPage(); // the saved page never makes it on screen
      await openAtSavedPosition();
      emitRelocated(STALE_CFI);

      await vi.advanceTimersByTimeAsync(400); // reassert
      await vi.advanceTimersByTimeAsync(400); // fail
      await vi.advanceTimersByTimeAsync(5000);

      expect(displayCallsFor(TARGET_CFI)).toBe(3);
      expect(fixture.componentInstance.sourceNavigationMessage()).toBeNull();
      expect(booksService.updateProgress).not.toHaveBeenCalled();

      // Unlocked: a move by the reader is saved.
      fixture.componentInstance.next();
      emitRelocated(USER_CFI);
      await vi.advanceTimersByTimeAsync(1100);
      expect(booksService.updateProgress).toHaveBeenCalledWith('book-1', USER_CFI, expect.any(Number));
    });

    it('ignores passive post-open relocations on an unstarted book until the reader moves', async () => {
      await openReader();
      emitRelocated(STALE_CFI); // passive reflow/resize after unlock with no user navigation
      expect(fixture.componentInstance.flushPendingProgress()).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(booksService.updateProgress).not.toHaveBeenCalled();

      // An explicit jump on an unstarted book saves normally as the starting place.
      fixture.componentInstance.goTo('chapter-5.xhtml');
      emitRelocated(USER_CFI);
      await vi.advanceTimersByTimeAsync(1100);
      expect(booksService.updateProgress).toHaveBeenCalledWith('book-1', USER_CFI, expect.any(Number));
    });
  });
});

describe('EpubReader book-switch teardown, generation guards, and destroy cleanup (issue #1600)', () => {
  let fixture: ComponentFixture<EpubReader>;
  let contentHooks: Array<(contents: any) => void>;
  let renditions: any[];
  let books: any[];

  const notesService = {
    list: vi.fn(() => of([])),
    create: vi.fn(() => of({ id: 'n1' } as never)),
    setLocation: vi.fn(() => of({} as never)),
  };

  let booksService: {
    getLocations: ReturnType<typeof vi.fn>;
    saveLocations: ReturnType<typeof vi.fn>;
    updateProgress: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
  };

  const makeContents = () => {
    const doc = document.implementation.createHTMLDocument('Section');
    doc.body.innerHTML = '<p>Chapter text</p>';
    return { document: doc, window: doc.defaultView, content: doc.body };
  };

  const createFakeBook = () => {
    const hooks: Array<(contents: any) => void> = [];
    const relocated: Array<(location: any) => void> = [];

    const rendition = {
      hooks: {
        content: {
          register: vi.fn((cb: (contents: any) => void) => {
            hooks.push(cb);
            contentHooks = hooks;
          }),
        },
      },
      themes: { register: vi.fn(), select: vi.fn(), fontSize: vi.fn() },
      on: vi.fn((type: string, cb: (location: any) => void) => {
        if (type === 'relocated') relocated.push(cb);
      }),
      off: vi.fn(),
      annotations: { highlight: vi.fn(), underline: vi.fn(), add: vi.fn(), remove: vi.fn() },
      getContents: vi.fn(() => []),
      views: vi.fn(() => []),
      getRange: vi.fn(),
      display: vi.fn(() => Promise.resolve()),
      resize: vi.fn(),
      next: vi.fn(),
      prev: vi.fn(),
      currentLocation: vi.fn(() => ({ start: { cfi: 'epubcfi(/6/4)' } })),
    };

    const book = {
      renderTo: vi.fn(() => {
        renditions.push(rendition);
        return rendition;
      }),
      ready: Promise.resolve({ navigation: { toc: [] } }),
      loaded: { metadata: Promise.resolve({ language: 'en' }) },
      on: vi.fn(),
      off: vi.fn(),
      locations: {
        load: vi.fn(),
        generate: vi.fn(() => Promise.resolve()),
        save: vi.fn(() => '["loc"]'),
        length: () => 0,
        percentageFromCfi: () => 0,
        locationFromCfi: () => 0,
      },
      navigation: { toc: [] },
      spine: { ...SERIALIZE_HOOKS, spineItems: [] },
      open: vi.fn(() => Promise.resolve()),
      destroy: vi.fn(),
    };
    books.push(book);
    return { book, rendition, hooks, emitRelocated: (cfi: string) => relocated.forEach((cb) => cb({ start: { cfi, href: 'ch1.xhtml', index: 0 } })) };
  };

  beforeEach(async () => {
    contentHooks = [];
    renditions = [];
    books = [];
    localStorage.clear();
    booksService = {
      getLocations: vi.fn(() => of({ locations: null })),
      saveLocations: vi.fn(() => of(null)),
      updateProgress: vi.fn(() => of(null)),
      get: vi.fn(() => of({ lastLocation: null })),
    };

    vi.mocked(ePub).mockImplementation(() => createFakeBook().book as never);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    await TestBed.configureTestingModule({
      imports: [EpubReader],
      providers: [
        { provide: NotesService, useValue: notesService },
        { provide: BooksService, useValue: booksService },
        { provide: EpubFileCacheService, useValue: epubFiles },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function setupComponent(bookId = 'book-1') {
    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', bookId);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('clears both keyboardDocuments and interactionDocuments when loadBook tears down a previous epubBook', async () => {
    await setupComponent('book-1');
    const component = fixture.componentInstance as unknown as {
      keyboardDocuments: Map<Document, () => void>;
      interactionDocuments: Map<Document, () => void>;
      clearContentsKeyboardListeners(): void;
      clearContentsInteractionListeners(): void;
      loadBook(id: string): void;
      surfaceInteracted: { subscribe(fn: () => void): void };
    };

    const firstDoc = makeContents();
    contentHooks.forEach((hook) => hook(firstDoc));

    expect(component.keyboardDocuments.size).toBe(1);
    expect(component.keyboardDocuments.has(firstDoc.document)).toBe(true);
    expect(component.interactionDocuments.size).toBe(1);
    expect(component.interactionDocuments.has(firstDoc.document)).toBe(true);

    const clearKeyboardSpy = vi.spyOn(component as any, 'clearContentsKeyboardListeners');
    const clearInteractionSpy = vi.spyOn(component as any, 'clearContentsInteractionListeners');

    // Switch to a second book via loadBook while the component remains alive.
    component.loadBook('book-2');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(clearKeyboardSpy).toHaveBeenCalledTimes(1);
    expect(clearInteractionSpy).toHaveBeenCalledTimes(1);
    expect(component.keyboardDocuments.size).toBe(0);
    expect(component.interactionDocuments.size).toBe(0);

    // Events dispatched on the torn-down iframe Document must not hit the new rendition.
    const secondRendition = renditions[1];
    const surface = vi.fn();
    component.surfaceInteracted.subscribe(surface);

    firstDoc.document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
    firstDoc.document.body.dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 50 }),
    );

    expect(secondRendition.next).not.toHaveBeenCalled();
    expect(surface).not.toHaveBeenCalled();
  });

  it('unsubscribes in-flight getLocations and ignores late callbacks after switching books or destroying', async () => {
    let book1Teardown = false;
    const book1Locations$ = new Subject<{ locations: string | null }>();
    const book1Observable = new Observable<{ locations: string | null }>((subscriber) => {
      const sub = book1Locations$.subscribe(subscriber);
      return () => {
        book1Teardown = true;
        sub.unsubscribe();
      };
    });

    booksService.getLocations.mockImplementation((id: string) =>
      id === 'book-1' ? book1Observable : of({ locations: null }),
    );

    await setupComponent('book-1');
    const firstBook = books[0];
    expect(book1Teardown).toBe(false);

    // Switch to book-2 while book-1's getLocations request is still pending.
    fixture.componentInstance.loadBook('book-2');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(book1Teardown).toBe(true);
    // Even if a late emission fires synchronously, book-1 must never mutate.
    book1Locations$.next({ locations: '["stale"]' });
    expect(firstBook.locations.load).not.toHaveBeenCalled();

    // Also verify destroy cancels an in-flight getLocations subscription.
    let book3Teardown = false;
    const book3Locations$ = new Subject<{ locations: string | null }>();
    booksService.getLocations.mockImplementationOnce(
      () =>
        new Observable<{ locations: string | null }>((subscriber) => {
          const sub = book3Locations$.subscribe(subscriber);
          return () => {
            book3Teardown = true;
            sub.unsubscribe();
          };
        }),
    );

    fixture.componentInstance.loadBook('book-3');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(book3Teardown).toBe(false);

    fixture.destroy();
    expect(book3Teardown).toBe(true);
  });

  it('cancels pending progress writes, readAloudDisplay timers, and applyTypography timers on book switch and destroy', async () => {
    vi.useFakeTimers();
    let inFlightProgressTeardown = false;
    const inFlightProgress$ = new Subject<null>();
    booksService.updateProgress.mockImplementation(
      () =>
        new Observable<null>((subscriber) => {
          const sub = inFlightProgress$.subscribe(subscriber);
          return () => {
            inFlightProgressTeardown = true;
            sub.unsubscribe();
          };
        }),
    );

    fixture = TestBed.createComponent(EpubReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);

    const component = fixture.componentInstance as unknown as {
      readAloudMoves: number;
      readAloudDisplay(target: string): Promise<boolean>;
      setTypography(patch: { margin: 'wide' | 'narrow' }): void;
      updateProgressState(cfi: string): void;
    };

    const page = fixture.nativeElement.querySelector('#epub-page') as HTMLElement;
    Object.defineProperty(page, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(page, 'clientHeight', { value: 600, configurable: true });

    // Start a debounced progress update, a readAloudDisplay timer, and a typography margin timer.
    component.updateProgressState('epubcfi(/6/8)');
    await vi.advanceTimersByTimeAsync(1000);
    expect(booksService.updateProgress).toHaveBeenCalledTimes(1);
    expect(inFlightProgressTeardown).toBe(false);

    void component.readAloudDisplay('epubcfi(/6/10)');
    await vi.advanceTimersByTimeAsync(0);
    expect(component.readAloudMoves).toBe(1);

    component.setTypography({ margin: 'wide' });

    // Switching books cancels the in-flight HTTP subscription and pending timers.
    fixture.componentRef.setInput('bookId', 'book-2');
    fixture.detectChanges();
    expect(inFlightProgressTeardown).toBe(true);
    expect(component.readAloudMoves).toBe(0);

    const resizeSpy = renditions[1].resize;
    resizeSpy.mockClear();
    await vi.advanceTimersByTimeAsync(400);
    // Margin timer from book-1 must not resize book-2's rendition.
    expect(resizeSpy).not.toHaveBeenCalled();

    // Now test destroy cancellation for a debounced progress write, readAloudDisplay timer, and margin timer.
    booksService.updateProgress.mockClear();
    resizeSpy.mockClear();
    component.updateProgressState('epubcfi(/6/12)');
    void component.readAloudDisplay('epubcfi(/6/14)');
    await vi.advanceTimersByTimeAsync(0);
    component.setTypography({ margin: 'narrow' });

    fixture.destroy();
    await vi.advanceTimersByTimeAsync(2000);
    expect(booksService.updateProgress).not.toHaveBeenCalled();
    expect(resizeSpy).not.toHaveBeenCalled();
  });
});
