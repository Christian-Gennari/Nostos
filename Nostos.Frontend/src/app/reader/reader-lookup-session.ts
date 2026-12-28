import { computed, Injectable, signal } from '@angular/core';
import { READING_STATUS_LABEL } from '../core/reading-status';

export type LookupReason = 'lookup' | 'finished';
export type LookupBookFormat = 'epub' | 'pdf' | 'audio';

export interface SavedReadingPlace {
  bookId: string;
  format: LookupBookFormat;
  /** Raw edition location (CFI, PDF page string e.g. "12", or audio seconds string e.g. "120"). Null when unstarted. */
  location: string | null;
  /** Saved percentage (0..100), or null when unstarted. */
  percent: number | null;
  /** Whether THIS edition has a FinishedAt timestamp. */
  editionFinished: boolean;
  /** Whether the book's OVERALL status (across editions) is Finished. */
  bookFinished: boolean;
}

export interface SustainedResumeOffer {
  bookId: string;
  location: string;
  percent: number;
  savedAt: string;
}

export interface PlaceMovedUndoState {
  previousPlace: SavedReadingPlace;
  newLocation: string;
  newPercent: number;
}

export const LOOKUP_SUSTAINED_PAGE_TURNS = 5;
export const LOOKUP_SUSTAINED_AUDIO_SECONDS = 120;
export const LOOKUP_RESUME_OFFER_STORAGE_PREFIX = 'nostos.lookup-resume-offer.';

export interface LookupBookInit {
  bookId: string;
  format: LookupBookFormat;
  location: string | null;
  percent: number | null;
  finishedAt: string | null;
  overallStatus: 'notstarted' | 'reading' | 'finished';
  hasSourceTarget: boolean;
  intent: 'lookup' | 'continue' | null;
}

interface SustainedCandidate {
  bookId: string;
  location: string;
  percent: number;
}

/**
 * Lookup mode for one open book: the state unit that every reader asks before
 * it saves a place.
 *
 * Lookup mode is a read-only visit to another part of the book: it never moves
 * the reader's saved place. A book that is finished opens in finished lookup
 * from every entry point, and a note link into an unstarted book is still a
 * lookup, so it cannot start the book. The reader leaves lookup with Go back,
 * Read from here, or Read again; sustained reading during lookup only offers
 * a resume place for the next normal open, never a silent move.
 */
@Injectable()
export class ReaderLookupSession {
  readonly active = signal(false);
  readonly reason = signal<LookupReason | null>(null);
  readonly savedPlace = signal<SavedReadingPlace | null>(null);
  /** Flips true once per lookup when sustained reading reaches the threshold. */
  readonly emphasizeReadFromHere = signal(false);
  readonly placeMovedUndo = signal<PlaceMovedUndoState | null>(null);
  readonly resumeOffer = signal<SustainedResumeOffer | null>(null);

  readonly hasSavedPlace = computed(() => {
    const place = this.savedPlace();
    return !!place && ((place.percent ?? 0) > 0 || !!place.location);
  });

  readonly isFinishedLookup = computed(() => this.active() && this.reason() === 'finished');

  readonly barLabel = computed(() => {
    if (this.reason() === 'finished') return 'Finished';
    if (!this.hasSavedPlace()) return READING_STATUS_LABEL.notstarted;
    const percent = Math.round(this.savedPlace()?.percent ?? 0);
    return 'Your place: ' + percent + '%';
  });

  private consecutiveForwardTurns = 0;
  private sustainedAudioSeconds = 0;
  private hasEmphasizedThisLookup = false;
  private sustainedCandidate: SustainedCandidate | null = null;

  /** The one gate every reader checks before it writes progress. */
  canSaveProgress(): boolean {
    return !this.active();
  }

  /** The place keeper must not run a position restore during lookup. */
  canRunPlaceKeeper(): boolean {
    return !this.active();
  }

