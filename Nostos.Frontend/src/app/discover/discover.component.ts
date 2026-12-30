import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnDestroy,
  OnInit,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { Subscription, expand, finalize, takeWhile, timer, switchMap } from 'rxjs';
import { DiscoverPick, DiscoverResponse } from '../core/dtos/discover.dtos';
import { TO_READ_LABEL } from '../core/reading-status';
import { DiscoverService } from '../core/services/discover.service';
import { ReadingListService } from '../core/services/reading-list.service';
import { ToastService } from '../core/services/toast.service';
import { BookCoverComponent } from '../ui/book-cover/book-cover.component';
import { ButtonComponent } from '../ui/button/button.component';
import { ChipComponent } from '../ui/chip/chip.component';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { QuoteBlockComponent } from '../ui/quote-block/quote-block.component';
import { SettingsPopoverComponent } from '../ui/settings-popover/settings-popover.component';

/** Between two questions while the server is still reading or looking things up. */
const ASK_AGAIN_MS = 500;
/** A large library on a slow machine, and still an end to it. */
const MAX_QUESTIONS = 90;

const booksUnread = (response: DiscoverResponse): boolean =>
  response.progress.booksRead < response.progress.booksTotal;

const unfinished = (response: DiscoverResponse): boolean =>
  booksUnread(response) || response.progress.detailsPending;

/**
 * Discover: the books that the reader's own books and notes lead to, each with
 * the reason it is here. A row opens the book's own page, where it can be saved,
 * found or turned down, so this page holds nothing but books.
 */
@Component({
  selector: 'app-discover',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    BookCoverComponent,
    ButtonComponent,
    ChipComponent,
    EmptyStateComponent,
    LoadingIndicatorComponent,
    NostosIconComponent,
    QuoteBlockComponent,
    SettingsPopoverComponent,
  ],
  templateUrl: './discover.component.html',
  styleUrl: './discover.component.css',
  host: { '(scroll)': 'rememberScroll()' },
})
export class DiscoverComponent implements OnInit, OnDestroy {
  private readonly discover = inject(DiscoverService);
  private readonly readingList = inject(ReadingListService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  readonly panelButton = viewChild<string, ElementRef<HTMLElement>>('panelTrigger', {
    read: ElementRef,
  });

  protected readonly toReadLabel = TO_READ_LABEL;

  readonly seed = signal(0);
  readonly response = signal<DiscoverResponse | null>(null);
  readonly loadFailed = signal(false);
  /** Another set of books is on its way; the shown one stays until it is here. */
  readonly turning = signal(false);
  readonly panelOpen = signal(false);
  readonly saving = signal(false);

  /** Set while the first visit still reads the library: there is nothing to show yet. */
  readonly reading = signal<{ read: number; total: number } | null>(null);

  readonly spotlight = computed(() => this.response()?.spotlight ?? null);
  readonly sections = computed(() => this.response()?.sections ?? []);
  readonly collections = computed(() => this.response()?.collections ?? []);
  readonly dismissedCount = computed(() => this.response()?.preferences.dismissedCount ?? 0);
  readonly hasPicks = computed(() => !!this.spotlight() || this.sections().length > 0);
  readonly hasSettings = computed(() => this.collections().length > 0 || this.dismissedCount() > 0);

  readonly loadingLabel = computed(() => {
    const reading = this.reading();
    return reading
      ? `Reading your books for what they cite: ${reading.read} of ${reading.total}`
      : 'Looking through your library…';
  });

  protected readonly toReadCount = computed(() =>
    this.readingList.loaded() ? this.readingList.count() : 0,
  );

  /** Kept while scrolling: by the time the page is destroyed it has left the document. */
  private scrollTop = 0;
  private asking: Subscription | null = null;

  ngOnInit(): void {
    if (!this.readingList.loaded()) {
      this.readingList
        .load()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({ error: () => undefined });
    }

    const visit = this.discover.visit;
    if (visit) {
      this.seed.set(visit.seed);
      this.response.set(visit.response);
      afterNextRender(() => (this.host.scrollTop = visit.scrollTop), { injector: this.injector });
      if (unfinished(visit.response)) this.load();
    } else {
      this.load();
    }
  }

  ngOnDestroy(): void {
    const response = this.response();
    if (response) {
      this.discover.visit = {
        seed: this.seed(),
        response,
        scrollTop: this.scrollTop,
      };
    }
  }

  protected rememberScroll(): void {
    this.scrollTop = this.host.scrollTop;
  }

  load(): void {
    this.asking?.unsubscribe();
    this.loadFailed.set(false);
    const ask = () => this.discover.get(this.seed());
    this.asking = ask()
      .pipe(
        expand((response, asked) =>
          unfinished(response) && asked < MAX_QUESTIONS
            ? timer(ASK_AGAIN_MS).pipe(switchMap(ask))
            : [],
        ),
        takeWhile(unfinished, true),
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.turning.set(false)),
      )
      .subscribe({
        next: (response) => {
          // The strongest books are only known once every book has been read,
          // so nothing is shown that would move a moment later.
          if (booksUnread(response)) {
            const { booksRead: read, booksTotal: total } = response.progress;
            this.reading.set({ read, total });
            return;
          }
          this.reading.set(null);
          if (this.turning()) {
            this.turning.set(false);
            this.host.scrollTop = 0;
          }
          this.response.set(response);
        },
        error: () => {
          this.reading.set(null);
          if (this.response()) this.toast.error('Could not refresh the suggestions');
          else this.loadFailed.set(true);
        },
      });
  }

  showOthers(): void {
    this.seed.update((seed) => seed + 1);
    this.turning.set(true);
    this.load();
  }

  isLeftOut(collectionId: string): boolean {
    return this.response()?.preferences.excludedCollectionIds.includes(collectionId) ?? false;
  }

  toggleCollection(id: string): void {
    const response = this.response();
    if (!response || this.saving()) return;
    const current = response.preferences.excludedCollectionIds;
    this.save(
      this.discover.updatePreferences({
        excludedCollectionIds: current.includes(id)
          ? current.filter((entry) => entry !== id)
          : [...current, id],
      }),
    );
  }

  restoreAll(): void {
    if (!this.saving()) this.save(this.discover.reset());
  }

  bookLink(pick: DiscoverPick): { title: string; author: string } {
    return { title: pick.title, author: pick.author };
  }

  byline(pick: DiscoverPick): string {
    return [pick.author, pick.publishedDate, pick.lengthLabel].filter(Boolean).join(' · ');
  }

  private save(request: ReturnType<DiscoverService['reset']>): void {
    this.saving.set(true);
    request
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.saving.set(false)),
      )
      .subscribe({
        next: (preferences) => {
          this.response.update((response) => (response ? { ...response, preferences } : response));
          this.seed.set(0);
          this.turning.set(true);
          this.load();
        },
        error: () => this.toast.error('Could not save that'),
      });
  }
}
