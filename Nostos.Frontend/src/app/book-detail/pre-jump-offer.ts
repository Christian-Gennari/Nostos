import type { Book } from '../core/dtos/book.dtos';

/** How long a remembered pre-jump place stays offerable (matches the server). */
export const PRE_JUMP_LIFETIME_MS = 14 * 24 * 60 * 60 * 1000;

export interface PreJumpOffer {
  /** The saved percentage before the jump, clamped to 0..100. */
  percent: number;
}

/**
 * The restore offer for a book, or null when there is none or it has expired.
 * The server already hides expired values; this re-checks the 14-day lifetime
 * so a stale response or offline render cannot show an old banner.
 */
export function preJumpOfferOf(book: Book | null, now = Date.now()): PreJumpOffer | null {
  if (!book || book.preJumpPercent == null || !book.preJumpRecordedAt) return null;
  const recordedAt = Date.parse(book.preJumpRecordedAt);
  if (!Number.isFinite(recordedAt)) return null;
  if (now - recordedAt > PRE_JUMP_LIFETIME_MS) return null;
  const percent = Math.min(100, Math.max(0, Math.round(book.preJumpPercent)));
  return { percent };
}
