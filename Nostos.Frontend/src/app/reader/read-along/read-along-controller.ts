import { Injectable, OnDestroy, computed, effect, inject, signal, untracked } from '@angular/core';
import { Subject, Subscription, firstValueFrom } from 'rxjs';
import { filter, sampleTime } from 'rxjs/operators';
import { HttpErrorResponse } from '@angular/common/http';

import { Book, BookChapter } from '../../core/dtos/book.dtos';
import {
  ALIGNMENT_UNAVAILABLE_CODES,
  AlignmentLocatedResult,
  AlignmentProblemDetails,
} from '../../core/dtos/alignment.dtos';
import { bookFileUrl, bookTrackUrl } from '../../core/book-url';
import { coverImageUrl } from '../../core/cover-url';
import { AUDIO_PLAYER_FACTORY, AudioPlayer, PlaylistTrack } from '../../core/media/track-playlist-player';
import { BooksService } from '../../core/services/books.service';
import { AlignmentService } from '../../core/services/alignment.service';
import { COMMON_PLAYBACK_RATES } from '../../ui/playback-speed-menu/playback-speed-menu.component';
import { PASSAGE_CLIP_PLAY_EVENT } from '../../ui/passage-viewer/clip-player';

/** How often a playing companion audiobook saves its position to the server. */
export const READ_ALONG_SAVE_INTERVAL_MS = 10_000;

/** How often the live timeline ticks while playing (crisp scrubber + Phase 2 sync). */
export const READ_ALONG_TICK_MS = 250;

/** Options when starting a companion audiobook inside the ebook reader. */
export interface StartReadAlongOptions {
  /** Explicit starting timestamp in seconds (e.g. from deep-link handoff). */
  startAt?: number | null;
  /** Whether to begin playback immediately when ready. Defaults to true. */
  autoPlay?: boolean;
}

/**
 * Drives companion audiobook playback inside the EPUB/PDF reader shell.
 *
 * Mirrors AudioReader's mobile-hardened playback contract:
 *  - Single reusable HTMLAudioElement via TrackPlaylistPlayer (single-file & multi-track).
 *  - Lost-position recovery when a mobile browser resets a backgrounded element to 0:00.
 *  - Automatic reconnect retries with backoff + online listener.
 *  - Dual progress persistence: periodic saves while playing + immediate saves on pause,
 *    explicit seek, tab hide, unload, and stop.
 *  - Chapter-aware Media Session API + passage clip pause listener.
 *  - Prefetch support so tapping "Listen along" can create & start playback synchronously
 *    inside the user tap gesture on iOS Safari.
 *
 * Scoped to ReaderShell so it lives and dies with the open reading session.
 */
@Injectable()
export class ReadAlongController implements OnDestroy {
  private readonly booksService = inject(BooksService);
  private readonly alignmentService = inject(AlignmentService);
  private readonly createPlayer = inject(AUDIO_PLAYER_FACTORY);

  readonly availableRates = COMMON_PLAYBACK_RATES;
  readonly rateStep = 0.05;
  readonly rateMin = 0.5;
  readonly rateMax = 3;

  private static readonly RATE_KEY = 'nostos.audio-rate';
  private static readonly LOST_POSITION_MAX = 1;
  private static readonly LOST_POSITION_MIN_KNOWN = 5;
  static readonly RELOAD_DELAYS_MS = [2_000, 5_000, 15_000];

  // --- Public reactive state (also the seam for Phase 2 dense sync) ---

  /** Whether companion read-along is currently open/active. */
  readonly active = signal(false);
  /** The full Book DTO of the companion audiobook currently attached. */
  readonly audioBook = signal<Book | null>(null);
  /** The id of the active companion audiobook, even while its metadata is still loading. */
  readonly audioBookId = signal<string | null>(null);
  readonly playing = signal(false);
  readonly loading = signal(false);
  readonly reconnecting = signal(false);
  readonly loadError = signal<string | null>(null);
  /** Virtual timeline position across the whole audiobook, in seconds. */
  readonly currentTime = signal(0);
  /** Total audiobook duration in seconds. */
  readonly duration = signal(0);
  readonly rate = signal(1);
  /** Short status or error feedback shown above the transport bar. */
  readonly notice = signal<string | null>(null);
  /** True while a one-tap alignment match is in flight. */
  readonly matching = signal(false);

  readonly chapters = computed<BookChapter[]>(() => this.audioBook()?.chapters ?? []);

