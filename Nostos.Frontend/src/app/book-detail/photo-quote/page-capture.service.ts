import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { Note } from '../../core/dtos/note.dtos';
import { NotesService } from '../../core/services/notes.service';
import { ToastService } from '../../core/services/toast.service';
import { OcrWord, PageOcrService, printedPage, selectionText } from './page-ocr';

/** What became of a capture: `saved`, or why its passage could not be placed. */
export type PageCaptureOutcome =
  | 'saved'
  | 'page_not_found'
  | 'no_digital_edition'
  | 'text_not_ready'
  | 'passage_unclear';

interface PageCaptureResponse {
  outcome: PageCaptureOutcome;
  note: Note | null;
}

/** A photographed page being read on the device while the person speaks. */
export interface PageReading {
  photo: Blob;
  words: Promise<OcrWord[]>;
}

/** One capture, from Save until it is saved, or handed back to be done by hand. */
export interface PageCaptureJob {
  bookId: string;
  reading: PageReading;
  /** What the person said or typed about the page. */
  words: string;
  spoken: boolean;
  page: number | null;
  state: 'working' | 'needs-you';
  /** Why it needs the person, in one sentence. */
  reason: string;
}

export interface PageCaptureRequest {
  bookId: string;
  words: string;
  spoken: boolean;
  /** The page typed by the person, or null when they left it alone. */
  typedPage: number | null;
  /** The page the book is at: a hint for reading the printed number. */
  currentPage: number | null;
  pageCount: number | null;
  /** Paper has a printed page to save; an ebook has none. */
  paper: boolean;
}

const REASONS: Record<Exclude<PageCaptureOutcome, 'saved'>, string> = {
  page_not_found: 'This page does not match the ebook in your library. It may be another translation.',
  no_digital_edition: 'Nostos needs an ebook edition of this book to find the passage by itself.',
  text_not_ready: 'The ebook of this book is still being prepared.',
  passage_unclear: 'Nostos could not tell which passage you meant.',
};

/**
 * One photo and a few words, saved while the person reads on (issue #2078).
 * The photo is read on the device; only its text and the person's words are
 * sent. App-wide, so a capture finishes when the book page is left.
 *
 * What was said is never dropped: a capture that cannot be placed waits as
 * `needs-you` until the person picks the passage or discards it.
 */
@Injectable({ providedIn: 'root' })
export class PageCaptureService {
  private readonly http = inject(HttpClient);
  private readonly ocr = inject(PageOcrService);
  private readonly notes = inject(NotesService);
  private readonly toast = inject(ToastService);

  readonly jobs = signal<readonly PageCaptureJob[]>([]);

  /** The book whose notes last changed here, and a count so each change is seen. */
  readonly changed = signal<{ bookId: string; count: number } | null>(null);

  /** The book whose page is open. Its waiting captures show there, so no message covers them. */
  readonly shownBook = signal<string | null>(null);

  /** Starts reading a photo at once, so the text is there when the words are. */
  read(photo: Blob, language: string): PageReading {
    const words = this.ocr.read(photo, language, () => {});
    // Awaited on save. A failure before that is not an unhandled one.
    words.catch(() => {});
    return { photo, words };
  }

  async capture(reading: PageReading, request: PageCaptureRequest): Promise<void> {
    let job: PageCaptureJob = {
      bookId: request.bookId,
      reading,
      words: request.words.trim(),
      spoken: request.spoken,
      page: request.typedPage ?? (request.paper ? request.currentPage : null),
      state: 'working',
      reason: '',
    };
    this.jobs.update((jobs) => [...jobs, job]);
    const update = (change: Partial<PageCaptureJob>) => {
      const next = { ...job, ...change };
      this.jobs.update((jobs) => jobs.map((held) => (held === job ? next : held)));
      job = next;
    };

    let words: OcrWord[];
    try {
      words = await reading.words;
    } catch (error) {
      console.warn('Page capture: reading the page failed', error);
      words = [];
    }

    if (words.length === 0) {
      this.handBack(request.bookId, update, 'No text could be read from the photo.');
      return;
    }

    // The number on the page itself beats the place the book was left at.
    if (request.paper && request.typedPage === null) {
      update({ page: printedPage(words, request.currentPage, request.pageCount) ?? request.currentPage });
    }

    try {
      const response = await firstValueFrom(
        this.http.post<PageCaptureResponse>(`/api/books/${request.bookId}/page-captures`, {
          pageText: selectionText(words, 0, words.length - 1).slice(0, 20_000),
          words: job.words,
          page: job.page,
          spoken: request.spoken,
          clientId: 'web',
          idempotencyKey: crypto.randomUUID(),
        }),
      );
      if (response.outcome === 'saved' && response.note) {
        this.discard(job);
        this.saved(request.bookId, response.note);
      } else {
        this.handBack(request.bookId, update, REASONS[response.outcome as keyof typeof REASONS] ?? REASONS.passage_unclear);
      }
    } catch {
      this.handBack(request.bookId, update, 'Nostos could not reach the AI service.');
    }
  }

  /** The person finished it by hand, or let it go. */
  discard(job: PageCaptureJob): void {
    this.jobs.update((jobs) => jobs.filter((held) => held !== job));
  }

  private handBack(bookId: string, update: (change: Partial<PageCaptureJob>) => void, reason: string): void {
    update({ state: 'needs-you', reason });
    if (bookId === this.shownBook()) return;
    this.toast.info('Your photo quote needs you. It is waiting on the book’s page.');
  }

  private saved(bookId: string, note: Note): void {
    this.touch(bookId);
    this.toast.success(`Saved: “${opening(note.selectedText ?? note.content)}”`, {
      label: 'Undo',
      run: () =>
        this.notes.delete(note.id).subscribe({
          next: () => this.touch(bookId),
          error: () => this.toast.error('Could not remove the quote. Try again.'),
        }),
    });
  }

  private touch(bookId: string): void {
    this.changed.update((last) => ({ bookId, count: (last?.count ?? 0) + 1 }));
  }
}

/** The first words of a quote, enough to recognise it by. */
export function opening(text: string, words = 7): string {
  const all = text.trim().split(/\s+/);
  return all.length <= words ? all.join(' ') : `${all.slice(0, words).join(' ')}…`;
}
