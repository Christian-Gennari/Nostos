import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';

import { Book } from '../../core/dtos/book.dtos';
import { BookSyncStatusDto, SyncMapDocumentDto } from '../../core/dtos/sync-map.dtos';
import { BooksService } from '../../core/services/books.service';
import { AlignmentService } from '../../core/services/alignment.service';
import { SyncMapService } from '../../core/services/sync-map.service';
import {
  AUDIO_PLAYER_FACTORY,
  AudioPlayer,
  PlaylistCallbacks,
  PlaylistTrack,
} from '../../core/media/track-playlist-player';
import { PASSAGE_CLIP_PLAY_EVENT } from '../../ui/passage-viewer/clip-player';
import { AudioHandoffService } from './audio-handoff.service';
import {
  READ_ALONG_FOLLOW_HIGHLIGHT_KEY,
  READ_ALONG_SYNC_POLL_MS,
  ReadAlongController,
  formatCompanionTime,
} from './read-along-controller';

interface FakePlayerHandle {
  player: AudioPlayer;
  tracks: PlaylistTrack[];
  callbacks: PlaylistCallbacks;
  startAt?: number;
  position: number;
  totalDuration: number;
  isPlaying: boolean;
  currentRate: number;
  unloaded: boolean;
  triggerLoad(duration?: number): void;
  triggerLoadError(): void;
}

function createFakeAudioPlayerFactory() {
  const handles: FakePlayerHandle[] = [];

  const factory = vi.fn(
    (tracks: PlaylistTrack[], callbacks: PlaylistCallbacks, startAt?: number): AudioPlayer => {
      const handle: FakePlayerHandle = {
        tracks,
        callbacks,
        startAt,
        position: startAt ?? 0,
        totalDuration: tracks.reduce((sum, t) => sum + (t.duration || 0), 0) || 600,
        isPlaying: false,
        currentRate: 1,
        unloaded: false,
        player: null as unknown as AudioPlayer,
        triggerLoad(duration?: number) {
          if (duration !== undefined) handle.totalDuration = duration;
          callbacks.onload();
        },
        triggerLoadError() {
          callbacks.onloaderror();
        },
      };

      const player: AudioPlayer = {
        play: vi.fn(() => {
          handle.isPlaying = true;
          callbacks.onplay();
        }),
        pause: vi.fn(() => {
          handle.isPlaying = false;
          callbacks.onpause();
        }),
        playing: () => handle.isPlaying,
        seek: vi.fn((seconds?: number) => {
          if (seconds === undefined) return handle.position;
          handle.position = seconds;
          return player;
        }) as AudioPlayer['seek'],
        rate: vi.fn((r: number) => {
          handle.currentRate = r;
          return player;
        }),
        duration: () => handle.totalDuration,
        unload: vi.fn(() => {
          handle.unloaded = true;
          handle.isPlaying = false;
        }),
      };

      handle.player = player;
      handles.push(handle);
      return player;
    },
  );

  return { factory, handles };
}

const sampleAudioBook: Book = {
  id: 'audio-1',
  title: 'Dune',
  subtitle: null,
  author: 'Frank Herbert',
  editor: null,
  translator: null,
  narrator: 'Scott Brick',
  description: null,
  type: 'audiobook',
  edition: null,
  asin: null,
  duration: '21:00:00',
  isbn: null,
  publisher: null,
  placeOfPublication: null,
  publishedDate: null,
  pageCount: null,
  language: 'en',
  categories: null,
  series: null,
  volumeNumber: null,
  createdAt: '2026-01-01T00:00:00Z',
  hasFile: true,
  fileName: 'dune.m4b',
  coverUrl: null,
  collectionIds: [],
  lastLocation: '120',
  progressPercent: 10,
  lastReadAt: null,
  playbackRate: 1.25,
  rating: 0,
  isFavorite: false,
  personalReview: null,
  finishedAt: null,
  chapters: [
    { title: 'Chapter 1', startTime: 0 },
    { title: 'Chapter 2', startTime: 300 },
  ],
};

