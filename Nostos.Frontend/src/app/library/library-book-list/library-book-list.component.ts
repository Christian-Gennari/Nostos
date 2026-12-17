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
import { StarRatingComponent } from '../../ui/star-rating/star-rating.component';
import { NostosDatePipe } from '../../ui/pipes/nostos-date.pipe';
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
 * The shelf as rows: title, author, rating, format and date, one book per line.
 *
 * WHY THIS EXISTS. The row is a table with its own column recipe, its own hover
 * cluster and its own themed tooltips — a surface unrelated to the toolbar, the
 * pager and the results stage that used to share its stylesheet. It is also the
 * one view where the icon-button tips live, so the whole `data-tip` recipe moved
 * here with the markup it decorates instead of staying in a stylesheet that also
 * painted a grid of covers.
 *
 * Like the grid, it reports intents and owns no book state: a favourite tap is an
 * output. It reads the live import feed itself (a per-book map lookup) and the
 * reader's saved edition for the row's link.
 *
 * The host IS the table and carries `.table-view`, so the results stage's enter
 * animation and any external class hooks keep matching.
 */
@Component({
  selector: 'app-library-book-list',
  standalone: true,
  imports: [
    RouterLink,
    CheckboxDirective,
    BookCoverComponent,
    NostosIconComponent,
    IconButtonComponent,
    ProgressComponent,
    StarRatingComponent,
    NostosDatePipe,
    LibraryItemFailure,
    LibraryEmptyState,
  ],
  templateUrl: './library-book-list.component.html',
  styleUrls: ['./library-book-list.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LibraryBookList {
  private readonly preferences = inject(LibraryPreferencesService);
  private readonly imports = inject(ImportService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly coverPrefetch = inject(LibraryCoverPrefetcher, { optional: true });

  constructor() {
    // Same delegation as the grid: hover must not schedule Angular change
    // detection on every row the pointer crosses while scrolling.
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
      const row = (event.target as Element | null)?.closest?.('.table-row') as HTMLElement | null;
      if (!row) return;
      const related = event.relatedTarget;
      if (related instanceof Node && row.contains(related)) return;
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

  /** The row and book under a pointer event, when the pointer just entered it. */
  private hoverTarget(event: MouseEvent): { book: Book; row: HTMLElement } | null {
    // Rows crossing a still pointer while the list scrolls are not a hover.
    if (this.host.nativeElement.closest('.is-scrolling')) return null;
    const row = (event.target as Element | null)?.closest?.('.table-row') as HTMLElement | null;
    if (!row) return null;
    const related = event.relatedTarget;
    if (related instanceof Node && row.contains(related)) return null;
    const id = row.dataset['bookId'];
    const book = id ? this.books().find((b) => b.id === id) : undefined;
    return book ? { book, row } : null;
  }

  /** The edition a glyph is previewing as the front cover, per row id. */
  private readonly stackFront = signal<ReadonlyMap<string, string>>(new Map());
  /** Set on a glyph press so a drag starting there cannot drag the row. */
  private glyphPointerDown: string | null = null;

  protected readonly unknownAuthor = UNKNOWN_AUTHOR;

  readonly books = input.required<readonly Book[]>();
  readonly selecting = input(false);
  readonly selected = input.required<ReadonlySet<string>>();
  /** The search and filter state, so an empty shelf says which one emptied it. */
  readonly searchQuery = input('');
  readonly hasFilters = input(false);

  readonly favoriteToggled = output<Book>();
  readonly finishedToggled = output<Book>();
  readonly ratingChanged = output<{ book: Book; rating: number }>();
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

  /** The list's plain-text format: the one shared name, "Audiobook", "Ebook", "PDF", "Physical". */
  formatLabel(book: Book): string {
    return formatOf(book).format;
  }

  /** The format icon's concept for one edition, drawn the way its label reads. */
  formatConcept(book: Book): BookFormatConcept {
    return formatOf(book).concept;
  }

  /** The formats this work is available in, for the row's micro-glyphs. */
  formatGlyphs(book: Book): WorkFormatGlyph[] {
    return workFormatGlyphs(book);
  }

  formatsTooltip(book: Book): string {
    return workFormatsTooltip(book);
  }

  /** True for a work with several editions: its thumbnail is drawn as a stack. */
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

  /** Leaving the glyph/row restores the primary edition in front. */
  restoreEdition(book: Book): void {
    const current = this.stackFront();
    if (!current.has(book.id)) return;
    const next = new Map(current);
    next.delete(book.id);
    this.stackFront.set(next);
  }

  /** Moving between glyphs of the same cell keeps the preview; leaving restores. */
  onGlyphLeave(book: Book, event: Event): void {
    const origin = (event.currentTarget as Element | null)?.closest('.list-format');
    const next = (event as MouseEvent).relatedTarget as Element | null;
    if (next && origin && next.closest('.list-format') === origin) return;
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

  /** A drag that starts on a glyph is not the row's drag. */
  onCardDragStart(book: Book, event: DragEvent): void {
    if (this.glyphPointerDown === book.id) {
      event.preventDefault();
      event.stopPropagation();
      this.glyphPointerDown = null;
      return;
    }
    this.dragStarted.emit({ book, event });
  }

  /** A glyph opens its edition, not the row (nor Select mode). */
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

  /** Screen-reader text for the row's bar. */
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

  onRating(book: Book, rating: number): void {
    this.ratingChanged.emit({ book, rating });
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
