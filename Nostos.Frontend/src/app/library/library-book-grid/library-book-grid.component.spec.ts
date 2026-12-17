import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';

import { LibraryBookGrid } from './library-book-grid.component';
import { ImportService } from '../../core/services/import.service';
import type { Book } from '../../core/dtos/book.dtos';

@Component({
  standalone: true,
  imports: [LibraryBookGrid],
  template: `
    <app-library-book-grid
      class="book-grid"
      [books]="books()"
      [selecting]="selecting()"
      [selected]="selected()"
      [searchQuery]="search()"
      [hasFilters]="hasFilters()"
      (favoriteToggled)="favorites.push($event)"
      (finishedToggled)="finished.push($event)"
      (editRequested)="edits.push($event)"
      (deleteRequested)="deletes.push($event)"
      (bookPressed)="presses.push($event)"
      (selectionChanged)="selections.push($event)"
      (hoverStarted)="hovers.push($event)"
      (clearSearch)="clearedSearch.push(true)"
      (addBook)="adds.push(true)"
    />
  `,
})
class GridHost {
  readonly books = signal<Book[]>([]);
  readonly selecting = signal(false);
  readonly selected = signal<ReadonlySet<string>>(new Set());
  readonly search = signal('');
  readonly hasFilters = signal(false);
  readonly favorites: Book[] = [];
  readonly finished: Book[] = [];
  readonly edits: Book[] = [];
  readonly deletes: Book[] = [];
  readonly presses: Book[] = [];
  readonly selections: { id: string; on: boolean }[] = [];
  readonly hovers: Book[] = [];
  readonly clearedSearch: boolean[] = [];
  readonly adds: boolean[] = [];
}

function book(overrides: Partial<Book> = {}): Book {
  return {
    id: 'b1',
    title: 'Dune',
    subtitle: null,
    author: 'Frank Herbert',
    type: 'ebook',
    coverUrl: '/api/books/b1/cover',
    rating: 4,
    isFavorite: false,
    finishedAt: null,
    progressPercent: 0,
    createdAt: '2026-01-01T00:00:00Z',
    otherEditions: [],
    status: 0,
    statusMessage: null,
    ...overrides,
  } as unknown as Book;
}

function multiEditionBook(): Book {
  return book({
    id: 'b-primary',
    title: 'The Republic',
    coverUrl: '/api/books/b-primary/cover',
    otherEditions: [
      { id: 'z-audio', type: 'audiobook', title: 'The Republic', coverVersion: 'av' },
      { id: 'a-pdf', type: 'ebook', title: 'The Republic', fileName: 'rep.pdf', coverVersion: 'pv' },
      { id: 'm-epub', type: 'ebook', title: 'The Republic', coverVersion: 'ev' },
      { id: 'b-physical', type: 'physical', title: 'The Republic', coverVersion: 'phv' },
    ] as unknown as Book[],
  });
}

