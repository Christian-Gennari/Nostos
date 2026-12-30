import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';

import { DiscoverPick, DiscoverProgress, DiscoverResponse } from '../core/dtos/discover.dtos';
import { DiscoverService, DiscoverVisit } from '../core/services/discover.service';
import { ReadingListService } from '../core/services/reading-list.service';
import { ToastService } from '../core/services/toast.service';
import { DiscoverComponent } from './discover.component';

const pick = (title: string, overrides: Partial<DiscoverPick> = {}): DiscoverPick => ({
  key: `book:mackie|${title}`,
  title,
  author: 'J. L. Mackie',
  isbn: null,
  publishedDate: '1977',
  lengthLabel: '249 pages',
  why: 'Cited in Ethics and After Virtue',
  recommendedBy: 'Your books',
  coverUrl: null,
  readingListEntryId: null,
  readingListTier: null,
  ownedBookId: null,
  ...overrides,
});

const done: DiscoverProgress = { booksRead: 62, booksTotal: 62, detailsPending: false };

const response = (overrides: Partial<DiscoverResponse> = {}): DiscoverResponse => ({
  preferences: { excludedCollectionIds: [], dismissedCount: 0 },
  libraryBookCount: 62,
  spotlight: pick('Ethics: Inventing Right and Wrong', {
    description: 'An argument that there are no objective values.',
    quote: 'Mackie puts the case most sharply.',
    quoteFrom: 'After Virtue',
  }),
  sections: [
    { id: 'cited', title: 'Your books keep citing these', picks: [pick('Reasons and Persons')] },
  ],
  collections: [{ id: 'c1', name: 'Philosophy', bookCount: 20 }],
  progress: done,
  ...overrides,
});

describe('DiscoverComponent', () => {
  let fixture: ComponentFixture<DiscoverComponent>;
  const discover = {
    visit: null as DiscoverVisit | null,
    get: vi.fn(),
    updatePreferences: vi.fn(),
    reset: vi.fn(),
  };
  const toast = { success: vi.fn(), error: vi.fn() };

  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? '';
  const button = (label: string) =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.includes(label),
    )!;

  function create(): void {
    TestBed.configureTestingModule({
      imports: [DiscoverComponent],
      providers: [
        provideRouter([]),
        { provide: DiscoverService, useValue: discover },
        { provide: ToastService, useValue: toast },
        {
          provide: ReadingListService,
          useValue: { loaded: signal(true), count: signal(3), load: () => of([]) },
        },
      ],
    });
    fixture = TestBed.createComponent(DiscoverComponent);
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    discover.visit = null;
    discover.get.mockReturnValue(of(response()));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows each book with its reason, and every title opens the book', () => {
    create();
    expect(text()).toContain('Cited in Ethics and After Virtue');
    expect(text()).toContain('Mackie puts the case most sharply.');
    expect(text()).toContain('J. L. Mackie · 1977 · 249 pages');
    const links = [
      ...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLAnchorElement>('h2 a, h3 a'),
    ].map((link) => link.getAttribute('href'));
    expect(links).toEqual([
      '/library/discover/book?title=Ethics:%20Inventing%20Right%20and%20Wrong&author=J.%20L.%20Mackie',
      '/library/discover/book?title=Reasons%20and%20Persons&author=J.%20L.%20Mackie',
    ]);
  });

  it('says how far the first reading is, and shows books only when it is done', () => {
    discover.get.mockReturnValueOnce(
      of(response({ progress: { booksRead: 24, booksTotal: 62, detailsPending: true } })),
    );
    create();
    expect(text()).toContain('24 of 62');
    expect(text()).not.toContain('Reasons and Persons');

    vi.advanceTimersByTime(500);
    fixture.detectChanges();
    expect(text()).toContain('Reasons and Persons');
    expect(discover.get).toHaveBeenCalledTimes(2);
  });

  it('shows books while descriptions still arrive, and stops asking when they are in', () => {
    discover.get.mockReturnValueOnce(of(response({ progress: { ...done, detailsPending: true } })));
    create();
    expect(text()).toContain('Reasons and Persons');
    vi.advanceTimersByTime(5000);
    expect(discover.get).toHaveBeenCalledTimes(2);
  });

  it('stops asking when the reader leaves', () => {
    discover.get.mockReturnValue(of(response({ progress: { ...done, detailsPending: true } })));
    create();
    fixture.destroy();
    vi.advanceTimersByTime(5000);
    expect(discover.get).toHaveBeenCalledTimes(1);
  });

  it('comes back to the page it left, without asking again', () => {
    create();
    fixture.componentInstance.seed.set(2);
    fixture.nativeElement.scrollTop = 420;
    fixture.nativeElement.dispatchEvent(new Event('scroll'));
    fixture.destroy();
    expect(discover.visit?.seed).toBe(2);
    expect(discover.visit?.scrollTop).toBe(420);

    TestBed.resetTestingModule();
    discover.get.mockClear();
    create();
    expect(discover.get).not.toHaveBeenCalled();
    expect(fixture.componentInstance.seed()).toBe(2);
    expect(text()).toContain('Reasons and Persons');
  });

  it('turns to other books and keeps the shown ones until they are here', () => {
    create();
    const next = new Subject<DiscoverResponse>();
    discover.get.mockReturnValue(next);
    button('Show other books').click();
    fixture.detectChanges();
    expect(discover.get).toHaveBeenLastCalledWith(1);
    expect(text()).toContain('Reasons and Persons');

    next.next(
      response({
        spotlight: null,
        sections: [{ id: 'cited', title: 'More', picks: [pick('Natural Goodness')] }],
      }),
    );
    fixture.detectChanges();
    expect(text()).toContain('Natural Goodness');
    expect(text()).not.toContain('Reasons and Persons');
  });

  it('explains an empty page', () => {
    discover.get.mockReturnValue(of(response({ spotlight: null, sections: [] })));
    create();
    expect(text()).toContain('Nothing to follow yet.');
  });

  it('offers to try again when nothing could be loaded', () => {
    discover.get.mockReturnValueOnce(throwError(() => new Error('offline')));
    create();
    expect(text()).toContain('Could not load the suggestions.');
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(text()).toContain('Reasons and Persons');
  });

  it('leaves a shelf out, and takes it back in', () => {
    create();
    discover.updatePreferences.mockReturnValue(
      of({ excludedCollectionIds: ['c1'], dismissedCount: 0 }),
    );
    discover.get.mockReturnValue(
      of(response({ preferences: { excludedCollectionIds: ['c1'], dismissedCount: 0 } })),
    );
    fixture.componentInstance.toggleCollection('c1');
    expect(discover.updatePreferences).toHaveBeenLastCalledWith({ excludedCollectionIds: ['c1'] });
    expect(fixture.componentInstance.isLeftOut('c1')).toBe(true);
    fixture.componentInstance.toggleCollection('c1');
    expect(discover.updatePreferences).toHaveBeenLastCalledWith({ excludedCollectionIds: [] });
  });
});