  initializeForBook(params: LookupBookInit): void {
    this.resetTransientLookupState();
    const isFinished = params.overallStatus === 'finished';
    this.savedPlace.set({
      bookId: params.bookId,
      format: params.format,
      location: params.location,
      percent: params.percent,
      editionFinished: !!params.finishedAt,
      bookFinished: isFinished,
    });

    if (isFinished) {
      this.active.set(true);
      this.reason.set('finished');
      return;
    }

    const isLookupLink =
      params.intent === 'lookup' || (params.hasSourceTarget && params.intent === null);
    if (isLookupLink) {
      this.active.set(true);
      this.reason.set('lookup');
      return;
    }

    this.active.set(false);
    this.reason.set(null);

    if (!params.hasSourceTarget && params.intent === null) {
      this.offerStoredResume(params.bookId);
    }
  }

  recordNormalReadingPlace(location: string | null, percent: number | null): void {
    if (this.active()) return;
    const current = this.savedPlace();
    if (!current) return;
    this.savedPlace.set({ ...current, location, percent });
  }

  enterFromInReaderJump(currentPlace?: {
    location: string | null;
    percent: number | null;
  }): boolean {
    if (this.active()) {
      // Keep the original saved place; only restart the forward-turn count.
      this.consecutiveForwardTurns = 0;
      return true;
    }

    if (!this.hasSavedPlace() && !this.placeHasValue(currentPlace)) {
      return false;
    }

    if (this.placeHasValue(currentPlace) && currentPlace) {
      const current = this.savedPlace();
      if (current) {
        this.savedPlace.set({
          ...current,
          location: currentPlace.location,
          percent: currentPlace.percent,
        });
      }
    }

    this.resetTransientLookupState();
    this.active.set(true);
    this.reason.set('lookup');
    return true;
  }

  recordPageTurnDuringLookup(
    direction: 'forward' | 'backward' | 'jump',
    currentLocation: string | null,
    currentPercent: number | null,
    matchesSavedPlace: boolean,
  ): 'ended-at-saved-place' | 'emphasized' | 'none' {
    if (!this.active()) return 'none';

    if (
      this.reason() === 'lookup' &&
      this.hasSavedPlace() &&
      matchesSavedPlace &&
      direction !== 'jump'
    ) {
      this.exitLookup();
      return 'ended-at-saved-place';
    }

    if (this.reason() !== 'lookup') return 'none';

    if (direction === 'forward') {
      this.consecutiveForwardTurns += 1;
    } else {
      this.consecutiveForwardTurns = 0;
    }

    if (this.consecutiveForwardTurns >= LOOKUP_SUSTAINED_PAGE_TURNS) {
      this.captureSustainedCandidate(currentLocation, currentPercent);
      if (!this.hasEmphasizedThisLookup) {
        this.hasEmphasizedThisLookup = true;
        this.emphasizeReadFromHere.set(true);
        return 'emphasized';
      }
    }

    return 'none';
  }

  recordAudioPlaybackDuringLookup(
    deltaSeconds: number,
    currentLocation: string | null,
    currentPercent: number | null,
  ): 'emphasized' | 'none' {
    if (!this.active() || deltaSeconds <= 0) return 'none';
    if (this.reason() !== 'lookup') return 'none';

    this.sustainedAudioSeconds += deltaSeconds;
    if (this.sustainedAudioSeconds >= LOOKUP_SUSTAINED_AUDIO_SECONDS) {
      this.captureSustainedCandidate(currentLocation, currentPercent);
      if (!this.hasEmphasizedThisLookup) {
        this.hasEmphasizedThisLookup = true;
        this.emphasizeReadFromHere.set(true);
        return 'emphasized';
      }
    }

    return 'none';
  }

  endViaGoBack(): SavedReadingPlace | null {
    const place = this.savedPlace();
    this.exitLookup();
    return place;
  }

