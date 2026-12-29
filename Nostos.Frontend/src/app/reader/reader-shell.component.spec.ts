import { HttpErrorResponse } from '@angular/common/http';
import { ComponentFixture, DeferBlockBehavior, DeferBlockState, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Component, Injector, input, output, signal } from '@angular/core';
import {
  ActivatedRoute,
  convertToParamMap,
  ParamMap,
  provideRouter,
  Router,
} from '@angular/router';
import { Location } from '@angular/common';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';

// vitest resolves node:fs at runtime. Used only for static source guards (the shell stylesheet).
import { readFileSync } from 'node:fs';

/** Read one of this component's own source files for a static guard. */
const readSource = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf-8');

import { PROGRESS_SCOPE_KEY, ReaderShell, selectionPreview } from './reader-shell.component';
import { ReaderTimers } from './reader-timers';
import { ReaderNotesPanel } from './reader-notes-panel.component';
import { ToastService } from '../core/services/toast.service';
import {
  DEFAULT_HIGHLIGHT_COLOUR,
  HighlightColour,
} from './highlight-colours';
import { AudioReader } from './audio-reader/audio-reader.component';
import {
  AUDIO_PLAYER_FACTORY,
  PlaylistCallbacks,
  PlaylistTrack,
} from '../core/media/track-playlist-player';
import { PdfReader } from './pdf-reader/pdf-reader.component';
import { EpubReader } from './epub-reader/epub-reader.component';
import { NoteItemComponent } from '../ui/note-item/note-item.component';
import { BrainStateService } from '../brain/brain-state.service';
import { BrainTopicSuggestionsService } from '../brain/brain-topic-suggestions.service';
import { AlignmentService } from '../core/services/alignment.service';
import { EditionPlaceKeeper, rememberSwitched } from './switch-edition/edition-place-keeper';
import { BooksService } from '../core/services/books.service';
import { FinishEditionsService } from '../core/services/finish-editions.service';
import { NotesService } from '../core/services/notes.service';
import { TopicsService } from '../core/services/topics.service';
import { TopicAutocompleteService } from '../ui/topic-autocomplete-panel/topic-autocomplete.service';
import { Book } from '../core/dtos/book.dtos';
import { Note } from '../core/dtos/note.dtos';
import { ThemeService, THEME_STORAGE_KEY } from '../core/services/theme.service';
import { AssistantService } from '../ui/assistant/assistant.service';
import { AssistantContextService } from '../ui/assistant/assistant-context.service';
import { AssistantLauncherService } from '../ui/assistant/assistant-launcher.service';

// The AudioReader is kept real so this spec guards the reader page's total
// GET /api/books/{id} count; its player is faked to avoid real media loading.
const FAKE_PLAYER = {
  provide: AUDIO_PLAYER_FACTORY,
  useValue: (_tracks: PlaylistTrack[], config: PlaylistCallbacks) => ({
    config,
    unload: vi.fn(),
    seek: vi.fn(() => 0),
    playing: vi.fn(() => false),
    duration: vi.fn(() => 7200),
    play: vi.fn(),
    pause: vi.fn(),
    rate: vi.fn(),
  }),
};

// Stand-ins for the other reader children (epub.js / pdf.js are heavy and
// irrelevant to the audiobook single-fetch regression). They declare the exact
// inputs/outputs the shell template binds, so template compilation is real.
@Component({ selector: 'app-pdf-reader', standalone: true, template: '' })
class PdfReaderStub {
  bookId = input.required<string>();
  initialLocation = input<string | null>(null);
  language = input<string | null>(null);
  highlightColour = input<HighlightColour>(DEFAULT_HIGHLIGHT_COLOUR);
  notes = input<Note[] | null>(null);
  noteCreated = output<Note>();
  selectionCaptured = output<unknown>();
  selectionAnchored = output<unknown>();
  selectionDismissed = output<void>();
  commitFailed = output<unknown>();
  surfaceInteracted = output<void>();
  highlightActivated = output<unknown>();
  recolourHighlight = vi.fn();
  textCapability = signal<'unknown' | 'available' | 'unavailable'>('available');
  searchAvailable = signal(true);
  searchState = signal({ status: 'idle' as const, current: 0, total: 0 });
  search = vi.fn();
  nextSearchResult = vi.fn();
  previousSearchResult = vi.fn();
  clearSearch = vi.fn();
  /**
   * The IReader surface the shell needs to render the pager for a PDF. Without
   * these the shell's `activeReader()?.progress()` path could not be exercised by
   * a spec at all.
   */
  toc = signal<unknown[]>([]);
  progress = signal<{
    label?: string;
    pageNumber?: number;
    pageCount?: number;
    pageLabel?: string | null;
    percentage: number;
    chapterPercentage?: number | null;
    chapterLabel?: string | null;
  }>({ label: '', percentage: 0 });
  currentLocationTarget = signal<unknown>(null);
  goTo = vi.fn();
  /** Reads a required input, which throws if the shell calls before binding. */
  goToSource = vi.fn((_target?: unknown) => {
    this.bookId();
    return Promise.resolve();
  });
  next = vi.fn();
  previous = vi.fn();
  commitHighlight = vi.fn();
  discardHighlight = vi.fn();
  progressSaved = output<{ location: string; percentage: number }>();
  inReaderJumpRequested = output<void>();
  lookupEndedAutomatically = output<void>();
  getCurrentLocation = vi.fn((): string | null => null);
  getCurrentProgressPercent = vi.fn(() => this.progress().percentage);
  flushPendingProgress = vi.fn();
  cancelPendingProgress = vi.fn();
  saveCurrentPlaceNow = vi.fn(
    (_options?: { reopen?: boolean }): { location: string; percentage: number } | null => null,
  );
  returnToSavedPlace = vi.fn((_location: string): void => undefined);
  matchesSavedLocation = vi.fn((_location: string): boolean => false);
  readAlongSync = {
    userMoved: signal(0),
    cueAtVisiblePage: vi.fn(() => null),
    presentCue: vi.fn(() => Promise.resolve()),
    setActive: vi.fn(),
    end: vi.fn(),
  };
}

@Component({ selector: 'app-epub-reader', standalone: true, template: '' })
class EpubReaderStub {
  bookId = input.required<string>();
  // The shell passes the loaded Book down so the reader can restore the saved
  // position without a second GET (issue #225 §1.2).
  book = input<unknown>(null);
  highlightColour = input<HighlightColour>(DEFAULT_HIGHLIGHT_COLOUR);
  notes = input<Note[] | null>(null);
  noteCreated = output<Note>();
  selectionCaptured = output<unknown>();
  selectionAnchored = output<unknown>();
  selectionDismissed = output<void>();
  commitFailed = output<unknown>();
  exitRequested = output<void>();
  searchRequested = output<void>();
  surfaceInteracted = output<void>();
  highlightActivated = output<unknown>();
  recolourHighlight = vi.fn();
  removeHighlight = vi.fn();
  loading = signal(false);
  searchAvailable = signal(true);
  searchState = signal({ status: 'idle' as const, current: 0, total: 0 });
  search = vi.fn();
  nextSearchResult = vi.fn();
  previousSearchResult = vi.fn();
  clearSearch = vi.fn();
  commitHighlight = vi.fn();
  discardHighlight = vi.fn();
  // Typography surface the shell panel binds (mirrors EpubReader).
  typography = signal({ fontFamily: 'libron', lineHeight: 1.6, margin: 'normal' });
  fontOptions = [
    { value: 'libron', label: 'Libron' },
    { value: 'publisher', label: 'Publisher' },
    { value: 'sans', label: 'Sans' },
    { value: 'mono', label: 'Mono' },
  ];
  lineOptions = [1.4, 1.6];
  marginOptions = [{ value: 'normal', label: 'Normal' }];
  // Text size: the toolbar's two steps moved into the Aa panel, so the shell now
  // binds the reader's size signal and zoom methods directly.
  fontSizePercent = signal(100);
  zoomIn = vi.fn();
  zoomOut = vi.fn();
  setTypography = vi.fn();
  resetTypography = vi.fn();
  next = vi.fn();
  previous = vi.fn();
  goTo = vi.fn();
  // IReader surface the shell reads once the reader is active.
  toc = signal<unknown[]>([]);
  progress = signal<{
    label: string;
    percentage: number;
    chapterPercentage?: number | null;
    chapterLabel?: string | null;
  }>({ label: '', percentage: 0 });
  currentLocationTarget = signal<unknown>(null);
  goToSource = vi.fn(() => Promise.resolve());
  progressSaved = output<{ location: string; percentage: number }>();
  inReaderJumpRequested = output<void>();
  lookupEndedAutomatically = output<void>();
  getCurrentLocation = vi.fn((): string | null => null);
  getCurrentProgressPercent = vi.fn(() => this.progress().percentage);
  flushPendingProgress = vi.fn();
  cancelPendingProgress = vi.fn();
  saveCurrentPlaceNow = vi.fn(
    (_options?: { reopen?: boolean }): { location: string; percentage: number } | null => null,
  );
  returnToSavedPlace = vi.fn((_location: string): void => undefined);
  matchesSavedLocation = vi.fn((_location: string): boolean => false);
  readAlongSync = {
    userMoved: signal(0),
    cueAtVisiblePage: vi.fn(() => null),
    presentCue: vi.fn(() => Promise.resolve()),
    setActive: vi.fn(),
    end: vi.fn(),
  };
  readAloud = {
    language: () => 'en',
    begin: vi.fn(() => Promise.resolve({ text: 'Call me Ishmael.' })),
    step: vi.fn(() => Promise.resolve({ text: 'Some years ago.' })),
    upcoming: vi.fn(() => []),
    end: vi.fn(),
    userMoved: signal(0),
  };
}


@Component({
  selector: 'app-note-item',
  standalone: true,
  template: '',
  host: { '[attr.data-note-id]': 'note()?.id' },
})
class NoteItemStub {
  note = input<{ id: string } | null>(null);
  topics = input<unknown>(null);
  topicMap = input<unknown>(null);
  showBook = input(true);
  showFormat = input(false);
  readOnly = input(false);
  showMoreFromBook = input(true);
  canSelect = input(true);
  inBook = input(false);
  audioTime = input<number | null>(null);
  passageViewerOptions = input<unknown>(null);
  busy = input(false);
  suggestions = input<unknown>(null);
  suggestionState = input<unknown>(null);
  topicAdded = output<string>();
  topicRemoved = output<string>();
  pickerOpened = output<void>();
  pickerClosed = output<void>();
  edited = output<unknown>();
  keepWithWriting = output<void>();
  deleteRequested = output<void>();
  restored = output<unknown>();
  jumpRequested = output<void>();
  repinRequested = output<void>();
}

/** The Brain's shared topics, as the notes panel reads them. */
function brainStateStub() {
  return {
    topics: signal([]),
    lookup: signal(new Map()),
    ensureLoaded: vi.fn(),
    ensureTopicsLoaded: vi.fn(),
    refresh: vi.fn(),
  };
}

const suggestionsStub = {
  request: vi.fn(),
  closeFor: vi.fn(),
  namesFor: () => [],
  stateFor: () => 'off',
};

const audiobook = {
  id: 'book-1',
  title: 'The Iliad',
  subtitle: null,
  author: 'Homer',
  editor: null,
  translator: null,
  narrator: null,
  description: null,
  type: 'audiobook',
  edition: null,
  asin: null,
  duration: null,
  isbn: null,
  publisher: null,
  placeOfPublication: null,
  publishedDate: null,
  pageCount: null,
  language: null,
  categories: null,
  series: null,
  volumeNumber: null,
  createdAt: '2026-01-01T00:00:00Z',
  hasFile: true,
  fileName: 'iliad.m4b',
  coverUrl: null,
  collectionIds: [],
  lastLocation: '3721.5',
  progressPercent: 10,
  lastReadAt: null,
  rating: 0,
  isFavorite: false,
  personalReview: null,
  finishedAt: null,
  chapters: [{ title: 'Book One', startTime: 0 }],
} as Book;

const booksGetSpy = vi.fn();
let routeQueryParamMap$: BehaviorSubject<ParamMap>;
let routeParamMap$: BehaviorSubject<ParamMap>;

// jsdom's matchMedia has a fixed 1024x768 screen; the shell registers a
// change listener, so declare the query state the spec needs.
function mockMatchMedia() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

// Each format is a @defer block, so a reader mounts a turn after its book loads.
async function mountReader(fixture: ComponentFixture<ReaderShell>): Promise<void> {
  fixture.detectChanges();
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  fixture.detectChanges();
}

// Builds a fresh TestBed module with the heavy reader children stubbed out.
// Called per-test so each spec starts from a clean state.
async function configureReaderShell(
  queryParams: Record<string, string | number> = {},
  routeBookId = 'book-1',
  deferBlockBehavior = DeferBlockBehavior.Playthrough,
): Promise<ComponentFixture<ReaderShell>> {
  const initialQueryParamMap = convertToParamMap(queryParams);
  const initialParamMap = convertToParamMap({ id: routeBookId });
  routeQueryParamMap$ = new BehaviorSubject<ParamMap>(initialQueryParamMap);
  routeParamMap$ = new BehaviorSubject<ParamMap>(initialParamMap);

  TestBed.overrideComponent(ReaderShell, {
    remove: {
      imports: [PdfReader, EpubReader],
      providers: [BrainTopicSuggestionsService],
    },
    add: {
      imports: [PdfReaderStub, EpubReaderStub],
      providers: [{ provide: BrainTopicSuggestionsService, useValue: suggestionsStub }],
    },
  });
  // The notes drawer is its own component now (#1607); its rows are painted by
  // the same stub the shell spec has always used.
  TestBed.overrideComponent(ReaderNotesPanel, {
    remove: { imports: [NoteItemComponent] },
    add: { imports: [NoteItemStub] },
  });

  await TestBed.configureTestingModule({
    imports: [ReaderShell],
    deferBlockBehavior,
    providers: [
      FAKE_PLAYER,
      provideRouter([]),
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: {
            paramMap: initialParamMap,
            queryParamMap: initialQueryParamMap,
          },
          paramMap: routeParamMap$.asObservable(),
          queryParamMap: routeQueryParamMap$.asObservable(),
        },
      },
      {
        provide: BooksService,
        useValue: { get: booksGetSpy, updateProgress: vi.fn(() => of(null)), resetProgress: vi.fn(() => of(null)) },
      },
      {
        provide: NotesService,
        useValue: {
          list: vi.fn(() => of([])),
          browse: vi.fn(() => of({ items: [], totalCount: 0 })),
          get: vi.fn(() => of({ id: '', topicNames: [] })),
          create: vi.fn(),
          update: vi.fn(),
          delete: vi.fn(),
          repin: vi.fn(),
        },
      },
      { provide: TopicsService, useValue: { list: vi.fn(() => of([])) } },
      { provide: BrainStateService, useFactory: brainStateStub },
      { provide: TopicAutocompleteService, useValue: { setTopics: vi.fn() } },
      {
        provide: AssistantService,
        useValue: {
          requestSurfaceOpen: vi.fn(),
          isOpen: vi.fn(() => false),
          surfaceAvailable: vi.fn(() => true),
          capturedNoteId: signal<string | null>(null),
        },
      },
    ],
  }).compileComponents();

  return TestBed.createComponent(ReaderShell);
}

// The chunk of a format can land long after `ready` (#1320): a phone on a poor
// connection takes seconds over the PDF viewer. Manual defer blocks hold the
// reader back so each spec calls the shell first and lets the reader in after.
describe('ReaderShell before the format chunk arrives (#1320)', () => {
  const pdfBook = { ...audiobook, id: 'book-1', fileName: 'book.pdf' } as Book;
  const epubBook = { ...audiobook, id: 'book-1', fileName: 'book.epub' } as Book;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
    vi.useFakeTimers();
  });

  afterEach(() => vi.useRealTimers());

  async function openHeldBack(book: Book, params: Record<string, string | number> = {}) {
    booksGetSpy.mockReturnValue(of(book));
    vi.useRealTimers();
    const fixture = await configureReaderShell(params, 'book-1', DeferBlockBehavior.Manual);
    vi.useFakeTimers();
    fixture.detectChanges();
    vi.advanceTimersByTime(5000);
    fixture.detectChanges();
    expect(fixture.componentInstance.ready()).toBe(true);
    expect(fixture.componentInstance.activeReader()).toBeNull();
    return fixture;
  }

  async function letReaderIn(fixture: ComponentFixture<ReaderShell>, state = DeferBlockState.Complete) {
    const [block] = await fixture.getDeferBlocks();
    await block.render(state);
    fixture.detectChanges();
    TestBed.tick();
    fixture.detectChanges();
  }

  it('holds the opening spinner in the reader\'s place', async () => {
    const fixture = await openHeldBack(pdfBook);
    expect(fixture.nativeElement.querySelector('nostos-loading-indicator.reader-loading')).not.toBeNull();
    expect(fixture.debugElement.query(By.directive(PdfReaderStub))).toBeNull();
  });

  it('keeps a PDF source link for a reader that mounts seconds later, once its inputs are bound', async () => {
    const fixture = await openHeldBack(pdfBook, { sourcePage: 9 });

    await letReaderIn(fixture);

    const stub = fixture.debugElement.query(By.directive(PdfReaderStub)).componentInstance as PdfReaderStub;
    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenCalledWith(expect.objectContaining({ type: 'pdf', pdfPage: 9 }));
    expect(fixture.componentInstance.activeReader()).toBe(stub as unknown);
  });

  it('keeps an EPUB source link for a reader that mounts seconds later', async () => {
    const fixture = await openHeldBack(epubBook, { sourceCfi: 'epubcfi(/6/8!/4/2)' });

    await letReaderIn(fixture);

    const stub = fixture.debugElement.query(By.directive(EpubReaderStub)).componentInstance as EpubReaderStub;
    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenCalledWith(expect.objectContaining({ epubCfi: 'epubcfi(/6/8!/4/2)' }));
  });

  it('keeps an audio timestamp for a player that mounts seconds later', async () => {
    const fixture = await openHeldBack(audiobook, { sourceTime: 53 });
    const goToSource = vi.spyOn(AudioReader.prototype, 'goToSource');

    await letReaderIn(fixture);

    expect(goToSource).toHaveBeenCalledWith({ type: 'audio', audioTime: 53 });
    goToSource.mockRestore();
  });

  it('jumps to a note named by a link once both the notes and the late reader are in', async () => {
    const note = { id: 'note-1', cfiRange: 'epubcfi(/6/8!/4/2)', createdAt: '2026-01-01T00:00:00Z' } as Note;
    const fixture = await openHeldBack(epubBook, { sourceNote: 'NOTE-1' });

    fixture.componentInstance.dbNotes.set([note]);
    await letReaderIn(fixture);

    const stub = fixture.debugElement.query(By.directive(EpubReaderStub)).componentInstance as EpubReaderStub;
    expect(stub.goToSource).toHaveBeenCalledWith({ type: 'epub', epubCfi: note.cfiRange });
  });

  it('starts a re-pin for a stale note named by a link', async () => {
    const note = { id: 'note-1', anchorNeedsRepin: true, createdAt: '2026-01-01T00:00:00Z' } as Note;
    const fixture = await openHeldBack(epubBook, { sourceNote: 'note-1' });

    fixture.componentInstance.dbNotes.set([note]);
    await letReaderIn(fixture);

    expect(fixture.componentInstance.repinNote()).toEqual(note);
  });

  it('fills an open view panel when the EPUB reader arrives', async () => {
    const fixture = await openHeldBack(epubBook);
    fixture.componentInstance.toggleTypo();
    fixture.detectChanges();
    const typefaces = () =>
      document.querySelectorAll('[data-testid="typo-panel"] [aria-labelledby="typo-typeface"] .seg-opt').length;
    expect(typefaces()).toBe(0);

    await letReaderIn(fixture);

    expect(typefaces()).toBe(4);
    fixture.componentInstance.closeTypo();
  });

  it('offers search and the page tools from the reader once it arrives, not before', async () => {
    const fixture = await openHeldBack(pdfBook);
    expect(fixture.componentInstance.canSearch()).toBe(false);
    fixture.componentInstance.nextPage();
    fixture.componentInstance.onSearchInput({ target: { value: 'x' } } as unknown as Event);
    vi.advanceTimersByTime(200);

    await letReaderIn(fixture);

    const stub = fixture.debugElement.query(By.directive(PdfReaderStub)).componentInstance as PdfReaderStub;
    expect(fixture.componentInstance.canSearch()).toBe(true);
    expect(stub.next).not.toHaveBeenCalled();
    fixture.componentInstance.nextPage();
    expect(stub.next).toHaveBeenCalledTimes(1);
  });

  it('attaches read aloud to the reader that arrives late', async () => {
    const fixture = await openHeldBack(pdfBook);
    const attach = vi.spyOn(fixture.componentInstance.readAloud, 'attach').mockImplementation(() => undefined);
    const source = { language: () => 'en' };
    const stubbed = PdfReaderStub.prototype as unknown as { readAloud?: unknown };
    stubbed.readAloud = source;

    try {
      await letReaderIn(fixture);
      expect(attach).toHaveBeenLastCalledWith(source);
    } finally {
      delete stubbed.readAloud;
    }
  });

  it('says so when the chunk cannot be loaded, instead of a spinner for ever', async () => {
    const fixture = await openHeldBack(epubBook);

    await letReaderIn(fixture, DeferBlockState.Error);

    expect(fixture.nativeElement.querySelector('nostos-loading-indicator.reader-loading')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="reader-load-error"]').textContent).toContain(
      'The reader did not load',
    );
  });
});

