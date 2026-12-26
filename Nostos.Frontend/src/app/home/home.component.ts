import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Router, RouterLink } from '@angular/router';

import { CLOCK } from '../core/clock';
import { UNKNOWN_BOOK } from '../core/book-format';
import { TO_READ_LABEL } from '../core/reading-status';
import { BookFilter, BookSort } from '../core/dtos/book.enums';
import type { Note } from '../core/dtos/note.dtos';
import { NotesService } from '../core/services/notes.service';
import { BooksService } from '../core/services/books.service';
import { LibraryPreferencesService } from '../core/services/library-preferences.service';
import {
  homeReaderReturnOriginState,
  type ReaderReturnOriginV1,
} from '../core/navigation/studio-reader-navigation';
import { noteSourceLink, type NoteSourceParams } from '../core/note-source';
import {
  noteHighlightColour,
  quotePen,
  type HighlightColour,
} from '../reader/highlight-colours';
import { BookCoverComponent } from '../ui/book-cover/book-cover.component';
import { ButtonComponent } from '../ui/button/button.component';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import type { NostosIconName } from '../ui/icon/nostos-icons';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { NoticeComponent } from '../ui/notice/notice.component';
import { ProgressComponent } from '../ui/progress/progress.component';
import { QuoteBlockComponent } from '../ui/quote-block/quote-block.component';
import {
  HOME_BOOK_PAGE_SIZE,
  currentProgressLabel,
  openBookProgressLabel,
  resolveHomeDesk,
  type HomeBook,
} from './home-books';
import {
  greetingFor,
  greetingRefreshKey,
  keptInHeading,
  localDayKey,
  startOfLocalMonthIso,
} from './home-time';

/** How long a slow read waits before saying it is loading. */
export const HOME_LOADING_DELAY_MS = 300;

interface HomeHighlightView {
  heading: string;
  quote: string;
  pen: HighlightColour | null;
  meta: string;
  commands: Array<string | number>;
  queryParams: NoteSourceParams | null;
  state: Record<string, ReaderReturnOriginV1> | undefined;
}

/**
 * The Reading Room: a calm place to resume the current book, see the other
 * open books and keep one old highlight. No dashboard, no statistics.
 */
