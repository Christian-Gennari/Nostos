import { signal } from '@angular/core';

import { SyncMapCueDto } from '../../core/dtos/sync-map.dtos';
import {
  EpubSpineSource,
  normalizeEpubHrefForComparison,
  rangeForNormalizedResourceSpan,
  resolveGroundedEpubResourceHref,
} from './epub-grounded-source';
import { ReadAloudEpubContent } from './epub-read-aloud';
import { firstVisibleEpubText } from './epub-visible-excerpt';
import { syncCueKey } from '../read-along/read-along-sync.types';

/**
 * Host contract between {@link EpubReadAlongSync} and {@link EpubReaderComponent}.
 * Kept as a narrow interface so cue rendering, auto page turns, and visible-cue
 * resolution can be unit-tested against plain DOM documents.
 */
export interface EpubReadAlongSyncHost {
  renderedContents(): ReadAloudEpubContent[];
  readingViewRect(): DOMRect | null;
  spineItems(): readonly EpubSpineSource[];
  displaySection(index: number): Promise<boolean>;
  displayHref(href: string): Promise<boolean>;
  displayCfi(cfi: string): Promise<void>;
  isRangeVisible(range: Range, content: ReadAloudEpubContent): boolean | null;
  showMark(cfi: string): void;
  clearMark(): void;
}

export interface PresentCueOptions {
  /** Re-apply visibility checks and page turns even if the same cue is already marked. */
  force?: boolean;
}

/**
 * Drives live EPUB sentence highlighting and automatic page turns for a dense
 * audiobook-to-EPUB sync map.
 *
 * Uses the exact same normalized resource offset model as grounded sources and
 * paints via the zero-DOM-mutation CSS Custom Highlight API (`EpubTextMarks`),
 * so user highlights, selections, CFIs, and typography reflows are never
 * disturbed.
 */
export class EpubReadAlongSync {
  private readonly moved = signal(0);
  readonly userMoved = this.moved.asReadonly();

  private running = false;
  private lastPresentedKey: string | null = null;
  private lastFollowPage = true;
  private presenting = false;
  private pending: { cue: SyncMapCueDto | null; followPage: boolean; force: boolean } | null = null;

  constructor(private readonly host: EpubReadAlongSyncHost) {}

  get active(): boolean {
    return this.running;
  }

  /** Activate or deactivate live cue highlighting. Deactivating clears any painted mark. */
  setActive(active: boolean): void {
    if (this.running === active) return;
    this.running = active;
    if (!active) {
      this.lastPresentedKey = null;
      this.pending = null;
      this.host.clearMark();
    }
  }

  /** Stop live sync and remove any active sentence mark. */
  end(): void {
    this.running = false;
    this.lastPresentedKey = null;
    this.pending = null;
    this.host.clearMark();
  }

  /** Called by the EPUB reader when a relocation occurred that read-along did not ask for. */
  notifyUserMoved(): void {
    if (this.running) {
      this.moved.update((count) => count + 1);
    }
  }

  /**
   * Highlight `cue` and, when `followPage` is true, turn the EPUB section/page
   * so the sentence is in view. Calls arriving while a section/page turn is in
   * flight coalesce to the latest cue so rapid scrubbing never queues stale turns.
   */
  async presentCue(
    cue: SyncMapCueDto | null,
    followPage: boolean,
    options: PresentCueOptions = {},
  ): Promise<void> {
    if (!this.running) return;

    const force = !!options.force;
    const key = cue ? syncCueKey(cue) : null;
    if (!force && !this.presenting && key === this.lastPresentedKey && followPage === this.lastFollowPage) {
      return;
    }

    if (this.presenting) {
      this.pending = { cue, followPage, force: force || (this.pending?.force ?? false) };
      return;
    }

    this.presenting = true;
    try {
      await this.applyCue(cue, followPage);
      while (this.pending && this.running) {
        const next = this.pending;
        this.pending = null;
        await this.applyCue(next.cue, next.followPage);
      }
    } finally {
      this.presenting = false;
    }
  }

