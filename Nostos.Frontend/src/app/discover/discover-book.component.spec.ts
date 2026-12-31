import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { NEVER, of, throwError } from 'rxjs';

import { DiscoverBook, DiscoverPick } from '../core/dtos/discover.dtos';
import { CollectionsService } from '../core/services/collections.service';
import { DiscoverService } from '../core/services/discover.service';
import { ReadingListService } from '../core/services/reading-list.service';
import { ToastService } from '../core/services/toast.service';
import { DiscoverBookComponent } from './discover-book.component';

const pick: DiscoverPick = {
  key: 'book:arendt|human condition',
  title: 'The Human Condition',
  author: 'Hannah Arendt',
  isbn: '9780226025988',
  publishedDate: '1958',
  lengthLabel: '349 pages',
  why: 'Cited in The Craftsman',
  recommendedBy: 'The Craftsman',
  coverUrl: null,
  readingListEntryId: null,
  readingListTier: null,
  ownedBookId: null,
};

const book = (overrides: Partial<DiscoverBook> = {}): DiscoverBook => ({
  book: pick,
  pageCount: 349,
  description: 'First paragraph.\n\nSecond paragraph.',
  descriptionSource: 'Wikipedia',
  descriptionUrl: 'https://en.wikipedia.org/wiki/The_Human_Condition',
  catalogUrl: null,
  notes: [
    { noteId: 'n1', bookId: 'b1', bookTitle: 'The Craftsman', kind: 'note', text: 'Read Arendt.' },
  ],
  passages: [
    {
      bookId: 'b1',
      bookTitle: 'The Craftsman',
      bookAuthor: 'Richard Sennett',
      text: 'Arendt divides labour from work.',
      location: 'p. 6',
      readerPath: '/read/b1?sourcePage=6',
      isReference: false,
    },
    {
      bookId: 'b2',
      bookTitle: 'Together',
      bookAuthor: 'Richard Sennett',
      text: 'Hannah Arendt, The Human Condition (1958), 52.',
      location: null,
      readerPath: '/read/b2?sourcePage=300',
      isReference: true,
    },
  ],
  sameAuthor: [{ bookId: 'b3', title: 'On Revolution' }],
  ...overrides,
});

describe('DiscoverBookComponent', () => {
  let fixture: ComponentFixture<DiscoverBookComponent>;
  const discover = {
    visit: null as unknown,
    book: vi.fn(),
    copies: vi.fn(),
    known: vi.fn(),
    dismiss: vi.fn(),
    restore: vi.fn(),
  };
  const readingList = { add: vi.fn() };
  const toast = { success: vi.fn(), error: vi.fn() };

  const root = () => fixture.nativeElement as HTMLElement;
  const text = () => (root().textContent ?? '').replace(/\s+/g, ' ');
  const button = (label: string) =>
    [...root().querySelectorAll('button')].find((b) => b.textContent?.includes(label));

  function create(): void {
    TestBed.configureTestingModule({
      imports: [DiscoverBookComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            queryParamMap: of(
              convertToParamMap({ title: 'The Human Condition', author: 'Hannah Arendt' }),
            ),
          },
        },
        { provide: DiscoverService, useValue: discover },
        { provide: ReadingListService, useValue: readingList },
        { provide: CollectionsService, useValue: { list: () => of([]) } },
        { provide: ToastService, useValue: toast },
      ],
    });
    fixture = TestBed.createComponent(DiscoverBookComponent);
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.resetAllMocks();
    discover.visit = null;
    discover.known.mockReturnValue(null);
    discover.book.mockReturnValue(of(book()));
  });

  it('shows the title and the known reason before the details are in', () => {
    discover.known.mockReturnValue(pick);
    discover.book.mockReturnValue(NEVER);
    create();
    expect(root().querySelector('h1')?.textContent).toContain('The Human Condition');
    expect(text()).toContain('Cited in The Craftsman');
    expect(text()).toContain('Looking up the book');
  });

  it('opens with what the book is about and keeps the citations closed at the end', () => {
    create();
    const headings = [...root().querySelectorAll('h2')].map((h) => h.textContent?.trim());
    expect(headings).toEqual([
      'About the book',
      'What you wrote',
      'You have by Hannah Arendt',
      'What your books say about it',
    ]);
    const mentions = root().querySelector('details')!;
    expect(mentions.open).toBe(false);
    expect(mentions.querySelector('summary')?.textContent).toContain('2 books');
    expect(root().querySelector('a[href="/read/b1?sourcePage=6"]')?.textContent).toContain(
      'The Craftsman, p. 6',
    );
    expect(root().querySelectorAll('.prose')).toHaveLength(2);
  });

  it('names a footnote as a place, not as something said', () => {
    create();
    expect(text()).toContain('Also cited in Together');
    expect(text()).not.toContain('(1958), 52.');
  });

  it('saves the book with the reason it was suggested', () => {
    readingList.add.mockReturnValue(of({}));
    create();
    button('Add to To read')!.click();
    fixture.detectChanges();
    expect(readingList.add).toHaveBeenCalledWith({
      title: 'The Human Condition',
      author: 'Hannah Arendt',
      isbn: '9780226025988',
      publishedDate: '1958',
      why: 'Cited in The Craftsman',
      recommendedBy: 'The Craftsman',
      readNext: false,
    });
    expect(button('Add to To read')).toBeUndefined();
    expect(text()).toContain('In To read');
  });

  it('turns a book down, goes back, and can undo it', () => {
    discover.dismiss.mockReturnValue(of(undefined));
    discover.restore.mockReturnValue(of(undefined));
    create();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    button('Not for me')!.click();
    expect(discover.dismiss).toHaveBeenCalledWith(pick.key);
    expect(navigate).toHaveBeenCalledWith('/library/discover');
    toast.success.mock.calls[0][1].run();
    expect(discover.restore).toHaveBeenCalledWith(pick.key);
  });

  it('says that no free copy exists instead of listing other books', () => {
    discover.copies.mockReturnValue(of({ copies: [] }));
    create();
    button('Find a copy')!.click();
    fixture.detectChanges();
    expect(discover.copies).toHaveBeenCalledWith('The Human Condition', 'Hannah Arendt');
    expect(text()).toContain('No free copy was found.');
    expect(fixture.componentInstance.findOpen()).toBe(false);
    fixture.componentInstance.addYourself();
    expect(fixture.componentInstance.findOpen()).toBe(true);
  });

  it('opens the catalogues when they have the book', () => {
    discover.copies.mockReturnValue(of({ copies: [{ providerId: 'gutenberg' }] }));
    create();
    fixture.componentInstance.find();
    expect(fixture.componentInstance.findOpen()).toBe(true);
    expect(fixture.componentInstance.noFreeCopy()).toBe(false);
  });

  it('opens a book that is already in the library instead of offering to get it', () => {
    discover.book.mockReturnValue(of(book({ book: { ...pick, ownedBookId: 'b9' } })));
    create();
    expect(root().querySelector('a[href="/library/b9"]')).not.toBeNull();
    expect(button('Find a copy')).toBeUndefined();
  });

  it('says so when there is no description, and when loading fails', () => {
    discover.book.mockReturnValueOnce(of(book({ description: null, descriptionUrl: null })));
    create();
    expect(text()).toContain('No description is available for this book.');

    discover.book.mockReturnValueOnce(throwError(() => new Error('offline')));
    fixture.componentInstance.reload();
    fixture.detectChanges();
    expect(text()).toContain('Could not load this book.');
  });
});
