import { ReaderLookupSession } from '../reader-lookup-session';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Component, input, output } from '@angular/core';
import { of, throwError } from 'rxjs';

// vitest resolves node:fs at runtime. Used only for static source guards (template/css/ts files).
import { readFileSync } from 'node:fs';

import {
  PdfReader,
  isSubstantialPageText,
  sourcePassagePhrase,
  sourcePassagePhrases,
} from './pdf-reader.component';
import { readUnlocatedNoteIds } from '../passage/note-locating';
import {
  NgxExtendedPdfViewerModule,
  NgxExtendedPdfViewerService,
  ScrollModeType,
} from 'ngx-extended-pdf-viewer';
import { PdfAnnotationManager } from './pdf-annotation-manager';
import { NotesService } from '../../core/services/notes.service';
import { BooksService } from '../../core/services/books.service';
import { ThemeService } from '../../core/services/theme.service';
import { AssistantContextService } from '../../ui/assistant/assistant-context.service';

/**
 * Minimal stand-in for the heavy ngx-extended-pdf-viewer component (same
 * pattern as reader-shell.component.spec.ts stubs). It reflects the inputs
 * the template binds so specs can assert what the reader passes down.
 */
@Component({
  selector: 'ngx-extended-pdf-viewer',
  standalone: true,
  template: '',
})
class PdfViewerStub {
  src = input<string>();
  height = input<string>();
  sidebarVisible = input<boolean>(false);
  page = input<number>(1);
  backgroundColor = input<string>();
  pdfBackgroundColor = input<string>();
  scrollMode = input<number>(0);
  theme = input<string>('light');
  showBorders = input<boolean>(true);
  zoom = input<string | number>('page-fit');
  zoomChange = output<string | number | undefined>();
  currentZoomFactor = output<number>();
  rotation = input<number>(0);
  ignoreKeys = input<string[]>([]);
  showToolbar = input<boolean>(true);
  textLayer = input<boolean>(false);
  handTool = input<boolean>(false);
  showHighlightEditor = input<boolean>(true);
  showHandToolButton = input<boolean>(true);
  showSidebarButton = input<boolean>(true);
  showFindButton = input<boolean>(true);
  showPagingButtons = input<boolean>(true);
  showZoomButtons = input<boolean>(true);
  showPresentationModeButton = input<boolean>(true);
  showOpenFileButton = input<boolean>(true);
  showPrintButton = input<boolean>(true);
  showDownloadButton = input<boolean>(true);
  showSecondaryToolbarButton = input<boolean>(true);
  showRotateButton = input<boolean>(true);
  showSpreadButton = input<boolean>(true);
  showPropertiesButton = input<boolean>(true);
  showTextEditor = input<boolean>(true);
  showDrawEditor = input<boolean>(true);
  showStampEditor = input<boolean>(true);
  pageChange = output<number | undefined>();
  sidebarVisibleChange = output<boolean | undefined>();
  scrollModeChange = output<number>();
  pagesLoaded = output<any>();
  pageRender = output<any>();
  pageRendered = output<any>();
  pdfLoaded = output<any>();
  textLayerRendered = output<any>();
  textSelection = output<any>();
  updateFindMatchesCount = output<any>();
  updateFindState = output<any>();
}

/** Everything the overridden PdfReader needs to compile in these specs. */
const PDF_READER_TEST_IMPORTS = [PdfViewerStub];

const readSource = (file: string) =>
  readFileSync(new URL(file, import.meta.url), 'utf-8');