describe('ReaderShell Studio return origin (#510/#511)', () => {
  beforeEach(() => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
    window.history.replaceState({}, '', window.location.href);
  });

  afterEach(() => {
    window.history.replaceState({}, '', window.location.href);
  });

  it('keeps the existing explicit Book Detail destination without a Studio marker', async () => {
    const fixture = await configureReaderShell();
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const back = vi.spyOn(location, 'back');

    fixture.detectChanges();
    fixture.componentInstance.goBack();

    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/library', 'book-1'], { replaceUrl: true });
    fixture.destroy();
  });

  it('returns to Home when Home opened the reader', async () => {
    window.history.replaceState(
      {
        navigationId: 18,
        nostosReaderReturnOrigin: { version: 1, kind: 'home' },
      },
      '',
      window.location.href,
    );

    const fixture = await configureReaderShell();
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const back = vi.spyOn(location, 'back');

    fixture.detectChanges();
    fixture.componentInstance.goBack();

    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/home'], { replaceUrl: true });
    fixture.destroy();
  });

  it('uses history back only for the explicit namespaced Studio origin', async () => {
    window.history.replaceState(
      {
        navigationId: 17,
        nostosReaderReturnOrigin: { version: 1, kind: 'studio', writingId: 'writing-a' },
      },
      '',
      window.location.href,
    );

    const fixture = await configureReaderShell({ sourcePage: 42 });
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const back = vi.spyOn(location, 'back');

    fixture.detectChanges();
    fixture.componentInstance.goBack();

    expect(back).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it.each([
    [{ sourcePage: 42 }, 'sourcePage'],
    [{ sourceCfi: 'epubcfi(/6/2)' }, 'sourceCfi'],
  ])('never infers Studio origin from %s', async (queryParams, _label) => {
    const fixture = await configureReaderShell(queryParams as Record<string, string | number>);
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const back = vi.spyOn(location, 'back');

    fixture.detectChanges();
    fixture.componentInstance.goBack();

    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/library', 'book-1'], { replaceUrl: true });
    fixture.destroy();
  });

  it('ignores unrelated navigation state', async () => {
    window.history.replaceState({ someOtherFeature: { kind: 'studio' } }, '', window.location.href);
    const fixture = await configureReaderShell();
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const back = vi.spyOn(location, 'back');

    fixture.detectChanges();
    fixture.componentInstance.goBack();

    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/library', 'book-1'], { replaceUrl: true });
    fixture.destroy();
  });
});

describe('ReaderShell grounded book-text source navigation', () => {
  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  it('passes a verified audio timestamp to the audio reader', async () => {
    booksGetSpy.mockReturnValue(of(audiobook));
    const fixture = await configureReaderShell({ sourceTime: 53 });
    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    const reader = fixture.debugElement.query(By.directive(AudioReader)).componentInstance as AudioReader;

    await new Promise((resolve) => setTimeout(resolve, 130));
    (reader.player as any)?.config?.onload?.();
    fixture.detectChanges();

    expect(reader.currentTime()).toBe(53);
    expect(reader.player?.seek).toHaveBeenCalledWith(53);
    fixture.destroy();
  });

  it('passes a grounded PDF physical page and logical label to the PDF reader', async () => {
    const pdfBook = { ...audiobook, id: 'book-1', type: 'ebook', fileName: 'source.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));

    const fixture = await configureReaderShell({
      sourcePage: 9,
      sourcePageLabel: '7',
    });
    fixture.detectChanges();
    fixture.detectChanges();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenCalledWith({
      type: 'pdf',
      pdfPage: 9,
      pdfPageLabel: '7',
    });

    fixture.destroy();
  });

  it('re-navigates an already-mounted PDF when the grounded target changes', async () => {
    const pdfBook = { ...audiobook, id: 'book-1', type: 'ebook', fileName: 'source.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));

    const fixture = await configureReaderShell({
      sourcePage: 9,
      sourcePageLabel: '7',
    });
    fixture.detectChanges();
    fixture.detectChanges();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    expect(stub.goToSource).toHaveBeenCalledTimes(1);

    stub.goToSource.mockClear();
    routeQueryParamMap$.next(
      convertToParamMap({
        sourcePage: 14,
        sourcePageLabel: '12',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenLastCalledWith({
      type: 'pdf',
      pdfPage: 14,
      pdfPageLabel: '12',
    });

    // An unrelated query-param change must not replay the same source target.
    routeQueryParamMap$.next(
      convertToParamMap({
        sourcePage: 14,
        sourcePageLabel: '12',
        panel: 'notes',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stub.goToSource).toHaveBeenCalledTimes(1);

    fixture.destroy();
  });

  it('re-consumes a prior PDF citation when same-book source params navigate away and back', async () => {
    const pdfBook = { ...audiobook, id: 'book-1', type: 'ebook', fileName: 'source.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));

    const fixture = await configureReaderShell({
      sourcePage: 9,
      sourcePageLabel: '7',
    });
    fixture.detectChanges();
    fixture.detectChanges();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    stub.goToSource.mockClear();

    routeQueryParamMap$.next(convertToParamMap({ sourcePage: 14, sourcePageLabel: '12' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    routeQueryParamMap$.next(convertToParamMap({ sourcePage: 9, sourcePageLabel: '7' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(stub.goToSource).toHaveBeenCalledTimes(2);
    expect(stub.goToSource).toHaveBeenNthCalledWith(1, {
      type: 'pdf',
      pdfPage: 14,
      pdfPageLabel: '12',
    });
    expect(stub.goToSource).toHaveBeenNthCalledWith(2, {
      type: 'pdf',
      pdfPage: 9,
      pdfPageLabel: '7',
    });

    fixture.destroy();
  });

  it('rebinds a reused Reader when a grounded source changes the route book id', async () => {
    const pdfBook = { ...audiobook, type: 'ebook', fileName: 'source.pdf' } as Book;
    booksGetSpy.mockImplementation((id: string) => of({ ...pdfBook, id } as Book));

    const fixture = await configureReaderShell({
      sourcePage: 9,
      sourcePageLabel: '7',
    });
    fixture.detectChanges();
    fixture.detectChanges();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    stub.goToSource.mockClear();

    routeParamMap$.next(convertToParamMap({ id: 'book-2' }));
    fixture.detectChanges();

    expect(booksGetSpy).toHaveBeenLastCalledWith('book-2');
    expect(stub.bookId()).toBe('book-2');

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenCalledWith({
      type: 'pdf',
      pdfPage: 9,
      pdfPageLabel: '7',
    });

    fixture.destroy();
  });

  it.each([
    [
      'same GUID / same case',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      true,
    ],
    [
      'same GUID / different case',
      'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      true,
    ],
    [
      'genuinely different GUID',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeef',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      false,
    ],
    [
      'malformed route id',
      'not-a-guid',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      false,
    ],
  ])(
    'guards grounded navigation by semantic route/book identity: %s',
    async (_label, routeBookId, loadedBookId, shouldNavigate) => {
      const epubBook = {
        ...audiobook,
        id: loadedBookId,
        type: 'ebook',
        fileName: 'source.epub',
      } as Book;
      booksGetSpy.mockReturnValue(of(epubBook));

      const fixture = await configureReaderShell(
        { sourceHref: 'chapter-2.xhtml', sourceSpine: 2, sourceOffset: 314 },
        routeBookId,
      );
      fixture.detectChanges();
      fixture.detectChanges();

      await new Promise((resolve) => setTimeout(resolve, 130));
      fixture.detectChanges();

      const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
        .componentInstance as EpubReaderStub;
      expect(stub.goToSource).toHaveBeenCalledTimes(shouldNavigate ? 1 : 0);

      fixture.destroy();
    },
  );

  it('passes grounded EPUB CFI plus structural fallback to the EPUB reader', async () => {
    const epubBook = { ...audiobook, id: 'book-1', type: 'ebook', fileName: 'source.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    const fixture = await configureReaderShell({
      sourceCfi: 'epubcfi(/6/4!/4/2/6:0)',
      sourceHref: 'chapter-2.xhtml',
      sourceSpine: 2,
      sourceOffset: 314,
      sourceExcerpt: 'A uniquely grounded passage.',
    });
    fixture.detectChanges();
    fixture.detectChanges();

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenCalledWith({
      type: 'epub',
      epubCfi: 'epubcfi(/6/4!/4/2/6:0)',
      epubResourceHref: 'chapter-2.xhtml',
      epubSpineIndex: 2,
      epubTextOffset: 314,
      excerpt: 'A uniquely grounded passage.',
    });

    fixture.destroy();
  });


  it('quietly locates the settled page of an ebook the reader has switched editions on (#844)', async () => {
    const settleMs = EditionPlaceKeeper.SettleMs;
    (EditionPlaceKeeper as { SettleMs: number }).SettleMs = 20;
    localStorage.removeItem('nostos.switch-edition.used');

    let fixture: ComponentFixture<ReaderShell> | undefined;
    try {
      const epubBook = {
        ...audiobook,
        id: 'book-1',
        type: 'ebook',
        fileName: 'source.epub',
        otherEditions: [{ id: 'audio-9', type: 'audiobook', hasFile: true, progressPercent: 0 }],
      } as Book;
      booksGetSpy.mockReturnValue(of(epubBook));

      fixture = await configureReaderShell();
      fixture.detectChanges();
      fixture.detectChanges();

      const locateAudio = vi.fn(() => new Subject());
      const injector = (fixture.componentInstance as unknown as { injector: Injector }).injector;
      const get = injector.get.bind(injector);
      vi.spyOn(injector, 'get').mockImplementation(((token: unknown, ...rest: unknown[]) =>
        token === AlignmentService ? { locateAudio } : (get as (...a: unknown[]) => unknown)(token, ...rest)) as never);

      // The settle timer runs on a fake clock, so the negative check below can
      // advance exactly past SettleMs instead of guessing a wall-clock wait.
      vi.useFakeTimers();
      await mountReader(fixture);
      const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
        .componentInstance as EpubReaderStub & { visibleExcerpt?: () => string };
      stub.visibleExcerpt = () => 'Marley was dead: to begin with.';

      // Never switched on this book: a settled page is left alone.
      stub.progress.set({ label: 'Page 2', percentage: 1 });
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(EditionPlaceKeeper.SettleMs + 1);
      expect(locateAudio).not.toHaveBeenCalled();

      rememberSwitched('book-1', 'audio-9');
      stub.progress.set({ label: 'Page 3', percentage: 2 });
      fixture.detectChanges();

      await vi.waitFor(() =>
        expect(locateAudio).toHaveBeenCalledExactlyOnceWith('book-1', {
          targetBookId: 'audio-9',
          excerpt: 'Marley was dead: to begin with.',
        }),
      );
    } finally {
      fixture?.destroy();
      vi.useRealTimers();
      (EditionPlaceKeeper as { SettleMs: number }).SettleMs = settleMs;
      localStorage.removeItem('nostos.switch-edition.used');
    }
  });

  it('asks the EPUB reader to mark the sentence of a landing from another edition (#844)', async () => {
    const epubBook = { ...audiobook, id: 'book-1', type: 'ebook', fileName: 'source.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    const fixture = await configureReaderShell({
      sourceCfi: 'epubcfi(/6/4!/4/2/6:0)',
      sourceHref: 'chapter-2.xhtml',
      sourceSpine: 2,
      sourceOffset: 314,
      sourceExcerpt: 'A uniquely grounded passage.',
      sourceMark: 'sentence',
    });
    fixture.detectChanges();
    fixture.detectChanges();

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenCalledWith({
      type: 'epub',
      epubCfi: 'epubcfi(/6/4!/4/2/6:0)',
      epubResourceHref: 'chapter-2.xhtml',
      epubSpineIndex: 2,
      epubTextOffset: 314,
      excerpt: 'A uniquely grounded passage.',
      markSentence: true,
    });

    fixture.destroy();
  });

  it('re-consumes changed grounded EPUB params on an already-mounted reader', async () => {
    const epubBook = { ...audiobook, id: 'book-1', type: 'ebook', fileName: 'source.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    const fixture = await configureReaderShell({
      sourceCfi: 'epubcfi(/6/4!/4/2/6:0)',
      sourceHref: 'chapter-2.xhtml',
      sourceSpine: 2,
      sourceOffset: 314,
      sourceExcerpt: 'First grounded passage.',
    });
    fixture.detectChanges();
    fixture.detectChanges();

    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    stub.goToSource.mockClear();

    routeQueryParamMap$.next(
      convertToParamMap({
        sourceCfi: 'epubcfi(/6/6!/4/2/8:0)',
        sourceHref: 'chapter-3.xhtml',
        sourceSpine: 3,
        sourceOffset: 512,
        sourceExcerpt: 'Second grounded passage.',
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(stub.goToSource).toHaveBeenCalledTimes(1);
    expect(stub.goToSource).toHaveBeenCalledWith({
      type: 'epub',
      epubCfi: 'epubcfi(/6/6!/4/2/8:0)',
      epubResourceHref: 'chapter-3.xhtml',
      epubSpineIndex: 3,
      epubTextOffset: 512,
      excerpt: 'Second grounded passage.',
    });

    fixture.destroy();
  });
});

describe('ReaderShell shared save and load ownership (#479)', () => {
  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  it('opens Notes with the composer focused and the moment pinned at the audio Add note tap', async () => {
    booksGetSpy.mockReturnValue(of(audiobook));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    const component = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader))
      .componentInstance as AudioReader;
    const player = reader.player as unknown as { pause: ReturnType<typeof vi.fn> };
    reader.currentTime.set(754);
    fixture.detectChanges();

    const addButton = fixture.nativeElement.querySelector(
      '[data-testid="audio-add-note"]',
    ) as HTMLButtonElement;
    expect(addButton).not.toBeNull();
    addButton.click();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    expect(component.notesOpen()).toBe(true);
    const panel = fixture.nativeElement.querySelector('.notes-panel.open') as HTMLElement;
    expect(panel).not.toBeNull();
    const input = panel.querySelector(
      'app-note-composer [data-testid="quick-note-input"]',
    ) as HTMLTextAreaElement;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    const pinnedTime = () =>
      panel.querySelector('[data-testid="quick-note-time"]')?.textContent?.trim() ?? null;
    expect(pinnedTime()).toBe('at 12:34');

    // Playback (and a seek) continue while typing; the tap's moment stays pinned.
    reader.currentTime.set(790);
    component.onQuickNoteInput('Worth hearing again');
    fixture.detectChanges();
    expect(component.quickNotePinnedLocation()).toBe('754');
    expect(pinnedTime()).toBe('at 12:34');
    expect(player.pause).not.toHaveBeenCalled();

    // A second tap while that draft is open keeps the draft's moment.
    addButton.click();
    fixture.detectChanges();
    expect(component.quickNotePinnedLocation()).toBe('754');
    fixture.destroy();
  });

  it('N opens the audio add-note flow, but not while typing', async () => {
    booksGetSpy.mockReturnValue(of(audiobook));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    const component = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader))
      .componentInstance as AudioReader;
    reader.currentTime.set(200);
    fixture.detectChanges();

    const input = document.createElement('textarea');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    expect(component.notesOpen()).toBe(false);
    input.remove();

    const press = new KeyboardEvent('keydown', { key: 'n', bubbles: true, cancelable: true });
    document.dispatchEvent(press);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();

    expect(press.defaultPrevented).toBe(true);
    expect(component.notesOpen()).toBe(true);
    expect(component.quickNotePinnedLocation()).toBe('200');
    expect(fixture.nativeElement.querySelector('.notes-panel.open app-note-composer')).not.toBeNull();
    fixture.destroy();
  });

  it('keeps quick-note Save single-flight and preserves the draft after failure', async () => {
    booksGetSpy.mockReturnValue(of(audiobook));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    fixture.detectChanges();

    const notes = TestBed.inject(NotesService) as unknown as {
      create: ReturnType<typeof vi.fn>;
    };
    const first = new Subject<Note>();
    notes.create.mockReturnValueOnce(first.asObservable());

    const component = fixture.componentInstance;
    component.quickNoteContent.set('Remember this passage');
    component.saveQuickNote();
    component.saveQuickNote();

    expect(notes.create).toHaveBeenCalledTimes(1);
    expect(component.quickNoteSaving()).toBe(true);

    first.error(new Error('offline'));
    expect(component.quickNoteSaving()).toBe(false);
    expect(component.quickNoteContent()).toBe('Remember this passage');

    const retry = new Subject<Note>();
    notes.create.mockReturnValueOnce(retry.asObservable());
    component.saveQuickNote();

    expect(notes.create).toHaveBeenCalledTimes(2);
    expect(component.quickNoteSaving()).toBe(true);

    retry.next({
      id: 'note-retry',
      bookId: 'book-1',
      content: 'Remember this passage',
      createdAt: '2026-09-24T12:00:00Z',
    } as Note);
    retry.complete();

    expect(component.quickNoteSaving()).toBe(false);
    expect(component.quickNoteContent()).toBe('');
    fixture.destroy();
  });

  it('saves an audio quick note at the moment it was started, not the moment it was saved (#906)', async () => {
    booksGetSpy.mockReturnValue(of(audiobook));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    fixture.detectChanges();

    const notes = TestBed.inject(NotesService) as unknown as {
      create: ReturnType<typeof vi.fn>;
    };
    const saved = new Subject<Note>();
    notes.create.mockReturnValueOnce(saved.asObservable());

    // The shell only exposes its reader once the book has mounted.
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader))
      .componentInstance as AudioReader;
    const pinnedTime = () =>
      (fixture.nativeElement.querySelector('[data-testid="quick-note-time"]') as HTMLElement | null)
        ?.textContent?.trim() ?? null;

    // The quick note starts folded to one row; opening it shows the field,
    // an empty-draft Cancel and Save, and no Timestamp control.
    expect(fixture.nativeElement.querySelector('.quick-actions')).toBeNull();
    (fixture.nativeElement.querySelector('[data-testid="quick-note-open"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.quick-actions').textContent).not.toContain('Timestamp');
    expect(fixture.nativeElement.querySelectorAll('.quick-actions button').length).toBe(2);
    expect(pinnedTime()).toBeNull();

    // Started at 12:34; playback (and a seek) carry on while the user types.
    reader.currentTime.set(754);
    component.onQuickNoteInput('W');
    reader.currentTime.set(790);
    component.onQuickNoteInput('Worth hearing again');
    fixture.detectChanges();
    expect(component.quickNotePinnedLocation()).toBe('754');
    expect(pinnedTime()).toBe('at 12:34');

    component.saveQuickNote();
    expect(notes.create).toHaveBeenCalledWith('book-1', {
      content: 'Worth hearing again',
      cfiRange: '754',
      sourceAnchorKind: 'audio_timestamp',
      sourceAnchorValue: '754',
      anchorVerified: true,
    });

    saved.next({ id: 'n', bookId: 'book-1', content: 'x', createdAt: '2026-10-13T12:00:00Z' } as Note);
    saved.complete();
    fixture.detectChanges();
    expect(component.quickNoteContent()).toBe('');
    expect(component.quickNotePinnedLocation()).toBeNull();
    expect(pinnedTime()).toBeNull();

    // An emptied draft drops its pin; the next one starts from the new moment.
    component.onQuickNoteInput('Second');
    expect(component.quickNotePinnedLocation()).toBe('790');
    component.onQuickNoteInput('');
    expect(component.quickNotePinnedLocation()).toBeNull();

    // A new book never inherits the previous book's moment.
    component.onQuickNoteInput('Third');
    routeParamMap$.next(convertToParamMap({ id: 'book-2' }));
    expect(component.quickNotePinnedLocation()).toBeNull();
    fixture.destroy();
  });

  it('keeps the pinned moment when more text was typed during the save (#906)', async () => {
    booksGetSpy.mockReturnValue(of(audiobook));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    fixture.detectChanges();

    const notes = TestBed.inject(NotesService) as unknown as {
      create: ReturnType<typeof vi.fn>;
    };
    const saved = new Subject<Note>();
    notes.create.mockReturnValueOnce(saved.asObservable());

    // The shell only exposes its reader once the book has mounted.
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader))
      .componentInstance as AudioReader;
    reader.currentTime.set(100);
    component.onQuickNoteInput('First thought');
    component.saveQuickNote();
    component.onQuickNoteInput('First thought, and more');
    saved.next({ id: 'n', bookId: 'book-1', content: 'x', createdAt: '2026-10-13T12:00:00Z' } as Note);
    saved.complete();

    expect(component.quickNoteContent()).toBe('First thought, and more');
    expect(component.quickNotePinnedLocation()).toBe('100');
    fixture.destroy();
  });

  it('says so when the book is gone, instead of a generic failure', async () => {
    booksGetSpy.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({ status: 404, statusText: 'Not Found' })),
    );
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    fixture.detectChanges();

    const error = fixture.nativeElement.querySelector(
      '[data-testid="reader-load-error"]',
    ) as HTMLElement;
    expect(error.textContent).toContain('not in your library any more');
  });

  it('keeps an initial Book-load failure visible, actionable, and retryable', async () => {
    booksGetSpy.mockReturnValueOnce(throwError(() => new Error('offline')));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    fixture.detectChanges();

    const component = fixture.componentInstance;
    const layout = fixture.nativeElement.querySelector('.reader-layout') as HTMLElement;
    expect(layout.classList.contains('ready')).toBe(true);

    const error = fixture.nativeElement.querySelector(
      '[data-testid="reader-load-error"]',
    ) as HTMLElement;
    expect(error).toBeTruthy();
    expect(error.textContent).toContain('Could not open this book');
    expect(error.textContent).toContain('Try again');

    booksGetSpy.mockReturnValueOnce(of(audiobook));
    const retry = Array.from(error.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((button) => button.textContent?.trim() === 'Try again');
    expect(retry).toBeTruthy();
    retry!.click();
    fixture.detectChanges();

    expect(booksGetSpy).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();

    expect(component.loadError()).toBeNull();
    expect(component.ready()).toBe(true);
    fixture.destroy();
  });
});

describe('ReaderShell a quote Ask Nostos saves while the book is open (#1338)', () => {
  let fixture: ComponentFixture<ReaderShell>;
  let shell: ReaderShell;
  let notes: { get: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn> };
  let captured: ReturnType<typeof signal<string | null>>;

  const hit = (overrides: object = {}) => ({
    id: 'q-1',
    bookId: 'book-1',
    bookTitle: 'A Book',
    content: '',
    selectedText: 'The words',
    snippet: null,
    topicNames: [],
    createdAt: '2026-09-21T10:00:00Z',
    cfiRange: null,
    ...overrides,
  });

  beforeEach(async () => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));
    localStorage.clear();
    mockMatchMedia();
    fixture = await configureReaderShell();
    shell = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    notes = TestBed.inject(NotesService) as never;
    notes.get = vi.fn(() => of(hit()));
    notes.list.mockClear();
    captured = TestBed.inject(AssistantService).capturedNoteId as never;
    shell.book.set({ ...audiobook, id: 'book-1' } as never);
    shell.notesLoaded.set(true);
  });

  it('adds the one note the turn names, without reading the list again', () => {
    captured.set('q-1');
    TestBed.tick();

    expect(notes.get).toHaveBeenCalledWith('q-1');
    expect(notes.list).not.toHaveBeenCalled();
    expect(shell.readerNotes()?.map((note) => note.id)).toEqual(['q-1']);
  });

  it('leaves a note saved to another book out of this one', () => {
    notes.get.mockReturnValue(of(hit({ bookId: 'book-2' })));
    captured.set('q-1');
    TestBed.tick();

    expect(shell.dbNotes()).toEqual([]);
  });

  it('asks for nothing when the note is already held', () => {
    shell.dbNotes.set([{ id: 'q-1', bookId: 'book-1', content: '', createdAt: '' }]);
    captured.set('Q-1');
    TestBed.tick();

    expect(notes.get).not.toHaveBeenCalled();
    expect(shell.dbNotes()).toHaveLength(1);
  });
});

describe('ReaderShell assistant note navigation (issue #324)', () => {
  let fixture: ComponentFixture<ReaderShell>;

  beforeEach(async () => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
    fixture = await configureReaderShell();
  });

  const note = (overrides: Partial<Note>): Note => ({
    id: 'note-1',
    bookId: 'book-1',
    content: '',
    createdAt: '2026-09-21T10:00:00Z',
    ...overrides,
  });

  it('jumps to the verified PDF page stored by an older assistant capture', () => {
    const goTo = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo });

    fixture.componentInstance.onJumpToNote(
      note({
        sourceAnchorKind: 'pdf_page',
        sourceAnchorValue: '37',
        anchorVerified: true,
      }),
    );

    expect(goTo).toHaveBeenCalledOnce();
    expect(goTo).toHaveBeenCalledWith(37);
  });

  it('jumps to the verified EPUB CFI when an assistant note has no legacy cfiRange', () => {
    const goTo = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo });
    const cfi = 'epubcfi(/6/4[chapter]!/4/2/2)';

    fixture.componentInstance.onJumpToNote(
      note({
        sourceAnchorKind: 'epub_cfi',
        sourceAnchorValue: cfi,
        anchorVerified: true,
      }),
    );

    expect(goTo).toHaveBeenCalledOnce();
    expect(goTo).toHaveBeenCalledWith(cfi);
  });

  it('does not navigate from an unverified typed source anchor', () => {
    const goTo = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo });

    fixture.componentInstance.onJumpToNote(
      note({
        sourceAnchorKind: 'pdf_page',
        sourceAnchorValue: '37',
        anchorVerified: false,
      }),
    );

    expect(goTo).not.toHaveBeenCalled();
  });

  it('finds an imported EPUB highlight by its text, hinted by the KOReader spine item', () => {
    const goTo = vi.fn();
    const goToPassage = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo, goToPassage });
    (fixture.componentInstance as any).fileType = () => 'epub';

    fixture.componentInstance.onJumpToNote(
      note({
        selectedText: 'philosophy begins in wonder.',
        captureSource: 'import',
        sourceAnchorKind: 'koreader_xpointer',
        sourceAnchorValue:
          '/body/DocFragment[10]/body/section/p[31]/text()[1].186|/body/DocFragment[10]/body/section/p[31]/a/text().2',
        anchorVerified: false,
      }),
    );

    expect(goToPassage).toHaveBeenCalledOnce();
    expect(goToPassage).toHaveBeenCalledWith({
      text: 'philosophy begins in wonder.',
      spineIndex: 9,
      xpointer: '/body/DocFragment[10]/body/section/p[31]/text()[1].186',
      page: null,
    });
    expect(goTo).not.toHaveBeenCalled();
  });

  it('opens the KOReader page of an imported PDF highlight and asks for the passage to be marked', () => {
    const goTo = vi.fn();
    const goToSource = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo, goToSource });
    (fixture.componentInstance as any).fileType = () => 'pdf';

    fixture.componentInstance.onJumpToNote(
      note({
        selectedText: 'A PDF highlight.',
        captureSource: 'import',
        sourceAnchorKind: 'koreader_page',
        sourceAnchorValue: '14',
        anchorVerified: false,
      }),
    );

    expect(goToSource).toHaveBeenCalledOnce();
    expect(goToSource).toHaveBeenCalledWith({ type: 'pdf', pdfPage: 14, excerpt: 'A PDF highlight.' });
    expect(goTo).not.toHaveBeenCalled();
  });

  it('opens an EPUB note through grounded navigation, which holds the passage through layout', () => {
    const goTo = vi.fn();
    const goToSource = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo, goToSource });
    (fixture.componentInstance as any).fileType = () => 'epub';
    const cfi = 'epubcfi(/6/8!/4/8,/1:0,/1:28)';

    fixture.componentInstance.onJumpToNote(note({ cfiRange: cfi }));

    expect(goToSource).toHaveBeenCalledWith({ type: 'epub', epubCfi: cfi });
    expect(goTo).not.toHaveBeenCalled();
  });

  it('opens a page bookmark by its KOReader position, having no text to look up', () => {
    const goToPassage = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo: vi.fn(), goToPassage });
    (fixture.componentInstance as any).fileType = () => 'epub';

    fixture.componentInstance.onJumpToNote(
      note({
        content: 'A thought on this page.',
        sourceAnchorKind: 'koreader_xpointer',
        sourceAnchorValue: '/body/DocFragment[13]/body/p[62]/text()[1].0|',
      }),
    );

    expect(goToPassage).toHaveBeenCalledWith({
      text: null,
      spineIndex: 12,
      xpointer: '/body/DocFragment[13]/body/p[62]/text()[1].0',
      page: null,
    });
  });

  it('keeps a located highlight in step so its next jump is an ordinary one', () => {
    const goTo = vi.fn();
    const goToPassage = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo, goToPassage });
    (fixture.componentInstance as any).fileType = () => 'epub';
    const imported = note({
      selectedText: 'philosophy begins in wonder.',
      sourceAnchorKind: 'kobo_bookmark',
      sourceAnchorValue: 'abc',
    });
    fixture.componentInstance.dbNotes.set([imported]);

    fixture.componentInstance.handleNoteLocated({ ...imported, cfiRange: 'epubcfi(/6/8!/4/8,/1:0,/1:28)' });
    fixture.componentInstance.onJumpToNote(fixture.componentInstance.dbNotes()[0]);

    expect(goTo).toHaveBeenCalledWith('epubcfi(/6/8!/4/8,/1:0,/1:28)');
    expect(goToPassage).not.toHaveBeenCalled();
  });

  it('never reads a KOReader screen-page count as an EPUB location', () => {
    const goTo = vi.fn();
    const goToPassage = vi.fn();
    (fixture.componentInstance as any).activeReader = () => ({ goTo, goToPassage });
    (fixture.componentInstance as any).fileType = () => 'epub';

    fixture.componentInstance.onJumpToNote(
      note({ sourceAnchorKind: 'koreader_page', sourceAnchorValue: '425', anchorVerified: false }),
    );

    expect(goTo).not.toHaveBeenCalled();
    expect(goToPassage).not.toHaveBeenCalled();
  });
});

