import { readFileSync } from 'node:fs';
import { Component, computed, input, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';

import { AddBookModal, AddBookPrefill } from '../add-book-modal/add-book-modal.component';
import { Collection } from '../core/dtos/collection.dtos';
import { ReadingListEntry, SaveReadingListEntry } from '../core/dtos/reading-list.dtos';
import { BookLookupError, BooksService } from '../core/services/books.service';
import { CollectionsService } from '../core/services/collections.service';
import { ProvidersService } from '../core/services/providers.service';
import { ReadingListService } from '../core/services/reading-list.service';
import { ToastService } from '../core/services/toast.service';
import { ReadingList } from './reading-list.component';
import { ReadingListBookPick, ReadingListBookPicker } from './reading-list-book-picker.component';

/** Stands in for the real sheet: this suite is about the page around it. */
/** Stands in for the real picker: this suite tests what the page does with a pick. */
@Component({ selector: 'app-reading-list-book-picker', standalone: true, template: '' })
class StubBookPicker {
  isOpen = input.required<boolean>();
  mode = input<'link' | 'add'>('link');
  entryTitle = input<string>('');
  currentBookId = input<string | null>(null);
  listedBookIds = input<readonly string[]>([]);
  closed = output<void>();
  picked = output<ReadingListBookPick>();
}

@Component({ selector: 'app-add-book-modal', standalone: true, template: '' })
class StubAddBookModal {
  isOpen = input.required<boolean>();
  collections = input.required<Collection[]>();
  sourceFirst = input(false);
  prefill = input<AddBookPrefill | null>(null);
  closeModal = output<void>();
  bookCreated = output<string>();
  importQueued = output<string>();
}

function entry(overrides: Partial<ReadingListEntry> & { id: string }): ReadingListEntry {
  return {
    title: overrides.id,
    author: null,
    isbn: null,
    publishedDate: null,
    why: null,
    recommendedBy: null,
    nextPosition: null,
    createdAt: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

/** The real service's shape with the server replaced by an in-memory list. */
class FakeReadingListService {
  readonly state = signal<ReadingListEntry[]>([]);
  readonly loadedState = signal(false);
  readonly entries = this.state.asReadonly();
  readonly loaded = this.loadedState.asReadonly();
  readonly next = computed(() => this.state().filter((e) => e.nextPosition !== null));
  readonly someday = computed(() => this.state().filter((e) => e.nextPosition === null));
  readonly count = computed(() => this.state().length);

  seed: ReadingListEntry[] = [];
  loadFails = false;

  load = vi.fn((): Observable<ReadingListEntry[]> => {
    if (this.loadFails) return throwError(() => new Error('offline'));
    this.state.set(this.seed);
    this.loadedState.set(true);
    return of(this.seed);
  });

  add = vi.fn((dto: SaveReadingListEntry): Observable<ReadingListEntry> => {
    const created = entry({
      id: `new-${this.state().length}`,
      ...dto,
      title: dto.title,
      nextPosition: dto.readNext ? this.next().length : null,
    });
    this.state.set([...this.next(), created, ...this.someday()]);
    return of(created);
  });

  update = vi.fn((id: string, dto: SaveReadingListEntry): Observable<ReadingListEntry> => {
    const current = this.state().find((e) => e.id === id)!;
    const updated = { ...current, ...dto } as ReadingListEntry;
    this.state.update((all) => all.map((e) => (e.id === id ? updated : e)));
    return of(updated);
  });

  remove = vi.fn((id: string): Observable<void> => {
    this.state.update((all) => all.filter((e) => e.id !== id));
    return of(undefined);
  });

  setNext = vi.fn((ids: string[]): Observable<ReadingListEntry[]> => {
    const byId = new Map(this.state().map((e) => [e.id, e]));
    const shelf = ids.map((id, slot) => ({ ...byId.get(id)!, nextPosition: slot }));
    const rest = this.state()
      .filter((e) => !ids.includes(e.id))
      .map((e) => ({ ...e, nextPosition: null }));
    this.state.set([...shelf, ...rest]);
    return of(this.state());
  });

  markAcquired = vi.fn((id: string, _bookId: string): Observable<void> => {
    this.state.update((all) => all.filter((e) => e.id !== id));
    return of(undefined);
  });

  link = vi.fn((id: string, bookId: string | null): Observable<ReadingListEntry> => {
    const current = this.state().find((e) => e.id === id)!;
    const updated: ReadingListEntry = {
      ...current,
      ownedBookId: bookId,
      linkedBookId: bookId,
      suggestedBooks: [],
    };
    this.state.update((all) => all.map((e) => (e.id === id ? updated : e)));
    return of(updated);
  });
}

describe('ReadingList', () => {
  let fixture: ComponentFixture<ReadingList>;
  let component: ReadingList;
  let list: FakeReadingListService;
  let books: { lookup: ReturnType<typeof vi.fn>; list: ReturnType<typeof vi.fn> };
  let toast: {
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    success: ReturnType<typeof vi.fn>;
  };

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (): string => host().textContent ?? '';
  const button = (root: Element, label: string): HTMLButtonElement =>
    Array.from(root.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === label,
    ) as HTMLButtonElement;

  /** Opens the row's "More" menu and returns the item with that label. */
  function menuItem(root: Element, label: string): HTMLButtonElement {
    (root.querySelector('button[title="More"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    return Array.from(document.querySelectorAll<HTMLButtonElement>('.nostos-menu-item')).find(
      (item) => item.textContent?.trim() === label,
    ) as HTMLButtonElement;
  }

  async function create(seed: ReadingListEntry[] = []): Promise<void> {
    list.seed = seed;
    fixture = TestBed.createComponent(ReadingList);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function openChooserAndPick(choiceLabel: 'Add manually' | 'From your library'): Promise<void> {
    button(host().querySelector('.reading-list__actions')!, 'Add book').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const choice = Array.from(document.querySelectorAll<HTMLButtonElement>('.add-chooser__list button')).find(
      (candidate) => candidate.querySelector('.nostos-choice-row__title')?.textContent?.trim() === choiceLabel,
    );
    expect(choice).toBeTruthy();
    choice!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function typeAndAdd(
    title: string,
    options:
      | string
      | {
          author?: string;
          why?: string;
          recommendedBy?: string;
          readNext?: boolean;
        } = {},
  ): Promise<void> {
    const opts = typeof options === 'string' ? { author: options } : options;
    component.openManualAdd();
    fixture.detectChanges();
    component.addForm.title = title;
    component.addForm.author = opts.author ?? '';
    component.addForm.why = opts.why ?? '';
    component.addForm.recommendedBy = opts.recommendedBy ?? '';
    component.addForm.readNext = opts.readNext ?? false;
    component.add();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    list = new FakeReadingListService();
    books = {
      lookup: vi.fn(),
      list: vi.fn(() => of({ items: [], totalCount: 0, page: 1, pageSize: 20 })),
    };
    toast = { error: vi.fn(), info: vi.fn(), success: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [ReadingList],
      providers: [
        provideRouter([]),
        { provide: ReadingListService, useValue: list },
        { provide: BooksService, useValue: books },
        { provide: CollectionsService, useValue: { list: vi.fn(() => of([])) } },
        { provide: ProvidersService, useValue: { job: vi.fn() } },
        { provide: ToastService, useValue: toast },
      ],
    })
      .overrideComponent(ReadingList, {
        remove: { imports: [AddBookModal, ReadingListBookPicker] },
        add: { imports: [StubAddBookModal, StubBookPicker] },
      })
      .compileComponents();
  });

  afterEach(() => document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove()));

  it('says what the page is for when the list is empty and leads into the add chooser', async () => {
    await create();

    expect(text()).toContain('Nothing here yet. Add the first book you want to read.');
    expect(host().querySelector('.shelf')).toBeNull();
    expect(host().querySelector('form.quick-add')).toBeNull();
    expect(button(host(), 'From your library')).toBeUndefined();

    const emptyAdd = button(host().querySelector('nostos-empty-state')!, 'Add book');
    expect(emptyAdd).toBeTruthy();
    expect(emptyAdd.classList.contains('nostos-button--primary')).toBe(true);

    emptyAdd.click();
    fixture.detectChanges();
    expect(component.addChooserOpen()).toBe(true);
  });

  it('groups manual and library add options behind one Add book button in the header', async () => {
    await create();

    expect(host().querySelector('form.quick-add')).toBeNull();
    expect(button(host(), 'From your library')).toBeUndefined();

    const headerActions = host().querySelector('.reading-list__actions')!;
    const addBtn = button(headerActions, 'Add book');
    expect(addBtn).toBeTruthy();
    expect(addBtn.classList.contains('nostos-button--primary')).toBe(true);
    expect(headerActions.querySelector('a.reading-list__discover')?.textContent?.trim()).toBe('Discover');
    expect(host().querySelector('.reading-list__summary')?.textContent?.trim()).toBe('No books yet');

    addBtn.click();
    fixture.detectChanges();

    expect(component.addChooserOpen()).toBe(true);
    expect(document.querySelector('#reading-list-add-chooser-title')?.textContent?.trim()).toBe(
      'Add to To read',
    );
    const titles = Array.from(document.querySelectorAll('.add-chooser__list .nostos-choice-row__title')).map(
      (el) => el.textContent?.trim(),
    );
    expect(titles).toEqual(['Add manually', 'From your library']);
  });

  it('opens the library picker in add mode from the chooser and marks library books already on the list', async () => {
    await create([
      entry({ id: 'a', title: 'The Magic Mountain', ownedBookId: 'book-1' }),
      entry({ id: 'b', title: 'Essays' }),
    ]);

    await openChooserAndPick('From your library');

    expect(component.addChooserOpen()).toBe(false);
    expect(component.addFromLibraryOpen()).toBe(true);
    const picker = fixture.debugElement
      .query(By.directive(StubBookPicker))
      ?.componentInstance as StubBookPicker | undefined;
    expect(picker).toBeTruthy();
    expect(picker!.mode()).toBe('add');
    expect(picker!.isOpen()).toBe(true);
    expect(picker!.listedBookIds()).toEqual(['book-1']);
  });

  it('adds a picked library book to the reading list and closes the picker', async () => {
    await create();

    await openChooserAndPick('From your library');
    component.addFromLibrary({ id: 'book-7', title: 'Selected Essays' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.add).toHaveBeenCalledWith({ title: 'Selected Essays', bookId: 'book-7' });
    expect(component.addFromLibraryOpen()).toBe(false);
    expect(toast.success).toHaveBeenCalledWith('Added “Selected Essays” to your reading list');
  });

  it('shows a toast when adding a library book fails and keeps the picker open', async () => {
    await create();
    list.add.mockReturnValueOnce(
      throwError(() => ({ error: { detail: 'Book book-7 not found.' } })),
    );

    component.openAddFromLibrary();
    fixture.detectChanges();
    component.addFromLibrary({ id: 'book-7', title: 'Selected Essays' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(toast.error).toHaveBeenCalledWith('Book book-7 not found.');
    expect(component.addFromLibraryOpen()).toBe(true);
    expect(component.addingFromLibrary()).toBe(false);
  });

  it('does not add a library book twice or one already on the list', async () => {
    await create([entry({ id: 'a', title: 'The Magic Mountain', ownedBookId: 'book-1' })]);
    const answer = new Subject<ReadingListEntry>();
    list.add.mockReturnValueOnce(answer.asObservable());

    component.addFromLibrary({ id: 'book-1', title: 'The Magic Mountain' });
    expect(list.add).not.toHaveBeenCalled();

    component.addFromLibrary({ id: 'book-2', title: 'Fictions' });
    component.addFromLibrary({ id: 'book-2', title: 'Fictions' });
    expect(list.add).toHaveBeenCalledTimes(1);
    expect(list.add).toHaveBeenCalledWith({ title: 'Fictions', bookId: 'book-2' });

    answer.next(entry({ id: 'new', title: 'Fictions' }));
    answer.complete();
    await fixture.whenStable();
    expect(component.addingFromLibrary()).toBe(false);
  });

  it('opens the manual add sheet from the chooser, adds a book from a title alone, and closes', async () => {
    await create();

    await openChooserAndPick('Add manually');
    expect(component.addChooserOpen()).toBe(false);
    expect(component.manualAddOpen()).toBe(true);
    expect(document.querySelector('#reading-list-add-title')?.textContent?.trim()).toBe('Add to To read');

    component.addForm.title = '  Middlemarch  ';
    component.add();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.add).toHaveBeenCalledWith({
      title: 'Middlemarch',
      author: null,
      why: null,
      recommendedBy: null,
      readNext: false,
    });
    expect(component.manualAddOpen()).toBe(false);
    expect(component.addForm.title).toBe('');
    expect(toast.success).toHaveBeenCalledWith('Added “Middlemarch” to your reading list');
    expect(text()).toContain('Middlemarch');
    expect(host().querySelector('.reading-list__summary')?.textContent?.trim()).toBe('1 book');
    const someday = host().querySelector('section[aria-labelledby="someday-heading"]')!;
    expect(someday.querySelector('.tier__count')?.textContent?.trim()).toBe('1');
  });

  it('keeps the manual add sheet open and the Add button busy until the server answers', async () => {
    await create();
    const answer = new Subject<ReadingListEntry>();
    list.add.mockReturnValueOnce(answer.asObservable());

    component.openManualAdd();
    fixture.detectChanges();
    component.addForm.title = 'Middlemarch';
    component.add();
    fixture.detectChanges();

    const submit = document.querySelector(
      'button[type="submit"][form="reading-list-add-form"]',
    ) as HTMLButtonElement;
    expect(submit.getAttribute('aria-busy')).toBe('true');
    expect(submit.textContent).toContain('Adding…');
    component.closeManualAdd();
    expect(component.manualAddOpen()).toBe(true);

    answer.next(entry({ id: 'new-0', title: 'Middlemarch' }));
    answer.complete();
    await fixture.whenStable();
    expect(component.manualAddOpen()).toBe(false);
  });

  it('never draws a side accent stripe on a reading-list card', () => {
    const css = readFileSync('src/app/reading-list/reading-list.component.css', 'utf8');
    expect(css).not.toContain('inset 3px 0 0');
    expect(css).not.toMatch(/border-left\s*:/);

    const cardRules = css.slice(css.indexOf('.shelf-card {'), css.indexOf('.someday {'));
    expect(cardRules).not.toMatch(/border-left\s*:/);
    expect(cardRules).not.toContain('inset 3px 0 0');
  });

  it('sends optional author, why, recommendedBy, and readNext when filled in', async () => {
    await create();

    await typeAndAdd('Stoner', {
      author: 'John Williams',
      why: 'Quiet classic.',
      recommendedBy: 'Anna',
      readNext: true,
    });

    expect(list.add).toHaveBeenCalledWith({
      title: 'Stoner',
      author: 'John Williams',
      why: 'Quiet classic.',
      recommendedBy: 'Anna',
      readNext: true,
    });
    const nextSection = host().querySelector('section[aria-labelledby="next-up-heading"]')!;
    expect(nextSection.querySelector('.tier__count')?.textContent?.trim()).toBe('1');
  });

  it('does not add a blank title', async () => {
    await create();

    await typeAndAdd('   ');

    expect(list.add).not.toHaveBeenCalled();
    expect(component.manualAddOpen()).toBe(true);
  });

  it('looks a typed ISBN up so the entry carries the real title', async () => {
    books.lookup.mockReturnValue(
      of({ title: 'Stoner', author: 'John Williams', publishedDate: '1965' }),
    );
    await create();

    await typeAndAdd('978-1-59017-199-8', { why: 'Re-read in autumn', readNext: true });

    expect(books.lookup).toHaveBeenCalledWith('9781590171998');
    expect(list.add).toHaveBeenCalledWith({
      title: 'Stoner',
      author: 'John Williams',
      isbn: '9781590171998',
      publishedDate: '1965',
      why: 'Re-read in autumn',
      recommendedBy: null,
      readNext: true,
    });
    expect(component.manualAddOpen()).toBe(false);
  });

  it('keeps what was typed and leaves the sheet open when an ISBN finds nothing', async () => {
    books.lookup.mockReturnValue(throwError(() => new Error('not found')));
    await create();

    await typeAndAdd('9781590171998');

    expect(list.add).not.toHaveBeenCalled();
    expect(component.manualAddOpen()).toBe(true);
    expect(component.addForm.title).toBe('9781590171998');
    expect(toast.error).toHaveBeenCalled();
  });

  it('recognises an ISBN with a label, en dashes or spaces', async () => {
    books.lookup.mockReturnValue(of({ title: 'Stoner', author: 'John Williams' }));
    await create();

    await typeAndAdd('ISBN-13: 978–1–59017‑199 8');

    expect(books.lookup).toHaveBeenCalledWith('9781590171998');
    expect(list.add).toHaveBeenCalledWith(expect.objectContaining({ title: 'Stoner' }));
  });

  it('looks an ISBN up even with an author typed, and keeps that author', async () => {
    books.lookup.mockReturnValue(of({ title: 'Stoner', author: 'J. Williams' }));
    await create();

    await typeAndAdd('9781590171998', 'John Williams');

    expect(books.lookup).toHaveBeenCalledWith('9781590171998');
    expect(list.add).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Stoner', author: 'John Williams', isbn: '9781590171998' }),
    );
  });

  it('never saves the ISBN as the title when the lookup has no title', async () => {
    books.lookup.mockReturnValue(of({ title: '  ', author: 'Someone' }));
    await create();

    await typeAndAdd('9781590171998');

    expect(list.add).not.toHaveBeenCalled();
    expect(component.manualAddOpen()).toBe(true);
    expect(component.addForm.title).toBe('9781590171998');
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('No book was found'));
  });

  it('says the lookup is down rather than that nothing was found', async () => {
    books.lookup.mockReturnValue(throwError(() => new BookLookupError('unavailable', 503)));
    await create();

    await typeAndAdd('9781590171998');

    expect(list.add).not.toHaveBeenCalled();
    expect(component.manualAddOpen()).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('not answering'));
  });

  it('shows Next up in shelf order and Someday below it', async () => {
    await create([
      entry({ id: 'first', title: 'First', nextPosition: 0, why: 'Winter book.' }),
      entry({ id: 'second', title: 'Second', nextPosition: 1, recommendedBy: 'Anna' }),
      entry({ id: 'later', title: 'Later' }),
    ]);

    const cards = Array.from(host().querySelectorAll('.shelf-card'));
    expect(cards.map((card) => card.querySelector('.entry-title')?.textContent)).toEqual([
      'First',
      'Second',
    ]);
    expect(cards[0].textContent).not.toContain('Reading next');
    expect(cards[0].querySelector('.shelf-card__rank, .shelf-card__top')).toBeNull();
    expect(cards[0].textContent).toContain('Winter book.');
    expect(cards[1].textContent).not.toContain('Then');
    expect(cards[1].textContent).toContain('Recommended by Anna');
    expect(text()).not.toContain("lined up, in the order you'll read them");
    expect(text()).not.toContain('waiting, newest first');

    const nextSection = host().querySelector('section[aria-labelledby="next-up-heading"]')!;
    expect(nextSection.querySelector('.tier__count')?.textContent?.trim()).toBe('2');
    const somedaySection = host().querySelector('section[aria-labelledby="someday-heading"]')!;
    expect(somedaySection.querySelector('.tier__count')?.textContent?.trim()).toBe('1');
    expect(host().querySelector('.reading-list__summary')?.textContent?.trim()).toBe('3 books');

    const rows = Array.from(host().querySelectorAll('.someday-row'));
    expect(rows.map((row) => row.querySelector('.entry-title')?.textContent)).toEqual(['Later']);
  });

  it('moves a book onto the end of the shelf and back off it', async () => {
    await create([entry({ id: 'a', nextPosition: 0 }), entry({ id: 'b' })]);

    button(host().querySelector('.someday-row')!, 'Next up').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(list.setNext).toHaveBeenLastCalledWith(['a', 'b']);
    expect(host().querySelectorAll('.shelf-card').length).toBe(2);

    menuItem(host().querySelectorAll('.shelf-card')[0], 'Move to Someday').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(list.setNext).toHaveBeenLastCalledWith(['b']);
    expect(host().querySelectorAll('.shelf-card').length).toBe(1);
  });

  it('reorders the shelf one place at a time and stops at the ends', async () => {
    await create([
      entry({ id: 'a', nextPosition: 0 }),
      entry({ id: 'b', nextPosition: 1 }),
      entry({ id: 'c', nextPosition: 2 }),
    ]);

    component.move(list.next()[2], -1);
    expect(list.setNext).toHaveBeenLastCalledWith(['a', 'c', 'b']);

    list.setNext.mockClear();
    component.move(list.next()[0], -1);
    component.move(list.next()[2], 1);
    expect(list.setNext).not.toHaveBeenCalled();

    const cards = host().querySelectorAll('.shelf-card');
    const earlier = cards[0].querySelector('button[title="Earlier"]') as HTMLButtonElement;
    const later = cards[cards.length - 1].querySelector('button[title="Later"]') as HTMLButtonElement;
    expect(earlier.disabled).toBe(true);
    expect(later.disabled).toBe(true);
  });

  it('offers no order to change while the shelf holds one book', async () => {
    await create([entry({ id: 'only', nextPosition: 0 }), entry({ id: 'later' })]);

    const card = host().querySelector('.shelf-card')!;
    expect(card.querySelector('button[title="Earlier"]')).toBeNull();
    expect(card.querySelector('button[title="Later"]')).toBeNull();
    expect(text()).not.toContain("The one you'll read next");
    expect(text()).not.toContain("in the order you'll read them");
    const nextSection = host().querySelector('section[aria-labelledby="next-up-heading"]')!;
    expect(nextSection.querySelector('.tier__count')?.textContent?.trim()).toBe('1');
  });

  it('shows a wish with the shared cover placeholder, beside its own title', async () => {
    await create([entry({ id: 'a', title: 'Stoner', nextPosition: 0 })]);

    const cover = host().querySelector('.shelf-card nostos-book-cover.cover') as HTMLElement;
    expect(cover).toBeTruthy();
    expect(cover.classList.contains('nostos-book-cover--lg')).toBe(true);
    expect(cover.querySelector('.nostos-book-cover__placeholder')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows the owned library book cover on Next up and Someday, and falls back when the owned book has no cover', async () => {
    await create([
      entry({
        id: 'next-owned',
        title: 'Time and Free Will',
        nextPosition: 0,
        ownedBookId: 'book-1',
        ownedCoverUrl: '/api/books/book-1/cover',
        ownedCoverVersion: 'v1',
      }),
      entry({
        id: 'someday-owned',
        title: 'Matter and Memory',
        ownedBookId: 'book-2',
        ownedCoverUrl: '/api/books/book-2/cover',
        ownedCoverVersion: 'v2',
      }),
      entry({
        id: 'someday-owned-no-cover',
        title: 'Creative Evolution',
        ownedBookId: 'book-3',
        ownedCoverUrl: null,
        ownedCoverVersion: null,
      }),
    ]);

    const nextImg = host().querySelector(
      '.shelf-card nostos-book-cover.cover img.nostos-book-cover__img',
    ) as HTMLImageElement | null;
    expect(nextImg).toBeTruthy();
    expect(nextImg?.getAttribute('src')).toBe('/api/books/book-1/cover/thumbnail?width=320&v=v1');

    const somedayRows = host().querySelectorAll('.someday-row');
    const somedayImg = somedayRows[0].querySelector(
      'nostos-book-cover.cover img.nostos-book-cover__img',
    ) as HTMLImageElement | null;
    expect(somedayImg).toBeTruthy();
    expect(somedayImg?.getAttribute('src')).toBe('/api/books/book-2/cover/thumbnail?width=120&v=v2');

    expect(somedayRows[1].querySelector('img.nostos-book-cover__img')).toBeNull();
    expect(somedayRows[1].querySelector('.nostos-book-cover__placeholder')).toBeTruthy();
  });

  it('asks before removing, and removes only on confirm', async () => {
    await create([entry({ id: 'a', title: 'Pedro Páramo' })]);

    menuItem(host().querySelector('.someday-row')!, 'Remove from list').click();
    fixture.detectChanges();

    expect(list.remove).not.toHaveBeenCalled();
    expect(component.removeHeading()).toBe('Remove “Pedro Páramo” from your reading list?');

    component.confirmRemove();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.remove).toHaveBeenCalledWith('a');
    expect(component.removeTarget()).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Removed “Pedro Páramo” from your reading list');
  });

  it('keeps the edit dialog open and the Save busy until the server answers', async () => {
    await create([entry({ id: 'a', title: 'Stoner' })]);
    const answer = new Subject<ReadingListEntry>();
    list.update.mockReturnValueOnce(answer.asObservable());

    component.openEdit(list.entries()[0]);
    fixture.detectChanges();
    component.saveEdit();
    fixture.detectChanges();

    const save = document.querySelector('button[type="submit"][form="reading-list-edit-form"]') as HTMLButtonElement;
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(save.textContent).toContain('Saving…');
    component.closeEdit();
    expect(component.editTarget()).not.toBeNull();

    answer.next(entry({ id: "a", title: "Stoner" }));
    answer.complete();
    expect(component.editTarget()).toBeNull();
  });

  it('saves a reason and a recommender without touching what the entry already knows', async () => {
    await create([entry({ id: 'a', title: 'Stoner', isbn: '9781590171998', publishedDate: '1965' })]);

    component.openEdit(list.entries()[0]);
    component.editForm.why = '  Slow and plain.  ';
    component.editForm.recommendedBy = 'Anna';
    component.saveEdit();
    await fixture.whenStable();

    expect(list.update).toHaveBeenCalledWith('a', {
      title: 'Stoner',
      author: null,
      isbn: '9781590171998',
      publishedDate: '1965',
      why: 'Slow and plain.',
      recommendedBy: 'Anna',
    });
    expect(component.editTarget()).toBeNull();
  });

  it('opens Add Book knowing the book, and the entry leaves once a library book exists', async () => {
    await create([entry({ id: 'a', title: 'Middlemarch', author: 'George Eliot' })]);

    // In Someday the row shows one quiet action; "Add to library" is in its menu.
    const row = host().querySelector('.someday-row')!;
    const visible = Array.from(row.querySelectorAll('.entry-actions > button[appButton], .entry-actions > a[appButton]'));
    expect(visible.map((b) => b.textContent?.trim())).toEqual(['Next up']);
    expect(button(row, 'Add to library')).toBeUndefined();
    expect(button(row, 'Link to library book')).toBeUndefined();
    menuItem(row, 'Add to library').click();
    fixture.detectChanges();

    expect(component.acquirePrefill()).toEqual({
      title: 'Middlemarch',
      author: 'George Eliot',
      isbn: null,
      publishedDate: null,
    });
    expect(list.markAcquired).not.toHaveBeenCalled();

    component.onBookCreated('book-1');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.markAcquired).toHaveBeenCalledWith('a', 'book-1');
    expect(list.entries()).toEqual([]);
    expect(toast.success).toHaveBeenCalledWith('“Middlemarch” is in your library');
  });

  it('keeps the entry when Add Book is closed without making a book', async () => {
    await create([entry({ id: 'a', title: 'Middlemarch' })]);

    component.addToLibrary(list.entries()[0]);
    component.closeAcquire();
    fixture.detectChanges();

    expect(list.markAcquired).not.toHaveBeenCalled();
    expect(list.entries().length).toBe(1);
  });

  it('offers one visible Add to library action on an unowned shelf card, with link, edit and remove in its menu', async () => {
    await create([entry({ id: 'a', title: 'Middlemarch', nextPosition: 0 })]);

    const card = host().querySelector('.shelf-card')!;
    const visible = Array.from(
      card.querySelectorAll('.shelf-card__foot button[appButton], .shelf-card__foot a[appButton]'),
    );
    expect(visible.map((b) => b.textContent?.trim())).toEqual(['Add to library']);
    expect(visible[0].classList.contains('nostos-button--primary')).toBe(true);
    expect(button(card, 'Link to library book')).toBeUndefined();
    expect(button(card, 'Remove from list')).toBeUndefined();

    menuItem(card, 'Edit').click();
    fixture.detectChanges();
    expect(component.editTarget()?.id).toBe('a');
  });

  it('links an unowned Next up card to a library book from its menu picker', async () => {
    await create([entry({ id: 'a', title: 'Middlemarch', nextPosition: 0 })]);

    const card = host().querySelector('.shelf-card')!;
    menuItem(card, 'Link to library book').click();
    fixture.detectChanges();

    expect(component.linkTarget()?.id).toBe('a');
  });

  it('links an unowned entry to a library book from the search picker', async () => {
    await create([entry({ id: 'a', title: 'Essays', author: 'Michel de Montaigne' })]);
    const row = host().querySelector('.someday-row')!;

    expect(button(row, 'Link to library book')).toBeUndefined();
    menuItem(row, 'Link to library book').click();
    fixture.detectChanges();
    expect(component.linkTarget()?.id).toBe('a');

    component.onBookPicked({ id: 'book-7', title: 'Selected Essays' });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.link).toHaveBeenCalledWith('a', 'book-7');
    expect(component.linkTarget()).toBeNull();
    expect(host().querySelector('.someday-row .entry-owned')?.textContent).toContain(
      "It's in your library",
    );
    expect(toast.success).toHaveBeenCalledWith('Linked to “Selected Essays”');
  });

  it('suggests a close library match as a quiet inline line and links only when confirmed', async () => {
    await create([
      entry({
        id: 'a',
        title: 'Essays',
        author: 'Michel de Montaigne',
        suggestedBooks: [
          {
            id: 'book-3',
            title: 'Selected Essays',
            author: 'Michel de Montaigne',
            coverUrl: '/api/books/book-3/cover',
            coverVersion: 'v1',
          },
        ],
      }),
    ]);
    const row = host().querySelector('.someday-row')!;
    expect(row.textContent).toContain('In your library as');
    expect(row.textContent).toContain('Selected Essays');
    expect(row.querySelector('.entry-suggestion nostos-book-cover')).toBeNull();
    const link = button(row, 'Link');
    expect(link.classList.contains('nostos-button--link')).toBe(true);
    expect(link.classList.contains('nostos-button--secondary')).toBe(false);
    expect(list.link).not.toHaveBeenCalled();

    link.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.link).toHaveBeenCalledWith('a', 'book-3');
    expect(row.textContent).toContain("It's in your library");
    expect(row.textContent).not.toContain('In your library as');
  });

  it('lets a suggested match be dismissed without linking', async () => {
    await create([
      entry({
        id: 'a',
        title: 'Essays',
        suggestedBooks: [{ id: 'book-3', title: 'Selected Essays' }],
      }),
    ]);
    const row = host().querySelector('.someday-row')!;

    button(row, 'Dismiss').click();
    fixture.detectChanges();

    expect(list.link).not.toHaveBeenCalled();
    expect(row.textContent).not.toContain('In your library as');
  });

  it('opens an owned shelf card in the library and keeps Remove from list in its menu', async () => {
    await create([entry({ id: 'a', title: 'Middlemarch', nextPosition: 0, ownedBookId: 'book-9' })]);

    const card = host().querySelector('.shelf-card')!;
    const open = card.querySelector('.shelf-card__foot a[appButton]') as HTMLAnchorElement;
    expect(open.textContent?.trim()).toBe('Open');
    expect(open.getAttribute('href')).toBe('/library/book-9');
    expect(card.textContent).toContain("It's in your library");
    expect(card.querySelectorAll('.shelf-card__foot button[appButton]').length).toBe(0);
    expect(button(card, 'Remove from list')).toBeUndefined();

    menuItem(card, 'Remove from list').click();
    fixture.detectChanges();
    expect(component.removeTarget()?.id).toBe('a');
    expect(list.markAcquired).not.toHaveBeenCalled();
  });

  it('shows Open on an owned Someday row and keeps Next up and Remove from list in its menu', async () => {
    await create([entry({ id: 'a', title: 'Middlemarch', ownedBookId: 'book-9' })]);

    const row = host().querySelector('.someday-row')!;
    expect(row.querySelector('.entry-owned')?.textContent).toContain("It's in your library");
    const visible = Array.from(
      row.querySelectorAll('.entry-actions > a[appButton], .entry-actions > button[appButton]'),
    );
    expect(visible.map((b) => b.textContent?.trim())).toEqual(['Open']);
    const open = visible[0] as HTMLAnchorElement;
    expect(open.getAttribute('href')).toBe('/library/book-9');

    (row.querySelector('button[title="More"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.nostos-menu-item')).map(
      (item) => item.textContent?.trim(),
    );
    expect(items).toContain('Next up');
    expect(items).toContain('Link a different book');
    expect(items).toContain('Unlink');
    expect(items).toContain('Edit');
    expect(items).toContain('Remove from list');
    expect(items).not.toContain('Add to library');
  });

  it('unlinks an owned entry from the library book', async () => {
    await create([
      entry({ id: 'a', title: 'Essays', ownedBookId: 'book-9', linkedBookId: 'book-9' }),
    ]);
    const row = host().querySelector('.someday-row')!;

    menuItem(row, 'Unlink').click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.link).toHaveBeenCalledWith('a', null);
    expect(row.querySelector('.entry-owned')).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Unlinked “Essays” from your library');
  });

  it('says so and offers a retry when the list cannot be loaded', async () => {
    list.loadFails = true;
    await create();

    expect(text()).toContain('The reading list could not be loaded.');

    list.loadFails = false;
    list.seed = [entry({ id: 'a', title: 'Back again' })];
    button(host(), 'Try again').click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(text()).toContain('Back again');
  });

  it('does not show Finished or Check off for unowned or unfinished owned entries', async () => {
    await create([
      entry({ id: 'next-unowned', title: 'Unowned Next', nextPosition: 0 }),
      entry({
        id: 'next-owned',
        title: 'Owned Unfinished Next',
        nextPosition: 1,
        ownedBookId: 'book-1',
        ownedBookFinished: false,
      }),
      entry({ id: 'someday-unowned', title: 'Unowned Someday' }),
      entry({
        id: 'someday-owned',
        title: 'Owned Unfinished Someday',
        ownedBookId: 'book-2',
      }),
    ]);

    expect(host().querySelectorAll('.entry-owned--finished').length).toBe(0);
    expect(button(host(), 'Check off')).toBeUndefined();
    expect(text()).not.toContain('Finished');
  });

  it('shows Finished and Check off beside ghost Open on finished Next up and Someday entries', async () => {
    await create([
      entry({
        id: 'next-first',
        title: 'The Brothers Karamazov',
        nextPosition: 0,
        ownedBookId: 'book-1',
        ownedBookFinished: true,
      }),
      entry({
        id: 'next-second',
        title: 'The Glass Bead Game',
        nextPosition: 1,
        ownedBookId: 'book-2',
        ownedBookFinished: true,
      }),
      entry({
        id: 'someday-finished',
        title: 'The Picture of Dorian Gray',
        ownedBookId: 'book-3',
        ownedBookFinished: true,
      }),
    ]);

    const cards = Array.from(host().querySelectorAll('.shelf-card'));
    expect(cards.length).toBe(2);

    // First Next up card: primary Check off + ghost Open + Finished link.
    const firstStatus = cards[0].querySelector('.entry-owned.entry-owned--finished a') as HTMLAnchorElement;
    expect(firstStatus?.textContent?.trim()).toBe('Finished');
    expect(firstStatus?.getAttribute('href')).toBe('/library/book-1');
    const firstCheckOff = button(cards[0], 'Check off');
    expect(firstCheckOff).toBeTruthy();
    expect(firstCheckOff.classList.contains('nostos-button--primary')).toBe(true);
    expect(firstCheckOff.getAttribute('aria-label')).toBe(
      'Check off “The Brothers Karamazov” from your reading list',
    );
    const firstOpen = cards[0].querySelector('.shelf-card__foot a[appButton]') as HTMLAnchorElement;
    expect(firstOpen?.textContent?.trim()).toBe('Open');
    expect(firstOpen?.classList.contains('nostos-button--ghost')).toBe(true);
    expect(firstOpen?.getAttribute('href')).toBe('/library/book-1');

    // Second Next up card: secondary Check off + ghost Open.
    const secondCheckOff = button(cards[1], 'Check off');
    expect(secondCheckOff).toBeTruthy();
    expect(secondCheckOff.classList.contains('nostos-button--secondary')).toBe(true);
    const secondOpen = cards[1].querySelector('.shelf-card__foot a[appButton]') as HTMLAnchorElement;
    expect(secondOpen?.classList.contains('nostos-button--ghost')).toBe(true);

    // Someday row: secondary Check off + ghost Open + Finished link.
    const row = host().querySelector('.someday-row')!;
    const rowStatus = row.querySelector('.entry-owned.entry-owned--finished a') as HTMLAnchorElement;
    expect(rowStatus?.textContent?.trim()).toBe('Finished');
    expect(rowStatus?.getAttribute('href')).toBe('/library/book-3');
    const rowCheckOff = button(row, 'Check off');
    expect(rowCheckOff).toBeTruthy();
    expect(rowCheckOff.classList.contains('nostos-button--secondary')).toBe(true);
    expect(rowCheckOff.getAttribute('aria-label')).toBe(
      'Check off “The Picture of Dorian Gray” from your reading list',
    );
    const rowOpen = row.querySelector('.entry-actions a[appButton]') as HTMLAnchorElement;
    expect(rowOpen?.textContent?.trim()).toBe('Open');
    expect(rowOpen?.classList.contains('nostos-button--ghost')).toBe(true);
    expect(rowOpen?.getAttribute('href')).toBe('/library/book-3');
  });

  it('checks off a finished entry immediately without opening the confirm modal', async () => {
    await create([
      entry({
        id: 'fin-1',
        title: 'The Brothers Karamazov',
        nextPosition: 0,
        ownedBookId: 'book-1',
        ownedBookFinished: true,
      }),
    ]);

    const answer = new Subject<void>();
    list.remove.mockReturnValueOnce(answer.asObservable());

    const checkOffBtn = button(host().querySelector('.shelf-card')!, 'Check off');
    checkOffBtn.click();
    fixture.detectChanges();

    expect(component.removeTarget()).toBeNull();
    expect(list.remove).toHaveBeenCalledTimes(1);
    expect(list.remove).toHaveBeenCalledWith('fin-1');
    expect(checkOffBtn.disabled).toBe(true);

    // A second click while in flight is ignored.
    component.checkOff(list.entries()[0]);
    expect(list.remove).toHaveBeenCalledTimes(1);

    answer.next();
    answer.complete();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(toast.success).toHaveBeenCalledWith('Checked off “The Brothers Karamazov”');
    expect(component.isBusy(entry({ id: 'fin-1' }))).toBe(false);
  });

  it('shows an error toast when checking off a finished entry fails', async () => {
    await create([
      entry({
        id: 'fin-err',
        title: 'The Picture of Dorian Gray',
        ownedBookId: 'book-3',
        ownedBookFinished: true,
      }),
    ]);
    list.remove.mockReturnValueOnce(throwError(() => new Error('network')));

    button(host().querySelector('.someday-row')!, 'Check off').click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(list.remove).toHaveBeenCalledWith('fin-err');
    expect(component.removeTarget()).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('Could not remove the book');
    expect(component.isBusy(list.entries()[0])).toBe(false);
  });
});
