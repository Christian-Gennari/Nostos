import { Injectable, inject, signal, computed, DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ToastService } from '../core/services/toast.service';
import { HttpEventType } from '@angular/common/http';
import { finalize, Subject, takeUntil } from 'rxjs';

// DTOs & Services
import { Book, LinkableBookDto, type UpdateBookDto } from '../core/dtos/book.dtos';
import type { NoteSearchHit } from '../core/dtos/note.dtos';
import { Collection } from '../core/dtos/collection.dtos';
import { BooksService } from '../core/services/books.service';
import { BookUploadService } from '../core/services/book-upload.service';
import { describeUploadFailure } from '../core/uploads/upload-error-copy';
import { NotesService } from '../core/services/notes.service';
import { CollectionsService } from '../core/services/collections.service';
import { ImportService } from '../core/services/import.service';
import { FinishEditionsService } from '../core/services/finish-editions.service';
import {
  finishEditionsPrompt,
  finishTargetIds,
  markEditionsFinished,
  mergeFinishedUpdates,
} from '../core/finish-editions';
import { isImportInFlight, importStageLabel } from '../core/dtos/import.dtos';
import { clampPaperPage, paperPagePercent, writePaperPage } from './paper-page-progress';

/** True when the book has other editions, so its notes are read by its work. */
function hasEditions(book: Book): boolean {
  return !!book.workId && (book.otherEditions?.length ?? 0) > 0;
}

/** What the notes feed is the notes of: the work for a multi-edition book, else the book. */
function notesScopeOf(book: Book): string {
  return hasEditions(book) ? `work:${book.workId}` : `book:${book.id}`;
}

/**
 * The page applies these taps to the book on screen itself (and the response, for
 * Finished), so their change announcement is not a reason to read the book again.
 */
const HANDLED = { handledLocally: true } as const;

/** Notes read by a book's id before the book said whether that is the right way to ask. */
interface PrefetchedNotes {
  seq: number;
  bookId: string;
  state: 'loading' | 'done' | 'failed';
  items: NoteSearchHit[];
  claimed: boolean;
}

@Injectable()
export class BookDetailStore {
  // Dependencies
  private booksService = inject(BooksService);
  private bookUploads = inject(BookUploadService);
  private notesService = inject(NotesService);
  private collectionsService = inject(CollectionsService);
  private toast = inject(ToastService);
  private imports = inject(ImportService);
  private finishEditions = inject(FinishEditionsService);
  private destroyRef = inject(DestroyRef);
  /** Closes an open finish question when the page moves to another book. */
  private readonly bookChanged$ = new Subject<void>();
  /** Paper book whose last-page finish prompt was already offered. */
  private paperFinishPromptedBookId: string | null = null;
  private storeDestroyed = false;
  readonly importConnectionState = this.imports.connectionState;

  // --- STATE ---
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  readonly book = signal<Book | null>(null);
  readonly notes = signal<NoteSearchHit[]>([]);
  /** The notes could not be read; the list says so rather than "No notes yet". */
  readonly notesFailed = signal(false);
  /** A new note is being saved. */
  readonly noteSaving = signal(false);
  readonly collections = signal<Collection[]>([]);

  /** The same per-book import feed that supplies the Library cover and row. */
  readonly importActivity = computed(() => {
    const book = this.book();
    return book ? this.imports.progressByBookId().get(book.id) : undefined;
  });
  readonly isImporting = computed(() => {
    const book = this.book();
    const activity = this.importActivity();
    return !!book && (book.status === 1 || book.status === 2 ||
      (!!activity && isImportInFlight(activity)));
  });
  readonly importStage = computed(() => {
    const activity = this.importActivity();
    if (activity && isImportInFlight(activity)) return importStageLabel(activity);
    return this.book()?.status === 2 ? 'Transcoding' : 'Downloading';
  });
  readonly importPercent = computed(() => {
    const activity = this.importActivity();
    return activity && isImportInFlight(activity) ? activity.percent : null;
  });
  readonly uploadingFile = signal(false);

  constructor() {
    // A page set just before leaving is still saved.
    this.destroyRef.onDestroy(() => {
      this.storeDestroyed = true;
      this.flushPaperPage();
    });
    // Terminal import updates are already fetched by ImportService. Apply the
    // resulting single-book patch here as well as in Library, without a reload.
    this.imports.bookPatched.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((book) => {
      if (this.book()?.id === book.id) this.book.set(book);
    });
  }

