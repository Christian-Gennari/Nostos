import { ComponentFixture, TestBed } from '@angular/core/testing';
import {of, Subject} from 'rxjs';

import { AudioReader, PLAYING_SAVE_INTERVAL_MS, parseTimeString } from './audio-reader.component';
import { BooksService } from '../../core/services/books.service';
import { Book } from '../../core/dtos/book.dtos';
import type { Note } from '../../core/dtos/note.dtos';
import { AUDIO_PLAYER_FACTORY, PlaylistCallbacks, PlaylistTrack } from '../../core/media/track-playlist-player';
import { AudioHandoffService } from '../read-along/audio-handoff.service';
import { ReaderLookupSession, type LookupBookInit } from '../reader-lookup-session';

// A fake player so specs can drive the player lifecycle (onload / onloaderror)
// without real media loading. `config` holds the callbacks the reader passed.
const playerState = { instances: [] as any[] };

const FAKE_PLAYER = {
  provide: AUDIO_PLAYER_FACTORY,
  useValue: (tracks: PlaylistTrack[], config: PlaylistCallbacks) => {
    const instance = {
      config,
      tracks,
      unload: vi.fn(),
      duration: vi.fn(() => 7200),
      seek: vi.fn(() => 0),
      playing: vi.fn(() => false),
      play: vi.fn(),
      pause: vi.fn(),
      rate: vi.fn(),
    };
    playerState.instances.push(instance);
    return instance;
  },
};

function mockPlayer(component: AudioReader): any {
  // Read what the component actually received from the factory; the player
  // reference is the production seam.
  expect(component.player).toBeDefined();
  return component.player as any;
}

describe('parseTimeString (issue #6)', () => {
  it('parses M:SS', () => {
    expect(parseTimeString('1:30')).toBe(90);
    expect(parseTimeString('0:00')).toBe(0);
    expect(parseTimeString('0:05')).toBe(5);
    expect(parseTimeString('12:34')).toBe(754);
  });

  it('parses H:MM:SS', () => {
    expect(parseTimeString('1:05:20')).toBe(3920);
    expect(parseTimeString('0:00:00')).toBe(0);
    expect(parseTimeString('0:01:00')).toBe(60);
  });

  it('accepts single-digit segments', () => {
    expect(parseTimeString('5:3')).toBe(303);
    expect(parseTimeString('1:2:3')).toBe(3723);
  });

  it('trims surrounding whitespace', () => {
    expect(parseTimeString('  1:30  ')).toBe(90);
  });

  it('returns null for empty / whitespace input', () => {
    expect(parseTimeString('')).toBeNull();
    expect(parseTimeString('   ')).toBeNull();
  });

  it('returns null for non-numeric or partial input', () => {
    expect(parseTimeString('abc')).toBeNull();
    expect(parseTimeString('1:')).toBeNull();
    expect(parseTimeString(':30')).toBeNull();
    expect(parseTimeString('1:30:00:00')).toBeNull();
    expect(parseTimeString('1:2:3:4')).toBeNull();
  });

  it('returns null for negative input', () => {
    expect(parseTimeString('-1:00')).toBeNull();
  });

  it('returns null for null / undefined input', () => {
    expect(parseTimeString(null as unknown as string)).toBeNull();
    expect(parseTimeString(undefined as unknown as string)).toBeNull();
  });

  it('returns permissive totals (caller clamps to duration)', () => {
    // Plan: 99:99 -> 6039s, then clamp to duration(). Parser does not reject.
    expect(parseTimeString('99:99')).toBe(6039);
    expect(parseTimeString('1:60')).toBe(120);
    expect(parseTimeString('1:00:99')).toBe(3699);
    expect(parseTimeString('1:99:00')).toBe(9540);
  });

  it('handles large hour values without overflow (caller clamps to duration)', () => {
    expect(parseTimeString('99:00:00')).toBe(356400);
  });
});

describe('AudioReader jump-to-timestamp (issue #6)', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [FAKE_PLAYER],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    // bookId is a required input; provide a placeholder so the constructor effect
    // does not throw before our individual tests can set up state.
    fixture.componentRef.setInput('bookId', 'test-book-id');
  });

  it('applies a queued source timestamp after audio metadata is available', () => {
    fixture.detectChanges();
    const player = mockPlayer(component);

    component.goToSource({ type: 'audio', audioTime: 53 });
    expect(component.currentTime()).toBe(0);
    player.config.onload();

    expect(player.seek).toHaveBeenCalledWith(53);
    expect(component.currentTime()).toBe(53);
  });

  it('does not enter edit mode when duration is zero', () => {
    expect(component.duration()).toBe(0);
    component.startEditingTime();
    expect(component.isEditingTime()).toBe(false);
  });

  it('turns the current moment into a re-pin anchor and keeps a clip length', () => {
    fixture.detectChanges();
    component.duration.set(600);
    component.currentTime.set(125.26);
    const base = { id: 'n-1', bookId: 'book-1', content: '', createdAt: '2026-01-01T00:00:00Z' } as Note;

    expect(component.repinPlaceAnchor(base)).toEqual({
      cfiRange: '125.3',
      sourceAnchorKind: 'audio_timestamp',
      sourceAnchorValue: '125.3',
    });
    expect(component.repinPlaceAnchor({
      ...base,
      kind: 'passage',
      sourceAnchorKind: 'audio_timestamp',
      sourceAnchorValue: '30',
      passageEnd: '45',
    })).toEqual({
      sourceAnchorKind: 'audio_timestamp',
      sourceAnchorValue: '125.3',
      passageEnd: '140.3',
    });
  });

  it('cancels cleanly without seeking', () => {
    component.duration.set(600);
    component.startEditingTime();
    expect(component.isEditingTime()).toBe(true);
    component.cancelTimeEdit();
    expect(component.isEditingTime()).toBe(false);
  });

  it('is idempotent on commit when not editing (no double-blur seek)', () => {
    component.duration.set(600);
    expect(component.isEditingTime()).toBe(false);
    component.commitTimeEdit('5:00');
    // isEditingTime was never set true; commit must be a no-op.
    expect(component.isEditingTime()).toBe(false);
  });

  it('cancels silently on malformed input and exits edit mode', () => {
    component.duration.set(600);
    component.startEditingTime();
    component.commitTimeEdit('not-a-time');
    expect(component.isEditingTime()).toBe(false);
  });

  it('clamps a value greater than duration via commitTimeEdit (no direct seek past end)', () => {
    component.duration.set(600);
    // Spy on goToTime so we can assert that commitTimeEdit invoked it with the
    // clamped value, not the raw 99:99 (=6039s) value.
    const seen: number[] = [];
    const original = (component as unknown as { goToTime: (n: number) => void }).goToTime;
    (component as unknown as { goToTime: (n: number) => void }).goToTime = (n: number) => {
      seen.push(n);
    };
    try {
      component.startEditingTime();
      component.commitTimeEdit('99:99');
    } finally {
      (component as unknown as { goToTime: (n: number) => void }).goToTime = original;
    }
    expect(seen).toEqual([600]);
    expect(component.isEditingTime()).toBe(false);
  });
});

function makeBook(overrides: Partial<Book> = {}): Book {
  return {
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
    lastLocation: null,
    progressPercent: 0,
    lastReadAt: null,
    rating: 0,
    isFavorite: false,
    personalReview: null,
    finishedAt: null,
    ...overrides,
  } as Book;
}

