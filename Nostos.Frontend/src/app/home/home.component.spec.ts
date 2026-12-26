import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { Book, LibraryStatusCountsDto, PaginatedResponse } from '../core/dtos/book.dtos';
import type { Note } from '../core/dtos/note.dtos';
import { CLOCK } from '../core/clock';
import { homeReaderReturnOriginState } from '../core/navigation/studio-reader-navigation';
import { BooksService } from '../core/services/books.service';
import { NotesService } from '../core/services/notes.service';
import { Home } from './home.component';
import { HOME_BOOK_PAGE_SIZE } from './home-books';
import { localDayKey, startOfLocalMonthIso } from './home-time';

@Component({ standalone: true, template: '' })
class BlankComponent {}

function makeBook(overrides: Partial<Book> & { id: string }): Book {
  return {
    title: overrides.id,
    subtitle: null,
    author: 'An Author',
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
    createdAt: '2026-01-01T00:00:00Z',
    hasFile: true,
    fileName: 'book.epub',
    coverUrl: `/api/books/${overrides.id}/cover`,
    coverVersion: 'v1',
    collectionIds: [],
    lastLocation: null,
    progressPercent: 8,
    lastReadAt: '2026-12-20T10:00:00Z',
    rating: 0,
    isFavorite: false,
    personalReview: null,
    finishedAt: null,
    status: 0,
    ...overrides,
    id: overrides.id,
  };
}

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'n1',
    bookId: 'b1',
    content: '',
    selectedText: 'The words of a kept highlight',
    createdAt: '2026-10-12T10:00:00Z',
    bookTitle: 'Middlemarch',
    bookAuthor: 'George Eliot',
    highlightColour: 'amber',
    cfiRange: 'epubcfi(/6/4!/4/2,/1:0,/1:10)',
    anchorVerified: true,
    sourceAnchorKind: 'epub_cfi',
    ...overrides,
  };
}

function counts(all: number): LibraryStatusCountsDto {
  return { all, notStarted: 0, reading: 0, favorites: 0, finished: 0, unsorted: 0 };
}

function page(items: Book[]): PaginatedResponse<Book> {
  return { items, totalCount: items.length, page: 1, pageSize: HOME_BOOK_PAGE_SIZE };
}

