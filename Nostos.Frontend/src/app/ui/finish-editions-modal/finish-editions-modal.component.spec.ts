import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '../../core/dtos/book.dtos';
import { BooksService } from '../../core/services/books.service';
import { FinishEditionsService } from '../../core/services/finish-editions.service';
import { FinishEditionsModal } from './finish-editions-modal.component';

const book: Book = {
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
  workId: 'w1',
  editionCount: 2,
  otherEditions: [
    { id: 'b2', type: 'audiobook', progressPercent: 0, finishedAt: null, hasFile: true, fileName: null },
  ],
};

describe('FinishEditionsModal', () => {
  let fixture: ComponentFixture<FinishEditionsModal>;
  let service: FinishEditionsService;
  let choices: string[];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FinishEditionsModal],
      providers: [{ provide: BooksService, useValue: { update: vi.fn(() => of(book)) } }],
    }).compileComponents();

    service = TestBed.inject(FinishEditionsService);
    choices = [];
    service.ask(book).subscribe((choice) => choices.push(choice));

    fixture = TestBed.createComponent(FinishEditionsModal);
    fixture.detectChanges();
  });

  it('binds the pending question to the shared confirm modal', () => {
    const card = fixture.nativeElement.querySelector('.confirm-modal-card') as HTMLElement;
    expect(card.textContent).toContain('Finish the other editions too?');
    expect(card.textContent).toContain('Audiobook is not finished.');
    expect(card.querySelector('.btn-confirm')?.textContent).toContain('Finish all editions');
    expect(card.querySelector('.btn-alternate')?.textContent).toContain('Only this edition');
    expect(card.querySelector('.btn-cancel')?.textContent).toContain('Cancel');
    expect(card.querySelector('.confirm-mark')).toBeNull();
  });

  it('reports the chosen action back to the service', () => {
    const click = (selector: string) =>
      (fixture.nativeElement.querySelector(selector) as HTMLButtonElement).click();

    click('.btn-alternate');
    expect(choices).toEqual(['only']);
    expect(service.isOpen()).toBe(false);
  });

  it('treats Escape/cancel as cancel without changing anything', () => {
    const card = fixture.nativeElement.querySelector('.confirm-modal-card') as HTMLDialogElement;
    card.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(choices).toEqual(['cancel']);
    expect(service.isOpen()).toBe(false);
  });
});
