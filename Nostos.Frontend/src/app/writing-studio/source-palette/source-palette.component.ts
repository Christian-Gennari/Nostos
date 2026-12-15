import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  ChangeDetectionStrategy,
} from '@angular/core';
import { LoadingIndicatorComponent } from '../../ui/loading-indicator/loading-indicator.component';
import { EmptyStateComponent } from '../../ui/empty-state/empty-state.component';
import { lockScrollWhile } from '../../ui/scroll-lock/scroll-lock.service';
import { PHONE_QUERY, isPhoneViewport } from '../../ui/breakpoints';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, catchError, debounceTime, map, of, switchMap } from 'rxjs';

import { WritingSourceDto } from '../../core/dtos/writing.dtos';
import { BooksService } from '../../core/services/books.service';
import { CloudAuthService } from '../../core/services/cloud-auth.service';
import { NotesService } from '../../core/services/notes.service';
import { IconButtonComponent } from '../../ui/icon-button/icon-button.component';
import { QuoteBlockComponent } from '../../ui/quote-block/quote-block.component';
import {
  PaletteChoice,
  PaletteInsertMode,
  PaletteSource,
  correctQuery,
  fromKeptSource,
  fromSearchHit,
  highlightSegments,
  insertModeLabel,
  queryWords,
  rankSources,
  readRecentSources,
  rememberRecentSource,
  resolveInsertMode,
  sourceByline,
  vocabularyOf,
} from './source-palette.helpers';

export interface PaletteAnchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const VISIBLE_ROWS = 6;
const SEARCH_LIMIT = 20;
const DESKTOP_WIDTH = 440;
/** The preview column beside the list, when the window is wide enough for both. */
const SIDE_PREVIEW_WIDTH = 300;
const MAX_HEIGHT = 420;
const MIN_HEIGHT = 220;
/** The floating dock and its margin, which the palette never covers. */
const DOCK_CLEARANCE = 104;
/** The caret moved to another line when the anchor moves more than this. */
const NEW_LINE_PX = 4;

/**
 * Where the active source is read in full (issue #1111): a column beside the
 * list when the window is wide enough for both, otherwise a strip under it
 * (the owner chose the column for desktop). The list itself never changes
 * shape as the highlight moves.
 */
export type PalettePreviewLayout = 'side' | 'strip';

interface PalettePlacement {
  mode: 'popover' | 'sheet';
  preview: PalettePreviewLayout;
  style: Record<string, string>;
}

/**
 * The `@` source palette (issue #1039): a small list at the caret that finds
 * quotes, notes and passages by what they say, who wrote them and which book
 * they are from. It is not a modal; the caret stays in the page, and the
 * editor forwards the keys the palette needs.
 */
@Component({
  selector: 'app-source-palette',
  standalone: true,
  imports: [IconButtonComponent, QuoteBlockComponent, LoadingIndicatorComponent, EmptyStateComponent],
  templateUrl: './source-palette.component.html',
  styleUrl: './source-palette.component.css',
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {
    '[class.is-open]': 'open()',
  },
})
export class SourcePaletteComponent {
  private readonly notes = inject(NotesService);
  private readonly books = inject(BooksService);
  private readonly host = inject(ElementRef<HTMLElement>);

  /** The text typed after `@`, or null while no query is open. */
  readonly query = input<string | null>(null);
  /** Where the `@` is on screen; the palette sits below it, or above near the bottom. */
  readonly anchor = input<PaletteAnchor | null>(null);
  /** Sources already kept with the writing, offered first for an empty query. */
  readonly keptSources = input<readonly WritingSourceDto[]>([]);

  readonly choose = output<PaletteChoice>();
  readonly browse = output<string>();

  readonly open = computed(() => this.query() !== null);
  readonly items = signal<PaletteSource[]>([]);
  readonly active = signal(0);
  readonly loading = signal(false);
  /** The query the shown results answer, after any spelling correction. */
  readonly answered = signal('');
  /** Which row's other insert options are showing (coarse pointers). */
  readonly moreFor = signal<string | null>(null);

