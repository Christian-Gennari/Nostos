import { convertToParamMap } from '@angular/router';

import {
  READER_SOURCE_QUERY_KEYS,
  clearedReaderSourceQueryParams,
  hasReaderSourceParams,
  parseReaderNavigationIntent,
  readerSourceQueryParams,
} from './reader-link';

describe('reader-link helpers', () => {
  describe('readerSourceQueryParams', () => {
    it('adds the intent alongside the defined source params', () => {
      expect(
        readerSourceQueryParams(
          { sourceCfi: 'epubcfi(/6/4!/4/2/1:0)', sourceNote: 'note-1' },
          'lookup',
        ),
      ).toEqual({
        sourceCfi: 'epubcfi(/6/4!/4/2/1:0)',
        sourceNote: 'note-1',
        intent: 'lookup',
      });
    });

    it('keeps every supported source param and always sets the intent', () => {
      const params = {
        sourceCfi: 'epubcfi(/6/4!/4/2/1:0)',
        sourceHref: 'chapter-1.xhtml',
        sourceSpine: 2,
        sourceOffset: 314,
        sourceExcerpt: 'A passage',
        sourceMark: 'sentence',
        sourcePage: 12,
        sourcePageLabel: '4',
        sourceTime: 2380.4,
        sourceNote: 'note-1',
      };

      expect(readerSourceQueryParams(params, 'continue')).toEqual({
        ...params,
        intent: 'continue',
      });
    });

    it('omits undefined fields and leaves no source keys when given none', () => {
      expect(readerSourceQueryParams({}, 'continue')).toEqual({ intent: 'continue' });
      expect(readerSourceQueryParams({ sourcePage: 9 }, 'lookup')).toEqual({
        sourcePage: 9,
        intent: 'lookup',
      });
    });

    it('keeps source keys before intent', () => {
      const query = readerSourceQueryParams({ sourcePage: 9 }, 'lookup');
      expect(Object.keys(query)).toEqual(['sourcePage', 'intent']);
    });
  });

  describe('hasReaderSourceParams', () => {
    it.each(['sourceCfi', 'sourceHref', 'sourcePage', 'sourceTime', 'sourceNote'])(
      'is true when %s is present and non-empty',
      (key) => {
        expect(hasReaderSourceParams(convertToParamMap({ [key]: '1' }))).toBe(true);
        expect(hasReaderSourceParams({ [key]: '1' })).toBe(true);
        expect(hasReaderSourceParams({ [key]: 1 })).toBe(true);
      },
    );

    it('is false without a source target, for empty values and other keys', () => {
      expect(hasReaderSourceParams(null)).toBe(false);
      expect(hasReaderSourceParams(undefined)).toBe(false);
      expect(hasReaderSourceParams(convertToParamMap({}))).toBe(false);
      expect(hasReaderSourceParams(convertToParamMap({ intent: 'lookup' }))).toBe(false);
      expect(hasReaderSourceParams(convertToParamMap({ sourceCfi: '   ' }))).toBe(false);
      expect(hasReaderSourceParams({ sourceCfi: '', sourcePage: null })).toBe(false);
      expect(hasReaderSourceParams({ sourceExcerpt: 'not a target' })).toBe(false);
    });
  });

  describe('parseReaderNavigationIntent', () => {
    it('returns null for a normal open with no source target or intent', () => {
      expect(parseReaderNavigationIntent(null)).toBeNull();
      expect(parseReaderNavigationIntent(undefined)).toBeNull();
      expect(parseReaderNavigationIntent(convertToParamMap({}))).toBeNull();
    });

    it('returns null when intent is present without a source target', () => {
      expect(parseReaderNavigationIntent(convertToParamMap({ intent: 'continue' }))).toBeNull();
      expect(parseReaderNavigationIntent(convertToParamMap({ intent: 'unknown' }))).toBeNull();
    });

    it('keeps an explicit lookup intent even with no source position', () => {
      expect(parseReaderNavigationIntent(convertToParamMap({ intent: 'lookup' }))).toBe('lookup');
    });

    it('returns continue when a source target carries the continue intent', () => {
      expect(
        parseReaderNavigationIntent(convertToParamMap({ sourcePage: '9', intent: 'continue' })),
      ).toBe('continue');
      expect(
        parseReaderNavigationIntent(convertToParamMap({ sourceTime: '42', intent: 'continue' })),
      ).toBe('continue');
    });

    it('defaults missing and unknown intent on a source target to lookup', () => {
      expect(parseReaderNavigationIntent(convertToParamMap({ sourceCfi: 'epubcfi(/6/4)' }))).toBe(
        'lookup',
      );
      expect(parseReaderNavigationIntent(convertToParamMap({ sourceNote: 'note-1' }))).toBe('lookup');
      expect(
        parseReaderNavigationIntent(convertToParamMap({ sourceHref: 'ch1.xhtml', intent: 'bogus' })),
      ).toBe('lookup');
      expect(
        parseReaderNavigationIntent(convertToParamMap({ sourceCfi: 'epubcfi(/6/4)', intent: 'lookup' })),
      ).toBe('lookup');
    });
  });

  describe('clearedReaderSourceQueryParams', () => {
    it('nulls every reader source key and intent', () => {
      const cleared = clearedReaderSourceQueryParams();
      expect(Object.keys(cleared).sort()).toEqual([...READER_SOURCE_QUERY_KEYS].sort());
      for (const key of READER_SOURCE_QUERY_KEYS) {
        expect(cleared[key]).toBeNull();
      }
      expect(clearedReaderSourceQueryParams()).toEqual({
        sourceCfi: null,
        sourceHref: null,
        sourceSpine: null,
        sourceOffset: null,
        sourceExcerpt: null,
        sourceMark: null,
        sourcePage: null,
        sourcePageLabel: null,
        sourceTime: null,
        sourceNote: null,
        intent: null,
      });
    });
  });
});
