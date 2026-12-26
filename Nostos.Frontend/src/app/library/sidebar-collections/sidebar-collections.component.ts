import {
  Component,
  DestroyRef,
  OnInit,
  inject,
  signal,
  model,
  computed,
  ElementRef,
  effect,
  ChangeDetectionStrategy,
  output,
  viewChild,
} from '@angular/core';
import { PHONE_QUERY, isPhoneViewport } from '../../ui/breakpoints';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  LibraryFilterService,
  StatusFilter,
  FormatFilter,
} from '../library-filter.service';

import { isImeComposing } from '../../core/ime';
import { CollectionsService } from '../../core/services/collections.service';
import { Collection, CollectionCountDto } from '../../core/dtos/collection.dtos';
import { LibraryStatusCountsDto } from '../../core/dtos/book.dtos';
import { BooksService } from '../../core/services/books.service';
import { EmptyStateComponent } from '../../ui/empty-state/empty-state.component';
import { ConfirmModal } from '../../ui/confirm-modal/confirm-modal.component';
import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { FlatTreeComponent } from '../../ui/flat-tree/flat-tree.component';
import { ToastService } from '../../core/services/toast.service';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { ReadingListService } from '../../core/services/reading-list.service';
import { READING_STATUS_LABEL, TO_READ_LABEL } from '../../core/reading-status';
import { LibraryChangesService } from '../../core/services/library-changes.service';
import { NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter } from 'rxjs';
import { isHomeUrl } from '../../core/services/navigation-history.service';
import { BooksSidebarBridgeService } from '../books-sidebar-bridge.service';
import { InputDirective } from '../../ui/form-control/form-control.directive';
import { IconButtonComponent } from '../../ui/icon-button/icon-button.component';
import { BrandLockupComponent } from '../../ui/brand-lockup/brand-lockup.component';
import { plural } from '../../core/format';
import { BOOKS_DRAG_TYPE } from '../library-drag';

@Component({
  standalone: true,
  selector: 'app-sidebar-collections',
  imports: [InputDirective, IconButtonComponent,
    CommonModule,
    FormsModule,
    RouterLink,
    RouterLinkActive,
    NostosIconComponent,
    BrandLockupComponent,
    FlatTreeComponent,
    ConfirmModal,
    EmptyStateComponent,
  ],
  templateUrl: './sidebar-collections.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./sidebar-collections.component.css'],
})
export class SidebarCollections implements OnInit {
  private collectionsService = inject(CollectionsService);
  private booksService = inject(BooksService);
  private preferences = inject(LibraryPreferencesService);
  readonly filters = inject(LibraryFilterService);
  private readonly router = inject(Router);
  private readonly bridge = inject(BooksSidebarBridgeService);
  private elementRef = inject(ElementRef);
  private toast = inject(ToastService);
  /** Only its count is shown here; the list itself lives on its own page. */
  readonly readingList = inject(ReadingListService);

  /** The shared reading status wording, so the sidebar says what Book detail says. */
  protected readonly statusLabel = READING_STATUS_LABEL;
  protected readonly toReadLabel = TO_READ_LABEL;
  private readonly libraryChanges = inject(LibraryChangesService);

  private readonly currentUrl = signal(this.router.url);
  readonly isHomeRoute = computed(() => isHomeUrl(this.currentUrl()));

  /**
   * A change announced while a collection is being added or renamed inline. The
   * re-read waits until that input is gone, so it never replaces the row being
   * typed into.
   */
  private readonly changePending = signal(false);

  constructor() {
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe((event) => this.currentUrl.set(event.urlAfterRedirects));

    this.bridge.refreshCounts$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.loadCounts());

