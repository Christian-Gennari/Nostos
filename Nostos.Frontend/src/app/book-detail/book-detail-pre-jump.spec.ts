import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { BookDetail } from './book-detail.component';
import { Book } from '../core/dtos/book.dtos';
import { bookNotes, brainReads, notesPage } from './book-detail.testing';

const BASE_BOOK: Book = {
  id: 'b1',
  title: 'Meditations',
  subtitle: null,
  author: 'Marcus Aurelius',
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
  hasFile: false,
  fileName: null,
  coverUrl: null,
  collectionIds: [],
  lastLocation: 'loc-12',
  progressPercent: 12,
  lastReadAt: '2026-08-10T08:00:00Z',
  rating: 0,
  isFavorite: false,
  personalReview: null,
  finishedAt: null,
};

function jumpedBook(overrides: Partial<Book> = {}): Book {
  return {
    ...BASE_BOOK,
    preJumpLocation: 'loc-56',
    preJumpPercent: 56,
    preJumpRecordedAt: new Date(Date.now() - 60_000).toISOString(),
    ...overrides,
  };
}

describe('BookDetail progress-jump banner', () => {
  let fixture: ComponentFixture<BookDetail>;
  let httpMock: HttpTestingController;

  async function setup(initial: Book) {
    fixture = TestBed.createComponent(BookDetail);
    await fixture.whenStable();
    fixture.detectChanges();

    httpMock.expectOne('/api/books/b1').flush(initial);
    httpMock.expectOne(bookNotes).flush(notesPage([]));
    httpMock.expectOne('/api/collections').flush([]);
    httpMock.match(brainReads).forEach((request) => request.flush([]));
    fixture.detectChanges();
  }

  function banner(): HTMLElement | null {
    return fixture.nativeElement.querySelector('[data-testid="pre-jump-banner"]');
  }

  function button(testId: string): HTMLButtonElement {
    return fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement;
  }

  function statusDetail(): string | null {
    return (
      fixture.nativeElement
        .querySelector('.status-dropdown .nostos-dropdown__detail')
        ?.textContent?.trim() ?? null
    );
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BookDetail],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: ActivatedRoute,
          useValue: { paramMap: of(convertToParamMap({ id: 'b1' })) },
        },
      ],
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.match(brainReads).forEach((request) => request.flush([]));
    httpMock.verify();
  });

  it('shows the remembered percentage with Restore and Dismiss actions', async () => {
    await setup(jumpedBook());

    expect(banner()).not.toBeNull();
    expect(banner()!.textContent).toContain('You were at 56%.');
    expect(button('pre-jump-restore').textContent?.trim()).toBe('Restore');
    expect(button('pre-jump-dismiss').textContent?.trim()).toBe('Dismiss');
  });

  it('hides a banner whose pre-jump place is older than 14 days', async () => {
    await setup(
      jumpedBook({ preJumpRecordedAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString() }),
    );

    expect(banner()).toBeNull();
  });

  it('hides the banner when the server sends no pre-jump place', async () => {
    await setup({ ...BASE_BOOK });
    expect(banner()).toBeNull();
  });

  it('Restore shows the earlier progress at once and hides the banner for good', async () => {
    await setup(
      jumpedBook({
        finishedAt: new Date().toISOString(),
        progressPercent: 100,
        lastLocation: 'end',
      }),
    );
    expect(banner()).not.toBeNull();

    button('pre-jump-restore').click();
    fixture.detectChanges();

    const request = httpMock.expectOne('/api/books/b1/progress/restore-pre-jump');
    expect(request.request.method).toBe('POST');
    expect(banner()).toBeNull();
    expect(statusDetail()).toBe('· 56%');

    request.flush({
      ...BASE_BOOK,
      lastLocation: 'loc-56',
      progressPercent: 56,
      finishedAt: null,
    });
    fixture.detectChanges();

    expect(banner()).toBeNull();
    expect(statusDetail()).toBe('· 56%');
    expect(
      fixture.nativeElement.querySelector('.status-dropdown .nostos-dropdown__trigger')?.textContent,
    ).not.toContain('Finished');
  });

  it('Dismiss hides the banner and leaves the saved progress where it is', async () => {
    await setup(jumpedBook());

    button('pre-jump-dismiss').click();
    fixture.detectChanges();

    const request = httpMock.expectOne('/api/books/b1/progress/dismiss-pre-jump');
    expect(request.request.method).toBe('POST');
    expect(banner()).toBeNull();
    expect(statusDetail()).toBe('· 12%');

    request.flush({ ...BASE_BOOK, progressPercent: 12, lastLocation: 'loc-12' });
    fixture.detectChanges();

    expect(banner()).toBeNull();
    expect(statusDetail()).toBe('· 12%');
  });
});