describe('PdfReader theme-following surround and page inversion (#259)', () => {
  let fixture: ComponentFixture<PdfReader>;
  let themeService: ThemeService;

  const notesService = { list: vi.fn(() => of([])) };
  const booksService = { updateProgress: vi.fn(() => of(null)) };

  beforeEach(async () => {
    localStorage.clear();

    await TestBed.configureTestingModule({
      imports: [PdfReader],
      providers: [
        { provide: NotesService, useValue: notesService },
        { provide: BooksService, useValue: booksService },
        {
          provide: PdfAnnotationManager,
          useValue: {
            paint: vi.fn(),
            captureHighlight: vi.fn(),
            captureNoteLocation: vi.fn(() => null),
          },
        },
      ],
    })
      .overrideComponent(PdfReader, {
        remove: { imports: [NgxExtendedPdfViewerModule] },
        add: { imports: PDF_READER_TEST_IMPORTS },
      })
      .compileComponents();

    themeService = TestBed.inject(ThemeService);
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    // Reset to light so other suites are not affected.
    themeService.setChoice('light');
  });

  function setupComponent() {
    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    return fixture;
  }

  function viewerStub() {
    const debugEl = fixture.debugElement.query(By.directive(PdfViewerStub));
    expect(debugEl).not.toBeNull();
    return debugEl!.componentInstance as PdfViewerStub;
  }

  it('keeps a continuous-scroll touch drag native and consumes only its synthetic click', () => {
    setupComponent();
    const component = fixture.componentInstance;
    const next = vi.spyOn(component, 'next');
    const previous = vi.spyOn(component, 'previous');
    const surface = vi.fn();
    component.surfaceInteracted.subscribe(surface);

    const target = document.createElement('div');
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 390 });
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844, x: 0, y: 0, toJSON() {} }) as DOMRect;

    component.onSurfaceTouchStart({
      touches: [{ clientX: 280, clientY: 220 }],
      target,
    } as unknown as TouchEvent);
    component.onSurfaceTouchEnd({
      changedTouches: [{ clientX: 120, clientY: 230 }],
    } as unknown as TouchEvent);

    expect(component.scrollMode()).toBe(ScrollModeType.vertical);
    expect(next).not.toHaveBeenCalled();
    expect(previous).not.toHaveBeenCalled();

    component.onSurfaceClick({
      clientX: 120,
      clientY: 230,
      target,
      currentTarget: container,
    } as unknown as MouseEvent);
    expect(surface).not.toHaveBeenCalled();

    component.onSurfaceClick({
      clientX: 300,
      clientY: 300,
      target,
      currentTarget: container,
    } as unknown as MouseEvent);
    expect(surface).toHaveBeenCalledTimes(1);
  });

  describe('a click on a saved highlight', () => {
    function page(pageNumber: number) {
      const pageEl = document.createElement('div');
      pageEl.className = 'page';
      pageEl.setAttribute('data-page-number', String(pageNumber));
      const layer = document.createElement('div');
      layer.className = 'textLayer';
      const span = document.createElement('span');
      layer.appendChild(span);
      pageEl.appendChild(layer);
      return { layer, span };
    }

    function clickOn(component: PdfReader, target: Element) {
      const container = document.createElement('div');
      component.onSurfaceClick({
        clientX: 150,
        clientY: 110,
        target,
        currentTarget: container,
      } as unknown as MouseEvent);
    }

    it('opens the saved highlight under the click instead of toggling the chrome', () => {
      setupComponent();
      const component = fixture.componentInstance;
      const hits = [{ identifier: 'note-1', anchor: { top: 1, bottom: 2, left: 3, right: 4 } }];
      const hitTest = vi.fn(() => hits);
      (TestBed.inject(PdfAnnotationManager) as unknown as { hitTest: typeof hitTest }).hitTest = hitTest;
      component.savedHighlights = [
        { id: 'note-1', pageNumber: 2, rects: [{ left: 0.1, top: 0.1, width: 0.5, height: 0.03 }] },
        { id: 'temp-1', pageNumber: 2, rects: [{ left: 0.1, top: 0.1, width: 0.5, height: 0.03 }] },
        { id: 'note-9', pageNumber: 9, rects: [{ left: 0.1, top: 0.1, width: 0.5, height: 0.03 }] },
      ];
      const activated = vi.fn();
      const surface = vi.fn();
      component.highlightActivated.subscribe(activated);
      component.surfaceInteracted.subscribe(surface);

      const { layer, span } = page(2);
      clickOn(component, span);

      // Only this page's saved marks are tested; one still being saved is not.
      expect(hitTest).toHaveBeenCalledWith(layer, [component.savedHighlights[0]], 150, 110, true);
      expect(activated).toHaveBeenCalledWith(hits);
      expect(surface).not.toHaveBeenCalled();
    });

    it('leaves a click beside every highlight, or off the pages, to the chrome', () => {
      setupComponent();
      const component = fixture.componentInstance;
      (TestBed.inject(PdfAnnotationManager) as unknown as { hitTest: () => unknown[] }).hitTest = vi.fn(() => []);
      component.savedHighlights = [
        { id: 'note-1', pageNumber: 2, rects: [{ left: 0.1, top: 0.1, width: 0.5, height: 0.03 }] },
      ];
      const activated = vi.fn();
      const surface = vi.fn();
      component.highlightActivated.subscribe(activated);
      component.surfaceInteracted.subscribe(surface);

      clickOn(component, page(2).span);
      clickOn(component, document.createElement('div'));

      expect(activated).not.toHaveBeenCalled();
      expect(surface).toHaveBeenCalledTimes(2);
    });
  });

  describe('Ask Nostos quotes (#1338)', () => {
    const quote = (overrides: object = {}) => ({
      id: 'q-1',
      bookId: 'book-1',
      content: '',
      createdAt: '2026-01-01T00:00:00Z',
      selectedText: 'the anger',
      captureSource: 'text',
      sourceAnchorKind: 'pdf_page',
      sourceAnchorValue: '4',
      cfiRange: JSON.stringify({ pageNumber: 4, yPercent: 0, rects: [] }),
      ...overrides,
    });
    const rects = [{ left: 0.1, top: 0.1, width: 0.5, height: 0.02 }];

    function reader() {
      setupComponent();
      const component = fixture.componentInstance as any;
      vi.spyOn(component, 'repaintPage').mockImplementation(() => {});
      return component;
    }

    const layer = () => document.createElement('div');

    beforeEach(() => localStorage.clear());

    it('waits for the page, saves rects in the stored shape, and tells the shell', async () => {
      const saved = quote({ cfiRange: JSON.stringify({ pageNumber: 4, rects }) });
      (notesService as any).setLocation = vi.fn(() => of(saved));
      const component = reader();
      component.highlightService.quoteRects = vi.fn(() => rects);
      const located = vi.fn();
      component.noteLocated.subscribe(located);

      fixture.componentRef.setInput('notes', [quote()]);
      fixture.detectChanges();
      expect((notesService as any).setLocation).not.toHaveBeenCalled();

      await component.locateQuotes(4, layer());

      expect((notesService as any).setLocation).toHaveBeenCalledWith(
        'q-1',
        JSON.stringify({ pageNumber: 4, rects }),
      );
      expect(located).toHaveBeenCalledWith(saved);
      expect(component.savedHighlights).toEqual([
        expect.objectContaining({ id: 'q-1', pageNumber: 4, rects }),
      ]);
    });

    it('remembers a quote that is not on its page and asks for it no more', async () => {
      (notesService as any).setLocation = vi.fn();
      const component = reader();
      component.highlightService.quoteRects = vi.fn(() => null);

      fixture.componentRef.setInput('notes', [quote()]);
      fixture.detectChanges();
      await component.locateQuotes(4, layer());

      expect((notesService as any).setLocation).not.toHaveBeenCalled();
      expect(readUnlocatedNoteIds().has('q-1')).toBe(true);

      const next = reader();
      fixture.componentRef.setInput('notes', [quote()]);
      fixture.detectChanges();
      expect(next.quotesByPage.size).toBe(0);
    });

    it('does not look for a quote with no page, or draw a note twice as the list grows', () => {
      const component = reader();
      const typed = { id: 'n-9', bookId: 'book-1', content: 'x', createdAt: '2026-01-01T00:00:00Z', cfiRange: JSON.stringify({ pageNumber: 2, rects }) };

      fixture.componentRef.setInput('notes', [quote({ sourceAnchorKind: 'unknown', sourceAnchorValue: null, cfiRange: undefined })]);
      fixture.detectChanges();
      expect(component.quotesByPage.size).toBe(0);

      fixture.componentRef.setInput('notes', [typed, quote({ sourceAnchorKind: 'unknown', sourceAnchorValue: null, cfiRange: undefined })]);
      fixture.detectChanges();
      fixture.componentRef.setInput('notes', [{ ...typed }, typed]);
      fixture.detectChanges();
      expect(component.savedHighlights.filter((held: { id: string }) => held.id === 'n-9')).toHaveLength(1);
    });
  });

  it('draws its saved highlights from the notes it is given, without fetching them (#1319)', () => {
    notesService.list.mockClear();
    setupComponent();
    const reader = fixture.componentInstance as any;
    const repaint = vi.spyOn(reader, 'repaintPage').mockImplementation(() => {});

    fixture.componentRef.setInput('notes', [
      {
        id: 'n-1',
        bookId: 'book-1',
        content: 'margin',
        createdAt: '2026-01-01T00:00:00Z',
        cfiRange: JSON.stringify({ pageNumber: 4, rects: [] }),
        highlightColour: 'rose',
      },
      { id: 'n-2', bookId: 'book-1', content: 'bookmark', createdAt: '2026-01-02T00:00:00Z' },
    ]);
    fixture.detectChanges();

    expect(reader.savedHighlights).toEqual([
      expect.objectContaining({ id: 'n-1', pageNumber: 4, colour: 'rose', noted: true }),
    ]);
    expect(repaint).toHaveBeenCalledWith(4);

    reader.onPagesLoaded({ pagesCount: 10 } as never);
    expect(repaint).toHaveBeenCalledTimes(2);
    expect(notesService.list).not.toHaveBeenCalled();
  });

  it('reports chapter progress next to the book progress it saves (#1269)', () => {
    setupComponent();
    const reader = fixture.componentInstance as any;
    reader.totalPages = 100;
    reader.toc.set([
      { label: 'Introduction', target: 1, children: [] },
      { label: 'Division One', target: 11, children: [{ label: '§1', target: 21, children: [] }] },
    ]);
    const sent = vi.spyOn(reader.progressReporter, 'report');

    reader.updateProgressState(15);

    expect(reader.progress()).toMatchObject({
      percentage: 15,
      chapterPercentage: 50,
      chapterLabel: 'Division One',
    });
    // Saved progress stays book-relative whatever the bar shows.
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ percentage: 15 }));
  });

  it('follows the light theme with the established surround and light library theme', () => {
    themeService.setChoice('light');
    setupComponent();

    expect(viewerStub().backgroundColor()).toBe('#fefeff');
    expect(viewerStub().theme()).toBe('light');
  });

  it('follows the dark theme with a dark surround and dark library theme', () => {
    themeService.setChoice('dark');
    setupComponent();

    expect(viewerStub().backgroundColor()).toBe('#0d0e11');
    expect(viewerStub().theme()).toBe('dark');
  });

  it('sets the page on each theme ground: parchment for Sepia, the desk for Writer\'s Study (#1074)', () => {
    themeService.setChoice('sepia');
    setupComponent();
    expect(viewerStub().backgroundColor()).toBe('#fbf5eb');
    expect(viewerStub().theme()).toBe('light');

    themeService.setChoice('study');
    fixture.detectChanges();
    expect(viewerStub().backgroundColor()).toBe('#141210');
    expect(viewerStub().theme()).toBe('dark');
    themeService.setChoice('light');
  });

  it('applies a grounded PDF source received before pagesLoaded instead of losing it', () => {
    setupComponent();

    fixture.componentInstance.goToSource({
      type: 'pdf',
      pdfPage: 9,
      pdfPageLabel: '7',
    });
    expect(fixture.componentInstance.currentPage).toBe(1);

    fixture.componentInstance.onPagesLoaded({ pagesCount: 20 } as any);

    expect(fixture.componentInstance.currentPage).toBe(9);
    expect(fixture.componentInstance.progress().pageNumber).toBe(9);
    expect(fixture.componentInstance.progress().pageCount).toBe(20);
    expect(fixture.componentInstance.progress().pageLabel).toBe('7');
    expect(fixture.componentInstance.progress().label).toBe('p. 7 · PDF 9 of 20');
  });

  it('binds theme and backgroundColor reactively, not as hardcoded strings', () => {
    const html = readSource('./pdf-reader.component.html');
    expect(html).toContain('[backgroundColor]="pdfBgColor()"');
    expect(html).toContain('[theme]="pdfTheme()"');
    // No leftover hardcoded surround.
    expect(html).not.toContain("[backgroundColor]=\"'#fefeff'\"");
  });

  it('defaults to inverted in dark mode and as-printed in light mode', () => {
    themeService.setChoice('dark');
    setupComponent();
    expect(fixture.componentInstance.pageInverted()).toBe(true);

    themeService.setChoice('light');
    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', 'book-2');
    fixture.detectChanges();
    expect(fixture.componentInstance.pageInverted()).toBe(false);
  });

  it('switches theme mid-document without recreating the viewer, keeping chrome and pages in step (#651)', () => {
    themeService.setChoice('light');
    setupComponent();
    const viewer = viewerStub();
    const container = fixture.debugElement.query(By.css('.pdf-container')).nativeElement as HTMLElement;
    expect(container.classList.contains('inverted')).toBe(false);

    themeService.setChoice('dark');
    fixture.detectChanges();
    expect(viewerStub()).toBe(viewer);
    expect(viewer.theme()).toBe('dark');
    expect(viewer.backgroundColor()).toBe('#0d0e11');
    // With no per-book choice the dark default (inverted) applies in the same
    // change as the chrome, so there is no frame where they disagree.
    expect(container.classList.contains('inverted')).toBe(true);

    themeService.setChoice('light');
    fixture.detectChanges();
    expect(viewerStub()).toBe(viewer);
    expect(viewer.theme()).toBe('light');
    expect(container.classList.contains('inverted')).toBe(false);
  });

  it('keeps an explicit As printed choice across theme switches and never inverts in light', () => {
    themeService.setChoice('dark');
    setupComponent();
    fixture.componentInstance.setPageInverted(false);

    themeService.setChoice('light');
    fixture.detectChanges();
    expect(fixture.componentInstance.pageInverted()).toBe(false);

    themeService.setChoice('dark');
    fixture.detectChanges();
    expect(fixture.componentInstance.pageInverted()).toBe(false);

    fixture.componentInstance.setPageInverted(true);
    themeService.setChoice('light');
    fixture.detectChanges();
    // Page colours are a dark-mode choice.
    expect(fixture.componentInstance.pageInverted()).toBe(false);
  });

  it('persists the inversion choice per book and restores it', () => {
    themeService.setChoice('dark');
    setupComponent();
    // Override the default.
    fixture.componentInstance.setPageInverted(false);
    expect(localStorage.getItem('nostos.pdf-invert.book-1')).toBe('false');

    // Re-create: should restore the persisted choice.
    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    expect(fixture.componentInstance.pageInverted()).toBe(false);
  });

  it('applies the inverted class when pageInverted is true', () => {
    themeService.setChoice('dark');
    setupComponent();
    const container = fixture.debugElement.query(By.css('.pdf-container'));
    expect(container.nativeElement.classList.contains('inverted')).toBe(true);

    fixture.componentInstance.setPageInverted(false);
    fixture.detectChanges();
    expect(container.nativeElement.classList.contains('inverted')).toBe(false);
  });

  it('draws the page edge from theme tokens in CSS', () => {
    const css = readSource('./pdf-reader.component.css');
    // One theme-following edge: every theme (Dark and Sepia included) gets its
    // own border colour and medium shadow, so no per-theme override is needed.
    expect(css).toContain('--pdf-page-outline: 1px solid var(--border-color)');
    expect(css).toContain('--pdf-page-shadow: var(--shadow-md)');
    expect(css).not.toContain("host-context([data-theme='dark'])");
    expect(css).toContain('outline: var(--pdf-page-outline)');
    expect(css).toContain('box-shadow: var(--pdf-page-shadow)');
  });

  it('declares the inversion filter in CSS behind the .inverted class', () => {
    const css = readSource('./pdf-reader.component.css');
    expect(css).toContain('.pdf-container.inverted');
    // Page pixels are grayscaled before inversion: hue-rotate over the
    // opaque pdf.js canvas turns Chromium's subpixel fringes purple.
    const canvasRule = css.slice(css.indexOf('.pdf-container.inverted ::ng-deep .canvasWrapper'));
    expect(canvasRule.slice(0, canvasRule.indexOf('}'))).toContain(
      'filter: grayscale(1) invert(0.93)',
    );
    expect(canvasRule.slice(0, canvasRule.indexOf('}'))).not.toContain('hue-rotate');
    // The text layer keeps its hue rotation for highlights inside it.
    const textRule = css.slice(css.indexOf('.pdf-container.inverted ::ng-deep .textLayer'));
    expect(textRule.slice(0, textRule.indexOf('}'))).toContain(
      'filter: invert(0.93) hue-rotate(180deg)',
    );
  });

  it('hidden-toolbar state uses no negative margin (offset reset at #viewerContainer)', () => {
    const css = readSource('./pdf-reader.component.css');

    expect(css).not.toContain('-34px');
    expect(css).not.toMatch(/margin(?:-top)?\s*:\s*-/);

    // The hidden internal toolbar offset is reset at the scrollport instead.
    expect(css).toContain('#mainContainer.toolbar-hidden');
    expect(css).toContain('margin-top: 0 !important');
    expect(css).toContain('#mainContainer.toolbar-hidden #viewerContainer');
    expect(css).toContain('top: 0 !important');
  });

  it('keeps the PDF scrollport above the shell toolbar with bottom scroll padding', () => {
    const css = readSource('./pdf-reader.component.css');

    // The scrollport must not end flush with the shell toolbar: bottom
    // padding sized to the toolbar height guarantees the final page clears it.
    const viewerContainerRule = css.slice(css.indexOf('#viewerContainer'));
    expect(viewerContainerRule).toContain('padding-bottom');
    expect(viewerContainerRule).toContain('var(--toolbar-height');
  });

  it('adds safe-area inset so mobile final-page content clears toolbar + safe area', () => {
    const css = readSource('./pdf-reader.component.css');

    expect(css).toContain('env(safe-area-inset-bottom, 0px)');
    const viewerContainerRule = css.slice(css.indexOf('#viewerContainer'));
    expect(viewerContainerRule).toContain(
      'calc(var(--toolbar-height, 60px) + var(--lookup-bar-clearance, 0px) + env(safe-area-inset-bottom, 0px))',
    );
  });
});

