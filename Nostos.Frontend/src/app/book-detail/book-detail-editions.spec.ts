/**
 * The book page for one book across editions (issue #1301): the book's status,
 * a notes feed that holds still across editions, the edition's own rating and
 * the reviews an edition keeps.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';

import { BookDetail, COVER_LIFT_MS, COVER_PULL_MS } from './book-detail.component';
import type { Book, EditionSummaryDto } from '../core/dtos/book.dtos';
import { FinishEditionsService } from '../core/services/finish-editions.service';
import { brainReads, notesPage } from './book-detail.testing';

const epub: Book = {
  id: 'b1',
  title: 'The Magic Mountain',
  subtitle: null,
  author: 'Thomas Mann',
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
  createdAt: '2026-08-01T08:00:00+02:00',
  hasFile: true,
  fileName: 'mountain.epub',
  coverUrl: null,
  collectionIds: [],
  lastLocation: null,
  progressPercent: 0,
  lastReadAt: null,
  rating: 4,
  isFavorite: true,
  personalReview: 'A sanatorium for the whole of Europe.',
  finishedAt: null,
  workId: 'w1',
  editionCount: 2,
};

const audioSummary: EditionSummaryDto = {
  id: 'b2',
  type: 'audiobook',
  progressPercent: 0,
  hasFile: true,
  fileName: null,
};

describe('BookDetail across editions', () => {
  let fixture: ComponentFixture<BookDetail>;
  let component: BookDetail;
  let httpMock: HttpTestingController;
  let routeId = 'b1';

  function twoEditions(overrides: Partial<Book> = {}, audio: Partial<EditionSummaryDto> = {}): Book {
    return { ...epub, otherEditions: [{ ...audioSummary, ...audio }], ...overrides };
  }

  async function setup(initial: Book, notes: Parameters<typeof notesPage>[0] = []) {
    routeId = initial.id;
    fixture = TestBed.createComponent(BookDetail);
    component = fixture.componentInstance;
    await fixture.whenStable();
    fixture.detectChanges();

    // The notes are first asked for by the book's own id, beside the book.
    const byBook = httpMock.expectOne((request) => request.url === '/api/notes' && request.params.has('bookId'));
    httpMock.expectOne(`/api/books/${initial.id}`).flush(initial);
    if (initial.workId && initial.otherEditions?.length) {
      // A book with editions reads by its work; the first read was the wrong
      // one and is never shown.
      byBook.flush(notesPage([{ id: 'wrong-edition-only' }]));
      httpMock.expectOne((request) => request.url === '/api/notes' && request.params.has('workId')).flush(notesPage(notes));
    } else {
      byBook.flush(notesPage(notes));
    }
    httpMock.expectOne('/api/collections').flush([]);
    httpMock.match(brainReads).forEach((request) => request.flush([]));
    fixture.detectChanges();
  }

  const el = () => fixture.nativeElement as HTMLElement;
  const statusPill = () => el().querySelector('.status-dropdown .nostos-dropdown__trigger') as HTMLButtonElement;
  const switcherTrigger = () => el().querySelector('.edition-switcher .es-trigger') as HTMLButtonElement;

  function menuItems(): HTMLButtonElement[] {
    switcherTrigger().click();
    fixture.detectChanges();
    return Array.from(document.querySelectorAll('.nostos-menu-item')) as HTMLButtonElement[];
  }
  const labelOf = (item: Element) => item.querySelector('.nostos-menu-item__label')?.textContent?.trim();
  const hintOf = (item: Element) => item.querySelector('.nostos-menu-item__hint')?.textContent?.trim();

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BookDetail],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ActivatedRoute, useFactory: () => ({ paramMap: of(convertToParamMap({ id: routeId })) }) },
      ],
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((overlay) => (overlay.innerHTML = ''));
    httpMock.match(brainReads).forEach((request) => {
      if (!request.cancelled) request.flush([]);
    });
    httpMock.verify();
  });

  // ── Hero and cover stack (issue #1923) ─────────────────────────────────────

  /** A three-plus edition book whose editions carry covers from the #1922 contract. */
  function stackedBook(overrides: Partial<Book> = {}): Book {
    return twoEditions({
      coverUrl: '/api/books/b1/cover',
      coverVersion: 'v1',
      workId: 'w1',
      editionCount: 5,
      otherEditions: [
        { ...audioSummary, id: 'b2', type: 'audiobook', coverVersion: 'v2' },
        { ...audioSummary, id: 'b3', type: 'physical', fileName: null, coverVersion: 'v3' },
        { ...audioSummary, id: 'b4', type: 'ebook', fileName: 'notes.pdf', coverVersion: 'v4' },
        { ...audioSummary, id: 'b5', type: 'ebook', fileName: 'plain.epub', coverVersion: null },
      ],
      ...overrides,
    });
  }

  describe('hero and cover stack', () => {
    it('shows the book subtitle and author in the hero, never the edition translator or editor', async () => {
      await setup(
        twoEditions({ subtitle: 'A Novel', translator: 'Desmond Lee', editor: 'Edith Hamilton' }),
      );

      const hero = el().querySelector('.book-hero') as HTMLElement;
      expect(hero.querySelector('.book-subtitle')?.textContent?.trim()).toBe('A Novel');
      expect(hero.querySelector('.hero-contributors')).toBeNull();
      expect(hero.textContent).not.toContain('Desmond Lee');
      expect(hero.textContent).not.toContain('Edith Hamilton');

      const edition = el().querySelector('[data-testid="this-edition"]') as HTMLElement;
      expect(edition.textContent).toContain('Translator');
      expect(edition.textContent).toContain('Desmond Lee');
      expect(edition.textContent).toContain('Editor');
      expect(edition.textContent).toContain('Edith Hamilton');
    });

    it('shows the active edition in front and up to two sibling covers with covers behind it', async () => {
      await setup(stackedBook());

      const front = el().querySelector('.cover-frame img') as HTMLImageElement;
      expect(front.getAttribute('src')).toBe('/api/books/b1/cover?v=v1');

      const backs = Array.from(el().querySelectorAll('button.cover-back')) as HTMLButtonElement[];
      expect(backs.length).toBe(2);
      expect(backs.map((b) => b.getAttribute('aria-label'))).toEqual([
        'Switch to Audiobook',
        'Switch to PDF',
      ]);
      expect(backs.map((b) => b.querySelector('img')?.getAttribute('src'))).toEqual([
        '/api/books/b2/cover?v=v2',
        '/api/books/b4/cover?v=v4',
      ]);

      // 14px per step up and to the right; the nearest is brightest.
      expect(backs[0].style.left).toBe('14px');
      expect(backs[0].style.top).toBe('14px');
      expect(backs[0].classList.contains('cover-back--1')).toBe(true);
      expect(backs[1].style.left).toBe('28px');
      expect(backs[1].style.top).toBe('0px');
      expect(backs[1].classList.contains('cover-back--2')).toBe(true);
      expect(el().querySelector('.cover-card')!.classList.contains('has-stack')).toBe(true);
    });

    it('keeps editions without a cover in the stack, with a borrowed cover', async () => {
      await setup(
        stackedBook({
          otherEditions: [
            { ...audioSummary, id: 'b2', type: 'audiobook', coverVersion: null },
            { ...audioSummary, id: 'b3', type: 'physical', fileName: null, coverVersion: null },
          ],
        }),
      );

      const backs = Array.from(el().querySelectorAll('button.cover-back')) as HTMLButtonElement[];
      expect(backs.map((b) => b.getAttribute('aria-label'))).toEqual(['Switch to Audiobook', 'Switch to Physical']);
      expect(backs.map((b) => b.querySelector('img')?.getAttribute('src'))).toEqual([
        '/api/books/b1/cover?v=v1',
        '/api/books/b1/cover?v=v1',
      ]);
      // Only the front cover is tagged; behind it a tag would peek out cut in half.
      expect(el().querySelector('.nostos-book-cover__tag')).toBeNull();
    });

    it('borrows a cover in front without offering to remove it', async () => {
      await setup(stackedBook({ coverUrl: null, coverVersion: null }));

      const front = el().querySelector('.cover-frame img') as HTMLImageElement;
      expect(front.getAttribute('src')).toBe('/api/books/b3/cover?v=v3');
      expect(el().querySelector('.cover-frame .nostos-book-cover__tag')).toBeTruthy();
      expect(el().querySelector('#removeCover')).toBeNull();
    });

    it('stacks generated covers when no edition has an image', async () => {
      await setup(
        stackedBook({
          coverUrl: null,
          coverVersion: null,
          otherEditions: [{ ...audioSummary, id: 'b2', type: 'audiobook', coverVersion: null }],
        }),
      );

      expect(el().querySelectorAll('.cover-stack-art .nostos-book-cover__generated').length).toBe(2);
      expect(el().querySelector('button.cover-back .nostos-book-cover__format')?.textContent).toBe('Audiobook');
    });

    it('draws no stack for a single-edition book', async () => {
      await setup({ ...epub, otherEditions: [], editionCount: 1 });

      expect(el().querySelector('button.cover-back')).toBeNull();
      expect(el().querySelector('.cover-card')!.classList.contains('has-stack')).toBe(false);
      expect(el().querySelector<HTMLElement>('.cover-stack')!.style.getPropertyValue('--cover-stack-shift')).toBe('0px');
    });

    it('switches to the edition behind a back cover through the router', async () => {
      const router = TestBed.inject(Router);
      const navigateSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      await setup(stackedBook());

      const back = el().querySelector('button.cover-back') as HTMLButtonElement;
      expect(back.tagName).toBe('BUTTON');
      back.click();

      expect(navigateSpy).toHaveBeenCalledWith(['/library', 'b2']);
    });

    it('moves the chosen cover to the front with a View Transition when supported', async () => {
      const router = TestBed.inject(Router);
      const navigateSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const updates: Array<() => void | Promise<void>> = [];
      const start = vi.fn((update: () => void | Promise<void>) => {
        updates.push(update);
        return {
          finished: Promise.resolve(),
          ready: Promise.resolve(),
          updateCallbackDone: Promise.resolve(),
        } as unknown as ViewTransition;
      });
      Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start });
      try {
        await setup(stackedBook());
        vi.useFakeTimers();
        const back = el().querySelector('button.cover-back') as HTMLButtonElement;
        back.click();
        fixture.detectChanges();

        // The card shuffle: out from behind the stack, onto it, then the move.
        expect(back.classList).toContain('cover-back--pulled');
        expect(back.classList).not.toContain('cover-back--lifted');
        expect(start).not.toHaveBeenCalled();
        // A second click while the card is out is ignored.
        (el().querySelectorAll('button.cover-back')[1] as HTMLButtonElement).click();
        await vi.advanceTimersByTimeAsync(COVER_PULL_MS);
        fixture.detectChanges();
        expect(back.classList).toContain('cover-back--lifted');
        expect(start).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(COVER_LIFT_MS);

        expect(start).toHaveBeenCalledTimes(1);
        const result = updates[0]();
        expect(navigateSpy).toHaveBeenCalledWith(['/library', 'b2']);
        component.store.book.set({
          ...stackedBook(),
          id: 'b2',
          type: 'audiobook',
          fileName: null,
          coverUrl: '/api/books/b2/cover',
          coverVersion: 'v2',
          otherEditions: [
            { ...audioSummary, id: 'b1', type: 'ebook', fileName: 'mountain.epub', coverVersion: 'v1' },
            { ...audioSummary, id: 'b3', type: 'physical', fileName: null, coverVersion: 'v3' },
            { ...audioSummary, id: 'b4', type: 'ebook', fileName: 'notes.pdf', coverVersion: 'v4' },
            { ...audioSummary, id: 'b5', type: 'ebook', fileName: 'plain.epub', coverVersion: null },
          ],
        });
        fixture.detectChanges();
        // The transition holds the old page until the new edition has painted.
        await vi.advanceTimersByTimeAsync(100);
        await result;
        // View-transition names ride on the cover layers.
        expect(el().querySelector<HTMLElement>('.cover-frame')!.style.getPropertyValue('view-transition-name')).toBe('cover-b2');
        // The cover left behind goes straight behind the new front one, so no
        // cover crosses another on the way; the card is back in the stack.
        const backs = Array.from(el().querySelectorAll<HTMLElement>('button.cover-back'));
        expect(backs.map((b) => b.style.getPropertyValue('view-transition-name'))).toEqual(['cover-b1', 'cover-b4']);
        expect(backs[0].classList).toContain('cover-back--1');
        expect(el().querySelector('.cover-back--pulled')).toBeNull();
        expect(navigateSpy).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
        delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
      }
    });

    it('swaps plainly under prefers-reduced-motion', async () => {
      const router = TestBed.inject(Router);
      const navigateSpy = vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const start = vi.fn();
      Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start });
      const originalMatchMedia = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
      try {
        await setup(stackedBook());
        (el().querySelector('button.cover-back') as HTMLButtonElement).click();

        expect(start).not.toHaveBeenCalled();
        expect(navigateSpy).toHaveBeenCalledWith(['/library', 'b2']);
      } finally {
        delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
        if (originalMatchMedia) window.matchMedia = originalMatchMedia;
        else delete (window as unknown as { matchMedia?: unknown }).matchMedia;
      }
    });

    it('follows the front cover with the hero art and resets its loaded state on a switch', async () => {
      await setup(stackedBook());
      const firstArt = el().querySelector('.hero-art img') as HTMLImageElement;
      expect(firstArt.getAttribute('src')).toContain('/api/books/b1/cover/thumbnail?width=640&v=v1');

      firstArt.dispatchEvent(new Event('error'));
      fixture.detectChanges();
      expect(el().querySelector('.book-hero')!.classList.contains('no-art')).toBe(true);

      component.store.book.set({
        ...stackedBook(),
        id: 'b2',
        type: 'audiobook',
        fileName: null,
        coverUrl: '/api/books/b2/cover',
        coverVersion: 'v2',
      });
      fixture.detectChanges();
      fixture.detectChanges();

      const nextArt = el().querySelector('.hero-art img') as HTMLImageElement;
      expect(nextArt.getAttribute('src')).toContain('/api/books/b2/cover/thumbnail?width=640&v=v2');
      expect(el().querySelector('.book-hero')!.classList.contains('no-art')).toBe(false);
    });
  });

  // ── Details rail and About this edition (issue #1923) ───────────────────────

  describe('About the book / This edition', () => {
    it('shows About this edition only when the edition has its own blurb', async () => {
      await setup(twoEditions({ description: 'The book blurb', editionDescription: null }));

      expect(el().querySelector('[data-testid="about-this-edition"]')).toBeNull();
      expect(el().querySelector('#synopsis-text')?.textContent).toContain('The book blurb');

      fixture.destroy();
      await setup(twoEditions({ description: 'The book blurb', editionDescription: 'The audio blurb' }));

      const about = el().querySelector('[data-testid="about-this-edition"]') as HTMLElement;
      expect(about).toBeTruthy();
      expect(about.textContent).toContain('About this edition');
      expect(about.textContent).toContain('The audio blurb');
      expect(about.closest('[data-testid="this-edition"]')).toBeTruthy();
      expect(el().querySelector('#synopsis-text')?.textContent).toContain('The book blurb');
      expect(el().querySelector('#synopsis-text')?.textContent).not.toContain('The audio blurb');
    });

    it('collapses a long About this edition blurb with Show all / Show less', async () => {
      await setup(twoEditions({ editionDescription: 'A long edition blurb. '.repeat(60) }));

      const about = el().querySelector('[data-testid="about-this-edition"]') as HTMLElement;
      expect(about.classList.contains('expanded')).toBe(false);
      const toggle = about.querySelector('.edition-about-toggle') as HTMLButtonElement;
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.getAttribute('aria-controls')).toBe('edition-description-text');
      expect(about.querySelector('#edition-description-text')).toBeTruthy();
      expect(about.querySelector('.fade-overlay')).toBeTruthy();
      expect(toggle.textContent).toContain('Show all');

      toggle.click();
      fixture.detectChanges();

      expect(about.classList.contains('expanded')).toBe(true);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(about.querySelector('.fade-overlay')).toBeNull();
      expect(toggle.textContent).toContain('Show less');
    });

    it('puts the edition-specific metadata, title, subtitle and collections in This edition', async () => {
      await setup(
        twoEditions({
          type: 'audiobook',
          editionTitle: 'Der Zauberberg',
          editionSubtitle: 'Second edition, revised',
          edition: '2nd edition',
          translator: 'Desmond Lee',
          narrator: 'Michael Scott',
          duration: '11h 2m',
          publishedDate: '2024',
          publisher: 'Strelbytskyy Multimedia Publishing',
          placeOfPublication: 'Kyiv',
          asin: 'B0TESTASIN',
          language: 'en',
          collectionIds: ['c1'],
        }),
      );
      component.store.collections.set([{ id: 'c1', name: 'Philosophy' } as never]);
      fixture.detectChanges();

      const edition = el().querySelector('[data-testid="this-edition"]') as HTMLElement;
      for (const value of [
        'Der Zauberberg',
        'Second edition, revised',
        '2nd edition',
        'Desmond Lee',
        'Michael Scott',
        '11h 2m',
        '2024',
        'Strelbytskyy Multimedia Publishing',
        'Kyiv',
        'B0TESTASIN',
        'EN',
        'Philosophy',
      ]) {
        expect(edition.textContent).toContain(value);
      }
      expect(edition.textContent).not.toContain('First published');
    });

    it('renders This edition directly above the body on phone and in the rail on desktop', async () => {
      await setup(twoEditions({ publisher: 'Penguin Classics', pageCount: 416 }));

      const desktopSide = el().querySelector('.detail-side') as HTMLElement;
      expect(desktopSide.querySelector('[data-testid="this-edition"]')).toBeTruthy();
      const about = desktopSide.querySelector('[data-testid="about-book"]')!;
      const edition = desktopSide.querySelector('[data-testid="this-edition"]')!;
      expect(about.compareDocumentPosition(edition)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

      component.compactLayout.set(true);
      fixture.detectChanges();

      const container = el().querySelector('.container.lg') as HTMLElement;
      const above = container.querySelector('.edition-above-body') as HTMLElement;
      expect(above).toBeTruthy();
      expect(above.querySelector('[data-testid="this-edition"]')).toBeTruthy();
      const grid = container.querySelector('.detail-grid') as HTMLElement;
      expect(above.compareDocumentPosition(grid)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(grid.querySelector('[data-testid="this-edition"]')).toBeNull();
      expect(grid.querySelector('[data-testid="about-book"]')).toBeTruthy();

      component.compactLayout.set(false);
      fixture.detectChanges();
      expect(el().querySelector('.edition-above-body')).toBeNull();
      expect(el().querySelector('.detail-side [data-testid="this-edition"]')).toBeTruthy();
    });
  });

  // ── Status ──────────────────────────────────────────────────────────────────

  describe('reading status', () => {
    it('says the status of the edition on screen, whatever the others are', async () => {
      await setup(twoEditions({ progressPercent: 100, finishedAt: '2026-09-01T08:00:00Z' }));
      expect(statusPill().textContent).toContain('Finished');
      expect(statusPill().querySelector('.nostos-dropdown__detail')).toBeNull();

      // A reread in the other edition does not change what this copy says.
      fixture.destroy();
      await setup(
        twoEditions(
          { progressPercent: 100, finishedAt: '2026-01-01T08:00:00Z', lastReadAt: '2026-01-01T08:00:00Z' },
          { progressPercent: 34, lastReadAt: '2026-10-01T08:00:00Z' },
        ),
      );
      expect(statusPill().textContent).toContain('Finished');
    });

    it('is Not started on an untouched edition although another one is Finished', async () => {
      await setup(twoEditions({}, { progressPercent: 100, finishedAt: '2026-09-01T08:00:00Z' }));
      expect(statusPill().textContent).toContain('Not started');
    });

    it('shows the finished date and saves a date picked by the reader', async () => {
      await setup(twoEditions({ progressPercent: 100, finishedAt: '2026-09-01T12:00:00Z' }));
      const input = el().querySelector('.finished-date input') as HTMLInputElement;
      expect(input.value).toBe('2026-09-01');

      input.value = '2026-08-15';
      input.dispatchEvent(new Event('change'));
      const put = httpMock.expectOne((request) => request.method === 'PUT' && request.url === '/api/books/b1');
      expect(new Date((put.request.body as { finishedAt: string }).finishedAt).getDate()).toBe(15);
      put.flush(twoEditions({ progressPercent: 100, finishedAt: '2026-08-15T12:00:00Z' }));
    });

    it('shows the figure of the edition on screen when it is the one being read', async () => {
      await setup(
        twoEditions(
          { progressPercent: 37, lastReadAt: '2026-10-01T08:00:00Z', lastLocation: 'cfi' },
          { progressPercent: 34, lastReadAt: '2026-10-05T08:00:00Z' },
        ),
      );
      expect(statusPill().querySelector('.nostos-dropdown__detail')?.textContent?.trim()).toBe('· 37%');
    });

    it('asks to clear the place in both editions and resets them all', async () => {
      await setup(twoEditions({ progressPercent: 100, finishedAt: '2026-09-01T08:00:00Z' }));

      statusPill().click();
      fixture.detectChanges();
      const notStarted = Array.from(el().querySelectorAll('.status-dropdown .nostos-dropdown__option')).find((o) =>
        o.textContent?.includes('Not started'),
      ) as HTMLElement;
      notStarted.click();
      fixture.detectChanges();

      expect(el().querySelector('.status-confirm .confirm-modal-card')?.textContent).toContain(
        'clear your place in both editions of this book',
      );
      (el().querySelector('.status-confirm .btn-confirm') as HTMLButtonElement).click();
      fixture.detectChanges();

      const reset = httpMock.expectOne(
        (request) => request.method === 'POST' && request.url === '/api/books/b1/progress/reset',
      );
      expect(reset.request.params.get('allEditions')).toBe('true');
      reset.flush({});
      httpMock.expectOne('/api/books/b1').flush(twoEditions());
    });

    it('names the number of editions when there are more than two', async () => {
      await setup(
        twoEditions({ progressPercent: 100, finishedAt: '2026-09-01T08:00:00Z' }, {}),
      );
      component.store.book.update((book) =>
        book ? { ...book, otherEditions: [...book.otherEditions!, { ...audioSummary, id: 'b3', type: 'physical' }] } : book,
      );
      component.pendingStatus.set('notstarted');
      fixture.detectChanges();

      expect(component.statusConfirm()?.description).toContain('all 3 editions of this book');
    });

    it('keeps the single-edition question as it was', async () => {
      await setup({ ...epub, otherEditions: [], progressPercent: 40, lastLocation: 'cfi' });
      component.pendingStatus.set('notstarted');

      expect(component.statusConfirm()?.description).toContain('clear your saved page position');
      expect(component.statusConfirm()?.description).not.toContain('editions');
    });

    it('asks before finishing a work and marks Finished on the edition on screen only', async () => {
      await setup(twoEditions({ progressPercent: 40, lastLocation: 'cfi', lastReadAt: '2026-10-01T08:00:00Z' }));
      const finishEditions = TestBed.inject(FinishEditionsService);

      component.selectStatusOption('finished');
      fixture.detectChanges();

      expect(finishEditions.pending()?.prompt.description).toBe('Audiobook is not finished.');
      httpMock.expectNone((request) => request.method === 'PUT');
      finishEditions.resolve('only');

      const put = httpMock.expectOne((request) => request.method === 'PUT' && request.url === '/api/books/b1');
      expect(put.request.body).toEqual({ isFinished: true });
      put.flush(twoEditions({ progressPercent: 100, finishedAt: '2026-10-02T08:00:00Z' }));
    });
  });

  // ── Notes ───────────────────────────────────────────────────────────────────

  describe('notes feed', () => {
    const notes = [
      { id: 'n1', bookId: 'b1', bookFormat: 'ebook', content: 'Chapter three.', sourceAnchorKind: 'unknown' },
      { id: 'n2', bookId: 'b2', bookFormat: 'audiobook', content: 'Too jolly.', sourceAnchorKind: 'audio_timestamp', sourceAnchorValue: '11560', anchorVerified: true },
      { id: 'n3', bookId: 'b1', bookFormat: 'ebook', content: 'Counting weeks.' },
    ];

    it('is read by the work for a book with several editions, and by the book for one', async () => {
      await setup(twoEditions(), notes);
      expect(component.filteredNotes().length).toBe(3);
    });

    it('asks for the book\'s own notes when it has one edition', async () => {
      // `setup` only accepts the request when it filters by the book.
      await setup({ ...epub, otherEditions: [], editionCount: 1 }, [{ id: 'n1', bookId: 'b1' }]);
      expect(component.filteredNotes().length).toBe(1);
    });

    it('names the edition on each note of a multi-edition book', async () => {
      await setup(twoEditions(), notes);

      const formats = Array.from(el().querySelectorAll('.notes-feed [data-testid="note-edition-format"]')).map((f) =>
        f.getAttribute('aria-label'),
      );
      expect(formats).toEqual(['Ebook', 'Audiobook', 'Ebook']);
    });

    it('does not name the edition on a single-edition book', async () => {
      await setup({ ...epub, otherEditions: [], editionCount: 1 }, [{ id: 'n1', bookId: 'b1', bookFormat: 'ebook' }]);

      expect(el().querySelector('[data-testid="note-edition-format"]')).toBeNull();
      expect(el().querySelector('.notes-edition-filter')).toBeNull();
    });

    it('filters by edition, counts what is shown and falls back to all', async () => {
      await setup(twoEditions(), notes);

      const filter = el().querySelector('.notes-edition-filter') as HTMLElement;
      expect(filter.querySelector('.nostos-dropdown__value')?.textContent?.trim()).toBe('All editions');
      (filter.querySelector('.nostos-dropdown__trigger') as HTMLButtonElement).click();
      fixture.detectChanges();
      const options = Array.from(filter.querySelectorAll('.nostos-dropdown__option'));
      expect(options.map((o) => o.textContent?.trim())).toEqual(['All editions', 'Ebook · 2', 'Audiobook · 1']);

      (options[2] as HTMLElement).click();
      fixture.detectChanges();
      expect(el().querySelectorAll('.notes-feed app-note-item').length).toBe(1);
      expect(el().querySelector('.notes-header [appBadge], .notes-header .badge, .notes-header span')?.textContent).toContain('1');

      component.store.removeNote('n2');
      fixture.detectChanges();
      expect(component.notesEditionValue()).toBe('all');
      expect(el().querySelector('.notes-edition-filter')).toBeNull();
    });

    it('has no filter when the notes come from one edition', async () => {
      await setup(twoEditions(), [notes[0], notes[2]]);

      expect(el().querySelector('.notes-edition-filter')).toBeNull();
      expect(el().querySelectorAll('.notes-feed app-note-item').length).toBe(2);
    });

    it('names two editions of one format as the edition switcher does', async () => {
      await setup(
        twoEditions(
          { edition: '1st' },
          { type: 'ebook', fileName: 'other.epub', edition: '2nd' },
        ),
        [
          { id: 'n1', bookId: 'b1', bookFormat: 'ebook' },
          { id: 'n2', bookId: 'b2', bookFormat: 'ebook' },
        ],
      );

      expect(component.noteEditionOptions().map((o) => o.label)).toEqual([
        'All editions',
        'Ebook · 1st edition · 1',
        'Ebook · 2nd edition · 1',
      ]);
    });

    it('keeps the feed when another edition of the same book is opened', async () => {
      await setup(twoEditions(), notes);

      component.store.loadAllData('b2');
      fixture.detectChanges();
      expect(component.store.notes().length).toBe(3);

      const sibling = { ...epub, id: 'b2', type: 'audiobook', fileName: null, otherEditions: [{ ...audioSummary, id: 'b1', type: 'ebook' }] };
      httpMock.expectOne('/api/books/b2').flush(sibling);
      httpMock.match('/api/collections').forEach((request) => request.flush([]));
      fixture.detectChanges();

      // The same work: no second read of the notes, and nothing changed on screen.
      httpMock.expectNone((request) => request.url === '/api/notes');
      expect(component.store.notes().map((note) => note.id)).toEqual(['n1', 'n2', 'n3']);
    });
  });

  // ── Edition rating ──────────────────────────────────────────────────────────

  describe('edition rating', () => {
    it('adds "Rate this edition" after the editions, and nothing for a single edition', async () => {
      await setup(twoEditions());
      const items = menuItems();

      expect(items.map(labelOf)).toEqual(['Audiobook', 'Ebook', 'Rate this edition']);
      expect(document.querySelector('.nostos-menu [role="separator"], .nostos-menu hr')).not.toBeNull();
    });

    it('says "Rate the narration" on an audiobook', async () => {
      const audio = twoEditions({ id: 'b2', type: 'audiobook', fileName: null }, { id: 'b1', type: 'ebook', fileName: 'x.epub' });
      await setup(audio);

      expect(menuItems().map(labelOf)).toContain('Rate the narration');
    });

    it('offers no rating row on a single-edition book', async () => {
      await setup({ ...epub, otherEditions: [], editionCount: 1 });

      expect(el().querySelector('.edition-switcher')).toBeNull();
      expect(component.editionRatingAction()).toBeNull();
      expect(el().querySelector('.strip-edition-rating')).toBeNull();
    });

    it('reveals empty stars under the verdict row when chosen, and saves a tap', async () => {
      await setup(twoEditions());
      expect(el().querySelector('.strip-edition-rating')).toBeNull();

      menuItems().find((item) => labelOf(item) === 'Rate this edition')!.click();
      fixture.detectChanges();

      const row = el().querySelector('.strip-edition-rating') as HTMLElement;
      expect(row.textContent).toContain('This edition');
      expect(row.querySelector('app-star-rating')).not.toBeNull();
      expect(row.querySelectorAll('.star-icon.filled').length).toBe(0);
      expect(row.previousElementSibling?.classList.contains('strip-verdict')).toBe(true);

      (row.querySelectorAll('nostos-icon.star-icon')[1] as HTMLElement).click();
      const put = httpMock.expectOne((request) => request.method === 'PUT' && request.url === '/api/books/b1');
      expect(put.request.body).toEqual({ editionRating: 2 });
      put.flush({ ...twoEditions(), editionRating: 2 });
      fixture.detectChanges();

      expect(component.store.book()?.editionRating).toBe(2);
      expect(component.store.book()?.rating).toBe(4);
    });

    it('stays on the page once set, says so in the menu and the hint, and clears from the menu', async () => {
      await setup(twoEditions({ editionRating: 3 }));
      expect(el().querySelector('.strip-edition-rating')?.textContent).toContain('This edition');

      const items = menuItems();
      expect(items.map(labelOf)).toEqual(['Audiobook', 'Ebook', 'Clear edition rating']);
      expect(hintOf(items[1])).toBe('Not started · this edition ★★★');
      expect(items[1].getAttribute('aria-label')).toBe('Ebook, not started, this edition rated 3 out of 5');
      expect(switcherTrigger().title).toContain('this edition rated 3 out of 5');

      items[2].click();
      fixture.detectChanges();
      const put = httpMock.expectOne((request) => request.method === 'PUT' && request.url === '/api/books/b1');
      expect(put.request.body).toEqual({ editionRating: 0 });
      put.flush(twoEditions());
      expect(el().querySelector('.strip-edition-rating')).toBeNull();
    });

    it('labels the row "Narration" on an audiobook', async () => {
      await setup(twoEditions({ id: 'b2', type: 'audiobook', fileName: null, editionRating: 2 }, { id: 'b1', type: 'ebook' }));

      expect(el().querySelector('.strip-edition-rating')?.textContent).toContain('Narration');
      expect(menuItems().map(labelOf)).toContain('Clear narration rating');
    });

    it('shows the rating of another edition in the menu hint', async () => {
      await setup(twoEditions({}, { rating: 2, progressPercent: 34 }));

      expect(hintOf(menuItems()[0])).toBe('34% read · narration ★★');
    });
  });

  // ── Edition review ──────────────────────────────────────────────────────────

  describe('reviews kept by an edition', () => {
    it('shows every edition\'s own review under the book\'s, with its format', async () => {
      await setup(twoEditions({ editionReview: 'The print is small.' }, { personalReview: 'The narrator hurries.' }));

      const reviews = Array.from(el().querySelectorAll('[data-testid="edition-review"]'));
      expect(reviews.map((r) => r.querySelector('.edition-review-text')?.textContent)).toEqual([
        'The print is small.',
        'The narrator hurries.',
      ]);
      expect(reviews[1].textContent).toContain('Audiobook');
      expect(reviews[1].querySelector('nostos-icon')).not.toBeNull();
      expect(el().querySelector('.personal-review')?.textContent).toContain('A sanatorium');
    });

    it('shows nothing when no edition keeps a review', async () => {
      await setup(twoEditions());

      expect(el().querySelector('[data-testid="edition-review"]')).toBeNull();
    });

    it('removes another edition\'s review through that edition', async () => {
      await setup(twoEditions({}, { personalReview: 'The narrator hurries.' }));

      (el().querySelector('.edition-review-remove') as HTMLButtonElement).click();
      fixture.detectChanges();

      const put = httpMock.expectOne((request) => request.method === 'PUT' && request.url === '/api/books/b2');
      expect(put.request.body).toEqual({ editionReview: '' });
      put.flush({});
      expect(el().querySelector('[data-testid="edition-review"]')).toBeNull();
      expect(component.store.book()?.personalReview).toBe('A sanatorium for the whole of Europe.');
    });
  });

  // ── Dialog copy ─────────────────────────────────────────────────────────────

  describe('editions dialog copy', () => {
    it('says what ungrouping and grouping do to the rating, favourite and review', async () => {
      await setup(twoEditions());

      component.pendingWorkAction.set({ kind: 'unlink', bookId: 'b2', label: 'x', merge: false });
      const unlink = component.workActionDescription();
      expect(unlink).toContain('copy of this book\'s rating, favourite and review');
      expect(unlink).not.toMatch(/keeps? its own rating/i);

      component.pendingWorkAction.set({ kind: 'link', bookId: 'b3', label: 'x', merge: false });
      const link = component.workActionDescription();
      expect(link).toContain('combined');
      expect(link).toContain('a rating or review that differs stays with its edition');
    });
  });

  describe('grouping offered after an edit', () => {
    const suggestionsUrl = '/api/books/b1/work/suggestions';
    const candidate = { id: 'z9', title: 'Pride and Prejudice', author: 'Jane Austen', workId: 'w9', editionCount: 1 };

    it('offers to link, and links nothing until it is confirmed', async () => {
      await setup(epub);

      component.onBookUpdated({ ...epub, title: 'Pride and Prejudice', author: 'Jane Austen' });
      httpMock.expectOne(suggestionsUrl).flush([candidate]);

      expect(component.pendingWorkAction()).toEqual({
        kind: 'link',
        bookId: 'z9',
        label: 'Pride and Prejudice',
        merge: true, // the fixture book already has editions of its own
        suggested: true,
      });
      expect(component.workActionHeading()).toBe('Group with “Pride and Prejudice”?');
      expect(component.workActionDescription()).toContain('This looks like the same book.');
      httpMock.expectNone('/api/books/b1/work/link');

      component.confirmWorkAction();
      const link = httpMock.expectOne('/api/books/b1/work/link');
      expect(link.request.body).toEqual({ targetBookId: 'z9' });
      link.flush({ workId: 'w9', editionCount: 2 });
      httpMock.expectOne('/api/books/b1').flush(epub);
      httpMock.match((request) => request.url.startsWith('/api/notes')).forEach((request) => request.flush(notesPage([])));
    });

    it('stays quiet when the title and author did not change', async () => {
      await setup(epub);

      component.onBookUpdated({ ...epub, description: 'A new blurb' });

      httpMock.expectNone(suggestionsUrl);
      expect(component.pendingWorkAction()).toBeNull();
    });

    it('stays quiet when nothing looks like this book', async () => {
      await setup(epub);

      component.onBookUpdated({ ...epub, title: 'Something else' });
      httpMock.expectOne(suggestionsUrl).flush([]);

      expect(component.pendingWorkAction()).toBeNull();
    });
  });
});
