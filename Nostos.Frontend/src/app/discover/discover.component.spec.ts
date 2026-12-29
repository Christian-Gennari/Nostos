import { computed, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';

import {
  DiscoverCollectionOption,
  DiscoverMood,
  DiscoverPick,
  DiscoverPreferences,
  DiscoverResponse,
  DiscoverShelfPick,
  UpdateDiscoverPreferences,
} from '../core/dtos/discover.dtos';
import { ProviderAcquisition } from '../core/dtos/provider.dtos';
import { ReadingListEntry, SaveReadingListEntry } from '../core/dtos/reading-list.dtos';
import { DiscoverService } from '../core/services/discover.service';
import { ImportService } from '../core/services/import.service';
import { ProvidersService } from '../core/services/providers.service';
import { ReadingListService } from '../core/services/reading-list.service';
import { ToastService } from '../core/services/toast.service';
import { DiscoverComponent } from './discover.component';

function prefs(overrides: Partial<DiscoverPreferences> = {}): DiscoverPreferences {
  return {
    useLibrary: true,
    useNotes: true,
    includeShelves: true,
    instantOnly: false,
    includeAudio: true,
    excludedCollectionIds: [],
    dismissedCount: 0,
    ...overrides,
  };
}

function pick(overrides: Partial<DiscoverPick> & { key: string }): DiscoverPick {
  return {
    title: overrides.key,
    author: 'Ursula K. Le Guin',
    isbn: null,
    publishedDate: null,
    lengthLabel: '320 pages',
    formatLabel: 'Ebook',
    mediaKind: 'ebook',
    sourceLabel: 'Open Library',
    why: 'A quiet, exacting book.',
    signal: 'Because you finished Piranesi',
    recommendedBy: 'Nostos',
    isInstantDownload: false,
    providerId: null,
    externalId: null,
    coverUrl: null,
    readingListEntryId: null,
    readingListTier: null,
    ownedBookId: null,
    ...overrides,
  };
}

function response(overrides: Partial<DiscoverResponse> = {}): DiscoverResponse {
  return {
    preferences: prefs(),
    mood: 'all',
    libraryBookCount: 12,
    usingLibrarySignals: true,
    spotlight: pick({ key: 'spot', title: 'Piranesi' }),
    table: [
      pick({ key: 't1', title: 'The Dispossessed' }),
      pick({ key: 't2', title: 'Lavinia' }),
    ],
    waitingOnShelves: [],
    collections: [],
    ...overrides,
  };
}

function shelfItem(
  overrides: Partial<DiscoverShelfPick> & { title: string },
): DiscoverShelfPick {
  return {
    kind: 'library',
    author: null,
    why: 'Waiting on your shelf.',
    originLabel: 'Unread',
    readingListEntryId: null,
    bookId: null,
    coverUrl: null,
    coverVersion: null,
    format: 'ebook',
    ...overrides,
  };
}

function listEntry(
  overrides: Partial<ReadingListEntry> & { id: string },
): ReadingListEntry {
  return {
    title: overrides.id,
    author: null,
    isbn: null,
    publishedDate: null,
    why: null,
    recommendedBy: null,
    nextPosition: null,
    createdAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function acquisition(overrides: Partial<ProviderAcquisition> = {}): ProviderAcquisition {
  return {
    jobId: 'job-1',
    state: 'queued',
    stage: 'starting',
    percent: 0,
    detail: null,
    providerId: 'standard',
    externalId: 'ext-1',
    assetId: null,
    bookId: null,
    errorCode: null,
    message: null,
    createdAt: '2026-12-27T00:00:00Z',
    updatedAt: '2026-12-27T00:00:00Z',
    ...overrides,
  };
}

function applyPatch(
  base: DiscoverPreferences,
  patch: UpdateDiscoverPreferences,
): DiscoverPreferences {
  return {
    useLibrary: patch.useLibrary ?? base.useLibrary,
    useNotes: patch.useNotes ?? base.useNotes,
    includeShelves: patch.includeShelves ?? base.includeShelves,
    instantOnly: patch.instantOnly ?? base.instantOnly,
    includeAudio: patch.includeAudio ?? base.includeAudio,
    excludedCollectionIds: patch.excludedCollectionIds ?? base.excludedCollectionIds,
    dismissedCount: base.dismissedCount,
  };
}

class FakeDiscoverService {
  preferences = prefs();
  spotlight: DiscoverPick | null = pick({ key: 'spot', title: 'Piranesi' });
  table: DiscoverPick[] = [
    pick({ key: 't1', title: 'The Dispossessed' }),
    pick({ key: 't2', title: 'Lavinia' }),
  ];
  waitingOnShelves: DiscoverShelfPick[] = [];
  collections: DiscoverCollectionOption[] = [];

  get = vi.fn(
    (mood: DiscoverMood, _seed: number): Observable<DiscoverResponse> =>
      of(
        response({
          preferences: this.preferences,
          mood,
          spotlight: this.spotlight,
          table: this.table,
          waitingOnShelves: this.waitingOnShelves,
          collections: this.collections,
        }),
      ),
  );

  updatePreferences = vi.fn(
    (patch: UpdateDiscoverPreferences): Observable<DiscoverPreferences> => {
      this.preferences = applyPatch(this.preferences, patch);
      return of(this.preferences);
    },
  );

  dismiss = vi.fn((_key: string): Observable<void> => of(undefined));

  reset = vi.fn((): Observable<DiscoverPreferences> => {
    this.preferences = prefs();
    return of(this.preferences);
  });
}

class FakeReadingListService {
  readonly state = signal<ReadingListEntry[]>([]);
  readonly loadedState = signal(false);
  readonly entries = this.state.asReadonly();
  readonly loaded = this.loadedState.asReadonly();
  readonly next = computed(() => this.state().filter((entry) => entry.nextPosition !== null));
  readonly someday = computed(() => this.state().filter((entry) => entry.nextPosition === null));
  readonly count = computed(() => this.state().length);
  seed: ReadingListEntry[] = [];
  private addSeq = 0;

  load = vi.fn((): Observable<ReadingListEntry[]> => {
    this.state.set(this.seed);
    this.loadedState.set(true);
    return of(this.seed);
  });

  add = vi.fn((dto: SaveReadingListEntry): Observable<ReadingListEntry> => {
    this.addSeq += 1;
    const created: ReadingListEntry = {
      id: `entry-${this.addSeq}`,
      title: dto.title,
      author: dto.author ?? null,
      isbn: dto.isbn ?? null,
      publishedDate: dto.publishedDate ?? null,
      why: dto.why ?? null,
      recommendedBy: dto.recommendedBy ?? null,
      nextPosition: dto.readNext ? this.next().length : null,
      createdAt: '2026-12-27T00:00:00Z',
    };
    this.state.set([...this.next(), created, ...this.someday()]);
    return of(created);
  });

  setNext = vi.fn((ids: string[]): Observable<ReadingListEntry[]> => {
    const byId = new Map(this.state().map((entry) => [entry.id, entry]));
    const shelf = ids
      .filter((id) => byId.has(id))
      .map((id, slot) => ({ ...byId.get(id)!, nextPosition: slot }));
    const rest = this.state()
      .filter((entry) => !ids.includes(entry.id))
      .map((entry) => ({ ...entry, nextPosition: null }));
    this.state.set([...shelf, ...rest]);
    return of(this.state());
  });
}

describe('DiscoverComponent', () => {
  let fixture: ComponentFixture<DiscoverComponent> | null = null;
  let discover: FakeDiscoverService;
  let readingList: FakeReadingListService;
  let providers: { acquire: ReturnType<typeof vi.fn> };
  let imports: { ensureConnected: ReturnType<typeof vi.fn> };
  let toast: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    discover = new FakeDiscoverService();
    readingList = new FakeReadingListService();
    providers = { acquire: vi.fn(() => of(acquisition())) };
    imports = { ensureConnected: vi.fn() };
    toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [DiscoverComponent],
      providers: [
        provideRouter([]),
        { provide: DiscoverService, useValue: discover },
        { provide: ReadingListService, useValue: readingList },
        { provide: ProvidersService, useValue: providers },
        { provide: ImportService, useValue: imports },
        { provide: ToastService, useValue: toast },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    fixture = null;
  });

  const host = (): HTMLElement => fixture!.nativeElement as HTMLElement;
  const text = (): string => host().textContent ?? '';

  const button = (root: Element, label: string): HTMLButtonElement =>
    Array.from(root.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === label,
    ) as HTMLButtonElement;

  const anchor = (root: Element, label: string): HTMLAnchorElement =>
    Array.from(root.querySelectorAll('a')).find(
      (candidate) => candidate.textContent?.trim() === label,
    ) as HTMLAnchorElement;

  const checkbox = (label: string): HTMLInputElement =>
    host().querySelector(
      `input[type="checkbox"][aria-label="${label}"]`,
    ) as HTMLInputElement;

  async function render(): Promise<void> {
    fixture = TestBed.createComponent(DiscoverComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function settle(): Promise<void> {
    fixture!.detectChanges();
    await fixture!.whenStable();
    fixture!.detectChanges();
  }

  it('shows the editorial table, the live To read count and a closed tune tray', async () => {
    readingList.seed = [
      listEntry({ id: 'e1', nextPosition: 0 }),
      listEntry({ id: 'e2' }),
    ];
    await render();

    expect(host().querySelector('h1')?.textContent?.trim()).toBe('Discover');
    expect(host().querySelector('.discover__subtitle')).toBeNull();
    expect(discover.get).toHaveBeenCalledWith('all', 0);
    expect(host().querySelector('.discover__to-read')?.getAttribute('href')).toBe(
      '/library/to-read',
    );
    expect(host().querySelector('.discover__to-read-count')?.textContent?.trim()).toBe('2');

    const moods = Array.from(host().querySelectorAll('.discover__moods button'));
    expect(moods.map((mood) => mood.textContent?.trim())).toEqual([
      'All',
      'Short & focused',
      'Atmospheric',
      'Essays & ideas',
      'Audiobooks',
    ]);
    expect(moods[0].getAttribute('aria-pressed')).toBe('true');

    const spotlight = host().querySelector('.spotlight')!;
    expect(spotlight.querySelector('.spotlight__title')?.textContent?.trim()).toBe('Piranesi');
    expect(spotlight.textContent).not.toContain('Start here');
    expect(spotlight.textContent).not.toContain('Editorial shelf');
    expect(spotlight.querySelector('.spotlight__signal')?.textContent?.trim()).toBe(
      'Because you finished Piranesi',
    );
    expect(spotlight.querySelector('.spotlight__meta')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      '320 pages · Open Library',
    );
    expect(
      spotlight.querySelector('nostos-book-cover')?.classList.contains('nostos-book-cover--lg'),
    ).toBe(true);

    expect(host().querySelector('h2#discover-table-heading')?.textContent?.trim()).toBe(
      'More on the table',
    );
    expect(host().querySelectorAll('.table-card').length).toBe(2);
    expect(host().querySelector('.table-card__title')?.textContent?.trim()).toBe(
      'The Dispossessed',
    );
    expect(host().querySelector('.tune')).toBeNull();
    expect(
      host()
        .querySelector('button[aria-controls="discover-tune-panel"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('keeps one primary action in the spotlight and calm actions on table cards', async () => {
    discover.table = [pick({ key: 't1', title: 'The Dispossessed' })];
    await render();

    const spotlight = host().querySelector('.spotlight')!;
    expect(
      button(spotlight, 'Save to Next up').classList.contains('nostos-button--primary'),
    ).toBe(true);
    expect(
      button(spotlight, 'Save to Someday').classList.contains('nostos-button--secondary'),
    ).toBe(true);

    const card = host().querySelector('.table-card')!;
    expect(
      button(card, 'Save to Next up').classList.contains('nostos-button--secondary'),
    ).toBe(true);
    const someday = button(card, 'Someday');
    expect(someday.classList.contains('nostos-button--ghost')).toBe(true);
    expect(someday.getAttribute('aria-label')).toBe('Save The Dispossessed to Someday');

    someday.click();
    await settle();
    const updated = host().querySelector('.table-card')!;
    const move = button(updated, 'Move to Next up');
    expect(move.classList.contains('nostos-button--secondary')).toBe(true);
    move.click();
    await settle();

    const saved = anchor(host().querySelector('.table-card')!, 'In Next up');
    expect(saved.classList.contains('nostos-button--ghost')).toBe(true);
    expect(saved.querySelector('nostos-icon')).toBeTruthy();
  });

  it('switches mood and asks for picks again', async () => {
    await render();

    const atmospheric = button(host().querySelector('.discover__moods')!, 'Atmospheric');
    atmospheric.click();
    await settle();

    expect(discover.get).toHaveBeenLastCalledWith('atmospheric', 0);
    const pressed = Array.from(host().querySelectorAll('.discover__moods button')).find(
      (candidate) => candidate.textContent?.trim() === 'Atmospheric',
    );
    expect(pressed?.getAttribute('aria-pressed')).toBe('true');
    expect(button(host().querySelector('.discover__moods')!, 'All').getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('rotates picks with Refresh picks', async () => {
    await render();

    button(host(), 'Refresh picks').click();
    await settle();

    expect(discover.get).toHaveBeenLastCalledWith('all', 1);
  });

  it('marks the content as updating while refreshed picks load', async () => {
    await render();
    const pending = new Subject<DiscoverResponse>();
    discover.get.mockReturnValueOnce(pending.asObservable());

    button(host(), 'Refresh picks').click();
    fixture!.detectChanges();

    const content = host().querySelector('.discover__content') as HTMLElement;
    expect(content.classList.contains('discover__content--updating')).toBe(true);
    expect(content.getAttribute('aria-busy')).toBe('true');

    pending.next(response());
    pending.complete();
    await settle();

    expect(content.classList.contains('discover__content--updating')).toBe(false);
    expect(content.getAttribute('aria-busy')).toBe('false');
  });

  it('marks the content as updating while switching lens', async () => {
    await render();
    (
      host().querySelector('button[aria-controls="discover-tune-panel"]') as HTMLButtonElement
    ).click();
    fixture!.detectChanges();
    const pending = new Subject<DiscoverResponse>();
    discover.get.mockReturnValueOnce(pending.asObservable());

    button(host(), 'Fresh start').click();
    fixture!.detectChanges();

    const content = host().querySelector('.discover__content') as HTMLElement;
    expect(content.classList.contains('discover__content--updating')).toBe(true);
    expect(content.getAttribute('aria-busy')).toBe('true');

    pending.next(response({ preferences: prefs({ useLibrary: false }) }));
    pending.complete();
    await settle();

    expect(content.classList.contains('discover__content--updating')).toBe(false);
    expect(content.getAttribute('aria-busy')).toBe('false');
  });

  it('opens the tune tray and saves switch and collection tuning live', async () => {
    discover.collections = [{ id: 'c1', name: 'Work', bookCount: 4 }];
    await render();

    const tune = host().querySelector(
      'button[aria-controls="discover-tune-panel"]',
    ) as HTMLButtonElement;
    tune.click();
    fixture!.detectChanges();

    expect(tune.getAttribute('aria-expanded')).toBe('true');
    expect(host().querySelector('#discover-tune-panel')).toBeTruthy();
    expect(text()).toContain('Around my library');
    expect(text()).toContain('Fresh start');
    expect(checkbox('Use my highlights and Brain topics').checked).toBe(true);

    checkbox('Use my highlights and Brain topics').click();
    await settle();

    expect(discover.updatePreferences).toHaveBeenCalledWith({ useNotes: false });
    expect(discover.get).toHaveBeenCalledTimes(2);
    expect(checkbox('Use my highlights and Brain topics').checked).toBe(false);

    const work = button(host(), 'Work');
    expect(work.getAttribute('aria-pressed')).toBe('false');
    work.click();
    await settle();

    expect(discover.updatePreferences).toHaveBeenLastCalledWith({
      excludedCollectionIds: ['c1'],
    });
    expect(button(host(), 'Work').getAttribute('aria-pressed')).toBe('true');
  });

  it('marks Tune open, shows the calm footer status and closes on Escape back to Tune', async () => {
    await render();
    const tune = host().querySelector(
      'button[aria-controls="discover-tune-panel"]',
    ) as HTMLButtonElement;
    expect(tune.classList.contains('discover__tune--open')).toBe(false);

    tune.click();
    fixture!.detectChanges();

    expect(tune.classList.contains('discover__tune--open')).toBe(true);
    const panel = host().querySelector('#discover-tune-panel') as HTMLElement;
    expect(panel.querySelector('.tune__foot .tune__status')?.textContent?.trim()).toBe(
      'Changes apply live',
    );
    expect(button(panel, 'Reset to defaults')).toBeTruthy();

    const inside = panel.querySelector('input[type="checkbox"]') as HTMLInputElement;
    inside.focus();
    inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture!.detectChanges();

    expect(host().querySelector('#discover-tune-panel')).toBeNull();
    expect(tune.classList.contains('discover__tune--open')).toBe(false);
    expect(tune.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(tune);
  });

  it('shows the dismissed count in the tune footer', async () => {
    discover.preferences = prefs({ dismissedCount: 3 });
    await render();
    (
      host().querySelector('button[aria-controls="discover-tune-panel"]') as HTMLButtonElement
    ).click();
    fixture!.detectChanges();

    expect(
      host().querySelector('.tune__foot .tune__status')?.textContent?.trim(),
    ).toBe('3 dismissed');
  });

  it('switches to Fresh start and disables note signals', async () => {
    await render();
    (
      host().querySelector('button[aria-controls="discover-tune-panel"]') as HTMLButtonElement
    ).click();
    fixture!.detectChanges();

    button(host(), 'Fresh start').click();
    await settle();

    expect(discover.updatePreferences).toHaveBeenCalledWith({ useLibrary: false });
    expect(checkbox('Use my highlights and Brain topics').disabled).toBe(true);
    expect(text()).toContain('Fresh start · exploring outside your shelves');
  });

  it('saves an instant pick to To read with its why and recommender', async () => {
    discover.spotlight = pick({
      key: 'instant',
      title: 'The Left Hand of Darkness',
      author: 'Ursula K. Le Guin',
      isbn: '9780441478125',
      publishedDate: '1969',
      why: 'A cold, generous classic.',
      recommendedBy: 'Your highlight in The Dispossessed',
      isInstantDownload: true,
      providerId: 'standard',
      externalId: 'ext-1',
    });
    discover.table = [];
    readingList.seed = [listEntry({ id: 'existing', nextPosition: 0 })];
    await render();

    const spotlight = host().querySelector('.spotlight')!;
    expect(spotlight.querySelector('.discover__free')?.textContent?.trim()).toBe('Free');
    expect(spotlight.querySelector('.nostos-badge')).toBeNull();
    button(spotlight, 'Save to To read').click();
    await settle();

    expect(readingList.add).toHaveBeenCalledWith({
      title: 'The Left Hand of Darkness',
      author: 'Ursula K. Le Guin',
      isbn: '9780441478125',
      publishedDate: '1969',
      why: 'A cold, generous classic.',
      recommendedBy: 'Your highlight in The Dispossessed',
      readNext: true,
    });
    expect(anchor(host().querySelector('.spotlight')!, 'In Next up').getAttribute('href')).toBe(
      '/library/to-read',
    );
    expect(host().querySelector('.discover__to-read-count')?.textContent?.trim()).toBe('2');

    const [message, action] = toast.success.mock.calls.at(-1) as [
      string,
      { label: string; run: () => void },
    ];
    expect(message).toContain('The Left Hand of Darkness');
    expect(action.label).toBe('View To read');
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    action.run();
    expect(navigate).toHaveBeenCalledWith('/library/to-read');
  });

  it('saves an editorial pick for Someday and then moves it to Next up', async () => {
    discover.spotlight = pick({
      key: 'editorial',
      title: 'Stoner',
      author: 'John Williams',
      why: 'A quiet life, closely told.',
      recommendedBy: 'A friend',
    });
    discover.table = [];
    readingList.seed = [listEntry({ id: 'existing', nextPosition: 0 })];
    await render();

    const spotlight = host().querySelector('.spotlight')!;
    expect(button(spotlight, 'Save to Next up')).toBeTruthy();
    button(spotlight, 'Save to Someday').click();
    await settle();

    expect(readingList.add).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Stoner',
        why: 'A quiet life, closely told.',
        recommendedBy: 'A friend',
        readNext: false,
      }),
    );
    button(host().querySelector('.spotlight')!, 'Move to Next up').click();
    await settle();

    expect(readingList.setNext).toHaveBeenCalledWith(['entry-1', 'existing']);
    expect(anchor(host().querySelector('.spotlight')!, 'In Next up').getAttribute('href')).toBe(
      '/library/to-read',
    );
  });

  it('opens an owned pick in the library', async () => {
    discover.spotlight = pick({
      key: 'owned',
      title: 'Middlemarch',
      ownedBookId: 'book-9',
    });
    discover.table = [];
    await render();

    const link = anchor(host().querySelector('.spotlight')!, 'Open in library');
    expect(link.getAttribute('href')).toBe('/library/book-9');
    expect(text()).not.toContain('Get now');
  });

  it('starts an instant download and shows it as queued', async () => {
    discover.spotlight = pick({
      key: 'instant',
      title: 'The Left Hand of Darkness',
      isInstantDownload: true,
      providerId: 'standard',
      externalId: 'ext-1',
    });
    discover.table = [];
    await render();

    button(host().querySelector('.spotlight')!, 'Get now').click();
    await settle();

    expect(providers.acquire).toHaveBeenCalledWith('standard', {
      externalId: 'ext-1',
      includeCover: true,
    });
    expect(imports.ensureConnected).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('downloading'));
    const queued = button(host().querySelector('.spotlight')!, 'Downloading…');
    expect(queued.disabled).toBe(true);
  });

  it('shows Open in library when an instant download is already done', async () => {
    discover.spotlight = pick({
      key: 'instant',
      title: 'The Left Hand of Darkness',
      isInstantDownload: true,
      providerId: 'standard',
      externalId: 'ext-1',
    });
    discover.table = [];
    providers.acquire.mockReturnValueOnce(
      of(acquisition({ state: 'succeeded', bookId: 'book-7' })),
    );
    await render();

    button(host().querySelector('.spotlight')!, 'Get now').click();
    await settle();

    expect(
      anchor(host().querySelector('.spotlight')!, 'Open in library').getAttribute('href'),
    ).toBe('/library/book-7');
  });

  it('dismisses the spotlight pick and brings the next pick forward', async () => {
    discover.spotlight = pick({ key: 'spot', title: 'Piranesi' });
    discover.table = [pick({ key: 't1', title: 'The Dispossessed' })];
    await render();

    (host().querySelector('.spotlight__dismiss') as HTMLButtonElement).click();
    await settle();

    expect(discover.dismiss).toHaveBeenCalledWith('spot');
    expect(host().querySelector('.spotlight__title')?.textContent?.trim()).toBe(
      'The Dispossessed',
    );
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Piranesi'));
  });

  it('moves a Someday shelf book to Next up and opens a library shelf book', async () => {
    discover.waitingOnShelves = [
      shelfItem({
        kind: 'reading-list',
        title: 'Stoner',
        author: 'John Williams',
        why: 'A quiet life, closely told.',
        originLabel: 'Someday',
        readingListEntryId: 'shelf-entry',
        coverUrl: '/api/books/book-1/cover',
        coverVersion: 'v2',
      }),
      shelfItem({
        kind: 'library',
        title: 'Walden',
        author: 'Henry David Thoreau',
        why: 'Unread on your shelf.',
        originLabel: 'Unread',
        bookId: 'book-2',
      }),
    ];
    readingList.seed = [listEntry({ id: 'existing', nextPosition: 0 })];
    await render();

    const shelves = host().querySelector(
      'section[aria-labelledby="discover-shelves-heading"]',
    ) as HTMLElement;
    expect(shelves.querySelector('h2')?.textContent?.trim()).toBe('Already waiting for you');
    const cards = Array.from(shelves.querySelectorAll('.shelf-card'));
    expect(cards.length).toBe(2);
    expect(cards[0].querySelector('.shelf-card__origin')?.textContent?.trim()).toBe('Someday');
    expect(cards[0].querySelector('nostos-book-cover img')?.getAttribute('src')).toBe(
      '/api/books/book-1/cover/thumbnail?width=160&v=v2',
    );
    expect(
      button(cards[0], 'Move to Next up').classList.contains('nostos-button--secondary'),
    ).toBe(true);
    const openBook = anchor(cards[1], 'Open book');
    expect(openBook.classList.contains('nostos-button--secondary')).toBe(true);
    expect(openBook.classList.contains('nostos-button--sm')).toBe(true);
    expect(openBook.classList.contains('nostos-button--ghost')).toBe(false);
    expect(openBook.getAttribute('href')).toBe('/library/book-2');

    button(cards[0], 'Move to Next up').click();
    await settle();

    expect(readingList.setNext).toHaveBeenCalledWith(['shelf-entry', 'existing']);
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Stoner'));
    expect(host().querySelectorAll('.shelf-card').length).toBe(1);
  });

  it('hides waiting shelves when resurfacing is off', async () => {
    discover.preferences = prefs({ includeShelves: false });
    discover.waitingOnShelves = [
      shelfItem({ kind: 'library', title: 'Walden', bookId: 'book-2' }),
    ];
    await render();

    expect(host().querySelector('.shelf-grid')).toBeNull();
  });

  it('resets tuning preferences to defaults', async () => {
    discover.preferences = prefs({ instantOnly: true, excludedCollectionIds: ['c1'] });
    discover.collections = [{ id: 'c1', name: 'Work', bookCount: 4 }];
    await render();

    (
      host().querySelector('button[aria-controls="discover-tune-panel"]') as HTMLButtonElement
    ).click();
    fixture!.detectChanges();
    expect(host().querySelector('.discover__tune-count')?.textContent?.trim()).toBe('2');

    button(host(), 'Reset to defaults').click();
    await settle();

    expect(discover.reset).toHaveBeenCalledTimes(1);
    expect(discover.get).toHaveBeenCalledTimes(2);
    expect(host().querySelector('.discover__tune-count')).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Preferences reset to defaults');
  });

  it('shows the shared loading indicator while the first picks load', async () => {
    const pending = new Subject<DiscoverResponse>();
    discover.get.mockReturnValueOnce(pending.asObservable());
    fixture = TestBed.createComponent(DiscoverComponent);
    fixture.detectChanges();

    expect(host().querySelector('nostos-loading-indicator')).toBeTruthy();
    expect(text()).toContain('Setting the reading table…');

    pending.next(response());
    pending.complete();
    await settle();

    expect(host().querySelector('.spotlight')).toBeTruthy();
  });

  it('shows the canonical error state and retries', async () => {
    discover.get.mockReturnValueOnce(throwError(() => new Error('offline')));
    await render();

    expect(text()).toContain('Could not load discovery picks.');
    expect(text()).toContain('Check your connection and try again.');
    const state = host().querySelector('nostos-empty-state') as HTMLElement;
    expect(state.getAttribute('role')).toBe('alert');

    button(state, 'Try again').click();
    await settle();

    expect(discover.get).toHaveBeenCalledTimes(2);
    expect(host().querySelector('.spotlight')).toBeTruthy();
  });

  it('shows the empty state with Reset preferences when no picks match', async () => {
    discover.spotlight = null;
    discover.table = [];
    discover.waitingOnShelves = [];
    await render();

    expect(text()).toContain('No picks match these filters right now.');
    expect(text()).toContain(
      'Try loosening your tuning preferences or resetting dismissed picks.',
    );
    button(host(), 'Reset preferences').click();
    await settle();

    expect(discover.reset).toHaveBeenCalledTimes(1);
  });

  it('shows the fresh-start subtitle when the server falls back without library signals', async () => {
    discover.get.mockReturnValueOnce(
      of(
        response({
          preferences: prefs({ useLibrary: true }),
          libraryBookCount: 0,
          usingLibrarySignals: false,
        }),
      ),
    );
    await render();

    expect(text()).toContain('Fresh start · exploring outside your shelves');
    expect(text()).not.toContain('Tuned around your library');
  });

  it('keeps pick metadata on one clean line without Editorial shelf or redundant Ebook labels', async () => {
    discover.spotlight = pick({
      key: 'provider:standard:buddenbrooks',
      title: 'Buddenbrooks',
      author: 'Thomas Mann',
      lengthLabel: null,
      formatLabel: 'Ebook',
      mediaKind: 'ebook',
      sourceLabel: 'Standard Ebooks',
      why: '',
      isInstantDownload: true,
      providerId: 'standard',
      externalId: 'buddenbrooks',
    });
    discover.table = [
      pick({
        key: 'editorial:stranger',
        title: 'The Stranger',
        author: 'Albert Camus',
        lengthLabel: '~3h · 123 pages',
        formatLabel: 'Ebook',
        mediaKind: 'ebook',
        sourceLabel: 'Editorial shelf',
      }),
      pick({
        key: 'provider:librivox:meditations',
        title: 'Meditations',
        author: 'Marcus Aurelius',
        lengthLabel: '~5h',
        formatLabel: 'Audiobook',
        mediaKind: 'audiobook',
        sourceLabel: 'LibriVox',
        isInstantDownload: true,
        providerId: 'librivox',
        externalId: 'meditations',
      }),
    ];
    await render();

    const spotlight = host().querySelector('.spotlight')!;
    expect(spotlight.querySelector('.spotlight__meta')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Free · Standard Ebooks',
    );
    expect(spotlight.querySelector('.spotlight__why')).toBeNull();

    const cards = Array.from(host().querySelectorAll('.table-card'));
    expect(cards[0].querySelector('.table-card__meta')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      '~3h · 123 pages',
    );
    expect(cards[0].textContent).not.toContain('Editorial shelf');
    expect(cards[0].textContent).not.toContain('Ebook');

    expect(cards[1].querySelector('.table-card__meta')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      '~5h · Free audiobook · LibriVox',
    );
  });
});