/**
 * The contents rail was empty for EVERY PDF: the library's `PdfLoadedEvent` is
 * `{ pagesCount }` and nothing else, so the old handler's `if (pdfDoc)` guard
 * never held and the outline was never fetched. A 512-page book with 129
 * embedded bookmarks rendered "No Table of Contents available." (issue #226 §1).
 * These specs pin the document reference to the event that carries it.
 */
describe('PdfReader contents rail from the embedded outline', () => {
  let fixture: ComponentFixture<PdfReader>;

  const pageRef = (num: number) => ({ num, gen: 0 });
  const dest = (num: number) => [pageRef(num), { name: 'Fit' }];

  const outline = [
    { title: 'Introduction', dest: dest(10), items: [] },
    {
      title: 'Part One',
      dest: 'part-one',
      items: [{ title: 'Chapter 1', dest: dest(20), items: [] }],
    },
  ];

  const makePdfDoc = (over: Record<string, unknown> = {}) => ({
    getOutline: vi.fn(async () => outline),
    getDestination: vi.fn(async () => dest(20)),
    getPageIndex: vi.fn(async (ref: { num: number }) => ref.num - 1),
    ...over,
  });

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [PdfReader],
      providers: [
        { provide: NotesService, useValue: { list: vi.fn(() => of([])) } },
        { provide: BooksService, useValue: { updateProgress: vi.fn(() => of(null)) } },
        {
          provide: PdfAnnotationManager,
          useValue: { paint: vi.fn(), captureHighlight: vi.fn(), captureNoteLocation: vi.fn(() => null) },
        },
      ],
    })
      .overrideComponent(PdfReader, {
        remove: { imports: [NgxExtendedPdfViewerModule] },
        add: { imports: PDF_READER_TEST_IMPORTS },
      })
      .compileComponents();
  });

  function setupComponent() {
    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    return fixture;
  }

  /** The outline load is fired from the event handler, so let its microtasks run. */
  const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('maps the outline carried by pagesLoaded into the contents rail', async () => {
    setupComponent();
    const pdfDoc = makePdfDoc();

    await fixture.componentInstance.onPagesLoaded({
      pagesCount: 512,
      source: { pdfDocument: pdfDoc },
    } as never);
    await flushAsync();

    const toc = fixture.componentInstance.toc();
    expect(toc).toHaveLength(2);
    expect(toc[0]).toMatchObject({ label: 'Introduction', target: 10 });
    // A named destination resolves through getDestination -> getPageIndex.
    expect(toc[1].label).toBe('Part One');
    expect(toc[1].target).toBe(20);
    expect(toc[1].children?.[0]).toMatchObject({ label: 'Chapter 1', target: 20 });
  });

  it('leaves the rail empty for a PDF with no outline, without erroring', async () => {
    setupComponent();
    const pdfDoc = makePdfDoc({ getOutline: vi.fn(async () => null) });

    await fixture.componentInstance.onPagesLoaded({
      pagesCount: 12,
      source: { pdfDocument: pdfDoc },
    } as never);
    await flushAsync();

    expect(fixture.componentInstance.toc()).toEqual([]);
  });

  it('survives a failing getOutline instead of throwing out of the event handler', async () => {
    setupComponent();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pdfDoc = makePdfDoc({
      getOutline: vi.fn(async () => {
        throw new Error('outline unreadable');
      }),
    });

    await fixture.componentInstance.onPagesLoaded({
      pagesCount: 40,
      source: { pdfDocument: pdfDoc },
    } as never);
    await flushAsync();

    expect(fixture.componentInstance.toc()).toEqual([]);
    expect(error).toHaveBeenCalled();
  });

  it('pins the root cause: the library event that carries a document is pagesLoaded', () => {
    // Read the installed library's own interface. If `pdfLoaded` ever grows a
    // document, this fails and the `pagesLoaded.source` path can be revisited
    // deliberately rather than by accident.
    const dts = readFileSync(
      // Path relative to the frontend root (the test runner's cwd): resolving it
      // against import.meta.url crosses out of the source tree, where vitest
      // hands back a non-file URL.
      'node_modules/ngx-extended-pdf-viewer/lib/events/pdf-loaded-event.d.ts',
      'utf-8',
    );
    expect(dts).toContain('pagesCount');
    expect(dts).not.toContain('pdfDocument');
  });

  it('keeps the library sidebar closed and unstyled; the shared drawer renders the outline', () => {
    setupComponent();
    const viewer = fixture.debugElement.query(By.directive(PdfViewerStub))
      .componentInstance as PdfViewerStub;
    expect(viewer.sidebarVisible()).toBe(false);

    const template = readSource('./pdf-reader.component.html');
    const css = readSource('./pdf-reader.component.css');
    expect(template).toContain('[sidebarVisible]="false"');
    expect(template).not.toContain('sidebarVisible()');
    expect(template).not.toContain('sidebarVisibleChange');
    expect(css).not.toContain('#viewsManager');
    expect(css).not.toContain('.treeItem');
  });
});

