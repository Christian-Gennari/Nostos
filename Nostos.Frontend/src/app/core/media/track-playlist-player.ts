import { InjectionToken } from '@angular/core';

/**
 * What the audio reader needs from whatever is producing sound;
 * {@link TrackPlaylistPlayer} provides it. Positions and the duration are
 * always seconds across the WHOLE book.
 */
export interface AudioPlayer {
  play(): unknown;
  pause(): unknown;
  playing(): boolean;
  seek(): unknown;
  seek(seconds: number): unknown;
  rate(rate: number): unknown;
  duration(): number;
  unload(): void;
  /**
   * Swap the lifecycle callbacks without interrupting playback. Used when a
   * live player moves between the ebook reader and the full audio player.
   */
  setCallbacks?(callbacks: PlaylistCallbacks): void;
}

export interface PlaylistTrack {
  url: string;
  /**
   * Recorded length in seconds. A single-file book has none to give (0): its
   * length is read from the file once it loads.
   */
  duration: number;
}

export interface PlaylistCallbacks {
  onload: () => void;
  onloaderror: () => void;
  onplay: () => void;
  onpause: () => void;
  onend: () => void;
}

/** Builds the player for a book's audio; specs swap in a fake. */
export type AudioPlayerFactory = (
  tracks: PlaylistTrack[],
  callbacks: PlaylistCallbacks,
  startAt?: number,
) => AudioPlayer;

export const AUDIO_PLAYER_FACTORY = new InjectionToken<AudioPlayerFactory>('AUDIO_PLAYER_FACTORY', {
  providedIn: 'root',
  factory: () => (tracks, callbacks, startAt) =>
    new TrackPlaylistPlayer(tracks, callbacks, undefined, startAt),
});

/**
 * How long before a track ends the next one starts downloading, in seconds of
 * playback. Long enough for a slow connection to have the start of the next
 * file when the current one runs out, short enough not to fetch a file the
 * listener may never reach.
 */
export const PRELOAD_LEAD_SECONDS = 30;

/**
 * Plays an ordered list of audio files as one continuous book. A single-file
 * audiobook is a list of one.
 *
 * The book is a virtual timeline: track N starts where the recorded lengths of
 * the tracks before it end. Everything outside this class (progress, chapters,
 * the scrubber, sleep-at-chapter-end, Media Session position) keeps working in
 * book seconds and never learns there are several files.
 *
 * ONE audio element is reused for every track. Starting playback on a fresh
 * element needs a user gesture, and a locked phone grants none, so a new
 * element per track would stop the book at the first track boundary. Swapping
 * the source of the element that is already playing does not.
 *
 * Track boundaries are driven by the element's own `ended` event, never by the
 * recorded lengths. A recorded length that is a few milliseconds off therefore
 * costs a tiny step in the displayed time and can never cut a track short or
 * leave silence at its end.
 *
 * Shortly before a track ends, the next one is fetched on a second element
 * that never plays (PRELOAD_LEAD_SECONDS), so the browser has its start
 * when the playing element swaps to it and the hand-off is not a wait for the
 * network. A second element is for fetching only: starting playback stays on
 * the first.
 *
 * A stream that fails after it played is picked up again in place: the same
 * track is requested anew on the same element, at the same place, from inside
 * the element's error event. On Cloud the file is served from a storage link
 * that expires after a few minutes, and the browser keeps reading the book
 * from that link, so its next read after expiry fails however healthy the
 * connection is. A fresh request gets a fresh link. Recovering on a timer or a
 * new element would not survive a locked phone (issue #1161).
 */
export class TrackPlaylistPlayer implements AudioPlayer {
  private readonly audio: HTMLAudioElement;
  private readonly starts: number[] = [];
  private readonly durations: number[];
  private total: number;
  private index = 0;
  /** Offset in the current track to apply once its metadata has loaded. */
  private pendingOffset: number | null = null;
  private wantPlaying = false;
  private reportedPlaying = false;
  private switching = false;
  private loadedOnce = false;
  private disposed = false;
  private playbackRate = 1;
  /** True once play() has been invoked for the current load. */
  private playRequestedForLoad = false;
  /** Bumped on each load/unload/error so a stale play() rejection is ignored. */
  private loadGeneration = 0;
  /** Fetches the next track ahead of time; created when first needed. */
  private preloader: HTMLAudioElement | null = null;
  private preloadedIndex = -1;
  /** Where the last in-place pickup resumed, so a spot that fails every time is reported. */
  private lastPickup: { index: number; offset: number } | null = null;

  private readonly onLoadedMetadata = () => this.handleLoadedMetadata();
  private readonly onPlaying = () => this.handlePlaying();
  private readonly onPause = () => this.handlePause();
  private readonly onEnded = () => this.handleEnded();
  private readonly onError = () => this.handleError();
  private readonly onTimeUpdate = () => this.preloadNextTrack();