describe('AudioReader single-fetch + restore + loading state (issue #7)', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  const booksServiceMock = {
    get: vi.fn(),
    updateProgress: vi.fn(() => of(null)),
  };

  beforeEach(async () => {
    playerState.instances.length = 0;
    booksServiceMock.get.mockReset();
    booksServiceMock.updateProgress.mockReset();

    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [{ provide: BooksService, useValue: booksServiceMock }, FAKE_PLAYER],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
  });

  function render(book: Book) {
    fixture.componentRef.setInput('bookId', book.id);
    fixture.componentRef.setInput('book', book);
    fixture.detectChanges();
  }

  function captureGoToTime(): { seen: number[]; restore: () => void } {
    const seen: number[] = [];
    const original = (component as unknown as { goToTime: (n: number) => void }).goToTime;
    (component as unknown as { goToTime: (n: number) => void }).goToTime = (n: number) => {
      seen.push(n);
    };
    return { seen, restore: () => ((component as unknown as { goToTime: (n: number) => void }).goToTime = original) };
  }

  it('restores playback from the passed-in lastLocation without a second book fetch', () => {
    render(makeBook({ lastLocation: '3721.5' }));

    const { seen, restore } = captureGoToTime();
    try {
      component.restoreProgress();
    } finally {
      restore();
    }

    expect(seen).toEqual([3721.5]);
    expect(booksServiceMock.get).not.toHaveBeenCalled();
  });

  it('does not seek when lastLocation is missing', () => {
    render(makeBook({ lastLocation: null }));

    const { seen, restore } = captureGoToTime();
    try {
      component.restoreProgress();
    } finally {
      restore();
    }

    expect(seen).toEqual([]);
    expect(booksServiceMock.get).not.toHaveBeenCalled();
  });

  it('does not seek when lastLocation is not a valid timestamp', () => {
    render(makeBook({ lastLocation: 'not-a-timestamp' }));

    const { seen, restore } = captureGoToTime();
    try {
      component.restoreProgress();
    } finally {
      restore();
    }

    expect(seen).toEqual([]);
    expect(booksServiceMock.get).not.toHaveBeenCalled();
  });

  it('builds the table of contents from the passed-in book chapters without a fetch', () => {
    render(
      makeBook({
        chapters: [
          { title: 'Book One', startTime: 0 },
          { title: 'Book Two', startTime: 3661 },
        ],
      }),
    );

    expect(component.toc()).toEqual([
      { label: 'Book One', target: 0, children: [] },
      { label: 'Book Two', target: 3661, children: [] },
    ]);
    expect(booksServiceMock.get).not.toHaveBeenCalled();
  });

  it('plays a single-file book as a playlist of one, its length read from the file (issue #1161)', () => {
    const book = makeBook();
    render(book);

    expect(mockPlayer(component).tracks).toEqual([{ url: `/api/books/${book.id}/file`, duration: 0 }]);
  });

  it('shows the loading state while the player initializes and clears it on load', () => {
    render(makeBook());

    const fakePlayer = mockPlayer(component);
    expect(fakePlayer).toBeDefined();
    expect(component.loading()).toBe(true);
    const loading = fixture.nativeElement.querySelector('[data-testid="audio-loading"]') as HTMLElement;
    expect(loading.textContent).toContain('Loading audio');
    expect(loading.querySelector('nostos-loading-indicator')).not.toBeNull();
    expect(loading.querySelector('.audio-loading-icon')).toBeNull();

    fakePlayer.config.onload();
    fixture.detectChanges();

    expect(component.loading()).toBe(false);
    expect(component.duration()).toBe(7200);
    expect(fixture.nativeElement.textContent).not.toContain('Loading audio');
  });

  it('clears the loading state and surfaces an error on load failure', () => {
    render(makeBook());

    const fakePlayer = mockPlayer(component);
    expect(fakePlayer).toBeDefined();
    expect(component.loading()).toBe(true);

    fakePlayer.config.onloaderror();
    fixture.detectChanges();

    expect(component.loading()).toBe(false);
    expect(component.loadError()).toBe('Could not load the audio.');
    expect(fixture.nativeElement.textContent).toContain('Could not load the audio');
  });
});

describe('AudioReader audio quick wins (speeds, chapters, persisted rate)', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  const booksServiceMock = {
    get: vi.fn(),
    updateProgress: vi.fn(() => of(null)),
  };

  beforeEach(async () => {
    playerState.instances.length = 0;
    booksServiceMock.get.mockReset();
    booksServiceMock.updateProgress.mockReset();
    localStorage.clear();

    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [{ provide: BooksService, useValue: booksServiceMock }, FAKE_PLAYER],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
  });

  const speedTrigger = (): HTMLButtonElement =>
    fixture.nativeElement.querySelector('[data-testid="audio-speed"] [data-testid="playback-speed-trigger"]');
  const openSpeedMenu = () => {
    speedTrigger().click();
    fixture.detectChanges();
  };
  const overlayButton = (testId: string): HTMLButtonElement =>
    document.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;

  afterEach(() => document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove()));

  it('offers a short preset list, with a fine step beside it (issue #1200)', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    // Issue #227 §2: nine entries was too much choice for a once-a-session control.
    expect(component.availableRates).toEqual([0.75, 1, 1.25, 1.5, 2]);

    openSpeedMenu();
    const choices = Array.from(document.querySelectorAll('[data-testid="playback-speed-menu"] [role="menuitemradio"]'));
    expect(choices.map((el) => el.textContent?.trim())).toEqual(['0.75×', '1×', '1.25×', '1.5×', '2×']);

    overlayButton('playback-speed-faster').click();
    fixture.detectChanges();
    expect(component.currentRate()).toBe(1.05);
    overlayButton('playback-speed-slower').click();
    fixture.detectChanges();
    expect(component.currentRate()).toBe(1);
  });

  it('clamps the fine step to the supported range', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.detectChanges();
    component.setRate(3);
    fixture.detectChanges();
    openSpeedMenu();
    overlayButton('playback-speed-faster').click();
    fixture.detectChanges();
    expect(component.currentRate()).toBe(3);

    component.setRate(0.5);
    fixture.detectChanges();
    overlayButton('playback-speed-slower').click();
    fixture.detectChanges();
    expect(component.currentRate()).toBe(0.5);
  });

  it('remembers the chosen speed reader-wide, not per book', () => {
    fixture.componentRef.setInput('bookId', 'book-42');
    fixture.detectChanges();

    component.setRate(2);
    expect(component.currentRate()).toBe(2);
    expect(localStorage.getItem('nostos.audio-rate')).toBe('2');
    expect(localStorage.getItem('nostos.audio-rate.book-42')).toBeNull();
  });

  it('restores the remembered speed on init', () => {
    localStorage.setItem('nostos.audio-rate', '1.75');
    fixture.componentRef.setInput('bookId', 'book-7');
    fixture.detectChanges();

    expect(component.currentRate()).toBe(1.75);

    // Applied to the player once the audio loads.
    mockPlayer(component).config.onload();
    expect(mockPlayer(component).rate).toHaveBeenCalledWith(1.75);
  });

  function renderBook(book: Book) {
    fixture.componentRef.setInput('bookId', book.id);
    fixture.componentRef.setInput('book', book);
    fixture.detectChanges();
  }

  it("opens at the book's saved speed, ahead of the device's last one", () => {
    localStorage.setItem('nostos.audio-rate', '1.75');
    renderBook(makeBook({ playbackRate: 1.3 }));

    expect(component.currentRate()).toBe(1.3);
    mockPlayer(component).config.onload();
    expect(mockPlayer(component).rate).toHaveBeenCalledWith(1.3);
    // Opening the book does not overwrite what the device last chose.
    expect(localStorage.getItem('nostos.audio-rate')).toBe('1.75');
  });

  it('falls back to the device speed when the book has none saved', () => {
    localStorage.setItem('nostos.audio-rate', '1.75');
    renderBook(makeBook({ playbackRate: null }));

    expect(component.currentRate()).toBe(1.75);
  });

  it('sends a chosen speed with the position save, and nothing before one is chosen', () => {
    renderBook(makeBook({ lastLocation: '100' }));
    mockPlayer(component).config.onload();
    booksServiceMock.updateProgress.mockClear();

    (component as unknown as { saveProgressImmediately: () => void }).saveProgressImmediately();
    expect(booksServiceMock.updateProgress.mock.calls.every((call: unknown[]) => call.length === 3)).toBe(true);

    component.setRate(1.4);
    const last = booksServiceMock.updateProgress.mock.calls.at(-1) as unknown[];
    expect(last[3]).toBe(1.4);
  });

  it('adopts a speed that was saved per book before this change', () => {
    localStorage.setItem('nostos.audio-rate.book-9', '1.5');
    fixture.componentRef.setInput('bookId', 'book-9');
    fixture.detectChanges();

    expect(component.currentRate()).toBe(1.5);
    expect(localStorage.getItem('nostos.audio-rate')).toBe('1.5');
  });

  it('keeps the transport at three controls and leaves chapters to the list', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook());
    fixture.detectChanges();

    const transport = fixture.nativeElement.querySelectorAll('.main-controls button');
    expect(transport.length).toBe(3);
    // The chapter list (shell panel) and the scrubber are the chapter navigation now.
    expect(fixture.nativeElement.querySelector('[data-testid="audio-prev-chapter"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="audio-next-chapter"]')).toBeNull();
    expect(component.hasChapters()).toBe(false);
  });

  it('gives the play/pause transport a state-aware accessible name', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook());
    fixture.detectChanges();

    const play = fixture.nativeElement.querySelector('.play-btn') as HTMLButtonElement;
    expect(play.getAttribute('aria-label')).toBe('Play');

    component.isPlaying.set(true);
    fixture.detectChanges();
    expect(play.getAttribute('aria-label')).toBe('Pause');
  });

  it('uses one time format for both ends of the pair (issue #227 §4)', () => {
    component.duration.set(15 * 3600 + 59 * 60);
    component.currentTime.set(0);
    expect(component.timeLabels()).toEqual({ current: '0:00:00', total: '15:59:00' });

    // A media without hours keeps m:ss on both sides.
    component.duration.set(1800);
    component.currentTime.set(90);
    expect(component.timeLabels()).toEqual({ current: '1:30', total: '30:00' });
  });

  it('draws the scrubber with the shared slider, filled to the position (issue #1199)', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook());
    fixture.detectChanges();
    component.duration.set(200);
    component.currentTime.set(50);
    fixture.detectChanges();

    const scrubber = fixture.nativeElement.querySelector('[data-testid="audio-scrubber"]') as HTMLInputElement;
    expect(scrubber.classList).toContain('nostos-range');
    expect(scrubber.getAttribute('aria-label')).toBe('Playback position');
    expect(scrubber.style.getPropertyValue('--range-fill')).toBe('25%');
  });

  it('writes the multiplication sign, not the letter x', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    component.setRate(1.25);
    fixture.detectChanges();
    expect(speedTrigger().textContent?.trim()).toBe('1.25×');
  });

  it('jumps between chapters with next/prev', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput(
      'book',
      makeBook({
        chapters: [
          { title: 'One', startTime: 0 },
          { title: 'Two', startTime: 600 },
          { title: 'Three', startTime: 1200 },
        ],
      }),
    );
    fixture.detectChanges();

    const seen: number[] = [];
    const original = (component as unknown as { goToTime: (n: number) => void }).goToTime;
    (component as unknown as { goToTime: (n: number) => void }).goToTime = (n: number) => {
      seen.push(n);
    };
    try {
      component.currentTime.set(610);
      component.nextChapter();
      component.prevChapter();
    } finally {
      (component as unknown as { goToTime: (n: number) => void }).goToTime = original;
    }
    expect(seen).toEqual([1200, 600]);
  });

});