/**
 * Search chrome is owned by ReaderShell; PdfReader only adapts the public
 * ngx/PDF.js find API and publishes portable match state.
 */
describe('PdfReader shared search adapter (#761)', () => {
  let fixture: ComponentFixture<PdfReader>;
  const pdfSearch = {
    find: vi.fn(() => [Promise.resolve(2), Promise.resolve(1)]),
    findNext: vi.fn(() => true),
    findPrevious: vi.fn(() => true),
  };

  beforeEach(async () => {
    localStorage.clear();
    pdfSearch.find.mockClear();
    pdfSearch.findNext.mockClear();
    pdfSearch.findPrevious.mockClear();

    await TestBed.configureTestingModule({
      imports: [PdfReader],
      providers: [
        { provide: NotesService, useValue: { list: vi.fn(() => of([])) } },
        { provide: BooksService, useValue: { updateProgress: vi.fn(() => of(null)) } },
        { provide: NgxExtendedPdfViewerService, useValue: pdfSearch },
        {
          provide: PdfAnnotationManager,
          useValue: { paint: vi.fn(), captureHighlight: vi.fn(), captureNoteLocation: vi.fn(() => null) },
        },
      ],
    })
      .overrideComponent(PdfReader, {
        remove: { imports: [NgxExtendedPdfViewerModule] },
        add: { imports: PDF_READER_TEST_IMPORTS },
      })
      .compileComponents();

    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    (fixture.componentInstance as any).pdfSearchReady.set(true);
    fixture.componentInstance.textCapability.set('available');
  });

  it('drops search state and readiness when the component is reused for another PDF', () => {
    fixture.componentInstance.search('Being');
    expect(fixture.componentInstance.searchAvailable()).toBe(true);

    fixture.componentInstance.ngOnChanges({
      bookId: { firstChange: false },
    } as any);

    expect(pdfSearch.find).toHaveBeenLastCalledWith('', {
      highlightAll: false,
      dontScrollIntoView: true,
    });
    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'idle',
      current: 0,
      total: 0,
    });
    expect(fixture.componentInstance.searchAvailable()).toBe(false);
    expect(fixture.componentInstance.textCapability()).toBe('unknown');
  });

  describe('marking the passage after a landing from another edition (#844)', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.useRealTimers();
      pdfSearch.find.mockReset();
      pdfSearch.find.mockImplementation(() => [Promise.resolve(2), Promise.resolve(1)]);
    });

    it('tries the next phrase when the first is not on the page', async () => {
      pdfSearch.find
        .mockReturnValueOnce([Promise.resolve(0), Promise.resolve(0)])
        .mockReturnValueOnce([Promise.resolve(0), Promise.resolve(1)]);

      (fixture.componentInstance as any).highlightSourcePassage(
        'from his brow. " That is no light part of my penance," pursued ghost',
      );
      await vi.advanceTimersByTimeAsync(600);

      expect(pdfSearch.find.mock.calls.map(([query]: any[]) => query)).toEqual([
        'part of my penance," pursued ghost',
        'is no light part of my',
      ]);
      expect(fixture.componentInstance.searchState().status).toBe('ready');
    });

    it('leaves no search behind when no phrase is on the page', async () => {
      pdfSearch.find.mockReturnValue([Promise.resolve(0)]);

      (fixture.componentInstance as any).highlightSourcePassage(
        'from his brow. " That is no light part of my penance," pursued ghost',
      );
      await vi.advanceTimersByTimeAsync(1500);

      expect(fixture.componentInstance.searchState().status).toBe('idle');
    });
  });

  describe('the excerpt sent to another edition (#844)', () => {
    const body =
      'The Spirit touched him on the arm, and pointed to his younger self, intent upon his reading. ' +
      'Suddenly a man, in foreign garments, stood outside the window.';

    function loadPages(pages: string[], currentPage: number): void {
      const component = fixture.componentInstance as any;
      component.pdfDocRef = {
        getPage: (number: number) =>
          Promise.resolve({
            getTextContent: () => Promise.resolve({ items: [{ str: pages[number - 1] }] }),
          }),
      };
      component.totalPages = pages.length;
      component.currentPage = currentPage;
    }

    it('is the opening text of the page being read', async () => {
      loadPages([body, 'next page'], 1);

      expect(await fixture.componentInstance.visibleExcerpt()).toBe(body.slice(0, 280));
    });

    it('looks past a plate to the next page with text', async () => {
      loadPages(['All the Cratchit family drew round the hearth.', '', body], 1);

      expect(await fixture.componentInstance.visibleExcerpt()).toBe(body.slice(0, 280));
    });

    it('keeps a sparse page when nothing fuller follows nearby', async () => {
      loadPages(['THE END', '', '', body], 1);

      expect(await fixture.componentInstance.visibleExcerpt()).toBe('THE END');
    });

    it('is nothing for a page without a text layer and no text after it', async () => {
      loadPages(['', ''], 1);

      expect(await fixture.componentInstance.visibleExcerpt()).toBeNull();
    });
  });

  it('does not start a PDF search before the viewer find engine is ready', () => {
    (fixture.componentInstance as any).pdfSearchReady.set(false);

    fixture.componentInstance.search('Being');

    expect(pdfSearch.find).not.toHaveBeenCalled();
    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'idle',
      current: 0,
      total: 0,
    });
  });

  it('recovers to idle if the viewer reports ready before find() is actually usable', () => {
    pdfSearch.find.mockReturnValueOnce(undefined as any);

    fixture.componentInstance.search('Being');

    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'idle',
      current: 0,
      total: 0,
    });
    expect(fixture.componentInstance.searchAvailable()).toBe(false);
  });

  it('delegates literal search to the public PDF viewer service', async () => {
    fixture.componentInstance.search('Being');

    expect(pdfSearch.find).toHaveBeenCalledWith('Being', {
      highlightAll: false,
      matchCase: false,
      dontScrollIntoView: false,
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'ready',
      current: 1,
      total: 3,
    });
  });

  it('uses PDF.js match-count events for current/total navigation state', () => {
    fixture.componentInstance.search('Being');
    fixture.componentInstance.onFindMatchesCount({ current: 2, total: 5 } as any);

    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'ready',
      current: 2,
      total: 5,
    });

    fixture.componentInstance.nextSearchResult();
    fixture.componentInstance.previousSearchResult();
    expect(pdfSearch.findNext).toHaveBeenCalledTimes(1);
    expect(pdfSearch.findPrevious).toHaveBeenCalledTimes(1);
  });

  it('clears PDF.js search and resets the shared state', () => {
    fixture.componentInstance.search('Being');
    fixture.componentInstance.clearSearch();

    expect(pdfSearch.find).toHaveBeenLastCalledWith('', {
      highlightAll: false,
      dontScrollIntoView: true,
    });
    expect(fixture.componentInstance.searchState()).toEqual({
      status: 'idle',
      current: 0,
      total: 0,
    });
  });

  it('clears the previous PDF.js mark when the user empties the query', () => {
    fixture.componentInstance.search('Being');
    fixture.componentInstance.search('   ');

    expect(pdfSearch.find).toHaveBeenLastCalledWith('', {
      highlightAll: false,
      dontScrollIntoView: true,
    });
    expect(fixture.componentInstance.searchState().status).toBe('idle');
  });

  it('no longer renders or styles the embedded PDF find bar', () => {
    const html = readSource('./pdf-reader.component.html');
    const css = readSource('./pdf-reader.component.css');

    expect(html).not.toContain('findbarVisible');
    expect(html).toContain('(updateFindMatchesCount)="onFindMatchesCount($event)"');
    expect(css).not.toContain('.findbar');
  });
});

/**
 * Reading mode (issue #226 §3 and §4): the viewer was pinned to
 * `ScrollMode.PAGE`, so a page could only be left by clicking Next, and the page
 * was fitted whole on a phone at roughly 9.5px with the zoom controls hidden.
 */
