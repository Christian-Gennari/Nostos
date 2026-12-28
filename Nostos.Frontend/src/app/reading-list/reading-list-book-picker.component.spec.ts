import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { BooksService } from '../core/services/books.service';
import { ReadingListBookPicker } from './reading-list-book-picker.component';

function book(id: string, title: string, author: string | null = null) {
  return {
    id,
    title,
    author,
    coverUrl: null,
    coverVersion: null,
    type: 'physical',
    fileName: null,
  } as any;
}

function page(items: any[]) {
  return { items, totalCount: items.length, page: 1, pageSize: 20 };
}

describe('ReadingListBookPicker', () => {
  let fixture: ComponentFixture<ReadingListBookPicker>;
  let component: ReadingListBookPicker;
  let books: { list: ReturnType<typeof vi.fn> };

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;

  const pause = (ms = 240): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  async function open(
    options: { mode?: 'link' | 'add'; listedBookIds?: string[] } = {},
  ): Promise<void> {
    fixture = TestBed.createComponent(ReadingListBookPicker);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('isOpen', true);
    if (options.mode) fixture.componentRef.setInput('mode', options.mode);
    if (options.listedBookIds) fixture.componentRef.setInput('listedBookIds', options.listedBookIds);
    fixture.componentRef.setInput('entryTitle', options.mode === 'add' ? '' : 'Essays');
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
    await pause();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    books = {
      list: vi.fn(() => of(page([book('b1', 'Selected Essays', 'Michel de Montaigne')]))),
    };
    await TestBed.configureTestingModule({
      imports: [ReadingListBookPicker],
      providers: [{ provide: BooksService, useValue: books }],
    }).compileComponents();
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove());
  });

  it('loads recent library books and emits the picked book', async () => {
    await open();

    expect(books.list).toHaveBeenCalledWith({ search: '', pageSize: 20 });
    const row = host().querySelector('.picker-row') as HTMLButtonElement;
    expect(row?.textContent).toContain('Selected Essays');
    expect(row?.textContent).toContain('Michel de Montaigne');

    let picked: unknown;
    component.picked.subscribe((value) => (picked = value));
    row.click();
    expect(picked).toEqual({ id: 'b1', title: 'Selected Essays' });
  });

  it('searches the library as the query changes', async () => {
    books.list.mockReturnValue(of(page([book('b2', 'Being and Time', 'Martin Heidegger')])));
    await open();
    books.list.mockClear();

    const input = host().querySelector('input[type="search"]') as HTMLInputElement;
    input.value = '  being  ';
    input.dispatchEvent(new Event('input'));
    await pause();
    fixture.detectChanges();

    expect(books.list).toHaveBeenCalledTimes(1);
    expect(books.list).toHaveBeenCalledWith({ search: 'being', pageSize: 20 });
    expect(host().querySelector('.picker-row')?.textContent).toContain('Being and Time');
  });

  it('marks the already linked book and says when a search finds nothing', async () => {
    await open();
    fixture.componentRef.setInput('currentBookId', 'b1');
    fixture.detectChanges();
    expect(host().querySelector('.picker-current')?.textContent).toContain('Linked');

    books.list.mockReturnValue(of(page([])));
    const input = host().querySelector('input[type="search"]') as HTMLInputElement;
    input.value = 'zzz';
    input.dispatchEvent(new Event('input'));
    await pause();
    fixture.detectChanges();

    expect(host().textContent).toContain('No matching books in your library.');
  });

  it('adds a library book in add mode, marking books already on the list as On your list', async () => {
    books.list.mockReturnValue(
      of(
        page([
          book('b1', 'Selected Essays', 'Michel de Montaigne'),
          book('b2', 'Being and Time', 'Martin Heidegger'),
        ]),
      ),
    );
    await open({ mode: 'add', listedBookIds: ['b1'] });

    expect(host().textContent).toContain('Add from your library');
    expect(host().textContent).toContain(
      'Pick a book already in your library to add it to your reading list.',
    );
    expect(host().textContent).not.toContain('Link to a library book');

    const rows = Array.from(host().querySelectorAll('.picker-row')) as HTMLButtonElement[];
    expect(rows[0].disabled).toBe(true);
    expect(rows[0].querySelector('.picker-current')?.textContent).toContain('On your list');
    expect(rows[1].disabled).toBe(false);
    expect(rows[1].querySelector('.picker-pick')?.textContent).toContain('Add');
    expect(rows[1].querySelector('.picker-pick nostos-icon')).toBeTruthy();

    const picked: unknown[] = [];
    component.picked.subscribe((value) => picked.push(value));
    rows[0].click();
    expect(picked).toEqual([]);
    rows[1].click();
    expect(picked).toEqual([{ id: 'b2', title: 'Being and Time' }]);
  });

  it('says when the library could not be loaded', async () => {
    books.list.mockReturnValue(throwError(() => new Error('offline')));
    await open();

    expect(host().textContent).toContain('Could not load your library.');
  });
});