describe('AudioReader sleep timer (issue #47)', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  const booksServiceMock = {
    get: vi.fn(),
    updateProgress: vi.fn(() => of(null)),
  };

  beforeEach(async () => {
    playerState.instances.length = 0;
    booksServiceMock.get.mockReset();
    booksServiceMock.updateProgress.mockReset();

    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [{ provide: BooksService, useValue: booksServiceMock }, FAKE_PLAYER],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('bookId', 'test-book-id');
    fixture.detectChanges();

    // Scope fake timers to this suite only (the other suites use real timers).
    // Fake just the timers the sleep timer uses; leave queueMicrotask real so
    // Angular's signal/effect machinery keeps flushing normally.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove());
  });

  const sleepMenu = (): HTMLElement | null => document.querySelector('[data-testid="audio-sleep-menu"]');
  const openSleepMenu = () => {
    (fixture.nativeElement.querySelector('[data-testid="audio-sleep-trigger"]') as HTMLButtonElement).click();
    fixture.detectChanges();
  };

  it('arms a preset: sets the timer state and shows the remaining time', () => {
    expect(mockPlayer(component)).toBeDefined();

    component.selectSleepTimer(30);

    expect(component.sleepTimerMinutes()).toBe(30);
    expect(component.sleepRemainingSeconds()).toBe(1800);

    fixture.detectChanges();
    const label = fixture.nativeElement.querySelector('[data-testid="sleep-timer-label"]');
    expect(label.textContent).toContain('30:00');

    // The countdown ticks down once per second.
    vi.advanceTimersByTime(60_000);
    expect(component.sleepRemainingSeconds()).toBe(1740);

    fixture.detectChanges();
    expect(label.textContent).toContain('29:00');
  });

  it('pauses playback and clears the armed state when the timer expires', () => {
    const fakePlayer = mockPlayer(component);
    expect(fakePlayer).toBeDefined();

    component.selectSleepTimer(15);
    vi.advanceTimersByTime(15 * 60 * 1000);

    expect(fakePlayer.pause).toHaveBeenCalled();
    expect(component.sleepTimerMinutes()).toBeNull();
    expect(component.sleepDeadline()).toBeNull();
    expect(component.sleepRemainingSeconds()).toBe(0);
    expect(component.sleepStatusMessage()).toBe('Sleep timer finished. Playback paused.');

    fixture.detectChanges();
    const status = fixture.nativeElement.querySelector('[data-testid="sleep-status-message"]');
    expect(status).not.toBeNull();
    expect(status.textContent).toContain('Sleep timer finished');
  });

  it('resets the countdown when the preset is changed while armed', () => {
    component.selectSleepTimer(45);
    expect(component.sleepRemainingSeconds()).toBe(2700);

    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(component.sleepRemainingSeconds()).toBe(2100);

    component.selectSleepTimer(15);
    expect(component.sleepTimerMinutes()).toBe(15);
    expect(component.sleepRemainingSeconds()).toBe(900);

    // The countdown restarted from the new preset, not the old deadline.
    vi.advanceTimersByTime(60_000);
    expect(component.sleepRemainingSeconds()).toBe(840);
  });

  it("disarms immediately when 'Off' is selected", () => {
    const fakePlayer = mockPlayer(component);
    expect(fakePlayer).toBeDefined();

    component.selectSleepTimer(30);
    vi.advanceTimersByTime(2 * 60 * 1000);
    expect(component.sleepRemainingSeconds()).toBe(1680);

    component.selectSleepTimer(null);

    expect(component.sleepTimerMinutes()).toBeNull();
    expect(component.sleepDeadline()).toBeNull();
    expect(component.sleepRemainingSeconds()).toBe(0);
    // Off just disarms — it must not pause playback.
    expect(fakePlayer.pause).not.toHaveBeenCalled();

    // No countdown continues after disarming.
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(component.sleepTimerMinutes()).toBeNull();
    expect(component.sleepRemainingSeconds()).toBe(0);
  });

  it('clears the countdown interval when the component is destroyed (no leaked timers)', () => {
    component.selectSleepTimer(30);
    const intervalId = (component as unknown as { sleepTimerInterval: number | null }).sleepTimerInterval;
    expect(intervalId).not.toBeNull();

    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    fixture.destroy();

    expect(clearSpy).toHaveBeenCalledWith(intervalId);

    // Advancing time after destroy must not throw or resurrect any tick.
    expect(() => vi.advanceTimersByTime(10 * 60 * 1000)).not.toThrow();
  });

  it('keeps counting down wall-clock time while playback is paused (wall-clock decision)', () => {
    const fakePlayer = mockPlayer(component);
    expect(fakePlayer).toBeDefined();

    component.selectSleepTimer(30);
    // Simulate the user pausing playback (the player fires onpause).
    fakePlayer.config.onpause();
    expect(component.isPlaying()).toBe(false);

    vi.advanceTimersByTime(5 * 60 * 1000);

    // The countdown kept running despite playback being paused — the timer is
    // a wall-clock sleep timer, not a play-time quota.
    expect(component.sleepTimerMinutes()).toBe(30);
    expect(component.sleepRemainingSeconds()).toBe(1500);
  });

  it('shows a brief status message on expiry and clears it after a few seconds', () => {
    component.selectSleepTimer(15);
    vi.advanceTimersByTime(15 * 60 * 1000);

    expect(component.sleepStatusMessage()).toBe('Sleep timer finished. Playback paused.');

    vi.advanceTimersByTime(5000);
    expect(component.sleepStatusMessage()).toBeNull();
  });

  it('offers the Off/15/30/45/60 presets in a menu beside the speed (issue #1200)', () => {
    openSleepMenu();

    const menu = sleepMenu();
    expect(menu?.getAttribute('role')).toBe('menu');
    const options = Array.from(menu!.querySelectorAll('.sleep-option'));
    expect(options.map((el) => el.textContent?.trim())).toEqual(['Off', '15 min', '30 min', '45 min', '60 min']);
    expect(options.every((el) => el.getAttribute('role') === 'menuitemradio')).toBe(true);
    expect(options[0].getAttribute('aria-checked')).toBe('true');

    // Choosing closes the menu and arms the chosen preset.
    (options[3] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(sleepMenu()).toBeNull();
    expect(component.sleepTimerMinutes()).toBe(45);
  });

  it('pauses at the next chapter start instead of a clock deadline (issue #209)', () => {
    fixture.componentRef.setInput(
      'book',
      makeBook({
        chapters: [
          { title: 'One', startTime: 0 },
          { title: 'Two', startTime: 600 },
          { title: 'Three', startTime: 1200 },
        ],
      }),
    );
    fixture.detectChanges();
    const fakePlayer = mockPlayer(component);
    fakePlayer.config.onload();

    component.currentTime.set(610);
    component.selectSleepAtChapterEnd();
    expect(component.sleepAtChapterEnd()).toBe(true);
    expect(component.sleepLabel()).toBe('Chapter end');

    // Inside the chapter nothing happens; the position reaching 1200 does.
    // The progress watch is restarted here so it runs on the fake clock — the
    // component started it during init, before this suite replaced the timers.
    component.startProgressTracking();
    fakePlayer.seek = vi.fn(() => 1200);
    vi.advanceTimersByTime(1000);

    expect(fakePlayer.pause).toHaveBeenCalled();
    expect(component.sleepAtChapterEnd()).toBe(false);
    expect(component.sleepStatusMessage()).toBe('Chapter finished. Playback paused.');
  });

  it('re-arms to the following chapter when the position jumps past the armed one', () => {
    fixture.componentRef.setInput(
      'book',
      makeBook({
        chapters: [
          { title: 'One', startTime: 0 },
          { title: 'Two', startTime: 600 },
          { title: 'Three', startTime: 1200 },
          { title: 'Four', startTime: 1800 },
        ],
      }),
    );
    fixture.detectChanges();
    const fakePlayer = mockPlayer(component);
    fakePlayer.config.onload();

    component.currentTime.set(610);
    component.selectSleepAtChapterEnd();

    // A jump to 1300 skips the 1200 boundary. Seeking is user intent, so it must
    // NOT fire — the armed target moves to the next chapter start instead.
    component.goToTime(1300);
    expect(fakePlayer.pause).not.toHaveBeenCalled();
    expect(component.sleepAtChapterEnd()).toBe(true);

    component.startProgressTracking();
    fakePlayer.seek = vi.fn(() => 1800);
    vi.advanceTimersByTime(1000);
    expect(fakePlayer.pause).toHaveBeenCalled();
  });

  it('stays armed but inert past the last chapter start', () => {
    fixture.componentRef.setInput(
      'book',
      makeBook({ chapters: [{ title: 'One', startTime: 0 }] }),
    );
    fixture.detectChanges();
    const fakePlayer = mockPlayer(component);
    fakePlayer.config.onload();

    component.currentTime.set(100);
    component.selectSleepAtChapterEnd();

    // No chapter follows, so the target is the end of the media; nothing fires
    // mid-chapter and the state stays visible.
    fakePlayer.seek = vi.fn(() => 200);
    vi.advanceTimersByTime(1000);
    expect(fakePlayer.pause).not.toHaveBeenCalled();
    expect(component.sleepLabel()).toBe('Chapter end');
  });

  it('treats the chapter mode and the minute presets as mutually exclusive', () => {
    fixture.componentRef.setInput(
      'book',
      makeBook({ chapters: [{ title: 'One', startTime: 0 }, { title: 'Two', startTime: 600 }] }),
    );
    fixture.detectChanges();

    component.currentTime.set(100);
    component.selectSleepAtChapterEnd();
    expect(component.sleepArmed()).toBe(true);

    component.selectSleepTimer(30);
    expect(component.sleepAtChapterEnd()).toBe(false);
    expect(component.sleepTimerMinutes()).toBe(30);
    expect(component.sleepLabel()).not.toBe('Chapter end');

    component.selectSleepAtChapterEnd();
    expect(component.sleepTimerMinutes()).toBeNull();

    component.selectSleepTimer(null);
    expect(component.sleepArmed()).toBe(false);
    expect(component.sleepLabel()).toBe('Off');
  });

  it('offers Chapter end in the menu only when the file has chapters', () => {
    fixture.componentRef.setInput('book', makeBook());
    fixture.detectChanges();
    openSleepMenu();
    expect(document.querySelector('[data-testid="audio-sleep-chapter-end"]')).toBeNull();
    openSleepMenu(); // the trigger toggles: this closes it

    fixture.componentRef.setInput(
      'book',
      makeBook({ chapters: [{ title: 'One', startTime: 0 }] }),
    );
    fixture.detectChanges();
    openSleepMenu();
    expect(document.querySelector('[data-testid="audio-sleep-chapter-end"]')).not.toBeNull();
  });
});