describe('ReaderShell audiobook load (issue #7)', () => {
  let fixture: ComponentFixture<ReaderShell>;

  beforeEach(async () => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));

    // Deterministic boot state for every test.
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');

    mockMatchMedia();

    fixture = await configureReaderShell();
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  it('fetches the audiobook exactly once on the reader page (no duplicate GET from the audio reader)', () => {
    render();

    expect(booksGetSpy).toHaveBeenCalledTimes(1);
    expect(booksGetSpy).toHaveBeenCalledWith('book-1');
  });

  it('passes the loaded book into the audio reader as an input', async () => {
    render();

    await mountReader(fixture);
    const audioReaderEl = fixture.debugElement.query(By.directive(AudioReader));
    expect(audioReaderEl).not.toBeNull();
    expect(audioReaderEl.componentInstance.bookId()).toBe('book-1');
    expect(audioReaderEl.componentInstance.book()).toBe(audiobook);
  });
});

describe('ReaderShell toolbar contract', () => {
  let fixture: ComponentFixture<ReaderShell>;

  beforeEach(() => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));

    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');

    mockMatchMedia();
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((node) => node.remove());
  });

  /** Opens the header's More menu (once) and returns one of its items. */
  function openMoreItem(testId: string): HTMLButtonElement | null {
    if (!fixture.componentInstance.moreOpen()) {
      (fixture.nativeElement.querySelector('[data-testid="reader-more"]') as HTMLButtonElement).click();
      render();
    }
    return document.querySelector(`[data-testid="reader-more-menu"] [data-testid="${testId}"]`);
  }

  // The theme is app-wide (ThemeService owns data-theme on <html>). The shell
  // offers it inside View settings (#651) but never as a header button and
  // never as a reader-local data-theme.
  it('renders no header theme button and no data-theme binding on the shell', async () => {
    fixture = await configureReaderShell();
    render();

    expect(fixture.debugElement.query(By.css('.theme-toggle'))).toBeNull();
    expect(fixture.debugElement.query(By.css('.theme-toggle-btn'))).toBeNull();
    const layout = fixture.debugElement.query(By.css('.reader-layout'));
    expect(layout.nativeElement.hasAttribute('data-theme')).toBe(false);
  });

  describe('App appearance row in View settings (#651)', () => {
    function appearanceButtons(): HTMLButtonElement[] {
      // View settings render in the overlay (the shared settings popover).
      return Array.from(document.querySelectorAll(
        '[data-testid="reader-appearance"] .tp-swatch',
      ));
    }

    function button(label: string): HTMLButtonElement {
      return appearanceButtons().find((el) => el.getAttribute('aria-label') === label)!;
    }

    async function openPanelFor(fileName: string): Promise<HTMLElement> {
      booksGetSpy.mockReturnValue(of({ ...audiobook, id: 'book-theme', fileName } as Book));
      fixture = await configureReaderShell();
      render();
      fixture.componentInstance.toggleTypo();
      render();
      return document.querySelector('[data-testid="typo-panel"]') as HTMLElement;
    }

    for (const fileName of ['iliad.epub', 'being-and-time.pdf']) {
      it(`is the first row of the panel for ${fileName} and labels its scope`, async () => {
        const panel = await openPanelFor(fileName);

        const firstLabel = panel.querySelector('.typo-label')?.textContent?.trim();
        expect(firstLabel).toBe('Theme');
        expect(panel.textContent).toContain('applies throughout Nostos');
        expect(appearanceButtons().map((el) => el.getAttribute('aria-label'))).toEqual([
          'Follow system',
          'Light',
          'Sepia',
          'Mist',
          "Writer's Study",
          'Dark',
        ]);
      });
    }

    it('reflects the current theme when the panel opens', async () => {
      localStorage.setItem(THEME_STORAGE_KEY, 'dark');
      await openPanelFor('iliad.epub');

      expect(button('Dark').getAttribute('aria-checked')).toBe('true');
      expect(button('Light').getAttribute('aria-checked')).toBe('false');
    });

    it('drives the app-wide ThemeService and persists with the Settings key', async () => {
      await openPanelFor('being-and-time.pdf');
      const theme = TestBed.inject(ThemeService);
      expect(theme.active()).toBe('light');

      button('Dark').click();
      render();
      expect(theme.active()).toBe('dark');
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
      expect(button('Dark').getAttribute('aria-checked')).toBe('true');
      const layout = fixture.debugElement.query(By.css('.reader-layout'));
      expect(layout.nativeElement.hasAttribute('data-theme')).toBe(false);

      button('Sepia').click();
      render();
      expect(theme.active()).toBe('sepia');
      expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
      expect(document.documentElement.getAttribute('data-palette')).toBe('sepia');
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('sepia');

      button('Light').click();
      render();
      expect(theme.active()).toBe('light');
      expect(document.documentElement.hasAttribute('data-palette')).toBe(false);
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    });
  });

  it('splits the chrome: configuration in the header, page turns in the pager', async () => {
    // Non-audio book. Every control that CONFIGURES the reader belongs to the
    // surface header now; the bottom bar is the pager and nothing else.
    const epubBook = { ...audiobook, id: 'book-epub', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    fixture = await configureReaderShell();
    render();

    const titlesOf = (selector: string) =>
      fixture.debugElement
        .queryAll(By.css(selector))
        .map((b) => b.nativeElement.getAttribute('title'))
        .filter((t): t is string => !!t);

    const header = titlesOf('.reader-header .icon-btn');
    expect(header.filter((t) => t === 'Contents')).toHaveLength(1);
    expect(header.filter((t) => t === 'Notes & highlights')).toHaveLength(1);
    expect(header.filter((t) => t === 'View settings')).toHaveLength(1);
    // The highlight control merged into the notes panel: at 390px the header held
    // five controls and left the book title 78px ("Being an…").
    expect(header.filter((t) => t === 'Highlight mode')).toHaveLength(0);
    // Back lives with the title it returns to, not with the page keys.
    expect(header.filter((t) => t === 'Book details')).toHaveLength(1);
    // And nothing about turning pages is up here.
    expect(header.filter((t) => t === 'Previous' || t === 'Next')).toHaveLength(0);

    const pager = titlesOf('.reader-toolbar .icon-btn');
    expect(pager.filter((t) => t === 'Previous')).toHaveLength(1);
    expect(pager.filter((t) => t === 'Next')).toHaveLength(1);
    expect(pager.filter((t) => t === 'Highlight mode' || t === 'View settings')).toHaveLength(0);

    // The progress cluster sits between prev and next in the center group.
    const center = fixture.debugElement.query(By.css('.toolbar-center'));
    expect(center).not.toBeNull();
    expect(center.query(By.css('.progress-display'))).not.toBeNull();
  });

  it('has no highlight-mode control: the notes panel carries the pens and nothing to switch on', async () => {
    // Selecting text is the whole gesture on every device, so there is no mode
    // to arm before reading.
    const epubBook = { ...audiobook, id: 'book-epub', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    fixture = await configureReaderShell();
    render();
    fixture.componentInstance.toggleNotes();
    render();

    expect(fixture.debugElement.query(By.css('[data-testid="reader-highlight-toggle"]'))).toBeNull();
    expect(fixture.debugElement.queryAll(By.css('.hl-pens .pen-swatch')).length)
      .toBeGreaterThanOrEqual(4);
  });

  it('draws every Reader view-setting choice with the shared segmented control', () => {
    // The selected state (role="radio" + aria-checked) is the component's
    // contract, so the panel must not hand-roll option buttons again. The panel
    // is its own component (#1607); the shell only mounts it.
    const source = readSource('./reader-view-settings.component.html');
    expect(source).not.toContain('class="typo-opt"');
    expect((source.match(/<nostos-segmented\b/g) ?? []).length).toBe(6);
    // The app theme is a row of swatches (#1074): six choices do not fit a track.
    expect((source.match(/<nostos-theme-picker\b/g) ?? []).length).toBe(1);
    expect(readSource('./reader-shell.component.html')).toContain('<app-reader-view-settings');
  });

  it('has no overflow menu left to reach the desktop-only controls', async () => {
    // The mobile "More" menu existed only because ten controls could not share
    // one 44px row. The header holds them, so the menu and its CSS hook are gone
    // — this test is what stops them creeping back in.
    const epubBook = { ...audiobook, id: 'book-epub', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    fixture = await configureReaderShell();
    render();

    expect(fixture.debugElement.queryAll(By.css('.overflow-toggle'))).toHaveLength(0);
    expect(fixture.debugElement.queryAll(By.css('.overflow-menu'))).toHaveLength(0);
    expect(fixture.nativeElement.querySelector('.reader-back')).not.toBeNull();
  });

  /**
   * Every reader control must be a real `appIconButton` button, and none of them
   * may be hidden on a phone any more. The PDF zoom pair used to carry
   * `.desktop-only`, which left a phone with a page fitted to about 9.5px and no
   * way to enlarge it (issue #226 §4), so this test now asserts the opposite:
   * the hook is applied to no reader control at all.
   */
  it('renders every reader control as a real button, none hidden on mobile', async () => {
    // A PDF book: the one format that carries the render-scale pair (an EPUB's
    // text size lives in the Aa panel instead).
    const pdfBook = { ...audiobook, id: 'book-pdf', fileName: 'being-and-time.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));

    fixture = await configureReaderShell();
    render();

    const headerTitles = fixture.debugElement
      .queryAll(By.css('.reader-header button.icon-btn'))
      .map((b) => b.nativeElement.getAttribute('title'));
    // Zoom moved into the view panel: at 390px the two zoom buttons plus search,
    // highlight, notes and contents left the title about 60px of a 390px header.
    expect(headerTitles).not.toContain('Zoom out');
    expect(headerTitles).not.toContain('Zoom in');
    expect(headerTitles).toContain('View settings');

    expect(fixture.debugElement.queryAll(By.css('button.desktop-only'))).toHaveLength(0);

    const controls = fixture.debugElement.queryAll(
      By.css('.reader-header button.icon-btn, .reader-toolbar button.icon-btn')
    );
    expect(controls.length).toBeGreaterThan(0);
    for (const b of controls) {
      const el = b.nativeElement as HTMLButtonElement;
      expect(el.tagName).toBe('BUTTON');
      expect(el.classList.contains('icon-btn')).toBe(true);
    }
  });

  it('offers the shared Search control for PDF', async () => {
    const pdfBook = { ...audiobook, id: 'book-pdf', fileName: 'being-and-time.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));
    fixture = await configureReaderShell();
    render();

    const searchItem = openMoreItem('reader-search-toggle');

    expect(searchItem).toBeTruthy();
    expect(searchItem!.textContent).toContain('Search in book');
    // Search is a More item, not a header tool.
    expect(fixture.nativeElement.querySelector('.reader-header [data-testid="reader-search-toggle"]')).toBeNull();
  });

  it('offers the same Search control for EPUB', async () => {
    const epubBook = { ...audiobook, id: 'book-epub', fileName: 'dracula.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));
    fixture = await configureReaderShell();
    render();

    const searchItem = openMoreItem('reader-search-toggle');

    expect(searchItem).toBeTruthy();
    expect(searchItem!.textContent).toContain('Search in book');
    // Search is a More item, not a header tool.
    expect(fixture.nativeElement.querySelector('.reader-header [data-testid="reader-search-toggle"]')).toBeNull();
  });

  it('clears the mounted reader search before a book switch drops activeReader', async () => {
    const firstBook = { ...audiobook, id: 'book-pdf-first', fileName: 'first.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(firstBook));
    fixture = await configureReaderShell();
    render();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;
    fixture.componentInstance.ready.set(true);
    render();
    stub.clearSearch.mockClear();

    const secondBook = { ...firstBook, id: 'book-pdf-second', fileName: 'second.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(secondBook));
    (fixture.componentInstance as any).loadBook(secondBook.id);

    expect(stub.clearSearch).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.searchPanelOpen()).toBe(false);
  });

  it('keeps Search disabled until the mounted reader says its engine is ready', async () => {
    const pdfBook = { ...audiobook, id: 'book-pdf-ready', fileName: 'being-and-time.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));
    fixture = await configureReaderShell();
    render();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;
    fixture.componentInstance.ready.set(true);
    stub.searchAvailable.set(false);
    render();

    const searchItem = openMoreItem('reader-search-toggle')!;
    expect(searchItem.getAttribute('aria-disabled')).toBe('true');

    stub.searchAvailable.set(true);
    render();
    expect(searchItem.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('opens a Nostos-owned search panel and clears format search when closed', async () => {
    const pdfBook = { ...audiobook, id: 'book-pdf', fileName: 'being-and-time.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));
    fixture = await configureReaderShell();
    render();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;
    fixture.componentInstance.ready.set(true);
    render();

    const more = fixture.nativeElement.querySelector('[data-testid="reader-more"]') as HTMLButtonElement;
    openMoreItem('reader-search-toggle')!.click();
    render();

    expect(fixture.componentInstance.moreOpen()).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-search-panel"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.reader-search-input')).not.toBeNull();
    // More stays lit while the search bar it opened is up.
    expect(more.classList).toContain('active');

    fixture.componentInstance.closeSearch();
    render();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fixture.nativeElement.querySelector('[data-testid="reader-search-panel"]')).toBeNull();
    // Focus goes back to More, where search was opened from.
    expect(document.activeElement).toBe(more);
    expect(stub.clearSearch).toHaveBeenCalled();
  });

  it('routes Ctrl/Cmd+F to the shared search surface', async () => {
    const pdfBook = { ...audiobook, id: 'book-pdf-shortcut', fileName: 'being-and-time.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));
    fixture = await configureReaderShell();
    render();
    await mountReader(fixture);
    fixture.componentInstance.ready.set(true);
    render();

    const ctrl = new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    fixture.componentInstance.onDocumentKeydown(ctrl);

    expect(ctrl.defaultPrevented).toBe(true);
    expect(fixture.componentInstance.searchPanelOpen()).toBe(true);
  });

  it('composes reader search from canonical Nostos input and icon-button primitives', () => {
    const template = readSource('./reader-search-panel.component.html');
    const css = readSource('./reader-search-panel.component.css');

    const panel = template.slice(
      template.indexOf('class="reader-search-panel"'),
      template.indexOf('</section>'),
    );
    expect(panel).toContain('appInput');
    expect(panel).toContain('appIconButton');
    expect(panel).toContain('controlSize="compact"');
    expect(css).toContain('.reader-search-panel');
    expect(css).toContain('position: absolute');
    expect(readSource('./reader-shell.component.html')).toContain('<app-reader-search-panel');
  });

  /**
   * A #226 follow-up. The page indicator is one box, not two, and the field behaves
   * like a jump box: Enter commits, leaving without Enter reverts.
   */
  it('commits a page jump on Enter and reverts the field on blur', async () => {
    const pdfBook = { ...audiobook, id: 'book-pdf-pager', fileName: 'being-and-time.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));
    fixture = await configureReaderShell();
    render();

    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;
    // `ready` gates `activeReader()`, and it is set by a 100ms timer after the
    // book loads — the binding under test is the pager's, not the load timing.
    fixture.componentInstance.ready.set(true);
    stub.progress.set({ label: '', pageNumber: 12, pageCount: 162, percentage: 7 });
    render();

    const input = fixture.nativeElement.querySelector('.page-input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.value).toBe('12');
    expect(fixture.nativeElement.querySelector('.total-pages').textContent).toContain('162');

    // Abandoned edit: focus leaves without Enter, so the box must not keep a page
    // the reader never went to (and must not navigate).
    input.value = '999';
    input.dispatchEvent(new Event('blur'));
    expect(input.value).toBe('12');
    expect(stub.goTo).not.toHaveBeenCalled();

    // Enter is the commit.
    input.value = '40';
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter' }));
    expect(stub.goTo).toHaveBeenCalledWith(40);
  });

  it('marks the active ToC row with a tinted fill and aria-current, never a rail', () => {
    // A rail inside the rounded row read as a stray post in its corner. The
    // active row is a fill in the accent tint with the main ink instead, and
    // assistive tech hears it as the current location.
    const template = readSource('./reader-toc-panel.component.html');
    const css = readSource('./reader-toc-panel.component.css');

    expect(template).not.toContain('nostos-accent-rail');
    expect(template).toContain(`[attr.aria-current]="isActive(item) ? 'location' : null"`);

    const activeRule = css.slice(css.indexOf('.toc-item.active,'));
    expect(activeRule).toContain('color-mix(in srgb, var(--color-brand-accent) 12%, transparent)');
    expect(activeRule).not.toContain('--nostos-accent-rail');
    expect(activeRule).not.toContain('box-shadow: inset 3px 0 0');
  });

  it('separates ToC rows with space and type, never with rules', () => {
    // The drawer used to read as a table: a hairline under every row and a
    // vertical rule at every nesting level. Both are gone; hierarchy is the
    // book's own parts (small tracked labels) over its chapters (plain rows).
    const template = readSource('./reader-toc-panel.component.html');
    const css = readSource('./reader-toc-panel.component.css');

    const rowRule = css.slice(css.indexOf('.toc-item {'), css.indexOf('@media (pointer: coarse)'));
    expect(rowRule).not.toContain('border-bottom');

    const subitemsRule = css.slice(css.indexOf('.toc-subitems {'), css.indexOf('.toc-item {'));
    expect(subitemsRule).not.toContain('border-left');

    expect(template).toContain(
      '[class.toc-item--group]="item.children && item.children.length > 0"',
    );
    expect(css).toContain('.toc-item--group {');
  });

  it('keeps the page indicator to a single bordered field', () => {
    // The control used to nest two boxes: a filled grey pill around a field that
    // carried its own border (measured live — pill #EEEEEF x650..789 with a
    // #C7C6CB border at x681..720.5 inside it). `.pager` drops the pill, and the
    // field keeps a VISIBLE hairline because hover does not exist on a phone.
    const css = readSource('./reader-shell.component.css');

    expect(css).toContain('.progress-display.pager');
    expect(css).toContain('background: transparent');
    expect(css).toContain('border: 1px solid var(--border-color)');
    // One typeface for the whole control: an <input> does not inherit the page's
    // type, so without `font: inherit` the number rendered in the system font
    // beside a Hanken Grotesk "/ 162".
    const inputRule = css.slice(css.indexOf('.page-input {'), css.indexOf('.page-input:hover'));
    expect(inputRule).toContain('font: inherit');
    expect(inputRule).not.toContain('border: 1px solid');
  });

  it('aligns the highlighter pens with the panel they live in', () => {
    // The dots sat 4px from the drawer's edge (measured x=1064..1154 in a panel
    // spanning 1060..1440) while the control directly above them was inset 20px:
    // the whole row hung 16px to the left of everything else (a #226 follow-up).
    const css = readSource('./reader-notes-panel.component.css');
    const pensRule = css.slice(css.indexOf('.hl-pens {'), css.length);

    // 12px above, 16px below: it was `margin: 12px 20px 0`, so the row's bottom
    // edge landed exactly on `.quick-note`'s top edge and the dots read as glued
    // to the composer. The bottom value is the panel's own 16px rhythm.
    expect(pensRule).toContain('margin: 12px 20px 16px');
    expect(pensRule).not.toContain('padding: 10px 2px 2px');
    expect(pensRule).not.toContain('margin: 12px 20px 0;');
    // The paint stays 22px; the touch target is an invisible ::before, and it is
    // narrower than it is tall so two neighbours' hit boxes cannot overlap on a
    // 34px pitch and send the tap to the wrong pen.
    // The dots are the shared pen swatches (issue #1203), which own that target.
    const swatches = readSource('../ui/pen-swatches/pen-swatches.component.ts');
    expect(swatches).toContain('.pen-swatch::before');
    expect(swatches).toContain('inset: -11px -6px');
  });

  it('offers no search control to a format that has no search', async () => {
    // Audio remains outside the text-search capability.
    booksGetSpy.mockReturnValue(of(audiobook));
    fixture = await configureReaderShell();
    render();

    const titles = fixture.debugElement
      .queryAll(By.css('.reader-header button.icon-btn'))
      .map((b) => b.nativeElement.getAttribute('title'));
    expect(titles).not.toContain('Search');
  });
});

describe('ReaderShell note delete (no window.confirm)', () => {
  let fixture: ComponentFixture<ReaderShell>;

  beforeEach(() => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));

    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');

    mockMatchMedia();
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  it('opens ConfirmModal and only deletes on confirm', async () => {
    fixture = await configureReaderShell();
    render();

    const notes = TestBed.inject(NotesService) as unknown as { delete: ReturnType<typeof vi.fn> };
    notes.delete.mockReset();
    notes.delete.mockReturnValue(of(undefined));

    const component = fixture.componentInstance;
    component.onDeleteNote('n1');
    expect(component.noteActions.deleteIds()).toEqual(['n1']);
    expect(notes.delete).not.toHaveBeenCalled();

    render();
    expect(fixture.nativeElement.querySelector('.confirm-modal-card')).toBeTruthy();

    component.noteActions.confirmDelete();
    expect(notes.delete).toHaveBeenCalledWith('n1');
    expect(component.noteActions.deleteIds()).toEqual([]);
  });

  it('asks in the Brain’s words and stays busy until the delete answers', async () => {
    fixture = await configureReaderShell();
    render();

    const notes = TestBed.inject(NotesService) as unknown as { delete: ReturnType<typeof vi.fn> };
    const answer = new Subject<void>();
    notes.delete.mockReset();
    notes.delete.mockReturnValue(answer);

    const component = fixture.componentInstance;
    component.onDeleteNote('n1');
    render();
    const card = () => fixture.nativeElement.querySelector('.confirm-modal-card') as HTMLElement;
    expect(card().textContent).toContain('Deleted notes are removed from their book and from every topic.');

    component.noteActions.confirmDelete();
    render();
    expect(component.noteActions.deleting()).toBe(true);
    expect(card().textContent).toContain('Deleting…');

    // Neither a cancel nor a second confirm interrupts the delete in flight.
    component.noteActions.cancelDelete();
    component.noteActions.confirmDelete();
    expect(notes.delete).toHaveBeenCalledTimes(1);
    expect(component.noteActions.deleteIds()).toEqual(['n1']);

    answer.next();
    answer.complete();
    expect(component.noteActions.deleting()).toBe(false);
    expect(component.noteActions.deleteIds()).toEqual([]);
  });

  it('cancelling performs nothing', async () => {
    fixture = await configureReaderShell();
    render();

    const notes = TestBed.inject(NotesService) as unknown as { delete: ReturnType<typeof vi.fn> };
    notes.delete.mockReset();
    notes.delete.mockReturnValue(of(undefined));

    const component = fixture.componentInstance;
    component.onDeleteNote('n1');
    component.noteActions.cancelDelete();
    expect(component.noteActions.deleteIds()).toEqual([]);
    expect(notes.delete).not.toHaveBeenCalled();
  });
});

describe('ReaderShell typography panel (EPUB)', () => {
  let fixture: ComponentFixture<ReaderShell>;

  beforeEach(() => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));

    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');

    mockMatchMedia();
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  it('offers the Aa toggle for epubs and opens the panel', async () => {
    const epubBook = { ...audiobook, id: 'book-epub', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    fixture = await configureReaderShell();
    render();

    const toggle = fixture.nativeElement.querySelector('[data-testid="typo-toggle"]');
    expect(toggle).toBeTruthy();
    expect(document.querySelector('[data-testid="typo-panel"]')).toBeNull();

    toggle.click();
    render();
    expect(document.querySelector('[data-testid="typo-panel"]')).toBeTruthy();
  });

  it('offers the same view control for a PDF, with the zoom rows and no typeface rows', async () => {
    const pdfBook = { ...audiobook, id: 'book-pdf', fileName: 'being-and-time.pdf' } as Book;
    booksGetSpy.mockReturnValue(of(pdfBook));

    fixture = await configureReaderShell();
    render();

    const toggle = fixture.nativeElement.querySelector('[data-testid="typo-toggle"]');
    expect(toggle).toBeTruthy();
    toggle.click();
    render();

    const panel = document.querySelector('[data-testid="typo-panel"]') as HTMLElement;
    expect(panel).toBeTruthy();
    const labels = [...panel.querySelectorAll('.typo-label')].map(
      (e: Element) => e.textContent?.trim() ?? ''
    );
    expect(labels).toContain('Reading mode');
    expect(labels).toContain('Zoom');
    expect(labels).toContain('Page fit');
    // A fixed-layout page has no reflow to retype.
    expect(labels).not.toContain('Typeface');
    expect(labels).not.toContain('Line height');
  });

  it('shows no Aa toggle for audiobooks', async () => {
    fixture = await configureReaderShell();
    render();

    expect(fixture.nativeElement.querySelector('[data-testid="typo-toggle"]')).toBeNull();
  });

  it('forwards a typeface choice to the epub reader', async () => {
    const epubBook = { ...audiobook, id: 'book-epub', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    fixture = await configureReaderShell();
    render();
    await mountReader(fixture);

    fixture.componentInstance.toggleTypo();
    render();

    const typefaces = Array.from(
      document.querySelectorAll(
        '[data-testid="typo-panel"] [aria-labelledby="typo-typeface"] .seg-opt',
      ) as NodeListOf<HTMLButtonElement>,
    );
    // The reader's options are shown as given: four choices, Libron first and
    // marked as the current one.
    expect(typefaces.map((el) => el.textContent?.trim())).toEqual([
      'Libron',
      'Publisher',
      'Sans',
      'Mono',
    ]);
    expect(typefaces.map((el) => el.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ]);

    typefaces[1].click();

    const stub = fixture.debugElement.query(By.directive(EpubReaderStub));
    expect(stub.componentInstance.setTypography).toHaveBeenCalledWith({ fontFamily: 'publisher' });
  });

  /**
   * Issue #208. The pens are per BOOK, like the reader's zoom: the choice is
   * remembered, handed to the reader, and must not leak to the next book.
   */
  it('offers four highlighter pens, remembers the choice per book and hands it to the reader', async () => {
    const epubBook = { ...audiobook, id: 'book-pens', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));
    localStorage.clear();

    fixture = await configureReaderShell();
    render();
    const component = fixture.componentInstance;
    component.toggleNotes();
    render();

    const pens = Array.from(
      fixture.nativeElement.querySelectorAll('.pen-swatch') as NodeListOf<HTMLButtonElement>,
    );
    expect(pens.length).toBe(4);
    // Sage is the default pen, announced as pressed rather than only drawn.
    expect(pens[0].getAttribute('aria-pressed')).toBe('true');
    expect(component.highlightColour()).toBe(DEFAULT_HIGHLIGHT_COLOUR);

    pens[1].click();
    render();

    expect(localStorage.getItem('nostos.highlight.book-pens')).toBe('amber');
    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    expect(stub.highlightColour()).toBe('amber');
    expect(pens[1].getAttribute('aria-pressed')).toBe('true');

    // That a SECOND book does not inherit this pen is pinned in
    // highlight-colours.spec.ts, which owns the per-book storage contract; the
    // reader fixture is configured once per test and cannot be re-rendered with
    // another book.
  });

  /**
   * Issue #225 §1.5. The shell owns the document-level half of the binding; the
   * EPUB reader owns the half inside the book's iframe.
   */
  it('turns pages from the keyboard, ignoring chords and text fields', async () => {
    const epubBook = { ...audiobook, id: 'book-epub', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    fixture = await configureReaderShell();
    render();
    // The shell unlocks the reader after a short settle, so activeReader() is
    // only non-null once that has run.
    await new Promise((resolve) => setTimeout(resolve, 120));
    render();

    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;

    const press = (key: string, init: KeyboardEventInit = {}) =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );

    press('ArrowRight');
    press(' ');
    expect(stub.next).toHaveBeenCalledTimes(2);

    press('ArrowLeft');
    press('PageUp');
    expect(stub.previous).toHaveBeenCalledTimes(2);

    // A chord belongs to the browser, and a text field keeps its own keys.
    press('ArrowRight', { ctrlKey: true });
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(stub.next).toHaveBeenCalledTimes(2);
    textarea.remove();
  });
});


describe('ReaderShell immersive chrome (#759)', () => {
  let fixture: ComponentFixture<ReaderShell>;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  async function openBook(fileName: string) {
    booksGetSpy.mockReturnValue(of({ ...audiobook, id: 'book-immersive', fileName } as Book));
    fixture = await configureReaderShell();
    render();
    await new Promise((resolve) => setTimeout(resolve, 120));
    render();
    return fixture.componentInstance;
  }

  it('opens EPUB in a chrome-free immersive resting state', async () => {
    const component = await openBook('book.epub');
    expect(component.immersiveReader()).toBe(true);
    expect(component.chromeVisible()).toBe(false);
    expect(component.chromeShown()).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-layout"]').classList)
      .toContain('immersive');
    expect(fixture.nativeElement.querySelector('[data-testid="reader-chrome-top"]').hasAttribute('inert'))
      .toBe(true);
  });

  it('offers a keyboard way into the resting chrome: a reveal button that opens it', async () => {
    const component = await openBook('book.epub');
    const reveal = fixture.nativeElement.querySelector('[data-testid="reader-chrome-reveal"]') as HTMLButtonElement;
    expect(reveal).not.toBeNull();
    expect(reveal.classList).toContain('visually-hidden-until-focus');
    reveal.click();
    fixture.detectChanges();
    expect(component.chromeVisible()).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-chrome-reveal"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="reader-chrome-top"]').hasAttribute('inert'))
      .toBe(false);
  });

  it('opens PDF in the same chrome-free immersive resting state', async () => {
    const component = await openBook('book.pdf');
    expect(component.immersiveReader()).toBe(true);
    expect(component.chromeVisible()).toBe(false);
    expect(component.chromeShown()).toBe(false);
  });

  it('holds the Ask Nostos capsule hidden while the reader rests (#1345)', async () => {
    const component = await openBook('book.epub');
    const launcher = TestBed.inject(AssistantLauncherService);
    expect(launcher.floatingHidden()).toBe(true);

    component.tocOpen.set(true);
    render();
    expect(component.chromeShown()).toBe(true);
    expect(launcher.floatingHidden()).toBe(false);

    component.tocOpen.set(false);
    render();
    expect(launcher.floatingHidden()).toBe(true);

    fixture.destroy();
    expect(launcher.floatingHidden()).toBe(false);
  });

  it('leaves the capsule alone for the audio reader (#1345)', async () => {
    await openBook('book.m4b');
    expect(TestBed.inject(AssistantLauncherService).floatingHidden()).toBe(false);
  });

  it('keeps the audio edge header persistent and shows title and author once', async () => {
    const component = await openBook('book.m4b');
    expect(component.immersiveReader()).toBe(false);
    expect(component.chromeShown()).toBe(true);

    const layout = fixture.nativeElement.querySelector('[data-testid="reader-layout"]');
    const header = fixture.nativeElement.querySelector('[data-testid="reader-chrome-top"]');
    expect(layout.classList).toContain('audio-immersive');
    expect(layout.classList).not.toContain('immersive');
    expect(header.hasAttribute('inert')).toBe(false);
    expect(header.hasAttribute('aria-hidden')).toBe(false);
    expect(fixture.nativeElement.querySelectorAll('.reader-book-title, .book-title')).toHaveLength(1);
    expect(fixture.nativeElement.querySelectorAll('.reader-book-author, .book-author')).toHaveLength(1);
  });

  it('toggles chrome from the EPUB reading surface and Escape returns to rest', async () => {
    const component = await openBook('book.epub');
    const epub = fixture.debugElement.query(By.directive(EpubReaderStub)).componentInstance as EpubReaderStub;

    epub.surfaceInteracted.emit();
    render();
    expect(component.chromeVisible()).toBe(true);
    expect(component.chromeShown()).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-chrome-top"]').hasAttribute('inert'))
      .toBe(false);

    const back = fixture.nativeElement.querySelector('.reader-back') as HTMLButtonElement;
    back.focus();
    expect(document.activeElement).toBe(back);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    render();
    expect(component.chromeVisible()).toBe(false);
    expect(component.chromeShown()).toBe(false);
    expect(document.activeElement).not.toBe(back);
  });

  it('pins chrome while a shared overlay is open and restores the resting state afterwards', async () => {
    const component = await openBook('book.epub');
    expect(component.chromeVisible()).toBe(false);

    component.openSearch();
    render();
    expect(component.searchPanelOpen()).toBe(true);
    expect(component.chromeShown()).toBe(true);
    expect(component.chromeVisible()).toBe(false);

    component.closeSearch();
    render();
    expect(component.chromeShown()).toBe(false);
  });

  it('never lets a neutral surface gesture hide selection actions or an open tool', async () => {
    const component = await openBook('book.epub');
    component.pendingSelectionText.set('selected text');
    component.handleSurfaceInteraction();
    expect(component.chromeVisible()).toBe(false);

    component.pendingSelectionText.set(null);
    component.notesOpen.set(true);
    component.handleSurfaceInteraction();
    expect(component.notesOpen()).toBe(true);
    expect(component.chromeVisible()).toBe(false);
    expect(component.chromeShown()).toBe(true);
  });

  it('keeps immersive chrome outside document flow and removes the EPUB inset box', () => {
    const shellCss = readSource('./reader-shell.component.css');
    expect(shellCss).toContain('.reader-layout.immersive .reader-header');
    expect(shellCss).toContain('.reader-layout.immersive .reader-toolbar');
    expect(shellCss).toContain('position: absolute');

    const epubCss = readSource('./epub-reader/epub-reader.component.css');
    expect(epubCss).not.toContain('width: 80%');
    expect(epubCss).not.toContain('height: 90%');
    expect(epubCss).toContain('calc((100% - 80rem) / 2)');
  });
});


describe('ReaderShell UI kit migration (#362)', () => {
  let fixture: ComponentFixture<ReaderShell>;

  beforeEach(() => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(audiobook));
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  it('uses appButton for ordinary shell actions without genericising Reader interactions', async () => {
    const epubBook = { ...audiobook, id: 'book-epub-kit', fileName: 'iliad.epub' } as Book;
    booksGetSpy.mockReturnValue(of(epubBook));

    fixture = await configureReaderShell();
    render();

    const component = fixture.componentInstance;
    component.notesOpen.set(true);
    await mountReader(fixture);
    // The quick note folds to one row until it is opened; open it (before the
    // View settings popover, which a click elsewhere dismisses) so its Save is
    // part of the inventory.
    render();
    (fixture.nativeElement.querySelector('[data-testid="quick-note-open"]') as HTMLButtonElement).click();
    component.typoOpen.set(true);
    component.pendingSelectionText.set('Sing, goddess, the anger of Peleus son Achilles.');
    render();

    // View settings render in the overlay (the shared settings popover), so its
    // Reset is looked for there as well as in the shell.
    const canonicalLabels = [
      ...(fixture.nativeElement.querySelectorAll('button.nostos-button') as NodeListOf<HTMLButtonElement>),
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="typo-panel"] button.nostos-button'),
    ].map((button) => button.textContent?.replace(/\s+/g, ' ').trim() ?? '');

    expect(canonicalLabels).toContain('Cancel');
    // The notes panel keeps its Save; an EPUB selection's actions are now
    // Highlight and Add note (#650), still canonical buttons.
    expect(canonicalLabels.filter((label) => label === 'Save')).toHaveLength(1);
    expect(canonicalLabels).toContain('Highlight');
    expect(canonicalLabels).toContain('Add note');
    expect(canonicalLabels).toContain('Reset');

    // Page input keeps its Reader-owned contract.
    expect(fixture.nativeElement.querySelector('.page-input.nostos-form-control')).toBeNull();

    const template = readSource('./reader-shell.component.html');
    expect(template).not.toContain('class="btn btn-primary"');
    expect(template).not.toContain('class="btn btn-secondary"');

    // The audio transport (play, skip) keeps its own playback contract. Speed
    // and sleep are shared primitives (issue #1200): the playback-speed menu
    // and a nostos-menu, both opened from real buttons.
    const audioTemplate = readSource('./audio-reader/audio-reader.component.html');
    const transportStart = audioTemplate.indexOf('<div class="main-controls">');
    const transportEnd = audioTemplate.indexOf('</div>', transportStart);
    const transportTemplate = audioTemplate.slice(transportStart, transportEnd);
    expect(transportTemplate).not.toContain('appIconButton');
    expect(audioTemplate).toContain('class="play-btn"');
    expect(audioTemplate).toContain('class="skip-btn"');
    expect(audioTemplate).toContain('<nostos-playback-speed-menu');
    expect(audioTemplate).toMatch(/<button\s+appButton[^>]*\[nostosMenuTriggerFor\]="sleepMenu"/);
    expect(audioTemplate).not.toContain('role="button"');
  });

  it('keeps mobile touch floors on custom Reader controls after the migration', () => {
    // Runner: the panel and the notes drawer are their own components now
    // (#1607), each carrying its own phone floor.
    const settingsCss = readSource('./reader-view-settings.component.css');
    expect(settingsCss).toContain('.typo-step,');
    expect(settingsCss).toContain('min-height: var(--control-h-touch)');

    const css = readSource('./reader-shell.component.css');
    const mobileStart = css.indexOf('@media (max-width: 768px)');
    const mobileEnd = css.indexOf('@media (max-width: 360px)');
    const mobile = css.slice(mobileStart, mobileEnd);
    expect(mobile).toContain('.quick-actions button[appButton]');
    expect(mobile).toContain('min-height: var(--control-h-touch)');
  });
});


describe('ReaderShell in-text selection actions (#650, EPUB)', () => {
  let fixture: ComponentFixture<ReaderShell>;
  const anchor = { top: 200, bottom: 220, left: 300, right: 500 };

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    mockMatchMedia();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  async function openBook(fileName = 'iliad.epub') {
    booksGetSpy.mockReturnValue(of({ ...audiobook, id: 'book-sel', fileName } as Book));
    fixture = await configureReaderShell();
    render();
    // The shell marks the reader ready 100 ms after load (see loadBook), which
    // is when activeReader() resolves to the rendered reader.
    await new Promise((resolve) => setTimeout(resolve, 120));
    render();
    return fixture.componentInstance;
  }

  function stub(): EpubReaderStub {
    return fixture.debugElement.query(By.directive(EpubReaderStub)).componentInstance;
  }

  function attachPdfStub(component: ReaderShell): PdfReaderStub {
    const pdf = fixture.debugElement.query(By.directive(PdfReaderStub)).componentInstance as PdfReaderStub;
    component.ready.set(true);
    render();
    return pdf;
  }

  function el(testId: string): HTMLElement | null {
    return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
  }

  async function capture(component: ReaderShell, at: typeof anchor | null = anchor) {
    component.handleSelectionCaptured('Sing, goddess, the anger of Achilles');
    component.handleSelectionAnchored(at);
    render();
  }

  it('desktop: anchors the menu at the selection with Highlight and Add note, and no docked bar', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);

    const menu = el('selection-menu')!;
    expect(menu).not.toBeNull();
    expect(el('selection-bar')).toBeNull();
    expect(el('selection-highlight')).not.toBeNull();
    expect(el('selection-add-note')).not.toBeNull();
    // Below the selection (room below), never over it; clamped horizontally.
    expect(parseFloat(menu.style.top)).toBeGreaterThan(anchor.bottom);
    expect(menu.style.bottom).toBe('');
    const left = parseFloat(menu.style.left);
    const width = parseFloat(menu.style.width);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + width).toBeLessThanOrEqual(1280 - 8);
  });

  it('desktop: opens above the selection when there is no room below, growing away from it', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component, { top: 700, bottom: 760, left: 1200, right: 1270 });

    const menu = el('selection-menu')!;
    expect(menu.style.top).toBe('');
    expect(parseFloat(menu.style.bottom)).toBeGreaterThanOrEqual(800 - 700);
    expect(parseFloat(menu.style.left) + parseFloat(menu.style.width)).toBeLessThanOrEqual(1280 - 8);
  });

  it('desktop: keeps the menu inside the reading area, clear of the header (#1829)', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    const content = fixture.nativeElement.querySelector('.reader-content') as HTMLElement;
    vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(
      { top: 56, bottom: 744, left: 0, right: 1280, width: 1280, height: 688, x: 0, y: 56 } as DOMRect,
    );
    // A long selection from just under the header to near the foot: the
    // viewport counts 118px above it, the reading area only 46px, and 38px
    // below. The menu floats over the text inside the reading area.
    await capture(component, { top: 118, bottom: 690, left: 300, right: 900 });

    const menu = el('selection-menu')!;
    expect(menu.style.top).toBe('');
    expect(parseFloat(menu.style.bottom)).toBe(800 - 736);
    // Its top edge can reach no higher than 8px under the header.
    expect(800 - parseFloat(menu.style.bottom) - parseFloat(menu.style.maxHeight)).toBe(56 + 8);
  });

  it('Highlight saves in one action with no note text', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);

    (el('selection-highlight') as HTMLButtonElement).click();

    expect(stub().commitHighlight).toHaveBeenCalledTimes(1);
    expect(stub().commitHighlight.mock.calls[0]).toEqual(['', expect.any(String)]);
  });

  it('Add note takes the note at the text and saves it with the mark', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);

    (el('selection-add-note') as HTMLButtonElement).click();
    render();
    const input = el('selection-note-input') as HTMLTextAreaElement;
    expect(input).not.toBeNull();
    expect((el('selection-save-note') as HTMLButtonElement).disabled).toBe(true);

    input.value = '  The rage that starts it all.  ';
    input.dispatchEvent(new Event('input'));
    render();
    (el('selection-save-note') as HTMLButtonElement).click();

    expect(stub().commitHighlight).toHaveBeenCalledWith('The rage that starts it all.', expect.any(String), []);

    component.handleNoteCreated({
      id: 'n-new',
      bookId: 'book-sel',
      content: 'The rage that starts it all.',
      cfiRange: 'epubcfi(/6/4!/4/2/1:0)',
      createdAt: '2026-01-01T00:00:00Z',
    });
    render();
    expect(el('selection-menu')).toBeNull();
    expect(component.noteDraft()).toBe('');
  });

  it('Ctrl/Cmd+Enter in the note field saves; plain Enter does not', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);
    component.openNoteDraft();
    component.noteDraft.set('A thought');
    render();
    const input = el('selection-note-input') as HTMLTextAreaElement;

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(stub().commitHighlight).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    expect(stub().commitHighlight).toHaveBeenCalledWith('A thought', expect.any(String), []);
  });

  it('a failed save keeps the menu and the typed note', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);
    component.openNoteDraft();
    component.noteDraft.set('Keep me');
    component.saveNote();

    component.handleCommitFailed();
    render();

    expect(el('selection-menu')).not.toBeNull();
    expect(component.noteDraft()).toBe('Keep me');
    expect(component.highlightSaving()).toBe(false);
  });

  it('the scrim dismisses without saving', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);

    (el('selection-scrim') as HTMLElement).click();
    render();

    expect(stub().discardHighlight).toHaveBeenCalled();
    expect(stub().commitHighlight).not.toHaveBeenCalled();
    expect(el('selection-menu')).toBeNull();
  });

  it('Escape dismisses the menu first, then the overlay stack continues as before', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    component.notesOpen.set(true);
    await capture(component);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    render();
    expect(stub().discardHighlight).toHaveBeenCalled();
    expect(component.pendingSelectionText()).toBeNull();
    expect(component.notesOpen()).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    render();
    expect(component.notesOpen()).toBe(false);
  });

  it('page-turn keys typed into the note field do not turn the page', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);
    component.openNoteDraft();
    render();
    const input = el('selection-note-input') as HTMLTextAreaElement;

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));

    expect(stub().next).not.toHaveBeenCalled();
  });

  it('keeps a captured selection as explicit assistant context without an Ask Nostos shortcut on the selection surface', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);
    const context = TestBed.inject(AssistantContextService);

    expect(context.context().selectedText).toBe('Sing, goddess, the anger of Achilles');
    expect(el('selection-ask-nostos')).toBeNull();
    expect(el('selection-menu')).not.toBeNull();
  });

  it('does not show Ask Nostos on the docked selection bar regardless of assistant availability', async () => {
    const component = await openBook();
    const assistant = TestBed.inject(AssistantService);
    const available = assistant.surfaceAvailable as unknown as {
      mockReturnValue(value: boolean): void;
    };
    available.mockReturnValue(true);

    component.dockedLayout.set(true);
    await capture(component);
    render();

    expect(el('selection-copy')).not.toBeNull();
    expect(el('selection-ask-nostos')).toBeNull();
    expect(el('selection-highlight')).not.toBeNull();

    available.mockReturnValue(false);
    render();
    expect(el('selection-ask-nostos')).toBeNull();
    expect(el('selection-highlight')).not.toBeNull();
  });

  it('keeps a pending selection behind Ask Nostos until a second Escape dismisses it', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);

    const assistant = TestBed.inject(AssistantService);
    const isOpen = assistant.isOpen as unknown as {
      mockReturnValue(value: boolean): void;
    };
    isOpen.mockReturnValue(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    render();
    expect(component.pendingSelectionText()).toBe('Sing, goddess, the anger of Achilles');
    expect(el('selection-menu')).not.toBeNull();

    isOpen.mockReturnValue(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    render();
    expect(component.pendingSelectionText()).toBeNull();
    expect(el('selection-menu')).toBeNull();
  });

  it('does not turn the page from keyboard input while selection actions are pending', async () => {
    const component = await openBook();
    await capture(component);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    render();

    expect(stub().next).not.toHaveBeenCalled();
    expect(component.pendingSelectionText()).toBe('Sing, goddess, the anger of Achilles');
  });

  it('phones keep the docked bar, with Add note, and no scrim over the page', async () => {
    const component = await openBook();
    component.dockedLayout.set(true);
    await capture(component);

    expect(el('selection-menu')).toBeNull();
    expect(el('selection-scrim')).toBeNull();
    const bar = el('selection-bar')!;
    expect(bar).not.toBeNull();
    expect(el('selection-copy')).not.toBeNull();
    expect(el('selection-ask-nostos')).toBeNull();
    expect(el('selection-pen-picker')).not.toBeNull();
    expect(el('selection-add-note')).not.toBeNull();
    expect(el('selection-highlight')).not.toBeNull();

    (el('selection-add-note') as HTMLButtonElement).click();
    render();
    expect(bar.classList.contains('has-note')).toBe(true);
    expect(el('selection-note-input')).not.toBeNull();
  });

  it('phones: the docked bar reads quote + labelled utilities on row 1, pen picker + decisions on row 2 (#1722)', async () => {
    const component = await openBook();
    // The EPUB stub does not implement passages by default; this test is about
    // the action's placement, so give it one.
    (stub() as unknown as { passageMarkFromSelection?: () => null }).passageMarkFromSelection = () => null;
    component.dockedLayout.set(true);
    await capture(component);
    render();

    const bar = el('selection-bar')!;
    const quoteRow = bar.querySelector('.selection-quote-row')!;
    expect(quoteRow.querySelector('.selected-text')?.textContent).toContain('Sing, goddess');

    const utilities = quoteRow.querySelector('.selection-utilities')!;
    expect(utilities.contains(el('selection-copy'))).toBe(true);
    expect(utilities.contains(el('selection-more'))).toBe(true);
    expect(utilities.querySelectorAll('button')).toHaveLength(2);
    expect(el('selection-copy')!.textContent).toContain('Copy');
    expect(el('selection-more')!.textContent).toContain('More');

    const decisions = bar.querySelector('.selection-decisions')!;
    expect(decisions.contains(el('selection-pen-picker'))).toBe(true);
    for (const id of ['selection-cancel', 'selection-add-note', 'selection-highlight']) {
      expect(decisions.contains(el(id)), `${id} stays a decision`).toBe(true);
    }

    // The fixed/auto-placed 44px grid that dropped Ask onto its own row is gone.
    const css = readSource('./reader-shell.component.css');
    expect(css).not.toContain('grid-template-columns: 44px 44px minmax(0, 1fr) minmax(0, 1fr)');
  });

  it('phones: Mark passage lives in the shared More menu, and a note hides utilities and pen picker (#1722)', async () => {
    const component = await openBook();
    (stub() as unknown as { passageMarkFromSelection?: () => null }).passageMarkFromSelection = () => null;
    component.dockedLayout.set(true);
    await capture(component);
    render();

    const more = el('selection-more') as HTMLButtonElement;
    expect(more).not.toBeNull();
    expect(more.getAttribute('aria-label')).toBe('More selection actions');
    // The occasional, two-step action no longer costs the bar a third button.
    expect(el('selection-mark-passage')).toBeNull();

    more.click();
    render();
    const mark = [...document.querySelectorAll<HTMLElement>('.nostos-menu-item')]
      .find((node) => node.dataset['testid'] === 'selection-mark-passage');
    expect(mark?.textContent).toContain('Mark passage');
    document.querySelectorAll('.cdk-overlay-container').forEach((node) => node.remove());

    // Writing a note keeps only the quote, the field and Cancel + Save note.
    component.openNoteDraft();
    render();
    const bar = el('selection-bar')!;
    expect(bar.querySelector('.selection-utilities')).toBeNull();
    expect(el('selection-pen-picker')).toBeNull();
    expect(el('selection-add-note')).toBeNull();
    expect(el('selection-save-note')).not.toBeNull();
  });

  it('docked bar: the pen picker selects the colour without saving; Highlight saves in it', async () => {
    const component = await openBook();
    component.dockedLayout.set(true);
    await capture(component);

    const picker = el('selection-pen-picker') as HTMLButtonElement;
    expect(picker.getAttribute('aria-label')).toBe('Highlight colour: Sage');
    picker.click();
    render();

    const rose = document.querySelector<HTMLButtonElement>('[data-testid="selection-pen-rose"]')!;
    expect(rose).not.toBeNull();
    rose.click();
    render();

    expect(component.highlightColour()).toBe('rose');
    expect(picker.getAttribute('aria-label')).toBe('Highlight colour: Rose');
    expect(stub().commitHighlight).not.toHaveBeenCalled();
    expect(component.pendingSelectionText()).not.toBeNull();
    expect(el('selection-bar')).not.toBeNull();

    (el('selection-highlight') as HTMLButtonElement).click();
    render();
    expect(stub().commitHighlight).toHaveBeenCalledTimes(1);
    expect(stub().commitHighlight).toHaveBeenCalledWith('', 'rose');

    component.highlightSaving.set(false);
    component.openNoteDraft();
    render();
    expect(el('selection-pen-picker')).toBeNull();
  });

  it('docked bar: the header steps aside, and the pager stays, while a passage is offered with the chrome showing (#1344)', async () => {
    const component = await openBook();
    component.dockedLayout.set(true);
    component.chromeVisible.set(true);
    render();
    const header = el('reader-chrome-top')!;
    const pager = el('reader-chrome-bottom')!;
    expect(header.hasAttribute('inert')).toBe(false);

    await capture(component);
    expect(component.chromeShown()).toBe(true);
    expect(component.headerShown()).toBe(false);
    expect(header.hasAttribute('inert')).toBe(true);
    expect(el('reader-layout')!.classList.contains('selection-docked')).toBe(true);
    // The pager no longer shares the bar's edge and stays.
    expect(pager.hasAttribute('inert')).toBe(false);

    component.discardHighlight();
    render();
    expect(component.headerShown()).toBe(true);
    expect(header.hasAttribute('inert')).toBe(false);
    expect(el('reader-layout')!.classList.contains('selection-docked')).toBe(false);
  });

  it('a touch selection under the top bar slides the page clear of it, and drops the shift with the offer (#1344)', async () => {
    const component = await openBook();
    component.dockedLayout.set(true);
    await capture(component);
    const bar = el('selection-bar')!;
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ bottom: 150 } as DOMRect);

    component.handleSelectionTouchRect({ top: 90, bottom: 110, left: 10, right: 100 });
    await new Promise((r) => setTimeout(r, 5));
    expect(component.selectionShift()).toBe(72);
    expect(component.selectionShiftTransform()).toBe('translateY(72px)');

    // A selection already below the bar needs no shift.
    component.handleSelectionTouchRect({ top: 400, bottom: 420, left: 10, right: 100 });
    await new Promise((r) => setTimeout(r, 5));
    expect(component.selectionShift()).toBe(0);
    expect(component.selectionShiftTransform()).toBeNull();

    component.handleSelectionTouchRect({ top: 90, bottom: 110, left: 10, right: 100 });
    await new Promise((r) => setTimeout(r, 5));
    component.discardHighlight();
    expect(component.selectionShift()).toBe(0);
  });

  it('clips reader wrappers instead of creating programmatic scroll containers and pins top bars to --reader-viewport-top (#1833)', () => {
    const shellCss = readSource('./reader-shell.component.css');
    const floatingCss = readSource('./reader-floating-surface.css');
    const epubCss = readSource('./epub-reader/epub-reader.component.css');

    expect(shellCss).toMatch(/:host\s*\{[^}]*overflow:\s*clip;/s);
    expect(shellCss).toMatch(/\.reader-body\s*\{[^}]*overflow:\s*clip;/s);
    expect(shellCss).toContain('--reader-viewport-top: 0px;');
    expect(floatingCss).toContain('top: var(--reader-viewport-top, 0px);');
    expect(epubCss).toContain('overflow: clip !important;');
  });

  it('a tap on the page drops the offered passage, but never a note being written', async () => {
    const component = await openBook();
    component.dockedLayout.set(true);
    await capture(component, null);

    component.openNoteDraft();
    component.noteDraft.set('Half-written');
    component.handleSelectionDismissed();
    expect(stub().discardHighlight).not.toHaveBeenCalled();
    expect(component.pendingSelectionText()).not.toBeNull();

    component.noteDraftOpen.set(false);
    component.handleSelectionDismissed();
    expect(stub().discardHighlight).toHaveBeenCalledTimes(1);
    expect(component.pendingSelectionText()).toBeNull();
  });

  it('a touch selection offered again as its handles move keeps the note being typed', async () => {
    const component = await openBook();
    component.dockedLayout.set(true);
    await capture(component, null);
    component.openNoteDraft();
    component.noteDraft.set('Half-written');

    component.handleSelectionCaptured('Sing, goddess, the anger of Achilles son of Peleus');
    render();

    expect(component.noteDraftOpen()).toBe(true);
    expect(component.noteDraft()).toBe('Half-written');
    expect(component.pendingSelectionText()).toContain('son of Peleus');
  });

  it('an unmeasurable selection docks the menu instead of guessing a position', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component, null);

    expect(el('selection-menu')).toBeNull();
    expect(el('selection-bar')).not.toBeNull();
  });

  it('a page turn docks an anchored menu and keeps the typed note', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);
    component.openNoteDraft();
    component.noteDraft.set('Half-written');
    render();
    expect(el('selection-menu')).not.toBeNull();

    stub().progress.set({ label: 'Page 2', percentage: 10 });
    render();

    expect(el('selection-menu')).toBeNull();
    expect(el('selection-bar')).not.toBeNull();
    expect(component.noteDraft()).toBe('Half-written');
  });

  it('PDF exposes Copy, Highlight and Add note through the same compact surface', async () => {
    const component = await openBook('being-and-time.pdf');
    const pdf = attachPdfStub(component);
    component.dockedLayout.set(false);
    component.handleSelectionCaptured('A PDF passage');
    render();

    expect(el('selection-menu')).toBeNull();
    expect(el('selection-copy')).not.toBeNull();
    expect(el('selection-ask-nostos')).toBeNull();
    expect(el('selection-pen-picker')).not.toBeNull();
    expect(el('selection-add-note')).not.toBeNull();
    expect(el('selection-highlight')).not.toBeNull();

    (el('selection-add-note') as HTMLButtonElement).click();
    component.noteDraft.set('A note on this PDF passage.');
    render();
    (el('selection-save-note') as HTMLButtonElement).click();

    expect(pdf.commitHighlight).toHaveBeenCalledWith('A note on this PDF passage.', expect.any(String), []);
    expect(el('selection-bar')!.classList.contains('epub-actions')).toBe(false);
  });

  it('Escape dismisses the pending PDF contextual surface without saving', async () => {
    const component = await openBook('being-and-time.pdf');
    const pdf = attachPdfStub(component);
    component.handleSelectionCaptured('A PDF passage');
    render();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    render();

    expect(component.pendingSelectionText()).toBeNull();
    expect(pdf.discardHighlight).toHaveBeenCalledTimes(1);
    expect(pdf.commitHighlight).not.toHaveBeenCalled();
    expect(el('selection-bar')).toBeNull();
  });

  it('renders a PDF outline in the shared Contents drawer and jumps on choice', async () => {
    const component = await openBook('being-and-time.pdf');
    const pdf = attachPdfStub(component);
    pdf.toc.set([
      { label: 'Preface', target: 3 },
      { label: 'Part One', target: 10, children: [{ label: 'Chapter 1', target: 12 }] },
    ]);
    pdf.currentLocationTarget.set(12);
    component.toggleToc();
    render();

    const panel = fixture.nativeElement.querySelector('.toc-panel') as HTMLElement;
    expect(panel.classList).toContain('open');
    expect(Array.from(panel.querySelectorAll('.toc-item')).map((row) => row.textContent?.trim())).toEqual([
      'Preface',
      'Part One',
      'Chapter 1',
    ]);
    expect(panel.querySelector('.toc-item.active')?.textContent).toContain('Chapter 1');

    (panel.querySelectorAll('.toc-item')[1] as HTMLButtonElement).click();
    render();
    expect(pdf.goTo).toHaveBeenCalledWith(10);
    expect(component.tocOpen()).toBe(false);
  });

  // --- #657: desktop polish -------------------------------------------------

  function stubClipboard(writeText: (text: string) => Promise<void>) {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  }

  it('desktop: shows the whole short passage in a quote, not a 60-character slice', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    const passage =
      'Sing, goddess, the anger of Peleus son Achilles and its devastation, which put pains thousandfold upon the Achaians.';
    component.handleSelectionCaptured(passage);
    component.handleSelectionAnchored(anchor);
    render();

    const quote = el('selection-menu')!.querySelector('.selection-quote.selected-text')!;
    expect(quote.textContent!.trim()).toBe(passage);
  });

  it('desktop: focuses Highlight without the keyboard ring until a key is pressed', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const primary = el('selection-menu')!.querySelector('.selection-primary') as HTMLButtonElement;
    expect(document.activeElement).toBe(primary);
    expect(primary.hasAttribute('data-pointer-focus')).toBe(true);

    primary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(primary.hasAttribute('data-pointer-focus')).toBe(false);
    expect(readSource('./reader-selection-surface.component.css')).toContain(
      '.selection-menu .selection-primary[data-pointer-focus]:focus-visible',
    );
  });

  it('desktop: compact controls — a Copy icon action in the utility rail, a ghost Cancel, no touch floor', async () => {
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);

    const copy = el('selection-copy') as HTMLButtonElement;
    expect(copy).not.toBeNull();
    expect(copy.getAttribute('aria-label')).toBe('Copy text');
    expect(el('selection-menu')!.querySelector('.selection-utility-rail')?.contains(copy)).toBe(true);
    expect(el('selection-cancel')!.classList.contains('nostos-button--ghost')).toBe(true);

    const css = readSource('./reader-selection-surface.component.css');
    expect(css).toContain('.highlight-confirmation .reader-confirm-action {');
    expect(css).not.toMatch(/^\.reader-confirm-action \{/m);
  });

  it('phones share the ghost Cancel and keep labelled Copy and compact pen picker in the docked bar', async () => {
    const component = await openBook();
    component.dockedLayout.set(true);
    await capture(component);

    expect(el('selection-copy')).not.toBeNull();
    expect(el('selection-copy')?.getAttribute('aria-label')).toBe('Copy text');
    expect(el('selection-pen-picker')).not.toBeNull();
    expect(el('selection-cancel')!.classList.contains('nostos-button--ghost')).toBe(true);
  });

  it('Copy copies the full passage, confirms with a toast and closes without saving', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    const component = await openBook();
    const toast = TestBed.inject(ToastService);
    const success = vi.spyOn(toast, 'success');
    component.dockedLayout.set(false);
    await capture(component);

    (el('selection-copy') as HTMLButtonElement).click();
    await Promise.resolve();
    render();

    expect(writeText).toHaveBeenCalledWith('Sing, goddess, the anger of Achilles');
    expect(success).toHaveBeenCalledWith('Text copied');
    expect(stub().discardHighlight).toHaveBeenCalled();
    expect(stub().commitHighlight).not.toHaveBeenCalled();
    expect(el('selection-menu')).toBeNull();
  });

  it('Ctrl/Cmd+C copies the captured passage while the menu is open', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);

    const event = new KeyboardEvent('keydown', { key: 'c', metaKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(writeText).toHaveBeenCalledWith('Sing, goddess, the anger of Achilles');
  });

  it('Ctrl+C in the note field is left to the field', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    const component = await openBook();
    component.dockedLayout.set(false);
    await capture(component);
    component.openNoteDraft();
    render();
    const input = el('selection-note-input') as HTMLTextAreaElement;

    const event = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('a failed copy keeps the menu open and reports the failure', async () => {
    stubClipboard(() => Promise.reject(new Error('denied')));
    const component = await openBook();
    const error = vi.spyOn(TestBed.inject(ToastService), 'error');
    component.dockedLayout.set(false);
    await capture(component);

    component.copySelection();
    await Promise.resolve();
    await Promise.resolve();
    render();

    expect(error).toHaveBeenCalledWith('Could not copy the passage');
    expect(el('selection-menu')).not.toBeNull();
  });
});

