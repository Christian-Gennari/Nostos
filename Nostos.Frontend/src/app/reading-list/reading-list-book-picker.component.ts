import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, catchError, debounceTime, finalize, of, switchMap } from 'rxjs';
import { Book } from '../core/dtos/book.dtos';
import { BooksService } from '../core/services/books.service';
import { formatOf } from '../core/book-format';
import { resolveBookCover } from '../core/cover-url';
import { BookCoverComponent } from '../ui/book-cover/book-cover.component';
import { ChoiceRowComponent } from '../ui/choice-row/choice-row.component';
import { InputDirective } from '../ui/form-control/form-control.directive';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { ModalShell } from '../ui/modal-shell/modal-shell.component';
import { SearchFieldComponent } from '../ui/search-field/search-field.component';

/** The library book the user chose to link to a reading-list entry. */
export interface ReadingListBookPick {
  id: string;
  title: string;
}

/**
 * Search picker over the user's library, used to link a To read entry to a
 * book they already own — whatever its edition or title variant — or to add
 * an owned book to the list.
 *
 * Presentation and search only: the caller owns the entry or the add and
 * posts it to the server.
 */
@Component({
  selector: 'app-reading-list-book-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    BookCoverComponent,
    ChoiceRowComponent,
    InputDirective,
    LoadingIndicatorComponent,
    ModalShell,
    NostosIconComponent,
    SearchFieldComponent,
  ],
  template: `
    @if (isOpen()) {
      <app-modal-shell
        [isOpen]="true"
        variant="sheet"
        closeLabel="Close book picker"
        [maxWidth]="'520px'"
        [maxHeight]="'min(680px, calc(100dvh - 2.5rem))'"
        ariaLabelledBy="reading-list-picker-title"
        (closed)="closed.emit()"
      >
        <header class="picker-head" shellHeader>
          <h2 id="reading-list-picker-title" class="picker-title">
            {{ mode() === 'add' ? 'Add from your library' : 'Link to a library book' }}
          </h2>
          @if (entryTitle()) {
            <p class="picker-subtitle">{{ entryTitle() }}</p>
          }
        </header>

        <div class="picker-body">
          <p class="picker-hint">
            @if (mode() === 'add') {
              Pick a book already in your library to add it to your reading list.
            } @else {
              Pick the book this entry is, even if its title differs.
            }
          </p>

          <nostos-search-field class="picker-search" size="sm">
            <input
              appInput
              controlSize="compact"
              id="reading-list-picker-search"
              type="search"
              placeholder="Search your library…"
              aria-label="Search your library"
              autocomplete="off"
              [value]="query()"
              (input)="onQueryInput($event)"
            />
          </nostos-search-field>

          @if (loading()) {
            <nostos-loading-indicator class="picker-state" label="Searching your library" />
          } @else if (failed()) {
            <p class="picker-state picker-state--error" role="alert">
              Could not load your library. Try again.
            </p>
          } @else if (results().length === 0) {
            <p class="picker-state">
              {{ query().trim() ? 'No matching books in your library.' : 'No books in your library yet.' }}
            </p>
          } @else {
            <ul class="picker-list">
              @for (book of results(); track book.id) {
                <li>
                  <button
                    type="button"
                    appChoiceRow
                    class="picker-row"
                    [selected]="mode() === 'link' && book.id === currentBookId()"
                    [disabled]="isListed(book)"
                    (click)="pick(book)"
                  >
                    <nostos-book-cover
                      class="picker-cover"
                      size="xs"
                      [src]="coverUrl(book)"
                      [bookTitle]="book.title"
                      [bookAuthor]="book.author"
                      decorative
                    />
                    <span class="nostos-choice-row__text">
                      <span class="nostos-choice-row__title">{{ book.title }}</span>
                      @if (book.author) {
                        <span class="nostos-choice-row__sub">{{ book.author }}</span>
                      }
                      <span class="nostos-choice-row__meta">{{ formatLabel(book) }}</span>
                    </span>
                    @if (mode() === 'add') {
                      @if (isListed(book)) {
                        <span class="picker-current">On your list</span>
                      } @else {
                        <span class="picker-pick">
                          <nostos-icon name="plus" [size]="12" aria-hidden="true"></nostos-icon>
                          Add
                        </span>
                      }
                    } @else if (book.id === currentBookId()) {
                      <span class="picker-current">Linked</span>
                    } @else {
                      <span class="picker-pick">
                        <nostos-icon name="link-simple" [size]="12" aria-hidden="true"></nostos-icon>
                        Link
                      </span>
                    }
                  </button>
                </li>
              }
            </ul>
          }
        </div>
      </app-modal-shell>
    }
  `,
  styleUrl: './reading-list-book-picker.component.css',
})
export class ReadingListBookPicker {
  private readonly books = inject(BooksService);
  private readonly destroyRef = inject(DestroyRef);

  readonly isOpen = input.required<boolean>();
  /** `link` links a To read entry to a book; `add` adds an owned book to the list. */
  readonly mode = input<'link' | 'add'>('link');
  readonly entryTitle = input<string>('');
  readonly currentBookId = input<string | null>(null);
  /** Library books already on the list: shown as "On your list" and not pickable in add mode. */
  readonly listedBookIds = input<readonly string[]>([]);

  readonly closed = output<void>();
  readonly picked = output<ReadingListBookPick>();

  readonly query = signal('');
  readonly results = signal<Book[]>([]);
  readonly loading = signal(false);
  readonly failed = signal(false);

  private readonly searches = new Subject<string>();

  constructor() {
    this.searches
      .pipe(
        debounceTime(180),
        switchMap((query) => {
          this.loading.set(true);
          this.failed.set(false);
          return this.books.list({ search: query, pageSize: 20 }).pipe(
            catchError(() => {
              this.failed.set(true);
              this.results.set([]);
              return of(null);
            }),
            finalize(() => this.loading.set(false)),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((page) => {
        if (page) this.results.set(page.items);
      });

    effect(() => {
      if (!this.isOpen()) return;
      this.query.set('');
      this.results.set([]);
      this.failed.set(false);
      this.searches.next('');
    });
  }

  onQueryInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.query.set(value);
    this.searches.next(value.trim());
  }

  isListed(book: Book): boolean {
    return this.mode() === 'add' && this.listedBookIds().includes(book.id);
  }

  pick(book: Book): void {
    if (this.isListed(book)) return;
    this.picked.emit({ id: book.id, title: book.title });
  }

  coverUrl(book: Book): string | null {
    return resolveBookCover(book, 96).src;
  }

  formatLabel(book: Book): string {
    return formatOf(book).format;
  }
}