  /**
   * Find the sync cue that corresponds to the first visible reading text on the
   * currently displayed EPUB page, enabling instant "Play from here" in detached mode.
   */
  cueAtVisiblePage(cues: readonly SyncMapCueDto[]): SyncMapCueDto | null {
    if (cues.length === 0) return null;

    const start = firstVisibleEpubText(this.host.renderedContents(), this.host.readingViewRect());
    const content =
      (start?.content as ReadAloudEpubContent | undefined) ?? this.host.renderedContents()[0];
    if (!content?.document) return null;

    const sectionIndex = typeof content.sectionIndex === 'number' ? content.sectionIndex : null;
    if (sectionIndex === null) return null;

    const sectionCues = cues.filter((cue) => cue.spineIndex === sectionIndex);
    if (sectionCues.length === 0) return null;

    if (!start) {
      return sectionCues[0];
    }

    let lo = 0;
    let hi = sectionCues.length;

    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const cue = sectionCues[mid];
      const length = Math.max(1, cue.endOffset - cue.startOffset);
      const range = rangeForNormalizedResourceSpan(content.document, cue.startOffset, length);
      let side = 0;
      try {
        side = range ? range.comparePoint(start.node, start.offset) : 0;
      } catch {
        side = 0;
      }
      if (side > 0) lo = mid + 1;
      else hi = mid;
    }

    return sectionCues[Math.min(lo, sectionCues.length - 1)] ?? null;
  }

  private async applyCue(cue: SyncMapCueDto | null, followPage: boolean): Promise<void> {
    if (!this.running) return;

    this.lastFollowPage = followPage;

    if (!cue) {
      this.lastPresentedKey = null;
      this.host.clearMark();
      return;
    }

    const key = syncCueKey(cue);
    const spineItems = this.host.spineItems();
    const resolvedHref = resolveGroundedEpubResourceHref(
      cue.resourceHref,
      cue.spineIndex,
      spineItems,
    );

    let content = this.findRenderedSection(cue.spineIndex, resolvedHref ?? cue.resourceHref);

    if (!content) {
      if (!followPage) {
        this.lastPresentedKey = key;
        this.host.clearMark();
        return;
      }

      const turned = resolvedHref
        ? await this.host.displayHref(resolvedHref)
        : await this.host.displaySection(cue.spineIndex);

      if (!this.running) return;
      if (!turned) {
        this.lastPresentedKey = null;
        return;
      }

      content = this.findRenderedSection(cue.spineIndex, resolvedHref ?? cue.resourceHref);
      if (!content) {
        this.lastPresentedKey = null;
        return;
      }
    }

    try {
      const length = Math.max(1, cue.endOffset - cue.startOffset);
      const range = rangeForNormalizedResourceSpan(content.document, cue.startOffset, length);
      const cfi = range ? content.cfiFromRange(range) : null;

      if (!range || typeof cfi !== 'string' || cfi.length === 0) {
        this.lastPresentedKey = key;
        this.host.clearMark();
        return;
      }

      if (
        followPage &&
        !isOutOfFlow(range) &&
        this.host.isRangeVisible(startOf(range), content) === false
      ) {
        await this.host.displayCfi(cfi);
        if (!this.running) return;
      }

      this.host.showMark(cfi);
      this.lastPresentedKey = key;
    } catch (error) {
      console.warn('Could not highlight read-along sentence:', error);
    }
  }

  private findRenderedSection(
    spineIndex: number,
    href: string | null,
  ): ReadAloudEpubContent | null {
    const rendered = this.host.renderedContents().filter((item) => !!item?.document?.body);
    const byIndex = rendered.find((item) => item.sectionIndex === spineIndex);
    if (byIndex) return byIndex;

    if (!href) return null;
    const targetNorm = normalizeEpubHrefForComparison(href);
    if (!targetNorm) return null;

    const spineByHref = this.host.spineItems().find((item) => {
      const candidate = normalizeEpubHrefForComparison(item.href);
      return (
        candidate === targetNorm ||
        targetNorm.endsWith(`/${candidate}`) ||
        candidate.endsWith(`/${targetNorm}`)
      );
    });
    if (!spineByHref) return null;
    return rendered.find((item) => item.sectionIndex === spineByHref.index) ?? null;
  }
}

function isOutOfFlow(range: Range): boolean {
  const start = range.startContainer;
  const view = start.ownerDocument?.defaultView;
  if (!view) return false;

  let element = start.nodeType === 1 ? (start as Element) : start.parentElement;
  while (element && element !== element.ownerDocument.body) {
    const style = view.getComputedStyle(element);
    const float = style.getPropertyValue('float');
    if (float && float !== 'none') return true;
    if (style.position === 'absolute' || style.position === 'fixed') return true;
    element = element.parentElement;
  }
  return false;
}

function startOf(range: Range): Range {
  const start = range.cloneRange();
  const container = start.startContainer;
  const length = container.nodeType === 3 ? (container.textContent?.length ?? 0) : 0;
  if (start.startOffset < length) start.setEnd(container, start.startOffset + 1);
  else start.collapse(true);
  return start;
}
