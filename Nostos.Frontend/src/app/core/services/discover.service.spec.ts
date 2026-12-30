import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { DiscoverPick, DiscoverResponse } from '../dtos/discover.dtos';
import { DiscoverService } from './discover.service';

const pick = (title: string): DiscoverPick => ({
  key: `book:author|${title}`,
  title,
  author: 'An Author',
  isbn: null,
  publishedDate: null,
  lengthLabel: null,
  why: 'Cited in two of your books',
  recommendedBy: 'Your books',
  coverUrl: null,
  readingListEntryId: null,
  readingListTier: null,
  ownedBookId: null,
});

const response = (): DiscoverResponse => ({
  preferences: { excludedCollectionIds: [], dismissedCount: 0 },
  libraryBookCount: 4,
  spotlight: pick('Lead'),
  sections: [
    { id: 'cited', title: 'Your books keep citing these', picks: [pick('One'), pick('Two')] },
    { id: 'notes', title: 'You wrote about these', picks: [pick('Alone')] },
  ],
  collections: [],
  progress: { booksRead: 4, booksTotal: 4, detailsPending: false },
});

describe('DiscoverService', () => {
  let service: DiscoverService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(DiscoverService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('asks for one page of suggestions by seed', () => {
    service.get(3).subscribe();
    const request = http.expectOne((r) => r.url === '/api/discover');
    expect(request.request.params.get('seed')).toBe('3');
    request.flush(response());
  });

  it('addresses a book by its title and author', () => {
    service.book('Either/Or', 'Søren Kierkegaard').subscribe();
    const request = http.expectOne((r) => r.url === '/api/discover/book');
    expect(request.request.params.get('title')).toBe('Either/Or');
    expect(request.request.params.get('author')).toBe('Søren Kierkegaard');
    request.flush({});
  });

  it('knows a book from the list the reader came from', () => {
    expect(service.known('One', 'An Author')).toBeNull();
    service.visit = { seed: 0, response: response(), scrollTop: 0 };
    expect(service.known('One', 'An Author')?.key).toBe('book:author|One');
    expect(service.known('Lead', 'An Author')?.key).toBe('book:author|Lead');
    expect(service.known('One', 'Someone Else')).toBeNull();
  });

  it('takes a dismissed book, and a section it empties, out of the kept page', () => {
    service.visit = { seed: 0, response: response(), scrollTop: 0 };
    service.dismiss('book:author|Alone').subscribe();
    const request = http.expectOne('/api/discover/dismiss');
    expect(request.request.body).toEqual({ key: 'book:author|Alone' });
    request.flush(null);

    expect(service.visit?.response.sections.map((section) => section.id)).toEqual(['cited']);
    expect(service.visit?.response.preferences.dismissedCount).toBe(1);
  });

  it('forgets the kept page when a book is brought back', () => {
    service.visit = { seed: 0, response: response(), scrollTop: 0 };
    service.restore('book:author|One').subscribe();
    http.expectOne('/api/discover/restore').flush(null);
    expect(service.visit).toBeNull();
  });

  it('writes and resets preferences', () => {
    service.updatePreferences({ excludedCollectionIds: ['a'] }).subscribe();
    const put = http.expectOne('/api/discover/preferences');
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({ excludedCollectionIds: ['a'] });
    put.flush({});
    service.reset().subscribe();
    http.expectOne('/api/discover/reset').flush({});
  });
});