  readonly currentChapter = computed<string | null>(() => {
    const time = this.currentTime();
    const chapters = this.chapters();
    if (chapters.length === 0) return null;
    let activeTitle: string | null = null;
    let maxStart = -1;
    for (const ch of chapters) {
      if (Number.isFinite(ch.startTime) && ch.startTime <= time && ch.startTime > maxStart) {
        maxStart = ch.startTime;
        activeTitle = ch.title;
      }
    }
    return activeTitle;
  });

  readonly timeLabels = computed(() => {
    const total = this.duration();
    const withHours = total >= 3600;
    return {
      current: formatCompanionTime(this.currentTime(), withHours),
      total: formatCompanionTime(total, withHours),
    };
  });

  // --- Internal playback & recovery state ---

  private player: AudioPlayer | null = null;
  private prefetchedBooks = new Map<string, Book>();
  private prefetchRequests = new Map<string, Promise<Book | null>>();
  private startGeneration = 0;

  private isInitialized = false;
  private rateChosen = false;
  private hasLoaded = false;
  private reloadAttempts = 0;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private resumeAt: number | null = null;
  private resumeAfterReload = false;
  private pendingStartAt: number | null = null;
  private wantAutoPlay = false;

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private readonly progressSubject = new Subject<{ bookId: string; timestamp: number; percent: number }>();
  private readonly progressSubscription: Subscription;

  private mediaSessionActive = false;
  private mediaSessionChapter: string | null = null;

  private readonly onVisibilityChange = () => this.handleVisibilityChange();
  private readonly onBeforeUnload = () => this.saveProgressImmediately();
  private readonly onPageHide = () => this.saveProgressImmediately();
  private readonly onOnline = () => this.handleOnline();
  private readonly onPassageClipPlay = () => {
    if (this.player?.playing()) this.player.pause();
  };

  constructor() {
    this.progressSubscription = this.progressSubject
      .pipe(
        sampleTime(READ_ALONG_SAVE_INTERVAL_MS),
        filter(() => this.isInitialized && this.active()),
      )
      .subscribe((data) => {
        this.booksService
          .updateProgress(data.bookId, data.timestamp.toString(), data.percent, ...this.savedRateArgs())
          .subscribe({
            error: (err) => console.error('Could not save companion audiobook progress:', err),
          });
      });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', this.onBeforeUnload);
      window.addEventListener('pagehide', this.onPageHide);
      window.addEventListener('online', this.onOnline);
      window.addEventListener(PASSAGE_CLIP_PLAY_EVENT, this.onPassageClipPlay);
    }