  readonly words = computed(() => queryWords(this.answered()));
  readonly activeId = computed(() => {
    const index = this.active();
    return this.open() && this.items()[index] ? `source-option-${index}` : null;
  });
  readonly heading = computed(() => {
    const q = (this.query() ?? '').trim();
    if (!q) return this.items().length ? 'Kept in this document, and recent' : '';
    const corrected = this.answered();
    return corrected && corrected !== q.toLowerCase() && corrected !== q ? `Showing results for “${corrected}”` : '';
  });
  /** The source being read in the preview: the highlighted row. */
  readonly activeItem = computed(() => this.items()[this.active()] ?? null);
  /** What Enter and Shift+Enter do to the highlighted row, for the key hints. */
  readonly enterLabel = computed(() => insertModeLabel(this.activeItem(), 'quote'));
  readonly shiftEnterLabel = computed(() => insertModeLabel(this.activeItem(), 'note'));
  /**
   * Decided when the palette opens, and again only when the caret moves to
   * another line or the window changes; never because the results did.
   */
  readonly position = signal<PalettePlacement>(this.place(null));
  private placedFor: PaletteAnchor | null = null;

  private vocabulary: Set<string> | null = null;
  private vocabularyLoading = false;
  private readonly search$ = new Subject<string>();
  /** Enter pressed while results were still coming: the mode to pick with. */
  private pendingPick: PaletteInsertMode | null = null;
  /** The row the writer moved to while results were coming; kept when they land. */
  private chosenId: string | null = null;
  /** The query last sent to search: the same words again (a trailing space) are not asked twice. */
  private searched = '';
  private pointer: { x: number; y: number } | null = null;
  /** Recents belong to the signed-in account; self-hosted is one 'local' reader. */
  private recentScope = 'local';