describe('selectionPreview (#657)', () => {
  it('returns short passages whole, with whitespace folded', () => {
    expect(selectionPreview('  Sing,\n\n goddess  ')).toBe('Sing, goddess');
    expect(selectionPreview(null)).toBe('');
  });

  it('cuts a long passage at a word boundary with an ellipsis', () => {
    const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    const preview = selectionPreview(words, 50);
    expect(preview.endsWith('…')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(51);
    expect(preview.slice(0, -1).split(' ').every((w) => /^word\d+$/.test(w))).toBe(true);
  });
});

describe('ReaderShell highlight card: a saved highlight opened from the page', () => {
  let fixture: ComponentFixture<ReaderShell>;
  const anchor = { top: 200, bottom: 220, left: 300, right: 500 };
  const CFI_OLD = 'epubcfi(/6/4!/4/2/1:0)';
  const CFI_NEW = 'epubcfi(/6/4!/4/2/1:6)';

  function note(overrides: Partial<Note>): Note {
    return {
      id: 'n-1',
      bookId: 'book-hl',
      content: '',
      cfiRange: CFI_OLD,
      selectedText: 'Sing, goddess, the anger of Achilles',
      createdAt: '2026-01-01T00:00:00Z',
      highlightColour: 'sage',
      ...overrides,
    };
  }

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    mockMatchMedia();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  async function openBook(fileName = 'iliad.epub', notes: Note[] = []) {
    booksGetSpy.mockReturnValue(of({ ...audiobook, id: 'book-hl', fileName } as Book));
    fixture = await configureReaderShell();
    render();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const component = fixture.componentInstance;
    component.dbNotes.set(notes);
    render();
    return component;
  }

  function epub(): EpubReaderStub {
    return fixture.debugElement.query(By.directive(EpubReaderStub)).componentInstance;
  }

  function notesService() {
    return TestBed.inject(NotesService) as unknown as {
      update: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
  }

  function el(testId: string): HTMLElement | null {
    return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
  }

  function activate(component: ReaderShell, ...identifiers: string[]) {
    component.handleHighlightActivated(identifiers.map((identifier) => ({ identifier, anchor })));
    render();
  }

  it('desktop: opens at the mark with the passage, its note, its pen and the actions', async () => {
    const component = await openBook('iliad.epub', [note({ content: 'Rage as the first word.' })]);
    component.dockedLayout.set(false);
    activate(component, CFI_OLD);

    const card = el('highlight-card')!;
    expect(card).not.toBeNull();
    expect(card.classList).toContain('selection-menu');
    // Below the mark, never over it, like the selection menu.
    expect(parseFloat(card.style.top)).toBeGreaterThan(anchor.bottom);
    expect(card.textContent).toContain('Sing, goddess, the anger of Achilles');
    expect(el('highlight-card-note')!.textContent).toContain('Rage as the first word.');
    expect(el('highlight-card-pen-sage')!.getAttribute('aria-pressed')).toBe('true');
    expect(el('highlight-card-edit')!.textContent).toContain('Edit note');
    expect(el('highlight-card-copy')).not.toBeNull();
    expect(el('highlight-card-ask-nostos')).not.toBeNull();
    expect(el('highlight-card-show-in-notes')).not.toBeNull();
    expect(el('highlight-card-delete')).not.toBeNull();

    (el('highlight-card-close') as HTMLButtonElement).click();
    render();
    expect(el('highlight-card')).toBeNull();
  });

  it('opens the newest of overlapping highlights, and the same tap again closes it', async () => {
    const component = await openBook('iliad.epub', [
      note({ id: 'old', cfiRange: CFI_OLD, content: 'older', createdAt: '2026-01-01T00:00:00Z' }),
      note({ id: 'new', cfiRange: CFI_NEW, content: 'newer', createdAt: '2026-03-01T00:00:00Z' }),
    ]);
    component.dockedLayout.set(false);
    activate(component, CFI_OLD, CFI_NEW);

    expect(component.highlightCard()?.noteId).toBe('new');
    expect(el('highlight-card-note')!.textContent).toContain('newer');

    activate(component, CFI_OLD, CFI_NEW);
    expect(el('highlight-card')).toBeNull();
  });

  it('matches a PDF hit by note id, the identifier the PDF reader marks by', async () => {
    const component = await openBook('iliad.pdf', [
      note({ id: 'pdf-note', cfiRange: '{"pageNumber":3,"rects":[]}', content: 'margin' }),
    ]);
    component.dockedLayout.set(false);
    activate(component, 'pdf-note');
    expect(component.activeHighlight()?.id).toBe('pdf-note');
  });

  it('ignores a hit on a highlight it has no note for', async () => {
    const component = await openBook('iliad.epub', []);
    activate(component, CFI_OLD);
    expect(component.highlightCard()).toBeNull();
  });

  it('a highlight with no note offers Add note, and saving it redraws the mark with its note rule', async () => {
    const component = await openBook('iliad.epub', [note({ content: '' })]);
    component.dockedLayout.set(false);
    activate(component, CFI_OLD);
    expect(el('highlight-card-note')).toBeNull();

    const edit = el('highlight-card-edit') as HTMLButtonElement;
    expect(edit.textContent).toContain('Add note');
    edit.click();
    render();

    const saved = note({ content: 'Why rage?' });
    notesService().update.mockReturnValue(of(saved));
    const input = el('highlight-card-input') as HTMLTextAreaElement;
    input.value = '  Why rage?  ';
    input.dispatchEvent(new Event('input'));
    render();
    (el('highlight-card-save') as HTMLButtonElement).click();
    render();

    // Only the text is sent: the passage and the pen are left as stored.
    expect(notesService().update).toHaveBeenCalledWith('n-1', { content: 'Why rage?', topics: [] });
    expect(epub().recolourHighlight).toHaveBeenCalledWith(saved, 'sage');
    expect(component.dbNotes()[0].content).toBe('Why rage?');
    expect(el('highlight-card-input')).toBeNull();
    expect(el('highlight-card-note')!.textContent).toContain('Why rage?');
  });

  it('clearing the text removes the note and keeps the highlight', async () => {
    const component = await openBook('iliad.epub', [note({ content: 'Old thought' })]);
    component.dockedLayout.set(false);
    activate(component, CFI_OLD);
    component.editHighlightNote();
    component.highlightNoteDraft.set('   ');
    render();

    expect(el('highlight-card-save')!.textContent).toContain('Remove note');
    notesService().update.mockReturnValue(of(note({ content: '' })));
    (el('highlight-card-save') as HTMLButtonElement).click();

    expect(notesService().update).toHaveBeenCalledWith('n-1', { content: '', topics: [] });
    expect(notesService().delete).not.toHaveBeenCalled();
  });

  it('toasts a failed note edit from the notes panel instead of losing it silently', async () => {
    const component = await openBook('iliad.epub', [note({ content: 'Old thought' })]);
    const error = vi.spyOn(TestBed.inject(ToastService), 'error');
    notesService().update.mockReturnValue(throwError(() => new Error('offline')));

    component.onUpdateNote({ id: 'n-1', content: 'New words' });

    expect(error).toHaveBeenCalledWith('Could not save the note. Try again.');
    expect(component.dbNotes()[0].content).toBe('Old thought');
    expect(component.noteActions.busy().has('n-1')).toBe(false);
  });

  it('says the notes could not be loaded, with Try again, instead of "No notes yet"', async () => {
    const component = await openBook('iliad.epub', []);
    const list = TestBed.inject(NotesService) as unknown as { list: ReturnType<typeof vi.fn> };
    list.list.mockReturnValueOnce(throwError(() => new Error('offline')));

    component.loadNotes();
    render();

    const panel = fixture.nativeElement.querySelector('.notes-panel') as HTMLElement;
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain('Your notes could not be loaded.');
    expect(panel.textContent).not.toContain('No notes yet.');

    list.list.mockReturnValueOnce(of([note({ content: 'Back' })]));
    (panel.querySelector('[role="alert"] button') as HTMLButtonElement).click();
    render();
    expect(component.notesFailed()).toBe(false);
    expect(component.dbNotes()).toHaveLength(1);
  });

  it('keeps the draft when the save fails', async () => {
    const component = await openBook('iliad.epub', [note({ content: '' })]);
    activate(component, CFI_OLD);
    component.editHighlightNote();
    component.highlightNoteDraft.set('Unsaved thought');
    notesService().update.mockReturnValue(throwError(() => new Error('offline')));

    component.saveHighlightNote();

    expect(component.highlightNoteEditing()).toBe(true);
    expect(component.highlightNoteDraft()).toBe('Unsaved thought');
    expect(component.highlightNoteSaving()).toBe(false);
  });

  it('a pen dot recolours the highlight at once, keeping its note', async () => {
    const component = await openBook('iliad.epub', [note({ content: 'kept' })]);
    component.dockedLayout.set(false);
    activate(component, CFI_OLD);
    const recoloured = note({ content: 'kept', highlightColour: 'rose' });
    notesService().update.mockReturnValue(of(recoloured));

    (el('highlight-card-pen-rose') as HTMLButtonElement).click();

    expect(notesService().update).toHaveBeenCalledWith(
      'n-1',
      expect.objectContaining({ content: 'kept', highlightColour: 'rose' }),
    );
    expect(epub().recolourHighlight).toHaveBeenCalledWith(recoloured, 'rose');
  });

  it('a pending selection owns the page: no card opens, and a new selection closes an open one', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    component.handleSelectionCaptured('another passage');
    activate(component, CFI_OLD);
    expect(component.highlightCard()).toBeNull();

    component.discardHighlight();
    activate(component, CFI_OLD);
    expect(component.highlightCard()).not.toBeNull();
    component.handleSelectionCaptured('another passage');
    expect(component.highlightCard()).toBeNull();
  });

  it('a tap elsewhere on the page closes the card and does not toggle the chrome', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    activate(component, CFI_OLD);
    const chrome = component.chromeVisible();

    component.handleSurfaceInteraction();

    expect(component.highlightCard()).toBeNull();
    expect(component.chromeVisible()).toBe(chrome);
  });

  it('a tap elsewhere leaves a note being written alone', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    activate(component, CFI_OLD);
    component.editHighlightNote();
    component.handleSurfaceInteraction();
    expect(component.highlightCard()).not.toBeNull();
  });

  it('Escape leaves the note being written first, then the card', async () => {
    const component = await openBook('iliad.epub', [note({ content: 'x' })]);
    activate(component, CFI_OLD);
    component.editHighlightNote();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.highlightNoteEditing()).toBe(false);
    expect(component.highlightCard()).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.highlightCard()).toBeNull();
  });

  it('a page turn closes the card, since its passage has left the page', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    activate(component, CFI_OLD);
    epub().progress.set({ label: 'Page 2', percentage: 2 });
    render();
    expect(component.highlightCard()).toBeNull();
  });

  it('phone: docks at the top in place of the header (#1344)', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    component.dockedLayout.set(true);
    component.chromeVisible.set(true);
    activate(component, CFI_OLD);

    const card = el('highlight-card')!;
    expect(card.classList).toContain('highlight-card-docked');
    expect(card.classList).not.toContain('selection-menu');
    expect(component.headerShown()).toBe(false);
  });

  it('Delete asks first, and closes the card once the highlight is gone', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    component.dockedLayout.set(false);
    activate(component, CFI_OLD);
    notesService().delete.mockReturnValue(of(undefined));

    (el('highlight-card-delete') as HTMLButtonElement).click();
    render();
    expect(component.noteActions.deleteIds()).toEqual(['n-1']);
    expect(notesService().delete).not.toHaveBeenCalled();
    // The Brain's one dialog, worded for a highlight: no second confirm in the reader.
    expect(document.querySelectorAll('.confirm-modal-card').length).toBe(1);
    expect(document.querySelector('.confirm-modal-card')!.textContent).toContain('Delete this highlight?');
    expect(document.querySelector('.confirm-modal-card .btn-confirm')!.textContent).toContain('Delete highlight');

    component.noteActions.confirmDelete();
    render();
    expect(notesService().delete).toHaveBeenCalledWith('n-1');
    expect(epub().removeHighlight).toHaveBeenCalledWith(CFI_OLD);
    expect(el('highlight-card')).toBeNull();
    expect(component.highlightCard()).toBeNull();
  });

  it('steps aside for a reader tool opened over the page, unless a note is being written', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    activate(component, CFI_OLD);
    component.toggleToc();
    expect(component.highlightCard()).toBeNull();
    component.toggleToc();

    activate(component, CFI_OLD);
    component.editHighlightNote();
    component.toggleNotes();
    expect(component.highlightCard()).not.toBeNull();
  });

  it('Show in notes opens Notes & Highlights at that note', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    activate(component, CFI_OLD);

    component.showActiveHighlightInNotes();
    render();

    expect(component.highlightCard()).toBeNull();
    expect(component.notesOpen()).toBe(true);
    expect(component.flashedNoteId()).toBe('n-1');
    const card = fixture.nativeElement.querySelector('.notes-panel [data-note-id="n-1"]');
    expect(card?.classList).toContain('is-flashed');
  });

  it('the notes panel shows each note as the Brain does, with its topics, and acts through the reader (#1191)', async () => {
    const component = await openBook('iliad.epub', []);
    const service = TestBed.inject(NotesService) as unknown as Record<string, ReturnType<typeof vi.fn>>;
    service['list'].mockReturnValue(of([note({ content: 'Rage first.' })]));
    service['browse'].mockReturnValue(of({ items: [{ id: 'n-1', topicNames: ['wrath'] }], totalCount: 1 }));
    service['update'].mockReturnValue(of(note({ content: 'Rage, first of all.' })));
    component.loadNotes();
    render();

    const item = fixture.debugElement.query(By.css('.notes-panel app-note-item')).componentInstance as {
      note: () => { id: string; topicNames: string[]; content: string };
      inBook: () => boolean;
      showBook: () => boolean;
      showMoreFromBook: () => boolean;
      canSelect: () => boolean;
      jumpRequested: { emit: () => void };
      deleteRequested: { emit: () => void };
      edited: { emit: (edit: unknown) => void };
    };
    expect(item.note()).toMatchObject({ id: 'n-1', content: 'Rage first.', topicNames: ['wrath'] });
    expect(service['browse']).toHaveBeenCalledWith({ bookId: 'book-hl', limit: 200, offset: 0 });
    expect([item.inBook(), item.showBook(), item.showMoreFromBook(), item.canSelect()]).toEqual([true, false, false, false]);

    const jump = vi.spyOn(component, 'onJumpToNote');
    item.jumpRequested.emit();
    expect(jump).toHaveBeenCalledWith(expect.objectContaining({ id: 'n-1' }));

    item.deleteRequested.emit();
    expect(component.noteActions.deleteIds()).toEqual(['n-1']);

    item.edited.emit({ id: 'n-1', content: 'Rage, first of all.' });
    expect(service['update']).toHaveBeenCalledWith('n-1', expect.objectContaining({ content: 'Rage, first of all.' }));
    expect(service['get']).toHaveBeenCalledWith('n-1');
  });

  it('lists the notes of the other editions in a collapsed group, never on the page (#1302)', async () => {
    const component = await openBook('iliad.epub', []);
    const service = TestBed.inject(NotesService) as unknown as Record<string, ReturnType<typeof vi.fn>>;
    service['list'].mockReturnValue(of([note({ content: 'Mine.' })]));
    service['browse'].mockReturnValue(of({
      items: [
        { id: 'n-1', bookId: 'book-hl', topicNames: [], bookFormat: 'audiobook' },
        { id: 'n-2', bookId: 'book-other', topicNames: [], bookFormat: 'physical', content: 'On paper', createdAt: '2026-01-02T00:00:00Z' },
        { id: 'n-3', bookId: 'book-other', topicNames: [], bookFormat: 'physical', content: 'Again', createdAt: '2026-01-03T00:00:00Z' },
      ],
      totalCount: 3,
    }));
    component.book.set({ ...component.book()!, id: 'book-hl', workId: 'work-1', otherEditions: [{ id: 'book-other', type: 'physical' }] } as never);
    component.loadNotes();
    render();

    expect(service['browse']).toHaveBeenCalledWith({ workId: 'work-1', limit: 200, offset: 0 });
    expect(component.dbNotes().map((n) => n.id)).toEqual(['n-1']);
    const toggle = fixture.nativeElement.querySelector('.notes-other-toggle') as HTMLButtonElement;
    expect(toggle.textContent).toContain('2 from the physical copy');
    expect(fixture.nativeElement.querySelectorAll('.notes-panel app-note-item')).toHaveLength(1);

    toggle.click();
    render();

    const others = fixture.debugElement.queryAll(By.css('#notes-other-list app-note-item'));
    expect(others.map((o) => o.nativeElement.getAttribute('data-note-id'))).toEqual(['n-2', 'n-3']);
    expect(others.map((o) => o.componentInstance.showFormat())).toEqual([true, true]);
    expect(others.map((o) => o.componentInstance.inBook())).toEqual([false, false]);
  });

  it('shows no group for a book with one edition (#1302)', async () => {
    const component = await openBook('iliad.epub', []);
    component.loadNotes();
    render();

    expect(fixture.nativeElement.querySelector('.notes-other')).toBeNull();
  });

  it('gives Ask Nostos the opened passage as its context', async () => {
    const component = await openBook('iliad.epub', [note({})]);
    activate(component, CFI_OLD);
    const context = TestBed.inject(AssistantContextService);
    expect(context.context().selectedText).toBe('Sing, goddess, the anger of Achilles');

    component.askNostosAboutHighlight();
    expect(TestBed.inject(AssistantService).requestSurfaceOpen).toHaveBeenCalled();
  });
});

