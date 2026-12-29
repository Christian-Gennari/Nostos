import { SyncMapCueDto } from '../../core/dtos/sync-map.dtos';

/**
 * Whether the EPUB viewport automatically tracks the spoken audiobook cue or
 * is detached while the reader browses freely.
 */
export type ReadAlongFollowState = 'following' | 'detached';

/**
 * Binary-search lookup for the active sentence cue at `audioMs`.
 *
 * Cues are ordered monotonically by `startMs`. Returns the cue containing
 * `audioMs`, or bridges tiny inter-sentence pauses up to `pauseToleranceMs`
 * so the highlight does not flicker off between consecutive sentences. Returns
 * `null` inside real gaps (e.g. intro credits, unaligned chapters, or silence
 * longer than `pauseToleranceMs`).
 */
export function lookupSyncCueAtMs(
  cues: readonly SyncMapCueDto[],
  audioMs: number,
  pauseToleranceMs = 750,
): SyncMapCueDto | null {
  if (cues.length === 0 || !Number.isFinite(audioMs) || audioMs < 0) {
    return null;
  }

  let lo = 0;
  let hi = cues.length - 1;
  let candidateIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].startMs <= audioMs) {
      candidateIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidateIdx >= 0) {
    const cue = cues[candidateIdx];
    if (audioMs <= cue.endMs) {
      return cue;
    }

    // Hold the just-finished cue across a short natural breath pause before
    // the next sentence starts, without lighting up across genuine gaps.
    const nextCue = candidateIdx + 1 < cues.length ? cues[candidateIdx + 1] : null;
    if (
      nextCue &&
      nextCue.startMs - cue.endMs <= pauseToleranceMs * 2 &&
      audioMs - cue.endMs <= pauseToleranceMs
    ) {
      return cue;
    }

    if (nextCue && nextCue.startMs - audioMs <= Math.min(250, pauseToleranceMs)) {
      return nextCue;
    }

    return null;
  }

  // Before the very first cue: only light up when practically entering it.
  if (cues[0].startMs - audioMs <= Math.min(250, pauseToleranceMs)) {
    return cues[0];
  }

  return null;
}

/**
 * Outcome of presenting a sync cue in the text reader.
 */
export type ReadAlongPresentResult =
  | 'presented-visible'
  | 'presented-off-screen'
  | 'cleared'
  | 'failed';

/**
 * Nearest cue to `audioMs`, even inside a long silence or unaligned gap.
 * Used when the reader explicitly returns to the audio position.
 */
export function lookupNearestSyncCueAtMs(
  cues: readonly SyncMapCueDto[],
  audioMs: number,
): SyncMapCueDto | null {
  if (cues.length === 0 || !Number.isFinite(audioMs)) {
    return null;
  }
  if (audioMs <= 0) {
    return cues[0];
  }

  let lo = 0;
  let hi = cues.length - 1;
  let candidateIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].startMs <= audioMs) {
      candidateIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const before = candidateIdx >= 0 ? cues[candidateIdx] : null;
  const after = candidateIdx + 1 < cues.length ? cues[candidateIdx + 1] : null;
  if (!before) return after;
  if (!after) return before;
  if (audioMs <= before.endMs) return before;
  return Math.abs(audioMs - before.endMs) <= Math.abs(after.startMs - audioMs) ? before : after;
}

/** Stable identity string for deduplicating cue highlights. */
export function syncCueKey(cue: SyncMapCueDto): string {
  return `${cue.spineIndex}:${cue.startOffset}:${cue.endOffset}:${cue.startMs}`;
}

/** Common surface implemented by the EPUB and PDF live read-along adapters. */
export interface ReadAlongSyncAdapter {
  readonly userMoved: () => number;
  setActive(active: boolean): void;
  end(): void;
  presentCue(
    cue: SyncMapCueDto | null,
    followPage: boolean,
    options?: { force?: boolean },
  ): Promise<ReadAlongPresentResult | void>;
  cueAtVisiblePage(cues: readonly SyncMapCueDto[]): SyncMapCueDto | null;
}
