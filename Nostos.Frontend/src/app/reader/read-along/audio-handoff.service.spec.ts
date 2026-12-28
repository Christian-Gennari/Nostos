import { TestBed } from '@angular/core/testing';

import { Book } from '../../core/dtos/book.dtos';
import { AudioPlayer } from '../../core/media/track-playlist-player';
import { AudioHandoff, AudioHandoffService } from './audio-handoff.service';

const book = { id: 'audio-1', title: 'Dune' } as Book;

function makePlayer(): AudioPlayer {
  return {
    play: vi.fn(),
    pause: vi.fn(),
    playing: vi.fn(() => true),
    seek: vi.fn(() => 42),
    rate: vi.fn(),
    duration: vi.fn(() => 600),
    unload: vi.fn(),
  } as unknown as AudioPlayer;
}

function handoff(overrides: Partial<AudioHandoff> = {}): AudioHandoff {
  return {
    audioBookId: 'audio-1',
    player: makePlayer(),
    book,
    positionSeconds: 42,
    wasPlaying: true,
    rate: 1.25,
    ...overrides,
  };
}

describe('AudioHandoffService', () => {
  let service: AudioHandoffService;

  beforeEach(() => {
    vi.useFakeTimers();
    service = TestBed.inject(AudioHandoffService);
  });

  afterEach(() => {
    service.clear();
    vi.useRealTimers();
  });

  it('hands a live player to the matching screen once', () => {
    const offered = handoff();
    service.offer(offered);

    expect(service.claim('audio-1')).toBe(offered);
    expect(service.claim('audio-1')).toBeNull();
    expect(offered.player.unload).not.toHaveBeenCalled();
  });

  it('keeps a pending handoff when another book asks for it', () => {
    const offered = handoff();
    service.offer(offered);

    expect(service.claim('other-audio')).toBeNull();
    expect(service.claim('audio-1')).toBe(offered);
  });

  it('cleans up an unclaimed player after 15 seconds', () => {
    const offered = handoff();
    service.offer(offered);

    vi.advanceTimersByTime(AudioHandoffService.EXPIRATION_MS - 1);
    expect(offered.player.unload).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(offered.player.unload).toHaveBeenCalledTimes(1);
    expect(service.claim('audio-1')).toBeNull();
  });

  it('cancels expiration once claimed', () => {
    const offered = handoff();
    service.offer(offered);
    service.claim('audio-1');

    vi.advanceTimersByTime(AudioHandoffService.EXPIRATION_MS * 2);
    expect(offered.player.unload).not.toHaveBeenCalled();
  });

  it('replaces an older unclaimed handoff and cleans its player', () => {
    const first = handoff();
    const second = handoff({ positionSeconds: 90 });
    service.offer(first);
    service.offer(second);

    expect(first.player.unload).toHaveBeenCalledTimes(1);
    expect(service.claim('audio-1')).toBe(second);
  });
});
