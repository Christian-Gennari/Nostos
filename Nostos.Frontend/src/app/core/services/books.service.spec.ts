import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { BookLookupError, BooksService } from './books.service';

describe('BooksService — ISBN lookup', () => {
  let service: BooksService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });

    service = TestBed.inject(BooksService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it.each([
    [400, 'Bad Request', 'invalid-isbn'],
    [404, 'Not Found', 'not-found'],
    [503, 'Service Unavailable', 'unavailable'],
  ] as const)('maps HTTP %s to %s lookup errors', (status, statusText, expectedReason) => {
    let seen: unknown;

    service.lookup('9780141183848').subscribe({
      error: (error) => {
        seen = error;
      },
    });

    const request = http.expectOne('/api/books/lookup/9780141183848');
    expect(request.request.method).toBe('GET');
    request.flush(
      { code: 'test_error' },
      {
        status,
        statusText,
      },
    );

    expect(seen).toBeInstanceOf(BookLookupError);
    expect((seen as BookLookupError).reason).toBe(expectedReason);
    expect((seen as BookLookupError).status).toBe(status);
  });
});

describe('BooksService — progress', () => {
  let service: BooksService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });

    service = TestBed.inject(BooksService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('sends the three-arg progress payload without playbackRate or reopen', () => {
    service.updateProgress('b1', 'epubcfi(/6/4)', 40).subscribe();

    const request = http.expectOne('/api/books/b1/progress');
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({ location: 'epubcfi(/6/4)', percentage: 40 });
    request.flush(null);
  });

  it('keeps the four-arg playbackRate payload unchanged', () => {
    service.updateProgress('b1', '120', 50, 1.5).subscribe();

    const request = http.expectOne('/api/books/b1/progress');
    expect(request.request.body).toEqual({ location: '120', percentage: 50, playbackRate: 1.5 });
    request.flush(null);
  });

  it('posts to restore-pre-jump and answers the updated book', () => {
    let received: unknown;
    service.restorePreJumpProgress('b1').subscribe((book) => (received = book));

    const request = http.expectOne('/api/books/b1/progress/restore-pre-jump');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    const updated = { id: 'b1', progressPercent: 56 };
    request.flush(updated);
    expect(received).toEqual(updated);
  });

  it('posts to dismiss-pre-jump and answers the updated book', () => {
    let received: unknown;
    service.dismissPreJumpProgress('b1').subscribe((book) => (received = book));

    const request = http.expectOne('/api/books/b1/progress/dismiss-pre-jump');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBeNull();
    const updated = { id: 'b1', progressPercent: 12 };
    request.flush(updated);
    expect(received).toEqual(updated);
  });

  it('includes reopen only when explicitly true', () => {
    service.updateProgress('b1', 'epubcfi(/6/4)', 40, 1.5, { reopen: true }).subscribe();
    const withReopen = http.expectOne('/api/books/b1/progress');
    expect(withReopen.request.body).toEqual({
      location: 'epubcfi(/6/4)',
      percentage: 40,
      playbackRate: 1.5,
      reopen: true,
    });
    withReopen.flush(null);

    service.updateProgress('b1', 'epubcfi(/6/4)', 40, undefined, { reopen: false }).subscribe();
    const withoutReopen = http.expectOne('/api/books/b1/progress');
    expect(withoutReopen.request.body).toEqual({ location: 'epubcfi(/6/4)', percentage: 40 });
    withoutReopen.flush(null);
  });
});
