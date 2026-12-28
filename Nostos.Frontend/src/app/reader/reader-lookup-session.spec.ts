import {
  LOOKUP_RESUME_OFFER_STORAGE_PREFIX,
  LOOKUP_SUSTAINED_AUDIO_SECONDS,
  LOOKUP_SUSTAINED_PAGE_TURNS,
  ReaderLookupSession,
  type LookupBookInit,
} from './reader-lookup-session';

function init(overrides: Partial<LookupBookInit> = {}): LookupBookInit {
  return {
    bookId: 'book-1',
    format: 'epub',
    location: 'epubcfi(/6/14!/4/2/2)',
    percent: 42,
    finishedAt: null,
    overallStatus: 'reading',
    hasSourceTarget: false,
    intent: null,
    ...overrides,
  };
}

describe('ReaderLookupSession', () => {
  let session: ReaderLookupSession;

  beforeEach(() => {
    localStorage.clear();
    session = new ReaderLookupSession();
  });

  afterEach(() => {
    session.reset();
    localStorage.clear();
  });

  describe('entry rules', () => {
    it('opens normally for a started book with no lookup entry', () => {
      session.initializeForBook(init());

      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.canSaveProgress()).toBe(true);
      expect(session.canRunPlaceKeeper()).toBe(true);
      expect(session.savedPlace()).toEqual({
        bookId: 'book-1',
        format: 'epub',
        location: 'epubcfi(/6/14!/4/2/2)',
        percent: 42,
        editionFinished: false,
        bookFinished: false,
      });
      expect(session.barLabel()).toBe('Your place: 42%');
    });

    it('rounds the saved percent in the bar label', () => {
      session.initializeForBook(init({ percent: 42.6 }));
      expect(session.barLabel()).toBe('Your place: 43%');
    });

    it('shows Not started for an unstarted book opened normally', () => {
      session.initializeForBook(init({ location: null, percent: null, overallStatus: 'notstarted' }));

      expect(session.active()).toBe(false);
      expect(session.hasSavedPlace()).toBe(false);
      expect(session.barLabel()).toBe('Not started');
    });

    it('enters finished lookup from a normal open of a finished book', () => {
      session.initializeForBook(
        init({ overallStatus: 'finished', finishedAt: '2026-01-02T00:00:00Z', percent: 100 }),
      );

      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('finished');
      expect(session.isFinishedLookup()).toBe(true);
      expect(session.canSaveProgress()).toBe(false);
      expect(session.canRunPlaceKeeper()).toBe(false);
      expect(session.barLabel()).toBe('Finished');
      expect(session.savedPlace()?.editionFinished).toBe(true);
      expect(session.savedPlace()?.bookFinished).toBe(true);
    });

    it('enters finished lookup from a continue intent too', () => {
      session.initializeForBook(init({ overallStatus: 'finished', intent: 'continue' }));

      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('finished');
    });

    it('enters finished lookup from a lookup link too', () => {
      session.initializeForBook(
        init({ overallStatus: 'finished', hasSourceTarget: true, intent: 'lookup' }),
      );

      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('finished');
    });

    it('enters finished lookup even when the book is unstarted but overall finished', () => {
      session.initializeForBook(
        init({ overallStatus: 'finished', location: null, percent: null }),
      );

      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('finished');
      expect(session.barLabel()).toBe('Finished');
    });

    it('enters lookup for a note link into an unstarted book and blocks saving', () => {
      session.initializeForBook(
        init({
          location: null,
          percent: null,
          overallStatus: 'notstarted',
          hasSourceTarget: true,
          intent: 'lookup',
        }),
      );

      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('lookup');
      expect(session.isFinishedLookup()).toBe(false);
      expect(session.canSaveProgress()).toBe(false);
      expect(session.canRunPlaceKeeper()).toBe(false);
      expect(session.hasSavedPlace()).toBe(false);
      expect(session.barLabel()).toBe('Not started');
    });

    it('treats a source target with missing intent as a lookup link', () => {
      session.initializeForBook(init({ hasSourceTarget: true, intent: null }));

      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('lookup');
    });

    it('does not load a stored resume offer for a lookup link', () => {
      localStorage.setItem(
        LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1',
        JSON.stringify({
          bookId: 'book-1',
          location: 'epubcfi(/6/20!/4/2)',
          percent: 70,
          savedAt: '2026-01-01T00:00:00Z',
        }),
      );

      session.initializeForBook(init({ hasSourceTarget: true, intent: 'lookup' }));

      expect(session.resumeOffer()).toBeNull();
      expect(localStorage.getItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1')).not.toBeNull();
    });
  });

  describe('in-reader jumps', () => {
    it('does not enter lookup for an in-reader jump in an unstarted book', () => {
      session.initializeForBook(
        init({ location: null, percent: null, overallStatus: 'notstarted' }),
      );

      expect(
        session.enterFromInReaderJump({ location: null, percent: null }),
      ).toBe(false);
      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.canSaveProgress()).toBe(true);
    });

    it('does not enter lookup for a jump with no current place in an unstarted book', () => {
      session.initializeForBook(
        init({ location: null, percent: null, overallStatus: 'notstarted' }),
      );

      expect(session.enterFromInReaderJump()).toBe(false);
      expect(session.active()).toBe(false);
    });

    it('enters lookup for an in-reader jump in a started book', () => {
      session.initializeForBook(init());

      expect(session.enterFromInReaderJump({ location: 'epubcfi(/6/40!/4/2)', percent: 88 })).toBe(
        true,
      );
      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('lookup');
      expect(session.savedPlace()?.location).toBe('epubcfi(/6/40!/4/2)');
      expect(session.savedPlace()?.percent).toBe(88);
    });

    it('keeps the original saved place across multiple in-reader jumps', () => {
      session.initializeForBook(init({ location: 'cfi-saved', percent: 42 }));

      session.enterFromInReaderJump({ location: 'cfi-flushed', percent: 45 });
      expect(session.savedPlace()?.location).toBe('cfi-flushed');

      expect(session.enterFromInReaderJump({ location: 'cfi-lookup-1', percent: 80 })).toBe(true);
      expect(session.enterFromInReaderJump({ location: 'cfi-lookup-2', percent: 90 })).toBe(true);

      expect(session.savedPlace()?.location).toBe('cfi-flushed');
      expect(session.savedPlace()?.percent).toBe(45);
    });

    it('resets the forward turn count on a repeated jump', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();

      for (let i = 0; i < LOOKUP_SUSTAINED_PAGE_TURNS - 1; i++) {
        session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 50 + i, false);
      }
      session.enterFromInReaderJump();

      expect(
        session.recordPageTurnDuringLookup('forward', 'cfi-next', 60, false),
      ).toBe('none');
      expect(session.emphasizeReadFromHere()).toBe(false);
    });
  });

  describe('page turns during lookup', () => {
    it('returns none when not active', () => {
      session.initializeForBook(init());
      expect(
        session.recordPageTurnDuringLookup('forward', 'cfi', 42, false),
      ).toBe('none');
    });

    it('ends lookup automatically when paging back onto the saved place', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();

      // Programmatic jump onto the saved place does not auto-end lookup.
      expect(
        session.recordPageTurnDuringLookup('jump', 'cfi-saved', 42, true),
      ).toBe('none');
      expect(session.active()).toBe(true);

      expect(
        session.recordPageTurnDuringLookup('backward', 'cfi-saved', 42, true),
      ).toBe('ended-at-saved-place');
      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.canSaveProgress()).toBe(true);
    });

    it('does not auto-end a finished lookup at the saved place', () => {
      session.initializeForBook(
        init({ overallStatus: 'finished', finishedAt: '2026-01-02T00:00:00Z' }),
      );

      expect(
        session.recordPageTurnDuringLookup('backward', 'cfi-saved', 100, true),
      ).toBe('none');
      expect(session.active()).toBe(true);
      expect(session.reason()).toBe('finished');
    });

    it('emphasizes Read from here once after five forward turns', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();

      for (let i = 1; i < LOOKUP_SUSTAINED_PAGE_TURNS; i++) {
        expect(
          session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 50 + i, false),
        ).toBe('none');
        expect(session.emphasizeReadFromHere()).toBe(false);
      }

      expect(
        session.recordPageTurnDuringLookup(
          'forward',
          'cfi-' + LOOKUP_SUSTAINED_PAGE_TURNS,
          50 + LOOKUP_SUSTAINED_PAGE_TURNS,
          false,
        ),
      ).toBe('emphasized');
      expect(session.emphasizeReadFromHere()).toBe(true);

      expect(
        session.recordPageTurnDuringLookup('forward', 'cfi-later', 70, false),
      ).toBe('none');
      expect(session.emphasizeReadFromHere()).toBe(true);
    });

    it('resets the forward count on a backward turn or jump', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();

      for (let i = 0; i < 4; i++) {
        session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 50, false);
      }
      session.recordPageTurnDuringLookup('backward', 'cfi-back', 49, false);
      expect(session.recordPageTurnDuringLookup('forward', 'cfi-next', 50, false)).toBe('none');

      for (let i = 0; i < 3; i++) {
        session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 50, false);
      }
      session.recordPageTurnDuringLookup('jump', 'cfi-jump', 60, false);
      expect(session.recordPageTurnDuringLookup('forward', 'cfi-next', 50, false)).toBe('none');
      expect(session.emphasizeReadFromHere()).toBe(false);
    });

    it('does not move the saved place during lookup', () => {
      session.initializeForBook(init({ location: 'cfi-saved', percent: 42 }));
      session.enterFromInReaderJump();

      for (let i = 0; i < 8; i++) {
        session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 60 + i, false);
      }

      expect(session.savedPlace()?.location).toBe('cfi-saved');
      expect(session.savedPlace()?.percent).toBe(42);
      expect(session.active()).toBe(true);
    });
  });

  describe('audio playback during lookup', () => {
    it('emphasizes after two minutes of playback', () => {
      session.initializeForBook(init({ format: 'audio', location: '120', percent: 42 }));
      session.enterFromInReaderJump();

      expect(
        session.recordAudioPlaybackDuringLookup(60, '180', 50),
      ).toBe('none');
      expect(
        session.recordAudioPlaybackDuringLookup(LOOKUP_SUSTAINED_AUDIO_SECONDS - 60 - 1, '240', 60),
      ).toBe('none');
      expect(session.emphasizeReadFromHere()).toBe(false);

      expect(session.recordAudioPlaybackDuringLookup(1, '241', 60)).toBe('emphasized');
      expect(session.emphasizeReadFromHere()).toBe(true);

      expect(session.recordAudioPlaybackDuringLookup(10, '251', 65)).toBe('none');
      expect(session.emphasizeReadFromHere()).toBe(true);
    });

    it('ignores playback when not active or with a non-positive delta', () => {
      session.initializeForBook(init({ format: 'audio' }));
      expect(session.recordAudioPlaybackDuringLookup(LOOKUP_SUSTAINED_AUDIO_SECONDS, '1', 1)).toBe(
        'none',
      );
      expect(session.emphasizeReadFromHere()).toBe(false);

      session.enterFromInReaderJump();
      expect(session.recordAudioPlaybackDuringLookup(0, '1', 1)).toBe('none');
      expect(session.recordAudioPlaybackDuringLookup(-10, '1', 1)).toBe('none');
      expect(session.emphasizeReadFromHere()).toBe(false);
    });
  });

  describe('sustained resume offer', () => {
    function reachSustainedPage(session: ReaderLookupSession): void {
      for (let i = 0; i < LOOKUP_SUSTAINED_PAGE_TURNS; i++) {
        session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 50 + i, false);
      }
    }

    it('persists a resume offer on leave after sustained reading', () => {
      session.initializeForBook(init({ location: 'cfi-saved', percent: 42 }));
      session.enterFromInReaderJump();
      reachSustainedPage(session);

      session.persistSustainedOfferIfNeeded();

      const raw = localStorage.getItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1');
      expect(raw).not.toBeNull();
      const offer = JSON.parse(raw as string);
      expect(offer.bookId).toBe('book-1');
      expect(offer.location).toBe('cfi-4');
      expect(offer.percent).toBe(54);
      expect(typeof offer.savedAt).toBe('string');
    });

    it('does not persist an offer when the threshold was not reached', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();
      for (let i = 0; i < LOOKUP_SUSTAINED_PAGE_TURNS - 1; i++) {
        session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 50, false);
      }

      session.persistSustainedOfferIfNeeded();

      expect(localStorage.getItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1')).toBeNull();
    });

    it('does not persist an offer after Go back or when not active', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();
      reachSustainedPage(session);

      session.endViaGoBack();
      session.persistSustainedOfferIfNeeded();
      expect(localStorage.getItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1')).toBeNull();
    });

    it('does not persist an offer during finished lookup', () => {
      session.initializeForBook(
        init({ overallStatus: 'finished', finishedAt: '2026-01-02T00:00:00Z' }),
      );
      session.persistSustainedOfferIfNeeded();
      expect(localStorage.getItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1')).toBeNull();
    });

    it('offers the stored resume offer once on the next normal open', () => {
      localStorage.setItem(
        LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1',
        JSON.stringify({
          bookId: 'book-1',
          location: 'cfi-4',
          percent: 54,
          savedAt: '2026-01-01T00:00:00Z',
        }),
      );

      session.initializeForBook(init());

      expect(session.resumeOffer()).toEqual({
        bookId: 'book-1',
        location: 'cfi-4',
        percent: 54,
        savedAt: '2026-01-01T00:00:00Z',
      });
      expect(localStorage.getItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1')).toBeNull();

      // Opening the book again later shows no offer.
      session.reset();
      session.initializeForBook(init());
      expect(session.resumeOffer()).toBeNull();
    });

    it('dismisses and consumes the resume offer', () => {
      localStorage.setItem(
        LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1',
        JSON.stringify({
          bookId: 'book-1',
          location: 'cfi-4',
          percent: 54,
          savedAt: '2026-01-01T00:00:00Z',
        }),
      );
      session.initializeForBook(init());

      session.dismissResumeOffer();
      expect(session.resumeOffer()).toBeNull();

      session.reset();
      localStorage.setItem(
        LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1',
        JSON.stringify({
          bookId: 'book-1',
          location: 'cfi-4',
          percent: 54,
          savedAt: '2026-01-01T00:00:00Z',
        }),
      );
      session.initializeForBook(init());
      const consumed = session.consumeResumeOffer();
      expect(consumed?.location).toBe('cfi-4');
      expect(session.resumeOffer()).toBeNull();
      expect(session.consumeResumeOffer()).toBeNull();
    });

    it('ignores and removes a malformed stored offer', () => {
      localStorage.setItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1', 'not-json');
      session.initializeForBook(init());

      expect(session.resumeOffer()).toBeNull();
      expect(localStorage.getItem(LOOKUP_RESUME_OFFER_STORAGE_PREFIX + 'book-1')).toBeNull();
    });
  });

  describe('leaving lookup', () => {
    it('Go back returns the saved place and leaves lookup', () => {
      session.initializeForBook(init({ location: 'cfi-saved', percent: 42 }));
      session.enterFromInReaderJump();
      session.recordPageTurnDuringLookup('forward', 'cfi-lookup', 80, false);

      const place = session.endViaGoBack();

      expect(place?.location).toBe('cfi-saved');
      expect(place?.percent).toBe(42);
      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.canSaveProgress()).toBe(true);
      expect(session.savedPlace()?.location).toBe('cfi-saved');
    });

    it('Read from here moves the place and offers Undo', () => {
      session.initializeForBook(init({ location: 'cfi-saved', percent: 42 }));
      session.enterFromInReaderJump();

      const undo = session.endViaReadFromHere('cfi-new', 75);

      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.emphasizeReadFromHere()).toBe(false);
      expect(session.savedPlace()?.location).toBe('cfi-new');
      expect(session.savedPlace()?.percent).toBe(75);
      expect(undo?.previousPlace.location).toBe('cfi-saved');
      expect(undo?.previousPlace.percent).toBe(42);
      expect(undo?.newLocation).toBe('cfi-new');
      expect(undo?.newPercent).toBe(75);
      expect(session.placeMovedUndo()).toEqual(undo);

      session.clearPlaceMovedUndo();
      expect(session.placeMovedUndo()).toBeNull();
    });

    it('Read from here keeps the previous book flags', () => {
      session.initializeForBook(init({ finishedAt: '2026-01-02T00:00:00Z', overallStatus: 'reading' }));
      session.enterFromInReaderJump();

      session.endViaReadFromHere('cfi-new', 60);

      expect(session.savedPlace()?.editionFinished).toBe(true);
      expect(session.savedPlace()?.bookFinished).toBe(false);
    });

    it('Read again clears the finished flags and moves the place', () => {
      session.initializeForBook(
        init({ overallStatus: 'finished', finishedAt: '2026-01-02T00:00:00Z' }),
      );

      session.endViaReadAgain('cfi-start', 1);

      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.emphasizeReadFromHere()).toBe(false);
      expect(session.savedPlace()).toEqual({
        bookId: 'book-1',
        format: 'epub',
        location: 'cfi-start',
        percent: 1,
        editionFinished: false,
        bookFinished: false,
      });
    });

    it('Read again after sustained emphasis resets the emphasis', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();
      for (let i = 0; i < LOOKUP_SUSTAINED_PAGE_TURNS; i++) {
        session.recordPageTurnDuringLookup('forward', 'cfi-' + i, 50 + i, false);
      }
      expect(session.emphasizeReadFromHere()).toBe(true);

      session.endViaReadAgain('cfi-start', 1);

      expect(session.emphasizeReadFromHere()).toBe(false);
      expect(session.active()).toBe(false);
    });
  });

  describe('normal reading place', () => {
    it('updates the saved place during normal reading', () => {
      session.initializeForBook(init());
      session.recordNormalReadingPlace('cfi-2', 45);

      expect(session.savedPlace()).toEqual({
        bookId: 'book-1',
        format: 'epub',
        location: 'cfi-2',
        percent: 45,
        editionFinished: false,
        bookFinished: false,
      });
    });

    it('ignores normal-reading updates during lookup', () => {
      session.initializeForBook(init({ location: 'cfi-saved', percent: 42 }));
      session.enterFromInReaderJump();

      session.recordNormalReadingPlace('cfi-lookup', 80);

      expect(session.savedPlace()?.location).toBe('cfi-saved');
      expect(session.savedPlace()?.percent).toBe(42);
    });
  });

  describe('book switch and reset', () => {
    it('initializeForBook resets transient lookup state', () => {
      session.initializeForBook(init());
      session.enterFromInReaderJump();
      session.endViaReadFromHere('cfi-new', 70);
      session.placeMovedUndo.set({ previousPlace: session.savedPlace()!, newLocation: 'a', newPercent: 1 });

      session.initializeForBook(init({ bookId: 'book-2', location: 'cfi-b2', percent: 10 }));

      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.placeMovedUndo()).toBeNull();
      expect(session.emphasizeReadFromHere()).toBe(false);
      expect(session.barLabel()).toBe('Your place: 10%');
    });

    it('reset clears all signals', () => {
      session.initializeForBook(
        init({ overallStatus: 'finished', finishedAt: '2026-01-02T00:00:00Z' }),
      );
      session.reset();

      expect(session.active()).toBe(false);
      expect(session.reason()).toBeNull();
      expect(session.savedPlace()).toBeNull();
      expect(session.emphasizeReadFromHere()).toBe(false);
      expect(session.placeMovedUndo()).toBeNull();
      expect(session.resumeOffer()).toBeNull();
      expect(session.hasSavedPlace()).toBe(false);
      expect(session.isFinishedLookup()).toBe(false);
      expect(session.barLabel()).toBe('Not started');
    });
  });
});