  /** True while a reset-progress command is in flight (duplicate-click guard). */
  readonly resettingProgress = signal(false);

  /** Which pre-jump action is in flight, if any (duplicate-click guard). */
  readonly preJumpBusy = signal<'restore' | 'dismiss' | null>(null);

  /** True while a cover-remove command is in flight (keeps its confirm open). */
  readonly removingCover = signal(false);

  /** True while a work link/unlink command is in flight (duplicate-click guard). */
  readonly linkingWork = signal(false);

  /** Books offered by the advanced "link to…" picker. */
  readonly linkCandidates = signal<LinkableBookDto[]>([]);
  readonly candidatesLoading = signal(false);

  // --- ACTIONS ---

  loadAllData(id: string) {
    // Reset state for new book. Another edition of the same book keeps the
    // page and its notes feed: it is the same book, whichever edition is on
    // screen, so only the edition-specific parts change when the sibling lands.
    const current = this.book();
    let background = false;
    if (current?.id !== id) {
      this.bookChanged$.next();
      this.paperFinishPromptedBookId = null;
      const sameWork = !!current?.otherEditions?.some((edition) => edition.id === id);
      if (sameWork) {
        background = true;
        this.error.set(null);
      } else {
        this.book.set(null);
        this.notes.set([]);
        this.notesScope = null;
        this.error.set(null);
        this.loading.set(true);
      }
    }

    // The notes start with the book rather than after it. They are first asked
    // for by the book's own id; whether those are the right ones depends on
    // whether it has other editions, which only the book says (see `loadBook`).
    if (this.notesScope === null) this.prefetchNotes(id);
    this.loadBook(id, { background });
    this.loadCollections();
  }

  /** Reads the book again after it failed to load. */
  retry(id: string) {
    this.error.set(null);
    this.loadBook(id);
  }

  /**
   * Only the latest book request may land: a rapid edition switch can answer
   * out of order, and the page must show the edition the URL names last.
   */
  private bookRequestSeq = 0;

  loadBook(id: string, options: { background?: boolean } = {}) {
    const seq = ++this.bookRequestSeq;
    if (!options.background) this.loading.set(true);

    this.booksService
      .get(id)
      .pipe(finalize(() => {
        if (seq === this.bookRequestSeq) this.loading.set(false);
      }))
      .subscribe({
        next: (data) => {
          if (seq !== this.bookRequestSeq) return;
          this.book.set(data);
          // The book says which notes are its own: keep the ones already on the
          // way, or ask again if it has editions (or linking or splitting
          // editions changed that).
          if (this.notesScope !== notesScopeOf(data)) this.claimOrLoadNotes(data);
          // Direct navigation and refresh must discover the import even when
          // the Library has never mounted in this browser session.
          if (data.status === 1 || data.status === 2) this.imports.ensureConnected();
        },
        error: () => {
          if (seq !== this.bookRequestSeq) return;
          this.dropPrefetchedNotes(id);
          this.error.set('Book not found');
          this.toast.error('Book not found');
        },
      });
  }

  /**
   * Re-reads the open book, its notes and the collections after the library
   * changed elsewhere. Quiet on purpose: no loading state, and a failed read
   * keeps what is on screen instead of replacing the page with "not found".
   */
  refreshInBackground(id: string) {
    this.booksService.get(id).subscribe({
      next: (data) => {
        if (this.book()?.id !== id) return;
        this.book.set(data);
        // Linking or splitting editions elsewhere changes which notes belong here.
        if (this.notesScope !== notesScopeOf(data)) this.loadNotes(id);
      },
      error: () => undefined,
    });
    this.loadNotes(id);
    this.loadCollections();
  }

  private notesSeq = 0;
  /** Which notes the feed holds (see `notesScopeOf`); null before the first read. */
  private notesScope: string | null = null;
  /**
   * Notes asked for by a book's own id while the book itself was still on the
   * way. They are shown only if the book turns out to have no other editions;
   * for one that has, they are the wrong notes and are dropped unseen.
   */
  private prefetched: PrefetchedNotes | null = null;

