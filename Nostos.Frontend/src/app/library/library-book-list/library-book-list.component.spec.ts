import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';

import { LibraryBookList } from './library-book-list.component';
import { ImportService } from '../../core/services/import.service';
import type { Book } from '../../core/dtos/book.dtos';

@Component({
  standalone: true,
  imports: [LibraryBookList],
  template: `
    <app-library-book-list
      class="table-view"
      [books]="books()"
      [selecting]="selecting()"
      [selected]="selected()"
      [searchQuery]="search()"
      [hasFilters]="hasFilters()"
      (favoriteToggled)="favorites.push($event)"
      (finishedToggled)="finished.push($event)"
      (ratingChanged)="ratings.push($event)"
      (editRequested)="edits.push($event)"
      (deleteRequested)="deletes.push($event)"
      (bookPressed)="presses.push($event)"
      (selectionChanged)="selections.push($event)"
    />
  `,
})
class ListHost {
  readonly books = signal<Book[]>([]);
  readonly selecting = signal(false);
  readonly selected = signal<ReadonlySet<string>>(new Set());
  readonly search = signal('');
  readonly hasFilters = signal(false);
  readonly favorites: Book[] = [];
  readonly finished: Book[] = [];
  readonly ratings: { book: Book; rating: number }[] = [];
  readonly edits: Book[] = [];
  readonly deletes: Book[] = [];
  readonly presses: Book[] = [];
  readonly selections: { id: string; on: boolean }[] = [];
}

