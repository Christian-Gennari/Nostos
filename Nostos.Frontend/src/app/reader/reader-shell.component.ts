import { afterRenderEffect, DestroyRef, ChangeDetectorRef, Component, inject, Injector, OnInit, OnDestroy, signal, computed, effect, untracked, viewChild, ViewChild, ElementRef, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { PHONE_OR_TOUCH_QUERY } from '../ui/breakpoints';
import { ActivatedRoute, ParamMap, Router } from '@angular/router';
import { CommonModule, Location } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormsModule } from '@angular/forms';

// Services
import { BooksService } from '../core/services/books.service';
import { NotesService } from '../core/services/notes.service';
import { TopicAutocompleteService } from '../ui/topic-autocomplete-panel/topic-autocomplete.service';

// DTOs & Interfaces
import {
  CreateNoteDto,
  Note,
  formatAudioTime,
  importedNoteLocation,
  noteHasText,
  noteNeedsRepin,
  noteNavigationTarget,
} from '../core/dtos/note.dtos';
import { IReader, ReaderSearchState, ReaderSourceTarget, RepinAnchor, TocItem } from './reader.interface';
import { ReaderTimers } from './reader-timers';
import { ReaderOverlayFocus } from './reader-overlay-focus';
import { isAddNoteShortcut, isInteractiveTarget, isTypingTarget, pageActionForKey } from './reader-keyboard';
import { overlayKeyboardWhileReading } from './reader-keyboard-viewport';
import {
  DEFAULT_HIGHLIGHT_COLOUR,
  HighlightColour,
  noteHighlightColour,
  readHighlightColour,
  writeHighlightColour,
} from './highlight-colours';
import type { HighlightHit } from './highlight-hit';

// Components
import { IconButtonComponent } from '../ui/icon-button/icon-button.component';
import { ButtonComponent } from '../ui/button/button.component';
import {
  MenuComponent,
  MenuItemComponent,
  MenuSectionLabelDirective,
  MenuSeparatorDirective,
  MenuTriggerDirective,
} from '../ui/menu/menu.component';
import { PdfReader } from './pdf-reader/pdf-reader.component';
import { EpubReader } from './epub-reader/epub-reader.component';
import type { SelectionAnchor } from './selection-anchor';
import { AudioReader } from './audio-reader/audio-reader.component';
import { EditionSummaryDto } from '../core/dtos/book.dtos';
import { SwitchEditionDialog } from './switch-edition/switch-edition-dialog.component';
import { ListenDialog } from './listen/listen-dialog.component';
import { ReadDialog } from './read/read-dialog.component';
import { EditionPlaceKeeper, KeeperPlace, rememberSwitched } from './switch-edition/edition-place-keeper';
import { AlignmentService } from '../core/services/alignment.service';
import type { AlignmentLocatedResult } from '../core/dtos/alignment.dtos';
import {
  draftChanged,
  draftForNote,
  draftIsEmpty,
  draftToSave,
} from '../ui/note-composer/note-composer.component';
import { thoughtForDisplay } from '../ui/note-item/note-item.helpers';
import type { NoteItemEdit } from '../ui/note-item/note-item.component';
import { BrainNoteActionsService } from '../brain/brain-note-actions.service';
import { BrainNoteDialogsComponent } from '../brain/brain-note-dialogs.component';
import { BrainStateService } from '../brain/brain-state.service';
import { RecentItemsService } from '../ui/command-palette/recent-items.service';
import { BrainTopicSuggestionsService } from '../brain/brain-topic-suggestions.service';
import { ModalStack } from '../ui/modal-shell/modal-stack.service';
import { ConfirmModal } from '../ui/confirm-modal/confirm-modal.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { readReaderReturnOrigin } from '../core/navigation/studio-reader-navigation';
import { ToastService } from '../core/services/toast.service';
import { FinishEditionsService } from '../core/services/finish-editions.service';
import { bookReadingStatusOf } from '../core/reading-status';
import {
  clearedReaderSourceQueryParams,
  hasReaderSourceParams,
  parseReaderNavigationIntent,
  readerSourceQueryParams,
  type ReaderSourceQueryParams,
} from '../core/reader-link';
import { ReaderLookupSession } from './reader-lookup-session';
import {
  finishEditionsPrompt,
  finishTargetIds,
  markEditionsFinished,
  mergeFinishedUpdates,
} from '../core/finish-editions';
import type { Book } from '../core/dtos/book.dtos';
import { Passage } from '../core/dtos/note.dtos';
import { PassageViewerRequest } from '../ui/passage-viewer/passage-viewer.service';
import {
  PassageDraft,
  PassageMark,
  readPassageMark,
  writePassageMark,
} from './passage/passage-mark';
import { DeploymentCapabilitiesService } from '../core/services/deployment-capabilities.service';
import { FeedbackLinkService } from '../core/services/feedback-link.service';
import { AssistantContextService } from '../ui/assistant/assistant-context.service';
import { AssistantService } from '../ui/assistant/assistant.service';
import { AssistantLauncherService } from '../ui/assistant/assistant-launcher.service';

/** Longest quote a selection surface renders (#657); the full text is still saved. */
export const SELECTION_PREVIEW_MAX = 320;

/**
 * The quote shown in the selection menu and bar (#657). Whitespace is folded so
 * a passage spanning paragraphs reads as one line of prose, and a very long
 * selection is cut at a word boundary. CSS clamps what is visible (three lines
 * in the menu, one in the docked bar); this cap only keeps the DOM small.
 */