describe('ReaderShell reads the notes of a book once (#1319)', () => {
  let fixture: ComponentFixture<ReaderShell>;
  const CFI = 'epubcfi(/6/4!/4/2/1:0)';

  const note = (overrides: Partial<Note>): Note => ({
    id: 'n-1',
    bookId: 'book-1319',
    content: '',
    cfiRange: CFI,
    selectedText: 'Sing, goddess',
    createdAt: '2026-01-01T00:00:00Z',
    highlightColour: 'sage',
    ...overrides,
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  function service() {
    return TestBed.inject(NotesService) as unknown as Record<string, ReturnType<typeof vi.fn>>;
  }

  function epub(): EpubReaderStub {
    return fixture.debugElement.query(By.directive(EpubReaderStub)).componentInstance;
  }

  async function openBook(existing: Note[] = []) {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of({ ...audiobook, id: 'book-1319', fileName: 'iliad.epub' } as Book));
    fixture = await configureReaderShell();
    service()['list'].mockReturnValue(of([...existing]));
    render();
    await new Promise((resolve) => setTimeout(resolve, 120));
    render();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    localStorage.clear();
    mockMatchMedia();
  });

  it('opening a book reads its notes and their topics once, and hands the list to the page reader', async () => {
    const component = await openBook([note({ id: 'a' }), note({ id: 'b', cfiRange: 'epubcfi(/6/8)' })]);

    expect(service()['list']).toHaveBeenCalledTimes(1);
    expect(service()['browse']).toHaveBeenCalledTimes(1);
    expect(epub().notes()?.map((n) => n.id)).toEqual(['b', 'a']);
    expect(component.notesLoaded()).toBe(true);
  });

  it('the page reader gets no list until the notes are in', async () => {
    booksGetSpy.mockReturnValue(of({ ...audiobook, id: 'book-1319', fileName: 'iliad.epub' } as Book));
    fixture = await configureReaderShell();
    const pending = new Subject<Note[]>();
    service()['list'].mockReturnValue(pending);
    render();
    await new Promise((resolve) => setTimeout(resolve, 120));
    render();
    expect(epub().notes()).toBeNull();

    pending.next([note({})]);
    render();
    expect(epub().notes()?.map((n) => n.id)).toEqual(['n-1']);
  });

  it('a highlight joins the list from the save, with no reload of the notes', async () => {
    const component = await openBook([note({ id: 'old' })]);
    service()['list'].mockClear();
    service()['browse'].mockClear();

    component.handleNoteCreated(note({ id: 'fresh', cfiRange: 'epubcfi(/6/10)' }));
    render();

    expect(component.dbNotes().map((n) => n.id)).toEqual(['fresh', 'old']);
    expect(service()['list']).not.toHaveBeenCalled();
    expect(service()['browse']).not.toHaveBeenCalled();
    // A plain highlight has no text to link topics from: nothing to ask for.
    expect(service()['get']).not.toHaveBeenCalled();
  });

  it('a note with text shows its topics, read for that one note', async () => {
    const component = await openBook([]);
    service()['list'].mockClear();
    service()['browse'].mockClear();
    service()['get'].mockReturnValue(of({ id: 'fresh', topicNames: ['wrath'] }));

    component.handleNoteCreated(note({ id: 'fresh', content: 'About [[wrath]]' }));
    render();

    expect(service()['get']).toHaveBeenCalledTimes(1);
    expect(service()['get']).toHaveBeenCalledWith('fresh');
    expect(component.noteRows()[0].item.topicNames).toEqual(['wrath']);
    expect(service()['list']).not.toHaveBeenCalled();
    expect(service()['browse']).not.toHaveBeenCalled();
  });

  it('a note already in the list is not added twice', async () => {
    const component = await openBook([note({ id: 'a' })]);
    component.handleNoteCreated(note({ id: 'a' }));
    expect(component.dbNotes().map((n) => n.id)).toEqual(['a']);
  });

  it('a quick note joins the list from the save, with no reload', async () => {
    const component = await openBook([note({ id: 'old' })]);
    service()['list'].mockClear();
    service()['browse'].mockClear();
    service()['create'].mockReturnValue(of(note({ id: 'quick', cfiRange: undefined, content: 'A thought' })));

    (epub() as unknown as { getCurrentLocation: () => string }).getCurrentLocation = () => CFI;
    component.quickNoteContent.set('A thought');
    component.saveQuickNote();

    expect(service()['create']).toHaveBeenCalledTimes(1);
    expect(component.dbNotes().map((n) => n.id)).toEqual(['quick', 'old']);
    expect(service()['list']).not.toHaveBeenCalled();
    expect(service()['browse']).not.toHaveBeenCalled();
  });

  it('a saved passage joins the list from the save, with no reload', async () => {
    const component = await openBook([note({ id: 'old' })]);
    service()['list'].mockClear();
    service()['browse'].mockClear();
    service()['create'].mockReturnValue(
      of(note({ id: 'passage', kind: 'passage', passageTitle: 'Book I', content: '' })),
    );
    component.passageDraft.set({
      anchorKind: 'epub_cfi',
      start: 'epubcfi(/6/2)',
      end: 'epubcfi(/6/4)',
      title: 'Book I',
      html: null,
      text: 'Sing',
      words: 1,
      opening: 'Sing',
    } as never);
    component.passageTitle.set('Book I');

    component.savePassage();

    expect(service()['create']).toHaveBeenCalledTimes(1);
    expect(component.dbNotes().map((n) => n.id)).toEqual(['passage', 'old']);
    expect(service()['list']).not.toHaveBeenCalled();
    expect(service()['browse']).not.toHaveBeenCalled();
  });

  it('a note just created can be edited and deleted like any other', async () => {
    const component = await openBook([]);
    const created = note({ id: 'fresh', content: '' });
    component.handleNoteCreated(created);
    service()['update'].mockReturnValue(of({ ...created, content: 'Why rage?' }));
    service()['delete'].mockReturnValue(of(undefined));

    component.onUpdateNote({ id: 'fresh', content: 'Why rage?' });
    expect(component.dbNotes()[0].content).toBe('Why rage?');

    component.onDeleteNote('fresh');
    component.noteActions.confirmDelete();
    expect(service()['delete']).toHaveBeenCalledWith('fresh');
    expect(epub().removeHighlight).toHaveBeenCalledWith(CFI);
    expect(component.dbNotes()).toEqual([]);
  });

  it('Try again after a failed read loads the list and hands it to the page reader', async () => {
    booksGetSpy.mockReturnValue(of({ ...audiobook, id: 'book-1319', fileName: 'iliad.epub' } as Book));
    fixture = await configureReaderShell();
    service()['list'].mockReturnValue(throwError(() => new Error('offline')));
    render();
    await new Promise((resolve) => setTimeout(resolve, 120));
    render();
    expect(epub().notes()).toBeNull();
    expect(fixture.componentInstance.notesFailed()).toBe(true);

    service()['list'].mockReturnValue(of([note({})]));
    fixture.componentInstance.retryNotes();
    render();

    expect(epub().notes()?.map((n) => n.id)).toEqual(['n-1']);
  });
});