  constructor(
    private readonly tracks: PlaylistTrack[],
    private callbacks: PlaylistCallbacks,
    private readonly audioFactory: () => HTMLAudioElement = () => new Audio(),
    /**
     * Where in the book (seconds) the player first loads. The track holding
     * that spot is requested first, so a resume in track 3 never fetches
     * track 1 (issue #1391).
     */
    startAt = 0,
  ) {
    this.durations = tracks.map((track) => Math.max(0, track.duration || 0));
    let cursor = 0;
    for (const duration of this.durations) {
      this.starts.push(cursor);
      cursor += duration;
    }
    this.total = cursor;

    this.audio = audioFactory();
    this.audio.preload = 'metadata';
    this.audio.addEventListener('loadedmetadata', this.onLoadedMetadata);
    this.audio.addEventListener('playing', this.onPlaying);
    this.audio.addEventListener('pause', this.onPause);
    this.audio.addEventListener('ended', this.onEnded);
    this.audio.addEventListener('error', this.onError);
    this.audio.addEventListener('timeupdate', this.onTimeUpdate);

    if (tracks.length === 0) {
      queueMicrotask(() => !this.disposed && this.callbacks.onloaderror());
    } else {
      const at = Number.isFinite(startAt) ? Math.max(0, startAt) : 0;
      const index = this.indexAt(at);
      this.load(index, Math.max(0, at - this.starts[index]));
    }
  }

  duration(): number {
    return this.total;
  }

  setCallbacks(callbacks: PlaylistCallbacks): void {
    this.callbacks = callbacks;
  }

  playing(): boolean {
    return this.wantPlaying;
  }

  /** The 0-based track currently loaded. */
  trackIndex(): number {
    return this.index;
  }

  seek(): number;
  seek(seconds: number): this;
  seek(seconds?: number): number | this {
    if (seconds === undefined) return this.position();

    const target = Math.max(0, Math.min(seconds, this.total));
    const index = this.indexAt(target);
    const offset = Math.max(0, target - this.starts[index]);

    if (index !== this.index || this.pendingOffset !== null) {
      this.load(index, offset);
    } else {
      this.setCurrentTime(offset);
    }
    return this;
  }

  play(): this {
    this.wantPlaying = true;
    // While a track is still loading, playback starts when its metadata lands.
    if (this.pendingOffset === null) this.startElement();
    return this;
  }

  pause(): this {
    this.wantPlaying = false;
    this.playRequestedForLoad = false;
    this.audio.pause();
    // A pause requested mid-switch produces no element event to report it.
    if (this.reportedPlaying && (this.switching || this.audio.paused)) this.reportPaused();
    return this;
  }

  rate(rate: number): this {
    this.playbackRate = rate;
    // A new source resets playbackRate to the default, so both are set.
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
    return this;
  }

  unload(): void {
    this.disposed = true;
    this.loadGeneration++;
    this.wantPlaying = false;
    this.playRequestedForLoad = false;
    this.audio.removeEventListener('loadedmetadata', this.onLoadedMetadata);
    this.audio.removeEventListener('playing', this.onPlaying);
    this.audio.removeEventListener('pause', this.onPause);
    this.audio.removeEventListener('ended', this.onEnded);
    this.audio.removeEventListener('error', this.onError);
    this.audio.removeEventListener('timeupdate', this.onTimeUpdate);
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (this.preloader) {
      this.clearPreloader();
      this.preloader = null;
    }
  }

  private clearPreloader(): void {
    if (!this.preloader) return;
    this.preloader.removeAttribute('src');
    this.preloader.load();
    this.preloadedIndex = -1;
  }

  /** Starts fetching the next track once the current one is within the lead of its end. */
  private preloadNextTrack(): void {
    const next = this.index + 1;
    if (this.disposed || this.switching || next >= this.tracks.length || this.preloadedIndex === next) return;

    const length = Number.isFinite(this.audio.duration) && this.audio.duration > 0
      ? this.audio.duration
      : this.durations[this.index];
    if (!(length > 0) || length - (this.audio.currentTime || 0) > PRELOAD_LEAD_SECONDS) return;

    this.preloadedIndex = next;
    this.preloader ??= this.audioFactory();
    this.preloader.preload = 'auto';
    this.preloader.src = this.tracks[next].url;
    this.preloader.load();
  }

  private position(): number {
    if (this.pendingOffset !== null) return this.starts[this.index] + this.pendingOffset;
    // Clamped to the recorded length so the book position never runs past the
    // next track's start while this one plays out its last few milliseconds.
    const within = Math.min(this.audio.currentTime || 0, this.durations[this.index] ?? 0);
    return this.starts[this.index] + within;
  }