  endViaReadFromHere(newLocation: string, newPercent: number): PlaceMovedUndoState | null {
    const previousPlace = this.savedPlace();
    this.exitLookup();

    const current = this.savedPlace();
    if (current) {
      this.savedPlace.set({
        ...current,
        location: newLocation,
        percent: newPercent,
      });
    }

    const undo: PlaceMovedUndoState = {
      previousPlace: previousPlace ?? {
        bookId: '',
        format: 'epub',
        location: null,
        percent: null,
        editionFinished: false,
        bookFinished: false,
      },
      newLocation,
      newPercent,
    };
    this.placeMovedUndo.set(undo);
    return undo;
  }

  clearPlaceMovedUndo(): void {
    this.placeMovedUndo.set(null);
  }

  endViaReadAgain(newLocation: string, newPercent: number): void {
    this.exitLookup();
    const current = this.savedPlace();
    if (current) {
      this.savedPlace.set({
        ...current,
        location: newLocation,
        percent: newPercent,
        editionFinished: false,
        bookFinished: false,
      });
    }
  }

  persistSustainedOfferIfNeeded(): void {
    if (!this.active() || this.reason() !== 'lookup') return;
    const candidate = this.sustainedCandidate;
    if (!candidate) return;
    const offer: SustainedResumeOffer = {
      bookId: candidate.bookId,
      location: candidate.location,
      percent: candidate.percent,
      savedAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem(
        LOOKUP_RESUME_OFFER_STORAGE_PREFIX + candidate.bookId,
        JSON.stringify(offer),
      );
    } catch {
      // Storage may be full or unavailable; the offer is best effort.
    }
  }

  dismissResumeOffer(): void {
    this.resumeOffer.set(null);
  }

  consumeResumeOffer(): SustainedResumeOffer | null {
    const offer = this.resumeOffer();
    this.resumeOffer.set(null);
    return offer;
  }

  reset(): void {
    this.active.set(false);
    this.reason.set(null);
    this.savedPlace.set(null);
    this.emphasizeReadFromHere.set(false);
    this.placeMovedUndo.set(null);
    this.resumeOffer.set(null);
    this.consecutiveForwardTurns = 0;
    this.sustainedAudioSeconds = 0;
    this.hasEmphasizedThisLookup = false;
    this.sustainedCandidate = null;
  }

  private exitLookup(): void {
    this.active.set(false);
    this.reason.set(null);
    this.resetSustainedState();
  }

  private resetTransientLookupState(): void {
    this.placeMovedUndo.set(null);
    this.resumeOffer.set(null);
    this.resetSustainedState();
  }

  private resetSustainedState(): void {
    this.consecutiveForwardTurns = 0;
    this.sustainedAudioSeconds = 0;
    this.hasEmphasizedThisLookup = false;
    this.sustainedCandidate = null;
    this.emphasizeReadFromHere.set(false);
  }

  private placeHasValue(place?: { location: string | null; percent: number | null }): boolean {
    if (!place) return false;
    return !!place.location || (place.percent !== null && place.percent > 0);
  }

  private captureSustainedCandidate(
    location: string | null,
    percent: number | null,
  ): void {
    if (location === null || percent === null) return;
    const bookId = this.savedPlace()?.bookId;
    if (!bookId) return;
    this.sustainedCandidate = { bookId, location, percent };
  }

  private offerStoredResume(bookId: string): void {
    const key = LOOKUP_RESUME_OFFER_STORAGE_PREFIX + bookId;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
      if (raw !== null) localStorage.removeItem(key);
    } catch {
      return;
    }
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<SustainedResumeOffer> | null;
      if (
        parsed &&
        typeof parsed.bookId === 'string' &&
        typeof parsed.location === 'string' &&
        typeof parsed.percent === 'number' &&
        typeof parsed.savedAt === 'string' &&
        parsed.bookId === bookId
      ) {
        this.resumeOffer.set({
          bookId: parsed.bookId,
          location: parsed.location,
          percent: parsed.percent,
          savedAt: parsed.savedAt,
        });
      }
    } catch {
      // A malformed offer is ignored; it was already removed above.
    }
  }
}