function book(overrides: Partial<Book> = {}): Book {
  return {
    id: 'b1',
    title: 'Dune',
    subtitle: 'A Subtitle',
    author: 'Frank Herbert',
    type: 'ebook',
    coverUrl: '/api/books/b1/cover',
    rating: 0,
    isFavorite: true,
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

describe('LibraryBookList', () => {
  let fixture: ComponentFixture<ListHost>;
  let host: ListHost;
  const el = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLElement | null;
  const all = (selector: string) => Array.from(fixture.nativeElement.querySelectorAll(selector)) as HTMLElement[];

  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [ListHost],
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
    fixture = TestBed.createComponent(ListHost);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('is the table itself, with its column headers', () => {
    expect(el('app-library-book-list')!.classList.contains('table-view')).toBe(true);
    const headers = all('.table-header > div').map((cell) => cell.textContent?.trim());
    expect(headers).toEqual(['Title', 'Author', 'Rating', 'Format', 'Added']);
  });

  it('orders the title cell as cover, title, then the status toggles', () => {
    host.books.set([book()]);
    fixture.detectChanges();

    const cell = el('.col.title')!;
    const ordered = Array.from(cell.children)
      .filter((child) => !child.classList.contains('select-check'))
      .map((child) =>
        child.classList.contains('list-cover-frame') ? 'list-cover-frame' : child.className.split(' ')[0],
      );
    expect(ordered).toEqual(['list-cover-frame', 'list-title-text', 'list-row-status']);
    expect(cell.querySelector('nostos-book-cover.list-cover-frame.nostos-book-cover--sm')).toBeTruthy();
    expect(cell.querySelectorAll('.list-row-status .fav-btn-list, .list-row-status .finished-btn-list')).toHaveLength(2);
  });

  it('writes the list format as plain text, with the status cluster as a sibling', () => {
    host.books.set([book({ type: 'audiobook' })]);
    fixture.detectChanges();

    const row = el('.table-row')!;
    const format = row.querySelector('.col.format .list-format') as HTMLElement;
    expect(format.textContent?.trim()).toBe('Audiobook');
    expect(row.querySelector('.format-badge')).toBeNull();
    expect(row.querySelector('.list-cover-stack')).toBeNull();
    expect(row.querySelectorAll('.stack-layer')).toHaveLength(0);
    expect(row.querySelectorAll('button.format-glyph')).toHaveLength(0);
    expect(row.querySelectorAll('nostos-book-cover.list-cover-frame.nostos-book-cover--sm')).toHaveLength(1);
    expect(row.querySelector('.list-row-status')!.parentElement).toBe(row.querySelector('.col.title'));
  });

  it('stacks a multi-edition row at thumbnail size with front + at most two stable siblings', () => {
    host.books.set([multiEditionBook()]);
    fixture.detectChanges();

    const stack = el('.col.title .list-cover-stack')!;
    expect(stack.classList.contains('list-cover-frame')).toBe(true);
    expect(stack.getAttribute('data-stack-depth')).toBe('2');
    const layers = all('.list-cover-stack .stack-layer');
    expect(layers).toHaveLength(3);
    expect(layers.map((layer) => layer.getAttribute('data-edition-id'))).toEqual([
      'b-primary',
      'z-audio',
      'm-epub',
    ]);
    expect(layers[0].classList.contains('is-front')).toBe(true);
    expect(layers[1].classList.contains('is-back-1')).toBe(true);
    expect(layers[2].classList.contains('is-back-2')).toBe(true);
    expect(layers[1].querySelector('img')?.getAttribute('src')).toBe(
      '/api/books/z-audio/cover/thumbnail?width=320&v=av',
    );
  });

  it('brings the hovered glyph’s edition to the front of the row stack, then restores', () => {
    host.books.set([multiEditionBook()]);
    fixture.detectChanges();

    const audio = el('button.format-glyph[aria-label="Open the audiobook edition"]')!;
    audio.dispatchEvent(new MouseEvent('mouseenter'));
    fixture.detectChanges();
    let layers = all('.list-cover-stack .stack-layer');
    expect(layers[0].getAttribute('data-edition-id')).toBe('z-audio');
    expect(layers[0].classList.contains('is-front')).toBe(true);

    audio.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: document.body }));
    fixture.detectChanges();
    layers = all('.list-cover-stack .stack-layer');
    expect(layers[0].getAttribute('data-edition-id')).toBe('b-primary');
  });

  it('opens the glyph’s edition on click without pressing the row in Select mode', () => {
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

  it('leaves an unrated cell empty and shows the stars when rated', () => {
    host.books.set([book({ rating: 0 })]);
    fixture.detectChanges();
    expect(el('.table-row .col.rating app-star-rating')).toBeNull();

    host.books.set([book({ rating: 3 })]);
    fixture.detectChanges();
    expect(el('.table-row .col.rating app-star-rating')).not.toBeNull();
  });

  it('draws the row progress inside the row it belongs to', () => {
    host.books.set([book({ status: 1 })]);
    fixture.detectChanges();

    const bar = el('.table-row .list-progress')!;
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.querySelector('.list-progress-caption')?.textContent).toContain('Downloading');
  });

  it('reports a tap instead of acting on the book itself', () => {
    host.books.set([book()]);
    fixture.detectChanges();

    (el('.fav-btn-list') as HTMLButtonElement).click();
    (el('.finished-btn-list') as HTMLButtonElement).click();
    (el('.actions-cell .edit') as HTMLButtonElement).click();
    (el('.actions-cell .delete') as HTMLButtonElement).click();
    el('.table-row')!.click();

    expect(host.favorites.map((b) => b.id)).toEqual(['b1']);
    expect(host.finished.map((b) => b.id)).toEqual(['b1']);
    expect(host.edits.map((b) => b.id)).toEqual(['b1']);
    expect(host.deletes.map((b) => b.id)).toEqual(['b1']);
    expect(host.presses.map((b) => b.id)).toEqual(['b1']);
  });

  it('ticks a book in Select mode instead of linking it', () => {
    host.books.set([book()]);
    host.selecting.set(true);
    fixture.detectChanges();

    expect(el('.list-book-title')!.getAttribute('href')).toBeNull();

    const checkbox = el('.select-check') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));

    expect(host.selections).toEqual([{ id: 'b1', on: true }]);
  });
});