describe('ReaderShell book/chapter progress toggle (#1269)', () => {
  let fixture: ComponentFixture<ReaderShell>;
  const epubBook = { ...audiobook, id: 'book-epub-scope', fileName: 'magic-mountain.epub' } as Book;
  const pdfBook = { ...audiobook, id: 'book-pdf-scope', fileName: 'being-and-time.pdf' } as Book;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    mockMatchMedia();
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  async function openEpub(): Promise<EpubReaderStub> {
    booksGetSpy.mockReturnValue(of(epubBook));
    fixture = await configureReaderShell();
    render();
    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    fixture.componentInstance.ready.set(true);
    return stub;
  }

  const toggle = () =>
    fixture.nativeElement.querySelector('[data-testid="reader-progress-toggle"]') as HTMLButtonElement | null;
  const fillWidth = () =>
    (fixture.nativeElement.querySelector('.reader-progress-fill') as HTMLElement).style.width;
  const label = () =>
    (fixture.nativeElement.querySelector('.progress-display span') as HTMLElement).textContent!.trim();

  it('flips the bar between book and chapter, says so briefly, and remembers it', async () => {
    const stub = await openEpub();
    stub.progress.set({ label: '97% • 7', percentage: 97, chapterPercentage: 62, chapterLabel: '7' });
    render();

    expect(fillWidth()).toBe('97%');
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    expect(toggle()!.getAttribute('aria-label')).toBe('Show chapter progress');

    vi.useFakeTimers();
    toggle()!.click();
    render();
    expect(fillWidth()).toBe('62%');
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    expect(toggle()!.getAttribute('aria-label')).toBe('Show book progress');
    expect(label()).toBe('Chapter progress');
    expect(localStorage.getItem(PROGRESS_SCOPE_KEY)).toBe('chapter');

    vi.advanceTimersByTime(1200);
    render();
    expect(label()).toBe('62% of 7');

    toggle()!.click();
    vi.advanceTimersByTime(1200);
    render();
    expect(fillWidth()).toBe('97%');
    expect(label()).toBe('97% • 7');
    expect(localStorage.getItem(PROGRESS_SCOPE_KEY)).toBe('book');
  });

  it('opens the next book in the remembered mode', async () => {
    localStorage.setItem(PROGRESS_SCOPE_KEY, 'chapter');
    const stub = await openEpub();
    stub.progress.set({ label: '40% • Snow', percentage: 40, chapterPercentage: 5, chapterLabel: 'Snow' });
    render();

    expect(fillWidth()).toBe('5%');
    expect(label()).toBe('5% of Snow');
  });

  it('a book with no chapters keeps the book bar and offers no toggle', async () => {
    localStorage.setItem(PROGRESS_SCOPE_KEY, 'chapter');
    const stub = await openEpub();
    stub.progress.set({ label: '30%', percentage: 30, chapterPercentage: null, chapterLabel: null });
    render();

    expect(toggle()).toBeNull();
    const track = fixture.nativeElement.querySelector('.reader-progress-toggle') as HTMLElement;
    expect(track.getAttribute('aria-hidden')).toBe('true');
    expect(fillWidth()).toBe('30%');
    expect(label()).toBe('30%');
  });

  it('keeps the PDF page field and puts the mode on the bar title', async () => {
    booksGetSpy.mockReturnValue(of(pdfBook));
    fixture = await configureReaderShell();
    render();
    await mountReader(fixture);
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;
    fixture.componentInstance.ready.set(true);
    stub.progress.set({
      label: '',
      pageNumber: 12,
      pageCount: 162,
      percentage: 7,
      chapterPercentage: 40,
      chapterLabel: 'Introduction',
    });
    render();

    toggle()!.click();
    render();
    expect(fillWidth()).toBe('40%');
    expect(toggle()!.title).toBe('Chapter progress: tap for book progress');
    expect((fixture.nativeElement.querySelector('.page-input') as HTMLInputElement).value).toBe('12');
  });

  it('gives the toggle a 44px touch target with no animated fill', () => {
    const css = readSource('./reader-shell.component.css');
    const toggleRule = css.slice(css.indexOf('.reader-progress-toggle {'), css.indexOf('.reader-progress-track {'));
    expect(toggleRule).toContain('min-height: 44px');
    const fillRule = css.slice(css.indexOf('.reader-progress-fill {'), css.indexOf('.reader-progress-fill::after'));
    expect(fillRule).not.toContain('transition');
  });
});

/**
 * Issue #1607: the shell may not leave work behind. Its document listener is
 * removed on destroy, and its deferred callbacks live in one registry that is
 * emptied with the reader.
 */
