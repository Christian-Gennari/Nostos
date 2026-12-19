import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { Book, EditionSummaryDto } from '../dtos/book.dtos';
import { FinishEditionsService, type FinishAllOutcome } from './finish-editions.service';
import { BooksService } from './books.service';

const base: Book = {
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

const unfinishedAudio: EditionSummaryDto = {
  id: 'b2',
  type: 'audiobook',
  progressPercent: 0,
  finishedAt: null,
  hasFile: true,
  fileName: null,
};

function book(otherEditions: EditionSummaryDto[]): Book {
  return { ...base, workId: 'w1', editionCount: otherEditions.length + 1, otherEditions };
}

describe('FinishEditionsService', () => {
  let service: FinishEditionsService;
  let update: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    update = vi.fn((id: string) => of({ ...book([unfinishedAudio]), id, finishedAt: '2026-10-01T10:00:00Z' }));
    TestBed.configureTestingModule({
      providers: [
        FinishEditionsService,
        { provide: BooksService, useValue: { update } },
      ],
    });
    service = TestBed.inject(FinishEditionsService);
  });

  it('answers only at once, without opening the question, when no other edition is unfinished', () => {
    const choices: string[] = [];
    service.ask(book([])).subscribe((choice) => choices.push(choice));

    expect(choices).toEqual(['only']);
    expect(service.pending()).toBeNull();
    expect(service.isOpen()).toBe(false);
  });

  it('holds the question until answered, then emits the choice and closes', () => {
    const choices: string[] = [];
    service.ask(book([unfinishedAudio])).subscribe((choice) => choices.push(choice));

    expect(service.isOpen()).toBe(true);
    expect(service.pending()?.prompt.description).toBe('Audiobook is not finished.');

    service.resolve('all');
    expect(choices).toEqual(['all']);
    expect(service.pending()).toBeNull();
    expect(service.isOpen()).toBe(false);
    service.resolve('cancel');
    expect(choices).toEqual(['all']);
  });

  it('closes the question when the subscribing screen goes away', () => {
    const sub = service.ask(book([unfinishedAudio])).subscribe();
    expect(service.isOpen()).toBe(true);

    sub.unsubscribe();
    expect(service.isOpen()).toBe(false);
  });

  it('finishes this edition and every unfinished sibling, and reports each answer', () => {
    const finished: EditionSummaryDto = { ...unfinishedAudio, id: 'b3', finishedAt: '2026-09-01T08:00:00Z' };
    let outcome: FinishAllOutcome | null = null;
    service.finishAll(book([unfinishedAudio, finished])).subscribe((result) => (outcome = result));

    expect(update.mock.calls.map((call) => call[0])).toEqual(['b1', 'b2']);
    expect(update.mock.calls.every((call) => JSON.stringify(call[1]) === '{"isFinished":true}')).toBe(true);
    expect(outcome!.failedIds).toEqual([]);
    expect(outcome!.updates.map((entry) => entry.id)).toEqual(['b1', 'b2']);
  });

  it('waits for every write and reports the failed ones', () => {
    update.mockImplementation((id: string) =>
      id === 'b2'
        ? throwError(() => new Error('boom'))
        : of({ ...book([unfinishedAudio]), id, finishedAt: '2026-10-01T10:00:00Z' }),
    );
    let outcome: FinishAllOutcome | null = null;
    service.finishAll(book([unfinishedAudio])).subscribe((result) => (outcome = result));

    expect(update.mock.calls.map((call) => call[0])).toEqual(['b1', 'b2']);
    expect(outcome!.failedIds).toEqual(['b2']);
    expect(outcome!.updates.map((entry) => entry.id)).toEqual(['b1']);
  });

  it('keeps the writes running after the subscribing screen unsubscribes', () => {
    const b1 = new Subject<Book>();
    const b2 = new Subject<Book>();
    update.mockImplementation((id: string) => (id === 'b1' ? b1 : b2));
    let outcome: FinishAllOutcome | null = null;

    const subscription = service.finishAll(book([unfinishedAudio])).subscribe((result) => (outcome = result));
    expect(update).toHaveBeenCalledTimes(2);
    subscription.unsubscribe();

    b1.next({ ...book([unfinishedAudio]), id: 'b1', finishedAt: '2026-10-01T10:00:00Z' });
    b1.complete();
    b2.next({ ...book([unfinishedAudio]), id: 'b2', finishedAt: '2026-10-01T10:00:05Z' });
    b2.complete();

    expect(outcome).toBeNull();
  });
});
