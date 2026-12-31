import { afterNextRender, Component, DestroyRef, effect, untracked, inject, Injector, OnDestroy, OnInit, signal, model, computed, ViewChild, ElementRef, ChangeDetectionStrategy } from '@angular/core';
import { TopicChipComponent } from '../ui/topic-chip/topic-chip.component';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { InputDirective, TextareaDirective } from '../ui/form-control/form-control.directive';
import { READING_STATUS_LABEL, bookReadingStatusOf } from '../core/reading-status';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

// Store
import { BookDetailStore } from './book-detail.store';

// DTOs
import { Book, EditionSummaryDto, LinkableBookDto } from '../core/dtos/book.dtos';
import { formatBytes } from '../library-transfer/library-transfer.copy';
import { formatNostosDate } from '../core/date-formats';
import { bookFileDownloadUrl } from '../core/book-url';

/**
 * How many RENDERED LINES a review may occupy before Book Details opens it as a
 * collapsed preview with a "Show more" control (issue #159).
 *
 * Why lines and not characters: the identical review is 16 lines in the 718px
 * desktop column and 49 lines on a 320px phone (16px/1.6 at every width), so a
 * character budget is not a height budget. A line is the same amount of reading
 * everywhere, and it is what the page actually has to spend vertically.
 *
 * Why 50: the calibration anchor in the issue is the current "Devils" review
 * (1240 chars), which must stay expanded at EVERY width — and at 320px, the
 * narrowest viewport the app serves, it already renders 49 lines. Anything at or
 * below that collapses the anchor review on a phone, so the threshold sits just
 * above it. On the desktop column 50 lines is ~1280px of review, i.e. a review
 * has to run past a full screen before it takes the page over; a normal review
 * needs no interaction and sees no control at all.
 *
 * `--review-preview-lines` in the component stylesheet sets how much of a
 * collapsed review stays visible.
 */
export const REVIEW_COLLAPSE_LINES = 50;

/** How many of the latest notes a collapsed feed shows (issue #1062). */
export const NOTES_COLLAPSED_COUNT = 10;

/** A work-membership action awaiting confirmation. */
interface PendingWorkAction {
  kind: 'link' | 'unlink';
  bookId: string;
  label: string;
  /** True when the action joins two multi-edition groups, not just two books. */
  merge: boolean;
  /** True when the app offered this link after an edit; the person did not pick it. */
  suggested?: boolean;
}

// UI Components
import { AddBookModal } from '../add-book-modal/add-book-modal.component';
import { EditionsModal, LinkCandidate, WorkMember } from './editions-modal/editions-modal.component';
import { PhotoQuote, PhotoQuoteModal } from './photo-quote/photo-quote-modal.component';
import { PageCheckModal } from './photo-quote/page-check-modal.component';
import { PageCaptureModal, PageCaptureWords } from './photo-quote/page-capture-modal.component';
import { PageCaptureJob, PageCaptureService, PageReading } from './photo-quote/page-capture.service';
import { AssistantStatusService } from '../ui/assistant/assistant-status.service';
import { OcrWord, tesseractLanguage } from './photo-quote/page-ocr';
import { ProgressComponent } from '../ui/progress/progress.component';
import { BookCoverComponent, bookCoverFormat } from '../ui/book-cover/book-cover.component';
import { ConfirmModal, type ConfirmTone } from '../ui/confirm-modal/confirm-modal.component';
import { NoteComposerComponent, draftIsEmpty, draftToSave } from '../ui/note-composer/note-composer.component';
import { NoteItemComponent } from '../ui/note-item/note-item.component';
import { BrainNoteActionsService } from '../brain/brain-note-actions.service';
import { BrainNoteDialogsComponent } from '../brain/brain-note-dialogs.component';
import { BrainStateService } from '../brain/brain-state.service';
import { AssistantContextService } from '../ui/assistant/assistant-context.service';
import { RecentItemsService } from '../ui/command-palette/recent-items.service';
import { TopicAutocompleteService } from '../ui/topic-autocomplete-panel/topic-autocomplete.service';
import { BrainTopicSuggestionsService } from '../brain/brain-topic-suggestions.service';
import { StarRatingComponent } from '../ui/star-rating/star-rating.component';
import { LibraryPreferencesService } from '../core/services/library-preferences.service';
import { LIBRARY_BACK_STATE } from '../library/library-list-cache.service';
import { BooksService } from '../core/services/books.service';
import { ToastService } from '../core/services/toast.service';
import { LibraryChangesService } from '../core/services/library-changes.service';
import { DeploymentCapabilitiesService } from '../core/services/deployment-capabilities.service';
import { bookDeleteCopy, bookDeletedToast } from '../core/book-delete-copy';
import { ExternalMediaBookStatus, ExternalMediaService } from '../core/services/external-media.service';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { NoticeComponent } from '../ui/notice/notice.component';
import { ButtonComponent } from '../ui/button/button.component';
import { IconButtonComponent } from '../ui/icon-button/icon-button.component';
import { BadgeComponent } from '../ui/badge/badge.component';
import { NOSTOS_MENU } from '../ui/menu/menu.component';
import { DropdownComponent, type DropdownOption } from '../ui/dropdown/dropdown.component';
import { EditionSwitcherComponent, type EditionRatingAction } from '../ui/edition-switcher/edition-switcher.component';
import { buildEditionSwitchOptions, editionRatingNoun } from './edition-switch-options';
import { borrowedCoverUrl, editionCoverImageUrl, resolveBookCover } from '../core/cover-url';
import { parsePaperPage, readPaperPage } from './paper-page-progress';
import { preJumpOfferOf } from './pre-jump-offer';
import { UNKNOWN_AUTHOR, UNKNOWN_BOOK, formatOf, formatOfConcept, type BookFormat } from '../core/book-format';
import { isDownloadOnlyBook } from '../core/book-readability';

/** An edition as the notes filter and the switcher name it: "Ebook · 2nd edition". */
function editionOptionName(option: { format: string; detail: string | null }): string {
  return option.detail ? `${option.format} · ${option.detail}` : option.format;
}

/** The offset of each cover behind the front one on the book page. */
export const COVER_STACK_STEP_PX = 14;
/** At most two covers show behind the front one; the switcher lists the rest. */
export const COVER_STACK_MAX_BACK = 2;

/**
 * Switching edition from the stack is a card shuffle in three moves: the
 * chosen cover slides out from behind the stack (PULL), lifts onto it (LIFT),
 * then a View Transition carries it to the front. The stylesheet reads both
 * durations through `--cover-pull-duration` / `--cover-lift-duration`, so they cannot drift.
 */
export const COVER_PULL_MS = 170;
export const COVER_LIFT_MS = 110;
/** The longest a switch waits for the chosen cover to decode before it moves. */
const COVER_DECODE_WAIT_MS = 300;

/** The book page's single-column layout breakpoint (matches stylesheet 900px). */
const COMPACT_LAYOUT_QUERY = '(max-width: 900px)';

/** A cover behind the front cover, and where it sits in the stack. */
export interface CoverBackLayer {
  id: string;
  /** Null for a generated cover. */
  src: string | null;
  /** "Audiobook" / "Ebook · 2nd edition" — names the edition for assistive tech. */
  name: string;
  title: string | null;
  author: string | null;
  format: ReturnType<typeof bookCoverFormat>;
  /** 1 = nearest behind the front, 2 = furthest. */
  depth: number;
  leftPx: number;
  topPx: number;
  viewTransitionName: string;
}