describe('ReaderShell leaves nothing running behind (#1607)', () => {
  let fixture: ComponentFixture<ReaderShell>;
  const epubBook = { ...audiobook, id: 'book-lifecycle', fileName: 'iliad.epub' } as Book;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    mockMatchMedia();
  });

  afterEach(() => vi.useRealTimers());

  function render() {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  async function open(): Promise<ReaderShell> {
    booksGetSpy.mockReturnValue(of(epubBook));
    fixture = await configureReaderShell({}, 'book-lifecycle');
    render();
    await mountReader(fixture);
    fixture.componentInstance.ready.set(true);
    render();
    return fixture.componentInstance;
  }

  it('registers its document keydown listener and removes the same one on destroy', async () => {
    const added = vi.spyOn(document, 'addEventListener');
    const removed = vi.spyOn(document, 'removeEventListener');
    const component = await open();

    // Other overlays may also listen on the document; this is the shell's own.
    const listener = component.onDocumentKeydown;
    expect(added).toHaveBeenCalledWith('keydown', listener);

    fixture.destroy();

    expect(removed).toHaveBeenCalledWith('keydown', listener);
    added.mockRestore();
    removed.mockRestore();
  });

  it('cancels a pending search debounce when the reader is destroyed', async () => {
    const component = await open();
    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    const timers = fixture.debugElement.injector.get(ReaderTimers);

    const waiting = timers.size;
    component.onSearchInput({ target: { value: 'wrath' } } as unknown as Event);
    expect(timers.size).toBe(waiting + 1);

    vi.useFakeTimers();
    fixture.destroy();
    expect(timers.size).toBe(0);

    vi.advanceTimersByTime(1000);
    expect(stub.search).not.toHaveBeenCalled();
  });
});

/**
 * Issue #1887: a stale highlight is shown in the notes list and re-pinned from
 * the open reader to a new selection/page/time.
 */
describe('ReaderShell stale anchor re-pin (#1887)', () => {
  let fixture: ComponentFixture<ReaderShell>;
  const epubBook = { ...audiobook, id: 'book-repin', type: 'ebook', fileName: 'iliad.epub' } as Book;

  beforeEach(() => {
    booksGetSpy.mockReset();
    booksGetSpy.mockReturnValue(of(epubBook));
    localStorage.clear();
    mockMatchMedia();
  });

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  function render(): void {
    fixture.detectChanges();
    fixture.detectChanges();
  }

  async function open(): Promise<{ component: ReaderShell; notes: { repin: ReturnType<typeof vi.fn> }; stub: EpubReaderStub }> {
    fixture = await configureReaderShell({}, 'book-repin');
    render();
    await mountReader(fixture);
    await new Promise((resolve) => setTimeout(resolve, 130));
    render();
    fixture.componentInstance.dbNotes.set([{
      id: 'n-stale',
      bookId: 'book-repin',
      content: 'A thought',
      selectedText: 'A passage that moved',
      createdAt: '2026-01-01T00:00:00Z',
      sourceAnchorKind: 'epub_cfi',
      sourceAnchorValue: 'epubcfi(/6/2!/4/2/1:0)',
      anchorVerified: false,
      anchorNeedsRepin: true,
    }]);
    render();
    const notes = TestBed.inject(NotesService) as unknown as { repin: ReturnType<typeof vi.fn> };
    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    return { component: fixture.componentInstance, notes, stub };
  }

  it('enters re-pin mode from the notes panel and saves a new selection', async () => {
    const { component, notes, stub } = await open();
    const freshened = {
      ...component.dbNotes()[0],
      cfiRange: 'epubcfi(/6/2!/4/6,/1:0,/1:22)',
      sourceAnchorValue: 'epubcfi(/6/2!/4/6/1:0)',
      anchorVerified: true,
      anchorNeedsRepin: false,
    };
    notes.repin.mockReturnValue(of(freshened));
    const anchor = {
      cfiRange: 'epubcfi(/6/2!/4/6,/1:0,/1:22)',
      sourceAnchorKind: 'epub_cfi',
      sourceAnchorValue: 'epubcfi(/6/2!/4/6/1:0)',
      selectedText: 'A passage that moved',
    };
    (stub as unknown as { repinSelectionAnchor: ReturnType<typeof vi.fn> }).repinSelectionAnchor =
      vi.fn(() => anchor);
    (stub as unknown as { refreshHighlight: ReturnType<typeof vi.fn> }).refreshHighlight = vi.fn();

    component.onRepinNote(component.dbNotes()[0]);
    render();
    expect(fixture.nativeElement.querySelector('[data-testid="repin-pill"]')?.textContent)
      .toContain('Re-pin highlight');

    component.handleSelectionCaptured('A passage that moved');
    render();
    const repinButton = fixture.nativeElement.querySelector('[data-testid="selection-repin"]') as HTMLButtonElement;
    expect(repinButton).not.toBeNull();
    repinButton.click();
    render();

    expect(notes.repin).toHaveBeenCalledWith('n-stale', {
      sourceAnchorKind: 'epub_cfi',
      sourceAnchorValue: 'epubcfi(/6/2!/4/6/1:0)',
      cfiRange: 'epubcfi(/6/2!/4/6,/1:0,/1:22)',
      selectedText: 'A passage that moved',
    });
    expect(component.repinNote()).toBeNull();
    expect(component.dbNotes()[0].anchorVerified).toBe(true);
    expect((stub as unknown as { refreshHighlight: ReturnType<typeof vi.fn> }).refreshHighlight)
      .toHaveBeenCalledWith(expect.objectContaining({ id: 'n-stale', anchorVerified: true }));
  });

  it('cancels re-pin mode without saving', async () => {
    const { component, notes } = await open();
    component.onRepinNote(component.dbNotes()[0]);
    render();
    (fixture.nativeElement.querySelector('[data-testid="repin-cancel"]') as HTMLButtonElement).click();
    render();

    expect(component.repinNote()).toBeNull();
    expect(notes.repin).not.toHaveBeenCalled();
  });
});


describe('ReaderShell finishing at 100%', () => {
  const pdfWithAudio = {
    ...audiobook,
    id: 'book-1',
    type: 'ebook',
    fileName: 'book.pdf',
    finishedAt: null,
    progressPercent: 10,
    otherEditions: [
      {
        id: 'audio-9',
        type: 'audiobook',
        progressPercent: 0,
        finishedAt: null,
        hasFile: true,
        fileName: null,
      },
    ],
  } as unknown as Book;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  it('offers to finish the other editions once when the open edition reaches 100%', async () => {
    booksGetSpy.mockReturnValue(of(pdfWithAudio));
    const fixture = await configureReaderShell();
    const books = TestBed.inject(BooksService) as unknown as {
      update: ReturnType<typeof vi.fn>;
      get: ReturnType<typeof vi.fn>;
    };
    books.update = vi.fn((id: string) =>
      of({ ...pdfWithAudio, id, finishedAt: '2026-10-01T10:00:00Z', progressPercent: 100 }),
    );
    const finishEditions = TestBed.inject(FinishEditionsService);

    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    fixture.componentInstance.ready.set(true);
    fixture.detectChanges();
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;

    stub.progress.set({ label: 'Page 9', percentage: 99 });
    fixture.detectChanges();
    expect(finishEditions.pending()).toBeNull();

    stub.progress.set({ label: 'Page 10', percentage: 100 });
    fixture.detectChanges();

    expect(finishEditions.pending()?.prompt.description).toBe('Audiobook is not finished.');
    expect(fixture.componentInstance.book()?.finishedAt).toBeTruthy();

    finishEditions.resolve('all');
    expect(books.update.mock.calls.map((call: unknown[]) => call[0]).sort()).toEqual([
      'audio-9',
      'book-1',
    ]);

    stub.progress.set({ label: 'Page 10', percentage: 100 });
    fixture.detectChanges();
    expect(finishEditions.pending()).toBeNull();
    fixture.destroy();
  });

  it('does not ask when an already finished edition opens at its saved end', async () => {
    booksGetSpy.mockReturnValue(
      of({ ...pdfWithAudio, finishedAt: '2026-10-01T10:00:00Z', progressPercent: 100 }),
    );
    const fixture = await configureReaderShell();
    const finishEditions = TestBed.inject(FinishEditionsService);

    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    fixture.componentInstance.ready.set(true);
    fixture.detectChanges();
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;

    stub.progress.set({ label: 'Page 10', percentage: 100 });
    fixture.detectChanges();

    expect(finishEditions.pending()).toBeNull();
    fixture.destroy();
  });

  it('keeps finishing every edition after the reader is closed', async () => {
    booksGetSpy.mockReturnValue(of(pdfWithAudio));
    const fixture = await configureReaderShell();
    const updates = new Map<string, Subject<Book>>();
    const books = TestBed.inject(BooksService) as unknown as {
      update: ReturnType<typeof vi.fn>;
    };
    books.update = vi.fn((id: string) => {
      const request = new Subject<Book>();
      updates.set(id, request);
      return request;
    });
    const finishEditions = TestBed.inject(FinishEditionsService);

    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    fixture.componentInstance.ready.set(true);
    fixture.detectChanges();
    const stub = fixture.debugElement.query(By.directive(PdfReaderStub))
      .componentInstance as PdfReaderStub;
    stub.progress.set({ label: 'Page 9', percentage: 99 });
    fixture.detectChanges();
    stub.progress.set({ label: 'Page 10', percentage: 100 });
    fixture.detectChanges();
    finishEditions.resolve('all');

    expect(updates.has('book-1')).toBe(true);
    expect(updates.has('audio-9')).toBe(true);
    fixture.destroy();

    expect(updates.get('book-1')!.observed).toBe(true);
    expect(updates.get('audio-9')!.observed).toBe(true);
    for (const [id, request] of updates) {
      request.next({ ...pdfWithAudio, id, finishedAt: '2026-10-01T10:00:00Z', progressPercent: 100 });
      request.complete();
    }
  });
});

describe('ReaderShell lookup mode (PR 2C)', () => {
  const readingBook = (overrides: Partial<Book> = {}) =>
    ({
      ...audiobook,
      id: 'book-1',
      type: 'ebook',
      fileName: 'book.pdf',
      progressPercent: 40,
      lastLocation: JSON.stringify({ pageNumber: 4, yPercent: 0, rects: [] }),
      finishedAt: null,
      ...overrides,
    }) as Book;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  async function openLookup(book: Book, params: Record<string, string | number> = {}) {
    booksGetSpy.mockReturnValue(of(book));
    const fixture = await configureReaderShell(params, book.id);
    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    return fixture;
  }

  const pdfStubOf = (fixture: ComponentFixture<ReaderShell>) =>
    fixture.debugElement.query(By.directive(PdfReaderStub)).componentInstance as PdfReaderStub;

  it('shows the lookup bar for a lookup link, and Go back strips the source params', async () => {
    const book = readingBook();
    const fixture = await openLookup(book, { sourcePage: 9 });
    const bar = fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.getAttribute('role')).toBe('region');
    expect(bar.getAttribute('aria-label')).toBe('Reading place');
    expect(bar.textContent).toContain('Your place: 40%');

    const stub = pdfStubOf(fixture);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    (fixture.nativeElement.querySelector('[data-testid="lookup-go-back"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(fixture.componentInstance.lookupSession.active()).toBe(false);
    expect(stub.returnToSavedPlace).toHaveBeenCalledWith(book.lastLocation);
    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({ replaceUrl: true }));
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).toBeNull();
    fixture.destroy();
  });

  it('Read from here moves the place, and Undo restores the previous place', async () => {
    const book = readingBook();
    const fixture = await openLookup(book, { sourcePage: 9 });
    const stub = pdfStubOf(fixture);
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    const currentLocation = JSON.stringify({ pageNumber: 7, yPercent: 0, rects: [] });
    stub.saveCurrentPlaceNow.mockReturnValue({ location: currentLocation, percentage: 70 });

    (fixture.nativeElement.querySelector('[data-testid="lookup-read-from-here"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(stub.saveCurrentPlaceNow).toHaveBeenCalled();
    expect(fixture.componentInstance.lookupSession.active()).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="lookup-place-moved-bar"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).toBeNull();

    books.updateProgress.mockClear();
    stub.returnToSavedPlace.mockClear();
    (fixture.nativeElement.querySelector('[data-testid="lookup-undo"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(books.updateProgress).toHaveBeenCalledWith('book-1', book.lastLocation, 40);
    expect(stub.returnToSavedPlace).toHaveBeenCalledWith(book.lastLocation);
    expect(fixture.nativeElement.querySelector('[data-testid="lookup-place-moved-bar"]')).toBeNull();
    expect(fixture.componentInstance.lookupSession.placeMovedUndo()).toBeNull();
    fixture.destroy();
  });

  it('finished lookup asks before Read again and clears the edition finish date', async () => {
    const finished = readingBook({
      finishedAt: '2026-11-01T00:00:00Z',
      progressPercent: 100,
    });
    const fixture = await openLookup(finished, { sourcePage: 9, intent: 'lookup' });
    const stub = pdfStubOf(fixture);
    const newLocation = JSON.stringify({ pageNumber: 1, yPercent: 0, rects: [] });
    stub.saveCurrentPlaceNow.mockReturnValue({ location: newLocation, percentage: 1 });

    const bar = fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]') as HTMLElement;
    expect(bar.textContent).toContain('Finished');
    (fixture.nativeElement.querySelector('[data-testid="lookup-read-again"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector(
      '[data-testid="lookup-read-again-confirm"] dialog[role="alertdialog"]',
    ) as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain(
      "Read from here again? This clears this edition's finish date.",
    );

    (fixture.nativeElement.querySelector(
      '[data-testid="lookup-read-again-confirm"] .btn-confirm',
    ) as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(stub.saveCurrentPlaceNow).toHaveBeenCalledWith({ reopen: true });
    expect(fixture.componentInstance.lookupSession.active()).toBe(false);
    expect(fixture.componentInstance.book()?.finishedAt).toBeNull();
    expect(fixture.componentInstance.book()?.progressPercent).toBe(1);
    expect(fixture.componentInstance.book()?.lastLocation).toBe(newLocation);
    fixture.destroy();
  });

  it('dismisses a sustained resume offer and continues to it when asked', async () => {
    const offerLocation = JSON.stringify({ pageNumber: 6, yPercent: 0, rects: [] });
    localStorage.setItem(
      'nostos.lookup-resume-offer.book-1',
      JSON.stringify({
        bookId: 'book-1',
        location: offerLocation,
        percent: 60,
        savedAt: '2026-12-01T00:00:00Z',
      }),
    );
    const fixture = await openLookup(readingBook());
    const offer = fixture.nativeElement.querySelector(
      '[data-testid="lookup-resume-offer"]',
    ) as HTMLElement;
    expect(offer).not.toBeNull();
    expect(offer.textContent).toContain('You read on to 60% last time. Continue from there?');

    const stub = pdfStubOf(fixture);
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    (fixture.nativeElement.querySelector(
      '[data-testid="lookup-resume-continue"]',
    ) as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(stub.goTo).toHaveBeenCalledWith(offerLocation);
    expect(books.updateProgress).toHaveBeenCalledWith('book-1', offerLocation, 60);
    expect(fixture.componentInstance.lookupSession.resumeOffer()).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="lookup-resume-offer"]')).toBeNull();
    fixture.destroy();
  });

  it('strips a continue landing URL after its first saved position', async () => {
    const fixture = await openLookup(readingBook(), { sourcePage: 9, intent: 'continue' });
    expect(fixture.componentInstance.lookupSession.active()).toBe(false);
    expect(fixture.componentInstance.pendingContinueStrip).toBe(true);

    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    pdfStubOf(fixture).progressSaved.emit({ location: 'saved', percentage: 40 });
    fixture.detectChanges();

    expect(fixture.componentInstance.pendingContinueStrip).toBe(false);
    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({ replaceUrl: true }));
    fixture.destroy();
  });

  it('does not enter lookup when jumping via TOC on an unstarted book', async () => {
    const unstarted = readingBook({ lastLocation: null, progressPercent: 0 });
    const fixture = await openLookup(unstarted);
    const stub = pdfStubOf(fixture);
    stub.getCurrentLocation.mockReturnValue(JSON.stringify({ pageNumber: 1, yPercent: 0, rects: [] }));
    stub.flushPendingProgress.mockReturnValue(false);

    fixture.componentInstance.handleTocClick({ label: 'Chapter 2', target: 10 });
    fixture.detectChanges();

    expect(fixture.componentInstance.lookupSession.active()).toBe(false);
    expect(stub.goTo).toHaveBeenCalledWith(10);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).toBeNull();
    fixture.destroy();
  });

  it('does not finish the book or prompt when reaching 100% during lookup', async () => {
    const book = readingBook({
      otherEditions: [
        { id: 'audio-9', type: 'audiobook', progressPercent: 20, finishedAt: null, format: 'm4b' } as any,
      ],
    });
    const fixture = await openLookup(book, { sourcePage: 9, intent: 'lookup' });
    const stub = pdfStubOf(fixture);
    const finishEditions = TestBed.inject(FinishEditionsService);
    const askSpy = vi.spyOn(finishEditions, 'ask');

    stub.progress.set({ label: 'Page 10 / 10', percentage: 100 });
    fixture.detectChanges();

    expect(fixture.componentInstance.book()?.finishedAt).toBeNull();
    expect(askSpy).not.toHaveBeenCalled();

    // Clicking Go back while the reader's progress signal is still transiently
    // at 100% (before async returnToSavedPlace updates it) must not flip the
    // book to finished or open the finish-editions prompt.
    fixture.componentInstance.lookupGoBack();
    fixture.detectChanges();
    expect(fixture.componentInstance.book()?.finishedAt).toBeNull();
    expect(askSpy).not.toHaveBeenCalled();

    // Once the reader settles back at the saved place (< 100%), later normal
    // reading to 100% still finishes the book as expected.
    stub.progress.set({ label: 'Page 4 / 10', percentage: 40 });
    fixture.detectChanges();
    stub.progress.set({ label: 'Page 10 / 10', percentage: 100 });
    fixture.detectChanges();
    expect(fixture.componentInstance.book()?.finishedAt).not.toBeNull();
    expect(askSpy).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it('opens an audiobook in lookup from a lookup link with zero progress writes', async () => {
    const fixture = await openLookup(audiobook, { sourceTime: 120, intent: 'lookup' });
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    expect(fixture.componentInstance.lookupSession.active()).toBe(true);
    expect(fixture.componentInstance.lookupSession.reason()).toBe('lookup');
    const bar = fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain('Your place: 10%');
    expect(fixture.nativeElement.querySelector('[data-testid="lookup-go-back"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="lookup-read-from-here"]')).not.toBeNull();
    expect(books.updateProgress).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('opens a finished audiobook in finished lookup', async () => {
    const finished = {
      ...audiobook,
      finishedAt: '2026-11-01T00:00:00Z',
      progressPercent: 100,
    } as Book;
    const fixture = await openLookup(finished);
    expect(fixture.componentInstance.lookupSession.active()).toBe(true);
    expect(fixture.componentInstance.lookupSession.isFinishedLookup()).toBe(true);
    const bar = fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]') as HTMLElement;
    expect(bar.textContent).toContain('Finished');
    expect(fixture.nativeElement.querySelector('[data-testid="lookup-read-again"]')).not.toBeNull();
    fixture.destroy();
  });

  it('keeps audiobook chapter jumps as ordinary listening', async () => {
    booksGetSpy.mockReturnValue(of(audiobook));
    const fixture = await configureReaderShell({}, audiobook.id);
    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    const shell = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader)).componentInstance as AudioReader;
    shell.handleTocClick({ label: 'Book Two', target: 600 });
    fixture.detectChanges();

    expect(shell.lookupSession.active()).toBe(false);
    expect(reader.currentTime()).toBe(600);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).toBeNull();
    fixture.destroy();
  });

  it('strips continue landing URL params after an audiobook progressSaved', async () => {
    const fixture = await openLookup(audiobook, { sourceTime: 120, intent: 'continue' });
    const shell = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader)).componentInstance as AudioReader;
    expect(shell.lookupSession.active()).toBe(false);
    expect(shell.pendingContinueStrip).toBe(true);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    reader.progressSaved.emit({ location: '120', percentage: 10 });
    fixture.detectChanges();

    expect(shell.pendingContinueStrip).toBe(false);
    expect(navigate).toHaveBeenCalledWith([], expect.objectContaining({ replaceUrl: true }));
    fixture.destroy();
  });
});


describe('ReaderShell seamless listen-along handoff and page start', () => {
  const epubWithAudio = {
    ...audiobook,
    id: 'book-1',
    type: 'ebook',
    fileName: 'iliad.epub',
    otherEditions: [
      { id: 'audio-2', type: 'audiobook', progressPercent: 0, hasFile: true, narrator: 'Narrator' },
    ],
  } as Book;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  it('auto-starts read-along from ?listenAlong once the paired text reader mounts', async () => {
    booksGetSpy.mockReturnValue(of(epubWithAudio));
    const fixture = await configureReaderShell({ listenAlong: 'audio-2' });
    const start = vi.spyOn(fixture.componentInstance.readAlong, 'start').mockImplementation(() => undefined);

    fixture.detectChanges();
    await mountReader(fixture);
    fixture.componentInstance.ready.set(true);
    fixture.detectChanges();
    await mountReader(fixture);

    expect(start).toHaveBeenCalledWith('audio-2', expect.objectContaining({ autoPlay: true }));
    fixture.destroy();
  });

  it('opens the full audio reader from the live companion player without stopping or pausing it', async () => {
    booksGetSpy.mockReturnValue(of(epubWithAudio));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    const shell = fixture.componentInstance;
    vi.spyOn(shell.readAlong, 'handoffToAudioReader').mockReturnValue({
      audioBookId: 'audio-2',
      positionSeconds: 123,
      live: true,
    });
    const stop = vi.spyOn(shell.readAlong, 'stop').mockImplementation(() => undefined);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    shell.openCompanionAudioReader();

    expect(stop).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/read', 'audio-2'], { queryParams: undefined });
    fixture.destroy();
  });

  it('jumps to a proportional estimate from the page without snapping the ebook back, and reprioritizes sync', async () => {
    booksGetSpy.mockReturnValue(of(epubWithAudio));
    const fixture = await configureReaderShell();
    fixture.detectChanges();
    await mountReader(fixture);
    fixture.componentInstance.ready.set(true);
    fixture.detectChanges();
    const shell = fixture.componentInstance;
    const stub = fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
    stub.progress.set({ label: 'Halfway', percentage: 50 });
    shell.readAlong.duration.set(1000);
    const seek = vi.spyOn(shell.readAlong, 'seekTo').mockImplementation(() => undefined);
    const reprioritize = vi.spyOn(shell.readAlong, 'reprioritizeSync').mockImplementation(() => undefined);
    const returnToAudio = vi.spyOn(shell.readAlong, 'returnToAudio').mockImplementation(() => undefined);
    vi.spyOn(shell, 'matchAudioToPage').mockResolvedValue(false);
    const triggerBefore = shell.readAlong.returnToAudioTrigger();

    await shell.playReadAlongFromHere();

    expect(seek).toHaveBeenCalledWith(500);
    expect(shell.readAlong.followState()).toBe('following');
    expect(shell.readAlong.notice()).toBe('Jumped to estimated chapter position');
    expect(shell.readAlong.returnToAudioTrigger()).toBe(triggerBefore);
    expect(returnToAudio).not.toHaveBeenCalled();
    expect(reprioritize).toHaveBeenCalledWith(500, null);
    fixture.destroy();
  });
});