export function selectionPreview(text: string | null, max = SELECTION_PREVIEW_MAX): string {
  if (!text) return '';
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A note's creation time for ordering; an unreadable date sorts first. */
function createdAtOf(note: Note): number {
  const time = Date.parse(note.createdAt);
  return Number.isFinite(time) ? time : 0;
}

import { BrowserVoice } from './read-aloud/browser-voice';
import { ReadAloudBarComponent } from './read-aloud/read-aloud-bar.component';
import { ReadAlongBarComponent } from './read-along/read-along-bar.component';
import {
  ReadAlongController,
  ReadAlongPageTarget,
  StartReadAlongOptions,
} from './read-along/read-along-controller';
import type { ReadAlongSyncAdapter } from './read-along/read-along-sync.types';
import { ReaderViewSettings } from './reader-view-settings.component';
import { ReaderPassageSheet } from './reader-passage-sheet.component';
import { ReaderNotesPanel } from './reader-notes-panel.component';
import { ReaderNotesSession } from './reader-notes-session';
import { ReaderTocPanel } from './reader-toc-panel.component';
import { ReaderSearchPanel } from './reader-search-panel.component';
import { ReaderSelectionSurface } from './reader-selection-surface.component';
import { placeMenuAtAnchor, type MenuArea, type MenuPlacement } from './menu-placement';
import { ReaderHighlightCard } from './reader-highlight-card.component';
import { ReadAloudController } from './read-aloud/read-aloud-controller';
import { ServerVoice } from './read-aloud/server-voice';
import {
  READ_ALOUD_UNAVAILABLE,
  ReadAloudService,
  ReadAloudStatus,
} from '../core/services/read-aloud.service';
import { firstValueFrom } from 'rxjs';
import { isApplePlatform } from '../core/platform';

const READ_ALOUD_VOICE_KEY = 'nostos.readAloud.voice';

// The pager's book/chapter choice lives in its own shell-scoped service, so the
// flash timer is no longer one of the shell's hand-managed handles (#1607).
export { PROGRESS_SCOPE_KEY, type ProgressScope } from './reader-progress-scope';
import { ReaderProgressScope } from './reader-progress-scope';

function readStoredReadAloudVoice(): string | null {
  try {
    return localStorage.getItem(READ_ALOUD_VOICE_KEY);
  } catch {
    return null;
  }
}

/** Why no natural voice is offered for the open book, before reading starts. */
function readAloudUnavailableNote(reason: string | null, managed: boolean): string {
  switch (reason) {
    case 'read_aloud_access_denied':
      return 'Natural voices are not included in your plan.';
    case 'read_aloud_unsupported_language':
      return 'No natural voice reads this book’s language yet.';
    case 'read_aloud_not_configured':
    case 'read_aloud_disabled':
      return managed
        ? 'The natural voice is not available right now.'
        : 'No speech server is connected. Add one in Settings → AI connections.';
    default:
      return 'The natural voice is not available right now.';
  }
}

/** Why the server voice gave way to the device's, in the person's terms. */
function readAloudFallbackNotice(code: string | null): string {
  switch (code) {
    case 'ai_usage_limit_reached':
      return 'Your AI allowance is used up. Reading with this device’s voice.';
    case 'ai_access_denied':
    case 'read_aloud_access_denied':
      return 'Your plan does not include the natural voice. Reading with this device’s voice.';
    case 'read_aloud_unsupported_language':
      return 'The natural voice cannot read this language. Reading with this device’s voice.';
    default:
      return 'The natural voice is not available right now. Reading with this device’s voice.';
  }
}

import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
@Component({
  selector: 'app-reader-shell',
  standalone: true,
  imports: [
    LoadingIndicatorComponent,
    CommonModule,
    FormsModule,
    NostosIconComponent,
    PdfReader,
    EpubReader,
    AudioReader,
    SwitchEditionDialog,
    ListenDialog,
    ReadDialog,
    BrainNoteDialogsComponent,
    IconButtonComponent,
    ButtonComponent,
    ReadAloudBarComponent,
    ReadAlongBarComponent,
    ReaderViewSettings,
    ReaderPassageSheet,
    ReaderNotesPanel,
    ReaderTocPanel,
    ReaderSearchPanel,
    ReaderSelectionSurface,
    ReaderHighlightCard,
    MenuComponent,
    MenuItemComponent,
    MenuSectionLabelDirective,
    MenuSeparatorDirective,
    MenuTriggerDirective,
    EmptyStateComponent,
    ConfirmModal,
  ],
  providers: [
    ReadAloudController,
    ReadAlongController,
    BrainNoteActionsService,
    BrainTopicSuggestionsService,
    ReaderTimers,
    ReaderProgressScope,
    ReaderOverlayFocus,
    ReaderNotesSession,
    ReaderLookupSession,
  ],
  templateUrl: './reader-shell.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './reader-shell.component.css',
})
export class ReaderShell implements OnInit, OnDestroy {
  constructor() {
    // The notes panel shows each note as the Brain does, topics included; its
    // topic changes, Keep with writing and restores go through the Brain's own
    // note actions. Edits and deletes stay here: they repaint the page.
    this.brain.ensureLoaded();
    // The [[ autocomplete offers the same topics, kept current by every change.
    effect(() => this.autocompleteService.setTopics(this.brain.topics()));
    this.noteActions.attach({
      replace: (hit) => this.notesSession.replaceFromHit(hit),
      remove: (noteId) => this.noteRemoved(noteId),
      edited: (saved, edit) => this.noteEdited(saved, edit),
    });

    afterRenderEffect(() => {
      this.mountedReaders.set({
        epub: this.epubQuery(),
        pdf: this.pdfQuery(),
        audio: this.audioQuery(),
      });
    });

    // The pager's service follows the mounted reader's report as it changes.
    effect(() => this.progress.update(this.progressState()));

    // A "Place moved" Undo notice hides itself after eight seconds.
    effect(() => {
      const undo = this.lookupSession.placeMovedUndo();
      untracked(() => {
        if (!undo) {
          this.timers.clear(this.undoHideTimer);
          this.undoHideTimer = null;
          return;
        }
        this.scheduleUndoHide();
      });
    });

    // The progress endpoint finishes an edition at 100% (LibraryProgressService
    // sets FinishedAt). When that happens and other editions are unfinished,
    // offer to finish them too, once per book.
    effect(() => {
      const book = this.book() as Book | null;
      const percent = this.progressState()?.percentage;
      if (!book || typeof percent !== 'number' || this.lookupSession.active()) return;
      untracked(() => this.noteReaderProgress(book, percent));
    });

    // The Ask Nostos capsule rests with the reader chrome (#1345). The hold is
    // released when chrome shows and when the reader goes, so other routes
    // never inherit it. Audio keeps its persistent chrome and the capsule.
    let releaseCapsule: (() => void) | null = null;
    const releaseCapsuleHold = () => {
      releaseCapsule?.();
      releaseCapsule = null;
    };
    effect(() => {
      const resting = this.immersiveReader() && !this.chromeShown();
      untracked(() => {
        if (resting && !releaseCapsule) releaseCapsule = this.assistantLauncher.hideFloating();
        else if (!resting) releaseCapsuleHold();
      });
    });
    inject(DestroyRef).onDestroy(releaseCapsuleHold);

    // A source link can arrive before its reader's chunk has: it waits here
    // for the reader, however long the chunk takes, and for the notes if it
    // names one.
    effect(() => {
      if (!this.activeReader()) return;
      this.dbNotes();
      untracked(() => {
        this.navigateGroundedSource(this.sourceNavigationGeneration);
        this.jumpToSourceNote(this.sourceNavigationGeneration);
      });
    });

    // A quote Ask Nostos saves to this book joins the list like a note made
    // here, so the open reader draws it. The turn names the note, so only that
    // note is read.
    effect(() => {
      const noteId = this.assistant.capturedNoteId();
      if (!noteId || !this.notesLoaded()) return;
      untracked(() => {
        const bookId = this.book()?.id;
        if (bookId) this.notesSession.addCaptured(bookId, noteId);
      });
    });

    // Read aloud follows whichever text reader is mounted.
    effect(() => {
      const source = this.activeReader()?.readAloud ?? null;
      untracked(() => {
        this.readAloudServer.set(null);
        this.readAloud.setVoices(this.browserVoice);
        this.readAloud.attach(source);
      });
    });

    // Prefetch the first companion audiobook when an ebook opens so tapping
    // "Listen along" can construct and play audio synchronously in the gesture
    // (required by iOS Safari autoplay policy).
    effect(() => {
      const type = this.fileType();
      const companions = this.companionAudiobooks();
      if ((type === 'epub' || type === 'pdf') && companions.length > 0) {
        untracked(() => {
          this.readAlong.prefetch(companions[0].id);
          this.readAlong.prefetchSyncMap(companions[0].id);
        });
      }
    });

    // Keep ReadAlongController bound to the open ebook so dense sync maps
    // load automatically when the host advertises supportsBookSync and a map
    // is already prepared, and stay dark on hosts without book sync.
    effect(() => {
      const bookId = this.book()?.id ?? null;
      const canSync = this.canSyncReadAlongText();
      untracked(() => this.readAlong.bindTextBook(bookId, canSync));
    });

    // Drive live sentence highlighting and auto page-turns from the active
    // dense sync cue for both EPUB (#1843) and PDF (#1845), unless the person
    // turned Follow & highlight off.
    effect(() => {
      const sync = this.activeReadAlongSync();
      const active = this.readAlong.active();
      const hasCues = this.readAlong.hasSyncCues();
      const followAndHighlight = this.readAlong.followAndHighlight();
      const cue = this.readAlong.activeCue();
      const followState = this.readAlong.followState();
      const returnTrigger = this.readAlong.returnToAudioTrigger();

      untracked(() => {
        if (!sync) return;
        if (!active || !hasCues || !followAndHighlight) {
          sync.end();
          return;
        }
        const force = returnTrigger !== this.lastReadAlongReturnTrigger;
        this.lastReadAlongReturnTrigger = returnTrigger;
        const targetCue = cue ?? (force ? this.readAlong.nearestCueAtCurrentTime() : null);
        sync.setActive(true);
        void sync.presentCue(targetCue, followState === 'following', { force }).then((result) => {
          if (
            result === 'presented-visible' &&
            followState === 'detached' &&
            this.readAlong.followState() === 'detached'
          ) {
            // The spoken sentence is already on screen; re-attach so the detached
            // pill never lingers over an active highlight.
            if (this.lookupSession.active() && this.lookupSession.reason() === 'lookup') {
              this.lookupSession.endViaGoBack();
              this.clearSourceQueryParams();
            }
            this.readAlong.reattachFromVisibleCue();
          }
        });
      });
    });

    // Manual page turns / TOC jumps while live text sync is active detach
    // auto-follow and put the ebook into lookup mode, so browsing away never
    // moves its saved place. Without live text sync, page turns are ordinary
    // ebook reading and never detach into lookup.
    effect(() => {
      const sync = this.activeReadAlongSync();
      const count = sync?.userMoved() ?? 0;
      const active = this.readAlong.active();
      const liveTextSync = this.readAlong.liveTextSyncActive();
      const followState = this.readAlong.followState();
      untracked(() => {
        if (count === this.lastReadAlongUserMove) return;
        this.lastReadAlongUserMove = count;
        if (count <= 0 || !active || !liveTextSync) return;
        if (followState !== 'following') return;
        this.readAlong.detachFollow();
        this.enterLookupWhileDetachedReadAlong();
      });
    });

    // Keep the sync generator prioritised around the visible EPUB spine.
    effect(() => {
      const spineIndex = this.fileType() === 'epub' ? (this.epubReader()?.currentSpineIndex?.() ?? null) : null;
      untracked(() => this.readAlong.setPrioritySpineIndex(spineIndex));
    });

    // A paired-ebook landing from the audiobook passes ?listenAlong=<audioId>:
    // start read-along once the text reader is mounted, adopting the live player.
    effect(() => {
      const audioId = this.pendingListenAlongAudioId();
      if (!audioId) return;
      const ready = this.ready();
      const type = this.fileType();
      const reader = this.activeReader();
      if (!ready || !reader || (type !== 'epub' && type !== 'pdf')) return;
      if (!this.companionAudiobooks().some((edition) => edition.id === audioId)) return;
      untracked(() => {
        this.pendingListenAlongAudioId.set(null);
        if (!this.readAlong.active() || this.readAlong.audioBookId() !== audioId) {
          this.startListenAlong(audioId);
        }
      });
    });

    // While a book is read aloud, a headset's or lock screen's buttons drive it.
    effect(() => {
      const active = this.readAloud.active();
      const book = this.book();
      untracked(() => this.syncReadAloudMediaSession(active, book?.title, book?.author));
    });

    effect(() => {
    const bookId = this.book()?.id;
    if (!bookId) return;
    this.highlightColour.set(readHighlightColour(bookId));
    // A passage end marked earlier in this book is still waiting for its pair.
    this.passageMark.set(readPassageMark(bookId));
    });

    // A page turn moves the text away from an anchored selection menu (#650).
    // Rather than float over the wrong words, the menu docks to the bottom
    // edge; the pending mark and any typed note are kept.
    effect(() => {
      this.progressState()?.label;
      untracked(() => {
        if (this.selectionAnchor()) this.selectionAnchor.set(null);
        // The highlight card is about a passage that has just left the page.
        // A note being written for it is kept, docked; otherwise it closes.
        const card = this.highlightCard();
        if (card && this.highlightNoteEditing()) {
          if (card.anchor) this.highlightCard.set({ ...card, anchor: null });
        } else if (card) {
          this.closeHighlightCard();
        }
      });
    });

    // Each page turn restarts the place keeper's wait for a settled page.
    effect(() => {
      this.progressState()?.label;
      this.book()?.id;
      const type = this.fileType();
      const lookupActive = this.lookupSession.active();
      untracked(() => {
        if ((type === 'epub' || type === 'pdf') && !lookupActive && this.lookupSession.canRunPlaceKeeper()) {
          this.placeKeeper.moved();
        } else {
          this.placeKeeper.stop();
        }
      });
    });

    this.dockQuery?.addEventListener?.('change', this.onDockQueryChange);
  }

  // ------------------------------------------------------------------
  // Selection menu (#650)
  // ------------------------------------------------------------------

  /**
   * Phones and touch-first devices dock the bar at the TOP of the reader, in the
   * hidden header's place (#1344). Chrome's Touch to Search sheet claims the
   * bottom edge on Android and covered a bottom bar; one top placement serves
   * every touch device. Fine-pointer desktops anchor the menu at the text.
   */
  private readonly dockQuery: MediaQueryList | null =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(PHONE_OR_TOUCH_QUERY)
      : null;
  dockedLayout = signal(this.dockQuery?.matches ?? true);
  private readonly onDockQueryChange = (event: MediaQueryListEvent) =>
    this.dockedLayout.set(event.matches);

  /**
   * The More menu's hint under Search in book. Search stays behind More (the
   * header is four tools at every width), so on a keyboard device the hint
   * names the shortcut that skips the menu. Touch layouts have no shortcut to
   * name and show no hint; before the book can search, the hint says why the
   * item is disabled.
   */
  searchHint(): string | null {
    if (!this.canSearch()) return 'Available once the book has opened';
    if (this.dockedLayout()) return null;
    return isApplePlatform() ? 'Shortcut ⌘F' : 'Shortcut Ctrl+F';
  }

  /** Where the captured selection sits; null docks the menu. */
  selectionAnchor = signal<SelectionAnchor | null>(null);
  noteDraftOpen = signal(false);
  noteDraft = signal('');
  /** The selection note's pill topics (issue #1448). */
  noteDraftTopics = signal<readonly string[]>([]);
  /** Save note needs words or a topic: a highlight tagged with a topic is a note. */
  readonly noteDraftReady = computed(() => !draftIsEmpty({ words: this.noteDraft(), topics: [...this.noteDraftTopics()] }));
  private committingNote = false;

  /**
   * Viewport placement for the anchored menu, or null for the docked bar.
   * Opens below the selection when there is room, else above; it grows away
   * from the text (top-anchored below, bottom-anchored above) so neither the
   * collapsed menu nor the note editor covers the selection, and it is clamped
   * horizontally to the viewport.
   */
  selectionMenuPlacement = computed<MenuPlacement | null>(() =>
    // 396px: utilities sit beside the quote in the top rail, leaving the
    // commit row (Cancel left, Add note + Highlight right) plenty of room at
    // 800px and 1280px without wrapping (#1722).
    this.menuPlacement(this.selectionAnchor(), 396),
  );

  private menuPlacement(anchor: SelectionAnchor | null, maxWidth = 360): MenuPlacement | null {
    if (!anchor || this.dockedLayout()) return null;
    if (typeof window === 'undefined') return null;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    return placeMenuAtAnchor(anchor, viewport, this.readingArea(viewport.height), maxWidth);
  }

  /**
   * The band of the viewport the anchored menus may use, in viewport
   * coordinates: the reading area, less the header and the toolbar while they
   * show. The menus live in the reading area's stacking context, so the header
   * and toolbar paint over anything placed under them (#1829). In immersive
   * mode they overlay the page; hidden, they are transparent and do not count.
   * Reading `chromeShown()` keeps the placement current when they toggle.
   */
  private readingArea(viewportHeight: number): MenuArea {
    const root = this.host.nativeElement;
    const content = root.querySelector('.reader-content')?.getBoundingClientRect();
    const laidOut = !!content && content.height > 0;
    let top = laidOut ? content.top : 0;
    let bottom = laidOut ? content.bottom : viewportHeight;
    if (this.chromeShown()) {
      const header = root.querySelector('[data-testid="reader-chrome-top"]')?.getBoundingClientRect();
      if (header && header.height > 0) top = Math.max(top, header.bottom);
      const toolbar = root.querySelector('[data-testid="reader-chrome-bottom"]')?.getBoundingClientRect();
      if (toolbar && toolbar.height > 0) bottom = Math.min(bottom, toolbar.top);
    }
    return { top, bottom };
  }

  // ------------------------------------------------------------------
  // Highlight card: a saved highlight, opened from the page
  // ------------------------------------------------------------------

  /**
   * The saved highlight a click or tap opened, and where it sits on screen.
   * Desktop anchors the card at the mark like the selection menu; phones and
   * touch-first devices dock it at the bottom, clear of the page.
   */
  readonly highlightCard = signal<{ noteId: string; anchor: SelectionAnchor | null } | null>(null);
  readonly highlightNoteEditing = signal(false);
  readonly highlightNoteDraft = signal('');
  readonly highlightNoteTopics = signal<readonly string[]>([]);
  readonly highlightNoteSaving = signal(false);

  /** The opened highlight's note, kept current with the notes list; null closes the card. */
  readonly activeHighlight = computed<Note | null>(() => {
    const card = this.highlightCard();
    if (!card || this.pendingSelectionText() !== null) return null;
    return this.dbNotes().find((note) => note.id === card.noteId) ?? null;
  });
  readonly activeHighlightHasNote = computed(() => {
    const note = this.activeHighlight();
    return !!note && noteHasText(note);
  });
  /** The opened highlight's own words, without the lines its topic pills are. */
  readonly activeHighlightWords = computed(() => thoughtForDisplay(this.activeHighlight()?.content));
  /** The opened highlight's topics, as its card in the notes list shows them. */
  readonly activeHighlightTopics = computed(() => {
    const note = this.activeHighlight();
    return note ? (this.noteTopicNames().get(note.id) ?? []) : [];
  });
  readonly activeHighlightPen = computed<HighlightColour>(() =>
    noteHighlightColour(this.activeHighlight() ?? {}),
  );
  readonly activeHighlightPreview = computed(() =>
    selectionPreview(this.activeHighlight()?.selectedText ?? null),
  );
  readonly highlightCardPlacement = computed<MenuPlacement | null>(() =>
    this.activeHighlight() ? this.menuPlacement(this.highlightCard()?.anchor ?? null) : null,
  );
  /**
   * A stale highlight or passage waiting for the reader to pick its new place
   * (issue #1887). While set, a selection offers "Re-pin here" and PDF/audio
   * also offer their current page/time.
   */
  readonly repinNote = signal<Note | null>(null);
  readonly repinSaving = signal(false);
  readonly repinHint = computed(() => {
    switch (this.fileType()) {
      case 'audio': return 'Play to the new moment, then use this time.';
      case 'pdf': return 'Select the words again, or use this page.';
      default: return 'Select the words again in the book.';
    }
  });
  readonly canRepinHere = computed(
    () => (this.fileType() === 'pdf' || this.fileType() === 'audio') && !this.repinSaving(),
  );

  /** The note-list card just pointed at from the highlight card. */
  readonly flashedNoteId = signal<string | null>(null);
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  // Each format is a @defer block of its own (#1320), so its class may appear
  // here only as a type: a query by class would pull the chunk back into this
  // file. These are signals because the block arrives on its own time, after
  // `ready` may already have flipped.
  private readonly epubQuery = viewChild<EpubReader>('epubReader');
  private readonly pdfQuery = viewChild<PdfReader>('pdfReader');
  private readonly audioQuery = viewChild<AudioReader>('audioReader');
  private readonly notesPanel = viewChild<ReaderNotesPanel>('notesPanel');

  /**
   * The readers as the shell may call them. A deferred view is created outside
   * change detection and its query resolves at once, before its inputs are
   * bound and before ngOnInit; publishing it after the render means no caller
   * can reach a reader that is still half made.
   */
  private readonly mountedReaders = signal<{ epub?: EpubReader; pdf?: PdfReader; audio?: AudioReader }>({});
  readonly epubReader = computed(() => this.mountedReaders().epub);
  readonly pdfReader = computed(() => this.mountedReaders().pdf);
  readonly audioReader = computed(() => this.mountedReaders().audio);

  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private stopKeyboardOverlay: (() => void) | null = null;
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  /** Every deferred callback the shell starts, cancelled with the reader. */
  private readonly timers = inject(ReaderTimers);
  /** Focus bookkeeping for drawers and popovers. */
  private readonly overlayFocus = inject(ReaderOverlayFocus);
  /** The pager's book/chapter choice and its brief confirmation label. */
  private readonly progress = inject(ReaderProgressScope);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private location = inject(Location);
  private booksService = inject(BooksService);
  private readonly recentItems = inject(RecentItemsService);
  private notesService = inject(NotesService);
  readonly brain = inject(BrainStateService);
  readonly noteActions = inject(BrainNoteActionsService);
  readonly suggestions = inject(BrainTopicSuggestionsService);
  private autocompleteService = inject(TopicAutocompleteService);

  private toast = inject(ToastService);
  private readonly finishEditions = inject(FinishEditionsService);
  /** Book whose 100% finish has been offered, so returning to the end never asks twice. */
  private finishPromptedBookId: string | null = null;
  /** The book the progress watcher below is currently following. */
  private finishProgressBookId: string | null = null;
  /** Whether this session saw the open book below 100%, so crossing 100 is a flip. */
  private finishProgressSawBelow100 = false;
  /** Whether the open book was already finished when the reader loaded it. */
  private finishProgressStartedFinished = false;
  /** Ignore stale 100% progress while returning from lookup to an earlier saved place. */
  private suppressFinishUntilBelow100BookId: string | null = null;
  private readonly assistant = inject(AssistantService);
  private readonly assistantLauncher = inject(AssistantLauncherService);
  private readonly modalStack = inject(ModalStack);
  readonly askNostosAvailable = this.assistant.surfaceAvailable;
  private readonly assistantContext = inject(AssistantContextService);
  private unregisterSelectionAssistantContext: (() => void) | null = null;

  /**
   * The Cloud feedback destination for the Reader (`?from=reader`), or null on
   * SelfHosted. The Reader is its own immersive shell, so it owns this utility
   * entry rather than the workspace dock.
   */
  readonly feedbackUrl = inject(FeedbackLinkService).url;

  /**
   * Feedback opens in a new tab, from the More menu. It is offered even when
   * the book failed to load, so it cannot depend on a reader being mounted.
   */
  openFeedback(href: string): void {
    window.open(href, '_blank', 'noopener,noreferrer');
  }

  // --- Continue in another edition ---

  /** Other editions of this work that can actually be opened. */
  private readonly switchableEditions = computed<EditionSummaryDto[]>(() => {
    const book = this.book();
    const editions: EditionSummaryDto[] = book?.otherEditions ?? [];
    return editions.filter((edition) => edition.id !== book?.id && edition.hasFile);
  });

  /**
   * Editions offered under "Switch edition" in the More menu:
   * - In EPUB/PDF readers, paired audiobooks live inside the Listen chooser, so
   *   More only lists other non-audio editions (e.g. another EPUB or PDF).
   * - In the audiobook reader, paired ebooks live inside the Read chooser, so
   *   More only lists other audiobook editions.
   */
  private readonly moreSwitchEditions = computed<EditionSummaryDto[]>(() => {
    const type = this.fileType();
    if (type === 'epub' || type === 'pdf') {
      return this.pairedEbooks();
    }
    if (type === 'audio') {
      return this.companionAudiobooks();
    }
    return this.switchableEditions();
  });

  readonly canSwitchEdition = computed(
    () => !this.loadError() && !!this.fileType() && this.moreSwitchEditions().length > 0,
  );

  /**
   * The tool shows where it leads: headphones when every other edition is an
   * audiobook, an open book when none is, the editions mark when they are mixed.
   */
  readonly switchEditionIcon = computed<'headphones' | 'book-open' | 'stack'>(() => {
    const editions = this.moreSwitchEditions();
    const audio = editions.filter((edition) => {
      const value = edition.type?.toLowerCase();
      return value === 'audiobook' || value === 'audio';
    }).length;
    if (audio === editions.length) return 'headphones';
    return audio === 0 ? 'book-open' : 'stack';
  });

  /** The More menu names the edition it opens when there is just one. */
  readonly switchEditionLabel = computed(() => {
    if (this.moreSwitchEditions().length === 1) {
      if (this.switchEditionIcon() === 'headphones') return 'Switch to audiobook';
      if (this.switchEditionIcon() === 'book-open') return 'Switch to ebook';
    }
    return 'Switch to another edition';
  });

  readonly switchEditionHint = computed(() => {
    if (this.fileType() === 'audio') return 'Stop audio · pick up at this spot';
    if (this.fileType() === 'pdf') return 'Leave PDF · pick up at this page';
    return 'Leave ebook · pick up at this page';
  });

  // --- More menu ---

  /**
   * The header's overflow tool. It holds what is reached for once in a session,
   * so the header stays calm at every width instead of growing a button per
   * feature.
   */
  @ViewChild('moreTrigger', { read: MenuTriggerDirective }) private moreTrigger?: MenuTriggerDirective;
  @ViewChild('moreTrigger', { read: ElementRef }) private moreButton?: ElementRef<HTMLButtonElement>;
  readonly moreOpen = signal(false);

  /** Search: the More item that needs an open EPUB or PDF. */
  readonly moreHasReadingTools = computed(
    () => !this.loadError() && (this.fileType() === 'epub' || this.fileType() === 'pdf'),
  );

  /** Page-level tools shown at the top of More before grouped edition/feedback sections. */
  readonly moreHasPageTools = computed(
    () => this.moreHasReadingTools() || this.canMarkPassageHere(),
  );

  readonly hasMoreTools = computed(
    () =>
      this.moreHasPageTools() ||
      this.canSwitchEdition() ||
      !!this.feedbackUrl(),
  );

  /**
   * Runs a More item from its trigger rather than from the item, which is gone
   * once the menu closes: a panel it opens then returns focus to More. It runs
   * inside the tap, which read aloud needs to start audio on a phone.
   */
  fromMoreMenu(action: () => unknown): void {
    this.moreTrigger?.close();
    this.moreButton?.nativeElement.focus();
    void action.call(this);
  }

  // --- Read along (companion audiobook inside ebook reader) ---

  private readonly deploymentCapabilities = inject(DeploymentCapabilitiesService);
  readonly readAlong = inject(ReadAlongController);
  private lastReadAlongReturnTrigger = 0;
  private lastReadAlongUserMove = 0;
  /** Audio edition id from ?listenAlong awaiting the text reader to mount. */
  private readonly pendingListenAlongAudioId = signal<string | null>(null);
  private lastListenAlongParam: string | null = null;

  /** Playable companion audiobook editions of the open work. */
  readonly companionAudiobooks = computed<EditionSummaryDto[]>(() =>
    this.switchableEditions().filter((edition) => {
      const value = edition.type?.toLowerCase();
      return value === 'audiobook' || value === 'audio';
    }),
  );

  /** Readable ebook editions paired with an open audiobook. */
  readonly pairedEbooks = computed<EditionSummaryDto[]>(() =>
    this.switchableEditions().filter((edition) => {
      const type = edition.type?.toLowerCase();
      return type !== 'audiobook' && type !== 'audio' && type !== 'physical';
    }),
  );

  readonly canListenAlong = computed(
    () =>
      !this.loadError() &&
      (this.fileType() === 'epub' || this.fileType() === 'pdf') &&
      this.companionAudiobooks().length > 0,
  );

  /** Header Listen button: paired audiobook or AI read-aloud, when either is offered. */
  readonly canHeaderListen = computed(
    () =>
      !this.loadError() &&
      (this.fileType() === 'epub' || this.fileType() === 'pdf') &&
      (this.canListenAlong() || this.readAloudOffered()),
  );

  readonly canHeaderRead = computed(
    () =>
      !this.loadError() &&
      this.fileType() === 'audio' &&
      this.pairedEbooks().length > 0,
  );

  /**
   * Dense audiobook-to-ebook text sync is offered on EPUB and non-scanned PDF
   * editions when the server explicitly advertises `supportsBookSync: true`;
   * hosts without it fail closed to companion playback + one-tap matching.
   */
  readonly canSyncReadAlongText = computed(
    () =>
      (this.fileType() === 'epub' || this.fileType() === 'pdf') &&
      this.deploymentCapabilities.supportsBookSync(),
  );

  private activeReadAlongSync(): ReadAlongSyncAdapter | undefined {
    if (this.fileType() === 'epub') return this.epubReader()?.readAlongSync;
    if (this.fileType() === 'pdf') return this.pdfReader()?.readAlongSync;
    return undefined;
  }

  /** The Listen dialog: read along, full audiobook player, or read aloud. */
  readonly listenOpen = signal(false);

  /** The Read dialog (audiobook reader): read along with audio, or switch to ebook. */
  readonly readOpen = signal(false);

  openListen(): void {
    if (!this.canListenAlong()) return;
    this.typoOpen.set(false);
    this.listenOpen.set(true);
  }

  openRead(): void {
    if (!this.canHeaderRead()) return;
    this.readOpen.set(true);
  }

  /** From the Listen dialog, inside the tap so the audio may start on a phone. */
  chooseListenAlong(audioBookId: string): void {
    this.listenOpen.set(false);
    this.startListenAlong(audioBookId);
  }

  /** From the Listen dialog: leave the ebook and open the full audiobook player. */
  chooseFullAudioPlayer(): void {
    this.listenOpen.set(false);
    const audiobooks = this.companionAudiobooks();
    if (audiobooks.length === 0) return;
    if (audiobooks.length > 1) {
      this.openSwitchEditionFor('audio');
      return;
    }
    if (this.readAlong.active()) {
      this.openCompanionAudioReader();
      return;
    }
    this.switchToFullAudioPlayer(audiobooks[0]);
  }

  /** From the Listen dialog, inside the tap so the voice may start on a phone. */
  chooseReadAloud(): void {
    this.listenOpen.set(false);
    void this.toggleReadAloud();
  }

  /** From the Read dialog on an audiobook: open the ebook and keep listening. */
  chooseReadAlongFromAudio(): void {
    this.readOpen.set(false);
    this.switchToPairedEbook();
  }

  /** From the Read dialog on an audiobook: pause audio and switch to the ebook. */
  chooseSwitchToEbookFromAudio(): void {
    this.readOpen.set(false);
    const ebooks = this.pairedEbooks();
    if (ebooks.length === 0) return;
    if (ebooks.length > 1) {
      this.openSwitchEditionFor('text');
      return;
    }
    this.navigateToPairedEbook(ebooks[0], { liveAudio: false });
  }

  toggleReadAlong(): void {
    this.toggleListen();
  }

  /**
   * Header Listen button (intent first, method second):
   * - Stop whichever listening mode is currently active.
   * - When a paired audiobook exists, open the Listen chooser (Read along,
   *   Full audiobook player, and optionally Read aloud).
   * - Otherwise start Read aloud directly in one tap.
   */
  toggleListen(): void {
    if (this.readAlong.active()) {
      this.readAlong.stop();
      return;
    }
    if (this.readAloud.active()) {
      this.readAloud.stop();
      return;
    }
    if (this.canListenAlong()) {
      this.openListen();
      return;
    }
    if (this.readAloudOffered()) {
      void this.toggleReadAloud();
    }
  }

  private startListenAlong(audioBookId: string): void {
    if (!this.companionAudiobooks().some((edition) => edition.id === audioBookId)) return;
    if (this.readAloud.active()) this.readAloud.stop();
    this.chromeVisible.set(true);
    this.readAlong.start(audioBookId, this.readAlongStartOptions());
  }

  selectReadAlongEdition(audioBookId: string): void {
    if (!audioBookId) return;
    if (this.readAloud.active()) this.readAloud.stop();
    this.readAlong.start(audioBookId, this.readAlongStartOptions());
  }

  /** Start options that begin at the visible ebook page rather than an old timestamp. */
  private readAlongStartOptions(): StartReadAlongOptions {
    const sync = this.activeReadAlongSync();
    const cues = this.readAlong.syncMap()?.cues ?? [];
    const cue = sync?.cueAtVisiblePage(cues) ?? null;
    if (cue) {
      return { autoPlay: true, startAt: cue.startMs / 1000, pageTarget: null };
    }
    return { autoPlay: true, startAt: null, pageTarget: this.readAlongPageTarget() };
  }

  private readAlongPageTarget(): ReadAlongPageTarget {
    const type = this.fileType();
    const progressPercent = this.activeReader()?.progress().percentage ?? null;
    const spineIndex =
      type === 'epub' ? (this.epubReader()?.currentSpineIndex?.() ?? null) : this.readAlongSpineIndex();
    if (type === 'epub') {
      return {
        progressPercent,
        spineIndex,
        excerpt: this.epubReader()?.visibleExcerpt?.() ?? null,
        resolveExcerpt: null,
        cueAtVisiblePage: () => this.visibleReadAlongCue(),
      };
    }
    if (type === 'pdf') {
      const excerptPromise = Promise.resolve(this.pdfReader()?.visibleExcerpt?.() ?? null).catch(
        () => null,
      );
      return {
        progressPercent,
        spineIndex,
        excerpt: null,
        resolveExcerpt: () => excerptPromise,
        cueAtVisiblePage: () => this.visibleReadAlongCue(),
      };
    }
    return { progressPercent, spineIndex, excerpt: null, resolveExcerpt: null, cueAtVisiblePage: null };
  }

  private visibleReadAlongCue() {
    const sync = this.activeReadAlongSync();
    if (!sync) return null;
    const cues = this.readAlong.syncMap()?.cues ?? [];
    return sync.cueAtVisiblePage(cues);
  }

  private readAlongSpineIndex(): number | null {
    if (this.fileType() === 'epub') return this.epubReader()?.currentSpineIndex?.() ?? null;
    if (this.fileType() === 'pdf') {
      const page = this.progressState()?.pageNumber ?? null;
      if (typeof page === 'number' && Number.isInteger(page) && page > 0) return page - 1;
    }
    return null;
  }

  /** Switch from AI read-aloud to a paired audiobook in one tap. */
  switchFromReadAloudToAudiobook(audioBookId: string): void {
    if (!audioBookId) return;
    if (this.readAloud.active()) this.readAloud.stop();
    this.startListenAlong(audioBookId);
  }

  /** Switch from the companion audiobook to AI read-aloud in one tap. */
  switchReadAlongToReadAloud(): void {
    this.readAlong.stop();
    void this.toggleReadAloud();
  }

  openCompanionAudioReader(): void {
    const handoff = this.readAlong.handoffToAudioReader({
      persist: !this.lookupSession.active(),
    });
    if (!handoff) return;
    const source =
      !handoff.live && handoff.positionSeconds > 0
        ? { sourceTime: Math.floor(handoff.positionSeconds) }
        : {};
    const intent = this.lookupSession.active() ? 'lookup' : 'continue';
    const queryParams =
      Object.keys(source).length || intent === 'lookup'
        ? readerSourceQueryParams(source, intent)
        : undefined;
    void this.router.navigate(['/read', handoff.audioBookId], { queryParams });
  }

  /** Leave the ebook and open a single paired audiobook in the full player at the matched spot. */
  private switchToFullAudioPlayer(audio: EditionSummaryDto): void {
    const book = this.book();
    const type = this.fileType();
    if (!book?.id || (type !== 'epub' && type !== 'pdf')) return;

    const intent = this.lookupSession.active() ? 'lookup' : 'continue';
    const navigateWithExcerpt = (excerpt: string | null) => {
      const trimmed = excerpt?.trim() ?? '';
      if (!trimmed) {
        const queryParams = intent === 'lookup' ? { intent: 'lookup' as const } : undefined;
        void this.router.navigate(['/read', audio.id], { queryParams });
        return;
      }

      void (async () => {
        let queryParams: ReaderSourceQueryParams | undefined =
          intent === 'lookup' ? { intent: 'lookup' } : undefined;
        try {
          const alignment = this.injector.get(AlignmentService);
          const result = await firstValueFrom(
            alignment.locateAudio(book.id, { targetBookId: audio.id, excerpt: trimmed }),
          );
          if (result.located) {
            if (Number.isFinite(result.positionSeconds) && result.positionSeconds >= 0) {
              if (intent !== 'lookup') rememberSwitched(book.id, audio.id);
              queryParams = readerSourceQueryParams({ sourceTime: result.positionSeconds }, intent);
            }
          } else if (
            typeof result.approximatePositionSeconds === 'number' &&
            Number.isFinite(result.approximatePositionSeconds) &&
            result.approximatePositionSeconds >= 0
          ) {
            queryParams = readerSourceQueryParams(
              { sourceTime: result.approximatePositionSeconds },
              intent,
            );
          }
        } catch {
          // Alignment is optional: fall back to opening the audiobook where it was left.
        }
        void this.router.navigate(['/read', audio.id], { queryParams });
      })();
    };

    if (type === 'pdf') {
      const bookId = book.id;
      void (this.pdfReader()?.visibleExcerpt?.() ?? Promise.resolve(null))
        .catch(() => null)
        .then((excerpt) => {
          if (this.book()?.id !== bookId) return;
          navigateWithExcerpt(excerpt);
        });
      return;
    }

    navigateWithExcerpt(this.epubReader()?.visibleExcerpt?.() ?? null);
  }

  /** Open the paired ebook and keep the audiobook playing via live handoff. */
  switchToPairedEbook(): void {
    const ebook = this.pairedEbooks()[0];
    if (!ebook) return;
    this.navigateToPairedEbook(ebook, { liveAudio: true });
  }

  private navigateToPairedEbook(
    ebook: EditionSummaryDto,
    options: { liveAudio: boolean },
  ): void {
    const audioBookId = this.book()?.id;
    if (!audioBookId) return;

    const intent = this.lookupSession.active() ? 'lookup' : 'continue';
    const reader = this.audioReader();
    const position = options.liveAudio
      ? (reader?.playbackPosition?.() ?? reader?.currentTime?.() ?? 0)
      : intent === 'continue'
        ? (reader?.handoffPosition?.() ?? reader?.playbackPosition?.() ?? reader?.currentTime?.() ?? 0)
        : (reader?.playbackPosition?.() ?? reader?.currentTime?.() ?? 0);

    const queryParams: Record<string, string | number> = {};
    // Read-along keeps the audio playing across a normal switch. A lookup
    // switch leaves both editions' saved places untouched, so it does not
    // hand the live audio over or start companion playback.
    if (options.liveAudio && intent === 'continue') {
      queryParams['listenAlong'] = audioBookId;
    } else if (intent === 'lookup') {
      queryParams['intent'] = 'lookup';
    }

    const navigate = (located: boolean) => {
      if (options.liveAudio && intent === 'continue') {
        reader?.handoffPlayer?.();
      } else if (intent === 'lookup') {
        reader?.cancelPendingProgress?.();
      }
      if (!options.liveAudio && located && intent !== 'lookup') {
        rememberSwitched(audioBookId, ebook.id);
      }
      const hasParams = Object.keys(queryParams).length > 0;
      void this.router.navigate(
        ['/read', ebook.id],
        hasParams ? { queryParams } : undefined,
      );
    };

    if (!(position > 0)) {
      navigate(false);
      return;
    }

    void (async () => {
      let located = false;
      try {
        const alignment = this.injector.get(AlignmentService);
        const result = await firstValueFrom(
          alignment.locateText(audioBookId, {
            positionSeconds: position,
            targetBookId: ebook.id,
          }),
        );
        if (result.located) {
          located = true;
          queryParams['intent'] = intent;
          if (result.pdf && Number.isInteger(result.pdf.pageNumber) && result.pdf.pageNumber > 0) {
            queryParams['sourcePage'] = result.pdf.pageNumber;
            if (result.pdf.pageLabel) queryParams['sourcePageLabel'] = result.pdf.pageLabel;
            if (result.sourceText) queryParams['sourceExcerpt'] = result.sourceText;
          } else if (result.locator) {
            const locator = result.locator;
            if (locator.resourceHref) queryParams['sourceHref'] = locator.resourceHref;
            if (locator.spineIndex != null) queryParams['sourceSpine'] = locator.spineIndex;
            if (locator.textOffset != null) queryParams['sourceOffset'] = locator.textOffset;
            if (locator.cfi) queryParams['sourceCfi'] = locator.cfi;
            if (result.excerpt) queryParams['sourceExcerpt'] = result.excerpt;
            if (locator.textOffset != null) queryParams['sourceMark'] = 'sentence';
          }
        }
      } catch {
        // Matching is optional: open the paired ebook where it was left.
      }
      navigate(located);
    })();
  }

  matchPageToAudio(): void {
    const bookId = this.book()?.id;
    if (!bookId) return;
    void this.readAlong.matchPageToAudio(bookId, (result) => this.navigateFromReadAlongMatch(result));
  }

  async matchAudioToPage(): Promise<boolean> {
    const bookId = this.book()?.id;
    const type = this.fileType();
    if (!bookId || (type !== 'epub' && type !== 'pdf')) return false;
    const excerpt =
      type === 'epub'
        ? (this.epubReader()?.visibleExcerpt?.() ?? null)
        : await (this.pdfReader()?.visibleExcerpt?.() ?? Promise.resolve(null));
    return this.readAlong.matchAudioToPage(bookId, excerpt);
  }

  returnToReadAlongAudio(): void {
    // Leaving the detached page: end lookup without committing the browsed
    // page, then follow the live audio position again. Finished books remain
    // in finished lookup until the reader explicitly confirms Read again.
    if (this.lookupSession.active() && this.lookupSession.reason() === 'lookup') {
      this.lookupSession.endViaGoBack();
      this.clearSourceQueryParams();
    }
    this.readAlong.returnToAudio();
  }

  async playReadAlongFromHere(): Promise<void> {
    // Commit the current ebook page as the new reading place (like Read from
    // here, ending lookup mode) before seeking the audiobook to match it.
    // Finished books never silently clear finishedAt; keep finished lookup
    // active so the reader must still confirm Read again to reopen the ebook.
    if (this.lookupSession.active() && this.lookupSession.reason() === 'lookup') {
      this.lookupReadFromHere();
    }
    const spineIndex = this.readAlongSpineIndex();
    const sync = this.activeReadAlongSync();
    const cues = this.readAlong.syncMap()?.cues ?? [];
    const cue = sync?.cueAtVisiblePage(cues) ?? null;
    if (cue) {
      this.readAlong.seekToSyncedCue(cue);
      this.readAlong.reprioritizeSync(cue.startMs / 1000, cue.spineIndex ?? spineIndex);
      return;
    }
    if (await this.matchAudioToPage()) {
      this.readAlong.reprioritizeSync(this.readAlong.currentTime(), spineIndex);
      return;
    }
    const progress = this.activeReader()?.progress().percentage ?? 0;
    const clampedProgress = Math.max(0, Math.min(100, progress));
    const estimated = (clampedProgress / 100) * (this.readAlong.duration() || 0);
    this.readAlong.seekTo(estimated);
    this.readAlong.followState.set('following');
    this.readAlong.notice.set('Jumped to estimated chapter position');
    this.readAlong.reprioritizeSync(estimated, spineIndex);
  }

  private navigateFromReadAlongMatch(result: AlignmentLocatedResult): void {
    const reader = this.activeReader();
    if (!reader?.goToSource) return;

    if (this.fileType() === 'epub' && result.locator) {
      void reader.goToSource({
        type: 'epub',
        epubCfi: result.locator.cfi ?? null,
        epubResourceHref: result.locator.resourceHref ?? null,
        epubSpineIndex: result.locator.spineIndex ?? null,
        epubTextOffset: result.locator.textOffset ?? null,
        excerpt: result.sourceText ?? result.excerpt,
        markSentence: true,
      });
      return;
    }

    if (this.fileType() === 'pdf' && result.pdf) {
      void reader.goToSource({
        type: 'pdf',
        pdfPage: result.pdf.pageNumber,
        pdfPageLabel: result.pdf.pageLabel ?? null,
        excerpt: result.sourceText ?? result.excerpt,
      });
    }
  }

  // --- Read aloud ---

  readonly readAloud = inject(ReadAloudController);
  private readonly browserVoice = BrowserVoice.isSupported() ? new BrowserVoice() : null;

  /**
   * The open book's text can be read and this device has a voice for it. A
   * scanned PDF has pictures of pages and no text, so there is nothing to read.
   */
  readonly readAloudOffered = computed(
    () =>
      !this.loadError() &&
      this.readAloud.available() &&
      this.browserVoice !== null &&
      !(this.fileType() === 'pdf' && this.pdfReader()?.textCapability() === 'unavailable'),
  );

  // The server voice, when this host has one. It is asked for per book
  // language; null means not asked yet.
  private readonly readAloudApi = inject(ReadAloudService);
  readonly readAloudServer = signal<ReadAloudStatus | null>(null);
  private readAloudServerRequest: Promise<ReadAloudStatus> | null = null;
  private readonly serverVoice = new ServerVoice((text) =>
    this.readAloudApi.speech(
      text,
      this.readAloudServerVoiceId(),
      this.activeReader()?.readAloud?.language() ?? null,
    ),
  );

  /** 'device', or the id of a server voice. Remembered on this device. */
  readonly readAloudVoiceChoice = signal<string | null>(readStoredReadAloudVoice());
  readonly readAloudServerVoices = computed(() => {
    const server = this.readAloudServer();
    return server?.available ? server.voices : [];
  });
  /** The server voice in use: the remembered one when this book's language has it, else the default. */
  readonly readAloudServerVoiceId = computed<string | null>(() => {
    const server = this.readAloudServer();
    if (!server?.available) return null;
    const choice = this.readAloudVoiceChoice();
    return server.voices.some((voice) => voice.id === choice) ? choice : server.defaultVoice;
  });
  /** What the voice menu shows as selected. */
  readonly readAloudSelectedVoice = computed(() =>
    this.readAloudVoiceChoice() === 'device' ? 'device' : (this.readAloudServerVoiceId() ?? 'device'),
  );

  /**
   * Why the natural voice is not offered for this book, or why none is chosen
   * for it, in the person's terms; null when there is nothing to explain.
   */
  readonly readAloudVoiceNote = computed<string | null>(() => {
    const server = this.readAloudServer();
    if (!server) return null;
    if (server.available) {
      return server.reason === 'read_aloud_language_unknown' && !this.readAloudServerVoiceId()
        ? 'This book does not say its language. Choose a natural voice that speaks it.'
        : null;
    }
    return readAloudUnavailableNote(server.reason ?? null, server.managed);
  });

  async toggleReadAloud(): Promise<void> {
    if (this.readAloud.active()) {
      this.readAloud.stop();
      return;
    }

    if (this.readAlong.active()) {
      this.readAlong.stop();
    }

    // Inside the tap: a phone only lets audio start from one, and asking the
    // server which voices it has would come too late.
    this.serverVoice.prime();
    this.browserVoice?.prime();
    this.applyReadAloudVoices(await this.loadReadAloudServer());
    await this.readAloud.start();
  }

  setReadAloudVoice(choice: string): void {
    this.readAloudVoiceChoice.set(choice);
    try {
      localStorage.setItem(READ_ALOUD_VOICE_KEY, choice);
    } catch {
      // The choice still applies for this session.
    }

    const server = this.readAloudServer();
    if (!server) return;
    const wasActive = this.readAloud.active();
    if (wasActive) this.readAloud.stop();
    this.serverVoice.forget();
    this.applyReadAloudVoices(server);
    if (wasActive) {
      this.serverVoice.prime();
      void this.readAloud.start();
    }
  }

  /** Asks the server once per open book which voices it has for the book's language. */
  private loadReadAloudServer(): Promise<ReadAloudStatus> {
    const known = this.readAloudServer();
    if (known) return Promise.resolve(known);

    this.readAloudServerRequest ??= firstValueFrom(
      this.readAloudApi.status(this.activeReader()?.readAloud?.language() ?? null),
    )
      .catch(() => READ_ALOUD_UNAVAILABLE)
      .then((status) => {
        this.readAloudServerRequest = null;
        this.readAloudServer.set(status);
        return status;
      });
    return this.readAloudServerRequest;
  }

  private applyReadAloudVoices(server: ReadAloudStatus): void {
    // A book that does not say its language has no default voice: until one
    // is chosen, the device reads it.
    const useServer =
      server.available && this.readAloudVoiceChoice() !== 'device' && this.readAloudServerVoiceId() !== null;
    if (useServer) {
      this.readAloud.setVoices(this.serverVoice, this.browserVoice, readAloudFallbackNotice);
    } else {
      this.readAloud.setVoices(this.browserVoice);
    }
  }

  private syncReadAloudMediaSession(active: boolean, title?: string, author?: string): void {
    const session = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined;
    if (!session) return;

    const handlers: Array<[MediaSessionAction, (() => void) | null]> = [
      ['play', active ? () => this.readAloud.resume() : null],
      ['pause', active ? () => this.readAloud.pause() : null],
      ['nexttrack', active ? () => this.readAloud.next() : null],
      ['previoustrack', active ? () => this.readAloud.previous() : null],
      ['stop', active ? () => this.readAloud.stop() : null],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // An action this browser does not know.
      }
    }

    if (active && typeof MediaMetadata === 'function') {
      session.metadata = new MediaMetadata({ title: title ?? 'Nostos', artist: author ?? '' });
    }
  }

  /**
   * Where the place keeper would look: a text edition being read, with an
   * audiobook edition to continue in. Null while the dialog or read-along has the floor.
   */
  private async keeperPlace(): Promise<KeeperPlace | null> {
    const book = this.book();
    const type = this.fileType();
    if (
      !book?.id ||
      this.loadError() ||
      this.switchEditionOpen() ||
      this.readAlong.active() ||
      this.lookupSession.active() ||
      !this.lookupSession.canRunPlaceKeeper()
    ) {
      return null;
    }
    if (type !== 'epub' && type !== 'pdf') return null;

    const audio = this.switchableEditions().find(
      (edition) => edition.type?.toLowerCase() === 'audiobook',
    );
    if (!audio) return null;

    const excerpt =
      type === 'epub'
        ? (this.epubReader()?.visibleExcerpt?.() ?? null)
        : await (this.pdfReader()?.visibleExcerpt?.() ?? Promise.resolve(null));

    return excerpt && this.book()?.id === book.id
      ? { bookId: book.id, audioEditionId: audio.id, excerpt }
      : null;
  }

  // The alignment service is resolved only if the keeper ever has work to do.
  private readonly placeKeeper = new EditionPlaceKeeper(
    {
      locateAudio: (textBookId, request) =>
        this.injector.get(AlignmentService).locateAudio(textBookId, request),
    } as AlignmentService,
    () => this.keeperPlace(),
  );

  readonly switchEditionOpen = signal(false);
  readonly switchEditionFilter = signal<'all' | 'audio' | 'text'>('all');
  readonly switchAudioPosition = signal<number | null>(null);
  readonly switchVisibleExcerpt = signal<string | null>(null);

  /**
   * Captures where the reader is right now, then opens the dialog for the
   * editions shown in the More menu (non-audio from ebooks, other audiobooks
   * from audio).
   */
  openSwitchEdition(): void {
    if (!this.canSwitchEdition()) return;
    const type = this.fileType();
    const filter: 'all' | 'audio' | 'text' =
      type === 'audio' ? 'audio' : type === 'epub' || type === 'pdf' ? 'text' : 'all';
    this.openSwitchEditionFor(filter);
  }

  private openSwitchEditionFor(filter: 'all' | 'audio' | 'text'): void {
    this.switchEditionFilter.set(filter);
    this.switchAudioPosition.set(
      this.fileType() === 'audio' ? (this.audioReader()?.handoffPosition?.() ?? null) : null,
    );
    this.switchVisibleExcerpt.set(
      this.fileType() === 'epub' ? (this.epubReader()?.visibleExcerpt?.() ?? null) : null,
    );

    this.typoOpen.set(false);

    if (this.fileType() !== 'pdf') {
      this.switchEditionOpen.set(true);
      return;
    }

    // A PDF page's text is read from the document, which is asynchronous. Open
    // the dialog once it is known, so every row states the right promise.
    const bookId = this.book()?.id;
    void (this.pdfReader()?.visibleExcerpt?.() ?? Promise.resolve(null))
      .catch(() => null)
      .then((excerpt) => {
        if (this.book()?.id !== bookId) return;
        this.switchVisibleExcerpt.set(excerpt);
        this.switchEditionOpen.set(true);
      });
  }

  /** View settings panel (EPUB and PDF) toggled by the Aa control. */
  typoOpen = signal(false);
  /** The Aa control: the settings popover hangs from it and returns focus to it. */
  @ViewChild('typoToggle', { read: ElementRef }) typoToggleButton?: ElementRef<HTMLElement>;
  private readonly cdr = inject(ChangeDetectorRef);

  /**
   * EPUB/PDF chrome is absent while the reader is resting (#759). It is only a
   * visibility state: controls are absolutely overlaid, so revealing them can
   * never resize or repaginate the document.
   */
  chromeVisible = signal(false);

  /** Focus moves in and back out with the shared settings popover itself. */
  toggleTypo(): void {
    const opening = !this.typoOpen();
    if (opening) {
      this.closeSearch(false);
      this.dismissHighlightCardForTool();
      this.tocOpen.set(false);
      this.notesOpen.set(false);
      this.typoOpen.set(true);
      return;
    }
    this.closeTypo();
  }

  /**
   * Closed now, not at the next render: the popover claims Escape while it is
   * on the page, so an Escape pressed straight after the close button must
   * already find it gone and reach the shell, which then rests the chrome.
   */
  closeTypo(): void {
    this.typoOpen.set(false);
    this.cdr.detectChanges();
  }

  // ------------------------------------------------------------------
  // Shared in-book search (#761)
  // ------------------------------------------------------------------

  searchPanelOpen = signal(false);
  searchQuery = signal('');
  private searchDebounce: ReturnType<typeof setTimeout> | null = null;

  canSearch(): boolean {
    // Readiness belongs to the mounted format adapter: EPUB must finish its
    // opening/restore sequence, and PDF must have a live PDF.js find engine.
    return this.activeReader()?.searchAvailable?.() ?? false;
  }

  readerSearchState(): ReaderSearchState {
    return this.activeReader()?.searchState?.() ?? { status: 'idle', current: 0, total: 0 };
  }

  openSearch(): void {
    if (!this.canSearch()) return;
    if (!this.searchPanelOpen()) {
      this.dismissHighlightCardForTool();
      this.rememberOverlayFocus();
      this.tocOpen.set(false);
      this.notesOpen.set(false);
      this.typoOpen.set(false);
      this.searchPanelOpen.set(true);
    }
    this.focusOverlay('.reader-search-input');
  }

  toggleSearch(): void {
    if (this.searchPanelOpen()) this.closeSearch();
    else this.openSearch();
  }

  closeSearch(restoreFocus = true): void {
    if (this.searchDebounce) {
      this.timers.clear(this.searchDebounce);
      this.searchDebounce = null;
    }
    const wasOpen = this.searchPanelOpen();
    this.searchPanelOpen.set(false);
    this.searchQuery.set('');
    this.activeReader()?.clearSearch?.();
    if (restoreFocus && wasOpen) this.restoreOverlayFocus();
  }

  onSearchInput(event: Event): void {
    this.onSearchInputValue((event.target as HTMLInputElement).value);
  }

  onSearchInputValue(query: string): void {
    this.searchQuery.set(query);
    if (this.searchDebounce) {
      this.timers.clear(this.searchDebounce);
      this.searchDebounce = null;
    }
    this.searchDebounce = this.timers.after(150, () => {
      this.searchDebounce = null;
      void this.activeReader()?.search?.(query);
    });
  }

  nextSearchResult(): void {
    void this.activeReader()?.nextSearchResult?.();
  }

  previousSearchResult(): void {
    void this.activeReader()?.previousSearchResult?.();
  }

  book = signal<any>(null);
  loading = signal(true);
  loadError = signal<string | null>(null);
  notesOpen = signal(false);
  tocOpen = signal(false);
  ready = signal(false);
  private pendingGroundedSourceTarget: ReaderSourceTarget | null = null;
  private pendingSourceNoteId: string | null = null;
  private observedGroundedSourceKey: string | null | undefined;
  private latestQueryParams: ParamMap | null = null;
  private sourceNavigationGeneration = 0;
  private sourceNavigationSubscription: { unsubscribe(): void } | null = null;
  private bookNavigationSubscription: { unsubscribe(): void } | null = null;
  private currentRouteBookId: string | null = null;
  private bookLoadGeneration = 0;
  private saveFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The book's highlighter pen (issue #208). Remembered per BOOK, like the
   * reader's zoom: the pen you want depends on what you are marking up, and
   * a book you annotate in sage should come back in sage.
   */
  highlightColour = signal<HighlightColour>(DEFAULT_HIGHLIGHT_COLOUR);
  pendingSelectionText = signal<string | null>(null);
  readonly selectionPreview = computed(() => selectionPreview(this.pendingSelectionText()));
  highlightSaving = signal(false);

  /**
   * The open book's notes, their topics and the other editions' group. The
   * session owns the reads and the list (issue #1607); these keep the names the
   * shell, its template and its specs already use.
   */
  private readonly notesSession = inject(ReaderNotesSession);
  /** Lookup mode for the open book: a read-only visit that never moves the place. */
  readonly lookupSession = inject(ReaderLookupSession);
  /** True while a `continue` landing waits for its first saved position. */
  pendingContinueStrip = false;
  /** The "Read again" confirmation panel for a finished lookup. */
  readonly readAgainConfirmOpen = signal(false);
  private undoHideTimer: ReturnType<typeof setTimeout> | null = null;
  readonly dbNotes = this.notesSession.notes;
  /** The book's notes have been read once; the page readers draw from them. */
  readonly notesLoaded = this.notesSession.loaded;
  /** What the page readers draw from: null until the book's notes are in. */
  readonly readerNotes = this.notesSession.readerNotes;
  /** The book's notes could not be read; the panel offers Try again. */
  readonly notesFailed = this.notesSession.failed;
  /** Each note's topics, by note id. */
  readonly noteTopicNames = this.notesSession.topicNames;
  /** The notes panel's rows: each note, and the same note as its item shows it. */
  readonly noteRows = this.notesSession.rows;
  /** The notes made in the book's other editions, never painted on this page. */
  readonly otherEditionNotes = this.notesSession.otherEditionNotes;
  readonly otherNotesOpen = this.notesSession.otherNotesOpen;
  readonly otherNotesLabel = this.notesSession.otherNotesLabel;
  quickNoteContent = signal('');
  quickNoteTopics = signal<readonly string[]>([]);
  quickNoteSaving = signal(false);
  readonly quickNoteReady = computed(() => !draftIsEmpty({ words: this.quickNoteContent(), topics: [...this.quickNoteTopics()] }));
  /**
   * The audio position the quick-note draft was started at, as the reader
   * reports it (issue #906). Playback keeps running while the user types, so
   * the moment is pinned at the first keystroke instead of read on Save.
   */
  quickNotePinnedLocation = signal<string | null>(null);
  readonly quickNotePinnedTime = computed(() => {
    const pinned = this.quickNotePinnedLocation();
    return pinned === null ? null : formatAudioTime(Number(pinned));
  });
  saveFeedback = signal<string | null>(null);

  // Topic map for the note cards
  /** The topics by lower-cased name, for [[ ]] links in notes (the Brain's own). */
  readonly topicMap = computed(() => this.brain.lookup());

  // --- UNIFIED READER LOGIC ---
  private formatOfBook(book: any): 'pdf' | 'epub' | 'audio' | null {
    // A multi-track audiobook has tracks instead of a single file name.
    if (book?.tracks?.length) return 'audio';
    const fileName = book?.fileName?.toLowerCase();
    if (!fileName) return null;
    if (fileName.endsWith('.pdf')) return 'pdf';
    if (fileName.endsWith('.epub')) return 'epub';
    if (fileName.endsWith('.m4b') || fileName.endsWith('.m4a') || fileName.endsWith('.mp3'))
      return 'audio';
    return null;
  }

  fileType = computed<'pdf' | 'epub' | 'audio' | null>(() => this.formatOfBook(this.book()));

  readonly immersiveReader = computed(
    () => this.fileType() === 'epub' || this.fileType() === 'pdf',
  );

  /**
   * Open panels pin chrome visible even when it was invoked from a keyboard
   * shortcut while the reader was resting. Audio keeps its established chrome.
   */
  readonly chromeShown = computed(
    () =>
      !this.immersiveReader()
      || this.chromeVisible()
      || this.searchPanelOpen()
      || this.typoOpen()
      || this.tocOpen()
      || this.notesOpen()
      || this.moreOpen(),
  );

  /**
   * The docked selection bar (and highlight card) sits at the top, in the
   * header's place, so the header steps aside while a passage is offered with
   * the chrome showing (#1344). The bar lives inside the page's own stacking
   * context and cannot simply be raised above the header. The pager stays: the
   * bar no longer shares its edge.
   */
  readonly headerShown = computed(
    () =>
      this.chromeShown()
      && !(this.pendingSelectionText() !== null && !this.selectionMenuPlacement())
      && !(this.activeHighlight() !== null && !this.highlightCardPlacement()),
  );

  /**
   * How far the EPUB page slides down so a touch selection that starts under
   * the top-docked bar stays visible (#1344). A transform, so the book is not
   * re-paginated. Zero when nothing is covered.
   */
  readonly selectionShift = signal(0);
  readonly selectionShiftTransform = computed(() =>
    this.selectionShift() > 0 ? `translateY(${this.selectionShift()}px)` : null,
  );
  private touchSelectionTop: number | null = null;

  handleSelectionTouchRect(rect: SelectionAnchor | null): void {
    // The rect was measured with the current shift applied; keep the raw top.
    this.touchSelectionTop = rect ? rect.top - this.selectionShift() : null;
    this.updateSelectionShift();
  }

  /** Re-measured when the bar changes height (writing a note grows it). */
  private updateSelectionShift(): void {
    if (this.touchSelectionTop === null || !this.dockedLayout()) {
      this.selectionShift.set(0);
      return;
    }
    this.timers.after(0, () => {
      const bar = this.host.nativeElement.querySelector<HTMLElement>('[data-testid="selection-bar"]');
      if (!bar || this.touchSelectionTop === null) {
        this.selectionShift.set(0);
        return;
      }
      const gap = 12;
      const needed = bar.getBoundingClientRect().bottom + gap - this.touchSelectionTop;
      this.selectionShift.set(needed > 0 ? Math.ceil(needed) : 0);
    });
  }

  handleSurfaceInteraction(): void {
    if (!this.immersiveReader()) return;

    // A tap away from an open highlight card closes it, and does nothing else.
    if (this.highlightCard()) {
      if (!this.highlightNoteEditing() && !this.highlightNoteSaving()) this.closeHighlightCard();
      return;
    }

    // A tap on the page dismisses an open More menu, and does nothing else.
    // The CDK cannot hear a tap inside the EPUB's iframe.
    if (this.moreOpen()) {
      this.moreTrigger?.close();
      return;
    }

    // Selection UI and open tools own the gesture until they are explicitly
    // dismissed; a page tap must never make controls disappear under the user.
    if (
      this.pendingSelectionText() !== null
      || this.searchPanelOpen()
      || this.typoOpen()
      || this.tocOpen()
      || this.notesOpen()
    ) {
      return;
    }

    if (this.chromeVisible()) this.hideImmersiveChrome();
    else this.chromeVisible.set(true);
  }

  /** Keyboard way into the resting chrome: show it and focus its first tool. */
  revealChromeFromKeyboard(): void {
    this.chromeVisible.set(true);
    this.focusOverlay('.reader-header-tools button');
  }

  /**
   * Remove focus from transient chrome before making it inert. Without this,
   * Escape could strand keyboard focus inside a
   * hidden button even though the book had returned to its resting state.
   */
  private hideImmersiveChrome(): void {
    const active = this.host.nativeElement.ownerDocument.activeElement as HTMLElement | null;
    if (
      active
      && typeof active.closest === 'function'
      && active.closest(
        '.reader-header, .reader-toolbar, .notes-panel, .toc-panel, .typo-panel, .reader-search-panel, .read-aloud-bar, .read-along-bar',
      )
    ) {
      active.blur();
    }
    this.chromeVisible.set(false);
  }

  activeReader = computed<IReader | null>(() => {
    if (!this.ready()) return null;
    switch (this.fileType()) {
      case 'epub':
        return this.epubReader() ?? null;
      case 'pdf':
        return this.pdfReader() ?? null;
      case 'audio':
        return this.audioReader() ?? null;
      default:
        return null;
    }
  });

  toc = computed(() => this.activeReader()?.toc() ?? []);
  progressState = computed(() => this.activeReader()?.progress());

  // The book/chapter choice and its flash label live in ReaderProgressScope
  // (#1607); these keep the template's names, now reading the service.
  /** The chosen scope; the service falls back to the book when a chapter cannot be placed. */
  readonly progressScope = this.progress.scope;
  readonly progressScopeFlash = this.progress.flash;
  /** The toggle exists only when the reader can place a chapter. */
  readonly chapterProgressAvailable = this.progress.chapterAvailable;
  /** Chapter only when chosen AND available; otherwise silently the book bar. */
  readonly effectiveProgressScope = this.progress.effective;
  readonly progressFillPercent = this.progress.fillPercent;
  readonly progressScopeToggleLabel = this.progress.toggleLabel;
  readonly progressScopeTitle = this.progress.title;
  readonly progressLabel = this.progress.label;
  readonly progressTooltip = this.progress.tooltip;

  toggleProgressScope(): void {
    this.progress.toggle();
  }

  /**
   * Reaching 100% in a reader finishes the edition in the API. Mirror that in
   * the page's book and ask whether to finish its other editions once.
   */
  private noteReaderProgress(book: Book, percent: number): void {
    if (this.lookupSession.active()) return;
    if (this.finishProgressBookId !== book.id) {
      this.finishProgressBookId = book.id;
      this.finishProgressSawBelow100 = false;
      this.finishProgressStartedFinished =
        !!book.finishedAt || bookReadingStatusOf(book, book.otherEditions).status === 'finished';
    }
    // Opened already finished: restoring the saved end position is not a flip.
    if (this.finishProgressStartedFinished) return;
    if (percent < 100) {
      if (this.suppressFinishUntilBelow100BookId === book.id) {
        this.suppressFinishUntilBelow100BookId = null;
      }
      this.finishProgressSawBelow100 = true;
      return;
    }
    // Returning from a lookup that reached 100%: wait until the reader settles
    // back at the saved place before watching for a real finish.
    if (this.suppressFinishUntilBelow100BookId === book.id) return;
    // Opened already finished at the end: this is not a flip from Reading.
    if (book.finishedAt && !this.finishProgressSawBelow100) return;

    const flipped = !book.finishedAt || this.finishProgressSawBelow100;
    if (!flipped) return;
    const now = new Date().toISOString();
    this.book.set(markEditionsFinished(book, [book.id], now));
    this.finishProgressSawBelow100 = false;
    if (this.finishPromptedBookId === book.id) return;
    if (!finishEditionsPrompt(book)) return;
    this.finishPromptedBookId = book.id;

    this.finishEditions
      .ask(book)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((choice) => {
        if (choice === 'all') this.finishAllEditions(book, now);
      });
  }

  /** Finishes the reader's work after "Finish all editions" was chosen. */
  private finishAllEditions(book: Book, now: string): void {
    const ids = finishTargetIds(book);
    this.book.update((curr: Book | null) =>
      curr && curr.id === book.id ? markEditionsFinished(curr, ids, now) : curr,
    );
    // The service owns the PUTs; this subscription only applies their outcome.
    this.finishEditions
      .finishAll(book)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        if (this.book()?.id !== book.id) return;
        if (outcome.failedIds.length > 0) {
          this.booksService
            .get(book.id)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
              next: (updated) => {
                if (this.book()?.id === book.id) this.book.set(updated);
              },
              error: () => undefined,
            });
          this.toast.error('Could not update the status');
          return;
        }
        this.book.update((curr: Book | null) =>
          curr ? mergeFinishedUpdates(curr, outcome.updates) : curr,
        );
        this.toast.success('Marked all editions as finished');
      });
  }


  nextPage() {
    this.activeReader()?.next();
  }
  prevPage() {
    this.activeReader()?.previous();
  }
  zoomIn() {
    this.activeReader()?.zoomIn();
  }
  zoomOut() {
    this.activeReader()?.zoomOut();
  }

  handleTocClick(item: TocItem) {
    if (this.fileType() === 'epub' || this.fileType() === 'pdf') this.prepareInReaderJump();
    this.activeReader()?.goTo(item.target);
    this.tocOpen.set(false);
    this.restoreOverlayFocus();
  }

  // --- Lookup mode (PR 2C: EPUB, PDF and the persistent place bar) ---

  /** This reader's current percent without assuming a full IReader in test stand-ins. */
  private readerPercent(reader: IReader | null): number | null {
    const direct = reader?.getCurrentProgressPercent?.();
    if (typeof direct === 'number') return direct;
    try {
      const percent = reader?.progress?.()?.percentage;
      if (typeof percent === 'number') return percent;
    } catch {
      // A lightweight reader stand-in may not expose progress().
    }
    return null;
  }

  /** Enter lookup (or keep it active) before any in-reader jump navigates. */
  private prepareInReaderJump(): void {
    const type = this.fileType();
    if (type !== 'epub' && type !== 'pdf') return;
    const reader = this.activeReader();
    if (!reader) return;
    if (this.lookupSession.active()) {
      this.lookupSession.enterFromInReaderJump();
      return;
    }
    const flushed = reader.flushPendingProgress?.() === true;
    const book = this.book();
    const flushedPlace = flushed
      ? {
          location: reader.getCurrentLocation?.() ?? book?.lastLocation ?? null,
          percent: this.readerPercent(reader) ?? book?.progressPercent ?? null,
        }
      : undefined;
    const entered = this.lookupSession.enterFromInReaderJump(flushedPlace);
    if (entered) reader.cancelPendingProgress?.();
  }

  /**
   * Enter lookup for a same-book source-link query-param change, flushing
   * pending progress first and keeping an unstarted book unstarted.
   */
  private prepareLookupEntry(options: { forceEvenIfUnstarted?: boolean } = {}): void {
    const book = this.book();
    const format = this.formatOfBook(book);
    if (!book || !format) return;
    if (this.lookupSession.active()) {
      this.lookupSession.enterFromInReaderJump();
      return;
    }
    const reader = this.activeReader();
    const flushed = reader?.flushPendingProgress?.() === true;
    const flushedPlace = flushed
      ? {
          location: reader?.getCurrentLocation?.() ?? book.lastLocation ?? null,
          percent: this.readerPercent(reader) ?? book.progressPercent ?? null,
        }
      : undefined;
    if (this.lookupSession.enterFromInReaderJump(flushedPlace)) {
      reader?.cancelPendingProgress?.();
      return;
    }
    if (!options.forceEvenIfUnstarted) return;
    this.lookupSession.initializeForBook({
      bookId: book.id,
      format,
      location: book.lastLocation ?? null,
      percent: book.progressPercent ?? null,
      finishedAt: book.finishedAt ?? null,
      overallStatus: bookReadingStatusOf(book, book.otherEditions).status,
      hasSourceTarget: true,
      intent: 'lookup',
    });
  }

  /** A reader's internal link or search result is about to jump: enter lookup. */
  handleInReaderJumpRequested(): void {
    this.prepareInReaderJump();
  }

  readonly lookupBarVisible = computed(
    () =>
      !this.loading() &&
      !this.loadError() &&
      !!this.book() &&
      (this.immersiveReader() || this.fileType() === 'audio') &&
      !(this.readAlong.active() && this.readAlong.detached()) &&
      (this.lookupSession.active() ||
        !!this.lookupSession.placeMovedUndo() ||
        !!this.lookupSession.resumeOffer()),
  );

  /**
   * Detached live read-along: keep the ebook's saved place from before the
   * manual page turn and enter lookup without flushing the page just turned.
   */
  private enterLookupWhileDetachedReadAlong(): void {
    const reader = this.activeReader();
    if (!this.lookupSession.active()) {
      const entered = this.lookupSession.enterFromInReaderJump();
      if (!entered) {
        const book = this.book();
        const format = this.formatOfBook(book);
        if (!book || !format) return;
        this.lookupSession.initializeForBook({
          bookId: book.id,
          format,
          location: book.lastLocation ?? null,
          percent: book.progressPercent ?? null,
          finishedAt: book.finishedAt ?? null,
          overallStatus: bookReadingStatusOf(book, book.otherEditions).status,
          hasSourceTarget: true,
          intent: 'lookup',
        });
      }
    }
    reader?.cancelPendingProgress?.();
  }

  lookupGoBack(): void {
    const currentPercent = this.progressState()?.percentage ?? 0;
    const savedPercent = this.lookupSession.savedPlace()?.percent ?? null;
    const bookId = this.book()?.id ?? null;
    if (bookId && currentPercent >= 100 && (savedPercent === null || savedPercent < 100)) {
      this.suppressFinishUntilBelow100BookId = bookId;
    }
    const place = this.lookupSession.endViaGoBack();
    this.readAgainConfirmOpen.set(false);
    if (place?.location) {
      void this.activeReader()?.returnToSavedPlace?.(place.location);
    }
    this.clearSourceQueryParams();
  }

  lookupReadFromHere(): void {
    const book = this.book();
    if (!book) return;
    const reader = this.activeReader();
    let saved = reader?.saveCurrentPlaceNow?.() ?? null;
    if (!saved && this.fileType() === 'audio' && reader) return;
    if (!saved) {
      const location =
        reader?.getCurrentLocation?.() ?? book.lastLocation ?? '';
      const percentage =
        this.readerPercent(reader) ?? book.progressPercent ?? 0;
      if (!location && !(percentage > 0)) return;
      saved = { location, percentage };
      reader?.cancelPendingProgress?.();
      this.booksService
        .updateProgress(book.id, location, percentage)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          error: (error) => console.warn('Could not save reading progress:', error),
        });
    }
    this.lookupSession.endViaReadFromHere(saved.location, saved.percentage);
    this.book.update((b: Book | null) =>
      b && b.id === book.id
        ? { ...b, lastLocation: saved!.location, progressPercent: saved!.percentage }
        : b,
    );
    this.scheduleUndoHide();
    this.clearSourceQueryParams();
  }

  openReadAgainConfirm(): void {
    this.readAgainConfirmOpen.set(true);
  }

  cancelReadAgain(): void {
    this.readAgainConfirmOpen.set(false);
  }

  confirmReadAgain(): void {
    const book = this.book();
    const reader = this.activeReader();
    const saved = reader?.saveCurrentPlaceNow?.({ reopen: true }) ?? null;
    if (!saved && this.fileType() === 'audio' && reader) return;
    const location =
      saved?.location ??
      reader?.getCurrentLocation?.() ??
      book?.lastLocation ??
      '';
    const percentage =
      saved?.percentage ??
      this.readerPercent(reader) ??
      book?.progressPercent ??
      0;
    if (!saved && book?.id) {
      reader?.cancelPendingProgress?.();
      this.booksService
        .updateProgress(book.id, location, percentage, undefined, { reopen: true })
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          error: (error) => console.warn('Could not save reading progress:', error),
        });
    }
    this.lookupSession.endViaReadAgain(location, percentage);
    this.book.update((b: Book | null) =>
      b
        ? { ...b, finishedAt: null, progressPercent: percentage, lastLocation: location }
        : b,
    );
    this.readAgainConfirmOpen.set(false);
    this.clearSourceQueryParams();
  }

  undoPlaceMoved(): void {
    const undo = this.lookupSession.placeMovedUndo();
    if (!undo) return;
    this.timers.clear(this.undoHideTimer);
    this.undoHideTimer = null;
    this.lookupSession.clearPlaceMovedUndo();
    const book = this.book();
    const previous = undo.previousPlace;
    const bookId = book?.id ?? previous.bookId;
    if (!bookId) return;
    const hadPlace = !!previous.location || (previous.percent ?? 0) > 0;
    if (hadPlace) {
      this.booksService
        .updateProgress(bookId, previous.location ?? '', previous.percent ?? 0)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          error: (error) => console.warn('Could not restore reading progress:', error),
        });
      if (previous.location) {
        void this.activeReader()?.returnToSavedPlace?.(previous.location);
      }
      this.lookupSession.recordNormalReadingPlace(previous.location, previous.percent);
      this.book.update((b: Book | null) =>
        b && b.id === bookId
          ? { ...b, lastLocation: previous.location, progressPercent: previous.percent }
          : b,
      );
    } else {
      this.booksService
        .resetProgress(bookId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          error: (error) => console.warn('Could not restore reading progress:', error),
        });
      this.lookupSession.recordNormalReadingPlace(null, null);
      this.book.update((b: Book | null) =>
        b && b.id === bookId ? { ...b, lastLocation: null, progressPercent: 0 } : b,
      );
    }
  }

  continueFromResumeOffer(): void {
    const offer = this.lookupSession.consumeResumeOffer();
    if (!offer) return;
    const reader = this.activeReader();
    const bookId = this.book()?.id ?? offer.bookId;
    reader?.cancelPendingProgress?.();
    reader?.goTo(offer.location);
    this.booksService
      .updateProgress(bookId, offer.location, offer.percent)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error) => console.warn('Could not save reading progress:', error),
      });
    this.lookupSession.recordNormalReadingPlace(offer.location, offer.percent);
    this.book.update((b: Book | null) =>
      b && b.id === bookId
        ? { ...b, lastLocation: offer.location, progressPercent: offer.percent }
        : b,
    );
  }

  /** A normal progress save landed: record the place and clear a continue landing's URL params. */
  onReaderProgressSaved(report?: { location: string; percentage: number }): void {
    if (report && !this.lookupSession.active()) {
      this.lookupSession.recordNormalReadingPlace(report.location, report.percentage);
    }
    if (!this.pendingContinueStrip) return;
    this.pendingContinueStrip = false;
    this.clearSourceQueryParams();
  }

  /** Lookup ended by paging back onto the saved place: drop the source params. */
  handleLookupEndedAutomatically(): void {
    this.clearSourceQueryParams();
  }

  private scheduleUndoHide(): void {
    this.timers.clear(this.undoHideTimer);
    this.undoHideTimer = this.timers.after(8000, () => {
      this.undoHideTimer = null;
      this.lookupSession.clearPlaceMovedUndo();
    });
  }

  /**
   * Remove every source position and intent query param with `replaceUrl`,
   * so a refresh is an ordinary open. Never called during active lookup.
   */
  private clearSourceQueryParams(): void {
    if (this.lookupSession.active()) return;
    this.sourceNavigationGeneration++;
    this.pendingGroundedSourceTarget = null;
    this.pendingSourceNoteId = null;
    this.observedGroundedSourceKey = null;
    const snapshot = this.route.snapshot.queryParamMap;
    const latest = this.latestQueryParams;
    const hasParams = (params: ParamMap | null | undefined): boolean =>
      !!params && (hasReaderSourceParams(params) || params.has('intent'));
    if (!hasParams(snapshot) && !hasParams(latest)) return;
    this.latestQueryParams = null;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: clearedReaderSourceQueryParams(),
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  // --- INITIALIZATION ---

  ngOnInit() {
    // A captured selection remains explicit assistant context while its
    // contextual menu is open. This survives focus moving into Ask Nostos,
    // which otherwise collapses a native PDF selection before the turn is sent.
    this.unregisterSelectionAssistantContext = this.assistantContext.register(
      () => ({
        selectedText: this.pendingSelectionText() ?? this.activeHighlight()?.selectedText ?? null,
      }),
      { explicit: true },
    );
    this.watchBookNavigation();
    this.watchGroundedSourceNavigation();
    // The keyboard covers the page instead of shrinking the reader, which
    // re-paginated the book under the passage being marked (#1270).
    if (typeof window !== 'undefined') {
      this.stopKeyboardOverlay = overlayKeyboardWhileReading(this.host.nativeElement);
      window.addEventListener('pagehide', this.onPageHide);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this.onDocumentKeydown);
    }
  }

  ngOnDestroy(): void {
    this.lookupSession.persistSustainedOfferIfNeeded();
    this.timers.clear(this.undoHideTimer);
    this.undoHideTimer = null;
    this.timers.clear(this.searchDebounce);
    this.searchDebounce = null;
    this.placeKeeper.stop();
    this.readAlong.stop();
    this.activeReader()?.clearSearch?.();
    this.bookNavigationSubscription?.unsubscribe();
    this.sourceNavigationSubscription?.unsubscribe();
    this.sourceNavigationGeneration++;
    this.bookLoadGeneration++;
    this.pendingGroundedSourceTarget = null;
    this.unregisterSelectionAssistantContext?.();
    this.unregisterSelectionAssistantContext = null;
    this.timers.clear(this.saveFeedbackTimer);
    this.timers.clear(this.flashTimer);
    this.dockQuery?.removeEventListener?.('change', this.onDockQueryChange);
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.onDocumentKeydown);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.onPageHide);
    }
    this.stopKeyboardOverlay?.();
    this.stopKeyboardOverlay = null;
  }

  /** Leaving or hiding the reader keeps any sustained lookup offer for next time. */
  readonly onPageHide = (): void => {
    this.lookupSession.persistSustainedOfferIfNeeded();
  };

  private watchBookNavigation(): void {
    const paramMap = this.route.paramMap;
    if (typeof paramMap?.subscribe === 'function') {
      this.bookNavigationSubscription = paramMap
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((params) => {
          const id = params.get('id');
          if (id && id !== this.currentRouteBookId) this.loadBook(id);
        });
      return;
    }

    const id = this.route.snapshot.paramMap.get('id');
    if (id) this.loadBook(id);
    else {
      this.loading.set(false);
      this.loadError.set('This reader link is missing a book.');
    }
  }

  private loadBook(id: string): void {
    // Leaving a book after reading on during lookup keeps the resume offer.
    // The session is not reset here: the old AudioReader is torn down while
    // the next book loads and must still see lookup active, so its destroy
    // path cannot write the lookup position. The next book initializes (or
    // resets) the session once it arrives.
    this.lookupSession.persistSustainedOfferIfNeeded();
    this.pendingContinueStrip = false;
    this.readAgainConfirmOpen.set(false);
    this.timers.clear(this.undoHideTimer);
    this.undoHideTimer = null;
    // Clear transient format state while the previous mounted reader is still
    // reachable. Once ready=false, activeReader() deliberately disappears.
    this.closeSearch(false);
    this.readAlong.stop({
      persist: parseReaderNavigationIntent(this.route.snapshot.queryParamMap) !== 'lookup',
    });
    this.readAlong.clearPrefetchCache();
    this.pendingListenAlongAudioId.set(null);
    this.lastListenAlongParam = null;
    this.currentRouteBookId = id;
    const generation = ++this.bookLoadGeneration;

    this.ready.set(false);
    this.loading.set(true);
    this.loadError.set(null);
    this.book.set(null);
    this.notesSession.reset();
    this.pendingSelectionText.set(null);
    this.closeHighlightCard();
    this.repinNote.set(null);
    this.repinSaving.set(false);
    this.highlightSaving.set(false);
    this.quickNoteSaving.set(false);
    this.quickNotePinnedLocation.set(null);
    this.tocOpen.set(false);
    this.notesOpen.set(false);
    this.typoOpen.set(false);
    this.chromeVisible.set(false);

    // The same locator can be valid for two different books. Reset the source
    // key when the route book changes so a cross-book citation is consumed
    // after the new reader binds rather than being mistaken for a duplicate.
    this.observedGroundedSourceKey = undefined;
    // ActivatedRoute.snapshot is already updated for the navigation when
    // paramMap emits. Reading it here avoids briefly carrying the previous
    // book's source query into the new reader if query params are also changing.
    this.onGroundedSourceParams(this.route.snapshot.queryParamMap);

    this.booksService.get(id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (b) => {
        if (generation !== this.bookLoadGeneration) return;
        const format = this.formatOfBook(b);
        const overallStatus = bookReadingStatusOf(b, b.otherEditions).status;
        const params = this.route.snapshot.queryParamMap;
        const hasSourceTarget = hasReaderSourceParams(params);
        const intent = parseReaderNavigationIntent(params);
        if (format) {
          this.lookupSession.initializeForBook({
            bookId: b.id,
            format,
            location: b.lastLocation ?? null,
            percent: b.progressPercent ?? null,
            finishedAt: b.finishedAt ?? null,
            overallStatus,
            hasSourceTarget,
            intent,
          });
          this.pendingContinueStrip = intent === 'continue' && !this.lookupSession.active();
        } else {
          this.lookupSession.reset();
          this.pendingContinueStrip = false;
        }
        this.book.set(b);
        this.recentItems.recordBook(b);
        this.loading.set(false);
        this.notesSession.load(b);
        this.timers.after(100, () => {
          if (generation !== this.bookLoadGeneration) return;
          this.ready.set(true);
          this.navigateGroundedSource(this.sourceNavigationGeneration);
        });
      },
      error: (err: unknown) => {
        if (generation !== this.bookLoadGeneration) return;
        this.lookupSession.reset();
        this.loading.set(false);
        this.ready.set(false);
        // A deleted book (or a stale link) is not a network fault: say so.
        this.loadError.set(
          err instanceof HttpErrorResponse && err.status === 404
            ? 'This book is not in your library any more.'
            : 'Nostos could not open this book.',
        );
      },
    });
  }

  /** A format's chunk failed to load; only a fresh page asks for it again. */
  reloadPage(): void {
    window.location.reload();
  }

  retryBookLoad(): void {
    const id = this.currentRouteBookId ?? this.route.snapshot.paramMap.get('id');
    if (id) this.loadBook(id);
  }

  private watchGroundedSourceNavigation(): void {
    // Real Angular routes expose queryParamMap as a live observable. Keep the
    // snapshot fallback for lightweight embedded/test hosts that only provide
    // a minimal ActivatedRoute shape.
    const queryParamMap = this.route.queryParamMap;
    if (typeof queryParamMap?.subscribe === 'function') {
      this.sourceNavigationSubscription = queryParamMap
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((params) => this.onGroundedSourceParams(params));
      return;
    }

    this.onGroundedSourceParams(this.route.snapshot.queryParamMap);
  }

  private onGroundedSourceParams(params: ParamMap | null | undefined): void {
    if (params) this.latestQueryParams = params;
    const listenAlong = params?.get('listenAlong')?.trim() || null;
    if (listenAlong && listenAlong !== this.lastListenAlongParam) {
      this.lastListenAlongParam = listenAlong;
      this.pendingListenAlongAudioId.set(listenAlong);
    } else if (!listenAlong) {
      this.lastListenAlongParam = null;
    }
    const target = this.parseGroundedSourceTarget(params);
    const sourceNote = params?.get('sourceNote')?.trim().toLowerCase() || null;
    const intent = parseReaderNavigationIntent(params);
    const targetKey = target ? JSON.stringify(target) : sourceNote ? `note:${sourceNote}` : null;
    const key = targetKey ? `${intent ?? ''}:${targetKey}` : null;

    // Query-param emissions can include unrelated reader state. Re-navigate only
    // when the grounded target itself changes. Clearing the source params resets
    // the observed key, so browser back/forward can consume the same citation
    // again later.
    if (key === this.observedGroundedSourceKey) return;

    this.observedGroundedSourceKey = key;
    this.sourceNavigationGeneration++;
    this.pendingGroundedSourceTarget = target;
    this.pendingSourceNoteId = target ? null : sourceNote;

    if (key && this.book() && this.isLoadedBookForCurrentRoute()) {
      if (intent === 'lookup') {
        // A same-book lookup link flushes reading progress, then enters lookup
        // even when the book has not been started.
        this.prepareLookupEntry({ forceEvenIfUnstarted: true });
      } else if (intent === 'continue') {
        const status = bookReadingStatusOf(this.book(), this.book()?.otherEditions).status;
        if (status !== 'finished') this.pendingContinueStrip = true;
      }
    }

    if (this.pendingSourceNoteId) this.jumpToSourceNote(this.sourceNavigationGeneration);

    if (target && this.ready()) {
      const generation = this.sourceNavigationGeneration;
      // Route reuse can emit query params just before the new :id. Defer one
      // turn so a cross-book citation never navigates the old mounted reader.
      this.timers.after(0, () => {
        if (generation !== this.sourceNavigationGeneration) return;
        if (!this.isLoadedBookForCurrentRoute()) return;
        this.navigateGroundedSource(generation);
      });
    }
  }

  private parseGroundedSourceTarget(
    params: ParamMap | null | undefined,
  ): ReaderSourceTarget | null {
    if (!params) return null;

    const sourcePage = Number(params.get('sourcePage'));
    const sourceTimeRaw = params.get('sourceTime');
    const sourceTime = sourceTimeRaw === null ? Number.NaN : Number(sourceTimeRaw);
    const sourceCfi = params.get('sourceCfi');
    const sourceHref = params.get('sourceHref');
    const sourceSpineRaw = params.get('sourceSpine');
    const sourceOffsetRaw = params.get('sourceOffset');
    const sourceExcerpt = params.get('sourceExcerpt');

    if (Number.isFinite(sourceTime) && sourceTime >= 0) {
      return { type: 'audio', audioTime: sourceTime };
    }

    if (Number.isInteger(sourcePage) && sourcePage > 0) {
      return {
        type: 'pdf',
        pdfPage: sourcePage,
        pdfPageLabel: params.get('sourcePageLabel'),
        // Only a landing from another edition carries the passage to mark.
        ...(sourceExcerpt ? { excerpt: sourceExcerpt } : {}),
      };
    }

    if (sourceCfi || sourceHref) {
      const spine = sourceSpineRaw === null ? null : Number(sourceSpineRaw);
      const offset = sourceOffsetRaw === null ? null : Number(sourceOffsetRaw);
      return {
        type: 'epub',
        epubCfi: sourceCfi,
        epubResourceHref: sourceHref,
        epubSpineIndex: Number.isInteger(spine) ? spine : null,
        epubTextOffset: Number.isInteger(offset) && (offset ?? -1) >= 0 ? offset : null,
        excerpt: sourceExcerpt,
        ...(params.get('sourceMark') === 'sentence' ? { markSentence: true } : {}),
      };
    }

    return null;
  }

  private isLoadedBookForCurrentRoute(): boolean {
    const routeBookId = this.currentRouteBookId;
    const loadedBookId = this.book()?.id;
    if (!routeBookId || typeof loadedBookId !== 'string') return false;

    // Keep exact equality for lightweight/test hosts that use synthetic ids,
    // but only relax casing when both values are well-formed GUIDs. This avoids
    // treating arbitrary malformed route text as equivalent book identity.
    if (routeBookId === loadedBookId) return true;

    const guidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!guidPattern.test(routeBookId) || !guidPattern.test(loadedBookId)) return false;

    return routeBookId.toLowerCase() === loadedBookId.toLowerCase();
  }

  private navigateGroundedSource(generation: number): void {
    // A newer query-param target supersedes any delayed retry from an older one.
    if (generation !== this.sourceNavigationGeneration) return;

    const target = this.pendingGroundedSourceTarget;
    if (!target) return;

    // All grounded-navigation entry points, including the initial delayed load,
    // must still belong to the book currently represented by the route.
    if (!this.isLoadedBookForCurrentRoute()) return;

    // No reader yet: the target stays pending for the effect that watches it.
    const reader = this.activeReader();
    if (!reader?.goToSource) return;

    this.pendingGroundedSourceTarget = null;
    void reader.goToSource(target);
  }

  /** The topics changed (a note was saved): read them again. */
  loadTopics() {
    this.brain.refresh();
  }

  // ------------------------------------------------------------------
  // Passages (issue #1014): two marks in either order, then a save sheet.
  // ------------------------------------------------------------------

  /** One end of a passage, waiting for the other. Kept per book across visits. */
  readonly passageMark = signal<PassageMark | null>(null);
  readonly passageSheetOpen = signal(false);
  readonly passageDraft = signal<PassageDraft | null>(null);
  readonly passageBuilding = signal(false);
  readonly passageBuildFailed = signal(false);
  readonly passageSaving = signal(false);
  readonly passageTitle = signal('');
  readonly passageNote = signal('');
  readonly passageTopics = signal<readonly string[]>([]);
  private passageBuildSeq = 0;
  readonly formatAudioTime = formatAudioTime;

  /** The reader in use can mark passages. */
  readonly canMarkPassage = computed(() => !!this.activeReader()?.passageMarkFromSelection);
  /** ...and can mark one where it stands, with nothing selected (PDF page, audio time). */
  readonly canMarkPassageHere = computed(() => !!this.activeReader()?.passageMarkHere);

  /** The passage viewer, opened from this reader's notes, turns this book. */
  readonly passageViewerOptions: Omit<PassageViewerRequest, 'noteId'> = {
    openInBook: (passage: Passage) => {
      this.notesOpen.set(false);
      this.prepareInReaderJump();
      // A PDF turns to a page number; a CFI or a time stays a string.
      const page = passage.anchorKind === 'pdf_page' ? Number(passage.start) : NaN;
      this.activeReader()?.goTo(Number.isInteger(page) && page > 0 ? page : passage.start);
    },
  };

  /**
   * "Mark passage" on a selection. The first mark is kept and the reader reads
   * on (or turns back); the second, anywhere in the book, opens the save sheet
   * with the passage between them, whichever came first.
   */
  markPassage(): void {
    const mark = this.activeReader()?.passageMarkFromSelection?.() ?? null;
    if (!mark) return;
    this.discardHighlight();
    this.takePassageMark(mark);
  }

  /** "Mark passage here" from More: the page or time the reader is at. */
  markPassageHere(): void {
    const mark = this.activeReader()?.passageMarkHere?.() ?? null;
    if (mark) this.takePassageMark(mark);
  }

  private takePassageMark(mark: PassageMark): void {
    const bookId = this.book()?.id;
    if (!bookId) return;

    const first = this.passageMark();
    if (!first || first.format !== mark.format) {
      this.passageMark.set(mark);
      writePassageMark(bookId, mark);
      this.showSaveFeedback('Passage started');
      return;
    }
    void this.openPassageSheet(first, mark);
  }

  /** Turn to the waiting mark, to see where the passage starts or ends. */
  goToPassageMark(): void {
    const mark = this.passageMark();
    if (mark) {
      this.prepareInReaderJump();
      this.activeReader()?.goTo(mark.start);
    }
  }

  cancelPassageMark(): void {
    const bookId = this.book()?.id;
    this.passageMark.set(null);
    if (bookId) writePassageMark(bookId, null);
  }

  private async openPassageSheet(a: PassageMark, b: PassageMark): Promise<void> {
    const seq = ++this.passageBuildSeq;
    this.passageDraft.set(null);
    this.passageBuildFailed.set(false);
    this.passageBuilding.set(true);
    this.passageTitle.set('');
    this.passageNote.set('');
    this.passageTopics.set([]);
    this.passageSheetOpen.set(true);

    let draft: PassageDraft | null = null;
    try {
      draft = (await this.activeReader()?.buildPassage?.(a, b)) ?? null;
    } catch (error) {
      console.warn('Could not gather the passage:', error);
    }
    if (seq !== this.passageBuildSeq) return;
    this.passageBuilding.set(false);
    if (!draft) {
      this.passageBuildFailed.set(true);
      return;
    }
    this.passageDraft.set(draft);
    this.passageTitle.set(draft.title);
  }

  closePassageSheet(): void {
    if (this.passageSaving()) return;
    this.passageBuildSeq++;
    this.passageSheetOpen.set(false);
    this.passageDraft.set(null);
    this.passageBuilding.set(false);
  }

  savePassage(): void {
    const bookId = this.book()?.id;
    const draft = this.passageDraft();
    const title = this.passageTitle().trim();
    if (!bookId || !draft || !title || this.passageSaving()) return;

    this.passageSaving.set(true);
    const note = draftToSave({ words: this.passageNote(), topics: [...this.passageTopics()] });
    this.notesService
      .create(bookId, {
        content: note.words,
        ...(note.topics.length ? { topics: note.topics } : {}),
        kind: 'passage',
        passageTitle: title,
        sourceAnchorKind: draft.anchorKind,
        sourceAnchorValue: draft.start,
        passageEnd: draft.end,
        selectedText: draft.text ?? undefined,
        passageHtml: draft.html ?? undefined,
        highlightColour: this.highlightColour(),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          this.passageSaving.set(false);
          this.cancelPassageMark();
          this.closePassageSheet();
          this.notesSession.addCreated(bookId, created);
          this.showSaveFeedback('Passage saved');
        },
        error: () => {
          this.passageSaving.set(false);
          this.toast.error('Could not save the passage');
        },
      });
  }

  /** The reader found a note's text in the book; keep the list in step. */
  handleNoteLocated(located: Note) {
    this.notesSession.noteLocated(located);
  }

  /**
   * A link from outside the reader can name a note instead of a location: an
   * imported highlight has none until this reader has found it, and a stale one
   * is pinned again here; only the open reader can do either. Runs again as the notes and the reader arrive, then jumps.
   */
  private jumpToSourceNote(generation: number): void {
    if (generation !== this.sourceNavigationGeneration) return;
    const noteId = this.pendingSourceNoteId;
    if (!noteId) return;

    const reader = this.isLoadedBookForCurrentRoute() ? this.activeReader() : null;
    const note = this.dbNotes().find((candidate) => candidate.id.toLowerCase() === noteId);
    if (!reader || !note) return;

    this.pendingSourceNoteId = null;
    // A lookup link is already active from the query params or the book load;
    // a continue link stays an ordinary open.
    if (this.lookupSession.active()) this.prepareInReaderJump();
    // A stale highlight has no place to jump to: the link is its Re-pin action.
    if (noteNeedsRepin(note)) this.onRepinNote(note);
    else this.jumpToNote(reader, note);
  }

  handleNoteCreated(created: Note) {
    const id = this.book()?.id;
    if (id) this.notesSession.addCreated(id, created);
    // Saving a mark must leave the passage visible. Notes only opens when the
    // reader explicitly asks for it.
    this.pendingSelectionText.set(null);
    this.highlightSaving.set(false);
    this.showSaveFeedback(this.committingNote ? 'Note saved' : 'Highlight saved');
    this.resetSelectionMenu();
  }

  toggleNotes() {
    const opening = !this.notesOpen();
    if (opening) {
      this.closeSearch(false);
      this.dismissHighlightCardForTool();
      this.rememberOverlayFocus();
      this.tocOpen.set(false);
      this.typoOpen.set(false);
      this.notesOpen.set(true);
      this.focusOverlay('.notes-panel.open .notes-header button');
      return;
    }
    this.notesOpen.set(false);
    if (!this.quickNoteReady()) this.quickNotePinnedLocation.set(null);
    this.restoreOverlayFocus();
  }

  /**
   * The player's "Add note" button (and its N shortcut): open Notes &
   * Highlights with the quick-note composer focused. The playback moment is
   * pinned at the tap, not on the first keystroke, so playback continuing while
   * the panel opens and the listener types never moves it.
   */
  addNoteAtCurrentMoment(): void {
    // A draft already in progress keeps the moment it was started at.
    if (!this.quickNoteReady()) {
      const reader = this.audioReader() ?? this.activeReader();
      this.quickNotePinnedLocation.set(reader?.getCurrentLocation() ?? null);
    }
    if (!this.notesOpen()) {
      this.closeSearch(false);
      this.dismissHighlightCardForTool();
      this.rememberOverlayFocus();
      this.tocOpen.set(false);
      this.typoOpen.set(false);
      this.notesOpen.set(true);
    }
    this.notesPanel()?.openComposer();
  }

  /** The quick note's empty draft was cancelled: drop the audio moment it held. */
  cancelQuickNote(): void {
    if (!this.quickNoteReady()) this.quickNotePinnedLocation.set(null);
  }

  /**
   * Adopt the stored pen whenever the open book changes. Written as an effect on
   * `book()` so it holds no matter which path loaded the book.
   */
  setHighlightColour(colour: HighlightColour): void {
    this.highlightColour.set(colour);
    const bookId = this.book()?.id;
    if (bookId) writeHighlightColour(bookId, colour);
  }

  commitHighlight() {
    if (this.highlightSaving()) return;
    this.committingNote = false;
    this.highlightSaving.set(true);
    // The pen is handed over explicitly so the save never depends on the
    // reader's pen input having caught up with a dot tapped a moment ago.
    this.activeReader()?.commitHighlight('', this.highlightColour());
  }

  /** "Add note": reveal the note field in the same menu, at the text. */
  openNoteDraft(): void {
    this.noteDraftOpen.set(true);
    this.updateSelectionShift();
    this.timers.after(0, () => {
      this.host.nativeElement
        .querySelector<HTMLTextAreaElement>('#selection-note-input')
        ?.focus({ preventScroll: true });
    });
  }

  /** Saves the mark together with the typed note, through the same commit. */
  saveNote(): void {
    if (!this.noteDraftReady() || this.highlightSaving()) return;
    const draft = draftToSave({ words: this.noteDraft(), topics: [...this.noteDraftTopics()] });
    this.committingNote = true;
    this.highlightSaving.set(true);
    this.activeReader()?.commitHighlight(draft.words, this.highlightColour(), draft.topics);
  }

  /**
   * Copy (#657). A desktop mouse selection now opens the menu on release, and
   * the capture replaces the native selection with the pending mark, so the
   * menu carries the copy action the browser selection used to provide. The
   * passage is copied in full, not the clamped preview; the menu then closes
   * without saving, like any other non-saving choice.
   */
  copySelection(): void {
    const text = this.pendingSelectionText();
    if (!text || this.highlightSaving()) return;
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard) {
      this.toast.error('Copying is not available in this browser');
      return;
    }
    clipboard.writeText(text).then(
      () => {
        this.toast.success('Text copied');
        this.discardHighlight();
      },
      () => this.toast.error('Could not copy the passage'),
    );
  }

  handleCommitFailed() {
    // Keep the bar open with the pending capture; the failed save must not
    // lose a difficult mobile selection.
    this.highlightSaving.set(false);
  }

  discardHighlight() {
    this.activeReader()?.discardHighlight();
    this.pendingSelectionText.set(null);
    this.highlightSaving.set(false);
    this.resetSelectionMenu();
  }

  handleSelectionCaptured(text: string) {
    // A new selection is the reader's next move; the card it began from closes.
    this.closeHighlightCard();
    // A touch selection is offered again each time its handles settle; that
    // must not throw away a note already being typed for it.
    const replacing = this.pendingSelectionText() !== null;
    this.pendingSelectionText.set(text);
    if (replacing) this.selectionAnchor.set(null);
    else this.resetSelectionMenu();
  }

  /**
   * A tap on the page while the docked bar is open. It drops the offered
   * passage, unless a note is being written or saved for it: a stray tap on
   * the book must not cost the reader their text.
   */
  handleSelectionDismissed(): void {
    if (this.noteDraftOpen() || this.highlightSaving()) return;
    if (this.pendingSelectionText() === null) return;
    this.discardHighlight();
  }

  /**
   * Anchors the menu at the captured selection. On desktop the menu takes
   * focus (without scrolling) so Escape and keyboard actions reach it; the
   * docked phone bar deliberately leaves focus alone.
   *
   * The selection was made with the pointer inside the book's iframe, so the
   * browser treats this script focus as keyboard focus and drew the focus ring
   * round Highlight for a mouse user: a second, heavier outline on the primary
   * action. `data-pointer-focus` hides that ring until the first key press in
   * the menu (or the button losing focus), so a keyboard user still sees where
   * focus is the moment they use it.
   */
  handleSelectionAnchored(anchor: SelectionAnchor | null) {
    this.selectionAnchor.set(anchor);
    if (!this.selectionMenuPlacement()) return;
    this.timers.after(0, () => {
      const primary = this.host.nativeElement.querySelector<HTMLButtonElement>(
        '.selection-menu .selection-primary',
      );
      if (!primary) return;
      primary.setAttribute('data-pointer-focus', '');
      const showRing = () => primary.removeAttribute('data-pointer-focus');
      primary.addEventListener('keydown', showRing, { once: true });
      primary.addEventListener('blur', showRing, { once: true });
      primary.focus({ preventScroll: true });
    });
  }

  private resetSelectionMenu(): void {
    this.touchSelectionTop = null;
    this.selectionShift.set(0);
    this.selectionAnchor.set(null);
    this.noteDraftOpen.set(false);
    this.noteDraft.set('');
    this.noteDraftTopics.set([]);
  }

  /**
   * A click or tap landed on saved highlights. Overlapping marks open the
   * newest, the one drawn on top. Tapping the open highlight again closes it.
   * A pending selection owns the page until it is saved or dropped.
   */
  handleHighlightActivated(hits: HighlightHit[]): void {
    if (this.pendingSelectionText() !== null || this.highlightSaving()) return;
    if (this.highlightNoteEditing() || this.highlightNoteSaving()) return;

    const byId = this.fileType() === 'pdf';
    let best: { note: Note; anchor: HighlightHit['anchor'] } | null = null;
    for (const hit of hits) {
      const note = this.dbNotes().find((candidate) =>
        byId ? candidate.id === hit.identifier : candidate.cfiRange === hit.identifier,
      );
      if (!note) continue;
      if (!best || createdAtOf(note) > createdAtOf(best.note)) best = { note, anchor: hit.anchor };
    }
    if (!best) return;

    if (this.highlightCard()?.noteId === best.note.id) {
      this.closeHighlightCard();
      return;
    }

    this.typoOpen.set(false);
    this.highlightNoteEditing.set(false);
    this.highlightNoteDraft.set('');
    this.highlightNoteTopics.set([]);
    this.highlightCard.set({ noteId: best.note.id, anchor: best.anchor });

    // Desktop: focus moves into the card so Escape and the keyboard reach it.
    // A phone keeps focus where it was, as the docked selection bar does, and
    // a save notice still showing would sit on the docked card's actions.
    if (!this.highlightCardPlacement()) {
      this.clearSaveFeedback();
      return;
    }
    this.timers.after(0, () => {
      this.host.nativeElement
        .querySelector<HTMLElement>('.highlight-card [data-autofocus]')
        ?.focus({ preventScroll: true });
    });
  }

  /**
   * A reader tool opened over the page: the card steps aside for it, unless a
   * note is being written in it, which is never thrown away unasked.
   */
  private dismissHighlightCardForTool(): void {
    if (this.highlightCard() && !this.highlightNoteEditing() && !this.highlightNoteSaving()) {
      this.closeHighlightCard();
    }
  }

  closeHighlightCard(): void {
    this.highlightCard.set(null);
    this.highlightNoteEditing.set(false);
    this.highlightNoteDraft.set('');
    this.highlightNoteTopics.set([]);
    this.highlightNoteSaving.set(false);
  }

  /** "Add note" / "Edit note": the note opens for writing in the card itself. */
  editHighlightNote(): void {
    const note = this.activeHighlight();
    if (!note) return;
    const draft = draftForNote(note.content, this.activeHighlightTopics());
    this.highlightNoteDraft.set(draft.words);
    this.highlightNoteTopics.set(draft.topics);
    this.highlightNoteEditing.set(true);
    this.timers.after(0, () => {
      const input = this.host.nativeElement.querySelector<HTMLTextAreaElement>('#highlight-card-input');
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  }

  cancelHighlightNoteEdit(): void {
    if (this.highlightNoteSaving()) return;
    this.highlightNoteEditing.set(false);
    this.highlightNoteDraft.set('');
    this.highlightNoteTopics.set([]);
  }

  /** True when Save would change the note: adding, editing or clearing it. */
  readonly highlightNoteChanged = computed(() => {
    const note = this.activeHighlight();
    return draftChanged(
      { words: this.highlightNoteDraft(), topics: [...this.highlightNoteTopics()] },
      draftForNote(note?.content, this.activeHighlightTopics()),
    );
  });
  /** Save would leave the highlight with no note: Save reads "Remove note". */
  readonly highlightNoteEmpty = computed(() =>
    draftIsEmpty({ words: this.highlightNoteDraft(), topics: [...this.highlightNoteTopics()] }));

  /**
   * Saves the note on the opened highlight. Clearing the text keeps the
   * highlight and drops only its note. The passage and pen are left as they are.
   */
  saveHighlightNote(): void {
    const note = this.activeHighlight();
    if (!note || this.highlightNoteSaving() || !this.highlightNoteChanged()) return;
    const draft = draftToSave({ words: this.highlightNoteDraft(), topics: [...this.highlightNoteTopics()] });
    const removing = draftIsEmpty(draft);
    this.highlightNoteSaving.set(true);

    this.notesService.update(note.id, { content: draft.words, topics: draft.topics }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (updated) => {
        this.notesSession.replace(updated);
        // The dotted rule under the mark follows whether it now has a note.
        this.activeReader()?.recolourHighlight?.(updated, noteHighlightColour(updated));
        this.highlightNoteSaving.set(false);
        this.highlightNoteEditing.set(false);
        this.highlightNoteDraft.set('');
    this.highlightNoteTopics.set([]);
        // Docked, the card shows the saved note in the notice's place; a
        // notice there would cover the card's own actions.
        if (this.highlightCardPlacement()) this.showSaveFeedback(removing ? 'Note removed' : 'Note saved');
        this.loadTopics();
      },
      error: () => {
        // The draft stays exactly as typed so a retry is one click.
        this.highlightNoteSaving.set(false);
        this.toast.error('Could not save the note');
      },
    });
  }

  /** A pen dot in the card recolours the highlight straight away. */
  recolourActiveHighlight(colour: HighlightColour): void {
    const note = this.activeHighlight();
    if (!note || colour === this.activeHighlightPen()) return;
    this.onUpdateNote({ id: note.id, content: note.content ?? '', highlightColour: colour }, { quiet: true });
  }

  copyActiveHighlight(): void {
    const text = this.activeHighlight()?.selectedText;
    if (!text) return;
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard) {
      this.toast.error('Copying is not available in this browser');
      return;
    }
    clipboard.writeText(text).then(
      () => this.toast.success('Text copied'),
      () => this.toast.error('Could not copy the passage'),
    );
  }

  /** The highlight stays open behind Ask Nostos and is its context. */
  askNostosAboutHighlight(): void {
    if (!this.activeHighlight()) return;
    this.assistant.requestSurfaceOpen();
  }

  deleteActiveHighlight(): void {
    const note = this.activeHighlight();
    if (note) this.onDeleteNote(note.id);
  }

  /** Opens Notes & Highlights at this highlight's card, briefly marked. */
  showActiveHighlightInNotes(): void {
    const note = this.activeHighlight();
    if (!note) return;
    this.closeHighlightCard();
    if (!this.notesOpen()) this.toggleNotes();

    this.timers.clear(this.flashTimer);
    this.flashedNoteId.set(note.id);
    this.flashTimer = this.timers.after(2400, () => {
      this.flashedNoteId.set(null);
      this.flashTimer = null;
    });
    this.timers.after(0, () => {
      const card = Array.from(
        this.host.nativeElement.querySelectorAll<HTMLElement>('.notes-panel [data-note-id]'),
      ).find((candidate) => candidate.getAttribute('data-note-id') === note.id);
      card?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    });
  }

  toggleToc() {
    const opening = !this.tocOpen();
    if (!opening) {
      this.tocOpen.set(false);
      this.restoreOverlayFocus();
      return;
    }

    this.closeSearch(false);
    this.dismissHighlightCardForTool();
    this.rememberOverlayFocus();
    this.notesOpen.set(false);
    this.typoOpen.set(false);
    this.tocOpen.set(true);
    this.focusOverlay('.toc-panel.open .panel-header button');
    this.timers.after(0, () => this.scrollActiveTocItemIntoView());
  }

  /** The audio player's chapter line opens Contents; it never closes it. */
  openContents() {
    if (!this.tocOpen()) this.toggleToc();
  }

  private scrollActiveTocItemIntoView(): void {
    const active = this.host.nativeElement.querySelector<HTMLElement>(
      '.toc-panel.open .toc-item.active',
    );
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
  }

  // --- NOTES LOGIC ---

  onQuickNoteInput(value: string) {
    this.quickNoteContent.set(value);
    if (!value) {
      this.quickNotePinnedLocation.set(null);
      return;
    }
    // Seeking while drafting keeps the pinned moment: only a draft with no pin
    // takes one.
    if (this.fileType() === 'audio' && this.quickNotePinnedLocation() === null) {
      this.quickNotePinnedLocation.set(this.activeReader()?.getCurrentLocation() ?? null);
    }
  }

  saveQuickNote() {
    if (this.quickNoteSaving() || !this.quickNoteReady()) return;
    const draft = draftToSave({ words: this.quickNoteContent(), topics: [...this.quickNoteTopics()] });
    const content = draft.words;
    const bookId = this.book()?.id;
    if (!bookId) return;

    const isAudio = this.fileType() === 'audio';
    const location =
      (isAudio ? this.quickNotePinnedLocation() : null) ||
      this.activeReader()?.getCurrentLocation() ||
      undefined;
    const dto: CreateNoteDto = { content, cfiRange: location, ...(draft.topics.length ? { topics: draft.topics } : {}) };
    if (isAudio && location && Number.isFinite(Number(location))) {
      // The reader itself reported this time, so the anchor is verified and
      // Second Brain can link back to the moment. cfiRange stays for the
      // reader's own navigation.
      dto.sourceAnchorKind = 'audio_timestamp';
      dto.sourceAnchorValue = location;
      dto.anchorVerified = true;
    }
    this.quickNoteSaving.set(true);

    this.notesService.create(bookId, dto).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (created) => {
        // Do not erase text typed while the request was in flight.
        if (this.quickNoteContent().trim() === content) {
          this.quickNoteContent.set('');
          this.quickNoteTopics.set([]);
          this.quickNotePinnedLocation.set(null);
        }
        this.quickNoteSaving.set(false);
        this.notesSession.addCreated(bookId, created);
        this.loadTopics();
        this.showSaveFeedback('Note saved');
      },
      error: () => {
        // The draft stays exactly where it was so a deliberate retry is safe.
        this.quickNoteSaving.set(false);
      },
    });
  }

  // --- HANDLERS FOR NOTE CARD ---

  /** Reads the open book's notes again, e.g. after a failed read. */
  loadNotes(): void {
    const book = this.book();
    if (book) this.notesSession.load(book);
  }

  retryNotes(): void {
    this.loadNotes();
  }

  onUpdateNote(event: NoteItemEdit, options: { quiet?: boolean } = {}) {
    this.noteActions.edit(event, options);
  }

  /** An edit saved: repaint the list now and redraw a changed pen on the page. */
  private noteEdited(updated: Note, event: NoteItemEdit): void {
    this.notesSession.replace(updated);
    this.loadTopics();
    // A changed pen, or a note added to or cleared from a highlight, is
    // redrawn on the page now, not at the next open.
    if (updated.cfiRange) {
      this.activeReader()?.recolourHighlight?.(updated, event.highlightColour ?? noteHighlightColour(updated));
    }
  }

  /**
   * One delete path for notes and highlights: the Brain's actions ask, delete
   * and toast (a highlight gets highlight wording); the page cleanup is below.
   */
  onDeleteNote(noteId: string) {
    const note = this.dbNotes().find((held) => held.id === noteId);
    this.noteActions.askDelete([noteId], note?.cfiRange ? 'highlight' : 'note');
  }

  /** A note is gone: take its highlight off the page and out of the list. */
  private noteRemoved(noteId: string): void {
    const removed = this.notesSession.remove(noteId);
    if (this.highlightCard()?.noteId === noteId) this.closeHighlightCard();
    if (this.fileType() === 'epub' && removed?.cfiRange) this.activeReader()?.removeHighlight(removed.cfiRange);
    if (this.fileType() === 'pdf') this.activeReader()?.removeHighlight(noteId);
  }

  onJumpToNote(note: Note) {
    const reader = this.activeReader();
    if (!reader) return;
    this.prepareInReaderJump();
    if (this.jumpToNote(reader, note)) {
      // A full-width phone drawer must not keep hiding the passage the user
      // just asked to reveal. Closing on desktop is also the least surprising
      // destination-jump behavior.
      this.notesOpen.set(false);
      this.restoreOverlayFocus();
    }
  }

  /** A stale highlight asks to be pinned again: leave the list and show the reader. */
  onRepinNote(note: Note): void {
    if (this.repinSaving()) return;
    this.closeHighlightCard();
    if (this.notesOpen()) {
      this.notesOpen.set(false);
      this.restoreOverlayFocus();
    }
    if (this.pendingSelectionText() !== null) this.discardHighlight();
    this.repinNote.set(note);
    // Bring the words back on screen when the new file still has them, so the
    // reader only has to select them again.
    if (this.fileType() === 'epub' && note.selectedText?.trim()) {
      const location = importedNoteLocation(note);
      if (location) {
        this.prepareInReaderJump();
        void this.activeReader()?.goToPassage?.(location);
      }
    }
  }

  cancelRepin(): void {
    if (this.repinSaving()) return;
    this.repinNote.set(null);
    this.pendingSelectionText.set(null);
    this.selectionAnchor.set(null);
    this.highlightSaving.set(false);
    this.activeReader()?.discardHighlight();
    this.resetSelectionMenu();
  }

  saveRepinFromSelection(): void {
    const note = this.repinNote();
    if (!note || this.repinSaving()) return;
    const anchor = this.activeReader()?.repinSelectionAnchor?.(note) ?? null;
    if (!anchor) {
      this.toast.error('Select the text again to re-pin this highlight');
      return;
    }
    this.submitRepin(note, anchor);
  }

  useCurrentPlaceForRepin(): void {
    const note = this.repinNote();
    if (!note || this.repinSaving()) return;
    const anchor = this.activeReader()?.repinPlaceAnchor?.(note) ?? null;
    if (!anchor) {
      this.toast.error(
        this.fileType() === 'audio'
          ? 'Play to the place where this note belongs first.'
          : 'Open a page first.',
      );
      return;
    }
    this.submitRepin(note, anchor);
  }

  private submitRepin(note: Note, anchor: RepinAnchor): void {
    this.repinSaving.set(true);
    this.notesService
      .repin(note.id, {
        sourceAnchorKind: anchor.sourceAnchorKind,
        sourceAnchorValue: anchor.sourceAnchorValue,
        ...(anchor.cfiRange !== undefined ? { cfiRange: anchor.cfiRange } : {}),
        ...(anchor.passageEnd !== undefined ? { passageEnd: anchor.passageEnd } : {}),
        ...(anchor.selectedText !== undefined ? { selectedText: anchor.selectedText } : {}),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.repinSaving.set(false);
          this.repinNote.set(null);
          this.pendingSelectionText.set(null);
          this.selectionAnchor.set(null);
          this.highlightSaving.set(false);
          this.resetSelectionMenu();
          this.activeReader()?.discardHighlight();
          this.notesSession.replace(updated);
          if (note.cfiRange && note.cfiRange !== updated.cfiRange) {
            this.activeReader()?.removeHighlight(
              this.fileType() === 'pdf' ? note.id : note.cfiRange,
            );
          }
          this.activeReader()?.refreshHighlight?.(updated);
          this.showSaveFeedback('Highlight re-pinned');
          this.loadTopics();
        },
        error: () => {
          this.repinSaving.set(false);
          this.toast.error('Could not re-pin this highlight');
        },
      });
  }

  private jumpToNote(reader: IReader, note: Note): boolean {
    const target = noteNavigationTarget(note);
    if (target !== null) {
      if (this.fileType() === 'epub' && typeof target === 'string' && reader.goToSource) {
        // The grounded path holds the target through epub.js's layout settle.
        // A bare display of a CFI in a chapter that is not laid out yet can
        // land a page or two away from the passage.
        void reader.goToSource({ type: 'epub', epubCfi: target });
      } else {
        reader.goTo(target);
      }
      return true;
    }

    // An imported highlight has no location this reader wrote itself. Its
    // text can still be found in an EPUB, and a KOReader page is a real page
    // of a PDF.
    const imported = importedNoteLocation(note);
    if (
      this.fileType() === 'epub' &&
      (imported?.text || imported?.xpointer) &&
      reader.goToPassage
    ) {
      void reader.goToPassage(imported);
      return true;
    }
    if (this.fileType() === 'pdf' && imported?.page) {
      // The page is certain; the passage on it is marked when it can be found.
      if (reader.goToSource) {
        void reader.goToSource({ type: 'pdf', pdfPage: imported.page, excerpt: imported.text });
      } else {
        reader.goTo(imported.page);
      }
      return true;
    }
    return false;
  }

  goBack() {
    const origin = readReaderReturnOrigin(window.history.state);
    // Studio is the one explicit origin that owns a previous-entry return
    // contract. The Reader intentionally knows nothing about editor/caret state:
    // it only goes back to the history entry Studio prepared before leaving.
    if (origin?.kind === 'studio') {
      this.location.back();
      return;
    }
    // Home's Continue and highlight open the reader with the same explicit
    // marker, so closing it returns to the reading room.
    if (origin?.kind === 'home') {
      void this.router.navigate(['/home'], { replaceUrl: true });
      return;
    }

    const id = this.book()?.id ?? this.currentRouteBookId;
    // Existing behavior for Book Detail, direct Reader entry, and every other
    // origin stays explicit. replaceUrl avoids detail -> reader -> detail ->
    // Back -> reader loops.
    if (id) void this.router.navigate(['/library', id], { replaceUrl: true });
    else void this.router.navigate(['/library'], { replaceUrl: true });
  }

  onPageInput(event: Event) {
    const input = event.target as HTMLInputElement;
    const page = parseInt(input.value, 10);

    // check if it's a valid number and we have a reader
    if (!isNaN(page) && this.activeReader()) {
      this.prepareInReaderJump();
      this.activeReader()?.goTo(page);
      input.blur(); // Optional: remove focus after jumping
    }
  }

  /**
   * Select the number when the page field takes focus. A jump REPLACES the
   * current page, so without this, typing "5" after "12" reads as "125" (issue
   * the reader chrome polish this change carries).
   */
  onPageFocus(event: Event): void {
    (event.target as HTMLInputElement).select();
  }

  /**
   * Leaving the field without pressing Enter reverts it to the page actually
   * being read. Committing on blur would turn an accidental click or an
   * abandoned edit into a jump; Enter stays the explicit commit, and the box must
   * not keep a number the reader never went to.
   */
  onPageBlur(event: Event): void {
    this.restorePageInput(event);
  }

  /** Escape abandons the edit and leaves the field. */
  revertPageInput(event: Event): void {
    this.restorePageInput(event);
    (event.target as HTMLInputElement).blur();
  }

  private restorePageInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const current = this.progressState()?.pageNumber;
    if (current) input.value = String(current);
  }

  /**
   * Page keys for the whole reader. The iframe keeps focus inside the book, so
   * the EPUB reader also listens inside its contents document and calls its own
   * next()/previous() — this handler is the path for everything else (toolbar
   * focused, PDF canvas focused, click-anywhere-then-key). Modifier chords and
   * text-entry targets are left alone.
   */
  private rememberOverlayFocus(): void {
    this.overlayFocus.remember();
  }

  private focusOverlay(selector: string): void {
    this.overlayFocus.focus(this.host.nativeElement, selector);
  }

  private restoreOverlayFocus(): void {
    this.overlayFocus.restore();
  }

  private clearSaveFeedback(): void {
    this.timers.clear(this.saveFeedbackTimer);
    this.saveFeedbackTimer = null;
    this.saveFeedback.set(null);
  }

  private showSaveFeedback(message: string): void {
    this.timers.clear(this.saveFeedbackTimer);
    this.saveFeedback.set(message);
    this.saveFeedbackTimer = this.timers.after(1800, () => {
      this.saveFeedback.set(null);
      this.saveFeedbackTimer = null;
    });
  }

  /**
   * Registered on the document in `ngOnInit` and removed in `ngOnDestroy`, so
   * the listener cannot outlive the reader (issue #1607). The arrow field is a
   * stable reference for both calls, and is what `removeEventListener` needs.
   */
  readonly onDocumentKeydown = (event: KeyboardEvent): void => {
    // Ctrl/Cmd+C while the anchored menu is open copies the captured passage
    // (#657): the native selection it came from has already been replaced by
    // the pending mark. The note field keeps its own copy behaviour.
    if (
      !event.defaultPrevented &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      event.key.toLowerCase() === 'c' &&
      this.selectionMenuPlacement() &&
      !isTypingTarget(event.target)
    ) {
      event.preventDefault();
      this.copySelection();
      return;
    }

    if (
      !event.defaultPrevented &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'f' &&
      this.canSearch()
    ) {
      event.preventDefault();
      this.openSearch();
      return;
    }

    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === 'Escape') {
      // Ask Nostos is app-level chrome above the reader. Let its own Escape
      // handler close first regardless of document-listener registration order;
      // the next Escape may then dismiss the still-pending reader selection.
      if (this.assistant.isOpen()) return;
      // A dialog or sheet above the reader owns Escape; it must not also
      // close the drawer underneath it (a delete confirm over the notes).
      if (this.modalStack.hasOpen()) return;

      if (this.searchPanelOpen()) {
        this.closeSearch();
        event.preventDefault();
        return;
      }
      // Overlays close in the order they stack: the typography panel rides on
      // top of the drawers, so it goes first. defaultPrevented still lets a
      // focused control claim Escape before the shell sees it.
      // The contextual selection surface is the reader's most recent layer and
      // sits above ordinary reader chrome, so dismiss the unsaved mark/note
      // before closing the underlying tools. EPUB may anchor it to the text;
      // PDF uses the docked form, but the keyboard contract is identical.
      if (this.pendingSelectionText() !== null && !this.highlightSaving()) {
        this.discardHighlight();
        event.preventDefault();
        return;
      }
      // The highlight card is the same kind of layer: Escape leaves the note
      // being written first, then the card.
      if (this.highlightCard() && !this.highlightNoteSaving()) {
        if (this.highlightNoteEditing()) this.cancelHighlightNoteEdit();
        else this.closeHighlightCard();
        event.preventDefault();
        return;
      }
      if (this.typoOpen()) {
        this.typoOpen.set(false);
        this.restoreOverlayFocus();
        event.preventDefault();
        return;
      }
      if (this.tocOpen()) {
        this.tocOpen.set(false);
        this.restoreOverlayFocus();
        event.preventDefault();
        return;
      }
      if (this.notesOpen()) {
        this.notesOpen.set(false);
        if (!this.quickNoteReady()) this.quickNotePinnedLocation.set(null);
        this.restoreOverlayFocus();
        event.preventDefault();
        return;
      }
      if (this.immersiveReader() && this.chromeVisible()) {
        this.hideImmersiveChrome();
        event.preventDefault();
        return;
      }
      return;
    }

    // Paging belongs to the resting reading surface. A contextual selection is
    // a higher-priority interaction just like a focused control: page keys must
    // not move the document underneath a pending mark/note action.
    if (
      this.pendingSelectionText() !== null
      || isTypingTarget(event.target)
      || isInteractiveTarget(event.target)
    ) return;

    // Audio only: N adds a note at the moment playing now.
    if (this.fileType() === 'audio' && !this.notesOpen() && isAddNoteShortcut(event)) {
      event.preventDefault();
      this.addNoteAtCurrentMoment();
      return;
    }

    const action = pageActionForKey(event, this.activeReader()?.isRtl?.() ?? false);
    if (!action) return;

    if (action === 'next') this.nextPage();
    else this.prevPage();
    event.preventDefault();
  }
}
