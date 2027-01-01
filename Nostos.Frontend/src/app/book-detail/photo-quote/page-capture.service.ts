import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { Note } from '../../core/dtos/note.dtos';
import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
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
  /** The quote was read from the photo, not taken from an edition. */
  readFromPhoto?: boolean;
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
  /**
   * `check`: saved, but its words come from the photo and nobody compared them yet.
   * `saved`: saved while its dialog was open, which shows it and lets it go.
   */
  state: 'working' | 'needs-you' | 'check' | 'saved';
  /** Why it needs the person, in one sentence. */
  reason: string;
  /** Reading the photo with AI could still work, and the person has not turned that on. */
  photoCouldHelp: boolean;
  /** What was asked, to ask it again. */
  request: PageCaptureRequest;
  /** The saved note, in `check` and `saved`. */
  note?: Note;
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

/** The page is in no edition here, so only the photo itself holds the passage. */
const NOT_IN_AN_EDITION: readonly PageCaptureOutcome[] = ['page_not_found', 'no_digital_edition', 'text_not_ready'];

const NO_TEXT = 'No text could be read from the photo.';

/** How long a photo waits in memory to be compared with its saved quote. */
const CHECK_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * One photo and a few words, saved while the person reads on (issue #2078).
 * The photo is read on the device, and its text and the person's words are
 * sent. The photo itself follows only when no edition holds the page and the
 * person turned that on (issue #2079). It is never stored: it lives in this
 * page's memory until the quote is checked. App-wide, so a capture finishes when the book page is left.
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
  private readonly preferences = inject(LibraryPreferencesService);

  readonly jobs = signal<readonly PageCaptureJob[]>([]);

  /** The book whose notes last changed here, and a count so each change is seen. */
  readonly changed = signal<{ bookId: string; count: number } | null>(null);

  /** The book whose page is open. Its waiting captures show there, so no message covers them. */
  readonly shownBook = signal<string | null>(null);

  /** The photo whose dialog is open. What happens to it shows there, so no message says it too. */
  readonly watched = signal<PageReading | null>(null);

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
      photoCouldHelp: false,
      request,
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

    // The number on the page itself beats the place the book was left at.
    const printed = request.paper
      ? (request.typedPage ?? printedPage(words, request.currentPage, request.pageCount))
      : null;
    update({ page: printed ?? job.page });

    const idempotencyKey = crypto.randomUUID();
    const send = (change: { page: number | null; photo?: string }) =>
      firstValueFrom(
        this.http.post<PageCaptureResponse>(`/api/books/${request.bookId}/page-captures`, {
          pageText: selectionText(words, 0, words.length - 1).slice(0, 20_000),
          words: job.words,
          spoken: request.spoken,
          clientId: 'web',
          idempotencyKey,
          ...change,
        }),
      );

    let photoSent = false;
    try {
      let response = words.length > 0 ? await send({ page: job.page }) : null;
      if (!response || NOT_IN_AN_EDITION.includes(response.outcome)) {
        if (!this.preferences.pagePhotosToAi()) {
          update({ photoCouldHelp: true });
          this.handBack(request.bookId, update, response ? reasonFor(response.outcome) : NO_TEXT);
          return;
        }
        photoSent = true;
        // Only a page that was read or typed: the model can see the number itself.
        response = await send({ page: printed, photo: await this.ocr.forAi(reading.photo) });
      }
      if (response.outcome !== 'saved' || !response.note) {
        this.handBack(request.bookId, update, reasonFor(response.outcome));
        return;
      }
      const seen = this.watched() === reading;
      if (response.readFromPhoto) {
        update({ state: 'check', note: response.note });
        const waiting = job;
        setTimeout(() => this.discard(waiting), CHECK_FOR_MS);
      } else if (seen) {
        update({ state: 'saved', note: response.note });
      } else {
        this.discard(job);
      }
      this.touch(request.bookId);
      if (!seen) this.announce(response.note, job);
    } catch {
      this.handBack(
        request.bookId,
        update,
        photoSent ? 'The AI service could not read the photo.' : 'Nostos could not reach the AI service.',
      );
    }
  }

  /** The person turns on reading photos with AI, from a capture that needs it. */
  readWithAi(job: PageCaptureJob): void {
    this.preferences.setPagePhotosToAi(true);
    this.discard(job);
    void this.capture(job.reading, job.request);
  }

  /** The person compared the quote with the photo. The photo is let go here. */
  checked(job: PageCaptureJob, quote: string): void {
    const note = job.note;
    if (!note || quote.trim() === (note.selectedText ?? '').trim()) {
      this.discard(job);
      return;
    }
    this.notes
      .update(note.id, { content: note.content, selectedText: quote.trim(), baseUpdatedAt: note.updatedAt })
      .subscribe({
        next: () => {
          this.discard(job);
          this.touch(job.bookId);
        },
        error: () => this.toast.error('Could not change the quote. Try again from the note itself.'),
      });
  }

  /** Another passage was kept in place of the one this capture saved. */
  replaced(job: PageCaptureJob): void {
    this.discard(job);
    if (job.note) this.remove(job.note, job.bookId);
  }

  /** The person finished it by hand, or let it go. */
  discard(job: PageCaptureJob): void {
    this.jobs.update((jobs) => jobs.filter((held) => held !== job));
  }

  private handBack(bookId: string, update: (change: Partial<PageCaptureJob>) => void, reason: string): void {
    update({ state: 'needs-you', reason });
    // With the dialog open, or on the book's page, it is already in sight.
    if (bookId === this.shownBook()) return;
    this.toast.info('Your photo quote needs you. It is waiting on the book’s page.');
  }

  private announce(note: Note, job: PageCaptureJob): void {
    this.toast.success(`Saved: “${opening(note.selectedText ?? note.content)}”`, {
      label: 'Undo',
      run: () => {
        this.discard(job);
        this.remove(note, job.bookId);
      },
    });
  }

  private remove(note: Note, bookId: string): void {
    this.notes.delete(note.id).subscribe({
      next: () => this.touch(bookId),
      error: () => this.toast.error('Could not remove the quote. Try again.'),
    });
  }

  private touch(bookId: string): void {
    this.changed.update((last) => ({ bookId, count: (last?.count ?? 0) + 1 }));
  }
}

function reasonFor(outcome: PageCaptureOutcome): string {
  return REASONS[outcome as keyof typeof REASONS] ?? REASONS.passage_unclear;
}

/** The first words of a quote, enough to recognise it by. */
export function opening(text: string, words = 7): string {
  const all = text.trim().split(/\s+/);
  return all.length <= words ? all.join(' ') : `${all.slice(0, words).join(' ')}…`;
}
