import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink, UrlTree } from '@angular/router';
import { catchError, finalize, map, of, switchMap, tap } from 'rxjs';
import { AddBookModal } from '../add-book-modal/add-book-modal.component';
import type { AddBookPrefill } from '../add-book-modal/add-book-modal.component';
import { Collection } from '../core/dtos/collection.dtos';
import { DiscoverBook, DiscoverPassage, DiscoverPick } from '../core/dtos/discover.dtos';
import { TO_READ_LABEL } from '../core/reading-status';
import { CollectionsService } from '../core/services/collections.service';
import { DiscoverService } from '../core/services/discover.service';
import { ReadingListService } from '../core/services/reading-list.service';
import { ToastService } from '../core/services/toast.service';
import { BookCoverComponent } from '../ui/book-cover/book-cover.component';
import { ButtonComponent } from '../ui/button/button.component';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { QuoteBlockComponent } from '../ui/quote-block/quote-block.component';

/**
 * One suggested book. It is not in the library, so its title and author are its
 * address. The page is for deciding whether to read it, so it opens with what the
 * book is about. Where the reader's own books name it waits, closed, at the end.
 */
@Component({
  selector: 'app-discover-book',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    AddBookModal,
    BookCoverComponent,
    ButtonComponent,
    EmptyStateComponent,
    LoadingIndicatorComponent,
    NostosIconComponent,
    QuoteBlockComponent,
  ],
  templateUrl: './discover-book.component.html',
  styleUrl: './discover-book.component.css',
})
export class DiscoverBookComponent {
  private readonly discover = inject(DiscoverService);
  private readonly readingList = inject(ReadingListService);
  private readonly collectionsService = inject(CollectionsService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly toReadLabel = TO_READ_LABEL;

  readonly address = signal<{ title: string; author: string }>({ title: '', author: '' });
  readonly details = signal<DiscoverBook | null>(null);
  readonly loading = signal(true);
  readonly loadFailed = signal(false);
  readonly busy = signal(false);
  /** Set once this page saved the book, before the server is asked again. */
  readonly savedHere = signal(false);

  readonly finding = signal(false);
  readonly noFreeCopy = signal(false);
  readonly findOpen = signal(false);
  /** Latched on first use so the Add book sheet loads only when it is wanted. */
  readonly findRequested = signal(false);
  readonly collections = signal<Collection[]>([]);

  /** The full answer, or what the list already knew while it loads. */
  readonly pick = computed<DiscoverPick | null>(() => {
    const { title, author } = this.address();
    const known = this.discover.known(title, author);
    const loaded = this.details()?.book;
    // The list's reason is the one that brought the reader here.
    return loaded ? { ...loaded, why: known?.why || loaded.why } : known;
  });

  readonly title = computed(() => this.address().title);
  readonly author = computed(() => this.pick()?.author || this.address().author);
  readonly facts = computed(() =>
    [this.pick()?.publishedDate, this.pick()?.lengthLabel].filter(Boolean).join(' · '),
  );
  readonly saved = computed(() => this.savedHere() || !!this.pick()?.readingListEntryId);
  readonly said = computed(() => this.details()?.passages.filter((p) => !p.isReference) ?? []);
  readonly cited = computed(() => this.details()?.passages.filter((p) => p.isReference) ?? []);
  readonly mentionedIn = computed(() => {
    const books = new Set(this.details()?.passages.map((passage) => passage.bookId)).size;
    return books === 1 ? '1 book' : `${books} books`;
  });
  readonly paragraphs = computed(
    () =>
      this.details()
        ?.description?.split(/\n+/)
        .map((text) => text.trim())
        .filter(Boolean) ?? [],
  );

  readonly prefill = computed<AddBookPrefill>(() => ({
    title: this.title(),
    author: this.author(),
    isbn: this.pick()?.isbn ?? null,
    publishedDate: this.pick()?.publishedDate ?? null,
  }));

  constructor() {
    inject(ActivatedRoute)
      .queryParamMap.pipe(
        map((params) => ({
          title: params.get('title')?.trim() ?? '',
          author: params.get('author')?.trim() ?? '',
        })),
        tap((address) => {
          this.address.set(address);
          this.savedHere.set(false);
          this.noFreeCopy.set(false);
        }),
        switchMap(() => this.fetch()),
        takeUntilDestroyed(),
      )
      .subscribe();
  }

  reload(): void {
    this.fetch().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
  }

  /** A stored app path ("/read/…?sourcePage=12") as something `routerLink` can open. */
  link(path: string): UrlTree {
    return this.router.parseUrl(path);
  }

  source(passage: DiscoverPassage): string {
    return [passage.bookTitle, passage.location].filter(Boolean).join(', ');
  }

  /** A chapter name says nothing about a footnote; its page does. */
  pageOf(passage: DiscoverPassage): string {
    return passage.location?.startsWith('p. ') ? `, ${passage.location}` : '';
  }

  save(): void {
    if (this.busy() || this.saved()) return;
    const pick = this.pick();
    this.busy.set(true);
    this.readingList
      .add({
        title: this.title(),
        author: this.author(),
        isbn: pick?.isbn ?? null,
        publishedDate: pick?.publishedDate ?? null,
        why: pick?.why || null,
        recommendedBy: pick?.recommendedBy || null,
        readNext: false,
      })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: () => {
          this.savedHere.set(true);
          this.toast.success(`Added “${this.title()}” to ${this.toReadLabel}`);
        },
        error: () => this.toast.error('Could not save the book'),
      });
  }

  /**
   * The free catalogues answer any words with something. Only a real match opens
   * them; a book still under copyright is told as it is, not as a list of others.
   */
  find(): void {
    if (this.finding()) return;
    this.finding.set(true);
    this.discover
      .copies(this.title(), this.author())
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.finding.set(false)),
      )
      .subscribe({
        next: ({ copies }) => {
          this.noFreeCopy.set(copies.length === 0);
          if (copies.length > 0) this.openAddBook();
        },
        error: () => this.toast.error('Could not search the free catalogues'),
      });
  }

  addYourself(): void {
    this.openAddBook();
  }

  onAdded(bookId: string): void {
    this.findOpen.set(false);
    // The book is owned now: the list would only suggest it again from memory.
    this.discover.visit = null;
    void this.router.navigate(['/library', bookId]);
  }

  notForMe(): void {
    const pick = this.pick();
    if (!pick || this.busy()) return;
    this.busy.set(true);
    this.discover
      .dismiss(pick.key)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busy.set(false)),
      )
      .subscribe({
        next: () => {
          const title = this.title();
          this.toast.success(`“${title}” will not come back`, {
            label: 'Undo',
            run: () =>
              this.discover.restore(pick.key).subscribe({
                next: () => this.toast.success(`“${title}” can be suggested again`),
                error: () => this.toast.error('Could not undo that'),
              }),
          });
          void this.router.navigateByUrl('/library/discover');
        },
        error: () => this.toast.error('Could not save that'),
      });
  }

  private openAddBook(): void {
    this.findRequested.set(true);
    this.findOpen.set(true);
    if (this.collections().length > 0) return;
    this.collectionsService
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (collections) => this.collections.set(collections),
        error: () => undefined,
      });
  }

  private fetch() {
    const { title, author } = this.address();
    this.details.set(null);
    this.loadFailed.set(false);
    this.loading.set(true);
    return this.discover.book(title, author).pipe(
      map((details) => this.details.set(details)),
      catchError(() => of(this.loadFailed.set(true))),
      finalize(() => this.loading.set(false)),
    );
  }
}
