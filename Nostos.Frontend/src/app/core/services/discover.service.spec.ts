import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { DiscoverPreferences, DiscoverResponse } from '../dtos/discover.dtos';
import { DiscoverService } from './discover.service';

const PREFS: DiscoverPreferences = {
  useLibrary: true,
  useNotes: true,
  includeShelves: true,
  instantOnly: false,
  includeAudio: true,
  excludedCollectionIds: [],
  dismissedCount: 0,
};

function response(): DiscoverResponse {
  return {
    preferences: PREFS,
    mood: 'short',
    libraryBookCount: 4,
    usingLibrarySignals: true,
    spotlight: null,
    table: [],
    waitingOnShelves: [],
    collections: [],
  };
}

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

  it('loads picks for a mood and seed', () => {
    let received: DiscoverResponse | undefined;
    service.get('short', 3).subscribe((value) => (received = value));

    const request = http.expectOne(
      (candidate) =>
        candidate.url === '/api/discover' &&
        candidate.params.get('mood') === 'short' &&
        candidate.params.get('seed') === '3',
    );
    expect(request.request.method).toBe('GET');
    const body = response();
    request.flush(body);
    expect(received).toEqual(body);
  });

  it('saves a preference patch', () => {
    let received: DiscoverPreferences | undefined;
    service.updatePreferences({ instantOnly: true, excludedCollectionIds: ['c1'] }).subscribe(
      (value) => (received = value),
    );

    const request = http.expectOne('/api/discover/preferences');
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual({
      instantOnly: true,
      excludedCollectionIds: ['c1'],
    });
    const updated = { ...PREFS, instantOnly: true, excludedCollectionIds: ['c1'] };
    request.flush(updated);
    expect(received).toEqual(updated);
  });

  it('dismisses one pick by key', () => {
    let completed = false;
    service.dismiss('pick-7').subscribe({ complete: () => (completed = true) });

    const request = http.expectOne('/api/discover/dismiss');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ key: 'pick-7' });
    request.flush(null);
    expect(completed).toBe(true);
  });

  it('resets preferences with an empty body', () => {
    let received: DiscoverPreferences | undefined;
    service.reset().subscribe((value) => (received = value));

    const request = http.expectOne('/api/discover/reset');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    request.flush(PREFS);
    expect(received).toEqual(PREFS);
  });
});