    // Keep lock-screen chapter title in sync without rewriting on every tick.
    effect(() => {
      const chapter = this.currentChapter();
      if (!this.mediaSessionActive || chapter === this.mediaSessionChapter) return;
      untracked(() => this.writeMediaSessionMetadata(chapter));
    });
  }

  /**
   * Quietly fetches the full Book DTO (tracks, chapters, lastLocation, playbackRate)
   * ahead of time so tapping "Listen along" can construct and play synchronously
   * within the user gesture (required by iOS Safari autoplay policy).
   */
  prefetch(audioBookId: string): void {
    if (!audioBookId || this.prefetchedBooks.has(audioBookId) || this.prefetchRequests.has(audioBookId)) {
      return;
    }
    const req = firstValueFrom(this.booksService.get(audioBookId))
      .then((book) => {
        this.prefetchedBooks.set(audioBookId, book);
        this.prefetchRequests.delete(audioBookId);
        return book;
      })
      .catch(() => {
        this.prefetchRequests.delete(audioBookId);
        return null;
      });
    this.prefetchRequests.set(audioBookId, req);
  }

  /**
   * Starts companion audiobook playback for `audioBookId`.
   * If `prefetch(audioBookId)` already resolved, initializes and starts playback
   * synchronously so iOS Safari grants audio playback in the tap gesture.
   */
  start(audioBookId: string, options: StartReadAlongOptions = {}): void {
    if (!audioBookId) return;

    const autoPlay = options.autoPlay ?? true;
    const explicitStart =
      typeof options.startAt === 'number' && Number.isFinite(options.startAt) && options.startAt >= 0
        ? options.startAt
        : null;

    // If switching from another active audiobook, save and tear down cleanly first.
    if (this.active() && this.audioBookId() !== audioBookId) {
      this.saveProgressImmediately();
      this.unloadPlayer();
    } else if (this.active() && this.audioBookId() === audioBookId && this.player) {
      if (explicitStart !== null) this.seekTo(explicitStart);
      if (autoPlay && !this.playing()) this.play();
      return;
    }

    const generation = ++this.startGeneration;
    this.active.set(true);
    this.audioBookId.set(audioBookId);
    this.notice.set(null);
    this.loadError.set(null);
    this.reconnecting.set(false);
    this.loading.set(true);
    this.isInitialized = false;
    this.pendingStartAt = explicitStart;
    this.wantAutoPlay = autoPlay;

    const cached = this.prefetchedBooks.get(audioBookId);
    if (cached) {
      this.attachBookAndInitPlayer(cached);
      return;
    }

    const pending =
      this.prefetchRequests.get(audioBookId) ??
      firstValueFrom(this.booksService.get(audioBookId))
        .then((book) => {
          this.prefetchedBooks.set(audioBookId, book);
          return book;
        })
        .catch(() => null);

    void pending.then((book) => {
      if (generation !== this.startGeneration || !this.active()) return;
      if (!book) {
        this.loading.set(false);
        this.loadError.set('Could not load the audiobook.');
        return;
      }
      this.attachBookAndInitPlayer(book);
    });
  }

  /** Stops read-along, saves final position, and releases audio + Media Session resources. */
  stop(): void {
    this.startGeneration++;
    if (this.active()) {
      this.saveProgressImmediately();
    }
    this.unloadPlayer();
    this.resetRecovery();
    this.clearMediaSession();
    this.active.set(false);
    this.audioBook.set(null);
    this.audioBookId.set(null);
    this.playing.set(false);
    this.loading.set(false);
    this.loadError.set(null);
    this.currentTime.set(0);
    this.duration.set(0);
    this.notice.set(null);
    this.matching.set(false);
    this.isInitialized = false;
    this.hasLoaded = false;
    this.pendingStartAt = null;
    this.wantAutoPlay = false;
  }

  /** Clears cached companion DTOs when the shell switches to a different ebook. */
  clearPrefetchCache(): void {
    this.prefetchedBooks.clear();
    this.prefetchRequests.clear();
  }

  togglePlay(): void {
    if (!this.active()) return;
    if (this.player?.playing()) {
      this.pause();
    } else {
      this.play();
    }
  }

  play(): void {
    if (!this.active()) return;
    if (this.reconnecting() || this.loadError()) {
      this.resumeAfterReload = true;
      this.retryLoad();
      return;
    }
    if (!this.player) return;
    this.recoverLostPosition();
    this.player.play();
  }

  pause(): void {
    this.wantAutoPlay = false;
    this.player?.pause();
  }

  seekTo(seconds: number): void {
    if (!this.player) return;
    const total = this.duration();
    const clamped = total > 0 ? Math.max(0, Math.min(seconds, total)) : Math.max(0, seconds);
    this.player.seek(clamped);
    this.currentTime.set(clamped);
    this.updateMediaSessionPositionState();
    if (this.isInitialized) this.savePosition(clamped);
  }

  skip(deltaSeconds: number): void {
    if (!this.player) return;
    const current = this.readPlayerPosition() ?? this.currentTime();
    const total = this.duration();
    const target = total > 0 ? Math.max(0, Math.min(current + deltaSeconds, total)) : Math.max(0, current + deltaSeconds);
    this.seekTo(target);
  }

  setRate(rate: number): void {
    const clamped = this.clampRate(rate);
    this.player?.rate(clamped);
    this.rate.set(clamped);
    this.rateChosen = true;
    if (this.isInitialized) this.savePosition(this.currentTime());
    try {
      localStorage.setItem(ReadAlongController.RATE_KEY, String(clamped));
    } catch {
      // Storage unavailable (private mode); rate still applies for this session.
    }
    this.updateMediaSessionPositionState();
  }

  retryLoad(): void {
    this.reloadAttempts = 0;
    const book = this.audioBook();
    if (!book) {
      const id = this.audioBookId();
      if (id) {
        this.prefetchedBooks.delete(id);
        this.start(id, { startAt: this.resumeAt ?? this.pendingStartAt, autoPlay: true });
      }
      return;
    }
    this.clearReloadTimer();
    this.reconnecting.set(true);
    this.initPlayer(book, true);
  }

  dismissNotice(): void {
    this.notice.set(null);
  }

  /**
   * Captures the current position, pauses playback, and saves progress so the
   * user can hand off cleanly to the full AudioReader view.
   */
  handoffToAudioReader(): { audioBookId: string; positionSeconds: number } | null {
    const id = this.audioBookId();
    if (!id) return null;
    const position = this.recoverLostPosition() ?? this.currentTime();
    this.pause();
    this.saveProgressImmediately();
    return { audioBookId: id, positionSeconds: Math.max(0, position) };
  }

  /**
   * Optional one-tap "Match page to audio" using the existing AlignmentService.
   * Never runs automatically in the background.
   */
  async matchPageToAudio(
    textBookId: string,
    onLocated: (result: AlignmentLocatedResult) => void,
  ): Promise<void> {
    const audioId = this.audioBookId();
    if (!audioId || !textBookId || this.matching()) return;

    const position = this.recoverLostPosition() ?? this.currentTime();
    this.matching.set(true);
    this.notice.set(null);
    try {
      const result = await firstValueFrom(
        this.alignmentService.locateText(audioId, {
          positionSeconds: position,
          targetBookId: textBookId,
        }),
      );
      if (result.located) {
        onLocated(result);
      } else {
        this.notice.set('Could not find this audio moment in the book.');
      }
    } catch (error) {
      this.notice.set(this.alignmentErrorMessage(error));
    } finally {
      this.matching.set(false);
    }
  }

  /**
   * Optional one-tap "Match audio to page" using the existing AlignmentService.
   * Never runs automatically in the background.
   */
  async matchAudioToPage(textBookId: string, excerpt: string | null): Promise<void> {
    const audioId = this.audioBookId();
    if (!audioId || !textBookId || this.matching()) return;
    if (!excerpt?.trim()) {
      this.notice.set('Could not read text on this page to match.');
      return;
    }

    this.matching.set(true);
    this.notice.set(null);
    try {
      const result = await firstValueFrom(
        this.alignmentService.locateAudio(textBookId, {
          targetBookId: audioId,
          excerpt,
        }),
      );
      if (result.located) {
        this.seekTo(result.positionSeconds);
        this.notice.set(`Moved audio to ${formatCompanionTime(result.positionSeconds, this.duration() >= 3600)}.`);
      } else if (typeof result.approximatePositionSeconds === 'number' && Number.isFinite(result.approximatePositionSeconds)) {
        this.seekTo(result.approximatePositionSeconds);
        this.notice.set('Moved near this passage. Exact match was uncertain.');
      } else {
        this.notice.set('Could not find this page in the audiobook.');
      }
    } catch (error) {
      this.notice.set(this.alignmentErrorMessage(error));
    } finally {
      this.matching.set(false);
    }
  }

  ngOnDestroy(): void {
    this.stop();
    this.progressSubscription.unsubscribe();
    this.progressSubject.complete();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.onBeforeUnload);
      window.removeEventListener('pagehide', this.onPageHide);
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener(PASSAGE_CLIP_PLAY_EVENT, this.onPassageClipPlay);
    }
  }

  // --- Internal implementation ---

  private attachBookAndInitPlayer(book: Book): void {
    this.audioBook.set(book);
    this.rateChosen = false;
    this.rate.set(this.initialRate(book));
    this.initPlayer(book, false);
    // Start synchronously inside the tap gesture when requested.
    if (this.wantAutoPlay) {
      this.player?.play();
    }
  }

  private initPlayer(book: Book, recovering: boolean): void {
    this.unloadPlayer();
    if (!recovering) this.resetRecovery();
    this.loading.set(true);
    this.loadError.set(null);

    const tracks = book.tracks ?? [];
    const playlist: PlaylistTrack[] =
      tracks.length > 0
        ? tracks.map((track) => ({
            url: bookTrackUrl(book.id, track.number),
            duration: track.duration,
          }))
        : [{ url: bookFileUrl(book.id), duration: 0 }];

    const saved = this.savedPosition(book);
    const startAt = this.resumeAt ?? this.pendingStartAt ?? saved;

    const callbacks = {
      onload: () => {
        this.loading.set(false);
        const total = this.player?.duration() || 0;
        this.duration.set(total);
        this.player?.rate(this.rate());

        const resumeAt = this.resumeAt;
        const resumePlaying = this.resumeAfterReload;
        const explicitStart = this.pendingStartAt;
        this.pendingStartAt = null;
        this.hasLoaded = true;
        this.resetRecovery();

        if (resumeAt !== null) {
          const target = total > 0 ? Math.min(resumeAt, total) : resumeAt;
          this.player?.seek(target);
          this.currentTime.set(target);
        } else if (explicitStart !== null) {
          const target = total > 0 ? Math.min(explicitStart, total) : explicitStart;
          this.player?.seek(target);
          this.currentTime.set(target);
        } else if (saved > 0) {
          const target = total > 0 ? Math.min(saved, total) : saved;
          this.player?.seek(target);
          this.currentTime.set(target);
        } else {
          this.currentTime.set(0);
        }

        this.isInitialized = true;
        this.setupMediaSession();

        if (resumePlaying) {
          this.play();
        }
      },
      onloaderror: () => this.handleLoadError(),
      onplay: () => {
        this.playing.set(true);
        this.startTicking();
        this.updateMediaSessionPlaybackState('playing');
      },
      onpause: () => {
        this.playing.set(false);
        this.stopTicking();
        this.saveProgressImmediately();
        this.updateMediaSessionPlaybackState('paused');
      },
      onend: () => {
        this.playing.set(false);
        this.stopTicking();
        const total = this.duration();
        this.currentTime.set(total);
        if (this.isInitialized) this.savePosition(total);
        this.updateMediaSessionPlaybackState('none');
      },
    };

    this.player = this.createPlayer(playlist, callbacks, startAt);
  }

  private unloadPlayer(): void {
    this.stopTicking();
    if (this.player) {
      this.player.unload();
      this.player = null;
    }
  }

  private startTicking(): void {
    this.stopTicking();
    this.tickTimer = setInterval(() => {
      const position = this.recoverLostPosition();
      if (position === null) return;
      this.currentTime.set(position);
      const id = this.audioBookId();
      if (id) {
        const total = this.duration();
        const percent = total > 0 ? Math.floor((position / total) * 100) : 0;
        this.progressSubject.next({ bookId: id, timestamp: position, percent });
      }
    }, READ_ALONG_TICK_MS);
  }

  private stopTicking(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private handleLoadError(): void {
    if (this.playing() || this.wantAutoPlay) this.resumeAfterReload = true;
    if (this.hasLoaded && this.resumeAt === null) this.resumeAt = this.currentTime();
    this.playing.set(false);
    this.stopTicking();
    this.updateMediaSessionPlaybackState('paused');
    this.loading.set(false);
    this.clearReloadTimer();

    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const canRetry = this.hasLoaded && this.reloadAttempts < ReadAlongController.RELOAD_DELAYS_MS.length;
    if (offline || canRetry) {
      this.reconnecting.set(true);
      this.loadError.set(null);
      if (offline) return;
      const delay = ReadAlongController.RELOAD_DELAYS_MS[this.reloadAttempts++];
      this.reloadTimer = setTimeout(() => this.reloadAudio(), delay);
      return;
    }

    this.reconnecting.set(false);
    this.loadError.set('Could not load the audiobook.');
  }

  private handleOnline(): void {
    if (!this.active()) return;
    if (!this.reconnecting() && !this.loadError()) return;
    this.retryLoad();
  }

  private reloadAudio(): void {
    this.clearReloadTimer();
    const book = this.audioBook();
    if (!book || !this.active()) return;
    this.reconnecting.set(true);
    this.initPlayer(book, true);
  }

  private clearReloadTimer(): void {
    if (this.reloadTimer !== null) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
  }

  private resetRecovery(): void {
    this.clearReloadTimer();
    this.reloadAttempts = 0;
    this.resumeAt = null;
    this.resumeAfterReload = false;
    this.reconnecting.set(false);
  }

  private readPlayerPosition(): number | null {
    const position = this.player?.seek();
    return typeof position === 'number' && Number.isFinite(position) && position >= 0 ? position : null;
  }

  private recoverLostPosition(): number | null {
    const actual = this.readPlayerPosition();
    const known = this.currentTime();
    const lost =
      (actual === null || actual < ReadAlongController.LOST_POSITION_MAX) &&
      known > ReadAlongController.LOST_POSITION_MIN_KNOWN &&
      (this.duration() <= 0 || known < this.duration() - 1);
    if (!lost) return actual;
    this.player?.seek(known);
    return known;
  }

  private handleVisibilityChange(): void {
    if (!this.active() || !this.player) return;

    if (document.visibilityState === 'hidden') {
      this.saveProgressImmediately();
      return;
    }

    const actualTime = this.recoverLostPosition();
    const actuallyPlaying = this.player.playing();
    if (actualTime !== null) this.currentTime.set(actualTime);
    this.playing.set(actuallyPlaying);
    if (actuallyPlaying) this.startTicking();
    this.updateMediaSessionPositionState();
  }

  private saveProgressImmediately(): void {
    const id = this.audioBookId();
    if (!id || !this.player || !this.isInitialized) return;
    const seek = this.recoverLostPosition() ?? 0;
    if (seek > 0) {
      this.savePosition(seek);
    }
  }

  private savePosition(seconds: number): void {
    const id = this.audioBookId();
    if (!id) return;
    const total = this.duration();
    const percent = total > 0 ? Math.floor((seconds / total) * 100) : 0;
    this.booksService
      .updateProgress(id, seconds.toString(), percent, ...this.savedRateArgs())
      .subscribe({ error: (err) => console.error('Could not save companion audiobook progress:', err) });
  }

  private savedPosition(book: Book): number {
    const saved = parseFloat(book.lastLocation ?? '');
    return Number.isFinite(saved) && saved > 0 ? saved : 0;
  }

  private savedRateArgs(): [number] | [] {
    return this.rateChosen ? [this.rate()] : [];
  }

  private initialRate(book: Book): number {
    if (typeof book.playbackRate === 'number' && book.playbackRate > 0) {
      return this.clampRate(book.playbackRate);
    }
    try {
      const raw = localStorage.getItem(ReadAlongController.RATE_KEY);
      if (raw != null) {
        const parsed = parseFloat(raw);
        if (Number.isFinite(parsed) && parsed > 0) return this.clampRate(parsed);
      }
    } catch {
      // Storage unreadable — fall back to 1x.
    }
    return 1;
  }

  private clampRate(rate: number): number {
    const clamped = Math.min(this.rateMax, Math.max(this.rateMin, rate));
    return parseFloat(clamped.toFixed(2));
  }

  private alignmentErrorMessage(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      const body = error.error as AlignmentProblemDetails | null;
      const code = body?.title ?? '';
      if (ALIGNMENT_UNAVAILABLE_CODES.has(code)) {
        return 'Could not match place. Speech transcription is not available.';
      }
    }
    return 'Could not match place right now.';
  }

  // --- Media Session API ---

  private setupMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!this.audioBook()) return;

    this.writeMediaSessionMetadata(this.currentChapter());
    this.mediaSessionActive = true;

    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => this.play()],
      ['pause', () => this.pause()],
      ['seekbackward', (details) => this.skip(-(details.seekOffset || 15))],
      ['seekforward', (details) => this.skip(details.seekOffset || 15)],
      [
        'seekto',
        (details) => {
          if (details.seekTime != null) this.seekTo(details.seekTime);
        },
      ],
      ['stop', () => this.stop()],
    ];

    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // Unsupported action on this browser.
      }
    }
  }

  private writeMediaSessionMetadata(chapter: string | null): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (typeof MediaMetadata !== 'function') return;
    const book = this.audioBook();
    if (!book) return;

    this.mediaSessionChapter = chapter;
    const cover = book.coverUrl ? coverImageUrl(book) : null;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: chapter ?? book.title,
      artist: book.author || book.narrator || undefined,
      album: chapter ? book.title : book.series || undefined,
      artwork: cover ? [{ src: cover, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
  }

  private updateMediaSessionPlaybackState(state: MediaSessionPlaybackState): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !this.mediaSessionActive) return;
    navigator.mediaSession.playbackState = state;
    this.updateMediaSessionPositionState();
  }

  private updateMediaSessionPositionState(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !this.mediaSessionActive || !this.player) {
      return;
    }
    const total = this.duration();
    if (!(total > 0)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: total,
        playbackRate: this.rate(),
        position: Math.min(this.currentTime(), total),
      });
    } catch {
      // Invalid duration/position during initial metadata handoff.
    }
  }

  private clearMediaSession(): void {
    if (!this.mediaSessionActive) return;
    this.mediaSessionActive = false;
    this.mediaSessionChapter = null;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
    for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'stop'] as MediaSessionAction[]) {
      try {
        navigator.mediaSession.setActionHandler(action, null);
      } catch {
        // Unsupported action.
      }
    }
  }
}

export function formatCompanionTime(seconds: number, withHours = false): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) {
    return withHours ? '0:00:00' : '0:00';
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (withHours) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}