    this.bridge.refreshStatusCounts$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.loadStatusCounts());

    this.libraryChanges
      .watch()
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.changePending.set(true));

    effect(() => {
      if (!this.changePending() || this.adding() || this.editingId()) return;
      this.changePending.set(false);
      this.load();
      this.loadCounts();
      this.loadStatusCounts();
    });

    // Native listener, not a `document:click` host listener: the host listener
    // ran a change detection pass on every click in the app, including clicking
    // into the Library search box right before typing (measured at 4x throttle:
    // search typing p95 56 -> 16 ms once clicks and keys stopped scheduling CD).
    const onDocumentClick = (event: MouseEvent) => this.onDocumentClick(event);
    if (typeof document !== 'undefined') {
      document.addEventListener('click', onDocumentClick);
      inject(DestroyRef).onDestroy(() => document.removeEventListener('click', onDocumentClick));
    }

    const phoneMedia =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(PHONE_QUERY)
        : null;
    if (phoneMedia) {
      const onPhoneChange = (event: MediaQueryListEvent) => {
        if (event.matches && this.expanded()) {
          this.setExpanded(false);
        }
      };
      phoneMedia.addEventListener?.('change', onPhoneChange);
      inject(DestroyRef).onDestroy(() =>
        phoneMedia.removeEventListener?.('change', onPhoneChange),
      );
    }
  }

  // State
  collections = signal<Collection[]>([]);
  counts = signal<CollectionCountDto[]>([]);
  statusCounts = signal<LibraryStatusCountsDto | null>(null);
  expanded = this.preferences.sidebarExpanded;
  adding = signal(false);
  /** The collection a new one is being added inside; null adds at the top level. */
  addParent = signal<Collection | null>(null);
  readonly booksDragType = BOOKS_DRAG_TYPE;
  private readonly tree = viewChild(FlatTreeComponent);
  /** Books were dropped on a collection row. */
  readonly booksDropped = output<{ collectionId: string; bookIds: string[] }>();
  editingId = signal<string | null>(null);
  /** Why the last rename was refused, said under the field (issue #1209). */
  readonly renameError = signal<string | null>(null);
  readonly renameBusy = signal(false);
  newName = model<string>('');
  private ignoreClick = false;

  /**
   * The collection awaiting delete confirmation, plus whether that delete is in
   * flight. Deletion asks through `ConfirmModal` (the app's single confirmation
   * surface) rather than `window.confirm()`, which cannot carry theme tokens and
   * breaks the visual language.
   */
  deleteTarget = signal<Collection | null>(null);
  deleting = signal(false);

  /**
   * The confirmation question, composed here so the modal stays generic.
   * Falls back to a bare "this collection?" only if the record somehow left the
   * list between opening and rendering.
   */
  deleteHeading = computed(() => {
    const target = this.deleteTarget();
    return target ? `Delete “${target.name}”?` : 'Delete collection?';
  });

  /**
   * What the delete actually does, so the user is not left guessing whether
   * their books go with it. Books belong to the library, not to the collection,
   * so nothing of theirs is destroyed — only the grouping is removed.
   */
  deleteDescription = computed(() => {
    const target = this.deleteTarget();
    if (!target) return '';
    const books = this.countsMap().get(target.id) ?? 0;
    const booksClause = books > 0
      ? ` Its ${plural(books, 'book')} will be moved out of the collection, not deleted.`
      : '';
    return `Books stay in your library; only the collection is removed.${booksClause}`;
  });

  readonly hasSelection = computed(
    () =>
      this.filters.status() !== 'all' ||
      this.filters.format() !== 'all' ||
      this.filters.collectionId() !== null,
  );

  readonly countsMap = computed(
    () => new Map<string, number>(this.counts().map((c) => [c.collectionId, c.bookCount])),
  );

  readonly treeItems = computed(() =>
    this.collections().map((c) => ({ ...c, count: this.countsMap().get(c.id) ?? 0 })),
  );

  // State to control initial animation
  isLoaded = signal(false);

  ngOnInit(): void {
    this.load();
    this.loadCounts();
    this.loadStatusCounts();
    // The badge is a convenience: a failed load leaves it out, nothing more.
    if (!this.readingList.loaded()) this.readingList.load().subscribe({ error: () => undefined });
    if (isPhoneViewport()) {
      this.setExpanded(false);
    }

    // Set isLoaded to true after a minimal timeout
    setTimeout(() => {
      this.isLoaded.set(true);
    }, 0);
  }

  onDocumentClick(event: MouseEvent) {
    if (this.ignoreClick) {
      this.ignoreClick = false;
      return;
    }

    const target = event.target as HTMLElement;

    // Mobile: Close sidebar if clicking outside
    if (isPhoneViewport() && this.expanded()) {
      // A row menu mounts in the top layer at document level, outside the
      // drawer's own DOM, but it belongs to the drawer: choosing Delete was
      // being read as a tap on the page behind it, which closed the drawer —
      // and carried the confirmation dialog inside it off screen — before the
      // question could be answered (issue #1511). Ask the event for the path
      // it was dispatched along: by this point the menu's nodes may already be
      // detached, so the target's current ancestry is not reliable.
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const clickedInOverlay = path.some(
        (node) => node instanceof HTMLElement && node.classList.contains('nostos-popover'),
      );
      const clickedInside = this.elementRef.nativeElement.contains(target) || clickedInOverlay;
      if (!clickedInside) {
        this.setExpanded(false);
        // If the sidebar is closed via outside click, we can return early
        return;
      }
    }

    // A rename closes itself: leaving its field saves or cancels it.
    if (!this.adding()) return;

    const isInsideInputRow = target.closest('.nav-item.input-mode');

    if (!isInsideInputRow) this.resetInput();
  }

  /** The collections or their counts could not be read: say so, not "No collections yet". */
  readonly collectionsFailed = signal(false);
  private countsFailed = signal(false);
  readonly loadFailed = computed(() => this.collectionsFailed() || this.countsFailed());

  load(): void {
    this.collectionsFailed.set(false);
    this.collectionsService.list().subscribe({
      next: (cols) => this.collections.set(cols),
      error: () => this.collectionsFailed.set(true),
    });
  }

  loadCounts(): void {
    this.countsFailed.set(false);
    this.collectionsService.getCounts().subscribe({
      next: (counts) => this.counts.set(counts),
      error: () => this.countsFailed.set(true),
    });
  }

  retryLoad(): void {
    this.load();
    this.loadCounts();
  }

  loadStatusCounts(): void {
    this.booksService.getStatusCounts().subscribe({
      next: (counts) => this.statusCounts.set(counts),
      error: () => this.toast.error('Could not load the library’s counts'),
    });
  }

  toggle(): void {
    this.setExpanded(!this.expanded());
  }

  private setExpanded(expanded: boolean): void {
    this.preferences.setSidebarExpanded(expanded);
  }

  /**
   * Filter buttons only manage the mobile drawer: after a selection the
   * drawer closes and focus returns to its toolbar opener so
   * it can be reopened immediately. Desktop selection leaves the sidebar
   * untouched.
   */
  private closeDrawerOnMobile(): void {
    if (isPhoneViewport() && this.expanded()) {
      this.setExpanded(false);
      // The opener lives in the sibling page header (Home or Library), not in this drawer.
      (this.elementRef.nativeElement as HTMLElement).parentElement
        ?.querySelector<HTMLButtonElement>('.floating-toggle')
        ?.focus();
    }
  }

  onLinkSelected(): void {
    if (isPhoneViewport() && this.expanded()) {
      this.setExpanded(false);
    }
  }

  private openLibraryIfOnHome(): void {
    if (this.isHomeRoute()) {
      void this.router.navigateByUrl('/library');
    }
  }

  toggleStatus(status: StatusFilter): void {
    if (this.isHomeRoute()) {
      this.filters.clearAll();
      this.filters.status.set(status);
      this.openLibraryIfOnHome();
    } else {
      this.filters.toggleStatus(status);
    }
    this.closeDrawerOnMobile();
  }

  toggleFormat(format: FormatFilter): void {
    if (this.isHomeRoute()) {
      this.filters.clearAll();
      this.filters.format.set(format);
      this.openLibraryIfOnHome();
    } else {
      this.filters.toggleFormat(format);
    }
    this.closeDrawerOnMobile();
  }

  clearFilters(): void {
    this.filters.clearAll();
    this.openLibraryIfOnHome();
    this.closeDrawerOnMobile();
  }

  /**
   * Desktop keeps the toggle: clicking the open collection in the rail is a
   * natural way to clear the filter and stay in the sidebar.
   *
   * On a phone the tap means "open this collection": the drawer closes onto the
   * library, so tapping the already-open collection must not clear the filter
   * and drop the reader back on All books (issue #1511). It stays selected and
   * the drawer closes, exactly like tapping any other row.
   */
  select(id: string | null): void {
    if (this.isHomeRoute()) {
      this.filters.clearAll();
      this.filters.collectionId.set(id);
      this.openLibraryIfOnHome();
      this.closeDrawerOnMobile();
      return;
    }
    const alreadyOpenOnPhone =
      id !== null && isPhoneViewport() && this.filters.collectionId() === id;
    if (!alreadyOpenOnPhone) this.filters.toggleCollection(id);
    this.closeDrawerOnMobile();
  }

  startAdd(parent?: { id: string }): void {
    this.ignoreClick = true;
    this.addParent.set(parent ? (this.collections().find((c) => c.id === parent.id) ?? null) : null);
    this.adding.set(true);
    if (!this.expanded()) this.setExpanded(true);
  }

  resetInput(): void {
    this.adding.set(false);
    this.addParent.set(null);
    this.newName.set('');
    this.editingId.set(null);
  }

  onCreateEnter(event: Event): void {
    if (isImeComposing(event)) return;
    event.preventDefault();
    this.create();
  }

  create(): void {
    const name = this.newName().trim();
    if (!name) {
      this.resetInput();
      return;
    }
    const parent = this.addParent();
    this.collectionsService.create(parent ? { name, parentId: parent.id } : { name }).subscribe({
      next: (newCol) => {
        if (parent) this.tree()?.expand(parent.id);
        this.resetInput();
        this.load();
        this.loadCounts();
        this.select(newCol.id);
      },
      error: () => this.toast.error('Could not create the collection'),
    });
  }

  startRename(item: any): void {
    this.ignoreClick = true;
    this.renameError.set(null);
    this.editingId.set(item.id);
  }

  cancelRename(): void {
    if (this.renameBusy()) return;
    this.renameError.set(null);
    this.editingId.set(null);
  }

  /**
   * The flat tree's rename has already refused an empty, unchanged or
   * duplicate name, so this only saves. A refusal from the server stays in the
   * field, under it, instead of closing it behind a toast.
   */
  saveRename(id: string, newName: string): void {
    if (this.renameBusy()) return;
    const collection = this.collections().find((c) => c.id === id);
    this.renameBusy.set(true);
    this.renameError.set(null);
    // Full-replace PUT: always send the current parentId (explicit null for
    // root) so a rename never reads as "move to root".
    this.collectionsService
      .update(id, { name: newName, parentId: collection?.parentId ?? null })
      .subscribe({
        next: () => {
          this.renameBusy.set(false);
          this.editingId.set(null);
          this.load();
          this.loadCounts();
        },
        error: (err) => {
          this.renameBusy.set(false);
          this.renameError.set(this.describeCollectionError(err));
        },
      });
  }

  /**
   * Entry point from the row's delete action. Opens the confirmation modal
   * instead of asking through `window.confirm()`.
   */
  deleteCollection(id: string): void {
    const target = this.collections().find((c) => c.id === id) ?? null;
    if (!target) return;
    this.deleteTarget.set(target);
  }

  cancelDelete(): void {
    if (this.deleting()) return;
    this.deleteTarget.set(null);
  }

  /**
   * Runs the delete the user just confirmed. The modal is held open (and locked)
   * for the duration so the pending state is visible; on failure it stays open
   * with the server's own explanation rather than vanishing mid-action.
   */
  confirmDelete(): void {
    const target = this.deleteTarget();
    if (!target || this.deleting()) return;

    this.deleting.set(true);
    this.collectionsService.delete(target.id).subscribe({
      next: () => {
        this.toast.success(target.name.trim() ? `Deleted “${target.name.trim()}”` : 'Collection deleted');
        this.load();
        this.loadCounts();
        if (this.filters.collectionId() === target.id) {
          this.filters.collectionId.set(null);
        }
        this.deleteTarget.set(null);
        this.deleting.set(false);
      },
      error: (err) => {
        this.toast.error(this.describeCollectionError(err));
        this.load();
        this.deleting.set(false);
      },
    });
  }

  private describeCollectionError(err: unknown): string {
    const body = (err as { error?: { title?: string; detail?: string } })?.error;
    switch (body?.title) {
      case 'collection_has_children':
        return 'Move or delete the child collections first';
      case 'collection_name_conflict':
        return body.detail || 'A collection with that name already exists here';
      case 'collection_cycle':
        return 'A collection cannot be moved into itself or its children';
      case 'invalid_collection_parent':
        return body.detail || 'The destination collection no longer exists';
      default:
        return body?.detail || 'Something went wrong';
    }
  }

  getNameForId(id: string): string {
    return this.collections().find((c) => c.id === id)?.name || '';
  }

  onBooksDropped(event: { item: { id: string }; data: string }): void {
    let bookIds: string[] = [];
    try {
      const parsed: unknown = JSON.parse(event.data);
      if (Array.isArray(parsed)) bookIds = parsed.filter((id): id is string => typeof id === 'string');
    } catch {
      return;
    }
    if (bookIds.length) this.booksDropped.emit({ collectionId: event.item.id, bookIds });
  }

  onItemMoved(event: { item: any; newParentId: string | null }) {
    this.moveCollection(event.item, event.newParentId);
  }

  moveCollection(item: Collection, newParentId: string | null) {
    if ((item.parentId ?? null) === newParentId) return;

    this.collectionsService
      .update(item.id, {
        name: item.name,
        parentId: newParentId,
      })
      .subscribe({
        next: () => {
          this.load();
          this.loadCounts();
        },
        error: (err) => {
          this.toast.error(this.describeCollectionError(err));
          this.load();
        },
      });
  }
}
