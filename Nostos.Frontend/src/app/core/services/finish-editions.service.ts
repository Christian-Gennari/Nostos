/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, ReplaySubject, Subscriber, forkJoin, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import type { Book } from '../dtos/book.dtos';
import {
  finishEditionsPrompt,
  finishTargetIds,
  type FinishEditionsChoice,
  type FinishEditionsPrompt,
  type FinishedEditionUpdate,
} from '../finish-editions';
import { BooksService } from './books.service';

/** The handled-locally marker so screens do not re-read what this write already patched. */
const HANDLED = { handledLocally: true } as const;

export interface PendingFinishEditions {
  book: Book;
  prompt: FinishEditionsPrompt;
}

/** What one "Finish all editions" call settled on, after every PUT answered. */
export interface FinishAllOutcome {
  updates: FinishedEditionUpdate[];
  failedIds: string[];
}

interface FinishEditionsRequest extends PendingFinishEditions {
  subscriber: Subscriber<FinishEditionsChoice>;
}

/**
 * The one way a screen asks whether to finish a work's other editions too.
 * The modal is hosted once at the app root; a call site subscribes to `ask()`,
 * receives the reader's choice, and owns applying it to its own screen. With
 * no unfinished other edition, `ask()` answers "only" at once and no modal
 * opens.
 */
@Injectable({ providedIn: 'root' })
export class FinishEditionsService {
  private readonly booksService = inject(BooksService);

  private readonly request = signal<FinishEditionsRequest | null>(null);

  /** What the root-hosted modal shows; null while nothing is asked. */
  readonly pending = computed<PendingFinishEditions | null>(() => {
    const request = this.request();
    return request ? { book: request.book, prompt: request.prompt } : null;
  });
  readonly isOpen = computed(() => this.request() !== null);

  /**
   * Asks the reader what to do after an edition flips to Finished. Emits and
   * completes with `'only'` immediately when no other edition is unfinished.
   * Unsubscribing (for example, destroying the subscribing screen) closes the
   * dialog.
   */
  ask(book: Book): Observable<FinishEditionsChoice> {
    const prompt = finishEditionsPrompt(book);
    if (!prompt) return of('only');

    if (this.request()) this.resolve('cancel');

    return new Observable<FinishEditionsChoice>((subscriber) => {
      const request: FinishEditionsRequest = { book, prompt, subscriber };
      this.request.set(request);
      return () => {
        if (this.request() === request) this.request.set(null);
      };
    });
  }

  /** Answers the open question: "all", "only", or dismissal/cancel. */
  resolve(choice: FinishEditionsChoice): void {
    const request = this.request();
    if (!request) return;
    this.request.set(null);
    request.subscriber.next(choice);
    request.subscriber.complete();
  }

  /**
   * Finishes this edition and every unfinished other edition in parallel, one
   * PUT each. Every request settles before the outcome is emitted, and the
   * service owns the subscriptions, so leaving the screen does not cancel a
   * write that is already on its way. The caller applies the optimistic state
   * and reconciles from the returned per-edition answers.
   */
  finishAll(book: Book): Observable<FinishAllOutcome> {
    const outcome = new ReplaySubject<FinishAllOutcome>(1);
    const requests = finishTargetIds(book).map((id) =>
      this.booksService.update(id, { isFinished: true }, HANDLED).pipe(
        map((updated) => ({ id, updated })),
        catchError(() => of({ id, updated: null })),
      ),
    );

    forkJoin(requests).subscribe((results) => {
      outcome.next({
        updates: results
          .filter((result): result is { id: string; updated: Book } => result.updated !== null)
          .map((result) => ({ id: result.id, book: result.updated })),
        failedIds: results.filter((result) => result.updated === null).map((result) => result.id),
      });
      outcome.complete();
    });

    return outcome.asObservable();
  }
}