describe('AudioReader with a multi-track audiobook (issue #835)', () => {
  // The playlist player drives one <audio> element; the test environment has
  // no media stack, so a minimal element stands in for it.
  class StubAudio extends EventTarget {
    static instances: StubAudio[] = [];
    src = '';
    preload = '';
    currentTime = 0;
    paused = true;
    ended = false;
    playbackRate = 1;
    defaultPlaybackRate = 1;
    constructor() {
      super();
      StubAudio.instances.push(this);
    }
    load(): void {}
    play(): Promise<void> {
      this.paused = false;
      this.dispatchEvent(new Event('playing'));
      return Promise.resolve();
    }
    pause(): void {
      this.paused = true;
    }
    removeAttribute(): void {
      this.src = '';
    }
  }

  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;

  beforeEach(async () => {
    StubAudio.instances = [];
    playerState.instances.length = 0;
    vi.stubGlobal('Audio', StubAudio);
    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [
        { provide: BooksService, useValue: { updateProgress: vi.fn(() => of(null)) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('bookId', 'multi-track-book');
    fixture.componentRef.setInput(
      'book',
      makeBook({
        fileName: null,
        lastLocation: '130',
        chapters: [
          { title: 'One', startTime: 0 },
          { title: 'Two', startTime: 100 },
        ],
        tracks: [
          { number: 1, title: 'One', duration: 100, bytes: 10, contentType: 'audio/mpeg' },
          { number: 2, title: 'Two', duration: 200, bytes: 20, contentType: 'audio/mpeg' },
        ],
      }),
    );
  });

  afterEach(() => {
    fixture.destroy();
    vi.unstubAllGlobals();
  });

  it('plays the tracks through one audio element, first requesting the track of the saved position (issue #1391)', () => {
    fixture.detectChanges();

    expect(StubAudio.instances.length).toBe(1);
    expect(StubAudio.instances[0].src).toBe('/api/books/multi-track-book/tracks/2');
    expect(playerState.instances.length).toBe(0);
  });

  it('shows one continuous book and resumes at the saved position in the right track', () => {
    fixture.detectChanges();
    const audio = StubAudio.instances[0];

    audio.dispatchEvent(new Event('loadedmetadata'));

    expect(component.loading()).toBe(false);
    expect(component.duration()).toBe(300);
    // 130 s into the book is 30 s into the second track.
    expect(audio.src).toBe('/api/books/multi-track-book/tracks/2');
    expect(component.currentTime()).toBe(130);

    audio.dispatchEvent(new Event('loadedmetadata'));
    expect(audio.currentTime).toBe(30);
    expect(component.timeLabels()).toEqual({ current: '2:10', total: '5:00' });
  });

  it('does not restart playback when the book object is refreshed', () => {
    fixture.detectChanges();
    const audio = StubAudio.instances[0];
    audio.dispatchEvent(new Event('loadedmetadata'));

    fixture.componentRef.setInput(
      'book',
      makeBook({
        fileName: null,
        lastLocation: '5',
        tracks: [
          { number: 1, title: 'One', duration: 100, bytes: 10, contentType: 'audio/mpeg' },
          { number: 2, title: 'Two', duration: 200, bytes: 20, contentType: 'audio/mpeg' },
        ],
      }),
    );
    fixture.detectChanges();

    expect(StubAudio.instances.length).toBe(1);
    expect(component.currentTime()).toBe(130);
  });
});


describe('AudioReader current chapter (issue #904)', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  // The test environment has no Media Session; the stand-in records every
  // metadata object the component writes.
  let written: MediaMetadataInit[];

  const chapters = [
    { title: 'Book I: The Quarrel', startTime: 0 },
    { title: 'Book II: The Dream', startTime: 600 },
    { title: 'Book III: The Duel', startTime: 1200 },
  ];

  beforeEach(async () => {
    playerState.instances.length = 0;
    written = [];
    vi.stubGlobal(
      'MediaMetadata',
      class {
        constructor(init: MediaMetadataInit) {
          written.push(init);
        }
      },
    );
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        metadata: null,
        playbackState: 'none',
        setActionHandler: vi.fn(),
        setPositionState: vi.fn(),
      },
    });

    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [
        { provide: BooksService, useValue: { updateProgress: vi.fn(() => of(null)) } },
        FAKE_PLAYER,
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    fixture.destroy();
    delete (navigator as unknown as { mediaSession?: unknown }).mediaSession;
    vi.unstubAllGlobals();
  });

  function render(book: Book) {
    fixture.componentRef.setInput('bookId', book.id);
    fixture.componentRef.setInput('book', book);
    fixture.detectChanges();
    mockPlayer(component).config.onload();
    fixture.detectChanges();
  }

  function chapterButton(): HTMLButtonElement | null {
    return fixture.nativeElement.querySelector('[data-testid="audio-current-chapter"]');
  }

  /** One second of playback: the tick reads the position from the player. */
  function tickAt(seconds: number) {
    component.currentTime.set(seconds);
    fixture.detectChanges();
  }

  it('shows the chapter the position falls in and follows it across a boundary', () => {
    render(makeBook({ chapters }));

    expect(chapterButton()!.textContent!.trim()).toBe('Book I: The Quarrel');

    tickAt(599);
    expect(chapterButton()!.textContent!.trim()).toBe('Book I: The Quarrel');

    tickAt(600);
    expect(chapterButton()!.textContent!.trim()).toBe('Book II: The Dream');
  });

  it('follows a seek, whichever control made it', () => {
    render(makeBook({ chapters }));

    component.seek({ target: { value: '1250' } });
    fixture.detectChanges();
    expect(chapterButton()!.textContent!.trim()).toBe('Book III: The Duel');

    component.goTo(600);
    fixture.detectChanges();
    expect(chapterButton()!.textContent!.trim()).toBe('Book II: The Dream');

    component.startEditingTime();
    component.commitTimeEdit('0:30');
    fixture.detectChanges();
    expect(chapterButton()!.textContent!.trim()).toBe('Book I: The Quarrel');
  });

  it('opens on the saved chapter when resuming', () => {
    render(makeBook({ chapters, lastLocation: '1300' }));

    expect(chapterButton()!.textContent!.trim()).toBe('Book III: The Duel');
  });

  it('names the chapter for assistive tech, offers the full title, and is not a live region', () => {
    render(makeBook({ chapters }));

    const button = chapterButton()!;
    expect(button.getAttribute('aria-label')).toBe(
      'Current chapter: Book I: The Quarrel. Open contents',
    );
    expect(button.title).toBe('Book I: The Quarrel');
    const line = fixture.nativeElement.querySelector('.chapter-line') as HTMLElement;
    expect(line.hasAttribute('aria-live')).toBe(false);
    expect(line.getAttribute('role')).toBeNull();
  });

  it('asks the shell for Contents when activated', () => {
    render(makeBook({ chapters }));
    const requested = vi.fn();
    component.contentsRequested.subscribe(requested);

    chapterButton()!.click();

    expect(requested).toHaveBeenCalledTimes(1);
  });

  it('renders no chapter line for a book without chapters', () => {
    render(makeBook({ chapters: [] }));

    expect(fixture.nativeElement.querySelector('.chapter-line')).toBeNull();
    expect(chapterButton()).toBeNull();
    expect(component.currentChapter()).toBeNull();
  });

  it('keeps the line, empty, before the first chapter start', () => {
    render(makeBook({ chapters: [{ title: 'Chapter 1', startTime: 30 }] }));

    expect(fixture.nativeElement.querySelector('.chapter-line')).not.toBeNull();
    expect(chapterButton()).toBeNull();

    tickAt(30);
    expect(chapterButton()!.textContent!.trim()).toBe('Chapter 1');
  });

  it('puts the chapter on the lock screen and rewrites it once per chapter change', () => {
    render(makeBook({ chapters, series: 'Epic Cycle', narrator: 'A. Reader' }));

    expect(written).toEqual([
      { title: 'Book I: The Quarrel', artist: 'Homer', album: 'The Iliad', artwork: [] },
    ]);

    // Ticks inside the chapter write nothing.
    for (const second of [1, 2, 3, 599]) tickAt(second);
    expect(written.length).toBe(1);

    tickAt(600);
    for (const second of [601, 602]) tickAt(second);
    expect(written.length).toBe(2);
    expect(written[1]).toEqual({
      title: 'Book II: The Dream',
      artist: 'Homer',
      album: 'The Iliad',
      artwork: [],
    });
  });

  it('keeps the book metadata on the lock screen for a book without chapters', () => {
    render(makeBook({ chapters: [], series: 'Epic Cycle' }));
    for (const second of [1, 600, 1200]) tickAt(second);

    expect(written).toEqual([
      { title: 'The Iliad', artist: 'Homer', album: 'Epic Cycle', artwork: [] },
    ]);
  });
});