describe('Home', () => {
  let fixture: ComponentFixture<Home> | null = null;
  let clockNow: Date;
  let books: {
    list: ReturnType<typeof vi.fn>;
    getStatusCounts: ReturnType<typeof vi.fn>;
  };
  let notes: { resurfaced: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    clockNow = new Date(2026, 11, 22, 19, 0); // Tuesday evening
    books = {
      list: vi.fn(() =>
        of(
          page([
            makeBook({ id: 'b1', title: 'Moby-Dick', author: 'Herman Melville', progressPercent: 8 }),
          ]),
        ),
      ),
      getStatusCounts: vi.fn(() => of(counts(1))),
    };
    notes = {
      resurfaced: vi.fn(() => of(makeNote())),
    };

    TestBed.configureTestingModule({
      imports: [Home],
      providers: [
        provideRouter([{ path: '**', component: BlankComponent }]),
        { provide: CLOCK, useValue: () => clockNow },
        { provide: BooksService, useValue: books },
        { provide: NotesService, useValue: notes },
      ],
    });
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = null;
    vi.useRealTimers();
  });

  function render(): ComponentFixture<Home> {
    fixture = TestBed.createComponent(Home);
    fixture.detectChanges();
    return fixture;
  }

  const host = (): HTMLElement => fixture!.nativeElement as HTMLElement;
  const text = (): string => host().textContent ?? '';
  const anchorWithText = (label: string): HTMLAnchorElement =>
    Array.from(host().querySelectorAll('a')).find(
      (anchor) => anchor.textContent?.trim() === label,
    ) as HTMLAnchorElement;
  const allHrefs = (): string[] =>
    Array.from(host().querySelectorAll('a')).map((anchor) => anchor.getAttribute('href') ?? '');

  it('asks for the reading desk once and requests the local month highlight', () => {
    render();

    expect(books.list).toHaveBeenCalledTimes(1);
    expect(books.list).toHaveBeenCalledWith({
      filter: 'reading',
      sort: 'lastread',
      groupByWork: true,
      pageSize: 5,
    });
    expect(books.getStatusCounts).not.toHaveBeenCalled();
    expect(notes.resurfaced).toHaveBeenCalledTimes(1);
    expect(notes.resurfaced).toHaveBeenCalledWith(
      startOfLocalMonthIso(clockNow),
      localDayKey(clockNow),
    );
    expect(host().querySelector('h1')?.textContent?.trim()).toBe('Tuesday evening');
    expect(anchorWithText('To read').getAttribute('href')).toBe('/library/to-read');
  });

  it('shows the current book, its progress, and up to four other open books', () => {
    books.list.mockReturnValue(
      of(
        page([
          makeBook({ id: 'b1', title: 'Moby-Dick', author: 'Herman Melville', progressPercent: 8 }),
          makeBook({
            id: 'b2',
            title: 'Middlemarch',
            author: 'George Eliot',
            progressPercent: 31,
            lastReadAt: '2026-12-19T10:00:00Z',
          }),
          makeBook({
            id: 'b3',
            title: 'Meditations',
            author: 'Marcus Aurelius',
            type: 'audiobook',
            fileName: 'meditations.m4b',
            progressPercent: 31,
            lastReadAt: '2026-12-18T10:00:00Z',
          }),
          makeBook({
            id: 'b4',
            title: 'The Odyssey',
            author: 'Homer',
            type: 'audiobook',
            fileName: 'odyssey.m4b',
            progressPercent: 55,
            lastReadAt: '2026-12-17T10:00:00Z',
          }),
          makeBook({
            id: 'b5',
            title: 'Walden',
            author: 'Henry David Thoreau',
            progressPercent: 12,
            lastReadAt: '2026-12-16T10:00:00Z',
          }),
          makeBook({
            id: 'b6',
            title: 'Should Not Appear',
            lastReadAt: '2026-12-15T10:00:00Z',
          }),
        ]),
      ),
    );
    render();

    const current = host().querySelector('.home-current') as HTMLElement;
    expect(current.textContent).toContain('Moby-Dick');
    expect(current.textContent).toContain('Herman Melville');
    expect(current.textContent).toContain('8% read');
    expect(current.querySelector('.home-current__continue')?.textContent?.trim()).toBe('Continue reading');
    expect(current.querySelector('.home-current__details')?.getAttribute('href')).toBe('/library/b1');
    expect(current.querySelector('nostos-progress')).toBeTruthy();
    expect(
      Array.from(current.querySelectorAll('a')).every(
        (anchor) => anchor.getAttribute('href') === '/library/b1',
      ),
    ).toBe(true);

    const drawerToggle = host().querySelector('.home__drawer-toggle') as HTMLButtonElement;
    expect(drawerToggle).toBeTruthy();
    expect(drawerToggle.getAttribute('aria-controls')).toBe('library-collections-sidebar');
    expect(host().querySelector('app-books-view-switch')).toBeNull();

    const rows = Array.from(host().querySelectorAll('.home-open__row'));
    expect(
      rows.map((row) => ({
        title: row.querySelector('.home-open__title')?.textContent?.trim(),
        meta: row.querySelector('.home-open__meta')?.textContent?.trim(),
        href: row.getAttribute('href'),
      })),
    ).toEqual([
      { title: 'Middlemarch', meta: 'Ebook · 31%', href: '/library/b2' },
      { title: 'Meditations', meta: 'Audiobook · 31%', href: '/library/b3' },
      { title: 'The Odyssey', meta: 'Audiobook · 55%', href: '/library/b4' },
      { title: 'Walden', meta: 'Ebook · 12%', href: '/library/b5' },
    ]);
    expect(host().querySelectorAll('nostos-icon.home-open__format svg').length).toBe(4);
    const openLibrary = anchorWithText('Open library');
    expect(openLibrary.getAttribute('href')).toBe('/library');
    expect(openLibrary.querySelector('nostos-icon svg')).toBeTruthy();
    expect(anchorWithText('To read').querySelector('nostos-icon svg')).toBeTruthy();
  });

  it('opens the reader for a readable edition with Home as the return origin', () => {
    render();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    (host().querySelector('.home-current__continue') as HTMLButtonElement).click();

    expect(navigate).toHaveBeenCalledWith(['/read', 'b1'], {
      state: homeReaderReturnOriginState(),
    });
  });

  it('opens the book page for a paper book without a readable file', () => {
    books.list.mockReturnValue(
      of(
        page([
          makeBook({
            id: 'paper',
            title: 'Paper Book',
            type: 'physical',
            hasFile: false,
            fileName: null,
            progressPercent: 12,
          }),
        ]),
      ),
    );
    render();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    (host().querySelector('.home-current__continue') as HTMLButtonElement).click();

    expect(navigate).toHaveBeenCalledWith(['/library', 'paper']);
  });

  it('keeps a download-only book on its book page too', () => {
    books.list.mockReturnValue(
      of(
        page([
          makeBook({
            id: 'mobi',
            title: 'Mobi Book',
            hasFile: true,
            fileName: 'book.mobi',
            progressPercent: 20,
          }),
        ]),
      ),
    );
    render();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    (host().querySelector('.home-current__continue') as HTMLButtonElement).click();

    expect(navigate).toHaveBeenCalledWith(['/library', 'mobi']);
  });

  it('uses the last-read ready edition when the server returns an importing representative', () => {
    books.list.mockReturnValue(
      of(
        page([
          makeBook({
            id: 'importing',
            title: 'Moby-Dick',
            status: 1,
            hasFile: false,
            fileName: null,
            progressPercent: 0,
            lastReadAt: null,
            otherEditions: [
              {
                id: 'ready',
                type: 'ebook',
                format: 'ebook',
                progressPercent: 40,
                finishedAt: null,
                lastReadAt: '2026-12-20T10:00:00Z',
                hasFile: true,
                fileName: 'book.epub',
                narrator: null,
                duration: null,
                edition: null,
                title: 'Moby-Dick',
                author: 'Herman Melville',
                coverVersion: 'v-ready',
              },
            ],
          }),
        ]),
      ),
    );
    render();

    expect(host().querySelector('.home-current__title')?.textContent?.trim()).toBe('Moby-Dick');
    expect(host().querySelector('.home-current__progress')?.textContent?.trim()).toBe('40% read');
    expect(host().querySelector('.home-current__cover')?.getAttribute('href')).toBe('/library/ready');
    expect(host().querySelector('.home-current__cover img')?.getAttribute('src')).toContain(
      '/api/books/ready/cover/thumbnail',
    );
    expect(books.getStatusCounts).not.toHaveBeenCalled();
  });

  it('does not show a book that is only importing', () => {
    books.list.mockReturnValue(
      of(
        page([
          makeBook({
            id: 'importing',
            title: 'Still Downloading',
            status: 1,
            hasFile: false,
            progressPercent: 0,
            lastReadAt: null,
            otherEditions: [],
          }),
        ]),
      ),
    );
    books.getStatusCounts.mockReturnValue(of(counts(2)));
    render();

    expect(text()).not.toContain('Still Downloading');
    expect(text()).toContain('Nothing open right now');
  });

  it('shows the empty library state with Add a book when there are no books at all', () => {
    books.list.mockReturnValue(of(page([])));
    books.getStatusCounts.mockReturnValue(of(counts(0)));
    notes.resurfaced.mockReturnValue(of(null));
    render();

    expect(books.getStatusCounts).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Your desk is waiting');
    expect(text()).not.toContain('Nothing open right now');
    expect(anchorWithText('Add a book').getAttribute('href')).toBe('/library?add=book');
    expect(host().querySelector('.home-highlight')).toBeNull();
  });

  it('shows nothing open with Library and To read links, and still shows the highlight', () => {
    books.list.mockReturnValue(of(page([])));
    books.getStatusCounts.mockReturnValue(of(counts(3)));
    render();

    expect(books.getStatusCounts).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Nothing open right now');
    expect(text()).not.toContain('Your desk is waiting');
    const hrefs = allHrefs();
    expect(hrefs).toContain('/library');
    expect(hrefs.filter((href) => href === '/library/to-read').length).toBeGreaterThanOrEqual(1);
    expect(host().querySelector('.home-highlight')).toBeTruthy();
    expect(text()).toContain('The words of a kept highlight');
    expect(text()).toContain('— George Eliot, Middlemarch');
  });

  it('shows a quiet notice with Try again after a failed load, and retries', () => {
    books.list.mockReturnValueOnce(throwError(() => new Error('offline')));
    render();

    expect(host().querySelector('[appNotice]')?.textContent).toContain('Your desk could not be loaded.');
    expect(host().querySelector('[appNotice]')?.getAttribute('role')).toBe('alert');
    expect(text()).not.toContain('Your desk is waiting');

    books.list.mockReturnValueOnce(of(page([makeBook({ id: 'b1', title: 'Back Again' })])));
    const tryAgain = Array.from(host().querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Try again',
    ) as HTMLButtonElement;
    tryAgain.click();
    fixture!.detectChanges();

    expect(books.list).toHaveBeenCalledTimes(2);
    expect(text()).toContain('Back Again');
    expect(host().querySelector('[appNotice]')).toBeNull();
  });

  it('waits 300 ms before showing loading text and never flashes an empty state', () => {
    const pending = new Subject<PaginatedResponse<Book>>();
    books.list.mockReturnValue(pending.asObservable());
    vi.useFakeTimers();
    render();

    expect(text()).not.toContain('Loading your desk');
    expect(text()).not.toContain('Your desk is waiting');
    expect(text()).not.toContain('Nothing open right now');

    vi.advanceTimersByTime(299);
    fixture!.detectChanges();
    expect(text()).not.toContain('Loading your desk');

    vi.advanceTimersByTime(1);
    fixture!.detectChanges();
    expect(text()).toContain('Loading your desk…');

    pending.next(page([makeBook({ id: 'b1', title: 'Arrived Book' })]));
    fixture!.detectChanges();
    expect(text()).toContain('Arrived Book');
    expect(text()).not.toContain('Loading your desk');
  });

  it('hides only the highlight when the highlight request fails', () => {
    notes.resurfaced.mockReturnValue(throwError(() => new Error('offline')));
    render();

    expect(text()).toContain('Moby-Dick');
    expect(host().querySelector('.home-highlight')).toBeNull();
    expect(host().querySelector('[appNotice]')).toBeNull();
    expect(text()).not.toContain('Your desk is waiting');
  });

  it('shows the highlight with its pen, kept month and a link to its place', () => {
    render();

    const section = host().querySelector('.home-highlight') as HTMLElement;
    expect(section.querySelector('h2')?.textContent?.trim()).toBe('You kept this in October');
    expect(section.querySelector('.home-highlight__meta')?.textContent?.trim()).toBe(
      '— George Eliot, Middlemarch',
    );
    const quote = section.querySelector('blockquote') as HTMLElement;
    expect(quote.textContent?.trim()).toBe('The words of a kept highlight');
    expect(quote.style.getPropertyValue('--nostos-accent-rail-color')).toBe(
      'var(--highlight-amber)',
    );
    const link = section.querySelector('a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toContain('/read/b1');
    expect(link.getAttribute('href')).toContain('sourceCfi=');

    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    link.click();
    expect(navigateByUrl).toHaveBeenCalledTimes(1);
    const urlTree = navigateByUrl.mock.calls[0][0] as Parameters<Router['serializeUrl']>[0];
    expect(router.serializeUrl(urlTree)).toContain('/read/b1?sourceCfi=');
    expect((navigateByUrl.mock.calls[0][1] as { state?: unknown })?.state).toEqual(
      homeReaderReturnOriginState(),
    );
  });

  it('adds the year to the kept month when the highlight is from another year', () => {
    notes.resurfaced.mockReturnValue(of(makeNote({ createdAt: '2025-10-12T10:00:00Z' })));
    render();
    expect(host().querySelector('.home-highlight h2')?.textContent?.trim()).toBe(
      'You kept this in October 2025',
    );
  });

  it('opens a highlight without a reader location on its book page', () => {
    notes.resurfaced.mockReturnValue(
      of(
        makeNote({
          cfiRange: undefined,
          sourceAnchorKind: 'unknown',
          sourceAnchorValue: null,
          anchorVerified: false,
          anchorNeedsRepin: false,
        }),
      ),
    );
    render();
    const link = host().querySelector('.home-highlight__link') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/library/b1');
  });

  it('reads the latest progress again when Home is opened again after reading', () => {
    render();
    expect(host().querySelector('.home-current__progress')?.textContent?.trim()).toBe('8% read');

    fixture!.destroy();
    fixture = null;
    const fresh = page([makeBook({ id: 'b1', title: 'Moby-Dick', progressPercent: 42 })]);
    books.list.mockReturnValueOnce(of(fresh));
    render();

    expect(books.list).toHaveBeenCalledTimes(2);
    expect(host().querySelector('.home-current__progress')?.textContent?.trim()).toBe('42% read');
  });

  it('refreshes the heading and highlight when the tab returns on a new day part or day', () => {
    render();
    expect(host().querySelector('h1')?.textContent?.trim()).toBe('Tuesday evening');
    expect(notes.resurfaced).toHaveBeenCalledTimes(1);

    // Same day part: no refresh.
    document.dispatchEvent(new Event('visibilitychange'));
    expect(notes.resurfaced).toHaveBeenCalledTimes(1);

    clockNow = new Date(2026, 11, 22, 12, 30);
    document.dispatchEvent(new Event('visibilitychange'));
    fixture!.detectChanges();
    expect(host().querySelector('h1')?.textContent?.trim()).toBe('Tuesday afternoon');
    expect(notes.resurfaced).toHaveBeenCalledTimes(2);

    clockNow = new Date(2026, 11, 23, 9, 0);
    document.dispatchEvent(new Event('visibilitychange'));
    fixture!.detectChanges();
    expect(host().querySelector('h1')?.textContent?.trim()).toBe('Wednesday morning');
    expect(notes.resurfaced).toHaveBeenCalledTimes(3);
    expect(notes.resurfaced.mock.calls[2][1]).toBe('2026-12-23');
  });

  it('toggles the shared Books drawer when the phone menu trigger is clicked', () => {
    render();
    const toggle = host().querySelector('.home__drawer-toggle') as HTMLButtonElement;
    const before = fixture!.componentInstance.sidebarExpanded();

    toggle.click();
    fixture!.detectChanges();

    expect(fixture!.componentInstance.sidebarExpanded()).toBe(!before);
    expect(toggle.getAttribute('aria-expanded')).toBe(String(!before));
  });
});
