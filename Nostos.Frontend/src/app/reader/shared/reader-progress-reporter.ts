import { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Observable, Subject, Subscription } from 'rxjs';
import { catchError, mergeMap, switchMap } from 'rxjs/operators';

/**
 * How long the reader waits after the last page turn before saving the
 * position. One second is the cadence both readers have always used: long
 * enough that a flick through ten pages writes once, short enough that closing
 * the book a moment after reading still keeps the place.
 */
export const READER_PROGRESS_DEBOUNCE_MS = 1000;

export interface ReaderProgressReporterOptions<T> {
  /** Ends the pipeline with the reader; no write can outlive it. */
  destroyRef: DestroyRef;
  /**
   * Whether a position may be written yet. Both readers keep this closed until
   * their opening display (and a saved-position restore) has settled, so the
   * first page laid out can never overwrite the reader's real place.
   */
  isReady: () => boolean;
  /**
   * Whether saving is allowed at all right now. Lookup mode closes this, so a
   * page turned while looking something up can never move the reader's place.
   * Defaults to always open.
   */
  canSave?: () => boolean;
  /**
   * Whether two reports name the same place. A report equal to the previous one
   * is not sent again, so a re-layout that lands on the same page writes nothing.
   */
  isSamePosition: (previous: T, current: T) => boolean;
  /**
   * The API call for one report. It carries the reader's own guards: a report
   * for a book that is no longer open must resolve to `EMPTY`, and a request
   * still in flight when the book changes is cancelled by the reader, not here.
   */
  write: (report: T) => Observable<unknown>;
  /**
   * `switch` (EPUB) cancels a write still in flight when the next position
   * arrives; `merge` (PDF) lets it finish and writes the newer place after it.
   * Both readers behaved this way before the pipeline was shared, and the
   * difference was never deliberate: it is kept so no save changes hands.
   */
  concurrency?: 'switch' | 'merge';
  /** A failed write is logged and the pipeline stays open for the next page. */
  onWriteError?: (error: unknown) => void;
}

/**
 * The debounced reading-progress save both page readers run: report a place as
 * often as the reader likes, and only the last one is written, once, a second
 * after the reader stops.
 *
 * The readers disagreed in the details (EPUB compared the whole report and
 * could cancel its own write, PDF compared the location alone and never
 * cancelled) while agreeing on the shape: a subject, a write barrier, a
 * one-second debounce, a duplicate filter and teardown with the reader. Those
 * parts live here; the barriers and the API calls stay with the reader that
 * knows what its position means (issue #1610).
 *
 * Lookup mode added a second barrier (`canSave`) and control over the pending
 * report: flush it before a jump into lookup, drop it on cancel, and mark a
 * known saved place so returning to it writes nothing.
 */
export class ReaderProgressReporter<T> {
  private readonly reports = new Subject<T>();
  private readonly subscription: Subscription;

  private pending: T | null = null;
  private hasPending = false;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSent: T | null = null;
  private hasLastSent = false;

  constructor(private readonly options: ReaderProgressReporterOptions<T>) {
    const send = (report: T) => this.send(report);
    const writeOne = this.options.concurrency === 'merge' ? mergeMap(send) : switchMap(send);
    this.subscription = this.reports
      .pipe(writeOne, takeUntilDestroyed(this.options.destroyRef))
      .subscribe();
    this.options.destroyRef.onDestroy(() => this.clearPending());
  }

  /** A place the reader has moved to. Safe to call on every page turn. */
  report(report: T): void {
    if (!this.canWriteNow()) return;
    this.pending = report;
    this.hasPending = true;
    this.clearTimer();
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      const next = this.takePending();
      if (next === null) return;
      if (!this.canWriteNow()) return;
      this.dispatch(next);
    }, READER_PROGRESS_DEBOUNCE_MS);
  }

  /**
   * Writes the report still waiting in the debounce window, right now, when
   * saving is open and the place is new. Returns true only when a write was
   * started for it.
   */
  flushPending(): boolean {
    if (!this.hasPending) return false;
    if (!this.canWriteNow()) return false;
    const next = this.takePending();
    if (next === null) return false;
    if (this.hasLastSent && this.isSame(next, this.lastSent as T)) return false;
    this.dispatch(next);
    return true;
  }

  /** Drops the report waiting in the debounce window without writing it. */
  cancelPending(): void {
    this.clearTimer();
    this.pending = null;
    this.hasPending = false;
  }

  /**
   * Records a place already known to be saved (for example the place restored
   * by Go back), so reporting that same place again writes nothing.
   */
  markPositionSaved(report: T): void {
    this.cancelPending();
    this.lastSent = report;
    this.hasLastSent = true;
  }

  /** Stop writing; the reader is going away. */
  dispose(): void {
    this.cancelPending();
    this.subscription.unsubscribe();
    this.reports.complete();
  }

  private canWriteNow(): boolean {
    return this.options.isReady() && (this.options.canSave ? this.options.canSave() : true);
  }

  private isSame(previous: T, current: T): boolean {
    return this.options.isSamePosition(previous, current);
  }

  private takePending(): T | null {
    this.clearTimer();
    const next = this.hasPending ? (this.pending as T) : null;
    this.pending = null;
    this.hasPending = false;
    return next;
  }

  private clearTimer(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  private clearPending(): void {
    this.clearTimer();
    this.pending = null;
    this.hasPending = false;
  }

  private dispatch(report: T): void {
    if (this.hasLastSent && this.isSame(this.lastSent as T, report)) return;
    this.lastSent = report;
    this.hasLastSent = true;
    this.reports.next(report);
  }

  private send(report: T): Observable<unknown> {
    if (!this.canWriteNow()) return EMPTY;
    return this.options.write(report).pipe(
      catchError((error) => {
        // A failed save must not close the stream: the next page still writes.
        if (this.options.onWriteError) this.options.onWriteError(error);
        return EMPTY;
      }),
    );
  }
}