  /**
   * Every note of the book, oldest first, as the Brain's cards show them (with
   * their topics); read 200 at a time until all are in. A book with several
   * editions is read by its work, so the feed holds the notes of every edition
   * and does not change when another edition is opened; a single edition keeps
   * asking by its own id.
   */
  loadNotes(id: string) {
    const seq = ++this.notesSeq;
    this.prefetched = null;
    const book = this.book();
    const current = book?.id === id ? book : null;
    const workId = current && hasEditions(current) ? current.workId : undefined;
    this.notesScope = current ? notesScopeOf(current) : null;
    this.notesFailed.set(false);
    this.readNotes(
      seq,
      workId ? { workId } : { bookId: id },
      (all) => this.notes.set(all),
      () => {
        this.notesFailed.set(true);
        this.notesScope = null;
      },
    );
  }

  /** Reads the notes by the book's own id, to be claimed when the book arrives. */
  private prefetchNotes(id: string) {
    const seq = ++this.notesSeq;
    const run: PrefetchedNotes = {
      seq, bookId: id, state: 'loading', items: [], claimed: false,
    };
    this.prefetched = run;
    this.notesFailed.set(false);
    this.readNotes(
      seq,
      { bookId: id },
      (all) => {
        run.state = 'done';
        run.items = all;
        if (run.claimed) this.showPrefetchedNotes(run);
      },
      () => {
        run.state = 'failed';
        if (run.claimed) this.showPrefetchedNotes(run);
      },
    );
  }

  /**
   * The book has arrived. A book without other editions owns the notes read by
   * its id: show them (when they are still on the way, as they land). Any other
   * book reads by its work, so what was prefetched is discarded.
   */
  private claimOrLoadNotes(book: Book) {
    const run = this.prefetched;
    if (run && run.seq === this.notesSeq && run.bookId.toLowerCase() === book.id.toLowerCase() && !hasEditions(book)) {
      run.claimed = true;
      this.notesScope = notesScopeOf(book);
      if (run.state !== 'loading') this.showPrefetchedNotes(run);
      return;
    }
    this.loadNotes(book.id);
  }

  private showPrefetchedNotes(run: PrefetchedNotes) {
    if (run.seq !== this.notesSeq) return;
    this.prefetched = null;
    if (run.state === 'done') {
      this.notes.set(run.items);
    } else {
      this.notesFailed.set(true);
      this.notesScope = null;
    }
  }

  /** The book could not be read; notes asked for beside it are not shown. */
  private dropPrefetchedNotes(id: string) {
    if (this.prefetched?.bookId !== id) return;
    this.prefetched = null;
    this.notesSeq++;
  }

  /** Reads the notes 200 at a time; only the latest read (`seq`) is delivered. */
  private readNotes(
    seq: number,
    scope: { bookId: string } | { workId: string },
    done: (all: NoteSearchHit[]) => void,
    failed: () => void,
  ) {
    const page = (held: NoteSearchHit[]) =>
      this.notesService.browse({ ...scope, order: 'oldest', limit: 200, offset: held.length }).subscribe({
        next: (result) => {
          if (seq !== this.notesSeq) return;
          const all = [...held, ...result.items];
          if (result.items.length && all.length < result.totalCount) page(all);
          else done(all);
        },
        error: () => {
          if (seq !== this.notesSeq) return;
          failed();
        },
      });
    page([]);
  }

  loadCollections() {
    this.collectionsService.list().subscribe({
      next: (data) => this.collections.set(data),
    });
  }

  // --- OPTIMISTIC UPDATES ---

  toggleFavorite() {
    const b = this.book();
    if (!b) return;

    const newStatus = !b.isFavorite;

    // 1. Optimistic Update
    this.book.update((curr) => (curr ? { ...curr, isFavorite: newStatus } : null));

    // 2. API Call. `UpdateBookDto` types both fields, so the payload is checked
    // against the server's contract instead of being cast past it.
    const dto: UpdateBookDto = { isFavorite: newStatus };
    this.booksService.update(b.id, dto, HANDLED).subscribe({
      error: () => {
        // Revert on error
        this.book.update((curr) => (curr ? { ...curr, isFavorite: !newStatus } : null));
        this.toast.error('Could not update the favourite');
      },
    });
  }