describe('LibraryBookGrid', () => {
  let fixture: ComponentFixture<GridHost>;
  let host: GridHost;
  const el = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLElement | null;
  const all = (selector: string) => Array.from(fixture.nativeElement.querySelectorAll(selector)) as HTMLElement[];

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [GridHost],
      providers: [
        provideRouter([]),
        {
          provide: ImportService,
          useValue: {
            progressByBookId: () => new Map(),
            retry: vi.fn(),
            dismiss: vi.fn(),
            imports: () => [],
            inFlightBookIds: () => [],
            bookPatched: of(null),
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(GridHost);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('is the grid container itself, so the shelf styles target the host', () => {
    const grid = el('app-library-book-grid')!;
    expect(grid.classList.contains('book-grid')).toBe(true);
  });

  it('draws a card as cover, title and author only: no reading state on the shelf', () => {
    host.books.set([book({ finishedAt: '2026-02-01T00:00:00Z', isFavorite: true })]);
    fixture.detectChanges();

    const card = el('.book-card')!;
    expect(card.querySelector('app-star-rating')).toBeNull();
    expect(card.querySelector('.meta-status')).toBeNull();
    const author = card.querySelector('.meta-author') as HTMLElement;
    expect(author.querySelector('.meta-author-name')?.textContent?.trim()).toBe('Frank Herbert');

    // The toggles exist for the hover reveal, but the visible surface is title +
    // author: reading state belongs to the book page.
    expect(card.querySelectorAll('.fav-btn-grid, .finished-btn-grid')).toHaveLength(2);
    expect(card.querySelectorAll('.meta-author nostos-icon')).toHaveLength(0);
  });

  it('gives each card one real link named by the title', () => {
    host.books.set([book()]);
    fixture.detectChanges();

    const links = all('.book-card a.card-link');
    expect(links).toHaveLength(1);
    expect(links[0].textContent?.trim()).toBe('Dune');
    expect(links[0].getAttribute('href')).toBe('/library/b1');
  });

  it('draws the multi-format badge with one glyph per edition the work is available in', () => {
    host.books.set([
      book({ otherEditions: [{ id: 'b2', type: 'audiobook' }] as unknown as Book[] }),
    ]);
    fixture.detectChanges();

    const badge = el('.format-badge.micro-glyphs')!;
    expect(badge.querySelectorAll('nostos-icon')).toHaveLength(2);
    expect(badge.querySelectorAll('button.format-glyph')).toHaveLength(2);
    expect(badge.getAttribute('title')).toBe('Available in Audiobook, Ebook');
  });

  it('names the single format in capitals, with its glyph', () => {
    host.books.set([book()]);
    fixture.detectChanges();

    const badge = el('.format-badge.single')!;
    expect(badge.textContent?.trim()).toBe('EBOOK');
    expect(badge.querySelector('nostos-icon')).not.toBeNull();
  });

  it('draws a single-edition book exactly as before: one cover, no stack, no glyph buttons', () => {
    host.books.set([book()]);
    fixture.detectChanges();

    const wrapper = el('.cover-wrapper')!;
    expect(wrapper.getAttribute('class')).toBe('cover-wrapper');
    expect(wrapper.hasAttribute('data-stack-depth')).toBe(false);
    expect(wrapper.querySelector('.cover-stack-group')).toBeNull();
    expect(wrapper.querySelectorAll('.stack-layer')).toHaveLength(0);
    expect(wrapper.querySelectorAll('nostos-book-cover')).toHaveLength(1);
    const cover = wrapper.querySelector('nostos-book-cover.cover-image')!;
    expect(cover.parentElement).toBe(wrapper);
    expect(cover.classList.contains('nostos-book-cover--fill')).toBe(true);
    expect(wrapper.querySelector('.format-badge.micro-glyphs')).toBeNull();
    expect(wrapper.querySelector('.format-badge.single')).not.toBeNull();
    expect(wrapper.querySelectorAll('button.format-glyph')).toHaveLength(0);
  });

  it('stacks a multi-edition book as front + at most two stable siblings, inside its footprint', () => {
    host.books.set([multiEditionBook()]);
    fixture.detectChanges();

    const wrapper = el('.cover-wrapper')!;
    expect(wrapper.classList.contains('is-stack')).toBe(true);
    expect(wrapper.getAttribute('data-stack-depth')).toBe('2');
    const group = wrapper.querySelector('.cover-stack-group')!;
    expect(group.parentElement).toBe(wrapper);
    const layers = all('.cover-wrapper .stack-layer');
    expect(layers).toHaveLength(3);
    expect(layers.map((layer) => layer.getAttribute('data-edition-id'))).toEqual([
      'b-primary',
      'z-audio',
      'm-epub',
    ]);
    expect(layers[0].classList.contains('is-front')).toBe(true);
    expect(layers[1].classList.contains('is-back-1')).toBe(true);
    expect(layers[2].classList.contains('is-back-2')).toBe(true);
    expect(layers[0].querySelector('img')?.getAttribute('src')).toBe(
      '/api/books/b-primary/cover/thumbnail?width=320',
    );
    expect(layers[1].querySelector('img')?.getAttribute('src')).toBe(
      '/api/books/z-audio/cover/thumbnail?width=320&v=av',
    );
    expect(layers[2].querySelector('img')?.getAttribute('src')).toBe(
      '/api/books/m-epub/cover/thumbnail?width=320&v=ev',
    );
  });

  it('keeps a coverless edition in the stack as the shared placeholder', () => {
    host.books.set([
      book({
        id: 'b1',
        otherEditions: [
          { id: 'b2', type: 'audiobook', title: 'Dune', coverVersion: null },
        ] as unknown as Book[],
      }),
    ]);
    fixture.detectChanges();

    const layers = all('.cover-wrapper .stack-layer');
    expect(layers).toHaveLength(2);
    expect(layers[1].classList.contains('is-back-1')).toBe(true);
    expect(layers[1].querySelector('.nostos-book-cover__placeholder')).not.toBeNull();
  });

  it('brings the hovered or focused glyph’s edition to the front of the stack, then restores', () => {
    host.books.set([multiEditionBook()]);
    fixture.detectChanges();

    const audio = el('button.format-glyph[aria-label="Open the audiobook edition"]')!;
    audio.dispatchEvent(new MouseEvent('mouseenter'));
    fixture.detectChanges();
    let layers = all('.cover-wrapper .stack-layer');
    expect(layers[0].getAttribute('data-edition-id')).toBe('z-audio');
    expect(layers[0].classList.contains('is-front')).toBe(true);

    audio.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: document.body }));
    fixture.detectChanges();
    layers = all('.cover-wrapper .stack-layer');
    expect(layers[0].getAttribute('data-edition-id')).toBe('b-primary');

    const physical = el('button.format-glyph[aria-label="Open the physical book edition"]')!;
    physical.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();
    layers = all('.cover-wrapper .stack-layer');
    expect(layers[0].getAttribute('data-edition-id')).toBe('b-physical');
    expect(layers[0].classList.contains('is-front')).toBe(true);

    physical.dispatchEvent(new FocusEvent('blur'));
    fixture.detectChanges();
    layers = all('.cover-wrapper .stack-layer');
    expect(layers[0].getAttribute('data-edition-id')).toBe('b-primary');
  });

  it('opens the glyph’s edition on click without pressing the card in Select mode', () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    host.books.set([multiEditionBook()]);
    host.selecting.set(true);
    fixture.detectChanges();

    const audio = el('button.format-glyph[aria-label="Open the audiobook edition"]') as HTMLButtonElement;
    audio.click();

    expect(navigate).toHaveBeenCalledWith(['/library', 'z-audio']);
    expect(host.presses).toEqual([]);
    expect(host.selections).toEqual([]);
  });

  it('reports a tap instead of acting on the book itself', () => {
    host.books.set([book()]);
    fixture.detectChanges();

    const card = el('.book-card')!;
    (card.querySelector('.fav-btn-grid') as HTMLButtonElement).click();
    (card.querySelector('.finished-btn-grid') as HTMLButtonElement).click();
    (card.querySelector('.actions-overlay .action-circle') as HTMLButtonElement).click();
    (card.querySelector('.actions-overlay .delete') as HTMLButtonElement).click();
    card.click();

    expect(host.favorites.map((b) => b.id)).toEqual(['b1']);
    expect(host.finished.map((b) => b.id)).toEqual(['b1']);
    expect(host.edits.map((b) => b.id)).toEqual(['b1']);
    expect(host.deletes.map((b) => b.id)).toEqual(['b1']);
    expect(host.presses.map((b) => b.id)).toEqual(['b1']);
  });

  it('reports hover as intent, so the shelf can warm the hero art', () => {
    host.books.set([book()]);
    fixture.detectChanges();

    el('.book-card')!.dispatchEvent(
      new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }),
    );

    expect(host.hovers.map((b) => b.id)).toEqual(['b1']);
  });

  it('ticks a book in Select mode instead of linking it, and says which ticked', () => {
    host.books.set([book()]);
    host.selecting.set(true);
    fixture.detectChanges();

    expect(el('.book-card a.card-link')!.getAttribute('href')).toBeNull();

    const checkbox = el('.select-check') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));

    expect(host.selections).toEqual([{ id: 'b1', on: true }]);
  });

  it('offers no checkbox for a book that is still importing', () => {
    host.books.set([book({ status: 1 })]);
    host.selecting.set(true);
    fixture.detectChanges();

    expect(el('.select-check')).toBeNull();
    expect(el('.book-card')!.getAttribute('draggable')).toBe('false');
  });

  it('explains a failed import on the card, with the feed actions reachable', () => {
    host.books.set([book({ status: 3, statusMessage: 'Disk full.' })]);
    fixture.detectChanges();

    expect(el('.item-failure')!.textContent).toContain('Disk full.');
  });

  it('says which of search, filters or an empty library emptied the shelf', () => {
    host.search.set('zzz');
    fixture.detectChanges();
    expect(el('app-library-empty-state')!.textContent).toContain('No books match "zzz"');

    host.search.set('');
    host.hasFilters.set(true);
    fixture.detectChanges();
    expect(el('app-library-empty-state')!.textContent).toContain('Nothing matches these filters');

    host.hasFilters.set(false);
    fixture.detectChanges();
    expect(el('app-library-empty-state')!.textContent).toContain('Your library is empty');
  });
});
