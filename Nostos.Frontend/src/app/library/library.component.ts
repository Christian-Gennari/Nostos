import {
  AfterViewInit,
  Component,
  DestroyRef,
  inject,
  OnInit,
  OnDestroy,
  signal,
  computed,
  ChangeDetectionStrategy,
  ElementRef,
  afterNextRender,
  effect,
  untracked,
  ViewChild,
} from '@angular/core';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { PHONE_QUERY, isPhoneViewport } from '../ui/breakpoints';
import { lockScrollWhile } from '../ui/scroll-lock/scroll-lock.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationStart, Router } from '@angular/router';
import { BooksService, type BookListOptions } from '../core/services/books.service';
import { CollectionsService } from '../core/services/collections.service';
import { Collection } from '../core/dtos/collection.dtos';
import { DOCUMENT } from '@angular/common';
import { AddBookModal } from '../add-book-modal/add-book-modal.component';
import { ConfirmModal } from '../ui/confirm-modal/confirm-modal.component';
import { DropdownOption } from '../ui/dropdown/dropdown.component';
import { DrawerFocusDirective } from '../core/directives/drawer-focus.directive';
import { SidebarCollections } from './sidebar-collections/sidebar-collections.component';
import { Book, EditionSummaryDto, PaginatedResponse } from '../core/dtos/book.dtos';
import { forkJoin, Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';
import { EBOOK_CATEGORY_LABEL_PLURAL, formatOf } from '../core/book-format';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { PagingStatusComponent } from '../ui/paging-status/paging-status.component';
import { BookSort } from '../core/dtos/book.enums';
import { ImportActivity } from '../core/dtos/import.dtos';
import { LibraryFilterService } from './library-filter.service';
import { LibraryListCacheService } from './library-list-cache.service';
import { LibraryPreferencesService } from '../core/services/library-preferences.service';
import { ImportService } from '../core/services/import.service';
import { LibraryChangesService } from '../core/services/library-changes.service';
import { FinishEditionsService } from '../core/services/finish-editions.service';
import {
  finishTargetIds,
  markEditionsFinished,
  mergeFinishedUpdates,
} from '../core/finish-editions';
import { ToastService } from '../core/services/toast.service';
import { ViewToggleOption } from '../ui/view-toggle/view-toggle.component';
import { bookDeleteCopy, bookDeletedToast } from '../core/book-delete-copy';
import { READING_STATUS_LABEL } from '../core/reading-status';
import { DeploymentCapabilitiesService } from '../core/services/deployment-capabilities.service';
import { ExternalMediaService } from '../core/services/external-media.service';
import { LibraryToolbar } from './library-toolbar/library-toolbar.component';
import { LibraryBookGrid } from './library-book-grid/library-book-grid.component';
import { LibraryBookList } from './library-book-list/library-book-list.component';
import { LibrarySelectionBar } from './library-selection-bar/library-selection-bar.component';
import { LibraryCoverPrefetcher } from './library-cover-prefetch';
import { libraryBookLink } from './library-book-link';
import {
  LibrarySelectionController,
  type LibrarySelectionPort,
} from './library-selection.controller';

function statusFilterLabel(value: string | null | undefined): string | null {
  switch ((value ?? '').toLowerCase()) {
    case 'notstarted':
      return READING_STATUS_LABEL.notstarted;
    case 'reading':
      return READING_STATUS_LABEL.reading;
    case 'favorites':
      return 'Favourites';
    case 'finished':
      return READING_STATUS_LABEL.finished;
    case 'unsorted':
      return 'Unsorted';
    default:
      return null;
  }
}

function formatFilterLabel(value: string | null | undefined): string | null {
  switch ((value ?? '').toLowerCase()) {
    case 'audiobook':
    case 'audio':
      return 'Audiobooks';
    case 'ebook':
    case 'epub':
      return EBOOK_CATEGORY_LABEL_PLURAL;
    case 'pdf':
      return 'PDFs';
    case 'physical':
      return 'Physical';
    default:
      return null;
  }
}

/**
 * Results cross-fade: the out-phase is the one duration TypeScript must honour
 * (it gates when the new page may be committed), so it lives here and must stay
 * equal to — never longer than — `--library-swap-out` in library.component.css,
 * or the DOM would swap while the old results are still moving.
 * The in-phase (300ms desktop / 260ms mobile, `--library-swap-in`) needs no TS
 * scheduler: it is purely the CSS release of `.is-swapping` once the commit lands.
 */
const SWAP_OUT_MS = 200;

/** The largest page GET /api/books serves (LibraryReadService clamps to it). */
const MAX_SERVER_PAGE_SIZE = 100;

/**
 * A card's own favourite, finished and rating taps patch the list and ask for the
 * sidebar counts themselves, so their change announcement is not a reason to re-read.
 */
const HANDLED = { handledLocally: true } as const;

/** True when the OS asks for reduced motion; the swap then commits instantly. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  );
}

/**
 * The Library page: one shelf, read a page at a time, in two views.
 *
 * It owns the QUERY (filters, sort, search, paging), the list cache that makes
 * Back instant, and the import feed's patches. Everything a person sees is drawn
 * by a focused child that takes signal inputs and reports intents:
 *
 *   app-library-toolbar      heading, search, sort, view, Select, Add book, chips
 *   app-library-book-list    the rows            (list view)
 *   app-library-book-grid    the covers          (grid view)
 *   app-library-selection-bar  the Select-mode bar and its collection menu
 *   app-library-empty-state  what the shelf says when it has nothing to show
 *   app-library-item-failure an import that failed, on the item it belongs to
 *
 * Two units that used to live in this class are now their own files and are
 * exercised on their own: `LibrarySelectionController` (tick, drag, batch writes
 * and the undo toast) and `LibraryCoverPrefetcher` (hover-intent hero art). The
 * work-format badge's mapping is `library-work-format.ts`.
 */
@Component({
  selector: 'app-library',
  standalone: true,
  imports: [
    LoadingIndicatorComponent,
    AddBookModal,
    ConfirmModal,
    DrawerFocusDirective,
    SidebarCollections,
    EmptyStateComponent,
    PagingStatusComponent,
    LibraryToolbar,
    LibraryBookList,
    LibraryBookGrid,
    LibrarySelectionBar,
  ],
  templateUrl: './library.component.html',
  styleUrls: ['./library.component.css'],
  providers: [LibraryCoverPrefetcher],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Library implements OnInit, AfterViewInit, OnDestroy {
  readonly sortOptions = [
    { value: BookSort.LastRead, label: 'Last read' },
    { value: BookSort.RecentlyFinished, label: 'Recently finished' },
    { value: BookSort.Recent, label: 'Recently added' },
    { value: BookSort.Title, label: 'Title (A-Z)' },
    { value: BookSort.Rating, label: 'Highest rated' },
  ] satisfies readonly DropdownOption[];
  private booksService = inject(BooksService);
  private collectionsService = inject(CollectionsService);
  private preferences = inject(LibraryPreferencesService);
  private toast = inject(ToastService);
  private readonly document = inject(DOCUMENT);
  readonly filters = inject(LibraryFilterService);
  /** The background-import feed. Owned by the service, not by this list. */
  readonly imports = inject(ImportService);
  private readonly libraryChanges = inject(LibraryChangesService);
  private readonly capabilities = inject(DeploymentCapabilitiesService);
  private readonly externalMedia = inject(ExternalMediaService);
  private readonly listCache = inject(LibraryListCacheService);
  private readonly finishEditions = inject(FinishEditionsService);
  private readonly destroyRef = inject(DestroyRef);

  // Enums for Template Access
  BookSort = BookSort;

  loading = signal(true);
  loadingMore = signal(false);

  /**
   * The last page-one read failed. The results stage then says so in place of
   * the list, so a failed read is never mistaken for an empty library.
   */
  loadFailed = signal(false);

  /** The last load-more read failed; the list end offers a retry instead of scrolling on. */
  loadMoreFailed = signal(false);

  /** True while the existing results dim out before the new page is swapped in. */
  swapping = signal(false);

  private requestSeq = 0;
  private swapStartedAt = 0;

  /** The importing book rows as of the last time the page was re-read for them. */
  private lastInFlightBookIds: string[] | null = null;

  /** A finished import whose visibility the next committed page decides. */
  private pendingReadyNotice: { id: string; title: string } | null = null;

  /**
   * True once the results have scrolled under the sticky toolbar. Gates the
   * toolbar's backdrop blur: at the top the backdrop is the uniform page ground,
   * so the blur is invisible but cost a backdrop pass on every typing frame.
   */
  readonly scrolled = signal(false);

  // Pagination State
  currentPage = signal(1);
  pageSize = this.preferences.pageSize;
  totalItems = signal(0);

  // Data
  rawBooks = signal<Book[]>([]);
  collections = signal<Collection[]>([]);

  @ViewChild(SidebarCollections) private sidebar?: SidebarCollections;
  @ViewChild('resultsScroller') private resultsScroller?: ElementRef<HTMLElement>;

  /**
   * Where the reader was when a navigation away began. Read then, not on the way
   * out: by the time this page is destroyed its element is detached and reports 0.
   */
  private scrollTopOnLeaving = 0;

  /** This mount put a kept list back, so the import feed need not be re-read. */
  private restored = false;

  /** A kept list has not been re-read yet. See `refreshInPlace`. */
  private revalidationOwed = false;

  viewMode = this.preferences.viewMode;
  /**
   * The view toggle's options. Icons are Nostos glyph names; the labels are the
   * ONLY names the icon-only control has, so they are asserted in the spec.
   *
   * Both glyphs render in the control's one shared 18px box. The grid glyph
   * carried a 20px optical size (PR #430) to match the Brain's `map-trifold` ink
   * extent, and it was reverted on review: at the shared box its ink already
   * matches the map glyph's, and the extra size only read as weight beside the
   * list glyph. `ViewToggleComponent` keeps the measured rationale; the whole
   * control is identical to the Brain's again, which the e2e parity gate asserts.
   */
  readonly viewToggleOptions = [
    { value: 'list', icon: 'list-bullets', label: 'List view' },
    { value: 'grid', icon: 'squares-four', label: 'Grid view' },
  ] satisfies readonly ViewToggleOption[];
  readonly sidebarExpanded = this.preferences.sidebarExpanded;
  showAddModal = signal(false);
  /** Latched on first open so the deferred Add Book sheet loads on first use,
      not on page load, yet stays mounted to close after its first open. */
  readonly addBookChunkRequested = signal(false);

  toggleSidebar(): void {
    this.preferences.setSidebarExpanded(!this.sidebarExpanded());
  }

  /**
   * Takes a plain string because `nostos-view-toggle` renders whatever options a
   * surface hands it and is deliberately not generic; the union is enforced by the
   * preferences service, which is the single validator for a persisted value.
   */
  setViewMode(mode: string): void {
    this.preferences.setViewMode(mode as 'list' | 'grid');
  }

  // Search & Sort State
  searchQuery = signal('');

  activeSort = signal<BookSort>(this.preferences.sort());

  private searchSubject = new Subject<string>();

  // Modal edit & delete system
  showEditModal = signal(false);
  editTarget = signal<Book | null>(null);
  deleteTarget = signal<Book | null>(null);
  deletingBook = signal(false);

  /** True when the book being deleted is linked from an external media folder. */
  deleteTargetLinked = signal(false);
  private deleteLookup?: Subscription;

  /** The delete confirmation's words, shared with Book detail. */
  deleteCopy = computed(() => bookDeleteCopy(this.deleteTarget()?.title, this.deleteTargetLinked()));

  books = computed(() => this.rawBooks());

  hasMoreBooks = computed(() => {
    return this.rawBooks().length < this.totalItems();
  });

  activeFilterChips = computed(() => {
    const chips: { key: string; label: string }[] = [];
    const status = statusFilterLabel(this.filters.status());
    if (status) chips.push({ key: 'status', label: status });
    const format = formatFilterLabel(this.filters.format());
    if (format) chips.push({ key: 'format', label: format });
    const collectionId = this.filters.collectionId();
    if (collectionId) {
      const name = this.collections().find((c) => c.id === collectionId)?.name ?? 'Collection';
      chips.push({ key: 'collection', label: name });
    }
    const search = this.searchQuery().trim();
    if (search) chips.push({ key: 'search', label: `"${search}"` });
    return chips;
  });

  /**
   * The shelf on screen, named beside the phone's drawer opener: the active
   * reading state, format and collection (search is not a shelf), or "All
   * Books" when none is set.
   */
  scopeLabel = computed(
    () =>
      this.activeFilterChips()
        .filter((chip) => chip.key !== 'search')
        .map((chip) => chip.label)
        .join(' · ') || 'All books',
  );

  clearChip(key: string): void {
    switch (key) {
      case 'status':
        this.filters.status.set('all');
        break;
      case 'format':
        this.filters.format.set('all');
        break;
      case 'collection':
        this.filters.collectionId.set(null);
        break;
      case 'search':
        this.searchQuery.set('');
        this.refreshBooks();
        break;
    }
  }

  private readonly route = inject(ActivatedRoute);
  private incomingSearch = '';
  private constructed = false;
  private readonly router = inject(Router);

  /** Hero art, warmed on hover so the detail page's band paints at once. */
  private readonly coverPrefetch = inject(LibraryCoverPrefetcher);

  /**
   * True for a beat after the last scroll event, while the shelf carries
   * `.is-scrolling`. The wheel moves cards under a still pointer, so Chrome
   * re-evaluates `:hover` on every card that crosses it; without this every
   * crossing started a lift/fade transition and invalidated the card's style
   * (measured 7400 -> 4710 style-recalc elements and 900 -> 240ms
   * UpdateLayoutTree over one scroll pass). Hover styles still apply at once;
   * only the transition is skipped while the content is moving.
   */
  private scrolling = false;
  private scrollTimer: ReturnType<typeof setTimeout> | null = null;
  private detachScrollListeners: (() => void) | null = null;

  /**
   * What the selection controller needs from this page. The controller owns the
   * ticked set and the batch writes; the list, the counts and the cache stay here.
   */
  private readonly selectionPort: LibrarySelectionPort = {
    books: () => this.rawBooks(),
    collections: () => this.collections(),
    activeCollectionId: () => this.filters.collectionId(),
    unsortedActive: () => this.filters.status() === 'unsorted',
    supportsExternalMedia: () => this.capabilities.supportsExternalMediaLibraries(),
    updateBooks: (update) => this.rawBooks.update(update),
    updateTotal: (update) => this.totalItems.update(update),
    syncToggledBook: (book, refreshCounts) => this.syncToggledBook(book, refreshCounts),
    refreshStatusCounts: () => this.refreshStatusCounts(),
    refreshCollectionCounts: () => this.sidebar?.loadCounts(),
    refreshAfterMembershipChange: () => this.refreshBooks(true, false),
  };

  /** Select mode: what is ticked, and the writes the bar performs. */
  private readonly selection = new LibrarySelectionController(
    this.booksService,
    this.toast,
    this.selectionPort,
  );
  readonly selecting = this.selection.selecting;
  readonly selected = this.selection.selected;
  readonly selectedBooks = this.selection.selectedBooks;
  readonly collectionChoices = this.selection.collectionChoices;
  readonly bulkDeleteOpen = this.selection.bulkDeleteOpen;
  readonly bulkDeleting = this.selection.bulkDeleting;
  readonly bulkDeleteHeading = this.selection.bulkDeleteHeading;
  readonly bulkDeleteDescription = this.selection.bulkDeleteDescription;

  constructor() {
    // The phone drawer owns the screen while open.
    lockScrollWhile(() => this.sidebarExpanded(), PHONE_QUERY);
    // "Add a book" from anywhere (the command palette) lands here as
    // ?add=book. Open the dialog, then drop the parameter so a reload or Back
    // does not open it again.
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      // "Show all books" in the command palette lands here as ?q=words: the
      // words become the search over the whole library, then the parameter goes.
      const incoming = params.get('q')?.trim();
      if (incoming) {
        this.incomingSearch = incoming;
        this.filters.clearAll();
        this.searchQuery.set(incoming);
        if (this.constructed) this.refreshBooks();
        this.router.navigate([], {
          relativeTo: this.route,
          queryParams: { q: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });
        return;
      }
      const add = params.get('add');
      if (add !== 'book') return;
      this.openAddModal();
      this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { add: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    });

    // Phones scroll the document itself. Reserve the styled scrollbar gutter for
    // as long as the library is mounted so a filter that returns a short or empty
    // result set cannot make the whole page jump sideways by 8px.
    this.document.body?.classList.add('nostos-library');

    // Passive scroll listeners (desktop scroller and phone body) mark the
    // results column while the list is moving; see `scrolling`.
    afterNextRender(() => {
      const scroller = this.resultsScroller?.nativeElement;
      const body = this.document.body;
      const onScroll = () => {
        if (!scroller) return;
        this.coverPrefetch.cancel();
        if (!this.scrolling) {
          this.scrolling = true;
          scroller.classList.add('is-scrolling');
        }
        if (this.scrollTimer !== null) clearTimeout(this.scrollTimer);
        this.scrollTimer = setTimeout(() => this.endScrolling(), 120);
      };
      scroller?.addEventListener('scroll', onScroll, { passive: true });
      body?.addEventListener('scroll', onScroll, { passive: true });
      this.detachScrollListeners = () => {
        scroller?.removeEventListener('scroll', onScroll);
        body?.removeEventListener('scroll', onScroll);
      };
    });

    // An import that finishes while the user is looking at the library is patched
    // into the list in place — the one book the server named, not a refetch. The
    // rest of the list did not change, and re-requesting it would re-order and
    // re-render the page under the reader's hands.
    this.imports.bookPatched.pipe(takeUntilDestroyed()).subscribe((book) => this.onImportPatched(book));

    // A change made somewhere else — Ask Nostos, another tab — is re-read
    // quietly and in place: the same pages, no reset to the top, no swap.
    this.libraryChanges
      .watch()
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.loadCollections();
        this.refreshInPlace();
      });

    // Returning from the Studio or the Second Brain rebuilds this component with
    // no results in hand. The user has already seen the library in this session,
    // so cross-fade the results in instead of flashing a placeholder again.
    if (this.preferences.hasLoadedBooks()) this.loading.set(false);

    // Coming Back: the list as it was left, on the same card, at once.
    this.restored = this.incomingSearch ? false : this.restoreList();
    let firstLoad = true;

    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.scrollTopOnLeaving = this.scrollSurface()?.scrollTop ?? 0;
      }
    });

    // Search Subscription
    this.searchSubject
      .pipe(debounceTime(300), distinctUntilChanged(), takeUntilDestroyed())
      .subscribe((term) => {
        this.searchQuery.set(term);
        this.refreshBooks();
      });

    // Filter-driven load: exactly one refresh per filter change.
    effect(() => {
      this.filters.status();
      this.filters.format();
      this.filters.collectionId();
      untracked(() => {
        // What was ticked belongs to the list that was on screen.
        if (this.selected().size) this.selected.set(new Set());
        // A kept list is already on screen: it is checked quietly, not replaced.
        if (firstLoad && this.restored) this.refreshInPlace();
        else this.refreshBooks();
        firstLoad = false;
        this.constructed = true;
      });
    });

    // An import changes what the library should contain, and the page in hand was
    // fetched before that change: a book that did not exist when the query ran cannot
    // be in its results, however the server orders them. So the page is re-read when
    // the set of IMPORTING BOOK ROWS changes — and only when that change is one the
    // page cannot already satisfy:
    //
    //   - a row appears  → re-read only if the book is not already rendered (starting
    //     an import from the modal needs this; arriving on a page that already shows
    //     the book does not);
    //   - an import ends → always re-read, because the book stops being sorted first
    //     and belongs wherever the current sort puts it.
    //
    // Nothing else re-reads: a job that has no row yet cannot be in a list, and
    // percentages move several times a second.
    effect(() => {
      const current = this.imports.inFlightBookIds();

      const previous = this.lastInFlightBookIds;
      if (previous === null) {
        this.lastInFlightBookIds = current;
        return;
      }

      const appeared = current.filter((id) => !previous.includes(id));
      const ended = previous.filter((id) => !current.includes(id));
      if (!appeared.length && !ended.length) return;

      this.lastInFlightBookIds = current;

      untracked(() => {
        const onPage = new Set(this.rawBooks().map((book) => book.id));
        const missing = appeared.some((id) => !onPage.has(id));

        if (ended.length || missing) this.refreshBooks();
      });
    });
  }

  ngOnInit(): void {
    this.loadCollections();
    // Only opens a stream if something is actually in flight; the service re-reads
    // /api/imports/active to decide. A kept list spares that read when the last
    // answer was idle: its own re-read shows any import that began since.
    if (this.restored) this.imports.ensureConnectedUnlessIdle();
    else this.imports.ensureConnected();
  }

  ngAfterViewInit(): void {
    // Both scroll surfaces exist for the life of the page; the phone scrolls
    // `body`, everything wider scrolls `resultsScroller`.
    this.resultsScroller?.nativeElement.addEventListener('scroll', this.onLibraryScroll, {
      passive: true,
    });
    this.document.body?.addEventListener('scroll', this.onLibraryScroll, { passive: true });
    this.onLibraryScroll();
  }

  private readonly onLibraryScroll = (): void => {
    const scrolled =
      (this.resultsScroller?.nativeElement.scrollTop ?? 0) > 0 ||
      (this.document.body?.scrollTop ?? 0) > 0 ||
      (this.document.documentElement?.scrollTop ?? 0) > 0;
    if (scrolled !== this.scrolled()) this.scrolled.set(scrolled);
  };

  ngOnDestroy(): void {
    this.resultsScroller?.nativeElement.removeEventListener('scroll', this.onLibraryScroll);
    this.document.body?.removeEventListener('scroll', this.onLibraryScroll);
    this.deleteLookup?.unsubscribe();
    this.detachScrollListeners?.();
    this.detachScrollListeners = null;
    this.endScrolling();
    this.coverPrefetch.destroy();
    this.document.body?.classList.remove('nostos-library');
    this.keepList();
  }

  private endScrolling(): void {
    if (this.scrollTimer !== null) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
    }
    if (!this.scrolling) return;
    this.scrolling = false;
    this.resultsScroller?.nativeElement.classList.remove('is-scrolling');
  }

  /** Puts the list left earlier back on screen, if it answers the same query. */
  private restoreList(): boolean {
    const kept = this.listCache.restore();
    if (!kept || kept.key !== this.listKey(kept.search)) return false;

    this.searchQuery.set(kept.search);
    this.rawBooks.set(kept.books);
    this.totalItems.set(kept.total);
    this.currentPage.set(kept.page);
    this.collections.set(kept.collections);
    this.loading.set(false);
    this.revalidationOwed = true;
    afterNextRender(() => {
      const surface = this.scrollSurface();
      if (surface) surface.scrollTop = kept.scrollTop;
    });
    return true;
  }

  /** Hands the list to the cache, for a Back that may come later. */
  private keepList(): void {
    // Mid-swap or mid-failure the list on screen is not the answer to the query.
    const settled = !this.loading() && !this.swapping() && !this.loadFailed();
    this.listCache.save(
      settled
        ? {
            key: this.listKey(this.searchQuery()),
            search: this.searchQuery(),
            books: this.rawBooks(),
            total: this.totalItems(),
            // A page still on its way counts as not loaded: the page counter has
            // moved on already, and keeping it would skip that page for good.
            page: this.currentPage() - (this.loadingMore() ? 1 : 0),
            collections: this.collections(),
            scrollTop: this.scrollTopOnLeaving,
          }
        : null,
    );
  }

  /** What a list answers: filters, sort, page size, grouping and the given search. */
  private listKey(search: string): string {
    return JSON.stringify({ ...this.listQuery(1), search });
  }

  /**
   * What scrolls the results. `withInMemoryScrolling` cannot put this back: it only
   * knows the window, and neither surface here is the window. Phones scroll `body`
   * (its `overflow-x` makes it a scroller of its own, so `window.scrollY` stays 0),
   * everything wider the results column.
   */
  private scrollSurface(): Element | null | undefined {
    return isPhoneViewport() ? this.document.body : this.resultsScroller?.nativeElement;
  }

  refreshBooks(reset = true, showWaiting = true): void {
    if (reset) {
      this.currentPage.set(1);
      if (this.loadFailed()) {
        // Leaving the error state: the stage waits, empty, for the new page
        // rather than flashing the stale list or an empty-library message.
        this.loadFailed.set(false);
        this.loading.set(true);
      } else if (!this.preferences.hasLoadedBooks()) {
        // Genuine first paint: the results region stays empty until the page
        // lands. Nothing is scheduled here — the results resolve in as they
        // arrive, so the arrival needs no timer.
        if (showWaiting) this.loading.set(true);
      } else if (showWaiting && !prefersReducedMotion()) {
        // Filter/sort/search change, or re-entering the library from another
        // section: fade the results through the swap instead of tearing them
        // down.
        // (Reduced motion skips the swap state entirely — no dimming.)
        this.swapping.set(true);
        this.swapStartedAt = performance.now();
      }
    } else {
      this.loadingMore.set(true);
    }
    this.loadMoreFailed.set(false);

    const seq = ++this.requestSeq;

    this.booksService
      .list(this.listQuery(this.currentPage()))
      .subscribe({
        next: (data) => {
          // A stale response must never paint over a newer request's results.
          if (seq !== this.requestSeq) return;
          this.commitResults(data, reset, seq);
        },
        error: () => {
          if (seq !== this.requestSeq) return;
          if (reset) {
            this.loadFailed.set(true);
          } else {
            // The page that failed was never added: step back so a retry asks for it again.
            this.currentPage.update((p) => Math.max(1, p - 1));
            this.loadMoreFailed.set(true);
          }
          this.loading.set(false);
          this.loadingMore.set(false);
          this.swapping.set(false);
        },
      });
  }

  /**
   * Re-reads every page already loaded, after the library changed elsewhere,
   * and replaces the list without the swap animation or a reset to page one.
   * Books keep their identity in the template, so an unchanged library
   * re-renders nothing and a changed one updates where the reader is looking.
   *
   * A read the user started is newer than this one and is left alone; the
   * change it may have missed arrives with the next announcement. The exception
   * is a list restored on Back: nothing will announce what changed while it was
   * away, so `revalidationOwed` asks again once a page the user asked for lands.
   */
  private refreshInPlace(): void {
    if (this.loading() || this.loadingMore() || this.swapping() || this.loadFailed()) return;

    const seq = ++this.requestSeq;
    // Everything already loaded, in as few requests as the server's page limit
    // allows: the grouped list costs a full library read per request, so asking
    // per loaded page multiplied that by how far the user scrolled. Pages of the
    // maximum size start at the same offset (the first book), so they hold
    // exactly the books the user has, plus at most a partial page of extras.
    const loadedPages = Math.max(1, this.currentPage());
    const firstPage = this.listQuery(1);
    const loaded = loadedPages * firstPage.pageSize!;
    const requests = Math.ceil(loaded / MAX_SERVER_PAGE_SIZE);
    const pages =
      requests === 1
        ? [this.booksService.list({ ...firstPage, pageSize: loaded })]
        : Array.from({ length: requests }, (_, i) =>
            this.booksService.list({ ...firstPage, page: i + 1, pageSize: MAX_SERVER_PAGE_SIZE }),
          );

    forkJoin(pages).subscribe({
      next: (results) => {
        if (seq !== this.requestSeq) return;
        const seen = new Set<string>();
        this.rawBooks.set(
          results
            .flatMap((page) => page.items)
            .slice(0, loaded)
            .filter((book) => !seen.has(book.id) && !!seen.add(book.id)),
        );
        this.totalItems.set(results[results.length - 1].totalCount);
        this.revalidationOwed = false;
        this.watchUnseenImports();
      },
      // A background re-read that fails leaves the list as it was; the next
      // change or a user action reads again.
      error: () => undefined,
    });
  }

  /**
   * An importing book is always in the first page, so this is how an import that
   * began out of this tab's sight is found: its row turns up in a quiet re-read
   * while the feed is asleep.
   */
  private watchUnseenImports(): void {
    const importing = this.rawBooks().filter((book) => book.status === 1 || book.status === 2);
    if (importing.some((book) => !this.bookProgress(book))) this.imports.ensureConnected();
  }

  /** The list query for one page under the current filters, sort and search. */
  private listQuery(page: number): BookListOptions {
    const status = this.filters.status();
    const format = this.filters.format();
    const collectionId = this.filters.collectionId();
    // Mobile cover decoding is the dominant first-paint cost. Load a smaller
    // first batch there; the existing sentinel still fetches every book as the
    // user scrolls.
    const pageSize = isPhoneViewport() ? Math.min(this.pageSize(), 12) : this.pageSize();

    return {
      filter: status === 'all' ? undefined : status,
      sort: this.activeSort(),
      search: this.searchQuery(),
      page,
      pageSize,
      collectionId: collectionId ?? undefined,
      groupByWork: this.preferences.groupByWork(),
      format: format === 'all' ? null : format,
    };
  }

  /**
   * Replaces the visible page. When the stage is dimmed out, the commit is
   * deferred to the end of the out-phase so the DOM swap is never visible.
   * The swap itself is a pure signal flip, which is legal from any async
   * callback — the timer only co-ordinates the visual clock.
   */
  private commitResults(data: PaginatedResponse<Book>, reset: boolean, seq: number): void {
    const apply = () => {
      if (seq !== this.requestSeq) return;
      if (reset) {
        this.rawBooks.set(data.items);
      } else {
        this.rawBooks.update((current) => [...current, ...data.items]);
      }
      this.totalItems.set(data.totalCount);
      this.preferences.hasLoadedBooks.set(true);
      if (reset) this.loadFailed.set(false);
      this.loading.set(false);
      this.loadingMore.set(false);
      this.swapping.set(false); // releases the in-phase: new books resolve in

      // A finished import can now be judged honestly: it was on the page while it ran
      // (the server sorts an import first), and the question the user cares about is
      // whether it is still in front of them once it stopped being an import.
      this.flushReadyNotice();

      // A full first page settles what a restored list owed; another page does not.
      if (reset) this.revalidationOwed = false;
      else if (this.revalidationOwed) this.refreshInPlace();
    };

    if (!reset || prefersReducedMotion()) {
      apply();
      return;
    }

    // Only fade out something the user can actually see. With real results on
    // screen the swap is deferred to the bottom of the dim; with an empty stage
    // — a cold load's waiting field, or re-entering from another section — there
    // is nothing to dim out, so the page commits now and the field dissolves
    // itself in CSS under the arriving results. Holding an empty stage for the
    // length of the out-phase would only delay a load the user is watching.
    if (this.rawBooks().length === 0) {
      apply();
      return;
    }

    if (!this.swapping()) {
      this.swapping.set(true);
      this.swapStartedAt = performance.now();
    }

    // Network time already spent counts toward the out-phase, so a fast local
    // response still gets the full dim instead of a one-frame blink.
    const elapsed = performance.now() - this.swapStartedAt;
    setTimeout(apply, Math.max(0, SWAP_OUT_MS - elapsed));
  }

  loadMore(): void {
    if (!this.hasMoreBooks() || this.loadingMore() || this.loadMoreFailed()) return;

    this.currentPage.update((p) => p + 1);
    this.refreshBooks(false);
  }

  /** The list end's "Try again": asks for the page that failed. */
  retryLoadMore(): void {
    this.loadMoreFailed.set(false);
    this.loadMore();
  }

  /** The results stage's "Try again" after a failed first read. */
  retryLoad(): void {
    this.refreshBooks(true);
  }

  /**
   * Called synchronously by the toolbar's native `input` listener: feeding the
   * debounced subject creates no signal write and no change detection pass, so
   * typing stays the browser's own work until the search commits.
   */
  readonly onSearch = (event: Event): void => {
    const val = (event.target as HTMLInputElement).value;
    this.searchSubject.next(val);
  };

  setSort(sort: BookSort | string): void {
    const parsedSort =
      sort && Object.values(BookSort).includes(sort as BookSort) ? (sort as BookSort) : null;
    if (!parsedSort) return;

    this.activeSort.set(parsedSort);
    this.preferences.setSort(parsedSort);
    this.refreshBooks(true);
  }

  loadCollections(): void {
    this.collectionsService.list().subscribe({
      next: (data) => this.collections.set(data),
      error: () => this.toast.error('Could not load collections'),
    });
  }

  // ... (Modals and Actions remain unchanged)
  /**
   * Add Book opens with focused provider discovery. Choosing a result moves to
   * review; manual intake is a secondary escape hatch from that first step.
   */
  openAddModal(): void {
    this.addBookChunkRequested.set(true);
    this.showAddModal.set(true);
  }

  closeAddModal(): void {
    this.showAddModal.set(false);
  }

  openEditModal(book: Book): void {
    this.addBookChunkRequested.set(true);
    this.editTarget.set(book);
    this.showEditModal.set(true);
  }
  closeEditModal(): void {
    this.showEditModal.set(false);
    this.editTarget.set(null);
  }

  onBookUpdated(_updated: Book): void {
    this.refreshBooks(true, false);
    this.refreshStatusCounts();
    this.closeEditModal();
  }

  onBookAdded(): void {
    this.refreshBooks();
    this.refreshStatusCounts();
  }

  private matchesActiveFilter(book: Book): boolean {
    switch (this.filters.status()) {
      case 'favorites':
        return book.isFavorite;
      case 'finished':
        return !!book.finishedAt;
      case 'reading':
        return !book.finishedAt && (book.progressPercent > 0 || !!book.lastLocation);
      case 'notstarted':
        return book.progressPercent === 0 && !book.lastLocation && !book.finishedAt;
      case 'unsorted':
        // Membership is a set now: a book is sorted if it is in ANY collection.
        // Reading the singular field here would call a multi-collection book
        // unsorted, which is the bug this lookup exists to avoid.
        return !(book.collectionIds?.length ?? 0);
      default:
        return true;
    }
  }

  private syncToggledBook(updated: Book, refreshCounts = true): void {
    if (this.matchesActiveFilter(updated)) {
      this.rawBooks.update((books) => books.map((b) => (b.id === updated.id ? updated : b)));
    } else {
      this.rawBooks.update((books) => books.filter((b) => b.id !== updated.id));
      this.totalItems.update((c) => Math.max(0, c - 1));
    }
    if (refreshCounts) this.refreshStatusCounts();
  }

  private refreshStatusCounts(): void {
    this.sidebar?.loadStatusCounts();
  }

  // --- Import progress, ON the item -------------------------------------
  // The library renders its own card and row; an item that is being imported simply
  // knows its own progress. Progress itself reads nothing but the feed (a lookup by
  // book id, so no sort, filter or page is involved in drawing a bar) — but for the
  // book to be THERE at all, two things must hold: the server puts importing books
  // first in every sort, and the page is re-read when an import starts or finishes.

  /** The import driving this book, or undefined when it is not importing. */
  bookProgress(book: Book): ImportActivity | undefined {
    return this.imports.progressByBookId().get(book.id);
  }

  /**
   * Replace ONE book in the visible page, in place.
   *
   * A book that is not in the current page is left alone: it is not in the page
   * because of the sort, the filter or pagination, and adding it here would put a
   * row on screen that the current query did not ask for. The next real query picks
   * it up — and while it is importing, the server sorts it first, so it is in the
   * page to begin with.
   */
  private patchBookInPlace(book: Book): void {
    this.rawBooks.update((books) =>
      books.map((existing) => (existing.id === book.id ? book : existing)),
    );
  }

  /**
   * A finished import is announced only when the user can no longer see it.
   *
   * The two cases cannot be judged at the moment the import ends. While it runs the
   * server sorts it first, so its card IS on the page; the page is then re-read, and
   * the book takes its ordinary place in the current sort — which under Last Read is
   * behind everything the user has ever opened, because a book they have not started
   * has no reading history to sort on. So the answer is only known after the refetch
   * commits, and `flushReadyNotice` is where it is given.
   */
  private onImportPatched(book: Book): void {
    const isOnPage = this.rawBooks().some((existing) => existing.id === book.id);

    this.patchBookInPlace(book);

    // Already off the page (a filter, a search, another page): nothing will change
    // that on this fetch, so say so now.
    if (!isOnPage) {
      this.toast.success(`Import finished — “${book.title}” is in your library`);
      return;
    }

    this.pendingReadyNotice = { id: book.id, title: book.title };
  }

  /** Announces a finished import that the re-read page did not keep. */
  private flushReadyNotice(): void {
    const pending = this.pendingReadyNotice;
    if (!pending) return;

    // Consumed by the next page that lands, which is the one the import triggered.
    this.pendingReadyNotice = null;

    if (!this.rawBooks().some((book) => book.id === pending.id)) {
      this.toast.success(`Import finished — “${pending.title}” is in your library`);
    }
  }

  /** The item's route, or none while Select mode owns the press. */
  bookLink(book: Book): string[] | null {
    return libraryBookLink(book, this.selecting(), this.preferences);
  }

  /** The list's plain-text format: the one shared name, "Audiobook", "Ebook", "PDF", "Physical". */
  listFormatLabel(book: Book | EditionSummaryDto): string {
    return formatOf(book).format;
  }

  /** The hero art's warm-up on hover; the cards and rows report the intent. */
  prefetchHeroCover(book: Book): void {
    this.coverPrefetch.prefetch(book);
  }

  /** The pointer left the card before the intent delay: no download. */
  cancelHeroCoverPrefetch(): void {
    this.coverPrefetch.cancel();
  }

  openDeleteModal(book: Book, event?: Event): void {
    event?.stopPropagation();
    this.askDelete(book);
  }

  /**
   * Opens the delete confirmation. A book with a file may be linked from an
   * external media folder, whose files Nostos never deletes; on servers with
   * that feature the dialog waits for the answer so it never promises a
   * permanent delete it will not perform.
   */
  private askDelete(book: Book): void {
    this.deleteLookup?.unsubscribe();
    this.deleteTargetLinked.set(false);
    if (!book.hasFile || !this.capabilities.supportsExternalMediaLibraries()) {
      this.deleteTarget.set(book);
      return;
    }
    this.deleteLookup = this.externalMedia.book(book.id).subscribe({
      next: (state) => {
        this.deleteTargetLinked.set(state.linked === true);
        this.deleteTarget.set(book);
      },
      // Without the answer the book is treated as Nostos's own.
      error: () => this.deleteTarget.set(book),
    });
  }

  cancelDelete(): void {
    if (this.deletingBook()) return;
    this.deleteTarget.set(null);
  }

  confirmDelete(): void {
    const target = this.deleteTarget();
    if (!target || this.deletingBook()) return;

    this.deletingBook.set(true);
    this.booksService.delete(target.id).subscribe({
      next: () => {
        this.rawBooks.update((books) => books.filter((b) => b.id !== target.id));
        this.totalItems.update((c) => Math.max(0, c - 1));
        this.refreshStatusCounts();
        this.toast.success(bookDeletedToast(target.title, this.deleteTargetLinked()));
        this.deleteTarget.set(null);
        this.deletingBook.set(false);
      },
      error: () => {
        this.deletingBook.set(false);
        this.toast.error('Could not delete the book');
      },
    });
  }

  deleteBook(bookOrId: Book | string, event: Event): void {
    event.stopPropagation();
    if (typeof bookOrId === 'string') {
      const found = this.rawBooks().find((b) => b.id === bookOrId) ?? null;
      this.askDelete(found ?? ({ id: bookOrId, title: 'Book' } as Book));
    } else {
      this.askDelete(bookOrId);
    }
  }

  toggleFavorite(book: Book, event?: Event): void {
    event?.stopPropagation();
    const newStatus = !book.isFavorite;

    // Optimistic update via signal (creates new object reference for OnPush)
    this.rawBooks.update((books) =>
      books.map((b) => (b.id === book.id ? { ...b, isFavorite: newStatus } : b)),
    );

    this.booksService.update(book.id, { isFavorite: newStatus }, HANDLED).subscribe({
      next: (updated) => this.syncToggledBook(updated),
      error: () => {
        this.rawBooks.update((books) =>
          books.map((b) => (b.id === book.id ? { ...b, isFavorite: !newStatus } : b)),
        );
        this.toast.error('Could not update the favourite');
      },
    });
  }

  toggleFinished(book: Book, event?: Event): void {
    event?.stopPropagation();
    if (book.finishedAt) {
      this.writeFinished(book, false);
      return;
    }

    this.finishEditions
      .ask(book)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((choice) => {
        if (choice === 'cancel') return;
        if (choice === 'only') this.writeFinished(book, true);
        else this.finishAllEditions(book);
      });
  }

  /** The single-edition shelf write, used for "Only this edition" and un-finishing. */
  private writeFinished(book: Book, isFinished: boolean): void {
    const oldFinishedAt = book.finishedAt;
    const oldProgress = book.progressPercent;

    const newFinishedAt = isFinished ? new Date().toISOString() : null;
    const newProgress = isFinished ? 100 : book.progressPercent;

    // Optimistic: this row and every sibling row's summary of this edition.
    this.applyEditionToRows({
      ...book,
      finishedAt: newFinishedAt,
      progressPercent: newProgress,
    });

    this.booksService.update(book.id, { isFinished }, HANDLED).subscribe({
      next: (updated) => this.applyEditionToRows(updated, true),
      error: () => {
        this.applyEditionToRows({
          ...book,
          finishedAt: oldFinishedAt,
          progressPercent: oldProgress,
        });
        this.toast.error('Could not update the status');
      },
    });
  }

  /**
   * Applies one edition's state to the shelf: its own row and any sibling
   * row's summary of it. After a server answer (`settle`), a row that no longer
   * matches the active filter leaves the page.
   */
  private applyEditionToRows(updated: Book, settle = false): void {
    const before = this.rawBooks().length;
    this.rawBooks.update((books) =>
      books
        .map((row) => mergeFinishedUpdates(row, [{ id: updated.id, book: updated }]))
        .filter((row) => !settle || row.id !== updated.id || this.matchesActiveFilter(row)),
    );
    if (!settle) return;
    const removed = before - this.rawBooks().length;
    if (removed > 0) this.totalItems.update((c) => Math.max(0, c - removed));
    this.refreshStatusCounts();
  }

  /** Finishes the shelf's work: this edition and every unfinished sibling. */
  private finishAllEditions(book: Book): void {
    const ids = finishTargetIds(book);
    const now = new Date().toISOString();
    this.rawBooks.update((books) => books.map((row) => markEditionsFinished(row, ids, now)));

    // The service owns the PUTs; this subscription only applies their outcome.
    this.finishEditions
      .finishAll(book)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        if (outcome.failedIds.length > 0) {
          this.reloadEditions(ids);
          this.toast.error('Could not update the status');
          return;
        }
        const updatedById = new Map(outcome.updates.map((update) => [update.id, update.book]));
        const before = this.rawBooks().length;
        this.rawBooks.update((books) =>
          books
            .map((row) => mergeFinishedUpdates(row, outcome.updates))
            .filter((row) => {
              const updated = updatedById.get(row.id);
              return !updated || this.matchesActiveFilter(updated);
            }),
        );
        const removed = before - this.rawBooks().length;
        if (removed > 0) this.totalItems.update((c) => Math.max(0, c - removed));
        this.refreshStatusCounts();
        this.toast.success('Marked all editions as finished');
      });
  }

  /**
   * After a failed multi-edition write, reads every affected edition's real
   * state back. A sibling edition can have its own shelf row, and some writes
   * may have landed before another failed.
   */
  private reloadEditions(ids: readonly string[]): void {
    let remaining = ids.length;
    let fellBack = false;
    const done = () => {
      remaining -= 1;
      if (remaining === 0 && !fellBack) this.refreshStatusCounts();
    };
    for (const id of ids) {
      this.booksService
        .get(id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (updated) => this.syncToggledBook(updated, false),
          error: () => {
            if (!fellBack) {
              fellBack = true;
              this.refreshBooks();
            }
            done();
          },
          complete: done,
        });
    }
  }

  updateRating(book: Book, newRating: number): void {
    const oldRating = book.rating;

    // Optimistic update via signal
    this.rawBooks.update((books) =>
      books.map((b) => (b.id === book.id ? { ...b, rating: newRating } : b)),
    );

    this.booksService.update(book.id, { rating: newRating }, HANDLED).subscribe({
      error: () => {
        this.rawBooks.update((books) =>
          books.map((b) => (b.id === book.id ? { ...b, rating: oldRating } : b)),
        );
        this.toast.error('Could not update the rating');
      },
    });
  }

  // --- Select several books, drag books onto collections ------------------
  // The ticked set, the batch writes and the bar's copy belong to
  // `LibrarySelectionController`; these are the page's bindings to it, so the
  // sidebar's drop target and the bar keep talking to the page they are part of.

  isSelectable(book: Book): boolean {
    return this.selection.isSelectable(book);
  }

  toggleSelecting(): void {
    this.selection.toggleSelecting();
  }

  leaveSelection(): void {
    this.selection.leaveSelection();
  }

  setSelected(bookId: string, on: boolean): void {
    this.selection.setSelected(bookId, on);
  }

  /** In Select mode a press on the card ticks it instead of opening the book. */
  onBookPress(book: Book): void {
    this.selection.onBookPress(book);
  }

  onBookDragStart(book: Book, event: DragEvent): void {
    this.selection.onBookDragStart(book, event);
  }

  onBooksDropped(event: { collectionId: string; bookIds: string[] }): void {
    this.selection.addToCollection(event.bookIds, event.collectionId);
  }

  addToCollection(bookIds: string[], collectionId: string): void {
    this.selection.addToCollection(bookIds, collectionId);
  }

  removeSelectionFromCollection(): void {
    this.selection.removeSelectionFromCollection();
  }

  markSelectionFinished(): void {
    this.selection.markSelectionFinished();
  }

  askDeleteSelection(): void {
    this.selection.askDeleteSelection();
  }

  cancelBulkDelete(): void {
    this.selection.cancelBulkDelete();
  }

  confirmBulkDelete(): void {
    this.selection.confirmBulkDelete();
  }
}