  toggleFinished() {
    const b = this.book();
    if (!b) return;
    this.setFinished(!b.finishedAt);
  }

  setFinished(isFinished: boolean) {
    const b = this.book();
    if (!b) return;

    // Only a flip into Finished asks, and only when another edition is still
    // unfinished. Turning a finished book back to Reading never asks.
    if (!isFinished || b.finishedAt) {
      this.writeFinished(b, isFinished);
      return;
    }

    this.finishEditions
      .ask(b)
      .pipe(takeUntil(this.bookChanged$), takeUntilDestroyed(this.destroyRef))
      .subscribe((choice) => {
        if (choice === 'cancel') return;
        if (choice === 'only') this.writeFinished(b, true);
        else this.finishAllEditions(b);
      });
  }

  /** The single-edition write path, used for "Only this edition" and un-finishing. */
  private writeFinished(b: Book, isFinished: boolean) {
    const newDate = isFinished ? new Date().toISOString() : null;
    const newProgress = isFinished ? 100 : (b.progressPercent === 100 ? 0 : b.progressPercent);

    // 1. Optimistic
    this.book.update((curr) =>
      curr && curr.id === b.id
        ? {
            ...curr,
            finishedAt: newDate,
            progressPercent: newProgress,
          }
        : curr,
    );

    // 2. API
    this.booksService.update(b.id, { isFinished }, HANDLED).subscribe({
      next: (updated) => {
        if (this.book()?.id !== b.id) return;
        this.book.set(updated);
        this.toast.success(isFinished ? 'Marked as finished' : 'Marked as reading');
      },
      error: () => {
        if (this.book()?.id !== b.id) return;
        this.loadBook(b.id, { background: true });
        this.toast.error('Could not update the status');
      },
    });
  }

  /** "Finish all editions": this edition and every unfinished sibling in parallel. */
  private finishAllEditions(b: Book) {
    const ids = finishTargetIds(b);
    const now = new Date().toISOString();
    this.book.update((curr) =>
      curr && curr.id === b.id ? markEditionsFinished(curr, ids, now) : curr,
    );

    // The service owns the PUTs; this subscription only applies their outcome.
    this.finishEditions.finishAll(b).subscribe((outcome) => {
      if (this.storeDestroyed || this.book()?.id !== b.id) return;
      if (outcome.failedIds.length > 0) {
        this.loadBook(b.id, { background: true });
        this.toast.error('Could not update the status');
        return;
      }
      this.book.update((curr) =>
        curr ? mergeFinishedUpdates(curr, outcome.updates) : null,
      );
      this.toast.success('Marked all editions as finished');
    });
  }

