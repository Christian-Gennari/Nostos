import { signal } from '@angular/core';

import { SyncMapCueDto } from '../../core/dtos/sync-map.dtos';
import { PdfPageContent } from './pdf-read-aloud';
import {
  PdfPageText,
  PageRect,
  buildPdfPageText,
  rectsForPdfSpan,
} from './pdf-read-aloud-text';
import { ReadAlongPresentResult, ReadAlongSyncAdapter } from '../read-along/read-along-sync.types';

/**
 * Host contract between {@link PdfReadAlongSync} and {@link PdfReader}.
 * Kept narrow so cue resolution, rectangle highlighting, and page turns can be
 * tested with plain page data.
 */
export interface PdfReadAlongSyncHost {
  pageCount(): number;
  currentPage(): number;
  /** Loads the pdf.js text layer content for a 1-based physical page. */
  loadPage(pageNumber: number): Promise<PdfPageContent | null>;
  goToPage(pageNumber: number): void;
  showMark(pageNumber: number, rects: PageRect[]): void;
  clearMark(): void;
}

export interface PresentPdfCueOptions {
  /** Re-apply visibility checks and page turns even if the same cue is already marked. */
  force?: boolean;
}

export interface PdfCueSpan {
  /** Offset in buildPdfPageText's page text. */
  start: number;
  length: number;
}

/** Zero-based physical page index of a PDF sync cue. */
export function pdfCuePageIndex(cue: SyncMapCueDto): number {
  const index = cue.pageIndex ?? cue.spineIndex ?? 0;
  return Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0;
}

/** One-based physical page number of a PDF sync cue. */
export function pdfCuePageNumber(cue: SyncMapCueDto): number {
  return pdfCuePageIndex(cue) + 1;
}

/** Stable deduplication key for PDF cue highlights. */
export function pdfSyncCueKey(cue: SyncMapCueDto): string {
  return `${pdfCuePageIndex(cue)}:${cue.normalizedOffset ?? cue.startOffset}:${cue.endOffset}:${cue.startMs}`;
}

interface NormalizedText {
  text: string;
  /** Maps each normalized character to its raw index in the source text. */
  rawIndex: number[];
}