  private indexAt(seconds: number): number {
    for (let i = this.tracks.length - 1; i > 0; i--) {
      if (seconds >= this.starts[i]) return i;
    }
    return 0;
  }

  private load(index: number, offset: number): void {
    this.loadGeneration++;
    this.switching = true;
    this.index = index;
    this.pendingOffset = offset;
    this.playRequestedForLoad = false;
    if (this.preloader && this.preloadedIndex !== index + 1) {
      this.clearPreloader();
    }
    this.audio.defaultPlaybackRate = this.playbackRate;
    this.audio.src = this.tracks[index].url;
    if (this.wantPlaying) {
      // Setting src and calling play() synchronously — without calling load()
      // first — keeps the element unpaused across track boundaries so mobile
      // browsers do not suspend the background tab or defer metadata loading
      // until the app returns to the foreground (issue #1903).
      this.audio.playbackRate = this.playbackRate;
      this.startElement(this.loadGeneration);
    } else {
      this.audio.load();
    }
  }

  private handleLoadedMetadata(): void {
    if (this.disposed) return;
    const gen = this.loadGeneration;
    const offset = this.pendingOffset ?? 0;
    this.pendingOffset = null;
    this.switching = false;
    this.learnSingleFileLength();
    this.audio.defaultPlaybackRate = this.playbackRate;
    this.audio.playbackRate = this.playbackRate;
    if (offset > 0) this.setCurrentTime(offset);

    if (!this.loadedOnce) {
      this.loadedOnce = true;
      this.callbacks.onload();
    }
    if (this.disposed || gen !== this.loadGeneration) return;
    if (this.wantPlaying && (!this.playRequestedForLoad || this.audio.paused)) {
      this.startElement(gen);
    }
  }

  private handlePlaying(): void {
    if (this.disposed || this.reportedPlaying) return;
    this.wantPlaying = true;
    this.reportedPlaying = true;
    this.callbacks.onplay();
  }

  private handlePause(): void {
    // The element also pauses when a track runs out and while its source is
    // being swapped. Neither is the listener pausing the book.
    if (this.disposed || this.switching || this.audio.ended) return;
    this.wantPlaying = false;
    this.reportPaused();
  }

  private handleEnded(): void {
    if (this.disposed) return;
    if (this.index < this.tracks.length - 1) {
      // Still inside the event the element raised, so the next track may
      // start without a new user gesture.
      this.load(this.index + 1, 0);
      return;
    }

    this.wantPlaying = false;
    this.reportedPlaying = false;
    this.callbacks.onend();
  }

  private handleError(): void {
    if (this.disposed) return;
    if (this.loadedOnce) {
      // A track that had loaded died mid-stream, or the next track failed on
      // its first fetch across a boundary (issue #1903). Ask for it again right
      // here on the same element; the place and the wish to play carry over. A
      // second failure at the same place — whether a failed retry or a damaged
      // frame — is reported below instead of retrying forever.
      const offset = Math.max(0, this.position() - this.starts[this.index]);
      const last = this.lastPickup;
      if (!last || last.index !== this.index || Math.abs(offset - last.offset) >= 1) {
        this.lastPickup = { index: this.index, offset };
        this.load(this.index, offset);
        return;
      }
    }
    this.loadGeneration++;
    this.lastPickup = null;
    this.switching = false;
    this.wantPlaying = false;
    this.playRequestedForLoad = false;
    // The error is reported before the pause it causes — and while pendingOffset
    // is still readable — so the reader can capture the exact target position
    // and tell a drop during playback (resume once the audio is back) from one while paused.
    this.callbacks.onloaderror();
    if (this.disposed) return;
    this.pendingOffset = null;
    this.reportPaused();
  }

  private reportPaused(): void {
    if (!this.reportedPlaying) return;
    this.reportedPlaying = false;
    this.callbacks.onpause();
  }

  private startElement(gen = this.loadGeneration): void {
    this.playRequestedForLoad = true;
    const started = this.audio.play();
    // A rejected play() (autoplay policy, or a source swapped underneath it)
    // must not surface as an unhandled rejection.
    if (started && typeof started.catch === 'function') {
      started.catch(() => {
        if (this.disposed || gen !== this.loadGeneration) return;
        if (this.switching) {
          this.playRequestedForLoad = false;
          return;
        }
        this.wantPlaying = false;
        this.reportPaused();
      });
    }
  }

  /** A single file's length is the file's own, as soon as the element knows it. */
  private learnSingleFileLength(): void {
    if (this.tracks.length !== 1) return;
    const length = this.audio.duration;
    if (!Number.isFinite(length) || length <= 0) return;
    this.durations[0] = length;
    this.total = length;
  }

  private setCurrentTime(offset: number): void {
    try {
      this.audio.currentTime = offset;
    } catch {
      // Not seekable yet; the next loadedmetadata applies the pending offset.
      this.pendingOffset = offset;
    }
  }
}