@Component({
  selector: 'app-home',
  standalone: true,
  imports: [
    RouterLink,
    BookCoverComponent,
    ButtonComponent,
    EmptyStateComponent,
    LoadingIndicatorComponent,
    NostosIconComponent,
    NoticeComponent,
    ProgressComponent,
    QuoteBlockComponent,
  ],
  templateUrl: './home.component.html',
  styleUrl: './home.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Home {
  private readonly books = inject(BooksService);
  private readonly notes = inject(NotesService);
  private readonly preferences = inject(LibraryPreferencesService);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly clock = inject(CLOCK);
  private readonly destroyRef = inject(DestroyRef);

  private readonly now = signal<Date>(this.clock());
  private lastTimeKey: string;
  private loadSeq = 0;
  private highlightSeq = 0;
  private loadingTimer: ReturnType<typeof setTimeout> | null = null;

  readonly sidebarExpanded = this.preferences.sidebarExpanded;
  readonly toReadLabel = TO_READ_LABEL;
  readonly greeting = computed(() => greetingFor(this.now()));
  readonly loaded = signal(false);
  readonly loadFailed = signal(false);
  readonly showLoading = signal(false);
  readonly current = signal<HomeBook | null>(null);
  readonly openBooks = signal<readonly HomeBook[]>([]);
  readonly hasAnyBooks = signal(false);
  readonly highlight = signal<Note | null>(null);

  readonly highlightView = computed<HomeHighlightView | null>(() => {
    const note = this.highlight();
    if (!note) return null;
    const selected = note.selectedText?.trim() ?? '';
    const quote = selected || note.content?.trim() || '';
    if (!quote) return null;

    const link = noteSourceLink(note);
    const author = note.bookAuthor?.trim() ?? '';
    const title = note.bookTitle?.trim() || UNKNOWN_BOOK;
    const meta = author ? `— ${author}, ${title}` : `— ${title}`;
    const pen = selected
      ? quotePen(note)
      : note.highlightColour
        ? noteHighlightColour(note)
        : null;

    return {
      heading: keptInHeading(note.createdAt, this.now()),
      quote,
      pen,
      meta,
      commands: link.commands,
      queryParams: link.queryParams,
      state: link.queryParams ? homeReaderReturnOriginState() : undefined,
    };
  });

  constructor() {
    this.lastTimeKey = greetingRefreshKey(this.now());
    this.document.addEventListener('visibilitychange', this.onVisibilityChange);
    this.destroyRef.onDestroy(() => {
      this.document.removeEventListener('visibilitychange', this.onVisibilityChange);
      this.clearLoadingTimer();
      this.loadSeq++;
      this.highlightSeq++;
    });
    this.load();
  }

  load(): void {
    const seq = ++this.loadSeq;
    this.clearLoadingTimer();
    this.loadFailed.set(false);
    this.loaded.set(false);
    this.showLoading.set(false);
    this.current.set(null);
    this.openBooks.set([]);
    this.hasAnyBooks.set(false);

    this.loadingTimer = setTimeout(() => {
      if (seq === this.loadSeq && !this.loaded() && !this.loadFailed()) {
        this.showLoading.set(true);
      }
    }, HOME_LOADING_DELAY_MS);

    this.loadHighlight();
    this.books
      .list({
        filter: BookFilter.Reading,
        sort: BookSort.LastRead,
        groupByWork: true,
        pageSize: HOME_BOOK_PAGE_SIZE,
      })
      .subscribe({
        next: (page) => {
          if (seq !== this.loadSeq) return;
          const desk = resolveHomeDesk(page?.items ?? []);
          this.current.set(desk.current);
          this.openBooks.set(desk.open);
          if (desk.current) {
            this.finishLoading(seq);
            return;
          }
          // Only an empty desk asks whether the library itself is empty.
          this.books.getStatusCounts().subscribe({
            next: (counts) => {
              if (seq !== this.loadSeq) return;
              this.hasAnyBooks.set((counts?.all ?? 0) > 0);
              this.finishLoading(seq);
            },
            error: () => this.failLoading(seq),
          });
        },
        error: () => this.failLoading(seq),
      });
  }

  progressLabel(book: HomeBook): string {
    return currentProgressLabel(book);
  }

  openLabel(book: HomeBook): string {
    return openBookProgressLabel(book);
  }

  currentEyebrow(book: HomeBook): string {
    return book.format.concept === 'audiobook' ? 'Currently listening' : 'Currently reading';
  }

  continueIcon(book: HomeBook): NostosIconName {
    return book.format.concept === 'audiobook' ? 'headphones' : 'book-open';
  }

  continueLabel(book: HomeBook): string {
    if (!book.readable) return 'Open book';
    if (book.format.concept === 'audiobook') {
      return book.progressPercent > 0 ? 'Continue listening' : 'Start listening';
    }
    return book.progressPercent > 0 ? 'Continue reading' : 'Start reading';
  }

  toggleSidebar(): void {
    this.preferences.setSidebarExpanded(!this.sidebarExpanded());
  }

  continueReading(): void {
    const book = this.current();
    if (!book) return;
    if (book.readable) {
      void this.router.navigate(['/read', book.id], {
        state: homeReaderReturnOriginState(),
      });
      return;
    }
    void this.router.navigate(['/library', book.id]);
  }

  private loadHighlight(): void {
    const seq = ++this.highlightSeq;
    const now = this.clock();
    this.notes
      .resurfaced(startOfLocalMonthIso(now), localDayKey(now))
      .subscribe({
        next: (note) => {
          if (seq === this.highlightSeq) this.highlight.set(note ?? null);
        },
        // A failed highlight request only hides the highlight.
        error: () => {
          if (seq === this.highlightSeq) this.highlight.set(null);
        },
      });
  }

  private finishLoading(seq: number): void {
    if (seq !== this.loadSeq) return;
    this.clearLoadingTimer();
    this.showLoading.set(false);
    this.loaded.set(true);
    this.loadFailed.set(false);
  }

  private failLoading(seq: number): void {
    if (seq !== this.loadSeq) return;
    this.clearLoadingTimer();
    this.showLoading.set(false);
    this.loaded.set(false);
    this.loadFailed.set(true);
    this.current.set(null);
    this.openBooks.set([]);
  }

  private clearLoadingTimer(): void {
    if (this.loadingTimer === null) return;
    clearTimeout(this.loadingTimer);
    this.loadingTimer = null;
  }

  /**
   * Returning to the tab on a new day part or day refreshes the heading and
   * asks for the day's highlight again.
   */
  private readonly onVisibilityChange = (): void => {
    if (this.document.visibilityState === 'hidden') return;
    const current = this.clock();
    const key = greetingRefreshKey(current);
    if (key === this.lastTimeKey) return;
    this.lastTimeKey = key;
    this.now.set(current);
    this.loadHighlight();
  };
}