describe('AudioReader keeps its place when the player loses it', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  let fakePlayer: any;
  let visibility: DocumentVisibilityState;
  const booksServiceMock = { updateProgress: vi.fn(() => of(null)) };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    booksServiceMock.updateProgress.mockClear();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);

    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [{ provide: BooksService, useValue: booksServiceMock }, FAKE_PLAYER],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('bookId', 'book-1');
    // 43 minutes into a two-hour book.
    fixture.componentRef.setInput('book', makeBook({ lastLocation: '2580' }));
    fixture.detectChanges();
    fakePlayer = mockPlayer(component);
    let position = 0;
    fakePlayer.seek = vi.fn((seconds?: number) => {
      if (seconds === undefined) return position;
      position = seconds;
      return fakePlayer;
    });
    fakePlayer.config.onload();
    fakePlayer.resetPosition = () => (position = 0);
    booksServiceMock.updateProgress.mockClear();
  });

  afterEach(() => {
    component.ngOnDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function savedLocations(): string[] {
    return booksServiceMock.updateProgress.mock.calls.map((call: unknown[]) => call[1] as string);
  }

  function leaveAndReturn() {
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    // The phone drops the paused media element while the tab is away.
    fakePlayer.resetPosition();
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('returning to a paused book keeps the place and never saves 0:00', () => {
    leaveAndReturn();
    vi.advanceTimersByTime(5000);

    expect(component.currentTime()).toBe(2580);
    expect(fakePlayer.seek()).toBe(2580);
    expect(savedLocations()).not.toContain('0');
    expect(savedLocations().every((location) => location === '2580')).toBe(true);
  });

  it('play from the lock screen after a reset resumes from the place, not the start', () => {
    fakePlayer.resetPosition();
    component.togglePlay();

    expect(fakePlayer.seek).toHaveBeenCalledWith(2580);
    expect(fakePlayer.play).toHaveBeenCalled();
    expect(fakePlayer.seek()).toBe(2580);
  });

  it('a reset noticed while playing puts the player back', () => {
    fakePlayer.config.onplay();
    fakePlayer.resetPosition();
    vi.advanceTimersByTime(5000);

    expect(component.currentTime()).toBe(2580);
    expect(savedLocations()).not.toContain('0');
  });

  it('saves a playing position every ten seconds, not every tick', () => {
    fakePlayer.config.onplay();
    vi.advanceTimersByTime(30_000);

    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(30_000 / PLAYING_SAVE_INTERVAL_MS);
  });

  it('a seek to the start that the listener made is kept and saved', () => {
    component.goToTime(0);
    leaveAndReturn();
    vi.advanceTimersByTime(5000);

    expect(component.currentTime()).toBe(0);
    expect(savedLocations()).toContain('0');
  });

  it('hands off the place, not 0:00, when switching edition after a reset', () => {
    fakePlayer.resetPosition();

    expect(component.handoffPosition()).toBe(2580);
    expect(fakePlayer.seek()).toBe(2580);
    expect(savedLocations()).not.toContain('0');
  });

  it('a finished book plays again from the start', () => {
    component.goToTime(7200);
    fakePlayer.resetPosition();
    component.togglePlay();

    expect(fakePlayer.seek()).toBe(0);
  });
});

describe('AudioReader recovers from a dropped connection (issue #1058)', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  let online: boolean;
  const booksServiceMock = { updateProgress: vi.fn(() => of(null)) };

  /** Gives the current player a working position, as a loaded player has. */
  function withPosition(fakePlayer: any, start = 0): any {
    let position = start;
    fakePlayer.seek = vi.fn((seconds?: number) => {
      if (seconds === undefined) return position;
      position = seconds;
      return fakePlayer;
    });
    return fakePlayer;
  }

  /** Loads the book and starts playback 43 minutes in. */
  function startPlaying(): any {
    const fakePlayer = withPosition(mockPlayer(component));
    fakePlayer.config.onload();
    component.goToTime(2580);
    fakePlayer.config.onplay();
    fixture.detectChanges();
    expect(component.isPlaying()).toBe(true);
    return fakePlayer;
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    booksServiceMock.updateProgress.mockClear();
    online = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);

    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [{ provide: BooksService, useValue: booksServiceMock }, FAKE_PLAYER],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook({ lastLocation: '60' }));
    fixture.detectChanges();
  });

  afterEach(() => {
    component.ngOnDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows play, not pause, and "Reconnecting…" when the stream dies mid-book', () => {
    const fakePlayer = startPlaying();

    fakePlayer.config.onloaderror();
    fixture.detectChanges();

    expect(component.isPlaying()).toBe(false);
    expect(component.loadError()).toBeNull();
    expect(component.reconnecting()).toBe(true);
    const status = fixture.nativeElement.querySelector('[data-testid="audio-reconnecting"]') as HTMLElement;
    expect(status.textContent).toContain('Reconnecting');
    expect(fixture.nativeElement.querySelector('[data-testid="audio-load-error"]')).toBeNull();
  });

  it('reloads after a wait and resumes playing at the same place', () => {
    const fakePlayer = startPlaying();
    fakePlayer.config.onloaderror();

    vi.advanceTimersByTime(AudioReader.RELOAD_DELAYS_MS[0]);
    const reloaded = withPosition(mockPlayer(component));
    expect(reloaded).not.toBe(fakePlayer);
    expect(fakePlayer.unload).toHaveBeenCalled();

    reloaded.config.onload();
    fixture.detectChanges();

    expect(reloaded.seek()).toBe(2580);
    expect(component.currentTime()).toBe(2580);
    expect(reloaded.play).toHaveBeenCalled();
    expect(component.reconnecting()).toBe(false);
    expect(component.loadError()).toBeNull();
  });

  it('stays paused after the reload when the drop happened while paused', () => {
    const fakePlayer = withPosition(mockPlayer(component));
    fakePlayer.config.onload();
    component.goToTime(2580);

    fakePlayer.config.onloaderror();
    vi.advanceTimersByTime(AudioReader.RELOAD_DELAYS_MS[0]);
    const reloaded = withPosition(mockPlayer(component));
    reloaded.config.onload();

    expect(reloaded.seek()).toBe(2580);
    expect(reloaded.play).not.toHaveBeenCalled();
  });

  it('waits for the connection while offline, then reloads at once when it is back', () => {
    const fakePlayer = startPlaying();
    online = false;
    fakePlayer.config.onloaderror();

    vi.advanceTimersByTime(60_000);
    expect(mockPlayer(component)).toBe(fakePlayer);
    expect(component.reconnecting()).toBe(true);

    online = true;
    window.dispatchEvent(new Event('online'));
    const reloaded = withPosition(mockPlayer(component));
    expect(reloaded).not.toBe(fakePlayer);

    reloaded.config.onload();
    expect(reloaded.seek()).toBe(2580);
    expect(reloaded.play).toHaveBeenCalled();
  });

  it('shows the error with a Try again action once the reloads run out', () => {
    let fakePlayer = startPlaying();
    fakePlayer.config.onloaderror();
    for (const delay of AudioReader.RELOAD_DELAYS_MS) {
      vi.advanceTimersByTime(delay);
      fakePlayer = mockPlayer(component);
      fakePlayer.config.onloaderror();
    }
    fixture.detectChanges();

    expect(component.reconnecting()).toBe(false);
    expect(component.loadError()).toBe('Could not load the audio.');
    const error = fixture.nativeElement.querySelector('[data-testid="audio-load-error"]') as HTMLElement;
    const retry = error.querySelector('button') as HTMLButtonElement;
    expect(retry.textContent).toContain('Try again');

    retry.click();
    const reloaded = withPosition(mockPlayer(component));
    expect(reloaded).not.toBe(fakePlayer);
    reloaded.config.onload();

    // Still at the place the listener was, and still meant to be playing.
    expect(reloaded.seek()).toBe(2580);
    expect(reloaded.play).toHaveBeenCalled();
  });

  it('pressing play while reconnecting reloads now instead of waiting', () => {
    const fakePlayer = withPosition(mockPlayer(component));
    fakePlayer.config.onload();
    fakePlayer.config.onloaderror();

    component.togglePlay();
    const reloaded = withPosition(mockPlayer(component));
    expect(reloaded).not.toBe(fakePlayer);
    reloaded.config.onload();

    expect(reloaded.play).toHaveBeenCalled();
  });

  it('shows the error at once when a book that never loaded fails while online', () => {
    const fakePlayer = mockPlayer(component);
    fakePlayer.config.onloaderror();
    vi.advanceTimersByTime(60_000);

    expect(mockPlayer(component)).toBe(fakePlayer);
    expect(component.reconnecting()).toBe(false);
    expect(component.loadError()).toBe('Could not load the audio.');
  });

  it('stops trying once the reader is closed', () => {
    const fakePlayer = startPlaying();
    fakePlayer.config.onloaderror();
    component.ngOnDestroy();

    vi.advanceTimersByTime(60_000);
    window.dispatchEvent(new Event('online'));

    expect(mockPlayer(component)).toBe(fakePlayer);
  });

  it('resumes at the player position when a background-throttled tick lags behind a track switch (issue #1903)', () => {
    const fakePlayer = startPlaying();
    // Simulate a backgrounded player advancing to track 2 (2600s) without the
    // UI interval ticking past 2580s before the switch fails.
    fakePlayer.seek(2600);
    fakePlayer.config.onloaderror();

    vi.advanceTimersByTime(AudioReader.RELOAD_DELAYS_MS[0]);
    const reloaded = withPosition(mockPlayer(component));
    reloaded.config.onload();

    expect(reloaded.seek()).toBe(2600);
    expect(component.currentTime()).toBe(2600);
    expect(reloaded.play).toHaveBeenCalled();
  });

  it('keeps the known place on reload when a dead player reports 0:00', () => {
    const fakePlayer = startPlaying();
    fakePlayer.seek(0);
    fakePlayer.config.onloaderror();

    vi.advanceTimersByTime(AudioReader.RELOAD_DELAYS_MS[0]);
    const reloaded = withPosition(mockPlayer(component));
    reloaded.config.onload();

    expect(reloaded.seek()).toBe(2580);
    expect(component.currentTime()).toBe(2580);
  });
});