  /** Sets the day this edition was finished ("yyyy-mm-dd", the reader's local day). */
  setFinishedDate(day: string) {
    const b = this.book();
    if (!b || !b.finishedAt || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const [y, m, d] = day.split('-').map(Number);
    // Midday local time keeps the day the same in every timezone.
    const iso = new Date(y, m - 1, d, 12).toISOString();
    if (new Date(b.finishedAt).toDateString() === new Date(iso).toDateString()) return;

    this.book.update((curr) => (curr ? { ...curr, finishedAt: iso } : null));
    this.booksService.update(b.id, { finishedAt: iso }, HANDLED).subscribe({
      next: (updated) => {
        this.book.set(updated);
        this.toast.success('Finished date saved');
      },
      error: () => {
        this.loadBook(b.id, { background: true });
        this.toast.error('Could not save the finished date');
      },
    });
  }

  // --- PAPER BOOK PAGE (issue #1091) ---

  /** A run of −/+ taps or keystrokes is one save, sent this long after the last. */
  static readonly PAPER_PAGE_SAVE_DELAY_MS = 600;
  private paperPageSave: { bookId: string; location: string; percent: number } | null = null;
  private paperPageTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Sets the page a paper book is open at. The page shows at once; the save goes
   * through the readers' progress endpoint, so Last Read, the Reading filter and
   * Finished (at the last page) behave as for EPUB and PDF.
   */
  setPaperPage(page: number) {
    const b = this.book();
    if (!b || b.type !== 'physical' || !Number.isFinite(page)) return;

    const clamped = clampPaperPage(page, b.pageCount);
    const percent = paperPagePercent(clamped, b.pageCount);
    const location = writePaperPage(clamped);
    const finishedAt = percent >= 100 ? (b.finishedAt ?? new Date().toISOString()) : null;
    const flipsToFinished = percent >= 100 && !b.finishedAt;

    this.book.update((curr) =>
      curr
        ? {
            ...curr,
            lastLocation: location,
            progressPercent: percent,
            lastReadAt: new Date().toISOString(),
            finishedAt,
          }
        : null,
    );

    this.paperPageSave = { bookId: b.id, location, percent };
    if (this.paperPageTimer !== null) clearTimeout(this.paperPageTimer);
    this.paperPageTimer = setTimeout(
      () => this.flushPaperPage(),
      BookDetailStore.PAPER_PAGE_SAVE_DELAY_MS,
    );

    // Reaching the last page finishes this edition through the progress save,
    // as the page readers do at 100%; offer to finish the other editions too.
    if (
      flipsToFinished &&
      this.paperFinishPromptedBookId !== b.id &&
      finishEditionsPrompt(b)
    ) {
      this.paperFinishPromptedBookId = b.id;
      this.finishEditions
        .ask(b)
        .pipe(takeUntil(this.bookChanged$), takeUntilDestroyed(this.destroyRef))
        .subscribe((choice) => {
          if (choice !== 'all') return;
          // Save the page first so the finish answers cannot put the old page back.
          this.flushPaperPage().then(() => this.finishAllEditions(b));
        });
    }
  }

  /** In-flight save of the page, so a finish write can wait for it. */
  private paperPageSaveInFlight: Promise<void> = Promise.resolve();

  /**
   * Sends the pending page now: after the pause, and when the page is left.
   * Returns a promise that settles when the pending page is stored (or its
   * write fails), without cancelling the write when the page goes away.
   */
  flushPaperPage(): Promise<void> {
    if (this.paperPageTimer !== null) {
      clearTimeout(this.paperPageTimer);
      this.paperPageTimer = null;
    }
    const pending = this.paperPageSave;
    this.paperPageSave = null;
    if (!pending) return this.paperPageSaveInFlight;

    const save = new Promise<void>((resolve) => {
      this.booksService.updateProgress(pending.bookId, pending.location, pending.percent).subscribe({
        error: () => {
          if (this.book()?.id === pending.bookId) this.loadBook(pending.bookId, { background: true });
          this.toast.error('Could not save the page');
          resolve();
        },
        complete: () => resolve(),
      });
    });
    this.paperPageSaveInFlight = save;
    return save;
  }

  rate(rating: number) {
    const b = this.book();
    if (!b) return;

    this.book.update((curr) => (curr ? { ...curr, rating } : null));

    const dto: UpdateBookDto = { rating };
    this.booksService.update(b.id, dto, HANDLED).subscribe({
      error: () => this.toast.error('Could not update the rating'),
    });
  }

  /** Saves the book's review in place; an empty string clears it. Optimistic like `rate`. */
  saveReview(review: string) {
    const b = this.book();
    if (!b) return;

    const before = b.personalReview;
    const value = review.trim() === '' ? '' : review;
    const optimistic = value === '' ? null : value;
    this.book.update((curr) => (curr ? { ...curr, personalReview: optimistic } : null));

    const dto: UpdateBookDto = { personalReview: value };
    this.booksService.update(b.id, dto, HANDLED).subscribe({
      error: () => {
        this.book.update((curr) =>
          curr?.id === b.id ? { ...curr, personalReview: before } : curr,
        );
        this.toast.error('Could not save the review');
      },
    });
  }

  /** This edition's own rating (the narration, for an audiobook); 0 clears it. */
  rateEdition(editionRating: number) {
    const b = this.book();
    if (!b) return;

    const before = b.editionRating ?? 0;
    this.book.update((curr) => (curr ? { ...curr, editionRating } : null));

    this.booksService.update(b.id, { editionRating }, HANDLED).subscribe({
      error: () => {
        this.book.update((curr) => (curr?.id === b.id ? { ...curr, editionRating: before } : curr));
        this.toast.error('Could not update the rating');
      },
    });
  }

  /** Removes the review an edition keeps of its own; the book's review stays. */
  removeEditionReview(editionId: string) {
    const b = this.book();
    if (!b) return;

    const without = (curr: Book | null): Book | null => {
      if (!curr) return null;
      return curr.id === editionId
        ? { ...curr, editionReview: null }
        : {
            ...curr,
            otherEditions: curr.otherEditions?.map((edition) =>
              edition.id === editionId ? { ...edition, personalReview: null } : edition),
          };
    };
    const before = this.book();
    this.book.update(without);

    this.booksService.update(editionId, { editionReview: '' }).subscribe({
      error: () => {
        this.book.update((curr) => (curr?.id === b.id && before ? before : curr));
        this.toast.error('Could not remove the review');
      },
    });
  }

  /**
   * Resets the book's reading progress to the canonical "not started" state.
   * Local pending signal prevents duplicate submissions; on success the book
   * is refetched from the backend (the server owns the reset state) and the
   * user is told the next reader opening starts at the beginning.
   */
  resetProgress(onSuccess?: () => void) {
    const b = this.book();
    if (!b || this.resettingProgress()) return;

    // A book with several editions has one status, so it starts over in all of them.
    const allEditions = (b.otherEditions?.length ?? 0) > 0;
    this.resettingProgress.set(true);
    this.booksService
      .resetProgress(b.id, allEditions)
      .pipe(finalize(() => this.resettingProgress.set(false)))
      .subscribe({
        next: () => {
          this.loadBook(b.id, { background: true });
          this.toast.success('Reading progress reset');
          onSuccess?.();
        },
        error: () => this.toast.error('Could not reset progress'),
      });
  }

  /**
   * Restores the saved place remembered before a large progress jump. Applies
   * the restored progress immediately, then replaces it with the server's
   * authoritative book (which also hides the banner).
   */
  restorePreJump() {
    const b = this.book();
    if (!b || this.preJumpBusy()) return;
    const before = b;
    const recorded = b.preJumpRecordedAt ? Date.parse(b.preJumpRecordedAt) : NaN;
    const finished = b.finishedAt ? Date.parse(b.finishedAt) : NaN;
    const restorePercent = b.preJumpPercent ?? b.progressPercent;
    const clearsFinish =
      b.finishedAt != null &&
      Number.isFinite(recorded) &&
      Number.isFinite(finished) &&
      finished >= recorded &&
      restorePercent < 98;

    this.book.update((curr) =>
      curr && curr.id === b.id
        ? {
            ...curr,
            lastLocation: b.preJumpLocation ?? null,
            progressPercent: restorePercent,
            finishedAt: clearsFinish ? null : curr.finishedAt,
            lastReadAt: new Date().toISOString(),
            preJumpLocation: null,
            preJumpPercent: null,
            preJumpRecordedAt: null,
          }
        : curr,
    );

    this.preJumpBusy.set('restore');
    this.booksService
      .restorePreJumpProgress(b.id)
      .pipe(finalize(() => this.preJumpBusy.set(null)))
      .subscribe({
        next: (updated) => {
          if (this.book()?.id !== b.id) return;
          this.book.set({
            ...updated,
            preJumpLocation: updated.preJumpLocation ?? null,
            preJumpPercent: updated.preJumpPercent ?? null,
            preJumpRecordedAt: updated.preJumpRecordedAt ?? null,
          });
          this.toast.success('Reading place restored');
        },
        error: () => {
          if (this.book()?.id === b.id) this.book.set(before);
          this.toast.error('Could not restore your place');
        },
      });
  }

  /** Dismisses the remembered pre-jump place; the saved progress does not move. */
  dismissPreJump() {
    const b = this.book();
    if (!b || this.preJumpBusy()) return;
    const before = b;

    this.book.update((curr) =>
      curr && curr.id === b.id
        ? {
            ...curr,
            preJumpLocation: null,
            preJumpPercent: null,
            preJumpRecordedAt: null,
          }
        : curr,
    );

    this.preJumpBusy.set('dismiss');
    this.booksService
      .dismissPreJumpProgress(b.id)
      .pipe(finalize(() => this.preJumpBusy.set(null)))
      .subscribe({
        next: (updated) => {
          if (this.book()?.id !== b.id) return;
          this.book.set({
            ...updated,
            preJumpLocation: null,
            preJumpPercent: null,
            preJumpRecordedAt: null,
          });
        },
        error: () => {
          if (this.book()?.id === b.id) this.book.set(before);
          this.toast.error('Could not dismiss this earlier place');
        },
      });
  }

  // --- MANUAL WORK MEMBERSHIP (issue #143) ---

  /**
   * Merge this book into another book's work.
   *
   * The mutation is owned by the domain service, so the client never writes a
   * WorkId: it asks for the link and then re-reads the book, which is what makes
   * the displayed editions reflect the server's decision (including the merge of
   * whole groups, which the client cannot predict from two book ids).
   */
  linkToWork(targetBookId: string, onSuccess?: () => void) {
    const b = this.book();
    if (!b || this.linkingWork()) return;

    this.linkingWork.set(true);
    this.booksService
      .linkWork(b.id, targetBookId)
      .pipe(finalize(() => this.linkingWork.set(false)))
      .subscribe({
        next: () => {
          this.loadBook(b.id, { background: true });
          this.toast.success('Linked as editions');
          onSuccess?.();
        },
        error: () => this.toast.error('Could not link these books'),
      });
  }

  /**
   * Asks which other book looks like this one (same title, author spelled
   * alike) and hands the first to `offer`. Read only: the caller asks the
   * person before anything is linked. A failed read offers nothing.
   */
  loadWorkSuggestion(bookId: string, offer: (candidate: LinkableBookDto) => void) {
    this.booksService.workSuggestions(bookId).subscribe({
      next: (found) => {
        // The person may have moved on to another book while this was in flight.
        if (found.length > 0 && this.book()?.id === bookId) offer(found[0]);
      },
      error: () => {},
    });
  }

  /** Split a book out into its own work. Defaults to the book being viewed. */
  unlinkFromWork(bookId?: string, onSuccess?: () => void) {
    const b = this.book();
    if (!b || this.linkingWork()) return;
    const id = bookId ?? b.id;

    this.linkingWork.set(true);
    this.booksService
      .unlinkWork(id)
      .pipe(finalize(() => this.linkingWork.set(false)))
      .subscribe({
        next: () => {
          this.loadBook(b.id, { background: true });
          this.toast.success('Unlinked into its own edition set');
          onSuccess?.();
        },
        error: () => this.toast.error('Could not unlink this edition'),
      });
  }

  /**
   * Books that could be linked to the current one, for the advanced picker.
   *
   * Candidates are deduplicated BY WORK: linking is a group-level operation, so
   * a work with three editions would otherwise offer the same choice three times
   * under the same title (measured on a real library: "Justice" appeared twice).
   * The work's size travels in `editionCount`, which is what the merge warning
   * needs anyway.
   *
   * The current book and anything already in its work are excluded: linking
   * those is a no-op the user cannot see the reason for.
   */
  loadLinkCandidates(search: string): void {
    this.candidatesLoading.set(true);
    this.booksService
      .list({ search, pageSize: 20, groupByWork: false })
      .pipe(finalize(() => this.candidatesLoading.set(false)))
      .subscribe({
        next: (page) => {
          const current = this.book();
          const currentWorkId = current?.workId;

          const byWork = new Map<string, LinkableBookDto>();
          for (const candidate of page.items) {
            if (candidate.id === current?.id) continue;
            if (candidate.workId && candidate.workId === currentWorkId) continue;

            // A book with no work id cannot be deduped by work, so it stands
            // alone under its own id rather than being dropped.
            const key = candidate.workId ?? `book:${candidate.id}`;
            if (byWork.has(key)) continue;

            byWork.set(key, {
              id: candidate.id,
              title: candidate.title,
              author: candidate.author,
              workId: candidate.workId,
              editionCount: candidate.editionCount,
              type: candidate.type,
              fileName: candidate.fileName,
            });
          }

          this.linkCandidates.set([...byWork.values()]);
        },
        error: () => {
          this.linkCandidates.set([]);
          this.toast.error('Could not load the library’s books');
        },
      });
  }

  // --- NOTES ---

  /**
   * Saves a new note; `saved` runs once it exists (new [[topics]] included). A
   * failure toasts and leaves the caller's text where it is.
   */
  addNote(content: string, saved?: () => void, topics: readonly string[] = [], page?: number | null) {
    const b = this.book();
    if (!b || (!content.trim() && topics.length === 0) || this.noteSaving()) return;

    this.noteSaving.set(true);
    // A page typed by hand on a paper book (issue #1377): the reader's word, so
    // it is an unverified "physical_page" anchor, the kind the assistant sets.
    const anchor = page
      ? { sourceAnchorKind: 'physical_page', sourceAnchorValue: String(page), anchorVerified: false }
      : {};
    this.notesService
      .create(b.id, { content, ...(topics.length ? { topics: [...topics] } : {}), ...anchor })
      .subscribe({
      next: () => {
        this.noteSaving.set(false);
        this.loadNotes(b.id);
        saved?.();
      },
      error: () => {
        this.noteSaving.set(false);
        this.toast.error('Could not save the note. Try again.');
      },
    });
  }

  /**
   * Saves a quote read from a photo of a paper book's page (issue #1292): the
   * checked text as the quotation, the user's comment as the note, at a page.
   * The photo never leaves the device.
   */
  addPhotoQuote(quote: { text: string; comment: string; page: number | null; topics?: string[] }, saved?: () => void) {
    const b = this.book();
    if (!b || !quote.text.trim() || this.noteSaving()) return;

    this.noteSaving.set(true);
    this.notesService
      .create(b.id, {
        content: quote.comment.trim(),
        ...(quote.topics?.length ? { topics: quote.topics } : {}),
        selectedText: quote.text.trim(),
        captureSource: 'photo',
        sourceAnchorKind: quote.page ? 'physical_page' : 'unknown',
        sourceAnchorValue: quote.page ? String(quote.page) : undefined,
        anchorVerified: false,
      })
      .subscribe({
        next: () => {
          this.noteSaving.set(false);
          this.loadNotes(b.id);
          this.toast.success('Quote saved.');
          saved?.();
        },
        error: () => {
          this.noteSaving.set(false);
          this.toast.error('Could not save the quote. Try again.');
        },
      });
  }

  /** A note changed elsewhere on the page (topics, words): show this version. */
  replaceNote(note: NoteSearchHit) {
    this.notes.update((notes) => notes.map((held) => (held.id === note.id ? note : held)));
  }

  /** A note was deleted from the page. */
  removeNote(noteId: string) {
    this.notes.update((notes) => notes.filter((held) => held.id !== noteId));
  }

  // --- FILES ---

  uploadCover(file: File) {
    const b = this.book();
    if (!b) return;

    this.booksService.uploadCover(b.id, file).subscribe({
      next: (event) => {
        if (event.type === HttpEventType.Response) {
          // The re-read book carries the new cover version, so every cover
          // URL changes with it and no cached copy of the old cover is used.
          this.loadBook(b.id, { background: true });
        }
      },
      error: () => this.toast.error('Could not upload the cover'),
    });
  }

  deleteCover(onSuccess?: () => void) {
    // Confirmed by the caller through ConfirmModal (book-detail.component).
    const b = this.book();
    if (!b || this.removingCover()) return;

    this.removingCover.set(true);
    this.booksService
      .deleteCover(b.id)
      .pipe(finalize(() => this.removingCover.set(false)))
      .subscribe({
        next: () => {
          this.loadBook(b.id, { background: true });
          this.toast.success('Cover removed');
          onSuccess?.();
        },
        error: () => this.toast.error('Could not remove the cover'),
      });
  }

  uploadFile(file: File) {
    const b = this.book();
    if (!b || this.isImporting() || this.uploadingFile()) return;

    this.uploadingFile.set(true);

    // A resumable upload is owned by the root service: navigating away does
    // not throw away the parts already received, and picking the same file
    // again resumes it.
    if (this.bookUploads.supportsResumable()) {
      void this.bookUploads
        .upload(b.id, file, { replace: true })
        .then(() => this.loadBook(b.id, { background: true }))
        .catch((error: unknown) =>
          this.toast.error(describeUploadFailure(error)),
        )
        .finally(() => this.uploadingFile.set(false));
      return;
    }

    this.booksService.uploadFile(b.id, file, true).pipe(
      finalize(() => this.uploadingFile.set(false)),
    ).subscribe({
      next: (event) => {
        if (event.type === HttpEventType.Response) {
          this.loadBook(b.id, { background: true });
        }
      },
      error: (error: unknown) =>
        this.toast.error(describeUploadFailure(error, { resumable: false })),
    });
  }
}