describe('PdfReader reading mode', () => {
  let fixture: ComponentFixture<PdfReader>;

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [PdfReader],
      providers: [
        { provide: NotesService, useValue: { list: vi.fn(() => of([])) } },
        { provide: BooksService, useValue: { updateProgress: vi.fn(() => of(null)) } },
        {
          provide: PdfAnnotationManager,
          useValue: { paint: vi.fn(), captureHighlight: vi.fn(), captureNoteLocation: vi.fn(() => null) },
        },
      ],
    })
      .overrideComponent(PdfReader, {
        remove: { imports: [NgxExtendedPdfViewerModule] },
        add: { imports: PDF_READER_TEST_IMPORTS },
      })
      .compileComponents();
  });

  const withViewport = <T,>(width: number, run: () => T): T => {
    const original = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
    try {
      return run();
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: original, configurable: true, writable: true });
    }
  };

  function make() {
    const f = TestBed.createComponent(PdfReader);
    f.componentRef.setInput('bookId', 'book-1');
    f.detectChanges();
    return f;
  }

  it('reads continuously instead of one page at a time', () => {
    fixture = make();
    const component = fixture.componentInstance;

    expect(component.scrollMode()).toBe(ScrollModeType.vertical);
    // Sanity: `page` is 3, i.e. exactly what the pinning used to mean. If this
    // number ever moves, the note in the component is describing the wrong enum.
    expect(ScrollModeType.page).toBe(3);

    // The stub's own default is also 0, so asserting through it would pass
    // vacuously. Guard the template binding instead.
    const html = readSource('./pdf-reader.component.html');
    expect(html).toContain('[scrollMode]="scrollMode()"');
    expect(html).not.toContain('[scrollMode]="3"');
  });

  it('offers page-by-page as well, remembering the choice per book', () => {
    fixture = make();
    const component = fixture.componentInstance;

    expect(component.readingModes.map((m) => m.label)).toEqual(['Scroll', 'Page']);
    expect(component.isScrollMode(ScrollModeType.vertical)).toBe(true);

    component.setScrollMode(ScrollModeType.page);
    expect(component.scrollMode()).toBe(ScrollModeType.page);
    expect(component.isScrollMode(ScrollModeType.vertical)).toBe(false);
    expect(localStorage.getItem('nostos.pdf-scroll.book-1')).toBe('page');

    // The viewer can flip it itself (its own controls or keys), and that persists.
    component.onScrollModeChange(ScrollModeType.vertical);
    expect(localStorage.getItem('nostos.pdf-scroll.book-1')).toBe('scroll');
  });

  it('restores a remembered page-by-page mode', () => {
    localStorage.setItem('nostos.pdf-scroll.book-1', 'page');
    fixture = make();
    expect(fixture.componentInstance.scrollMode()).toBe(ScrollModeType.page);
  });

  it('fits the page width on a phone and on desktop', () => {
    withViewport(390, () => {
      expect(make().componentInstance.zoomLevel()).toBe('page-width');
    });
    withViewport(1440, () => {
      expect(make().componentInstance.zoomLevel()).toBe('page-width');
    });
  });

  it('lets the header zoom controls move the zoom away from the default', () => {
    withViewport(390, () => {
      fixture = make();
      const component = fixture.componentInstance;
      expect(component.zoomLevel()).toBe('page-width');

      // On a phone fit-width renders at about 48%: the first step must land
      // near it, not jump to a hardcoded 110%.
      component.onCurrentZoomFactor(0.478);
      component.zoomIn();
      expect(component.zoomLevel()).toBe(58);
      expect(component.zoomLabel()).toBe('58%');
    });
  });

  it('steps from the rendered scale of a fit, so + enlarges and - shrinks', () => {
    fixture = make();
    const component = fixture.componentInstance;
    component.onCurrentZoomFactor(1.567);

    component.zoomIn();
    expect(component.zoomLevel()).toBe(167);
    component.zoomOut();
    expect(component.zoomLevel()).toBe(157);
  });

  it('keeps rapid zoom steps immediate instead of waiting on the viewer effect', () => {
    fixture = make();
    const component = fixture.componentInstance as any;
    const setViewerZoom = vi.fn();
    const setSignal = vi.fn();
    component.pdfViewer = { initialized: true, zoom: { set: setSignal }, setZoom: setViewerZoom };

    component.setZoom(120);
    component.setZoom(140);

    expect(component.zoomLevel()).toBe(140);
    expect(setSignal).toHaveBeenLastCalledWith(140);
    expect(setViewerZoom).toHaveBeenCalledTimes(2);
  });

  it('adopts zoom changes made by the viewer (wheel, pinch) and saves them', () => {
    fixture = make();
    const component = fixture.componentInstance;

    component.onViewerZoomChange(215.4);
    expect(component.zoomLevel()).toBe(215.4);
    expect(component.zoomLabel()).toBe('215%');
    expect(JSON.parse(localStorage.getItem('nostos.pdf-zoom.book-1')!)).toBe(215.4);

    // The viewer echoing the value already selected is not a change.
    const before = component.zoomLevel();
    component.onViewerZoomChange(215.4);
    expect(component.zoomLevel()).toBe(before);
  });

  it('blocks pdf.js rotation shortcuts and keeps app-owned rotation recoverable', () => {
    fixture = make();
    const component = fixture.componentInstance;
    const viewer = fixture.debugElement.query(By.directive(PdfViewerStub))
      .componentInstance as PdfViewerStub;

    expect(viewer.ignoreKeys()).toEqual(['R', 'SHIFT+R']);
    expect(viewer.rotation()).toBe(0);

    component.rotateClockwise();
    fixture.detectChanges();
    expect(component.rotation()).toBe(90);
    expect(viewer.rotation()).toBe(90);

    component.rotateCounterclockwise();
    fixture.detectChanges();
    expect(component.rotation()).toBe(0);

    component.rotateCounterclockwise();
    expect(component.rotation()).toBe(270);

    component.resetRotation();
    fixture.detectChanges();
    expect(component.rotation()).toBe(0);
    expect(viewer.rotation()).toBe(0);
  });

  it('exposes left, reset, and right rotation controls in PDF View settings', () => {
    // The panel is its own component since #1607; it drives the PDF reader the
    // shell hands it, so the controls still reach these three methods.
    const panel = readSource('../reader-view-settings.component.html');

    expect(panel).toContain('id="pdf-rotation"');
    expect(panel).toContain('(click)="pdf()?.rotateCounterclockwise()"');
    expect(panel).toContain('(click)="pdf()?.resetRotation()"');
    expect(panel).toContain('(click)="pdf()?.rotateClockwise()"');
  });

  it('offers the three fits the acceptance criteria ask for', () => {
    fixture = make();

    expect(fixture.componentInstance.zoomPresets.map((p) => p.value)).toEqual([
      'page-width',
      'page-fit',
      100,
    ]);
  });

  it('sets zoom and remembers it for that book only', () => {
    fixture = make();
    const component = fixture.componentInstance;

    component.setZoom('page-fit');
    expect(component.zoomLevel()).toBe('page-fit');
    // Stored by NAME, so a fit keeps adapting when the window changes.
    expect(localStorage.getItem('nostos.pdf-zoom.book-1')).toBe('"page-fit"');

    component.setZoom(150);
    expect(localStorage.getItem('nostos.pdf-zoom.book-1')).toBe('150');
    expect(JSON.parse(localStorage.getItem('nostos.pdf-zoom.book-1')!)).toBe(150);
  });

  it('restores the remembered zoom instead of the viewport default', () => {
    // The phone default is 'page-width'; a remembered choice must win.
    localStorage.setItem('nostos.pdf-zoom.book-1', JSON.stringify(175));
    withViewport(390, () => {
      fixture = make();
      expect(fixture.componentInstance.zoomLevel()).toBe(175);
    });
  });

  it('reports which preset is active and labels the current zoom', () => {
    fixture = make();
    const component = fixture.componentInstance;

    component.setZoom('page-width');
    expect(component.isZoomPreset('page-width')).toBe(true);
    expect(component.isZoomPreset('page-fit')).toBe(false);
    expect(component.zoomLabel()).toBe('Fit width');

    component.setZoom(100);
    expect(component.isZoomPreset(100)).toBe(true);
    // A number never matches a named fit, so no chip stays lit by accident.
    expect(component.isZoomPreset('page-width')).toBe(false);
    expect(component.zoomLabel()).toBe('100%');
  });
});


/**
 * #478 P0 trust regressions. Keep this block intentionally narrow: one test for
 * retriable persistence and one for Ask Nostos native-selection lifecycle.
 */