describe('AudioReader add note at the current moment', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;

  beforeEach(async () => {
    playerState.instances.length = 0;
    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [
        { provide: BooksService, useValue: { updateProgress: vi.fn(() => of(null)) } },
        FAKE_PLAYER,
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
  });

  afterEach(() => fixture.destroy());

  it('shows a labelled Add note button that emits noteRequested and keeps playing', () => {
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook());
    fixture.detectChanges();
    const player = mockPlayer(component);
    player.config.onload();
    component.currentTime.set(754);
    fixture.detectChanges();

    const button = fixture.nativeElement.querySelector('[data-testid="audio-add-note"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.textContent).toContain('Add note');
    expect(button.getAttribute('aria-label')).toBe('Add note at 12:34');
    expect(button.title).toBe('Add note at 12:34');

    const requested = vi.fn();
    component.noteRequested.subscribe(requested);
    button.click();

    expect(requested).toHaveBeenCalledTimes(1);
    expect(player.pause).not.toHaveBeenCalled();
  });
});


describe('AudioReader live player handoff', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  const booksServiceMock = {
    get: vi.fn(),
    updateProgress: vi.fn(() => of(null)),
  };

  function makeLivePlayer(overrides: Record<string, unknown> = {}) {
    const callbacks: { current: PlaylistCallbacks | null } = { current: null };
    const player = {
      play: vi.fn(),
      pause: vi.fn(),
      playing: vi.fn(() => true),
      seek: vi.fn((seconds?: number) => (seconds === undefined ? 321 : player)),
      rate: vi.fn(() => player),
      duration: vi.fn(() => 1000),
      unload: vi.fn(),
      setCallbacks: vi.fn((next: PlaylistCallbacks) => {
        callbacks.current = next;
      }),
      ...overrides,
    };
    return { player, callbacks };
  }

  beforeEach(async () => {
    playerState.instances.length = 0;
    booksServiceMock.get.mockReset();
    booksServiceMock.updateProgress.mockReset();

    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [{ provide: BooksService, useValue: booksServiceMock }, FAKE_PLAYER],
    }).compileComponents();

    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    TestBed.inject(AudioHandoffService).clear();
  });

  it('adopts a handed-off live player with zero gap and syncs reactive signals', () => {
    const book = makeBook({ id: 'audio-handoff', lastLocation: '10' });
    const { player, callbacks } = makeLivePlayer();
    const service = TestBed.inject(AudioHandoffService);
    service.offer({
      audioBookId: 'audio-handoff',
      player: player as never,
      book,
      positionSeconds: 321,
      wasPlaying: true,
      rate: 1.5,
    });

    fixture.componentRef.setInput('bookId', 'audio-handoff');
    fixture.componentRef.setInput('book', book);
    fixture.detectChanges();

    expect(component.player).toBe(player as never);
    // No second player was built; the live one keeps playing uninterrupted.
    expect(playerState.instances).toHaveLength(0);
    expect(player.play).not.toHaveBeenCalled();
    expect(player.pause).not.toHaveBeenCalled();
    expect(player.unload).not.toHaveBeenCalled();
    expect(player.rate).toHaveBeenCalledWith(1.5);
    expect(player.setCallbacks).toHaveBeenCalledTimes(1);
    expect(callbacks.current).not.toBeNull();
    expect(component.loading()).toBe(false);
    expect(component.isPlaying()).toBe(true);
    expect(component.currentTime()).toBe(321);
    expect(component.duration()).toBe(1000);
    expect(component.currentRate()).toBe(1.5);
    expect(service.claim('audio-handoff')).toBeNull();

    // Swapped callbacks drive the new owner like any live player.
    callbacks.current!.onpause();
    expect(component.isPlaying()).toBe(false);
  });

  it('hands the live player to the service without pausing or unloading it', () => {
    const book = makeBook({ id: 'audio-out', lastLocation: '50' });
    fixture.componentRef.setInput('bookId', 'audio-out');
    fixture.componentRef.setInput('book', book);
    fixture.detectChanges();
    const player = mockPlayer(component);
    player.seek.mockReturnValue(425);
    player.playing.mockReturnValue(true);
    component.currentTime.set(425);
    component.duration.set(1000);
    component.currentRate.set(1.25);

    const handoff = component.handoffPlayer();

    expect(handoff).not.toBeNull();
    expect(player.pause).not.toHaveBeenCalled();
    expect(player.unload).not.toHaveBeenCalled();
    expect(component.player).toBeNull();
    const claimed = TestBed.inject(AudioHandoffService).claim('audio-out');
    expect(claimed).not.toBeNull();
    expect(claimed!.player).toBe(player);
    expect(claimed!.positionSeconds).toBe(425);
    expect(claimed!.wasPlaying).toBe(true);
    expect(claimed!.rate).toBe(1.25);
    expect(claimed!.book.id).toBe('audio-out');

    // Destroying the reader no longer unloads the handed-off player.
    fixture.destroy();
    expect(player.unload).not.toHaveBeenCalled();
  });
});

