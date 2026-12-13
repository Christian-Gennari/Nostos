import { TrackPlaylistPlayer } from './track-playlist-player';

/**
 * A stand-in for HTMLAudioElement that behaves the way the element does where
 * it matters to a playlist: setting `src` unloads, `load()` leads to
 * `loadedmetadata`, and a track that runs out fires `pause` and then `ended`.
 */
class FakeAudio extends EventTarget {
  private _src = '';
  preload = '';
  currentTime = 0;
  /** The loaded file's own length; NaN until its metadata is in. */
  duration = NaN;
  paused = true;
  ended = false;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  loads: string[] = [];
  explicitLoadCalls = 0;
  playCalls = 0;
  failNextLoad = false;
  failNextLoads = 0;
  /** Optional custom play() rejection controls for testing async play() failures. */
  nextPlayRejecter: ((err: Error) => void) | null = null;
  deferNextPlayRejection = false;

  get src(): string {
    return this._src;
  }

  set src(value: string) {
    this._src = value;
    if (!value) return;
    this.loads.push(value);
    this.ended = false;
    this.currentTime = 0;
    // A new source resets the rate to the default, as the real element does.
    this.playbackRate = this.defaultPlaybackRate;
  }

  load(): void {
    if (!this._src) return;
    this.explicitLoadCalls++;
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.playbackRate = this.defaultPlaybackRate;
  }

  /** The browser finishes fetching the current source's metadata. */
  finishLoading(): void {
    if (this.failNextLoads > 0) {
      this.failNextLoads--;
      this.dispatchEvent(new Event('error'));
      return;
    }
    if (this.failNextLoad) {
      this.failNextLoad = false;
      this.dispatchEvent(new Event('error'));
      return;
    }
    this.dispatchEvent(new Event('loadedmetadata'));
  }

  play(): Promise<void> {
    this.playCalls++;
    this.paused = false;
    this.ended = false;
    if (this.deferNextPlayRejection) {
      this.deferNextPlayRejection = false;
      return new Promise<void>((_, reject) => {
        this.nextPlayRejecter = reject;
      });
    }
    this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }

  removeAttribute(name: string): void {
    if (name === 'src') this._src = '';
  }

  /**
   * The stream breaks mid-track: the next read is refused (an expired storage
   * link) or the connection drops. The element keeps its place.
   */
  failStream(): void {
    this.dispatchEvent(new Event('error'));
  }

  /** The current track plays to its end. */
  runOut(): void {
    this.paused = true;
    this.ended = true;
    this.dispatchEvent(new Event('pause'));
    this.dispatchEvent(new Event('ended'));
  }
}

function setup(durations = [100, 250.5, 4]) {
  // The first element made is the one that plays; any later one only preloads.
  const audios: FakeAudio[] = [];
  const makeAudio = () => {
    const created = new FakeAudio();
    audios.push(created);
    return created as unknown as HTMLAudioElement;
  };
  const events: string[] = [];
  const player = new TrackPlaylistPlayer(
    durations.map((duration, index) => ({ url: `/tracks/${index + 1}`, duration })),
    {
      onload: () => events.push('load'),
      onloaderror: () => events.push('loaderror'),
      onplay: () => events.push('play'),
      onpause: () => events.push('pause'),
      onend: () => events.push('end'),
    },
    makeAudio,
  );
  const audio = audios[0];
  return { audio, audios, events, player };
}

