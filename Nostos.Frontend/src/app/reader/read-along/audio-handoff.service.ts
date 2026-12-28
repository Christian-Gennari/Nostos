import { Injectable, OnDestroy } from '@angular/core';

import { Book } from '../../core/dtos/book.dtos';
import { AudioPlayer } from '../../core/media/track-playlist-player';

/** A live player passed between the ebook reader and the full audio player. */
export interface AudioHandoff {
  audioBookId: string;
  player: AudioPlayer;
  book: Book;
  positionSeconds: number;
  wasPlaying: boolean;
  rate: number;
}

/**
 * Moves a live {@link AudioPlayer} across route navigation without pausing or
 * creating a new element, so switching between the ebook reader and the full
 * audio player keeps sound continuous. A handoff that is never claimed within
 * its short lifetime is cleaned up automatically.
 */
@Injectable({ providedIn: 'root' })
export class AudioHandoffService implements OnDestroy {
  static readonly EXPIRATION_MS = 15_000;

  private pending: AudioHandoff | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Offer a live player for the next screen to claim. */
  offer(handoff: AudioHandoff): void {
    this.expire();
    this.pending = handoff;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.expire();
    }, AudioHandoffService.EXPIRATION_MS);
  }

  /** Claim the pending handoff for `audioBookId`, or null when none matches. */
  claim(audioBookId: string): AudioHandoff | null {
    if (!this.pending || this.pending.audioBookId !== audioBookId) return null;
    const handoff = this.pending;
    this.clearTimer();
    this.pending = null;
    return handoff;
  }

  /** Drop any pending handoff without touching its player (used on teardown/tests). */
  clear(): void {
    this.clearTimer();
    this.pending = null;
  }

  ngOnDestroy(): void {
    this.expire();
  }

  private expire(): void {
    this.clearTimer();
    const handoff = this.pending;
    this.pending = null;
    if (!handoff) return;
    try {
      handoff.player.unload();
    } catch {
      // A player that is already unloaded must not break cleanup.
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
