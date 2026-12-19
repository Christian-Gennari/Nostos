import { describe, expect, it } from 'vitest';
import type { Book, EditionSummaryDto } from './dtos/book.dtos';
import {
  editionLabels,
  finishEditionsPrompt,
  finishTargetIds,
  markEditionsFinished,
  mergeFinishedUpdates,
  unfinishedOtherEditions,
} from './finish-editions';
import { bookReadingStatusOf } from './reading-status';

const epub: Book = {
  id: 'b1',
  title: 'Dune',
  subtitle: null,
  author: 'Frank Herbert',
  editor: null,
  translator: null,
  narrator: null,
  description: null,
  type: 'ebook',
  edition: null,
  asin: null,
  duration: null,
  isbn: null,
  publisher: null,
  placeOfPublication: null,
  publishedDate: null,
  pageCount: null,
  language: null,
  categories: null,
  series: null,
  volumeNumber: null,
  createdAt: '2026-08-01T08:00:00Z',
  hasFile: true,
  fileName: 'dune.epub',
  coverUrl: null,
  collectionIds: [],
  lastLocation: null,
  progressPercent: 40,
  lastReadAt: null,
  rating: 0,
  isFavorite: false,
  personalReview: null,
  finishedAt: null,
};

const audio: EditionSummaryDto = {
  id: 'b2',
  type: 'audiobook',
  progressPercent: 0,
  finishedAt: null,
  hasFile: true,
  fileName: null,
};

const pdf: EditionSummaryDto = {
  id: 'b3',
  type: 'ebook',
  progressPercent: 0,
  finishedAt: null,
  hasFile: true,
  fileName: 'dune.pdf',
};

function withEditions(editions: EditionSummaryDto[]): Book {
  return { ...epub, workId: 'w1', editionCount: editions.length + 1, otherEditions: editions };
}

describe('finish editions decisions', () => {
  it('lists only the other editions that are not finished', () => {
    const book = withEditions([
      { ...audio, finishedAt: '2026-09-01T08:00:00Z' },
      pdf,
      { ...audio, id: 'b1' },
    ]);

    expect(unfinishedOtherEditions(book).map((edition) => edition.id)).toEqual(['b3']);
    expect(unfinishedOtherEditions({ ...book, otherEditions: undefined })).toEqual([]);
  });

  it('names unfinished editions by format, telling same-format copies apart', () => {
    expect(editionLabels([audio, pdf])).toEqual(['Audiobook', 'PDF']);
    expect(
      editionLabels([
        { ...audio, edition: '2nd' },
        { ...audio, id: 'b4', edition: '3rd' },
      ]),
    ).toEqual(['Audiobook (2nd)', 'Audiobook (3rd)']);
    expect(editionLabels([{ ...pdf, id: 'b4' }, { ...pdf, id: 'b5' }])).toEqual([
      'PDF 1',
      'PDF 2',
    ]);
  });

  it('asks for all editions only when another edition is unfinished', () => {
    expect(finishEditionsPrompt(withEditions([]))).toBeNull();
    expect(
      finishEditionsPrompt(withEditions([{ ...audio, finishedAt: '2026-09-01T08:00:00Z' }])),
    ).toBeNull();

    expect(finishEditionsPrompt(withEditions([audio]))).toEqual({
      heading: 'Finish the other editions too?',
      description: 'Audiobook is not finished.',
      confirmLabel: 'Finish all editions',
      secondaryLabel: 'Only this edition',
      cancelLabel: 'Cancel',
    });

    expect(finishEditionsPrompt(withEditions([audio, pdf]))?.description).toBe(
      'Audiobook and PDF are not finished.',
    );

    const three = finishEditionsPrompt(
      withEditions([audio, pdf, { ...audio, id: 'b4', type: 'physical', fileName: null }]),
    );
    expect(three?.description).toBe('Audiobook, PDF and Physical are not finished.');
  });

  it('targets this edition then the unfinished others, without duplicates', () => {
    const book = withEditions([
      { ...audio, finishedAt: '2026-09-01T08:00:00Z' },
      pdf,
      { ...audio, id: 'b1' },
    ]);
    expect(finishTargetIds(book)).toEqual(['b1', 'b3']);
  });

  it('marks the book and selected summaries finished, leaving unrelated books untouched', () => {
    const book = withEditions([audio, { ...pdf, finishedAt: '2026-09-01T08:00:00Z' }]);
    const marked = markEditionsFinished(book, ['b1', 'b2'], '2026-10-01T10:00:00Z');

    expect(marked).not.toBe(book);
    expect(marked.finishedAt).toBe('2026-10-01T10:00:00Z');
    expect(marked.progressPercent).toBe(100);
    expect(marked.otherEditions?.[0]).toMatchObject({
      finishedAt: '2026-10-01T10:00:00Z',
      progressPercent: 100,
    });
    expect(marked.otherEditions?.[1]?.finishedAt).toBe('2026-09-01T08:00:00Z');
    expect(bookReadingStatusOf(marked, marked.otherEditions).status).toBe('finished');

    const untouched = markEditionsFinished(book, ['other'], '2026-10-01T10:00:00Z');
    expect(untouched).toBe(book);
  });

  it('reconciles server answers onto the current book and its summaries', () => {
    const optimistic = markEditionsFinished(
      withEditions([audio]),
      ['b1', 'b2'],
      '2026-10-01T10:00:00Z',
    );
    const serverFinished = {
      ...epub,
      finishedAt: '2026-10-01T10:00:00Z',
      progressPercent: 100,
      otherEditions: [audio],
    };
    const merged = mergeFinishedUpdates(optimistic, [
      { id: 'b1', book: serverFinished },
      {
        id: 'b2',
        book: {
          ...epub,
          id: 'b2',
          type: 'audiobook',
          fileName: null,
          finishedAt: '2026-10-01T10:00:05Z',
          progressPercent: 100,
        },
      },
    ]);

    expect(merged.finishedAt).toBe('2026-10-01T10:00:00Z');
    expect(merged.otherEditions?.[0]?.finishedAt).toBe('2026-10-01T10:00:05Z');
    expect(merged.otherEditions?.[0]?.progressPercent).toBe(100);

    const unchanged = withEditions([audio]);
    expect(mergeFinishedUpdates(unchanged, [])).toBe(unchanged);
  });

  it('clears a sibling summary when its edition goes back to Reading', () => {
    const finishedAudio = { ...audio, finishedAt: '2026-09-01T08:00:00Z', progressPercent: 100 };
    const book = withEditions([finishedAudio]);
    const reopened: Book = {
      ...epub,
      id: 'b2',
      type: 'audiobook',
      finishedAt: null,
      progressPercent: 40,
    };
    const merged = mergeFinishedUpdates(book, [{ id: 'b2', book: reopened }]);

    expect(merged.otherEditions?.[0]?.finishedAt).toBeNull();
    expect(merged.otherEditions?.[0]?.progressPercent).toBe(40);
  });
});