describe('ReadAlongController', () => {
  let controller: ReadAlongController;
  let booksService: { get: ReturnType<typeof vi.fn>; updateProgress: ReturnType<typeof vi.fn> };
  let alignmentService: { locateText: ReturnType<typeof vi.fn>; locateAudio: ReturnType<typeof vi.fn> };
  let syncMapService: {
    getStatus: ReturnType<typeof vi.fn>;
    prepare: ReturnType<typeof vi.fn>;
    getMap: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  let fakeFactory: ReturnType<typeof createFakeAudioPlayerFactory>;

  const notStartedStatus: BookSyncStatusDto = {
    status: 'NotStarted',
    stale: false,
    sttAvailable: true,
    completedChunks: 0,
    totalChunks: 0,
    cueCount: 0,
    coverageRatio: 0,
    etag: null,
    errorCode: null,
    errorMessage: null,
    updatedAtUtc: null,
    completedAtUtc: null,
  };

  beforeEach(() => {
    localStorage.removeItem('nostos.audio-rate');
    localStorage.removeItem(READ_ALONG_FOLLOW_HIGHLIGHT_KEY);
    booksService = {
      get: vi.fn(() => of(sampleAudioBook)),
      updateProgress: vi.fn(() => of(null)),
    };
    alignmentService = {
      locateText: vi.fn(),
      locateAudio: vi.fn(),
    };
    syncMapService = {
      getStatus: vi.fn(() => of<BookSyncStatusDto>(notStartedStatus)),
      prepare: vi.fn(() => of<BookSyncStatusDto>(notStartedStatus)),
      getMap: vi.fn(),
      delete: vi.fn(() => of(undefined)),
    };
    fakeFactory = createFakeAudioPlayerFactory();

    TestBed.configureTestingModule({
      providers: [
        ReadAlongController,
        { provide: BooksService, useValue: booksService },
        { provide: AlignmentService, useValue: alignmentService },
        { provide: SyncMapService, useValue: syncMapService },
        { provide: AUDIO_PLAYER_FACTORY, useValue: fakeFactory.factory },
      ],
    });

    controller = TestBed.inject(ReadAlongController);
  });

  afterEach(() => {
    controller.ngOnDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts playback synchronously when the companion book was prefetched', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();

    controller.start('audio-1');
    // Player created synchronously inside start() for iOS Safari autoplay policy.
    expect(fakeFactory.handles.length).toBe(1);
    const handle = fakeFactory.handles[0];
    expect(handle.startAt).toBe(120);
    expect(handle.player.play).toHaveBeenCalledTimes(1);

    handle.triggerLoad(1200);
    expect(controller.active()).toBe(true);
    expect(controller.loading()).toBe(false);
    expect(controller.currentTime()).toBe(120);
    expect(controller.duration()).toBe(1200);
    expect(controller.rate()).toBe(1.25);
    expect(controller.currentChapter()).toBe('Chapter 1');
  });

  it('builds a multi-track playlist when the companion audiobook has tracks', async () => {
    const multiTrack: Book = {
      ...sampleAudioBook,
      id: 'audio-multi',
      fileName: null,
      lastLocation: '350',
      tracks: [
        { number: 1, title: 'Part 1', duration: 300, bytes: 1000, contentType: 'audio/mpeg' },
        { number: 2, title: 'Part 2', duration: 400, bytes: 1200, contentType: 'audio/mpeg' },
      ],
    };
    booksService.get.mockReturnValue(of(multiTrack));

    controller.start('audio-multi');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fakeFactory.handles.length).toBe(1);
    const handle = fakeFactory.handles[0];
    expect(handle.tracks.length).toBe(2);
    expect(handle.tracks[0].url).toContain('/tracks/1');
    expect(handle.tracks[1].url).toContain('/tracks/2');

    handle.triggerLoad(700);
    expect(controller.currentTime()).toBe(350);
    expect(controller.currentChapter()).toBe('Chapter 2');
  });

  it('saves progress immediately on pause, explicit seek, and stop', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();

    controller.start('audio-1');
    const handle = fakeFactory.handles[0];
    handle.triggerLoad(1000);

    // Restoring initial position does not trigger a write.
    expect(booksService.updateProgress).not.toHaveBeenCalled();

    controller.seekTo(250);
    expect(booksService.updateProgress).toHaveBeenCalledWith('audio-1', '250', 25);

    controller.pause();
    expect(booksService.updateProgress).toHaveBeenCalledTimes(2);

    controller.setRate(1.5);
    expect(booksService.updateProgress).toHaveBeenLastCalledWith('audio-1', '250', 25, 1.5);
    expect(localStorage.getItem('nostos.audio-rate')).toBe('1.5');

    controller.stop();
    expect(controller.active()).toBe(false);
    expect(handle.unloaded).toBe(true);
  });

  it('recovers a lost 0:00 player position mid-book instead of overwriting saved progress', async () => {
    vi.useFakeTimers();
    controller.prefetch('audio-1');
    await Promise.resolve();

    controller.start('audio-1');
    const handle = fakeFactory.handles[0];
    handle.triggerLoad(1000);

    controller.seekTo(400);
    // Simulate mobile browser dropping the backgrounded audio element back to 0.
    handle.position = 0;

    vi.advanceTimersByTime(300);
    expect(controller.currentTime()).toBe(400);
    expect(handle.position).toBe(400);
  });

  it('retries with backoff after a mid-book load error and surfaces error after retries exhaust', async () => {
    vi.useFakeTimers();
    controller.prefetch('audio-1');
    await Promise.resolve();

    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(1000);

    // Trigger load errors until retries run out.
    fakeFactory.handles[0].triggerLoadError();
    expect(controller.reconnecting()).toBe(true);
    expect(controller.loadError()).toBeNull();

    vi.advanceTimersByTime(2_000);
    expect(fakeFactory.handles.length).toBe(2);
    fakeFactory.handles[1].triggerLoadError();

    vi.advanceTimersByTime(5_000);
    expect(fakeFactory.handles.length).toBe(3);
    fakeFactory.handles[2].triggerLoadError();

    vi.advanceTimersByTime(15_000);
    expect(fakeFactory.handles.length).toBe(4);
    fakeFactory.handles[3].triggerLoadError();

    expect(controller.reconnecting()).toBe(false);
    expect(controller.loadError()).toBe('Could not load the audiobook.');
  });

  it('pauses when a passage clip starts playing', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();

    controller.start('audio-1');
    const handle = fakeFactory.handles[0];
    handle.triggerLoad(1000);
    expect(controller.playing()).toBe(true);

    window.dispatchEvent(new CustomEvent(PASSAGE_CLIP_PLAY_EVENT));
    expect(handle.player.pause).toHaveBeenCalled();
    expect(controller.playing()).toBe(false);
  });

  it('matches audio to page, re-attaches follow only on a located match, and handles unavailable STT calmly', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(1000);
    controller.detachFollow();
    expect(controller.detached()).toBe(true);

    alignmentService.locateAudio.mockReturnValueOnce(
      of({ located: true, positionSeconds: 425, probes: 2, score: 0.91, anchorStored: true }),
    );
    expect(await controller.matchAudioToPage('ebook-1', 'Some visible text from the ebook')).toBe(true);
    expect(controller.currentTime()).toBe(425);
    expect(controller.followState()).toBe('following');

    controller.detachFollow();
    alignmentService.locateAudio.mockReturnValueOnce(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 503,
            error: { title: 'stt_not_configured' },
          }),
      ),
    );
    expect(await controller.matchAudioToPage('ebook-1', 'Some visible text')).toBe(false);
    expect(controller.notice()).toContain('Speech transcription is not available');
    expect(controller.followState()).toBe('detached');

    alignmentService.locateAudio.mockReturnValueOnce(
      of({ located: false, reason: null, approximatePositionSeconds: 600, probes: 1 }),
    );
    expect(await controller.matchAudioToPage('ebook-1', 'Some other text')).toBe(false);
    expect(controller.followState()).toBe('detached');
  });

  it('detaches free browsing even before any sync cues are loaded', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(1000);
    expect(controller.hasSyncCues()).toBe(false);

    controller.detachFollow();
    expect(controller.detached()).toBe(true);
    expect(controller.playing()).toBe(true);
  });

  it('automatically prepares missing text sync silently, prioritised to the current position, and guards retries per pair', async () => {
    const queued: BookSyncStatusDto = { ...notStartedStatus, status: 'Queued' };
    syncMapService.getStatus.mockReturnValue(of<BookSyncStatusDto>({ ...notStartedStatus, status: 'NotStarted' }));
    syncMapService.prepare.mockReturnValue(of(queued));

    controller.setPrioritySpineIndex(3);
    controller.bindTextBook('epub-1', true);
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(1000);
    await Promise.resolve();
    await Promise.resolve();

    expect(syncMapService.prepare).toHaveBeenCalledTimes(1);
    expect(syncMapService.prepare).toHaveBeenCalledWith(
      'epub-1',
      'audio-1',
      expect.objectContaining({ prioritySpineIndex: 3, priorityAudioSeconds: 120, force: false }),
    );

    // A later status refresh (or failure poll) never retries the same pair.
    controller.refreshSyncStatus();
    await Promise.resolve();
    await Promise.resolve();
    expect(syncMapService.prepare).toHaveBeenCalledTimes(1);
  });

  it('silently prepares stale sync maps with force, and skips auto-prepare when follow & highlight is off', async () => {
    const stale: BookSyncStatusDto = { ...notStartedStatus, status: 'Ready', stale: true, cueCount: 2 };
    syncMapService.getStatus.mockReturnValue(of(stale));
    syncMapService.prepare.mockReturnValue(of({ ...stale, status: 'Queued', stale: false }));

    controller.bindTextBook('epub-1', true);
    controller.followAndHighlight.set(false);
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(syncMapService.prepare).not.toHaveBeenCalled();

    controller.toggleFollowAndHighlight();
    expect(controller.followAndHighlight()).toBe(true);
    expect(localStorage.getItem(READ_ALONG_FOLLOW_HIGHLIGHT_KEY)).toBe('true');
    await Promise.resolve();
    await Promise.resolve();
    expect(syncMapService.prepare).toHaveBeenCalledWith(
      'epub-1',
      'audio-1',
      expect.objectContaining({ force: true }),
    );
  });

  it('reprioritizes a running sync silently with force false', async () => {
    controller.bindTextBook('epub-1', true);
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(1000);
    controller.notice.set('Keep me');
    syncMapService.prepare.mockReturnValueOnce(
      of<BookSyncStatusDto>({ ...notStartedStatus, status: 'Queued' }),
    );

    controller.reprioritizeSync(321, 2);
    await Promise.resolve();

    expect(syncMapService.prepare).toHaveBeenCalledWith(
      'epub-1',
      'audio-1',
      expect.objectContaining({ priorityAudioSeconds: 321, prioritySpineIndex: 2, force: false }),
    );
    expect(controller.notice()).toBe('Keep me');
  });

  it('starts from the visible page using a sync cue, an alignment match, or the progress estimate', async () => {
    controller.followAndHighlight.set(false);
    controller.bindTextBook('epub-1', true);
    // 1. Loaded sync cue.
    controller.prefetch('audio-1');
    await Promise.resolve();
    const cue = {
      startMs: 300_000,
      endMs: 305_000,
      spineIndex: 1,
      resourceHref: 'ch1.xhtml',
      startOffset: 0,
      endOffset: 10,
      globalStartOffset: 0,
      globalEndOffset: 10,
      confidence: 0.9,
    };
    controller.start('audio-1', {
      pageTarget: { progressPercent: 5, cueAtVisiblePage: () => cue, excerpt: null },
    });
    fakeFactory.handles[0].triggerLoad(1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.currentTime()).toBe(300);
    expect(controller.followState()).toBe('following');
    controller.stop();

    // 2. locateAudio match from the visible excerpt.
    alignmentService.locateAudio.mockReturnValueOnce(
      of({ located: true, positionSeconds: 420, probes: 2, score: 0.9, anchorStored: true }),
    );
    controller.start('audio-1', {
      pageTarget: { progressPercent: 5, cueAtVisiblePage: () => null, excerpt: 'A sentence on the page' },
    });
    fakeFactory.handles.at(-1)!.triggerLoad(1000);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.currentTime()).toBe(420);
    controller.stop();

    // 3. Proportional estimate, keeping the page's follow state without snapping.
    const triggerBefore = controller.returnToAudioTrigger();
    controller.start('audio-1', {
      pageTarget: { progressPercent: 50, cueAtVisiblePage: () => null, excerpt: null },
    });
    fakeFactory.handles.at(-1)!.triggerLoad(1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.currentTime()).toBe(500);
    expect(controller.followState()).toBe('following');
    expect(controller.returnToAudioTrigger()).toBe(triggerBefore);
  });

  it('offers a resume-ahead tap when the saved audio position is far ahead of the page target', async () => {
    booksService.get.mockReturnValue(of({ ...sampleAudioBook, lastLocation: '800' }));
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1', {
      pageTarget: { progressPercent: 50, cueAtVisiblePage: () => null, excerpt: null },
    });
    fakeFactory.handles[0].triggerLoad(1000);
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.currentTime()).toBe(500);
    expect(controller.resumeAheadOffer()).toEqual({ seconds: 800, label: '13:20' });

    controller.resumeAhead();
    expect(controller.currentTime()).toBe(800);
    expect(controller.resumeAheadOffer()).toBeNull();
    expect(controller.detached()).toBe(false);
  });

  it('hands the live player to the audio reader without pausing and adopts it back seamlessly', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    const handle = fakeFactory.handles[0];
    handle.triggerLoad(1000);
    controller.play();
    expect(controller.playing()).toBe(true);

    const handoff = controller.handoffToAudioReader();
    expect(handoff?.live).toBe(true);
    expect(handle.player.pause).not.toHaveBeenCalled();
    expect(handle.unloaded).toBe(false);
    expect(controller.active()).toBe(false);

    const service = TestBed.inject(AudioHandoffService);
    const claimed = service.claim('audio-1');
    expect(claimed).not.toBeNull();
    expect(claimed!.player).toBe(handle.player);
    expect(claimed!.positionSeconds).toBe(120);
    expect(claimed!.wasPlaying).toBe(true);
    expect(claimed!.rate).toBe(1.25);
  });

  it('does not persist progress on a lookup switch handoff', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    const handle = fakeFactory.handles[0];
    handle.triggerLoad(1000);
    booksService.updateProgress.mockClear();

    const handoff = controller.handoffToAudioReader({ persist: false });
    expect(handoff?.live).toBe(true);
    expect(handle.player.pause).not.toHaveBeenCalled();
    expect(booksService.updateProgress).not.toHaveBeenCalled();
  });

  it('keeps saving the audiobook normally while the ebook is detached', async () => {
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    const handle = fakeFactory.handles[0];
    handle.triggerLoad(1000);
    controller.play();
    controller.detachFollow();
    expect(controller.detached()).toBe(true);

    booksService.updateProgress.mockClear();
    controller.seekTo(250);
    expect(booksService.updateProgress).toHaveBeenCalledWith('audio-1', '250', 25);
    controller.pause();
    expect(booksService.updateProgress).toHaveBeenCalledTimes(2);
    expect(controller.playing()).toBe(false);
  });

  it('reports live text sync active only with cues loaded and Follow & highlight on', async () => {
    expect(controller.liveTextSyncActive()).toBe(false);

    const readyStatus: BookSyncStatusDto = {
      status: 'Ready',
      stale: false,
      sttAvailable: true,
      completedChunks: 1,
      totalChunks: 1,
      cueCount: 1,
      coverageRatio: 1,
      etag: 'etag-1',
      errorCode: null,
      errorMessage: null,
      updatedAtUtc: '2026-12-01T00:00:00Z',
      completedAtUtc: '2026-12-01T00:00:00Z',
    };
    const readyMap: SyncMapDocumentDto = {
      version: 1,
      textBookId: 'epub-1',
      audioBookId: 'audio-1',
      textRevision: 't1',
      audioRevision: 'a1',
      generatorVersion: 'sync-v1',
      isPartial: false,
      totalAudioSeconds: 600,
      coverageRatio: 1,
      cues: [
        {
          startMs: 0,
          endMs: 1000,
          spineIndex: 0,
          resourceHref: 'ch1.xhtml',
          startOffset: 0,
          endOffset: 10,
          globalStartOffset: 0,
          globalEndOffset: 10,
          confidence: 1,
        },
      ],
      gaps: [],
    };
    syncMapService.getStatus.mockReturnValue(of(readyStatus));
    syncMapService.getMap.mockReturnValue(of({ notModified: false, map: readyMap, etag: 'etag-1' }));
    controller.bindTextBook('epub-1', true);
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(600);
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.hasSyncCues()).toBe(true);
    expect(controller.liveTextSyncActive()).toBe(true);
    controller.followAndHighlight.set(false);
    expect(controller.liveTextSyncActive()).toBe(false);
  });

  it('formats companion timestamps with and without hours', () => {
    expect(formatCompanionTime(65, false)).toBe('1:05');
    expect(formatCompanionTime(3665, true)).toBe('1:01:05');
    expect(formatCompanionTime(0, true)).toBe('0:00:00');
  });

  it('auto-loads an already Ready sync map on start without calling prepare, and tracks activeCue + detached mode', async () => {
    const readyStatus: BookSyncStatusDto = {
      status: 'Ready',
      stale: false,
      sttAvailable: true,
      completedChunks: 2,
      totalChunks: 2,
      cueCount: 2,
      coverageRatio: 0.96,
      etag: 'etag-ready',
      errorCode: null,
      errorMessage: null,
      updatedAtUtc: '2026-12-01T00:00:00Z',
      completedAtUtc: '2026-12-01T00:00:00Z',
    };
    const readyMap: SyncMapDocumentDto = {
      version: 1,
      textBookId: 'epub-1',
      audioBookId: 'audio-1',
      textRevision: 't1',
      audioRevision: 'a1',
      generatorVersion: 'sync-v1',
      isPartial: false,
      totalAudioSeconds: 600,
      coverageRatio: 0.96,
      cues: [
        {
          startMs: 118_000,
          endMs: 124_000,
          spineIndex: 0,
          resourceHref: 'ch1.xhtml',
          startOffset: 0,
          endOffset: 20,
          globalStartOffset: 0,
          globalEndOffset: 20,
          confidence: 0.97,
        },
        {
          startMs: 125_000,
          endMs: 130_000,
          spineIndex: 0,
          resourceHref: 'ch1.xhtml',
          startOffset: 21,
          endOffset: 50,
          globalStartOffset: 21,
          globalEndOffset: 50,
          confidence: 0.96,
        },
      ],
      gaps: [],
    };

    syncMapService.getStatus.mockReturnValue(of(readyStatus));
    syncMapService.getMap.mockReturnValue(of({ notModified: false, map: readyMap, etag: 'etag-ready' }));

    controller.bindTextBook('epub-1', true);
    controller.prefetch('audio-1');
    await Promise.resolve();

    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(600);
    await Promise.resolve();
    await Promise.resolve();

    expect(syncMapService.prepare).not.toHaveBeenCalled();
    expect(controller.hasSyncCues()).toBe(true);
    expect(controller.activeCue()?.startMs).toBe(118_000);

    // Detaching does not pause audio
    controller.play();
    controller.detachFollow();
    expect(controller.detached()).toBe(true);
    expect(controller.playing()).toBe(true);

    // Return to audio re-attaches and bumps trigger
    const prevTrigger = controller.returnToAudioTrigger();
    controller.returnToAudio();
    expect(controller.detached()).toBe(false);
    expect(controller.returnToAudioTrigger()).toBe(prevTrigger + 1);

    // Seeking to a synced cue moves playback and re-attaches
    controller.detachFollow();
    controller.seekToSyncedCue(readyMap.cues[1]);
    expect(controller.currentTime()).toBe(125);
    expect(controller.detached()).toBe(false);
  });

  it('polls opt-in prepareSync through Partial -> Ready and hot-swaps cues', async () => {
    vi.useFakeTimers();

    const baseStatus: BookSyncStatusDto = {
      status: 'NotStarted',
      stale: false,
      sttAvailable: true,
      completedChunks: 0,
      totalChunks: 4,
      cueCount: 0,
      coverageRatio: 0,
      etag: null,
      errorCode: null,
      errorMessage: null,
      updatedAtUtc: null,
      completedAtUtc: null,
    };
    const partialMap: SyncMapDocumentDto = {
      version: 1,
      textBookId: 'epub-1',
      audioBookId: 'audio-1',
      textRevision: 't1',
      audioRevision: 'a1',
      generatorVersion: 'sync-v1',
      isPartial: true,
      totalAudioSeconds: 600,
      coverageRatio: 0.5,
      cues: [
        {
          startMs: 1000,
          endMs: 4000,
          spineIndex: 0,
          resourceHref: 'ch1.xhtml',
          startOffset: 0,
          endOffset: 16,
          globalStartOffset: 0,
          globalEndOffset: 16,
          confidence: 0.95,
        },
      ],
      gaps: [],
    };

    syncMapService.getStatus
      .mockReturnValueOnce(of(baseStatus)) // initial check on start
      .mockReturnValueOnce(of({ ...baseStatus, status: 'Partial', completedChunks: 2, cueCount: 1, etag: 'etag-p1' }))
      .mockReturnValueOnce(of({ ...baseStatus, status: 'Ready', completedChunks: 4, cueCount: 2, coverageRatio: 0.62, etag: 'etag-r1' }));

    syncMapService.prepare.mockReturnValueOnce(of({ ...baseStatus, status: 'Queued' }));
    syncMapService.getMap
      .mockReturnValueOnce(of({ notModified: false, map: partialMap, etag: 'etag-p1' }))
      .mockReturnValueOnce(
        of({
          notModified: false,
          map: { ...partialMap, isPartial: false, coverageRatio: 0.62 },
          etag: 'etag-r1',
        }),
      );

    controller.followAndHighlight.set(false);
    controller.bindTextBook('epub-1', true);
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(600);
    await Promise.resolve();

    await controller.prepareSync(2);
    expect(syncMapService.prepare).toHaveBeenCalledWith(
      'epub-1',
      'audio-1',
      expect.objectContaining({ prioritySpineIndex: 2, force: false }),
    );
    expect(controller.syncPreparing()).toBe(false);

    // First poll -> Partial with 2/4 chunks
    await vi.advanceTimersByTimeAsync(READ_ALONG_SYNC_POLL_MS);
    expect(controller.syncInProgress()).toBe(true);
    expect(controller.hasSyncCues()).toBe(true);

    // Second poll -> Ready with low coverage -> calm partial-coverage notice & stops polling
    await vi.advanceTimersByTimeAsync(READ_ALONG_SYNC_POLL_MS);
    expect(controller.syncInProgress()).toBe(false);
    expect(controller.notice()).toContain('partial coverage');
  });

  it('skips saving companion audio when stop({ persist: false }) is called during lookup switch', async () => {
    controller.bindTextBook('epub-1', true);
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(600);
    await Promise.resolve();
    controller.seekTo(180);
    booksService.updateProgress.mockClear();

    controller.stop({ persist: false });

    expect(controller.active()).toBe(false);
    expect(booksService.updateProgress).not.toHaveBeenCalled();
  });

  it('requires loaded cues to enter detached mode, supports gap nearestCue, and auto-reattaches from visible cue', async () => {
    const map: SyncMapDocumentDto = {
      version: 1,
      textBookId: 'epub-1',
      audioBookId: 'audio-1',
      textRevision: 't1',
      audioRevision: 'a1',
      generatorVersion: 'sync-v1',
      isPartial: false,
      totalAudioSeconds: 600,
      coverageRatio: 1,
      cues: [
        {
          startMs: 10_000,
          endMs: 12_000,
          spineIndex: 0,
          resourceHref: 'ch1.xhtml',
          startOffset: 0,
          endOffset: 16,
          globalStartOffset: 0,
          globalEndOffset: 16,
          confidence: 0.99,
        },
        {
          startMs: 30_000,
          endMs: 35_000,
          spineIndex: 0,
          resourceHref: 'ch1.xhtml',
          startOffset: 17,
          endOffset: 32,
          globalStartOffset: 17,
          globalEndOffset: 32,
          confidence: 0.99,
        },
      ],
      gaps: [],
    };

    controller.bindTextBook('epub-1', true);
    controller.prefetch('audio-1');
    await Promise.resolve();
    controller.start('audio-1');
    fakeFactory.handles[0].triggerLoad(600);
    await Promise.resolve();

    // Load map and seek into long gap (20s between 12s and 30s).
    syncMapService.getStatus.mockReturnValueOnce(
      of({
        status: 'Ready',
        stale: false,
        sttAvailable: true,
        completedChunks: 1,
        totalChunks: 1,
        cueCount: 2,
        coverageRatio: 1,
        etag: 'e1',
        errorCode: null,
        errorMessage: null,
        updatedAtUtc: null,
        completedAtUtc: null,
      }),
    );
    syncMapService.getMap.mockReturnValueOnce(of({ notModified: false, map, etag: 'e1' }));
    controller.refreshSyncStatus();
    await Promise.resolve();
    await Promise.resolve();

    controller.seekTo(20);
    expect(controller.activeCue()).toBeNull();
    expect(controller.nearestCueAtCurrentTime()?.startMs).toBe(10_000);

    // Detach then auto-reattach when active cue becomes visible.
    controller.detachFollow();
    expect(controller.detached()).toBe(true);
    controller.reattachFromVisibleCue();
    expect(controller.detached()).toBe(false);

    // Toggle follow off clears detached state cleanly.
    controller.detachFollow();
    expect(controller.detached()).toBe(true);
    controller.toggleFollowAndHighlight();
    expect(controller.detached()).toBe(false);
  });

  it('queues seekTo when player is not initialized yet and skips persist when persist=false', async () => {
    controller.bindTextBook('epub-1', true);
    controller.start('audio-1');
    // Player is not yet loaded; seekTo should store pendingStartAt instead of dropping.
    controller.seekTo(42, { persist: false });
    expect(controller.currentTime()).toBe(42);
    expect(booksService.updateProgress).not.toHaveBeenCalled();
  });
});