/** Collapse whitespace to single spaces while retaining raw offset mapping. */
function normalizeWithMap(input: string): NormalizedText {
  let text = '';
  const rawIndex: number[] = [];
  let pendingSpace = false;

  for (let index = 0; index < input.length; index++) {
    const ch = input[index];
    if (/\s/u.test(ch)) {
      if (text.length > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      text += ' ';
      rawIndex.push(index);
      pendingSpace = false;
    }
    text += ch;
    rawIndex.push(index);
  }

  return { text, rawIndex };
}

interface AnchorMatch {
  rawStart: number;
  rawEnd: number;
}

function findAnchor(pageText: string, anchorText: string): AnchorMatch | null {
  const page = normalizeWithMap(pageText);
  const anchor = normalizeWithMap(anchorText);
  if (!page.text || !anchor.text) return null;

  let index = page.text.indexOf(anchor.text);
  if (index < 0) {
    index = page.text.toLocaleLowerCase().indexOf(anchor.text.toLocaleLowerCase());
  }
  if (index < 0) {
    // Extraction engines occasionally drop a trailing mark or differ over a
    // hyphen; fall back to the leading words when they are distinctive enough.
    const words = anchor.text.split(' ');
    if (words.length >= 4) {
      for (let count = words.length - 1; count >= 3; count--) {
        const prefix = words.slice(0, count).join(' ');
        if (prefix.length < 12) continue;
        index = page.text.toLocaleLowerCase().indexOf(prefix.toLocaleLowerCase());
        if (index >= 0) {
          return {
            rawStart: page.rawIndex[index],
            rawEnd: page.rawIndex[Math.min(page.rawIndex.length - 1, index + prefix.length - 1)] + 1,
          };
        }
      }
    }
    return null;
  }

  const endIndex = Math.min(page.rawIndex.length - 1, index + anchor.text.length - 1);
  return {
    rawStart: page.rawIndex[index],
    rawEnd: page.rawIndex[endIndex] + 1,
  };
}

/**
 * Resolve a PDF sync cue to an exact span in the local pdf.js page text.
 *
 * The backend anchors cues by `(pageIndex, normalizedOffset, anchorText)`.
 * A normalized offset is accepted when it agrees with the anchor text; when
 * the PDF text layers differ slightly, the anchor text locates the sentence in
 * the local page text instead.
 */
export function resolvePdfCueSpan(
  pageText: PdfPageText,
  cue: SyncMapCueDto,
): PdfCueSpan | null {
  const rawText = pageText.text;
  if (!rawText) return null;

  const anchorText = cue.anchorText?.trim() ?? '';
  const offset = cue.normalizedOffset ?? cue.startOffset;
  const rawLength = cue.endOffset - cue.startOffset;
  const fallbackLength = Math.max(1, Math.min(rawLength > 0 ? rawLength : anchorText.length, rawText.length));
  const offsetStart = Math.floor(offset);
  const offsetValid =
    Number.isFinite(offsetStart) &&
    offsetStart >= 0 &&
    offsetStart < rawText.length;

  if (offsetValid) {
    const length = Math.max(1, Math.min(fallbackLength, rawText.length - offsetStart));
    if (!anchorText) {
      return { start: offsetStart, length };
    }

    const slice = rawText.slice(offsetStart, offsetStart + length);
    const normalizedSlice = normalizeWithMap(slice).text;
    const normalizedAnchor = normalizeWithMap(anchorText).text;
    if (
      normalizedSlice === normalizedAnchor ||
      normalizedSlice.toLocaleLowerCase() === normalizedAnchor.toLocaleLowerCase()
    ) {
      return { start: offsetStart, length };
    }

    // Offsets can drift by one when line breaks differ; accept a nearby span
    // when the same sentence still ends at the local offset.
    const later = findAnchor(rawText, anchorText);
    if (later && Math.abs(later.rawStart - offsetStart) <= 4) {
      return { start: later.rawStart, length: later.rawEnd - later.rawStart };
    }
  }

  if (anchorText) {
    const found = findAnchor(rawText, anchorText);
    if (found && found.rawEnd > found.rawStart) {
      return { start: found.rawStart, length: found.rawEnd - found.rawStart };
    }
    return null;
  }

  return null;
}

const KEEP_PAGES = 12;

/**
 * Drives live sentence highlighting and automatic page turns for a dense
 * audiobook-to-PDF sync map. Reuses the same `PdfReadAloud` rectangle painter
 * and page-text extraction contract as read-aloud.
 */
export class PdfReadAlongSync implements ReadAlongSyncAdapter {
  private readonly moved = signal(0);
  readonly userMoved = this.moved.asReadonly();

  private running = false;
  private lastPresentedKey: string | null = null;
  private lastFollowPage = true;
  private lastResult: ReadAlongPresentResult = 'cleared';
  private presenting = false;
  private pending: { cue: SyncMapCueDto | null; followPage: boolean; force: boolean } | null = null;
  private readonly pages = new Map<number, Promise<PdfPageText | null>>();

  constructor(private readonly host: PdfReadAlongSyncHost) {}

  get active(): boolean {
    return this.running;
  }

  /** Activate or deactivate live cue highlighting. Deactivating clears the mark. */
  setActive(active: boolean): void {
    if (this.running === active) return;
    this.running = active;
    if (!active) {
      this.lastPresentedKey = null;
      this.lastResult = 'cleared';
      this.pending = null;
      this.pages.clear();
      this.host.clearMark();
    }
  }

  /** Stop live sync, remove the mark, and drop cached page text. */
  end(): void {
    this.running = false;
    this.lastPresentedKey = null;
    this.lastResult = 'cleared';
    this.pending = null;
    this.pages.clear();
    this.host.clearMark();
  }

  /** Called by the PDF reader when a relocation occurred that read-along did not ask for. */
  notifyUserMoved(): void {
    if (this.running) {
      this.moved.update((count) => count + 1);
    }
  }

  /** Find the first sync cue on the currently visible PDF page. */
  cueAtVisiblePage(cues: readonly SyncMapCueDto[]): SyncMapCueDto | null {
    if (cues.length === 0) return null;
    const pageNumber = this.host.currentPage();
    return cues.find((cue) => pdfCuePageNumber(cue) === pageNumber) ?? null;
  }

  /**
   * Highlight `cue` on its PDF page and, when `followPage` is true, turn to
   * that page. Calls arriving while a page text load is in flight coalesce to
   * the latest cue so scrubbing never paints stale highlights.
   */
  async presentCue(
    cue: SyncMapCueDto | null,
    followPage: boolean,
    options: PresentPdfCueOptions = {},
  ): Promise<ReadAlongPresentResult> {
    if (!this.running) return 'cleared';

    const force = !!options.force;
    const key = cue ? pdfSyncCueKey(cue) : null;
    if (!force && !this.presenting && key === this.lastPresentedKey && followPage === this.lastFollowPage) {
      return this.lastResult;
    }

    if (this.presenting) {
      this.pending = { cue, followPage, force: force || (this.pending?.force ?? false) };
      return this.lastResult;
    }

    this.presenting = true;
    try {
      let outcome = await this.applyCue(cue, followPage);
      while (this.pending && this.running) {
        const next = this.pending;
        this.pending = null;
        outcome = await this.applyCue(next.cue, next.followPage);
      }
      return outcome;
    } finally {
      this.presenting = false;
    }
  }

  private async applyCue(cue: SyncMapCueDto | null, followPage: boolean): Promise<ReadAlongPresentResult> {
    if (!this.running) return 'cleared';
    this.lastFollowPage = followPage;

    if (!cue) {
      this.lastPresentedKey = null;
      this.lastResult = 'cleared';
      this.host.clearMark();
      return 'cleared';
    }

    const key = pdfSyncCueKey(cue);
    const pageNumber = pdfCuePageNumber(cue);
    const pageCount = this.host.pageCount();
    if (pageNumber < 1 || (pageCount > 0 && pageNumber > pageCount)) {
      this.lastPresentedKey = key;
      this.lastResult = 'cleared';
      this.host.clearMark();
      return 'cleared';
    }

    if (!followPage && pageNumber !== this.host.currentPage()) {
      this.lastPresentedKey = key;
      this.lastResult = 'cleared';
      this.host.clearMark();
      return 'cleared';
    }

    // Turn the page first so the viewer starts rendering the text layer; the
    // bridge stores the mark and paints it when that layer is ready.
    if (followPage && pageNumber !== this.host.currentPage()) {
      this.host.goToPage(pageNumber);
    }

    const pageText = await this.loadPageText(pageNumber);
    if (!this.running) return 'cleared';

    if (!pageText) {
      this.lastPresentedKey = null;
      this.lastResult = 'failed';
      this.host.clearMark();
      return 'failed';
    }

    if (this.pending) {
      return this.lastResult;
    }

    const span = resolvePdfCueSpan(pageText, cue);
    if (!span) {
      this.lastPresentedKey = key;
      this.lastResult = 'cleared';
      this.host.clearMark();
      return 'cleared';
    }

    const rects = rectsForPdfSpan(pageText, span.start, span.length);
    if (rects.length === 0) {
      this.lastPresentedKey = key;
      this.lastResult = 'cleared';
      this.host.clearMark();
      return 'cleared';
    }

    this.host.showMark(pageNumber, rects);
    this.lastPresentedKey = key;
    const outcome: ReadAlongPresentResult =
      followPage || pageNumber === this.host.currentPage()
        ? 'presented-visible'
        : 'presented-off-screen';
    this.lastResult = outcome;
    return outcome;
  }

  private loadPageText(pageNumber: number): Promise<PdfPageText | null> {
    const cached = this.pages.get(pageNumber);
    if (cached) return cached;

    const pending: Promise<PdfPageText | null> = this.host
      .loadPage(pageNumber)
      .then((content) =>
        content ? buildPdfPageText(content.items, content.geometry) : null,
      )
      .catch(() => null)
      .then((text) => {
        if (!text) {
          if (this.pages.get(pageNumber) === pending) this.pages.delete(pageNumber);
        }
        return text;
      });

    this.pages.set(pageNumber, pending);
    while (this.pages.size > KEEP_PAGES) {
      const oldest = this.pages.keys().next().value as number;
      this.pages.delete(oldest);
    }
    return pending;
  }
}
