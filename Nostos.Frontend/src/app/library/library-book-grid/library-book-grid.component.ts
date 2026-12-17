/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { Book } from '../../core/dtos/book.dtos';
import type { ImportActivity } from '../../core/dtos/import.dtos';
import { importStageLabel } from '../../core/dtos/import.dtos';
import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { ImportService } from '../../core/services/import.service';
import { LibraryCoverPrefetcher } from '../library-cover-prefetch';
import { CheckboxDirective } from '../../ui/check/check.directive';
import {
  BookCoverComponent,
  bookCoverFormat,
  type BookCoverFormat,
} from '../../ui/book-cover/book-cover.component';
import { coverImageUrl } from '../../core/cover-url';
import { formatOf, UNKNOWN_AUTHOR, type BookFormatConcept } from '../../core/book-format';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { IconButtonComponent } from '../../ui/icon-button/icon-button.component';
import { ProgressComponent } from '../../ui/progress/progress.component';
import { LibraryItemFailure } from '../library-item-failure/library-item-failure.component';
import { libraryBookLink } from '../library-book-link';
import {
  workFormatGlyphs,
  workFormatsTooltip,
  type WorkFormatGlyph,
} from '../library-work-format';
import { LibraryEmptyState } from '../library-empty-state/library-empty-state.component';
import {
  editionStackDepth,
  editionStackLayers,
  hasEditionStack,
  type EditionStackLayer,
} from '../library-edition-stack';

/**
 * The shelf as covers: one card per book, each linking to its detail page.
 *
 * WHY THIS EXISTS. The card is a self-contained surface — cover, format badge,
 * hover discs, the import overlay drawn on the art — and its stylesheet (the
 * cover frame, the bloom, the badge's frosted capsule, the reveal rules) has no
 * business in the page that also owns the toolbar, the sidebar and pagination.
 * Extracting it is also the only way the grid's CSS can sit under Angular's
 * `anyComponentStyle` budget as the shelf grows.
 *
 * The card reports intents and the shelf decides: this component owns no book
 * state, so a favourite tap is an output, not a service call. The two things it
 * does read itself are per-item lookups that would otherwise be piped through
 * the parent for no reason — the live import progress for a book (a map lookup)
 * and the reader's saved edition, which is what the card's link targets.
 *
 * The host IS the grid container and carries `.book-grid`, so the global rules
 * that address the shelf by that class, and the results stage's enter animation
 * (which targets a direct child), keep matching exactly as before.
 */