describe('PdfReader highlight trust regressions (#478)', () => {
  let fixture: ComponentFixture<PdfReader>;
  let selectionText: string | null;
  let captureHighlight: ReturnType<typeof vi.fn>;
  let captureSelectionText: ReturnType<typeof vi.fn>;
  let createNote: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    localStorage.clear();
    selectionText = null;
    captureSelectionText = vi.fn(() => selectionText);
    captureHighlight = vi.fn(() => ({
      status: 'captured',
      pageNumber: 3,
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
      selectedText: 'same difficult selection',
    }));

    let attempt = 0;
    createNote = vi.fn(() => {
      attempt += 1;
      return attempt === 1
        ? throwError(() => new Error('transient save failure'))
        : of({ id: 'note-1' } as any);
    });

    await TestBed.configureTestingModule({
      imports: [PdfReader],
      providers: [
        {
          provide: NotesService,
          useValue: { list: vi.fn(() => of([])), create: createNote },
        },
        { provide: BooksService, useValue: { updateProgress: vi.fn(() => of(null)) } },
        {
          provide: PdfAnnotationManager,
          useValue: {
            paint: vi.fn(),
            captureHighlight,
            captureSelectionText,
            captureNoteLocation: vi.fn(() => null),
          },
        },
      ],
    })
      .overrideComponent(PdfReader, {
        remove: { imports: [NgxExtendedPdfViewerModule] },
        add: { imports: PDF_READER_TEST_IMPORTS },
      })
      .compileComponents();

    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('does not page under a PDF selection even in page-by-page mode', () => {
    const component = fixture.componentInstance;
    component.setScrollMode(ScrollModeType.page);
    selectionText = 'selected passage';
    captureHighlight.mockReturnValue({
      status: 'captured',
      pageNumber: 3,
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
      selectedText: 'selected passage',
    });
    const next = vi.spyOn(component, 'next');

    component.onSurfaceTouchStart({
      touches: [{ clientX: 300, clientY: 200 }],
      target: document.createElement('div'),
    } as unknown as TouchEvent);
    component.onSurfaceTouchEnd({
      changedTouches: [{ clientX: 140, clientY: 205 }],
    } as unknown as TouchEvent);

    expect(next).not.toHaveBeenCalled();
    expect(TestBed.inject(AssistantContextService).context().selectedText).toBe('selected passage');
  });

  it('retries the exact same pending PDF highlight after a transient save failure', () => {
    const component = fixture.componentInstance;

    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    component.commitHighlight('A PDF note');
    expect(createNote).toHaveBeenCalledTimes(1);

    const firstDto = createNote.mock.calls[0][1];
    component.commitHighlight('A PDF note');

    expect(createNote).toHaveBeenCalledTimes(2);
    expect(createNote.mock.calls[1][1]).toEqual(firstDto);
    expect(firstDto.content).toBe('A PDF note');
    expect(firstDto.selectedText).toBe('same difficult selection');
    expect(JSON.parse(firstDto.cfiRange)).toMatchObject({ pageNumber: 3 });
    // The pen is the note's own field now, not part of the location (#861).
    expect(JSON.parse(firstDto.cfiRange)).not.toHaveProperty('colour');
    expect(firstDto.highlightColour).toBe('sage');
  });

  const touchEnd = (component: PdfReader) =>
    component.onSurfaceTouchEnd({ changedTouches: [] } as unknown as TouchEvent);
  const fakeSelection = (removeAllRanges = vi.fn()) => {
    const rect = { top: 100, bottom: 120, left: 40, right: 260, width: 220, height: 20 };
    vi.spyOn(window, 'getSelection').mockReturnValue({
      rangeCount: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => rect }),
      removeAllRanges,
    } as unknown as Selection);
  };

  it('offers a released mouse selection anchored at the text; a non-primary release offers nothing', () => {
    const component = fixture.componentInstance;
    const captured = vi.fn();
    const anchored = vi.fn();
    component.selectionCaptured.subscribe(captured);
    component.selectionAnchored.subscribe(anchored);
    fakeSelection();

    component.onSurfaceMouseUp({ button: 2 } as MouseEvent);
    expect(captured).not.toHaveBeenCalled();

    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    expect(captured).toHaveBeenCalledWith('same difficult selection');
    expect(anchored).toHaveBeenLastCalledWith({ top: 100, bottom: 120, left: 40, right: 260 });
  });

  it('offers a touch selection docked, and ignores the emulated mouseup of a tap', () => {
    const component = fixture.componentInstance;
    const captured = vi.fn();
    const anchored = vi.fn();
    component.selectionCaptured.subscribe(captured);
    component.selectionAnchored.subscribe(anchored);
    const removeAllRanges = vi.fn();
    fakeSelection(removeAllRanges);

    component.onSurfacePointerDown({ pointerType: 'touch' } as PointerEvent);
    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    expect(captured).not.toHaveBeenCalled();

    touchEnd(component);
    expect(captured).toHaveBeenCalledWith('same difficult selection');
    expect(anchored).toHaveBeenLastCalledWith(null);
    // The handles and the OS menu belong to the native selection (#16).
    expect(removeAllRanges).not.toHaveBeenCalled();
  });

  it('follows a touch selection once its handles settle, without repeating the same offer', () => {
    vi.useFakeTimers();
    try {
      const component = fixture.componentInstance;
      const captured = vi.fn();
      component.selectionCaptured.subscribe(captured);
      component.onSurfacePointerDown({ pointerType: 'touch' } as PointerEvent);

      // Each step of a handle drag restarts the wait.
      component.onNativeSelectionChange();
      vi.advanceTimersByTime(200);
      component.onNativeSelectionChange();
      vi.advanceTimersByTime(200);
      expect(captured).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      expect(captured).toHaveBeenCalledTimes(1);

      // Reported again by touchend: the same passage is not offered twice.
      touchEnd(component);
      expect(captured).toHaveBeenCalledTimes(1);

      captureHighlight.mockReturnValue({
        status: 'captured',
        pageNumber: 3,
        rects: [{ left: 0.1, top: 0.2, width: 0.5, height: 0.04 }],
        selectedText: 'same difficult selection, extended',
      });
      component.onNativeSelectionChange();
      vi.advanceTimersByTime(400);
      expect(captured).toHaveBeenLastCalledWith('same difficult selection, extended');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a mouse selection is not captured from selectionchange while the drag is still growing', () => {
    vi.useFakeTimers();
    try {
      const component = fixture.componentInstance;
      const captured = vi.fn();
      component.selectionCaptured.subscribe(captured);

      component.onNativeSelectionChange();
      vi.advanceTimersByTime(1000);

      expect(captured).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a click on the page with nothing selected asks to drop the offered passage', () => {
    vi.useFakeTimers();
    try {
      const component = fixture.componentInstance;
      const dismissed = vi.fn();
      component.selectionDismissed.subscribe(dismissed);
      const next = vi.spyOn(component, 'next');
      const click = { clientX: 5, clientY: 5, currentTarget: null, target: null } as unknown as MouseEvent;
      component.setScrollMode(ScrollModeType.page);

      component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
      // The click that ends the drag still has its selection.
      selectionText = 'same difficult selection';
      component.onSurfaceClick(click);
      vi.runAllTimers();
      expect(dismissed).not.toHaveBeenCalled();

      selectionText = null;
      component.onSurfaceClick(click);
      vi.runAllTimers();
      expect(dismissed).toHaveBeenCalledTimes(1);
      // The tap that dismisses must not also turn the page.
      expect(next).not.toHaveBeenCalled();

      component.discardHighlight();
      component.onSurfaceClick(click);
      vi.runAllTimers();
      expect(dismissed).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains a cross-page selection without clearing it, and withdraws the notice after', () => {
    const component = fixture.componentInstance;
    const removeAllRanges = vi.fn();
    fakeSelection(removeAllRanges);
    captureHighlight.mockReturnValue({ status: 'cross-page', selectedText: 'two pages' });

    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    expect(component.highlightWarning()).toContain('one PDF page');
    // It may be a selection to copy.
    expect(removeAllRanges).not.toHaveBeenCalled();

    captureHighlight.mockReturnValue(null);
    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    expect(component.highlightWarning()).toBeNull();
  });

  it('draws the pending passage so it stays visible while a note is typed', () => {
    const component = fixture.componentInstance;
    const paint = TestBed.inject(PdfAnnotationManager).paint as ReturnType<typeof vi.fn>;
    const page = document.createElement('div');
    page.className = 'page';
    page.setAttribute('data-page-number', '3');
    page.innerHTML = '<div class="textLayer"></div>';
    fixture.nativeElement.appendChild(page);
    try {
      component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
      expect(paint.mock.lastCall?.[1]).toEqual([
        expect.objectContaining({ pageNumber: 3, colour: 'sage' }),
      ]);

      component.discardHighlight();
      expect(paint.mock.lastCall?.[1]).toEqual([]);
    } finally {
      page.remove();
    }
  });

  it('publishes the current native PDF selection and clears it when stale', () => {
    const component = fixture.componentInstance;
    const context = TestBed.inject(AssistantContextService);

    selectionText = 'phrase A';
    component.onNativeSelectionChange();
    expect(context.context().selectedText).toBe('phrase A');

    selectionText = null;
    component.onNativeSelectionChange();
    expect(context.context().selectedText).toBeNull();

    selectionText = 'phrase B';
    component.onNativeSelectionChange();
    expect(context.context().selectedText).toBe('phrase B');

    component.currentPage = 1;
    component.onPageChange(2);
    expect(context.context().selectedText).toBeNull();
  });
});

describe('PDF passage helpers for another edition (#844)', () => {
  it('marks the last six words of a passage', () => {
    expect(sourcePassagePhrase('in an easterly wind, upon  his own ramparts')).toBe(
      'easterly wind, upon his own ramparts',
    );
  });

  it('marks the last characters of a passage written without spaces', () => {
    expect(sourcePassagePhrase('我要给阿Q做正传，已经不止一两年了。')).toBe('正传，已经不止一两年了。');
    // A line break in the page text ends what the search can find.
    expect(sourcePassagePhrase('我要给阿Q做正传， 已经不止一两年了')).toBe('已经不止一两年了');
  });

  it('marks nothing for a passage too short to find', () => {
    expect(sourcePassagePhrase('two words')).toBeNull();
    expect(sourcePassagePhrase('一二')).toBeNull();
    expect(sourcePassagePhrase(null)).toBeNull();
  });

  it('offers plain runs of the passage after its last six words', () => {
    // As measured on a 1911 scan: the server's text lost "the" before "ghost".
    expect(
      sourcePassagePhrases(
        'and w4ped the perspiration from his brow. " That is no light part of my penance," pursued ghost',
      ),
    ).toEqual([
      'part of my penance," pursued ghost',
      'is no light part of my',
      'and w4ped the perspiration from his',
    ]);
  });

  it('offers one phrase when the passage is all plain words', () => {
    expect(sourcePassagePhrases('upon his own ramparts than there would be')).toEqual([
      'own ramparts than there would be',
    ]);
  });

  it('tells a page of text from a caption or a chapter title', () => {
    expect(isSubstantialPageText('All the Cratchit family drew round the hearth.')).toBe(false);
    expect(
      isSubstantialPageText(
        'A CHRISTMAS CAROL he poked the fire, and extinguished the last frail spark for ever. Let me hear another sound',
      ),
    ).toBe(true);
  });
});

describe('PdfReader book-change reset, timer cancellation, and host-scoped DOM (#1609)', () => {
  let fixture: ComponentFixture<PdfReader>;
  let themeService: ThemeService;
  let pdfSearch: {
    find: ReturnType<typeof vi.fn>;
    findNext: ReturnType<typeof vi.fn>;
    findPrevious: ReturnType<typeof vi.fn>;
  };
  let annotationManager: {
    paint: ReturnType<typeof vi.fn>;
    paintReadAloudMark: ReturnType<typeof vi.fn>;
    captureHighlight: ReturnType<typeof vi.fn>;
    captureSelectionText: ReturnType<typeof vi.fn>;
    captureNoteLocation: ReturnType<typeof vi.fn>;
    quoteRects: ReturnType<typeof vi.fn>;
    hitTest: ReturnType<typeof vi.fn>;
  };
  let booksService: { updateProgress: ReturnType<typeof vi.fn> };
  let notesService: {
    list: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    setLocation: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    localStorage.clear();
    pdfSearch = {
      find: vi.fn(() => [Promise.resolve(1)]),
      findNext: vi.fn(() => true),
      findPrevious: vi.fn(() => true),
    };
    annotationManager = {
      paint: vi.fn(),
      paintReadAloudMark: vi.fn(),
      captureHighlight: vi.fn(() => ({
        status: 'captured',
        pageNumber: 3,
        rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
        selectedText: 'captured text',
      })),
      captureSelectionText: vi.fn(() => null),
      captureNoteLocation: vi.fn(() => null),
      quoteRects: vi.fn(() => [{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }]),
      hitTest: vi.fn(() => []),
    };
    booksService = { updateProgress: vi.fn(() => of(null)) };
    notesService = {
      list: vi.fn(() => of([])),
      create: vi.fn(() => of({ id: 'created-1' })),
      setLocation: vi.fn(() => of({ id: 'q-1', cfiRange: JSON.stringify({ pageNumber: 4, rects: [] }) })),
    };

    await TestBed.configureTestingModule({
      imports: [PdfReader],
      providers: [
        { provide: NotesService, useValue: notesService },
        { provide: BooksService, useValue: booksService },
        { provide: NgxExtendedPdfViewerService, useValue: pdfSearch },
        { provide: PdfAnnotationManager, useValue: annotationManager },
        ReaderLookupSession,
      ],
    })
      .overrideComponent(PdfReader, {
        remove: { imports: [NgxExtendedPdfViewerModule] },
        add: { imports: PDF_READER_TEST_IMPORTS },
      })
      .compileComponents();

    themeService = TestBed.inject(ThemeService);
    themeService.setChoice('dark');
  });

  afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    themeService.setChoice('light');
  });

  function setup(bookId = 'book-1') {
    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', bookId);
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  it('resets all per-book state and reloads zoom/scroll/inversion when bookId changes', () => {
    localStorage.setItem('nostos.pdf-zoom.book-1', JSON.stringify(160));
    localStorage.setItem('nostos.pdf-scroll.book-1', 'page');
    localStorage.setItem('nostos.pdf-invert.book-1', 'false');

    localStorage.setItem('nostos.pdf-zoom.book-2', JSON.stringify('page-fit'));
    localStorage.setItem('nostos.pdf-scroll.book-2', 'scroll');
    localStorage.setItem('nostos.pdf-invert.book-2', 'true');

    const component = setup('book-1') as any;
    expect(component.zoomLevel()).toBe(160);
    expect(component.scrollMode()).toBe(ScrollModeType.page);
    expect(component.pageInverted()).toBe(false);

    // Populate transient state for book-1.
    fixture.componentRef.setInput('notes', [
      {
        id: 'n-1',
        bookId: 'book-1',
        content: 'margin',
        createdAt: '2026-01-01T00:00:00Z',
        cfiRange: JSON.stringify({ pageNumber: 2, rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }] }),
      },
      {
        id: 'q-1',
        bookId: 'book-1',
        content: '',
        createdAt: '2026-01-01T00:00:00Z',
        selectedText: 'quoted words',
        captureSource: 'text',
        sourceAnchorKind: 'pdf_page',
        sourceAnchorValue: '4',
        cfiRange: JSON.stringify({ pageNumber: 4, yPercent: 0, rects: [] }),
      },
    ]);
    fixture.detectChanges();

    component.onPagesLoaded({ pagesCount: 50 } as any);
    component.goTo(12);
    component.rotateClockwise();
    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    component.initialLoadComplete = true;

    expect(component.savedHighlights.length).toBe(2);
    expect(component.notesSeen.size).toBe(2);
    expect(component.quotesByPage.size).toBe(1);
    expect(component.pendingHighlight).not.toBeNull();
    expect(component.currentPage).toBe(12);
    expect(component.totalPages).toBe(50);
    expect(component.rotation()).toBe(90);

    // Switch bookId to book-2.
    fixture.componentRef.setInput('bookId', 'book-2');
    fixture.detectChanges();

    expect(component.initialLoadComplete).toBe(false);
    expect(component.notesSeen.size).toBe(0);
    expect(component.savedHighlights).toEqual([]);
    expect(component.pendingHighlight).toBeNull();
    expect(component.quotesByPage.size).toBe(0);
    expect(component.currentPage).toBe(1);
    expect(component.totalPages).toBe(0);
    expect(component.rotation()).toBe(0);
    expect(component.toc()).toEqual([]);
    expect(component.progress()).toEqual({ label: '', percentage: 0 });
    expect(component.textCapability()).toBe('unknown');
    expect(component.searchAvailable()).toBe(false);

    // Per-book preferences reloaded for book-2.
    expect(component.zoomLevel()).toBe('page-fit');
    expect(component.scrollMode()).toBe(ScrollModeType.vertical);
    expect(component.pageInverted()).toBe(true);

    // Switching to book-3 with no saved settings resets preferences to defaults,
    // rather than leaking book-2's values.
    fixture.componentRef.setInput('bookId', 'book-3');
    fixture.detectChanges();
    expect(component.zoomLevel()).toBe('page-width');
    expect(component.scrollMode()).toBe(ScrollModeType.vertical);
    expect(component.pageInverted()).toBe(true);
  });

  it('updates bound viewer [page] under OnPush when currentPage changes', () => {
    const component = setup('book-1');
    const viewer = fixture.debugElement.query(By.directive(PdfViewerStub))
      .componentInstance as PdfViewerStub;

    component.onPagesLoaded({ pagesCount: 30 } as any);
    component.goTo(7);
    fixture.detectChanges();
    expect(viewer.page()).toBe(7);

    fixture.componentRef.setInput('bookId', 'book-2');
    fixture.detectChanges();
    expect(viewer.page()).toBe(1);
  });

  it('cancels all active timers and debounced progress updates on bookId change', async () => {
    vi.useFakeTimers();
    const component = setup('book-1') as any;
    const dismissed = vi.fn();
    const captured = vi.fn();
    component.selectionDismissed.subscribe(dismissed);
    component.selectionCaptured.subscribe(captured);

    // Prepare host DOM for scrollToWithinPage.
    const viewerContainer = document.createElement('div');
    viewerContainer.id = 'viewerContainer';
    viewerContainer.scrollTo = vi.fn();
    const pageEl = document.createElement('div');
    pageEl.className = 'page';
    pageEl.setAttribute('data-page-number', '5');
    viewerContainer.appendChild(pageEl);
    fixture.nativeElement.appendChild(viewerContainer);

    // Start multiple deferred timers on book-1.
    component.onPagesLoaded({ pagesCount: 25 } as any); // schedules 500ms initialLoadComplete
    component.initialLoadComplete = true;
    component.updateProgressState(5); // schedules 1000ms debounced progress update
    component.goTo(JSON.stringify({ pageNumber: 5, yPercent: 0.4 })); // schedules 140ms scrollToWithinPage
    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    captured.mockClear();
    annotationManager.captureHighlight.mockReturnValue({
      status: 'captured',
      pageNumber: 3,
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
      selectedText: 'updated touch selection',
    });
    component.onSurfaceClick({ clientX: 10, clientY: 10, target: null, currentTarget: null } as unknown as MouseEvent); // schedules 0ms selectionDismissed
    component.onSurfacePointerDown({ pointerType: 'touch' } as PointerEvent);
    component.onNativeSelectionChange(); // schedules 300ms touchSelection
    component.highlightSourcePassage('one two three four five six'); // schedules 500ms sourceHighlight poll
    component.readAloudBridge.goToPage(6); // schedules 400ms readAloudMoves decrement

    expect(component.timers.hasPending()).toBe(true);
    pdfSearch.find.mockClear();

    // Switch bookId before any timer fires.
    fixture.componentRef.setInput('bookId', 'book-2');
    fixture.detectChanges();

    expect(component.timers.hasPending()).toBe(false);

    await vi.advanceTimersByTimeAsync(2000);

    expect(component.initialLoadComplete).toBe(false);
    expect(booksService.updateProgress).not.toHaveBeenCalled();
    expect(viewerContainer.scrollTo).not.toHaveBeenCalled();
    expect(dismissed).not.toHaveBeenCalled();
    expect(captured).not.toHaveBeenCalled();
    expect(pdfSearch.find).not.toHaveBeenCalled();
  });

  it('cancels all active timers and read-aloud polling on ngOnDestroy', async () => {
    vi.useFakeTimers();
    const component = setup('book-1') as any;
    const dismissed = vi.fn();
    component.selectionDismissed.subscribe(dismissed);

    component.onPagesLoaded({ pagesCount: 15 } as any);
    component.onSurfaceMouseUp({ button: 0 } as MouseEvent);
    component.onSurfaceClick({ clientX: 10, clientY: 10, target: null, currentTarget: null } as unknown as MouseEvent);
    component.highlightSourcePassage('one two three four five six');
    component.goTo(JSON.stringify({ pageNumber: 3, yPercent: 0.5 }));
    component.readAloudBridge.goToPage(4);

    expect(component.timers.hasPending()).toBe(true);
    pdfSearch.find.mockClear();

    fixture.destroy();
    await vi.advanceTimersByTimeAsync(2000);

    expect(component.timers.hasPending()).toBe(false);
    expect(dismissed).not.toHaveBeenCalled();
    expect(pdfSearch.find).not.toHaveBeenCalled();
  });

  it('scopes textLayer and viewerContainer DOM queries to the component host', () => {
    vi.useFakeTimers();
    const component = setup('book-1') as any;

    // Create decoy elements in document.body outside this component's host.
    const decoyContainer = document.createElement('div');
    decoyContainer.id = 'viewerContainer';
    decoyContainer.scrollTo = vi.fn();
    const decoyPage = document.createElement('div');
    decoyPage.className = 'page';
    decoyPage.setAttribute('data-page-number', '3');
    const decoyLayer = document.createElement('div');
    decoyLayer.className = 'textLayer';
    decoyLayer.textContent = 'decoy text';
    decoyPage.appendChild(decoyLayer);
    decoyContainer.appendChild(decoyPage);
    document.body.appendChild(decoyContainer);

    // Create host-local viewerContainer and page/textLayer.
    const hostContainer = document.createElement('div');
    hostContainer.id = 'viewerContainer';
    hostContainer.scrollTo = vi.fn();
    Object.defineProperty(hostContainer, 'clientHeight', { configurable: true, value: 600 });
    hostContainer.getBoundingClientRect = () =>
      ({ top: 0, bottom: 600, left: 0, right: 400, width: 400, height: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const hostPage = document.createElement('div');
    hostPage.className = 'page';
    hostPage.setAttribute('data-page-number', '3');
    hostPage.getBoundingClientRect = () =>
      ({ top: 100, bottom: 900, left: 0, right: 400, width: 400, height: 800, x: 0, y: 100, toJSON() {} }) as DOMRect;
    const hostLayer = document.createElement('div');
    hostLayer.className = 'textLayer';
    hostLayer.textContent = 'host text';
    hostPage.appendChild(hostLayer);
    hostContainer.appendChild(hostPage);
    fixture.nativeElement.appendChild(hostContainer);

    try {
      // 1. repaintPage paints hostLayer, never decoyLayer.
      component.savedHighlights = [
        { id: 'h-1', pageNumber: 3, rects: [{ left: 0.1, top: 0.1, width: 0.2, height: 0.02 }] },
      ];
      component.repaintPage(3);
      expect(annotationManager.paint).toHaveBeenCalledWith(
        hostLayer,
        expect.any(Array),
        expect.any(String),
      );
      expect(annotationManager.paint).not.toHaveBeenCalledWith(
        decoyLayer,
        expect.any(Array),
        expect.any(String),
      );

      // 2. scrollToWithinPage scrolls hostContainer, never decoyContainer.
      component.totalPages = 10;
      component.goTo(JSON.stringify({ pageNumber: 3, yPercent: 0.5 }));
      vi.advanceTimersByTime(150);
      expect(hostContainer.scrollTo).toHaveBeenCalled();
      expect(decoyContainer.scrollTo).not.toHaveBeenCalled();

      // 3. read-aloud mark painting targets hostLayer, never decoyLayer.
      component.readAloudBridge.showMark(3, [{ left: 0.1, top: 0.2, width: 0.3, height: 0.03 }]);
      expect(annotationManager.paintReadAloudMark).toHaveBeenCalledWith(
        hostLayer,
        [{ left: 0.1, top: 0.2, width: 0.3, height: 0.03 }],
      );
      expect(annotationManager.paintReadAloudMark).not.toHaveBeenCalledWith(
        decoyLayer,
        expect.any(Array),
      );

      // 4. waitForQuotes queries hostLayer, never decoyLayer.
      fixture.componentRef.setInput('notes', [
        {
          id: 'q-host',
          bookId: 'book-1',
          content: '',
          createdAt: '2026-01-01T00:00:00Z',
          selectedText: 'host text',
          captureSource: 'text',
          sourceAnchorKind: 'pdf_page',
          sourceAnchorValue: '3',
          cfiRange: JSON.stringify({ pageNumber: 3, yPercent: 0, rects: [] }),
        },
      ]);
      fixture.detectChanges();
      expect(annotationManager.quoteRects).toHaveBeenCalledWith(hostLayer, 'host text');
      expect(annotationManager.quoteRects).not.toHaveBeenCalledWith(decoyLayer, expect.any(String));
    } finally {
      decoyContainer.remove();
      hostContainer.remove();
    }
  });

  it('records an internal PDF link click to an adjacent page as a jump and clears flags on resetForBook', () => {
    const session = TestBed.inject(ReaderLookupSession);
    session.initializeForBook({
      bookId: 'book-1',
      format: 'pdf',
      location: JSON.stringify({ pageNumber: 5, yPercent: 0, rects: [] }),
      percent: 50,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: true,
      intent: 'lookup',
    });
    const recordSpy = vi.spyOn(session, 'recordPageTurnDuringLookup');

    fixture = TestBed.createComponent(PdfReader);
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();

    const component = fixture.componentInstance as unknown as {
      totalPages: number;
      currentPage: number;
      initialLoadComplete: boolean;
      saveConfirmedLanding: boolean;
      pendingSearchJump: boolean;
      pendingInternalLinkJump: boolean;
      onPageChange(page: number): void;
      resetForBook(): void;
    };
    component.totalPages = 10;
    component.currentPage = 4;
    component.initialLoadComplete = true;

    const layer = document.createElement('div');
    layer.className = 'annotationLayer';
    const anchor = document.createElement('a');
    anchor.className = 'internalLink';
    anchor.setAttribute('href', '#page=5');
    layer.appendChild(anchor);
    fixture.nativeElement.appendChild(layer);

    try {
      anchor.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      component.onPageChange(5);
      expect(recordSpy).toHaveBeenCalledWith('jump', expect.any(String), 50, true);
      expect(session.active()).toBe(true);

      // Book change resets all pending landing/search/link flags.
      component.saveConfirmedLanding = true;
      component.pendingSearchJump = true;
      component.pendingInternalLinkJump = true;
      component.resetForBook();
      expect(component.saveConfirmedLanding).toBe(false);
      expect(component.pendingSearchJump).toBe(false);
      expect(component.pendingInternalLinkJump).toBe(false);
    } finally {
      layer.remove();
    }
  });
});