describe('ReaderShell audiobook and read-along lookup (PR 3: Cases 15–19)', () => {
  const ebookBook = (overrides: Partial<Book> = {}) =>
    ({
      ...audiobook,
      id: 'book-1',
      type: 'ebook',
      fileName: 'book.epub',
      lastLocation: 'epubcfi(/6/2)',
      progressPercent: 40,
      ...overrides,
    }) as Book;

  const audioBookWithEbook = (overrides: Partial<Book> = {}) =>
    ({
      ...audiobook,
      id: 'book-1',
      otherEditions: [
        {
          id: 'ebook-2',
          type: 'ebook',
          format: 'epub',
          hasEbook: true,
          hasFile: true,
          progressPercent: 30,
        } as any,
      ],
      ...overrides,
    }) as Book;

  const syncMap = {
    cues: [
      {
        startMs: 0,
        endMs: 10_000,
        spineIndex: 0,
        resourceHref: 'chapter1.xhtml',
        startOffset: 0,
        endOffset: 20,
        globalStartOffset: 0,
        globalEndOffset: 20,
        confidence: 0.98,
      },
    ],
  } as any;

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
  });

  async function mountEbook(
    params: Record<string, string | number> = {},
    book: Book = ebookBook(),
  ): Promise<ComponentFixture<ReaderShell>> {
    booksGetSpy.mockReturnValue(of(book));
    const fixture = await configureReaderShell(params, book.id);
    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    return fixture;
  }

  async function mountAudio(
    params: Record<string, string | number> = {},
    book: Book = audioBookWithEbook(),
  ): Promise<ComponentFixture<ReaderShell>> {
    booksGetSpy.mockReturnValue(of(book));
    const fixture = await configureReaderShell(params, book.id);
    fixture.detectChanges();
    fixture.detectChanges();
    await mountReader(fixture);
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    return fixture;
  }

  const epubStubOf = (fixture: ComponentFixture<ReaderShell>) =>
    fixture.debugElement.query(By.directive(EpubReaderStub)).componentInstance as EpubReaderStub;

  it('Case 17: following read-along saves both editions normally', async () => {
    const fixture = await mountEbook();
    const shell = fixture.componentInstance;
    const stub = epubStubOf(fixture);
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    shell.readAlong.active.set(true);
    shell.readAlong.syncMap.set(syncMap);
    shell.readAlong.followAndHighlight.set(true);
    shell.readAlong.followState.set('following');
    fixture.detectChanges();
    books.updateProgress.mockClear();

    stub.progressSaved.emit({ location: 'cfi-following', percentage: 55 });
    fixture.detectChanges();

    expect(shell.lookupSession.active()).toBe(false);
    expect(shell.lookupSession.canSaveProgress()).toBe(true);
    expect(shell.lookupSession.savedPlace()?.location).toBe('cfi-following');
    expect(shell.lookupSession.savedPlace()?.percent).toBe(55);
    fixture.destroy();
  });

  it('Case 18: detached live sync enters lookup and keeps the ebook place; Return and Play from here', async () => {
    const fixture = await mountEbook();
    const shell = fixture.componentInstance;
    const stub = epubStubOf(fixture);
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    shell.readAlong.active.set(true);
    shell.readAlong.syncMap.set(syncMap);
    shell.readAlong.followAndHighlight.set(true);
    shell.readAlong.followState.set('following');
    fixture.detectChanges();
    stub.progressSaved.emit({ location: 'cfi-following', percentage: 55 });
    fixture.detectChanges();
    books.updateProgress.mockClear();
    stub.cancelPendingProgress.mockClear();

    stub.readAlongSync.userMoved.update((count) => count + 1);
    fixture.detectChanges();

    expect(shell.readAlong.followState()).toBe('detached');
    expect(shell.readAlong.detached()).toBe(true);
    expect(shell.lookupSession.active()).toBe(true);
    expect(shell.lookupSession.reason()).toBe('lookup');
    expect(shell.lookupSession.savedPlace()?.location).toBe('cfi-following');
    expect(stub.cancelPendingProgress).toHaveBeenCalled();
    expect(books.updateProgress).not.toHaveBeenCalled();
    fixture.detectChanges();
    // Lookup stays active under the hood to protect the saved ebook place, but
    // the generic lookup-bar is suppressed while read-along-detached is shown.
    expect(shell.lookupBarVisible()).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="read-along-detached"]')).not.toBeNull();

    // Return to audio ends lookup without committing the browsed page.
    const triggerBefore = shell.readAlong.returnToAudioTrigger();
    shell.returnToReadAlongAudio();
    fixture.detectChanges();
    expect(shell.lookupSession.active()).toBe(false);
    expect(shell.readAlong.followState()).toBe('following');
    expect(shell.readAlong.returnToAudioTrigger()).toBe(triggerBefore + 1);
    expect(stub.saveCurrentPlaceNow).not.toHaveBeenCalled();
    expect(books.updateProgress).not.toHaveBeenCalled();

    // Detach again and Play from here commits the page and moves the audio.
    stub.readAlongSync.userMoved.update((count) => count + 1);
    fixture.detectChanges();
    expect(shell.lookupSession.active()).toBe(true);
    expect(shell.lookupBarVisible()).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).toBeNull();
    stub.saveCurrentPlaceNow.mockReturnValue({ location: 'cfi-browsed', percentage: 70 });
    stub.progress.set({ label: 'Page 7', percentage: 70 });
    shell.readAlong.duration.set(1000);
    const seekTo = vi.spyOn(shell.readAlong, 'seekTo').mockImplementation(() => undefined);
    const reprioritize = vi
      .spyOn(shell.readAlong, 'reprioritizeSync')
      .mockImplementation(() => undefined);
    vi.spyOn(shell, 'matchAudioToPage').mockResolvedValue(false);

    await shell.playReadAlongFromHere();
    fixture.detectChanges();

    expect(stub.saveCurrentPlaceNow).toHaveBeenCalled();
    expect(shell.lookupSession.active()).toBe(false);
    expect(shell.book()?.lastLocation).toBe('cfi-browsed');
    expect(shell.book()?.progressPercent).toBe(70);
    expect(seekTo).toHaveBeenCalledWith(700);
    expect(reprioritize).toHaveBeenCalledWith(700, null);
    fixture.destroy();
  });

  it('reveals the lookup bar again if read-along stops while detached or on a finished book after Return to audio', async () => {
    const finishedBook = ebookBook({
      finishedAt: '2026-11-01T00:00:00Z',
      progressPercent: 100,
    });
    const fixture = await mountEbook({}, finishedBook);
    const shell = fixture.componentInstance;
    const stub = epubStubOf(fixture);
    shell.readAlong.active.set(true);
    shell.readAlong.syncMap.set(syncMap);
    shell.readAlong.followAndHighlight.set(true);
    shell.readAlong.followState.set('following');
    fixture.detectChanges();

    // Finished lookup is visible while following (not detached).
    expect(shell.lookupSession.isFinishedLookup()).toBe(true);
    expect(shell.lookupBarVisible()).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).not.toBeNull();

    // Detaching suppresses the lookup bar while read-along-detached is shown.
    stub.readAlongSync.userMoved.update((count) => count + 1);
    fixture.detectChanges();
    expect(shell.readAlong.detached()).toBe(true);
    expect(shell.lookupBarVisible()).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="read-along-detached"]')).not.toBeNull();

    // Return to audio leaves finished lookup intact and restores the Finished bar.
    shell.returnToReadAlongAudio();
    fixture.detectChanges();
    expect(shell.readAlong.detached()).toBe(false);
    expect(shell.lookupSession.isFinishedLookup()).toBe(true);
    expect(shell.lookupBarVisible()).toBe(true);
    expect(fixture.nativeElement.querySelector('[data-testid="reader-lookup-bar"]')).not.toBeNull();
    fixture.destroy();
  });

  it('Case 19: manual page turns without live text sync stay ordinary reading', async () => {
    const fixture = await mountEbook();
    const shell = fixture.componentInstance;
    const stub = epubStubOf(fixture);
    shell.readAlong.active.set(true);
    shell.readAlong.followAndHighlight.set(true);
    shell.readAlong.followState.set('following');
    fixture.detectChanges();

    // No cues loaded: a page turn is ordinary reading.
    stub.readAlongSync.userMoved.update((count) => count + 1);
    fixture.detectChanges();
    expect(shell.readAlong.followState()).toBe('following');
    expect(shell.lookupSession.active()).toBe(false);

    // Cues loaded but Follow & highlight is off: still ordinary reading.
    shell.readAlong.syncMap.set(syncMap);
    shell.readAlong.followAndHighlight.set(false);
    fixture.detectChanges();
    stub.readAlongSync.userMoved.update((count) => count + 1);
    fixture.detectChanges();
    expect(shell.readAlong.followState()).toBe('following');
    expect(shell.lookupSession.active()).toBe(false);

    stub.progressSaved.emit({ location: 'cfi-next', percentage: 60 });
    fixture.detectChanges();
    expect(shell.lookupSession.active()).toBe(false);
    expect(shell.lookupSession.canSaveProgress()).toBe(true);
    expect(shell.lookupSession.savedPlace()?.location).toBe('cfi-next');
    fixture.destroy();
  });

  it('Read aloud preserves lookup mode and writes zero progress', async () => {
    const fixture = await mountEbook({ sourceCfi: 'epubcfi(/6/4!/4/2/6:0)', intent: 'lookup' });
    const shell = fixture.componentInstance;
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    const voice = {
      id: 'test-voice',
      speak: vi.fn(() => new Promise<never>(() => undefined)),
      cancel: vi.fn(),
    };
    shell.readAloud.setVoices(voice);
    books.updateProgress.mockClear();

    await shell.readAloud.start();
    await Promise.resolve();
    expect(shell.readAloud.active()).toBe(true);
    expect(shell.lookupSession.active()).toBe(true);
    shell.readAloud.next();
    await Promise.resolve();
    expect(shell.lookupSession.active()).toBe(true);
    shell.readAloud.stop();
    expect(shell.lookupSession.active()).toBe(true);
    expect(books.updateProgress).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('Read aloud preserves normal reading mode and writes no spurious progress', async () => {
    const fixture = await mountEbook();
    const shell = fixture.componentInstance;
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    const voice = {
      id: 'test-voice',
      speak: vi.fn(() => new Promise<never>(() => undefined)),
      cancel: vi.fn(),
    };
    shell.readAloud.setVoices(voice);
    books.updateProgress.mockClear();

    await shell.readAloud.start();
    await Promise.resolve();
    expect(shell.readAloud.active()).toBe(true);
    expect(shell.lookupSession.active()).toBe(false);
    shell.readAloud.next();
    await Promise.resolve();
    shell.readAloud.stop();
    expect(shell.lookupSession.active()).toBe(false);
    expect(books.updateProgress).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('openCompanionAudioReader preserves lookup intent and suppresses the switch save', async () => {
    const epubWithAudio = ebookBook({
      otherEditions: [
        {
          id: 'audio-2',
          type: 'audiobook',
          hasFile: true,
          progressPercent: 0,
          narrator: 'Narrator',
        } as any,
      ],
    });
    const fixture = await mountEbook(
      { sourceCfi: 'epubcfi(/6/4!/4/2/6:0)', intent: 'lookup' },
      epubWithAudio,
    );
    const shell = fixture.componentInstance;
    const handoff = vi.spyOn(shell.readAlong, 'handoffToAudioReader').mockReturnValue({
      audioBookId: 'audio-2',
      positionSeconds: 123,
      live: true,
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    shell.openCompanionAudioReader();

    expect(shell.lookupSession.active()).toBe(true);
    expect(handoff).toHaveBeenCalledWith({ persist: false });
    expect(navigate).toHaveBeenCalledWith(['/read', 'audio-2'], {
      queryParams: { intent: 'lookup' },
    });
    fixture.destroy();
  });

  it('openCompanionAudioReader keeps a normal switch as continue', async () => {
    const epubWithAudio = ebookBook({
      otherEditions: [
        {
          id: 'audio-2',
          type: 'audiobook',
          hasFile: true,
          progressPercent: 0,
          narrator: 'Narrator',
        } as any,
      ],
    });
    const fixture = await mountEbook({}, epubWithAudio);
    const shell = fixture.componentInstance;
    const handoff = vi.spyOn(shell.readAlong, 'handoffToAudioReader').mockReturnValue({
      audioBookId: 'audio-2',
      positionSeconds: 123,
      live: true,
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    shell.openCompanionAudioReader();

    expect(handoff).toHaveBeenCalledWith({ persist: true });
    expect(navigate).toHaveBeenCalledWith(['/read', 'audio-2'], { queryParams: undefined });
    fixture.destroy();
  });

  it('switchToPairedEbook opens a normal switch with listenAlong and hands off audio', async () => {
    const fixture = await mountAudio();
    const shell = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader))
      .componentInstance as AudioReader;
    const handoff = vi.spyOn(reader, 'handoffPlayer').mockReturnValue(null as any);
    const cancel = vi.spyOn(reader, 'cancelPendingProgress');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

    shell.switchToPairedEbook();

    expect(handoff).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/read', 'ebook-2'], {
      queryParams: { listenAlong: 'book-1' },
    });
    fixture.destroy();
  });

  it('switchToPairedEbook preserves lookup and touches neither saved place', async () => {
    const fixture = await mountAudio({ sourceTime: 120, intent: 'lookup' });
    const shell = fixture.componentInstance;
    const reader = fixture.debugElement.query(By.directive(AudioReader))
      .componentInstance as AudioReader;
    const books = TestBed.inject(BooksService) as unknown as {
      updateProgress: ReturnType<typeof vi.fn>;
    };
    const handoff = vi.spyOn(reader, 'handoffPlayer').mockReturnValue(null as any);
    const cancel = vi.spyOn(reader, 'cancelPendingProgress');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    books.updateProgress.mockClear();

    shell.switchToPairedEbook();

    expect(shell.lookupSession.active()).toBe(true);
    expect(handoff).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/read', 'ebook-2'], {
      queryParams: { intent: 'lookup' },
    });
    expect(books.updateProgress).not.toHaveBeenCalled();
    fixture.destroy();
  });
});

describe('ReaderShell EditionPlaceKeeper lookup gating (PR 3)', () => {
  const initialSettleMs = EditionPlaceKeeper.SettleMs;

  const keeperBook = (overrides: Partial<Book> = {}) =>
    ({
      ...audiobook,
      id: 'book-1',
      type: 'ebook',
      fileName: 'source.epub',
      lastLocation: 'epubcfi(/6/2)',
      progressPercent: 20,
      otherEditions: [
        { id: 'audio-9', type: 'audiobook', hasFile: true, progressPercent: 0, finishedAt: null } as any,
      ],
      ...overrides,
    }) as Book;

  function spyAlignment(fixture: ComponentFixture<ReaderShell>) {
    const locateAudio = vi.fn(() => new Subject());
    const injector = (fixture.componentInstance as unknown as { injector: Injector }).injector;
    const get = injector.get.bind(injector);
    vi.spyOn(injector, 'get').mockImplementation(((token: unknown, ...rest: unknown[]) =>
      token === AlignmentService ? { locateAudio } : (get as (...a: unknown[]) => unknown)(token, ...rest)) as never);
    return locateAudio;
  }

  function stubOf(fixture: ComponentFixture<ReaderShell>): EpubReaderStub {
    return fixture.debugElement.query(By.directive(EpubReaderStub))
      .componentInstance as EpubReaderStub;
  }

  beforeEach(() => {
    booksGetSpy.mockReset();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    mockMatchMedia();
    (EditionPlaceKeeper as { SettleMs: number }).SettleMs = 20;
    rememberSwitched('book-1', 'audio-9');
  });

  afterEach(() => {
    vi.useRealTimers();
    (EditionPlaceKeeper as { SettleMs: number }).SettleMs = initialSettleMs;
    localStorage.removeItem('nostos.switch-edition.used');
  });

  async function prepare(
    queryParams: Record<string, string | number> = {},
    book: Book = keeperBook(),
  ): Promise<{ fixture: ComponentFixture<ReaderShell>; locateAudio: ReturnType<typeof vi.fn> }> {
    booksGetSpy.mockReturnValue(of(book));
    const fixture = await configureReaderShell(queryParams);
    fixture.detectChanges();
    fixture.detectChanges();
    const locateAudio = spyAlignment(fixture);
    await new Promise((resolve) => setTimeout(resolve, 130));
    fixture.detectChanges();
    vi.useFakeTimers();
    await mountReader(fixture);
    fixture.detectChanges();
    const stub = stubOf(fixture);
    (stub as unknown as { visibleExcerpt?: () => string }).visibleExcerpt = () =>
      'It was the best of times.';
    return { fixture, locateAudio };
  }

  it('makes zero alignment calls while lookup is active from a link, and resumes after it ends', async () => {
    const { fixture, locateAudio } = await prepare({
      sourceCfi: 'epubcfi(/6/4!/4/2/6:0)',
      intent: 'lookup',
    });
    const stub = stubOf(fixture);
    expect(fixture.componentInstance.lookupSession.active()).toBe(true);

    stub.progress.set({ label: 'Page 5', percentage: 30 });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(EditionPlaceKeeper.SettleMs + 5);
    expect(locateAudio).not.toHaveBeenCalled();

    stub.progress.set({ label: 'Page 6', percentage: 35 });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(EditionPlaceKeeper.MinimumGapMs);
    expect(locateAudio).not.toHaveBeenCalled();

    fixture.componentInstance.lookupSession.endViaGoBack();
    fixture.detectChanges();
    (stub as unknown as { visibleExcerpt?: () => string }).visibleExcerpt = () =>
      'It was the worst of times.';
    stub.progress.set({ label: 'Page 7', percentage: 40 });
    fixture.detectChanges();
    await vi.waitFor(() =>
      expect(locateAudio).toHaveBeenCalledExactlyOnceWith('book-1', {
        targetBookId: 'audio-9',
        excerpt: 'It was the worst of times.',
      }),
    );
    fixture.destroy();
  });

  it('makes zero alignment calls while lookup is active from an in-reader jump', async () => {
    const { fixture, locateAudio } = await prepare();
    const stub = stubOf(fixture);
    stub.flushPendingProgress.mockReturnValue(false);
    fixture.componentInstance.handleTocClick({ label: 'Chapter 2', target: 'epubcfi(/6/6)' });
    fixture.detectChanges();
    expect(fixture.componentInstance.lookupSession.active()).toBe(true);

    stub.progress.set({ label: 'Page 9', percentage: 50 });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(EditionPlaceKeeper.SettleMs + EditionPlaceKeeper.MinimumGapMs);
    expect(locateAudio).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('makes zero alignment calls while lookup is active for a finished book', async () => {
    const { fixture, locateAudio } = await prepare(
      {},
      keeperBook({ finishedAt: '2026-11-01T00:00:00Z', progressPercent: 100 }),
    );
    const stub = stubOf(fixture);
    expect(fixture.componentInstance.lookupSession.active()).toBe(true);
    expect(fixture.componentInstance.lookupSession.isFinishedLookup()).toBe(true);

    stub.progress.set({ label: 'Page 1', percentage: 1 });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(EditionPlaceKeeper.SettleMs + EditionPlaceKeeper.MinimumGapMs);
    expect(locateAudio).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('makes zero alignment calls while lookup is active from detached read-along', async () => {
    const { fixture, locateAudio } = await prepare();
    const shell = fixture.componentInstance;
    const stub = stubOf(fixture);
    shell.readAlong.active.set(true);
    shell.readAlong.syncMap.set({
      cues: [
        {
          startMs: 0,
          endMs: 10_000,
          spineIndex: 0,
          resourceHref: 'chapter1.xhtml',
          startOffset: 0,
          endOffset: 20,
          globalStartOffset: 0,
          globalEndOffset: 20,
          confidence: 0.98,
        },
      ],
    } as any);
    shell.readAlong.followAndHighlight.set(true);
    shell.readAlong.followState.set('following');
    fixture.detectChanges();

    stub.readAlongSync.userMoved.update((count) => count + 1);
    fixture.detectChanges();
    expect(shell.lookupSession.active()).toBe(true);
    expect(shell.readAlong.detached()).toBe(true);

    // Even with the companion audio stopped, lookup still blocks the keeper.
    shell.readAlong.stop();
    fixture.detectChanges();
    stub.progress.set({ label: 'Page 8', percentage: 45 });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(EditionPlaceKeeper.SettleMs + EditionPlaceKeeper.MinimumGapMs);
    expect(locateAudio).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('cancels pending source landing when Go back runs before the reader mounts', async () => {
    const { fixture } = await prepare({
      sourceCfi: 'epubcfi(/6/4!/4/2/6:0)',
      intent: 'lookup',
    });
    const shell = fixture.componentInstance;
    const stub = stubOf(fixture);
    stub.goToSource.mockClear();

    // Queue a fresh grounded source target, then Go back before it lands.
    (shell as any).pendingGroundedSourceTarget = { type: 'epub', cfi: 'epubcfi(/6/8!/4/2/2:0)' };
    const beforeGen = (shell as any).sourceNavigationGeneration;
    shell.lookupGoBack();

    expect((shell as any).pendingGroundedSourceTarget).toBeNull();
    expect((shell as any).sourceNavigationGeneration).toBeGreaterThan(beforeGen);
    (shell as any).navigateGroundedSource(beforeGen);
    expect(stub.goToSource).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('keeps finished lookup active on detached read-along Return to audio and Play from here', async () => {
    const { fixture } = await prepare(
      {},
      keeperBook({ finishedAt: '2026-11-01T00:00:00Z', progressPercent: 100 }),
    );
    const shell = fixture.componentInstance;
    const stub = stubOf(fixture);
    const updateProgressSpy = vi.spyOn((shell as any).booksService, 'updateProgress');
    shell.readAlong.active.set(true);
    shell.readAlong.syncMap.set({
      cues: [
        {
          startMs: 12_000,
          endMs: 18_000,
          spineIndex: 0,
          resourceHref: 'chapter1.xhtml',
          startOffset: 0,
          endOffset: 20,
          globalStartOffset: 0,
          globalEndOffset: 20,
          confidence: 0.98,
        },
      ],
    } as any);
    shell.readAlong.followAndHighlight.set(true);
    shell.readAlong.followState.set('detached');
    const returnSpy = vi.spyOn(shell.readAlong, 'returnToAudio');
    const seekCueSpy = vi.spyOn(shell.readAlong, 'seekToSyncedCue');
    (stub.readAlongSync.cueAtVisiblePage as ReturnType<typeof vi.fn>).mockReturnValue(shell.readAlong.syncMap()!.cues[0]);

    expect(shell.lookupSession.isFinishedLookup()).toBe(true);

    shell.returnToReadAlongAudio();
    expect(returnSpy).toHaveBeenCalledTimes(1);
    expect(shell.lookupSession.active()).toBe(true);
    expect(shell.lookupSession.isFinishedLookup()).toBe(true);
    expect(updateProgressSpy).not.toHaveBeenCalled();

    await shell.playReadAlongFromHere();
    expect(seekCueSpy).toHaveBeenCalledTimes(1);
    expect(shell.lookupSession.active()).toBe(true);
    expect(shell.lookupSession.isFinishedLookup()).toBe(true);
    expect(shell.book()?.finishedAt).toBe('2026-11-01T00:00:00Z');
    expect(updateProgressSpy).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('stops read-along without persisting when switching to a book with intent=lookup', async () => {
    const { fixture } = await prepare();
    const shell = fixture.componentInstance;
    const stopSpy = vi.spyOn(shell.readAlong, 'stop');
    // Simulate route snapshot carrying intent=lookup during loadBook.
    vi.spyOn((shell as any).route.snapshot.queryParamMap, 'get').mockImplementation((key: unknown) =>
      key === 'intent' ? 'lookup' : null,
    );

    (shell as any).loadBook('book-2');
    expect(stopSpy).toHaveBeenCalledWith({ persist: false });
    fixture.destroy();
  });
});