describe('TrackPlaylistPlayer (multi-track audiobooks, issue #835)', () => {
  it('presents the tracks as one book and loads only the first', () => {
    const { audio, events, player } = setup();

    expect(player.duration()).toBe(354.5);
    expect(audio.loads).toEqual(['/tracks/1']);
    expect(events).toEqual([]);

    audio.finishLoading();
    expect(events).toEqual(['load']);
    expect(player.seek()).toBe(0);
  });

  it('reports the position in book seconds, not track seconds', () => {
    const { audio, player } = setup();
    audio.finishLoading();

    audio.currentTime = 12;
    expect(player.seek()).toBe(12);

    player.seek(200);
    expect(audio.loads).toEqual(['/tracks/1', '/tracks/2']);
    // While the new track loads, the position is already where the listener asked to be.
    expect(player.seek()).toBe(200);

    audio.finishLoading();
    expect(audio.currentTime).toBe(100);
    expect(player.seek()).toBe(200);
    expect(player.trackIndex()).toBe(1);
  });

  it('seeks inside the current track without reloading it', () => {
    const { audio, player } = setup();
    audio.finishLoading();

    player.seek(42);

    expect(audio.loads).toEqual(['/tracks/1']);
    expect(audio.currentTime).toBe(42);
  });

  it('lands on the right track at every boundary', () => {
    const { audio, player } = setup();
    audio.finishLoading();

    player.seek(100); // exactly where track 2 starts
    audio.finishLoading();
    expect(player.trackIndex()).toBe(1);
    expect(audio.currentTime).toBe(0);

    player.seek(99.999);
    audio.finishLoading();
    expect(player.trackIndex()).toBe(0);

    player.seek(350.5);
    audio.finishLoading();
    expect(player.trackIndex()).toBe(2);

    player.seek(9999); // clamped to the end of the book
    expect(player.seek()).toBe(354.5);
    player.seek(-5);
    audio.finishLoading();
    expect(player.seek()).toBe(0);
  });

  it('moves to the next track synchronously inside ended without calling load() (issue #1903)', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.rate(1.5);
    player.play();
    expect(events).toEqual(['load', 'play']);
    const loadCallsBefore = audio.explicitLoadCalls;

    audio.currentTime = 100.02; // the file is a few ms longer than recorded
    expect(player.seek()).toBe(100); // never past the next track's start
    audio.runOut();

    // No pause reported, no end reported: play() started synchronously inside
    // ended so mobile browsers never see a paused element at the boundary.
    expect(events).toEqual(['load', 'play']);
    expect(player.playing()).toBe(true);
    expect(audio.paused).toBe(false);
    expect(audio.playCalls).toBe(2);
    expect(audio.explicitLoadCalls).toBe(loadCallsBefore);
    expect(audio.playbackRate).toBe(1.5);
    expect(audio.loads).toEqual(['/tracks/1', '/tracks/2']);
    expect(player.seek()).toBe(100);

    // Metadata landing does not trigger a redundant play().
    audio.finishLoading();
    expect(audio.playCalls).toBe(2);
    expect(audio.playbackRate).toBe(1.5);
    expect(events).toEqual(['load', 'play']);
  });

  it('fetches the next track shortly before the current one ends, on a second element', () => {
    const { audio, audios, player } = setup([100, 250.5, 4]);
    audio.finishLoading();
    player.play();

    audio.currentTime = 40;
    audio.dispatchEvent(new Event('timeupdate'));
    expect(audios).toHaveLength(1);

    audio.currentTime = 75;
    audio.dispatchEvent(new Event('timeupdate'));
    expect(audios).toHaveLength(2);
    expect(audios[1].loads).toEqual(['/tracks/2']);
    expect(audios[1].playCalls).toBe(0);
    expect(audio.loads).toEqual(['/tracks/1']);

    // Asked once per track, however often the time moves.
    audio.currentTime = 90;
    audio.dispatchEvent(new Event('timeupdate'));
    expect(audios[1].loads).toEqual(['/tracks/2']);

    // The hand-off still happens on the playing element, and the preloader
    // releases its reference to the track URL being taken over.
    audio.runOut();
    expect(audio.loads).toEqual(['/tracks/1', '/tracks/2']);
    expect(player.trackIndex()).toBe(1);
    expect(audios[1].src).toBe('');
  });

  it('fetches the track after that in turn, and nothing after the last one', () => {
    const { audio, audios, player } = setup([10, 20, 30]);
    audio.finishLoading();
    player.play();

    // A short track is within the lead from its first moment.
    audio.dispatchEvent(new Event('timeupdate'));
    expect(audios[1].loads).toEqual(['/tracks/2']);

    audio.runOut();
    audio.finishLoading();
    audio.dispatchEvent(new Event('timeupdate'));
    expect(audios[1].loads).toEqual(['/tracks/2', '/tracks/3']);

    audio.runOut();
    audio.finishLoading();
    audio.dispatchEvent(new Event('timeupdate'));
    expect(audios[1].loads).toEqual(['/tracks/2', '/tracks/3']);
  });

  it('adds up to the sum of the track durations', () => {
    const { player } = setup([600, 61.5, 3600.25]);
    expect(player.duration()).toBeCloseTo(4261.75, 5);
  });

  it('reports the end only after the last track', () => {
    const { audio, events, player } = setup([10, 20]);
    audio.finishLoading();
    player.play();
    audio.runOut();
    audio.finishLoading();
    audio.runOut();

    expect(events).toEqual(['load', 'play', 'end']);
    expect(player.playing()).toBe(false);
  });

  it('reports a pause the listener asked for, including one from the system controls', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();

    player.pause();
    expect(events).toEqual(['load', 'play', 'pause']);
    expect(player.playing()).toBe(false);

    player.play();
    audio.pause(); // headphones unplugged, lock-screen button
    expect(events).toEqual(['load', 'play', 'pause', 'play', 'pause']);
    expect(player.playing()).toBe(false);
  });

  it('does not resume by itself when a paused book is moved to another track', () => {
    const { audio, player } = setup();
    audio.finishLoading();

    player.seek(300);
    audio.finishLoading();

    expect(audio.playCalls).toBe(0);
    expect(player.playing()).toBe(false);
  });

  it('keeps playing across a seek to another track', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();

    player.seek(300);
    expect(events).toEqual(['load', 'play']);
    audio.finishLoading();

    expect(audio.playCalls).toBe(2);
    expect(audio.currentTime).toBe(200);
    expect(player.playing()).toBe(true);
  });

  it('starts playing once a track that was still loading is ready', () => {
    const { audio, events, player } = setup();

    player.play(); // pressed before the first track has loaded
    expect(audio.playCalls).toBe(0);

    audio.finishLoading();
    expect(audio.playCalls).toBe(1);
    expect(events).toEqual(['load', 'play']);
  });

  it('keeps the playback speed on every track', () => {
    const { audio, player } = setup();
    audio.finishLoading();
    player.rate(1.5);
    expect(audio.playbackRate).toBe(1.5);

    player.play();
    audio.runOut();
    audio.finishLoading();

    expect(audio.playbackRate).toBe(1.5);
  });

  it('retries a track boundary failure once in place on the same element (issue #1903)', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();

    audio.failNextLoad = true;
    audio.runOut();
    audio.finishLoading(); // 1st attempt fails -> retried in place

    expect(audio.loads).toEqual(['/tracks/1', '/tracks/2', '/tracks/2']);
    expect(audio.paused).toBe(false);
    expect(player.playing()).toBe(true);
    expect(events).toEqual(['load', 'play']);

    audio.finishLoading(); // 2nd attempt succeeds
    expect(player.trackIndex()).toBe(1);
    expect(player.playing()).toBe(true);
    expect(events).toEqual(['load', 'play']);
  });

  it('reports a track that cannot be loaded after the in-place retry and stops', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();

    audio.failNextLoads = 2;
    audio.runOut();
    audio.finishLoading(); // initial switch fails -> retried once
    audio.finishLoading(); // retry fails too -> reported

    expect(audio.loads).toEqual(['/tracks/1', '/tracks/2', '/tracks/2']);
    expect(events).toEqual(['load', 'play', 'loaderror', 'pause']);
    expect(player.playing()).toBe(false);
  });

  it('ignores a stale play() rejection from a failed track load after in-place retry', async () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();

    audio.deferNextPlayRejection = true;
    audio.failNextLoad = true;
    audio.runOut();
    const rejectFirstPlay = audio.nextPlayRejecter!;

    // First attempt errors and triggers an in-place retry on a new generation.
    audio.finishLoading();
    audio.finishLoading();

    // The earlier load's play() promise settles with NotSupportedError afterward.
    rejectFirstPlay(new Error('NotSupportedError'));
    await Promise.resolve();

    expect(player.playing()).toBe(true);
    expect(events).toEqual(['load', 'play']);
  });

  it('asks again for a stream that died mid-track, on the same element and at the same place', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.seek(150);
    audio.finishLoading();
    player.play();
    audio.currentTime = 73.5; // played on in track 2

    audio.failStream();

    // Requested anew at once, from inside the error event: no timer, no new
    // element, and nothing for the reader to report.
    expect(audio.loads).toEqual(['/tracks/1', '/tracks/2', '/tracks/2']);
    expect(player.seek()).toBe(173.5);
    expect(player.playing()).toBe(true);
    expect(events).toEqual(['load', 'play']);

    audio.finishLoading();
    expect(audio.currentTime).toBe(73.5);
    expect(audio.playCalls).toBe(2);
    expect(events).toEqual(['load', 'play']);

    // A later break, after the stream was back, is picked up again.
    audio.currentTime = 80;
    audio.failStream();
    audio.finishLoading();
    expect(audio.currentTime).toBe(80);
    expect(events).toEqual(['load', 'play']);
  });

  it('does not start a paused book when its stream is asked for again', () => {
    const { audio, player } = setup();
    audio.finishLoading();
    audio.currentTime = 30;

    audio.failStream();
    audio.finishLoading();

    expect(audio.currentTime).toBe(30);
    expect(audio.playCalls).toBe(0);
    expect(player.playing()).toBe(false);
  });

  it('reports a stream that fails again when asked for anew', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();
    audio.currentTime = 12;

    audio.failNextLoad = true;
    audio.failStream();
    audio.finishLoading();

    expect(audio.loads).toEqual(['/tracks/1', '/tracks/1']);
    expect(events).toEqual(['load', 'play', 'loaderror', 'pause']);
    expect(player.playing()).toBe(false);
  });

  it('reports a spot that fails every time instead of asking again forever', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();
    audio.currentTime = 40;

    audio.failStream();
    audio.finishLoading();
    expect(events).toEqual(['load', 'play']);

    audio.currentTime = 40.2; // fails again before getting anywhere
    audio.failStream();

    expect(audio.loads).toEqual(['/tracks/1', '/tracks/1']);
    expect(events).toEqual(['load', 'play', 'loaderror', 'pause']);
    expect(player.playing()).toBe(false);
  });

  it('reports a book that never loaded instead of asking again', () => {
    const { audio, events } = setup();
    audio.failStream();

    expect(audio.loads).toEqual(['/tracks/1']);
    expect(events).toEqual(['loaderror']);
  });

  it("takes a single file's length from the file", () => {
    const { audio, events, player } = setup([0]);
    expect(player.duration()).toBe(0);

    audio.duration = 3725.4;
    audio.finishLoading();

    expect(events).toEqual(['load']);
    expect(player.duration()).toBe(3725.4);
    player.seek(3000);
    expect(audio.currentTime).toBe(3000);
    expect(player.seek()).toBe(3000);
  });

  it('goes quiet after unload', () => {
    const { audio, events, player } = setup();
    audio.finishLoading();
    player.play();

    player.unload();
    audio.runOut();
    audio.finishLoading();

    expect(events).toEqual(['load', 'play']);
    expect(audio.src).toBe('');
  });

  it('reports a load error for a book with no tracks', async () => {
    const { events } = setup([]);
    await Promise.resolve();
    expect(events).toEqual(['loaderror']);
  });
});

describe('TrackPlaylistPlayer start position (issue #1391)', () => {
  function build(startAt: number) {
    const audio = new FakeAudio();
    const player = new TrackPlaylistPlayer(
      [100, 250.5, 4].map((duration, index) => ({ url: `/tracks/${index + 1}`, duration })),
      { onload: () => {}, onloaderror: () => {}, onplay: () => {}, onpause: () => {}, onend: () => {} },
      () => audio as unknown as HTMLAudioElement,
      startAt,
    );
    return { audio, player };
  }

  it('requests only the track holding the start position', () => {
    const { audio, player } = build(120);
    expect(audio.loads).toEqual(['/tracks/2']);
    audio.finishLoading();
    expect(audio.currentTime).toBeCloseTo(20);
    expect(player.seek()).toBeCloseTo(120);
  });

  it('starts at track 1 by default', () => {
    const { audio } = build(0);
    expect(audio.loads).toEqual(['/tracks/1']);
  });

  it('clamps a start past the end to the last track', () => {
    const { audio } = build(99999);
    expect(audio.loads).toEqual(['/tracks/3']);
  });
});