  constructor() {
    // The palette is a sheet on a phone; there it holds the page still.
    lockScrollWhile(() => this.open(), PHONE_QUERY);
    const destroyRef = inject(DestroyRef);

    inject(CloudAuthService)
      .sessionChanges$.pipe(takeUntilDestroyed(destroyRef))
      .subscribe((session) => (this.recentScope = session.accountId ?? 'signed-out'));

    this.search$
      .pipe(
        debounceTime(120),
        switchMap((raw) =>
          raw === ''
            ? of({ raw, query: raw, hits: [] })
            : this.notes.search(raw, SEARCH_LIMIT, { includeContext: true }).pipe(
                switchMap((hits) => {
                  if (hits.length > 0 || !this.vocabulary) return of({ raw, query: raw, hits });
                  // Nothing matched as typed: try the nearest author or title
                  // spelling ("schopenhaur" -> "schopenhauer") before giving up.
                  const corrected = correctQuery(raw, this.vocabulary);
                  return corrected === raw
                    ? of({ raw, query: raw, hits })
                    : this.notes
                        .search(corrected, SEARCH_LIMIT, { includeContext: true })
                        .pipe(map((h) => ({ raw, query: corrected, hits: h })));
                }),
                catchError(() => of({ raw, query: raw, hits: [] })),
              ),
        ),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe(({ raw, query, hits }) => {
        // An answer to a query no longer on the page (typed on past, or
        // deleted back to a bare @) is dropped, never shown.
        if (raw === '' || (this.query() ?? '').trim() !== raw) return;
        const kept = new Set(this.keptSources().map((s) => s.id));
        this.answered.set(query);
        this.setItems(rankSources(hits.map((h) => fromSearchHit(h, kept)), queryWords(query)));
        this.loading.set(false);
        const pending = this.pendingPick;
        this.pendingPick = null;
        // Enter pressed while searching picks the row highlighted now, which
        // is the row the writer moved to if it is still there, else the first.
        const target = this.items()[this.active()];
        if (pending && target) this.pick(target, pending);
      });

    effect(() => {
      const anchor = this.anchor();
      const open = this.open();
      untracked(() => {
        if (!open) {
          this.placedFor = null;
          return;
        }
        const placed = this.placedFor;
        const moved =
          !placed ||
          !anchor ||
          Math.abs(anchor.top - placed.top) > NEW_LINE_PX ||
          Math.abs(anchor.bottom - placed.bottom) > NEW_LINE_PX;
        if (!moved) return;
        this.placedFor = anchor;
        this.position.set(this.place(anchor));
      });
    });

    if (typeof window !== 'undefined') {
      const replace = () => {
        if (this.open()) this.position.set(this.place(this.anchor()));
      };
      window.addEventListener('resize', replace);
      window.visualViewport?.addEventListener('resize', replace);
      destroyRef.onDestroy(() => {
        window.removeEventListener('resize', replace);
        window.visualViewport?.removeEventListener('resize', replace);
      });
    }

    effect(() => {
      const query = this.query();
      if (query === null) {
        this.items.set([]);
        this.moreFor.set(null);
        this.loading.set(false);
        this.pendingPick = null;
        this.chosenId = null;
        this.searched = '';
        this.search$.next('');
        return;
      }
      untracked(() => {
        this.ensureVocabulary();
        const trimmed = query.trim();
        if (!trimmed) {
          // Cancels any search still in flight for a longer query.
          this.searched = '';
          this.chosenId = null;
          this.search$.next('');
          this.answered.set('');
          this.loading.set(false);
          this.setItems(this.emptyQueryItems());
          return;
        }
        // The same words with a space after them are the same question: the
        // list on screen already answers it and must not be redrawn.
        if (trimmed === this.searched) return;
        this.searched = trimmed;
        this.loading.set(true);
        this.search$.next(trimmed);
      });
    });
  }

  /**
   * Keys the editor forwards while a query is open. True consumes the key.
   * Enter quotes, Shift+Enter inserts as a note, Ctrl/Cmd+Enter as a reference.
   */
  handleKey(event: KeyboardEvent): boolean {
    if (!this.open()) return false;
    const count = this.items().length;
    switch (event.key) {
      case 'ArrowDown':
        if (!count) return false;
        this.setActive((this.active() + 1) % count);
        return true;
      case 'ArrowUp':
        if (!count) return false;
        this.setActive((this.active() - 1 + count) % count);
        return true;
      case 'Enter': {
        const mode: PaletteInsertMode = event.shiftKey
          ? 'note'
          : event.metaKey || event.ctrlKey
            ? 'reference'
            : 'quote';
        // The list on screen may answer an earlier query: wait for this one.
        if (this.loading()) {
          this.pendingPick = mode;
          return true;
        }
        const item = this.items()[this.active()];
        if (!item) return false;
        this.pick(item, mode);
        return true;
      }
      default:
        return false;
    }
  }

  pick(item: PaletteSource, mode: PaletteInsertMode = 'quote'): void {
    const effective = resolveInsertMode(item, mode);
    this.moreFor.set(null);
    this.choose.emit({ source: item, mode: effective });
  }

  /** Records a source as recently used, for this account. */
  remember(source: PaletteSource): void {
    rememberRecentSource(source, this.recentScope);
  }

  browseReference(): void {
    this.browse.emit((this.query() ?? '').trim());
  }

  /** ⋯ on a row: read it in the preview, where its other insert options are, without inserting it. */
  toggleMore(item: PaletteSource, event: Event): void {
    event.stopPropagation();
    const index = this.items().findIndex((candidate) => candidate.id === item.id);
    if (index >= 0) this.setActive(index);
    this.moreFor.update((id) => (id === item.id ? null : item.id));
  }

  /** The pointer highlights a row only when it really moved, not when the list moved under it. */
  pointerOver(index: number, event: MouseEvent): void {
    const last = this.pointer;
    this.pointer = { x: event.clientX, y: event.clientY };
    if (last && last.x === event.clientX && last.y === event.clientY) return;
    this.active.set(index);
    this.chosenId = this.items()[index]?.id ?? null;
  }

  setActive(index: number): void {
    this.chosenId = this.items()[index]?.id ?? null;
    this.active.set(index);
    queueMicrotask(() =>
      this.host.nativeElement
        .querySelector(`#source-option-${index}`)
        ?.scrollIntoView?.({ block: 'nearest' }),
    );
  }

  byline(item: PaletteSource): string {
    return sourceByline(item);
  }

  segments(text: string) {
    return highlightSegments(text, this.words());
  }

  /**
   * New rows replace the list. The highlight stays on the row the writer
   * moved to when it is still there, so Enter inserts what was highlighted;
   * otherwise it starts at the top.
   */
  private setItems(items: PaletteSource[]): void {
    const keep = this.chosenId ? items.findIndex((item) => item.id === this.chosenId) : -1;
    this.items.set(items);
    this.active.set(keep >= 0 ? keep : 0);
    if (keep < 0) this.chosenId = null;
    this.moreFor.set(null);
  }

  private emptyQueryItems(): PaletteSource[] {
    const kept = this.keptSources().map(fromKeptSource);
    const keptIds = new Set(kept.map((s) => s.id));
    const recent = readRecentSources(this.recentScope).filter((s) => !keptIds.has(s.id));
    return [...kept, ...recent].slice(0, VISIBLE_ROWS * 2);
  }

  /** Author and title words, loaded once, for spelling correction. */
  private ensureVocabulary(): void {
    if (this.vocabulary || this.vocabularyLoading) return;
    this.vocabularyLoading = true;
    // The most recent 500 books: enough to correct the authors a writer is
    // working with without paging the whole library on every Studio visit.
    this.books.list({ page: 1, pageSize: 500 }).subscribe({
      next: (page) => {
        this.vocabulary = vocabularyOf(page.items.flatMap((b) => [b.title, b.author]));
        this.vocabularyLoading = false;
      },
      // A failed load is tried again on the next query.
      error: () => (this.vocabularyLoading = false),
    });
  }

  /**
   * Below the `@` when it fits, above it near the bottom of the window. On a
   * narrow screen it is a sheet just above the soft keyboard. The palette gets
   * a fixed height for as long as it is open, so loading, empty and result
   * states share one frame and an above-the-caret palette's top edge stays put.
   */
  private place(anchor: PaletteAnchor | null): PalettePlacement {
    const vw = typeof window === 'undefined' ? 1280 : window.innerWidth;
    const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
    if (isPhoneViewport()) {
      const vv = typeof window === 'undefined' ? null : window.visualViewport;
      const keyboard = vv ? Math.max(0, vh - vv.height - vv.offsetTop) : 0;
      const room = vh - keyboard - 16 - 64;
      return {
        mode: 'sheet',
        preview: 'strip',
        style: { bottom: `${keyboard + 8}px`, height: `${Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, room, vh * 0.55))}px` },
      };
    }
    const preview: PalettePreviewLayout = vw >= DESKTOP_WIDTH + SIDE_PREVIEW_WIDTH + 48 ? 'side' : 'strip';
    const width = preview === 'side' ? DESKTOP_WIDTH + SIDE_PREVIEW_WIDTH : DESKTOP_WIDTH;
    if (!anchor) {
      return {
        mode: 'popover',
        preview,
        style: { top: '25dvh', left: `${Math.max(16, (vw - width) / 2)}px`, height: `${MAX_HEIGHT}px` },
      };
    }
    const left = Math.min(Math.max(12, anchor.left - 8), vw - width - 12);
    // Room below the `@` stops short of the floating dock; above, of the header.
    const below = vh - anchor.bottom - DOCK_CLEARANCE;
    const above = anchor.top - 24;
    if (below >= Math.min(MAX_HEIGHT, 260) || below >= above) {
      return {
        mode: 'popover',
        preview,
        style: { top: `${anchor.bottom + 6}px`, left: `${left}px`, height: `${Math.max(160, Math.min(MAX_HEIGHT, below))}px` },
      };
    }
    return {
      mode: 'popover',
      preview,
      style: { bottom: `${vh - anchor.top + 6}px`, left: `${left}px`, height: `${Math.min(MAX_HEIGHT, above)}px` },
    };
  }
}