describe('AudioReader lookup mode (PR 3: Cases 13–14)', () => {
  let fixture: ComponentFixture<AudioReader>;
  let component: AudioReader;
  let session: ReaderLookupSession;
  let booksServiceMock: { updateProgress: ReturnType<typeof vi.fn> };
  let player: any;
  let playing = false;
  let playerPosition = 120;
  let visibility: DocumentVisibilityState;

  async function createReader(init: Partial<LookupBookInit>): Promise<void> {
    session.initializeForBook({
      bookId: 'book-1',
      format: 'audio',
      location: '120',
      percent: 10,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: true,
      intent: 'lookup',
      ...init,
    });
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput(
      'book',
      makeBook({
        lastLocation: init.location ?? '120',
        progressPercent: init.percent ?? 10,
        chapters: [
          { title: 'One', startTime: 0 },
          { title: 'Two', startTime: 600 },
        ],
      }),
    );
    fixture.detectChanges();
    player = mockPlayer(component);
    playerPosition = parseFloat(init.location ?? '120') || 0;
    playing = false;
    player.seek = vi.fn((seconds?: number) => {
      if (seconds === undefined) return playerPosition;
      playerPosition = seconds;
      return player;
    });
    player.playing = vi.fn(() => playing);
    player.config.onload();
    booksServiceMock.updateProgress.mockClear();
  }

  const startPlaying = () => {
    playing = true;
    player.config.onplay();
  };
  const pausePlaying = () => {
    playing = false;
    player.config.onpause();
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    localStorage.clear();
    booksServiceMock = { updateProgress: vi.fn(() => of(null)) };
    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [
        { provide: BooksService, useValue: booksServiceMock },
        FAKE_PLAYER,
        ReaderLookupSession,
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    session = TestBed.inject(ReaderLookupSession);
    TestBed.inject(AudioHandoffService).clear();
  });

  afterEach(() => {
    fixture.destroy();
    session.reset();
    TestBed.inject(AudioHandoffService).clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Case 13: a lookup audiobook writes zero progress across every save path', async () => {
    await createReader({ intent: 'lookup' });

    startPlaying();
    vi.advanceTimersByTime(30_000);
    expect(component.currentTime()).toBe(120);

    // Speed change applies immediately but does not write during lookup.
    component.setRate(1.5);
    expect(player.rate).toHaveBeenCalledWith(1.5);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();

    // Seek, skip and chapter jump are ordinary listening and gated.
    component.goToTime(300);
    component.skip(15);
    component.nextChapter();
    expect(component.currentTime()).toBeGreaterThan(0);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();

    // Pause, visibility change, unload listeners and destroy are all gated.
    pausePlaying();
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('beforeunload'));
    window.dispatchEvent(new Event('pagehide'));
    vi.advanceTimersByTime(30_000);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();

    // Handoff and teardown are gated too.
    component.handoffPlayer();
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
    fixture.destroy();
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
  });

  it('persists a lookup speed choice only on the next real save', async () => {
    await createReader({ intent: 'lookup' });

    component.setRate(1.5);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();

    session.endViaGoBack();
    component.goToTime(300);
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(1);
    expect(booksServiceMock.updateProgress.mock.calls[0][3]).toBe(1.5);
  });

  it('Case 14: 2 minutes of active playback during lookup emphasizes Read from here and stores a once-only offer', async () => {
    await createReader({ intent: 'lookup' });

    startPlaying();
    vi.advanceTimersByTime(60_000);
    expect(session.emphasizeReadFromHere()).toBe(false);

    // Paused time never counts toward the sustained playback threshold.
    pausePlaying();
    vi.advanceTimersByTime(120_000);
    expect(session.emphasizeReadFromHere()).toBe(false);

    startPlaying();
    vi.advanceTimersByTime(59_000);
    expect(session.emphasizeReadFromHere()).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(session.emphasizeReadFromHere()).toBe(true);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();

    // Closing without acting stores the resume offer for the next normal open.
    fixture.destroy();
    expect(localStorage.getItem('nostos.lookup-resume-offer.book-1')).toContain('"bookId":"book-1"');
    session.reset();
    session.initializeForBook({
      bookId: 'book-1',
      format: 'audio',
      location: '120',
      percent: 10,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: false,
      intent: null,
    });
    expect(session.resumeOffer()?.location).toBe('120');
  });

  it('Go back returns to the saved seconds without writing progress', async () => {
    await createReader({ intent: 'lookup' });

    expect(component.flushPendingProgress()).toBe(false);
    component.goToTime(500);
    expect(component.matchesSavedLocation('120')).toBe(false);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();

    session.endViaGoBack();
    component.cancelPendingProgress();
    component.returnToSavedPlace('120');

    expect(player.seek).toHaveBeenLastCalledWith(120);
    expect(component.currentTime()).toBe(120);
    expect(component.matchesSavedLocation('120')).toBe(true);
    expect(component.getCurrentLocation()).toBe('120');
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
  });

  it('Read from here persists with the playback rate, and Read again sends reopen', async () => {
    await createReader({ intent: 'lookup' });
    const savedEvents: Array<{ location: string; percentage: number }> = [];
    component.progressSaved.subscribe((event) => savedEvents.push(event));

    component.goToTime(300);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
    const saved = component.saveCurrentPlaceNow();
    expect(saved).toEqual({ location: '300', percentage: 4 });
    expect(booksServiceMock.updateProgress).toHaveBeenCalledExactlyOnceWith(
      'book-1',
      '300',
      4,
      1,
    );
    expect(savedEvents).toEqual([{ location: '300', percentage: 4 }]);
    expect(session.endViaReadFromHere(saved!.location, saved!.percentage)).not.toBeNull();
    expect(session.active()).toBe(false);

    // Undo path: returning to the previous place writes nothing by itself.
    booksServiceMock.updateProgress.mockClear();
    component.returnToSavedPlace('120');
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();

    // Finished audiobook opened in finished lookup: Read again sends reopen.
    session.initializeForBook({
      bookId: 'book-1',
      format: 'audio',
      location: '7200',
      percent: 100,
      finishedAt: '2026-01-02T00:00:00Z',
      overallStatus: 'finished',
      hasSourceTarget: false,
      intent: null,
    });
    expect(session.isFinishedLookup()).toBe(true);
    component.goToTime(300);
    component.setRate(1.25);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
    component.saveCurrentPlaceNow({ reopen: true });
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(1);
    const args = booksServiceMock.updateProgress.mock.calls[0];
    expect(args[1]).toBe('300');
    expect(args[3]).toBe(1.25);
    expect(args[4]).toEqual({ reopen: true });
  });

  it('saves a continue landing with progressSaved, but never a lookup landing', async () => {
    // Continue landing: queued until the player loads, then saved once and reported.
    await createReader({
      intent: 'continue',
      hasSourceTarget: true,
      location: '120',
      percent: 10,
    });
    // Recreate with a queued source time before load.
    fixture.destroy();
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [AudioReader],
      providers: [
        { provide: BooksService, useValue: booksServiceMock },
        FAKE_PLAYER,
        ReaderLookupSession,
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    session = TestBed.inject(ReaderLookupSession);
    session.initializeForBook({
      bookId: 'book-1',
      format: 'audio',
      location: '120',
      percent: 10,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: true,
      intent: 'continue',
    });
    booksServiceMock.updateProgress.mockClear();
    const savedEvents: Array<{ location: string; percentage: number }> = [];
    component.progressSaved.subscribe((event) => savedEvents.push(event));
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook({ lastLocation: '120', progressPercent: 10 }));
    fixture.detectChanges();
    player = mockPlayer(component);
    player.seek.mockImplementation((seconds?: number) => {
      if (seconds === undefined) return 0;
      playerPosition = seconds;
      return player;
    });
    component.goToSource({ type: 'audio', audioTime: 300 });
    player.config.onload();
    expect(component.currentTime()).toBe(300);
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(1);
    expect(booksServiceMock.updateProgress.mock.calls[0][1]).toBe('300');
    expect(savedEvents).toEqual([{ location: '300', percentage: 4 }]);

    // Lookup landing: applies the position but writes nothing.
    session.initializeForBook({
      bookId: 'book-1',
      format: 'audio',
      location: '120',
      percent: 10,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: true,
      intent: 'lookup',
    });
    booksServiceMock.updateProgress.mockClear();
    savedEvents.length = 0;
    component.goToSource({ type: 'audio', audioTime: 420 });
    expect(component.currentTime()).toBe(420);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
    expect(savedEvents).toEqual([]);
  });

  it('ordinary listening still saves on seek, skip and chapter jumps', async () => {
    await createReader({ intent: null, hasSourceTarget: false });

    component.seek({ target: { value: '300' } });
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(1);
    expect(booksServiceMock.updateProgress.mock.calls[0][1]).toBe('300');

    component.skip(15);
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(2);
    expect(booksServiceMock.updateProgress.mock.calls[1][1]).toBe('315');

    component.nextChapter();
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(3);
    expect(booksServiceMock.updateProgress.mock.calls[2][1]).toBe('600');
  });

  it('flushes an unsaved normal position once when not in lookup', async () => {
    await createReader({ intent: null, hasSourceTarget: false });
    playerPosition = 175;
    expect(component.flushPendingProgress()).toBe(true);
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(1);
    expect(booksServiceMock.updateProgress.mock.calls[0][1]).toBe('175');
    expect(component.flushPendingProgress()).toBe(false);
  });

  it('clears pending source landing when Go back runs before audio finishes loading', async () => {
    await createReader({ intent: 'lookup', hasSourceTarget: true, location: '120', percent: 10 });
    // Recreate before onload fires, queue a lookup source landing, then Go back.
    fixture.destroy();
    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    session.initializeForBook({
      bookId: 'book-1',
      format: 'audio',
      location: '120',
      percent: 10,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: true,
      intent: 'lookup',
    });
    booksServiceMock.updateProgress.mockClear();
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook({ lastLocation: '120', progressPercent: 10 }));
    fixture.detectChanges();
    player = mockPlayer(component);
    player.seek.mockImplementation((seconds?: number) => {
      if (seconds === undefined) return playerPosition;
      playerPosition = seconds;
      return player;
    });

    component.goToSource({ type: 'audio', audioTime: 420 });
    session.endViaGoBack();
    component.returnToSavedPlace('120');

    // Audio finishes loading after Go back: must stay at saved 120s, not jump back to 420s.
    player.config.onload();
    expect(component.currentTime()).toBe(120);
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
  });

  it('refuses saveCurrentPlaceNow before audio player initializes', async () => {
    await createReader({ intent: 'lookup', hasSourceTarget: true, location: '120', percent: 10 });
    fixture.destroy();
    fixture = TestBed.createComponent(AudioReader);
    component = fixture.componentInstance;
    session.initializeForBook({
      bookId: 'book-1',
      format: 'audio',
      location: '120',
      percent: 10,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: true,
      intent: 'lookup',
    });
    booksServiceMock.updateProgress.mockClear();
    fixture.componentRef.setInput('bookId', 'book-1');
    fixture.componentRef.setInput('book', makeBook({ lastLocation: '120', progressPercent: 10 }));
    fixture.detectChanges();

    expect(component.saveCurrentPlaceNow()).toBeNull();
    expect(component.saveCurrentPlaceNow({ reopen: true })).toBeNull();
    expect(booksServiceMock.updateProgress).not.toHaveBeenCalled();
  });

  it('ignores stale save responses after destroy so they cannot corrupt a new book session', async () => {
    const response$ = new Subject<void>();
    await createReader({ intent: null, hasSourceTarget: false, location: '120', percent: 10 });
    booksServiceMock.updateProgress.mockReturnValueOnce(response$.asObservable());

    const savedEvents: Array<{ location: string; percentage: number }> = [];
    component.progressSaved.subscribe((event) => savedEvents.push(event));

    component.seek({ target: { value: '300' } });
    expect(booksServiceMock.updateProgress).toHaveBeenCalledTimes(1);

    // Switch to another book before the prior HTTP response settles.
    fixture.destroy();
    session.initializeForBook({
      bookId: 'book-2',
      format: 'audio',
      location: '600',
      percent: 50,
      finishedAt: null,
      overallStatus: 'reading',
      hasSourceTarget: false,
      intent: null,
    });

    response$.next();
    response$.complete();

    expect(savedEvents).toEqual([]);
    expect(session.savedPlace()?.bookId).toBe('book-2');
    expect(session.savedPlace()?.location).toBe('600');
  });
});