@Component({
  selector: 'app-library-book-grid',
  standalone: true,
  imports: [
    RouterLink,
    CheckboxDirective,
    BookCoverComponent,
    NostosIconComponent,
    IconButtonComponent,
    ProgressComponent,
    LibraryItemFailure,
    LibraryEmptyState,
  ],
  templateUrl: './library-book-grid.component.html',
  styleUrls: ['./library-book-grid.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryBookGrid {
  protected readonly unknownAuthor = UNKNOWN_AUTHOR;

  private readonly preferences = inject(LibraryPreferencesService);
  private readonly imports = inject(ImportService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly coverPrefetch = inject(LibraryCoverPrefetcher, { optional: true });

  constructor() {
    // Delegated native listeners: binding mouseenter on every card made each
    // pointer crossing during a scroll schedule a full Angular check of the
    // shelf (measured 80 crossings, 22 change-detection frames in 2s of wheel
    // scrolling). The hero prefetch is called straight from here, outside
    // Angular's event system.
    const host = this.host.nativeElement;
    const enter = (event: MouseEvent) => {
      const hit = this.hoverTarget(event);
      if (hit) {
        this.coverPrefetch?.prefetch(hit.book);
        this.hoverStarted.emit(hit.book);
      }
    };
    const leave = (event: MouseEvent) => {
      if (host.closest('.is-scrolling')) return;
      const card = (event.target as Element | null)?.closest?.('.book-card') as HTMLElement | null;
      if (!card) return;
      const related = event.relatedTarget;
      if (related instanceof Node && card.contains(related)) return;
      this.coverPrefetch?.cancel();
      this.hoverEnded.emit();
    };
    host.addEventListener('mouseover', enter, { passive: true });
    host.addEventListener('mouseout', leave, { passive: true });
    inject(DestroyRef).onDestroy(() => {
      host.removeEventListener('mouseover', enter);
      host.removeEventListener('mouseout', leave);
    });
  }

  /** The card and book under a pointer event, when the pointer just entered it. */
  private hoverTarget(event: MouseEvent): { book: Book; card: HTMLElement } | null {
    // Cards crossing a still pointer while the shelf scrolls are not a hover.
    if (this.host.nativeElement.closest('.is-scrolling')) return null;
    const card = (event.target as Element | null)?.closest?.('.book-card') as HTMLElement | null;
    if (!card) return null;
    const related = event.relatedTarget;
    if (related instanceof Node && card.contains(related)) return null;
    const id = card.dataset['bookId'];
    const book = id ? this.books().find((b) => b.id === id) : undefined;
    return book ? { book, card } : null;
  }

  /** The edition a glyph is previewing as the front cover, per card id. */
  private readonly stackFront = signal<ReadonlyMap<string, string>>(new Map());
  /** Set on a glyph press so a drag starting there cannot drag the card. */
  private glyphPointerDown: string | null = null;

  readonly books = input.required<readonly Book[]>();
  readonly selecting = input(false);
  readonly selected = input.required<ReadonlySet<string>>();
  /** The search and filter state, so an empty shelf says which one emptied it. */
  readonly searchQuery = input('');
  readonly hasFilters = input(false);

  readonly favoriteToggled = output<Book>();
  readonly finishedToggled = output<Book>();
  readonly editRequested = output<Book>();
  readonly deleteRequested = output<Book>();
  readonly bookPressed = output<Book>();
  readonly selectionChanged = output<{ id: string; on: boolean }>();
  readonly dragStarted = output<{ book: Book; event: DragEvent }>();
  readonly hoverStarted = output<Book>();
  readonly hoverEnded = output<void>();
  readonly clearSearch = output<void>();
  readonly clearFilters = output<void>();
  readonly addBook = output<void>();

  /** A book still being imported has nothing to act on yet. */
  isSelectable(book: Book): boolean {
    return book.status !== 1 && book.status !== 2;
  }

  /** The book's route, or none while Select mode owns the press. */
  bookLink(book: Book): string[] | null {
    return libraryBookLink(book, this.selecting(), this.preferences);
  }

  coverUrl(book: Book): string | null {
    return coverImageUrl(book, 320);
  }

  /** The format a cover-less book's placeholder names. */
  coverFormat(book: Book): BookCoverFormat | null {
    return bookCoverFormat(book);
  }

  /** The grid badge sets the shared format name in capitals. */
  formatLabel(book: Book): string {
    return formatOf(book).format.toUpperCase();
  }

  formatConcept(book: Book): BookFormatConcept {
    return formatOf(book).concept;
  }

  /** The formats this work is available in, for the badge. */
  formatGlyphs(book: Book): WorkFormatGlyph[] {
    return workFormatGlyphs(book);
  }

  formatsTooltip(book: Book): string {
    return workFormatsTooltip(book);
  }

  /** True for a work with several editions: its cover is drawn as a stack. */
  hasStack(book: Book): boolean {
    return hasEditionStack(book);
  }

  /** Steps behind the front cover (1 or 2), used by the stack's offset CSS. */
  stackDepth(book: Book): number {
    return editionStackDepth(book);
  }

  /** The stack's layers, front first; a hovered glyph's edition comes forward. */
  stackLayers(book: Book): EditionStackLayer[] {
    return editionStackLayers(book, this.stackFront().get(book.id));
  }

  /** A glyph hover/focus brings its edition's cover to the front of the stack. */
  previewEdition(book: Book, editionId: string): void {
    if (this.host.nativeElement.closest('.is-scrolling')) return;
    const current = this.stackFront();
    if (editionId === book.id) {
      if (!current.has(book.id)) return;
      const next = new Map(current);
      next.delete(book.id);
      this.stackFront.set(next);
      return;
    }
    if (current.get(book.id) === editionId) return;
    const next = new Map(current);
    next.set(book.id, editionId);
    this.stackFront.set(next);
  }

  /** Leaving the glyph/card restores the primary edition in front. */
  restoreEdition(book: Book): void {
    const current = this.stackFront();
    if (!current.has(book.id)) return;
    const next = new Map(current);
    next.delete(book.id);
    this.stackFront.set(next);
  }

  /** Moving between glyphs of the same badge keeps the preview; leaving restores. */
  onGlyphLeave(book: Book, event: Event): void {
    const origin = (event.currentTarget as Element | null)?.closest('.format-badge');
    const next = (event as MouseEvent).relatedTarget as Element | null;
    if (next && origin && next.closest('.format-badge') === origin) return;
    this.restoreEdition(book);
  }

  onGlyphPointerDown(book: Book, event: Event): void {
    this.glyphPointerDown = book.id;
    event.stopPropagation();
  }

  onGlyphPointerUp(): void {
    this.glyphPointerDown = null;
  }

  onGlyphDragStart(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
  }

  /** A drag that starts on a glyph is not the card's drag. */
  onCardDragStart(book: Book, event: DragEvent): void {
    if (this.glyphPointerDown === book.id) {
      event.preventDefault();
      event.stopPropagation();
      this.glyphPointerDown = null;
      return;
    }
    this.dragStarted.emit({ book, event });
  }

  /** A glyph opens its edition, not the card (nor Select mode). */
  openEdition(editionId: string, event: Event): void {
    event.stopPropagation();
    this.glyphPointerDown = null;
    void this.router.navigate(['/library', editionId]);
  }

  /** The import driving this book, or undefined when it is not importing. */
  bookProgress(book: Book): ImportActivity | undefined {
    return this.imports.progressByBookId().get(book.id);
  }

  /** The stage word for an in-flight book; the book's own status until the feed reports. */
  bookStageLabel(book: Book): string {
    const progress = this.bookProgress(book);
    return progress ? importStageLabel(progress) : book.status === 2 ? 'Transcoding' : 'Downloading';
  }

  /** Screen-reader text for the item's bar. */
  bookProgressLabel(book: Book): string {
    const progress = this.bookProgress(book);
    const stage = this.bookStageLabel(book);
    return progress ? `${stage}, ${progress.percent} percent` : stage;
  }

  onFavorite(book: Book, event: Event): void {
    event.stopPropagation();
    this.favoriteToggled.emit(book);
  }

  onFinished(book: Book, event: Event): void {
    event.stopPropagation();
    this.finishedToggled.emit(book);
  }

  onEdit(book: Book, event: Event): void {
    event.stopPropagation();
    this.editRequested.emit(book);
  }

  onDelete(book: Book, event: Event): void {
    event.stopPropagation();
    this.deleteRequested.emit(book);
  }

  onSelection(book: Book, on: boolean): void {
    this.selectionChanged.emit({ id: book.id, on });
  }
}