/** A valid CSS custom-ident for `view-transition-name`, unique per edition. */
function coverViewTransitionName(id: string): string {
  return `cover-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolves once the image at `src` is decoded (or after a short cap), so the
 * front cover already has its art when the View Transition captures it.
 */
function decodeImage(src: string | null): Promise<void> {
  if (!src || typeof Image === 'undefined') return Promise.resolve();
  const img = new Image();
  img.src = src;
  if (typeof img.decode !== 'function') return Promise.resolve();
  return Promise.race([img.decode().catch(() => undefined), delay(COVER_DECODE_WAIT_MS)]);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  );
}

function isCompactLayout(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(COMPACT_LAYOUT_QUERY).matches;
  }
  return window.innerWidth <= 900;
}

interface StatusConfirmCopy {
  heading: string;
  description: string;
  confirmLabel: string;
  tone: ConfirmTone;
}

@Component({
  standalone: true,
  selector: 'app-book-detail',
  imports: [
    InputDirective,
    TextareaDirective,
    CommonModule,
    FormsModule,
    RouterLink,
    NostosIconComponent,
    LoadingIndicatorComponent,
    AddBookModal,
    EditionsModal,
    PhotoQuoteModal,
    PageCaptureModal,
    PageCheckModal,
    ConfirmModal,
    ProgressComponent,
    BookCoverComponent,
    NoteComposerComponent,
    NoteItemComponent,
    BrainNoteDialogsComponent,
    StarRatingComponent,
    ButtonComponent,
    IconButtonComponent,
    BadgeComponent,
    ...NOSTOS_MENU,
    DropdownComponent,
    EditionSwitcherComponent,
    EmptyStateComponent,
    TopicChipComponent,
    NoticeComponent,
  ],
  providers: [BookDetailStore, BrainNoteActionsService, BrainTopicSuggestionsService],
  templateUrl: './book-detail.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./book-detail.component.css'],
})
export class BookDetail implements OnInit, OnDestroy {
  protected readonly unknownAuthor = UNKNOWN_AUTHOR;
  private route = inject(ActivatedRoute);
  private readonly assistantContext = inject(AssistantContextService);
  private readonly recentItems = inject(RecentItemsService);
  private router = inject(Router);
  private injector = inject(Injector);
  /** Every stream and listener this page opens dies with the page. */
  private readonly destroyRef = inject(DestroyRef);

  // Inject the Store
  /** The header's Library link is Back: it returns to the list as it was left. */
  protected readonly libraryBackState = LIBRARY_BACK_STATE;

  readonly store = inject(BookDetailStore);
  /** The book's notes are the Brain's cards, with the Brain's actions. */
  readonly brain = inject(BrainStateService);
  readonly noteActions = inject(BrainNoteActionsService);
  readonly suggestions = inject(BrainTopicSuggestionsService);
  private readonly topicAutocomplete = inject(TopicAutocompleteService);
  private preferences = inject(LibraryPreferencesService);
  private booksService = inject(BooksService);
  private toast = inject(ToastService);
  private capabilities = inject(DeploymentCapabilitiesService);
  private externalMediaApi = inject(ExternalMediaService);
  private libraryChanges = inject(LibraryChangesService);

  /**
   * A library change announced while Edit Book is open. The modal re-seeds its
   * form whenever the book it was given changes, so re-reading the book under
   * it would discard what the user is typing; the re-read waits for it to close.
   */
  private readonly changePending = signal(false);

  /**
   * Set when this book's media is read from the server's linked folder (#843)
   * rather than stored by Nostos. Only asked for on a server that reports the
   * feature, so every other deployment makes no request.
   */
  readonly externalMedia = signal<ExternalMediaBookStatus | null>(null);
  readonly isLinkedExternally = computed(() => this.externalMedia()?.linked === true);
  readonly externalFileUnavailable = computed(() => {
    const state = this.externalMedia();
    return !!state && state.linked && state.unavailableFiles > 0;
  });
  // Local UI State
  isDescriptionExpanded = signal(false);

  /** The edition's own blurb ("About this edition") opens independently of the synopsis. */
  readonly isEditionDescriptionExpanded = signal(false);

  /**
   * A long notes feed shows only its latest notes until asked (issue #1062):
   * the feed had no limit, so the most-annotated books were the longest to
   * scroll. Oldest-first order is kept, so the hidden notes are the earlier ones
   * and the reveal sits above the feed. Resets per book.
   */
  readonly notesExpanded = signal(false);

  /**
   * The edition whose notes the feed shows, or 'all'. The feed holds every
   * edition's notes (see the store); this narrows it. It holds across a switch
   * to another edition of the same book, since the feed does too.
   */
  readonly notesEdition = signal<string>('all');

  /**
   * The editions that have notes, named as the edition switcher names them,
   * with how many. A single edition (or notes from one only) gives nothing to
   * filter by.
   */
  readonly noteEditions = computed(() => {
    const counts = new Map<string, number>();
    for (const note of this.store.notes()) counts.set(note.bookId, (counts.get(note.bookId) ?? 0) + 1);
    if (counts.size < 2) return [];
    const names = new Map(this.editionSwitchOptions().map((option) => [option.id, editionOptionName(option)]));
    const formats = new Map(this.store.notes().map((note) => [note.bookId, formatOfConcept(note.bookFormat)]));
    return [...counts].map(([id, count]) => ({
      id,
      count,
      name: names.get(id) ?? formats.get(id)?.format ?? 'Edition',
    }));
  });

  /** "All editions", then "Ebook · 12", "Audiobook · 4"; shown only when notes span editions. */
  readonly noteEditionOptions = computed<DropdownOption[]>(() => [
    { value: 'all', label: 'All editions' },
    ...this.noteEditions().map((edition) => ({ value: edition.id, label: `${edition.name} · ${edition.count}` })),
  ]);

  /** The filter in effect: a chosen edition that has no notes left falls back to all. */
  readonly notesEditionValue = computed(() => {
    const chosen = this.notesEdition();
    return this.noteEditions().some((edition) => edition.id === chosen) ? chosen : 'all';
  });

  /** The notes the feed shows, and the badge counts. */
  readonly filteredNotes = computed(() => {
    const edition = this.notesEditionValue();
    const notes = this.store.notes();
    return edition === 'all' ? notes : notes.filter((note) => note.bookId === edition);
  });

  /** Each note names its edition when the book has several. */
  readonly showNoteFormat = computed(() => this.editionSwitchOptions().length > 0);

  readonly visibleNotes = computed(() => {
    const notes = this.filteredNotes();
    return this.notesExpanded() || notes.length <= NOTES_COLLAPSED_COUNT
      ? notes
      : notes.slice(-NOTES_COLLAPSED_COUNT);
  });
  readonly hiddenNoteCount = computed(() => this.filteredNotes().length - this.visibleNotes().length);
  showMetadataModal = signal(false);
  /** The Add book sheet, open to add another edition of this book. */
  readonly showAddEdition = signal(false);
  showDeleteConfirm = signal(false);
  pendingStatus = signal<'notstarted' | 'reading' | 'finished' | null>(null);
  deleting = signal(false);

  /**
   * A long review (issue #159). Null until the review has been MEASURED — see
   * `measureReviewOverflow`. Never derived from the review text itself.
   */
  reviewOverflows = signal<boolean | null>(null);

  /** True once the reader has opened this long review on this page visit. */
  isReviewExpanded = signal(false);

  /** The rendered review paragraph, measured to decide whether to collapse it. */
  @ViewChild('reviewText') reviewText?: ElementRef<HTMLElement>;
  /** The inline review editor's textarea, focused when the editor opens. */
  @ViewChild('reviewInput') reviewInput?: ElementRef<HTMLTextAreaElement>;

  /** True while the book's review is being written or edited on the page. */
  readonly isEditingReview = signal(false);
  /** The draft text the inline review editor edits. */
  reviewDraft = '';
  /** True when the book has a review to show and edit. */
  readonly hasReview = computed(() => !!this.store.book()?.personalReview?.trim());

  private reviewResizeObserver?: ResizeObserver;
  /** Reviews are keyed by id so switching book measures the new one, not the old. */
  private measuredReviewKey?: string;

  /**
   * Collapse decision for a long review (issue #159).
   *
   * This measures the rendered paragraph instead of counting characters, because
   * the same review is 16 lines at 718px and 49 lines at 320px. A ResizeObserver
   * re-runs it when the column changes width, so a review that fits on desktop
   * still collapses when the window narrows — and expands again when it grows.
   */
  constructor() {
    // Only the topics: the page shows no Brain sidebar, so no counts.
    this.brain.ensureTopicsLoaded();
    // The add-note field's [[ autocomplete offers the Brain's topics, kept
    // current by every change the cards make.
    effect(() => this.topicAutocomplete.setTopics(this.brain.topics()));
    this.noteActions.attach({
      replace: (note) => this.store.replaceNote(note),
      remove: (noteId) => this.store.removeNote(noteId),
    });
    // A capture that needs the person is brought into view here; elsewhere a message says so.
    effect(() => this.pageCaptures.shownBook.set(this.store.book()?.id ?? null));
    this.destroyRef.onDestroy(() => this.pageCaptures.shownBook.set(null));
    let waiting = 0;
    effect(() => {
      const now = this.pageCaptureJobs().filter((job) => job.state !== 'working').length;
      if (now > waiting) {
        afterNextRender(
          () => document.querySelector('.page-capture-job:has(button)')?.scrollIntoView?.({ block: 'center' }),
          { injector: this.injector },
        );
      }
      waiting = now;
    });
    // A capture saved in the background shows among the notes at once.
    effect(() => {
      const changed = this.pageCaptures.changed();
      untracked(() => {
        if (changed && changed.bookId === this.store.book()?.id) this.store.loadNotes(changed.bookId);
      });
    });
    this.libraryChanges
      .watch()
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.changePending.set(true));

    effect(() => {
      if (!this.changePending() || this.showMetadataModal() || this.deleting()) return;
      const id = this.store.book()?.id;
      if (!id) return;
      this.changePending.set(false);
      untracked(() => this.store.refreshInBackground(id));
    });

    effect(() => {
    const book = this.store.book();
    if (book) this.preferences.setActiveEditionId(book.workId, book.id);
    });

    // A long edition blurb starts collapsed again on the next edition; the hero
    // art's loaded/failed state is keyed to its URL, so it resets by itself.
    effect(() => {
      const id = this.store.book()?.id ?? null;
      if (id === this.heroArtBookId) return;
      this.heroArtBookId = id;
      untracked(() => this.isEditionDescriptionExpanded.set(false));
    });

    if (this.compactLayoutMedia?.addEventListener) {
      const onChange = (event: MediaQueryListEvent) => this.compactLayout.set(event.matches);
      this.compactLayoutMedia.addEventListener('change', onChange);
      this.destroyRef.onDestroy(() => this.compactLayoutMedia?.removeEventListener('change', onChange));
    }

    // Ask Nostos and the recent list name the open book from the one this page
    // already read, instead of each reading it again.
    effect(() => {
      const book = this.store.book();
      if (!book) return;
      this.assistantContext.provideBook(book);
      this.recentItems.recordBook(book);
    });

    effect(() => {
    const book = this.store.book();
    const review = book?.personalReview ?? null;
    // The review's own TEXT is the key, not its length: an edit that swaps one
    // review for another of the same length still changes how many lines it
    // occupies, and a length-only key would skip that re-measure.
    const key = book && review ? `${book.id}:${review}` : null;

    if (!key) {
      this.measuredReviewKey = undefined;
      this.reviewOverflows.set(null);
      this.isReviewExpanded.set(false);
      this.stopObservingReview();
      return;
    }

    // Only re-measure when the review itself changes; a resize re-measures via
    // the observer below, and re-reading the same book must not reset the
    // reader's "Show more" choice.
    if (key === this.measuredReviewKey) return;
    this.measuredReviewKey = key;
    this.isReviewExpanded.set(false);
    afterNextRender(() => this.measureReviewOverflow(), { injector: this.injector });
    });
  }

  /** A pending work link/unlink awaiting confirmation (issue #143). */
  pendingWorkAction = signal<PendingWorkAction | null>(null);

  /** The format a cover-less book's placeholder names. */
  readonly coverFormat = computed(() => bookCoverFormat(this.store.book()));

  /**
   * Editions that were on the front of the stack on this page, most recent
   * first. A switch puts the cover you leave straight behind the new front
   * one, like a card returned to the top of a deck, so no cover has to cross
   * another while the View Transition moves them.
   */
  private readonly recentFronts = signal<readonly string[]>([]);

  /**
   * The covers behind the active edition on the book page: up to two siblings,
   * with their own, a borrowed or a generated cover, offset 14px per step up and to the right. Editions that
   * were on the front earlier on this page come first (most recent nearest);
   * the rest keep a stable order (own cover first, format, then id). The active edition is
   * always the front cover, so a single-edition book draws no stack.
   */
  readonly coverBackLayers = computed<CoverBackLayer[]>(() => {
    const book = this.store.book();
    if (!book) return [];
    const names = new Map(
      this.editionSwitchOptions().map((option) => [option.id, editionOptionName(option)]),
    );
    const recent = this.recentFronts();
    const recency = (id: string) => {
      const index = recent.indexOf(id);
      return index === -1 ? recent.length : index;
    };
    const siblings = (book.otherEditions ?? [])
      .filter((edition) => edition.id !== book.id)
      .map((edition) => ({ edition, ...formatOf(edition) }))
      .sort((a, b) => {
        const ra = recency(a.edition.id);
        const rb = recency(b.edition.id);
        return ra - rb || Number(!a.edition.coverVersion) - Number(!b.edition.coverVersion) || a.format.localeCompare(b.format) || a.edition.id.localeCompare(b.edition.id);
      })
      .slice(0, COVER_STACK_MAX_BACK);
    const count = siblings.length;
    const editions = [book, ...(book.otherEditions ?? [])];
    return siblings.map(({ edition, format }, index) => {
      const depth = index + 1;
      return {
        id: edition.id,
        src: editionCoverImageUrl(edition.id, edition.coverVersion) ?? borrowedCoverUrl(editions, edition.id),
        name: names.get(edition.id) ?? format,
        title: edition.title ?? book.title,
        author: edition.author ?? book.author,
        format: bookCoverFormat(edition),
        depth,
        leftPx: depth * COVER_STACK_STEP_PX,
        topPx: (count - depth) * COVER_STACK_STEP_PX,
        viewTransitionName: coverViewTransitionName(edition.id),
      };
    });
  });

  /** How far the stack shifts up/right, as a CSS length (0px for a single cover). */
  readonly coverStackShift = computed(
    () => `${this.coverBackLayers().length * COVER_STACK_STEP_PX}px`,
  );

  /** The back cover sliding out of the stack on its way to the front, if any. */
  readonly pullingCoverId = signal<string | null>(null);
  /** True once that cover has lifted onto the stack (above the front cover). */
  readonly pulledCoverLifted = signal(false);
  protected readonly coverPullDuration = `${COVER_PULL_MS}ms`;
  protected readonly coverLiftDuration = `${COVER_LIFT_MS}ms`;

  /** The front cover's stable View Transition name (follows the edition). */
  readonly frontCoverTransitionName = computed(() => {
    const id = this.store.book()?.id;
    return id ? coverViewTransitionName(id) : null;
  });

  /** Editions summary for the About the book block: count plus their names. */
  readonly editionsSummary = computed(() => {
    const options = this.editionSwitchOptions();
    if (options.length === 0) return '1 edition';
    return `${options.length} ${options.length === 1 ? 'edition' : 'editions'}: ${options
      .map(editionOptionName)
      .join(', ')}`;
  });

  /** The pages/duration figure for this edition, or null when unset. */
  readonly editionExtent = computed<string | null>(() => {
    const book = this.store.book();
    if (!book) return null;
    if (this.isAudioBook(book)) return book.duration?.trim() || null;
    return book.pageCount ? String(book.pageCount) : null;
  });

  /** This edition's ISBN or ASIN, labelled by format, or null when unset. */
  readonly editionIdentifier = computed<{ label: 'ASIN' | 'ISBN'; value: string } | null>(() => {
    const book = this.store.book();
    if (!book) return null;
    const audio = this.isAudioBook(book);
    const value = (audio ? book.asin : book.isbn)?.trim();
    return value ? { label: audio ? 'ASIN' : 'ISBN', value } : null;
  });

  /** True when This edition has at least one row to show (empty rows are hidden). */
  readonly hasEditionRows = computed(() => {
    const book = this.store.book();
    if (!book) return false;
    return !!(
      book.editionTitle ||
      book.editionSubtitle ||
      book.edition ||
      book.translator ||
      book.editor ||
      (this.isAudioBook(book) && book.narrator) ||
      book.publisher ||
      book.placeOfPublication ||
      this.editionIdentifier() ||
      book.language ||
      book.source ||
      this.collectionNames().length
    );
  });

  /** This edition's own blurb, shown only when it differs from the book's. */
  readonly editionDescription = computed(() => {
    const description = this.store.book()?.editionDescription;
    return description?.trim() ? description : null;
  });

  /** Collection names for this edition's row (unknown ids are skipped). */
  readonly collectionNames = computed(() => {
    const book = this.store.book();
    return book ? this.getCollectionNames(book) : [];
  });

  /** Phone-width layout (<= 900px) moves "This edition" under the action strip. */
  private readonly compactLayoutMedia =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(COMPACT_LAYOUT_QUERY)
      : null;
  readonly compactLayout = signal(this.compactLayoutMedia?.matches ?? isCompactLayout());

  /** Previous edition whose "About this edition" expansion was reset. */
  private heroArtBookId: string | null | undefined = undefined;

  /** The delete confirmation's words; a linked book is only removed from Nostos. */
  deleteCopy = computed(() => bookDeleteCopy(this.store.book()?.title, this.isLinkedExternally()));

  /**
   * URL for the hero band's art layers. Prefers the 640px thumbnail: the art is
   * defocused to the point where detail is irrelevant, and this keeps two
   * full-bleed layers cheap. Null when no edition has a cover, which drops the
   * band back to a gradient.
   */
  readonly heroArtUrl = computed<string | null>(() => resolveBookCover(this.store.book(), 640).src);

  /**
   * The hero art's state is keyed to the URL that reported it: switching to
   * another edition changes the cover URL, so the new art starts fresh (not
   * failed and not already faded in) without any reset bookkeeping.
   */
  private readonly heroArtFailedUrl = signal<string | null>(null);
  private readonly heroArtLoadedUrl = signal<string | null>(null);

  /** True when the hero's decorative cover art failed to load — the band falls back to flat colour. */
  readonly heroArtFailed = computed(() => {
    const url = this.heroArtUrl();
    return !!url && this.heroArtFailedUrl() === url;
  });

  /**
   * True once the hero art has painted, so the band can fade it in.
   *
   * The art is a 128 KB webp. Measured on a throttled phone-class connection it
   * lands **~1.7 s after** the page's entrance fade has finished — i.e. it drops
   * into an already-visible, already-opaque band, which reads as a jolt rather
   * than as the entrance. On localhost the file is ready before the first frame,
   * so the defect is invisible there and only shows up on a real device.
   */
  readonly heroArtLoaded = computed(() => {
    const url = this.heroArtUrl();
    return !!url && this.heroArtLoadedUrl() === url;
  });

  onHeroArtError(): void {
    const url = this.heroArtUrl();
    if (url) this.heroArtFailedUrl.set(url);
  }

  onHeroArtLoad(): void {
    const url = this.heroArtUrl();
    if (url) this.heroArtLoadedUrl.set(url);
  }


  /** The full-size cover, this edition's or a sibling's, under its version so the browser can keep it. */
  readonly cover = computed(() => resolveBookCover(this.store.book()));

  newNote = model<string>('');
  /** The new note's pill topics (issue #1448). */
  readonly newNoteTopics = signal<readonly string[]>([]);
  readonly newNoteReady = computed(() => !draftIsEmpty({ words: this.newNote(), topics: [...this.newNoteTopics()] }));

  /**
   * The status of the edition on this page, from its own progress alone. The
   * Library lists a book by the status of all its editions together; this page
   * says where this copy stands (see `bookReadingStatusOf`).
   */
  private readonly bookStatus = computed(() => bookReadingStatusOf(this.store.book()));

  /** The status chip's label and colour. */
  readonly readingStatus = computed<{ label: string; modifier: string }>(() => {
    const status = this.bookStatus().status;
    return { label: READING_STATUS_LABEL[status], modifier: status === 'notstarted' ? 'not-started' : status };
  });

  // Template Refs for hidden file inputs
  @ViewChild('coverInput') coverInput!: ElementRef<HTMLInputElement>;
  @ViewChild('fileInput') fileInput!: ElementRef<HTMLInputElement>;

  /**
   * Measures the review paragraph and sets `reviewOverflows`.
   *
   * `scrollHeight` is the only honest source here: it KEEPS reporting the full
   * content height while the clamp is clipping the visible box, so the paragraph
   * can be measured in the collapsed state and nothing has to be shown expanded
   * first. Verified on the live Devils review (410px of content, a 307px clamped
   * box, `scrollHeight` still 410) and against every clamp arrangement — the
   * clamp on a wrapper, directly on the paragraph, `-webkit-line-clamp` and
   * `max-height`. Measuring a clone, or releasing and reapplying the clamp, is
   * therefore unnecessary: there is no flicker to avoid.
   */
  private measureReviewOverflow(): void {
    const el = this.reviewText?.nativeElement;
    if (!el) {
      // The paragraph is not in the DOM (no review, or the block is not
      // rendered yet). Stay undecided rather than guessing from the text.
      this.reviewOverflows.set(null);
      return;
    }

    this.reviewOverflows.set(this.reviewLineCount(el) > REVIEW_COLLAPSE_LINES);
    this.observeReview(el);
  }

  /** The review's full rendered height expressed in lines. */
  private reviewLineCount(el: HTMLElement): number {
    const cs = getComputedStyle(el);
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.6;
    return lh > 0 ? el.scrollHeight / lh : 0;
  }

  /** Re-measures when the review's box changes width (see `observeReview`). */
  private observedReviewWidth?: number;

  /**
   * Re-measure when the review's own box changes SIZE. The column changes width
   * across the responsive breakpoints, and a fixed line threshold is a different
   * pixel height at each width, so the verdict has to be re-taken on resize.
   *
   * Re-entrancy, named because it is the trap here: the observer also fires for
   * the height change our own clamp causes. Measured `scrollHeight` ignores the
   * clamp (above), so that delivery recomputes the SAME verdict, the signal does
   * not change, and it settles on the second pass instead of looping. The width
   * comparison is a second belt-and-braces guard for the same thing.
   * Always disconnects first: `@ViewChild` hands back a NEW element when the
   * review changes, and an observer left on the old one would keep re-measuring
   * a detached node.
   */
  private observeReview(el: HTMLElement): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.reviewResizeObserver?.disconnect();
    this.observedReviewWidth = el.clientWidth;
    this.reviewResizeObserver = new ResizeObserver(() => {
      const current = this.reviewText?.nativeElement;
      if (!current || current.clientWidth === this.observedReviewWidth) return;
      this.observedReviewWidth = current.clientWidth;
      this.reviewOverflows.set(this.reviewLineCount(current) > REVIEW_COLLAPSE_LINES);
    });
    this.reviewResizeObserver.observe(el);
  }

  private stopObservingReview(): void {
    this.reviewResizeObserver?.disconnect();
    this.reviewResizeObserver = undefined;
    this.observedReviewWidth = undefined;
  }

  ngOnDestroy(): void {
    this.stopObservingReview();
  }

  readonly externalMediaLookup = effect((onCleanup) => {
    const supported = this.capabilities.supportsExternalMediaLibraries();
    const book = this.store.book();
    if (!supported || !book?.hasFile) {
      this.externalMedia.set(null);
      return;
    }

    const lookup = this.externalMediaApi.book(book.id).subscribe({
      next: (state) => this.externalMedia.set(state),
      // The page works without this: it only loses the linked-file wording.
      error: () => this.externalMedia.set(null),
    });
    onCleanup(() => lookup.unsubscribe());
  });

  ngOnInit(): void {
    // Scoped to this page's lifetime: `paramMap` is a replaying stream on the
    // router's own subject, so an unsubscribed binding survives the page and
    // keeps loading books into a destroyed store as the person moves on.
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      const id = params.get('id');
      if (id) {
        this.routeBookId = id;
        this.notesExpanded.set(false);
        this.isEditingReview.set(false);
        this.reviewDraft = '';
        // A rating row asked for but never used goes with the page it was asked on.
        this.ratingRowFor.set(null);
        this.store.loadAllData(id);
      }
    });
  }

  /** "Try again" after the book failed to load. */
  retryLoad(): void {
    if (this.routeBookId) this.store.retry(this.routeBookId);
  }

  /** The book the route asked for, kept for "Try again". */
  private routeBookId: string | null = null;

  // --- UI Actions (Delegating to Store) ---

  toggleFavorite() {
    this.store.toggleFavorite();
  }
  toggleFinished() {
    this.store.toggleFinished();
  }
  onRate(rating: number) {
    this.store.rate(rating);
  }

  /** Opens the inline review editor, seeded with the existing review when there is one. */
  startReviewEdit(): void {
    this.reviewDraft = this.store.book()?.personalReview ?? '';
    this.isEditingReview.set(true);
    afterNextRender(() => this.reviewInput?.nativeElement?.focus(), { injector: this.injector });
  }

  cancelReviewEdit(): void {
    this.isEditingReview.set(false);
    this.reviewDraft = '';
  }

  /** Saves through the store's optimistic write; an empty review clears it. */
  saveReview(): void {
    const draft = this.reviewDraft;
    this.isEditingReview.set(false);
    this.reviewDraft = '';
    this.store.saveReview(draft);
  }

  /** The reading status choices, in the order a book moves through them. */
  readonly statusOptions: readonly DropdownOption[] = [
    { value: 'notstarted', label: READING_STATUS_LABEL.notstarted, icon: 'circle-dashed' },
    { value: 'reading', label: READING_STATUS_LABEL.reading, icon: 'book-open' },
    { value: 'finished', label: READING_STATUS_LABEL.finished, icon: 'check-circle' },
  ];

  /** How far in, shown inside the Reading pill ("70%"). Only while reading:
   *  "Finished · 100%" would say the same thing twice. It is the edition on
   *  screen's when that one is being read, else the one read most recently. */
  readonly statusDetail = computed(() => {
    const { status, percent } = this.bookStatus();
    return status === 'reading' && percent ? `${percent}%` : null;
  });

  /** The restore offer after a large progress jump, or null when none/expired. */
  readonly preJumpOffer = computed(() => preJumpOfferOf(this.store.book()));

  /** When this edition was last opened ("3 Nov 2026") while it is being read,
   *  else null. The Library card leaves this out; this page carries it. */
  readonly lastReadLabel = computed(() => {
    if (this.bookStatus().status !== 'reading') return null;
    return formatNostosDate(this.store.book()?.lastReadAt) || null;
  });

  /** The day this edition was finished (yyyy-mm-dd, local), or null. */
  readonly finishedDate = computed(() => {
    const at = this.store.book()?.finishedAt;
    if (!at) return null;
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });

  /** Today (yyyy-mm-dd, local): the date picker's latest day. */
  readonly today = (() => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  })();

  onFinishedDateChange(value: string): void {
    this.store.setFinishedDate(value);
  }

  // --- PAPER BOOK PAGE (issue #1091) ---

  /** True on a paper book's page, where the page stepper shows. */
  readonly isPaperBook = computed(() => this.store.book()?.type === 'physical');

  /** The page the reader is at, or null before one is set. */
  readonly paperPage = computed(() => readPaperPage(this.store.book()?.lastLocation));

  readonly paperPageCount = computed(() => {
    const count = this.store.book()?.pageCount;
    return count && count > 0 ? count : null;
  });

  stepPaperPage(delta: number): void {
    const current = this.paperPage();
    // The first + from no page opens the book at page 1.
    const next = current === null ? 1 : current + delta;
    this.store.setPaperPage(next);
  }

  /** Enter or blur in the page field. An empty or zero entry changes nothing. */
  commitPaperPage(input: HTMLInputElement): void {
    const typed = Number.parseInt(input.value, 10);
    if (!Number.isFinite(typed) || typed < 1) {
      input.value = this.paperPage()?.toString() ?? '';
      return;
    }
    if (typed !== this.paperPage()) this.store.setPaperPage(typed);
    // Show the clamped value even when the store kept the same page.
    input.value = this.paperPage()?.toString() ?? '';
  }

  // --- PHOTO QUOTE (issue #1292) ---

  /** The photographed page, while its quote is being picked. */
  readonly photoQuotePhoto = signal<Blob | null>(null);
  readonly photoQuoteLanguage = computed(() => tesseractLanguage(this.store.book()?.language));

  private readonly pageCaptures = inject(PageCaptureService);
  private readonly aiStatus = inject(AssistantStatusService);
  /** The server can run AI and the person has it on. */
  private readonly aiReady = computed(() => this.aiStatus.available() && this.preferences.assistantEnabled());

  /**
   * Paper always. An ebook too when AI can match the page, for reading the
   * paper copy of a book that is here as a file (issue #2078).
   */
  readonly canPhotoQuote = computed(
    () => this.isPaperBook() || (this.aiReady() && this.store.book()?.type === 'ebook' && !!this.store.book()?.hasFile),
  );

  /** The photo being read while the person says what to keep. */
  readonly pageReading = signal<PageReading | null>(null);
  /** What the manual screen starts from, when it follows a capture. */
  readonly photoQuoteWords = signal('');
  readonly photoQuoteReading = signal<Promise<OcrWord[]> | null>(null);
  readonly photoQuoteJob = signal<PageCaptureJob | null>(null);

  readonly pageCaptureJobs = computed(() =>
    this.pageCaptures.jobs().filter((job) => job.bookId === this.store.book()?.id),
  );

  @ViewChild('photoQuoteInput') photoQuoteInput?: ElementRef<HTMLInputElement>;

  /** Opens the camera on a phone, the file picker elsewhere. */
  takePhotoQuote(): void {
    const input = this.photoQuoteInput?.nativeElement;
    if (!input) return;
    input.value = '';
    input.click();
  }

  onPhotoQuoteChosen(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Cleared at once, so picking the same photo again is still a change.
    input.value = '';
    if (!file) return;
    if (this.aiReady()) {
      this.closePhotoQuote();
      this.pageReading.set(this.pageCaptures.read(file, this.photoQuoteLanguage()));
      return;
    }
    this.photoQuoteReading.set(null);
    this.photoQuotePhoto.set(file);
  }

  closePhotoQuote(): void {
    this.photoQuotePhoto.set(null);
    this.photoQuoteWords.set('');
    this.photoQuoteReading.set(null);
    this.photoQuoteJob.set(null);
  }

  /** Photo and words are in: the person reads on, Nostos does the rest. */
  capturePage(said: PageCaptureWords): void {
    const reading = this.pageReading();
    const book = this.store.book();
    this.pageReading.set(null);
    if (!reading || !book) return;
    void this.pageCaptures.capture(reading, {
      bookId: book.id,
      words: said.words,
      spoken: said.spoken,
      typedPage: said.page,
      currentPage: this.paperPage(),
      pageCount: this.paperPageCount(),
      paper: this.isPaperBook(),
    });
  }

  /** The manual selection, with the photo already read and the words kept. */
  photoQuoteByHand(words: string): void {
    const reading = this.pageReading();
    this.pageReading.set(null);
    if (reading) this.openPhotoQuote(reading, words);
  }

  finishCaptureByHand(job: PageCaptureJob): void {
    this.photoQuoteJob.set(job);
    this.openPhotoQuote(job.reading, job.words);
  }

  discardCapture(job: PageCaptureJob): void {
    this.pageCaptures.discard(job);
  }

  /** The capture whose quote is being compared with its photo. */
  readonly checkingCapture = signal<PageCaptureJob | null>(null);

  captureChecked(job: PageCaptureJob, quote: string): void {
    this.checkingCapture.set(null);
    this.pageCaptures.checked(job, quote);
  }

  readCaptureWithAi(job: PageCaptureJob): void {
    this.pageCaptures.readWithAi(job);
  }

  private openPhotoQuote(reading: PageReading, words: string): void {
    this.photoQuoteWords.set(words);
    this.photoQuoteReading.set(reading.words);
    this.photoQuotePhoto.set(reading.photo);
  }

  savePhotoQuote(quote: PhotoQuote): void {
    this.store.addPhotoQuote(quote, () => {
      const job = this.photoQuoteJob();
      if (job) this.pageCaptures.discard(job);
      this.closePhotoQuote();
    });
  }

  /** The current status as a dropdown value. */
  readonly statusValue = computed(() => {
    const modifier = this.readingStatus().modifier;
    return modifier === 'not-started' ? 'notstarted' : modifier;
  });

  selectStatusOption(target: string): void {
    if (target !== 'notstarted' && target !== 'reading' && target !== 'finished') return;
    if (target === this.statusValue()) return;
    // Only a reset discards something (the saved position), so only it asks.
    // Finished and Reading are one tap, as in the Library.
    if (target === 'notstarted') this.pendingStatus.set(target);
    else this.store.setFinished(target === 'finished');
  }

  /**
   * The reset question, for the shared confirm modal. A book with several
   * editions starts over in all of them, and the question says how many.
   */
  readonly statusConfirm = computed<StatusConfirmCopy | null>(() => {
    if (this.pendingStatus() !== 'notstarted') return null;
    const others = this.store.book()?.otherEditions?.length ?? 0;
    const place =
      others === 0
        ? 'clear your saved page position'
        : `clear your place in ${others === 1 ? 'both editions' : `all ${others + 1} editions`} of this book`;
    return {
      heading: 'Reset to not started?',
      description:
        `This will override your current progress and ${place}. ` +
        'The next time you open this book, it will start from the beginning.',
      confirmLabel: 'Reset progress',
      tone: 'danger',
    };
  });

  cancelStatusChange(): void {
    if (this.store.resettingProgress()) return;
    this.pendingStatus.set(null);
  }

  /** Stays open until the server answers; the store toasts the outcome. */
  confirmStatusChange(): void {
    if (this.pendingStatus() !== 'notstarted' || this.store.resettingProgress()) return;
    this.store.resetProgress(() => this.pendingStatus.set(null));
  }

  /** The page a paper-book note is saved at: what was typed, else the current page. */
  readonly newNotePageText = signal<string | null>(null);
  readonly newNotePage = computed(() => this.newNotePageText() ?? this.paperPage()?.toString() ?? '');

  addNote(): void {
    if (!this.newNoteReady()) return;
    const draft = draftToSave({ words: this.newNote(), topics: [...this.newNoteTopics()] });
    const page = this.isPaperBook() ? parsePaperPage(this.newNotePage()) : null;
    this.store.addNote(
      draft.words,
      () => {
        this.newNote.set('');
        this.newNoteTopics.set([]);
        this.newNotePageText.set(null);
        this.brain.refresh();
      },
      draft.topics,
      page,
    );
  }

  /** True while the cover-remove question is up (asked through ConfirmModal). */
  readonly coverDeletePending = signal(false);

  // --- MANUAL WORK MEMBERSHIP (issue #143) ---
  // The surface itself is a modal (EditionsModal); this component owns the state
  // and the mutations, keeping work membership out of the Edit Book form, whose
  // Save/Cancel contract cannot express an immediate relationship change.

  /** Whether the editions & works modal is up. */
  readonly showEditionsModal = signal(false);

  /** Whether the hero Edit chooser is open. */

  /**
   * A name for an edition that arrived without one. Defensive only: every server
   * response carries `title` now, but a cached/older payload must not render the
   * detach row as a blank line.
   */
  private getEditionTitleOrFallback(edition: EditionSummaryDto): string {
    const format = edition.format?.trim().toUpperCase();
    return format ? `${UNKNOWN_BOOK} (${format})` : UNKNOWN_BOOK;
  }

  /** Search text for the "link another book" picker. */
  readonly linkQuery = signal('');

  /**
   * Every book in the current work, current book included.
   *
   * Each sibling is named from its OWN summary (`title`/`author`), which is why
   * those fields were added to `EditionSummaryDto`: an unlink row reading the
   * current book's title would name the wrong book as the one being detached.
   */
  readonly workMembers = computed<WorkMember[]>(() => {
    const book = this.store.book();
    if (!book) return [];

    const current: WorkMember = {
      id: book.id,
      title: book.title,
      author: book.author,
      format: this.getEditionLabel(book),
      formatIcon: this.getEditionConcept(book.type, this.getEditionLabel(book)),
    };
    const others = (book.otherEditions ?? []).map<WorkMember>((edition) => ({
      id: edition.id,
      title: edition.title?.trim() || this.getEditionTitleOrFallback(edition),
      author: edition.author ?? null,
      format: this.getSummaryEditionLabel(edition),
      formatIcon: this.getEditionConcept(edition.type, this.getSummaryEditionLabel(edition)),
    }));
    return [current, ...others];
  });

  /**
   * The hero edition switcher, the one place to switch edition (issue #1062)
   * and the only list of the work's editions on the page. Empty for a
   * single-edition book, so nothing renders. Labels and order: #1086.
   */
  readonly editionSwitchOptions = computed(() => buildEditionSwitchOptions(this.store.book()));

  // --- EDITION RATING AND REVIEW ---
  // The rating, favourite and review are the book's, so they do not move when
  // another edition is opened. An edition may hold a rating of its own (the
  // narration, for an audiobook): a quiet exception that appears on the page
  // only once it is set, or asked for from the edition menu.

  /** The edition whose rating row was asked for and has no rating yet. */
  private readonly ratingRowFor = signal<string | null>(null);

  /** The row's label: "Narration" or "This edition". */
  readonly editionRatingLabel = computed(() => {
    const noun = editionRatingNoun(this.store.book()?.type ?? '');
    return noun === 'narration' ? 'Narration' : 'This edition';
  });

  /** The row under the verdict: once rated, it stays; asked for, it stays until the page is left. */
  readonly editionRatingShown = computed(() => {
    const book = this.store.book();
    return (
      this.editionSwitchOptions().length > 0 &&
      !!book &&
      ((book.editionRating ?? 0) > 0 || this.ratingRowFor() === book.id)
    );
  });

  /** The menu's last row, or none for a single-edition book. */
  readonly editionRatingAction = computed<EditionRatingAction | null>(() => {
    const book = this.store.book();
    if (!book || this.editionSwitchOptions().length === 0) return null;
    const audio = this.isAudioBook(book);
    if ((book.editionRating ?? 0) > 0) {
      return { label: audio ? 'Clear narration rating' : 'Clear edition rating' };
    }
    return { label: audio ? 'Rate the narration' : 'Rate this edition' };
  });

  /** The menu's rating row: reveals the stars, or clears the rating and hides them. */
  editionRatingActionChosen(): void {
    const book = this.store.book();
    if (!book) return;
    if ((book.editionRating ?? 0) > 0) {
      this.store.rateEdition(0);
      this.ratingRowFor.set(null);
    } else {
      this.ratingRowFor.set(book.id);
    }
  }

  onRateEdition(rating: number): void {
    this.store.rateEdition(rating);
  }

  /**
   * Reviews that editions keep of their own, which happens when books that
   * disagreed were grouped. Every edition's, the one on screen included.
   */
  readonly editionReviews = computed(() => {
    const book = this.store.book();
    if (!book) return [];
    const others = book.otherEditions ?? [];
    const formats = new Map<string, BookFormat>([
      [book.id, formatOf(book)],
      ...others.map((edition): [string, BookFormat] => [edition.id, formatOf(edition)]),
    ]);
    const reviews = [
      { id: book.id, text: book.editionReview ?? '' },
      ...others.map((edition) => ({ id: edition.id, text: edition.personalReview ?? '' })),
    ];
    return reviews
      .filter((review) => review.text.trim() !== '')
      .map((review) => ({ ...review, ...formats.get(review.id)! }));
  });

  removeEditionReview(editionId: string): void {
    this.store.removeEditionReview(editionId);
  }

  /**
   * Candidates with their format named. A work of several editions has no one
   * format, so it keeps its "N editions" count instead.
   */
  readonly linkCandidates = computed<LinkCandidate[]>(() =>
    this.store.linkCandidates().map((candidate) => {
      if (!candidate.type || (candidate.editionCount ?? 1) > 1) return candidate;
      const format = this.buildEditionLabel(candidate.type, candidate.fileName);
      return { ...candidate, format, formatIcon: this.getEditionConcept(candidate.type, format) };
    }),
  );

  /** Open the membership modal, loading candidates for the picker. */
  openEditions(): void {
    this.showEditionsModal.set(true);
    // Candidates are fetched on open, so a book-detail visit never costs a
    // library query it does not need.
    this.store.loadLinkCandidates(this.linkQuery());
  }

  closeEditions(): void {
    if (this.store.linkingWork()) return;
    this.showEditionsModal.set(false);
  }

  onLinkQueryChange(query: string): void {
    this.linkQuery.set(query);
    this.store.loadLinkCandidates(query);
  }

  /** A link always merges whole groups, so confirm what will actually happen. */
  askLink(candidate: LinkableBookDto, suggested = false): void {
    const current = this.store.book();
    if (!current) return;

    const groupSize = candidate.editionCount ?? 1;
    const merge = groupSize > 1 || (current.editionCount ?? 1) > 1;
    this.pendingWorkAction.set({
      kind: 'link',
      bookId: candidate.id,
      label: candidate.title,
      merge,
      suggested,
    });
  }

  /** Splitting a book out of a group is worth confirming too. */
  askUnlink(member: WorkMember): void {
    this.pendingWorkAction.set({ kind: 'unlink', bookId: member.id, label: member.title, merge: false });
  }

  cancelWorkAction(): void {
    if (this.store.linkingWork()) return;
    this.pendingWorkAction.set(null);
  }

  confirmWorkAction(): void {
    const action = this.pendingWorkAction();
    if (!action || this.store.linkingWork()) return;

    const done = () => this.pendingWorkAction.set(null);
    if (action.kind === 'link') this.store.linkToWork(action.bookId, done);
    else this.store.unlinkFromWork(action.bookId, done);
  }

  /** Composed here so the shared confirm modal stays generic. */
  workActionHeading = computed(() => {
    const action = this.pendingWorkAction();
    if (!action) return '';
    if (action.suggested) return `Group with “${action.label}”?`;
    return action.kind === 'link'
      ? `Link “${action.label}” to this edition set?`
      : `Unlink “${action.label}”?`;
  });

  workActionDescription = computed(() => {
    const action = this.pendingWorkAction();
    if (!action) return '';
    if (action.kind === 'unlink') {
      return (
        'This edition becomes a book of its own. It keeps its file, reading progress, notes and collections, ' +
        "and gets a copy of this book's rating, favourite and review, unless it has a rating or review of its own."
      );
    }
    const lead = action.suggested ? 'This looks like the same book. ' : '';
    const combined =
      "Their rating, favourite and review are combined into the book's; a rating or review that differs stays with its edition.";
    return action.merge
      ? lead +
          'Both edition sets and everything already grouped with them become one book. ' +
          `Every edition keeps its file, progress, notes and collections. ${combined}`
      : `${lead}Both books become editions of one book. Each keeps its file, progress, notes and collections. ${combined}`;
  });

  // --- File Actions ---

  onCoverSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) this.store.uploadCover(file);
  }

  deleteCover() {
    if (!this.store.book()?.coverUrl) return;
    this.coverDeletePending.set(true);
  }

  cancelCoverDelete(): void {
    if (this.store.removingCover()) return;
    this.coverDeletePending.set(false);
  }

  confirmCoverDelete(): void {
    if (!this.coverDeletePending()) return;
    this.store.deleteCover(() => this.coverDeletePending.set(false));
  }

  onFileUploadSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file && !this.store.isImporting()) this.store.uploadFile(file);
  }

  openDeleteConfirm(): void {
    if (this.deleting()) return;
    this.closeMetadataModal();
    this.showDeleteConfirm.set(true);
  }

  cancelDeleteConfirm(): void {
    if (this.deleting()) return;
    this.showDeleteConfirm.set(false);
  }

  /**
   * Deletes the current book after an explicit in-app confirmation, then returns to
   * the Library. A local pending signal guards against duplicate submissions.
   */
  confirmDeleteBook(): void {
    const b = this.store.book();
    if (!b || this.deleting()) return;

    this.deleting.set(true);
    this.booksService
      .delete(b.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toast.success(bookDeletedToast(b.title, this.isLinkedExternally()));
          this.showDeleteConfirm.set(false);
          void this.router.navigate(['/library']);
        },
        error: () => {
          this.deleting.set(false);
          this.toast.error('Could not delete the book');
        },
      });
  }

  deleteBook(): void {
    this.openDeleteConfirm();
  }

  // --- Navigation & Helpers ---

  switchEdition(id: string): void {
    const current = this.store.book();
    // One shuffle at a time: a click while a cover is sliding out is ignored.
    if (current?.id === id || this.pullingCoverId() !== null) return;
    this.preferences.setActiveEditionId(current?.workId, id);
    if (current) {
      this.recentFronts.update((ids) => [current.id, ...ids.filter((x) => x !== id && x !== current.id)]);
    }
    const sameWork = !!current?.otherEditions?.some((edition) => edition.id === id);
    const canTransition =
      sameWork &&
      typeof document !== 'undefined' &&
      typeof document.startViewTransition === 'function' &&
      !prefersReducedMotion();
    if (!canTransition) {
      void this.router.navigate(['/library', id]);
      return;
    }
    void this.moveCoverToFront(id);
  }

  /**
   * The card shuffle: the chosen back cover slides out from behind the stack
   * and lifts onto it, then a View Transition carries it to the front while
   * the old front cover settles straight behind it (see the `edition-cover`
   * rules in styles.css). The lift happens here, in the page, so the card is
   * already on top when the transition begins and never pops over the stack.
   */
  private async moveCoverToFront(id: string): Promise<void> {
    const book = this.store.book();
    const siblings = book?.otherEditions ?? [];
    const edition = siblings.find((sibling) => sibling.id === id);
    const art = decodeImage(
      editionCoverImageUrl(id, edition?.coverVersion) ??
        borrowedCoverUrl(book ? [book, ...siblings] : siblings, id),
    );
    if (this.coverBackLayers().some((back) => back.id === id)) {
      // An edition chosen from the switcher may have no card in the stack;
      // it simply arrives at the front.
      this.pullingCoverId.set(id);
      await delay(COVER_PULL_MS);
      this.pulledCoverLifted.set(true);
      await Promise.all([delay(COVER_LIFT_MS), art]);
    } else {
      await art;
    }
    // The old page is captured now, with the chosen cover pulled out; the
    // callback navigates and holds the old snapshot until the sibling edition
    // has landed and rendered (named layers morph; the rest swaps).
    const arrived = this.waitForBookId(id);
    const transition = document.startViewTransition(async () => {
      this.endCoverPull();
      const navigation = this.router.navigate(['/library', id]);
      await Promise.allSettled([navigation, arrived]);
    });
    // A skipped transition never runs the callback on some engines' paths;
    // never leave the cover hanging out of the stack.
    void transition?.finished?.finally(() => this.endCoverPull());
  }

  private endCoverPull(): void {
    this.pullingCoverId.set(null);
    this.pulledCoverLifted.set(false);
  }

  /** Resolves once the store shows the edition with this id (or fails/times out). */
  private waitForBookId(id: string): Promise<void> {
    return new Promise((resolve) => {
      const started = Date.now();
      const check = () => {
        if (
          this.store.book()?.id === id ||
          this.store.error() !== null ||
          Date.now() - started > 4000
        ) {
          // One frame lets Angular paint the new edition before the browser
          // captures it. The timer still resolves in a hidden tab, where rAF
          // never fires.
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => resolve());
          }
          setTimeout(resolve, 50);
          return;
        }
        setTimeout(check, 16);
      };
      check();
    });
  }

  /** Expand/collapse the edition's own blurb ("About this edition"). */
  toggleEditionDescription(): void {
    this.isEditionDescriptionExpanded.update((expanded) => !expanded);
  }

  getEditionLabel(book: Book): string {
    return this.buildEditionLabel(
      book.type,
      book.fileName,
      undefined,
      book.duration,
      book.narrator,
      book.edition,
    );
  }

  getSummaryEditionLabel(edition: EditionSummaryDto): string {
    return this.buildEditionLabel(
      edition.type,
      edition.fileName,
      edition.format,
      edition.duration,
      edition.narrator,
      edition.edition,
    );
  }

  /** The format concept for a member row's icon, read from the same label the row shows. */
  private getEditionConcept(type: string, label: string): WorkMember['formatIcon'] {
    const normalizedType = type.toLowerCase();
    if (normalizedType === 'audiobook' || normalizedType === 'audio') return 'audiobook';
    if (normalizedType === 'physical') return 'physical';
    return label.startsWith('PDF') ? 'pdf' : 'ebook';
  }

  private buildEditionLabel(
    type: string,
    fileName?: string | null,
    format?: string,
    duration?: string | null,
    narrator?: string | null,
    edition?: string | null,
  ): string {
    const isAudio = formatOf({ type }).concept === 'audiobook';
    const label = formatOf({ type, format, fileName }).format;

    const details = isAudio
      ? [duration, narrator, edition]
      : [edition];
    const detailText = details.filter((detail): detail is string => !!detail?.trim()).join(', ');

    return detailText ? `${label} (${detailText})` : label;
  }

  /** The review is only collapsible once it has been measured as overflowing. */
  readonly isReviewCollapsible = computed(() => this.reviewOverflows() === true);

  /** The clamp applies only while a long review is collapsed. */
  readonly isReviewClamped = computed(() => this.reviewOverflows() === true && !this.isReviewExpanded());

  /**
   * Expand/collapse a long review. Local presentation state ONLY — the stored
   * review is never truncated, rewritten or refetched (issue #159).
   */
  toggleReview(): void {
    if (!this.isReviewCollapsible()) return;
    this.isReviewExpanded.update((expanded) => !expanded);
  }

  toggleDescription() {
    this.isDescriptionExpanded.update((v) => !v);
  }
  openMetadataModal() {
    if (this.store.book()) this.showMetadataModal.set(true);
  }
  closeMetadataModal() {
    this.showMetadataModal.set(false);
  }

  openAddEdition(): void {
    if (this.store.book()) this.showAddEdition.set(true);
  }

  /** The book stays on screen; its switcher and cover stack pick up the new edition. */
  onEditionAdded(): void {
    const id = this.store.book()?.id;
    if (id) this.store.refreshInBackground(id);
  }

  onBookUpdated(updatedBook: Book): void {
    const before = this.store.book();
    this.store.book.set(updatedBook);

    // Renaming never regroups by itself. When the new title and author now
    // look like another book's, offer the link and let the person confirm.
    if (before && (before.title !== updatedBook.title || before.author !== updatedBook.author)) {
      this.store.loadWorkSuggestion(updatedBook.id, (candidate) => this.askLink(candidate, true));
    }
  }

  /**
   * What a multi-track audiobook's download is: every track in one ZIP. Shown
   * on the button so a several-hundred-megabyte download is not a surprise.
   * Null for a single-file book, whose button needs no explanation.
   */
  downloadHint(book: Book | null): string | null {
    const tracks = book?.tracks;
    if (!tracks?.length) return null;
    const bytes = tracks.reduce((total, track) => total + track.bytes, 0);
    return `${tracks.length} tracks · ${formatBytes(bytes)}`;
  }

  downloadFile() {
    const id = this.store.book()?.id;
    // `noopener,noreferrer`: the opened document must not get a handle on this
    // one (or send it a referrer) just because the app asked for a download.
    if (id) window.open(bookFileDownloadUrl(id), '_blank', 'noopener,noreferrer');
  }

  openReader() {
    const id = this.store.book()?.id;
    if (id) this.router.navigate(['/read', id]);
  }

  triggerCoverPicker() {
    this.coverInput?.nativeElement.click();
  }

  triggerFilePicker() {
    if (this.store.isImporting() || this.store.uploadingFile()) return;
    this.fileInput?.nativeElement.click();
  }

  getCollectionName(id: string | null | undefined): string {
    if (!id) return '—';
    const col = this.store.collections().find((c) => c.id === id);
    return col ? col.name : '—';
  }

  /**
   * Every collection this book belongs to, by name. Membership is the set; a
   * collection that no longer exists is skipped rather than rendered as a dash.
   */
  getCollectionNames(book: Book): string[] {
    const byId = new Map(this.store.collections().map((c) => [c.id, c.name]));
    return (book.collectionIds ?? [])
      .map((id) => byId.get(id))
      .filter((name): name is string => !!name);
  }

  /**
   * TXT and MOBI files are accepted and kept for download, but the reader
   * cannot open them, so the page says so instead of offering "Read book".
   */
  isDownloadOnly(book: Book | null): boolean {
    return isDownloadOnlyBook(book);
  }

  isAudioBook(book: Book | null): boolean {
    return book?.type === 'audiobook';
  }
}
