/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';

import { isImeComposing } from '../core/ime';
import { borrowedCoverUrl, coverImageUrl } from '../core/cover-url';
import { formatOf } from '../core/book-format';
import type { Book } from '../core/dtos/book.dtos';
import type { Collection } from '../core/dtos/collection.dtos';
import { BookCoverComponent, bookCoverFormat } from '../ui/book-cover/book-cover.component';
import { ChipComponent } from '../ui/chip/chip.component';
import { CollectionPickerComponent } from '../ui/collection-picker/collection-picker.component';
import { DropdownComponent, type DropdownOption } from '../ui/dropdown/dropdown.component';
import { DropZoneComponent } from '../ui/drop-zone/drop-zone.component';
import { FormFieldComponent } from '../ui/form-field/form-field.component';
import { InputDirective, TextareaDirective } from '../ui/form-control/form-control.directive';
import { ButtonComponent } from '../ui/button/button.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { NoticeComponent } from '../ui/notice/notice.component';
import { sanitizeDate, sanitizeIsbn, type AddBookIntentKind, type BookForm } from './book-form';

type EditTab = 'book' | 'edition';
type EditPanelMode = 'book' | 'edition' | 'single';

interface DetailChip {
  key: string;
  label: string;
}

/** The input each revealed "Add a detail" chip focuses. */
const FIELD_IDS: Record<string, string> = {
  author: 'book-author',
  subtitle: 'book-subtitle',
  description: 'book-description',
  categories: 'book-genres',
  series: 'book-series',
  volumeNumber: 'book-volume-number',
  firstPublished: 'book-first-published',
  edition: 'book-edition',
  editionSubtitle: 'book-edition-subtitle',
  editionDescription: 'book-edition-description',
  translator: 'book-translator',
  editor: 'book-editor',
  narrator: 'book-narrator',
  publisher: 'book-publisher',
  placeOfPublication: 'book-place-of-publication',
  publishedDate: 'book-published-date',
  language: 'book-language',
  pageCount: 'book-page-count',
  duration: 'book-duration',
  isbn: 'book-isbn',
  asin: 'book-asin',
};

const BOOK_CHIPS: readonly DetailChip[] = [
  { key: 'author', label: 'Author' },
  { key: 'subtitle', label: 'Subtitle' },
  { key: 'description', label: 'Description' },
  { key: 'categories', label: 'Genres' },
  { key: 'series', label: 'Series' },
  { key: 'volumeNumber', label: 'Volume #' },
  { key: 'firstPublished', label: 'First published' },
];

const EDITION_CHIPS: readonly DetailChip[] = [
  { key: 'translator', label: 'Translator' },
  { key: 'editor', label: 'Editor' },
  { key: 'narrator', label: 'Narrator' },
  { key: 'publisher', label: 'Publisher' },
  { key: 'placeOfPublication', label: 'Place of publication' },
  { key: 'publishedDate', label: 'Published date' },
  { key: 'edition', label: 'Edition' },
  { key: 'editionSubtitle', label: 'Edition subtitle' },
  { key: 'editionDescription', label: 'About this edition' },
  { key: 'language', label: 'Language' },
  { key: 'duration', label: 'Duration' },
  { key: 'pageCount', label: 'Page count' },
  { key: 'asin', label: 'ASIN' },
  { key: 'isbn', label: 'ISBN' },
  { key: 'collectionIds', label: 'Collections' },
];

/**
 * The book record: essentials, the identifiers and the shallow "More details"
 * disclosure in Add book; in Edit book, the two short tabs (The book / This
 * edition) where only filled fields are inputs and empty ones wait as "Add a
 * detail" chips.
 *
 * The shell owns the draft object (`form`) because submit, the source import
 * and the file step all read it; this component edits that same object in place,
 * the way the inline form did before the split. `revision` exists only for the
 * cases where the shell changes the draft outside an event raised here (an ISBN
 * lookup, a source seed, a file read) — an OnPush view has to be told to re-read
 * a mutable object it was handed.
 */
@Component({
  selector: 'app-add-book-metadata-form',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    FormsModule,
    BookCoverComponent,
    ChipComponent,
    ButtonComponent,
    CollectionPickerComponent,
    DropdownComponent,
    DropZoneComponent,
    FormFieldComponent,
    InputDirective,
    NostosIconComponent,
    NoticeComponent,
    TextareaDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './add-book-metadata-form.component.html',
  styleUrl: './add-book-metadata-form.component.css',
})
export class AddBookMetadataFormComponent {
  readonly form = input.required<BookForm>();
  /** Bumped by the shell when it changed the draft outside this view. */
  readonly revision = input(0);
  /** The book being edited, for its edition count, format and cover. */
  readonly book = input<Book | null>(null);
  readonly collections = input.required<Collection[]>();
  readonly bookTypeOptions = input.required<readonly DropdownOption[]>();
  readonly isEditMode = input(false);
  readonly flowIntent = input.required<AddBookIntentKind>();
  readonly isFetching = input(false);
  readonly lookupMessage = input<string | null>(null);
  readonly coverUploading = input(false);
  readonly seededFromSource = input(false);
  readonly coverPreview = input<string | null>(null);
  readonly selectedCoverName = input<string | null>(null);
  readonly coverDragActive = input(false);

  readonly submitted = output<void>();
  readonly typeChange = output<string>();
  readonly fetchMetadata = output<void>();
  readonly fillFromIsbn = output<void>();
  readonly editCoverChosen = output<File>();
  readonly coverChosen = output<Event>();
  readonly coverDragOver = output<DragEvent>();
  readonly coverDragLeave = output<DragEvent>();

  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');
  private readonly isbnInput = viewChild<ElementRef<HTMLInputElement>>('isbnInput');
  private readonly editCoverInput = viewChild<ElementRef<HTMLInputElement>>('editCoverInput');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** Edit book: which tab of the two is showing (the book first). */
  readonly activeTab = signal<EditTab>('book');
  /** Edit book: empty optional fields the reader turned into inputs from a chip. */
  private readonly revealed = signal<ReadonlySet<string>>(new Set());

  constructor() {
    // A rebuilt draft starts on The book with every optional field folded back
    // into its chip; the cover upload's same-book refresh does not bump this.
    effect(() => {
      this.revision();
      if (!this.isEditMode()) return;
      untracked(() => {
        this.activeTab.set('book');
        this.revealed.set(new Set());
      });
    });
  }

  /** The shared draft, edited in place by the template's two-way bindings. */
  get model(): BookForm {
    return this.form();
  }

  /** The shell focuses these when a door is chosen (manual, paper, edit). */
  focusTitle(): void {
    this.titleInput()?.nativeElement?.focus();
  }

  focusIsbn(): void {
    this.isbnInput()?.nativeElement?.focus();
  }

  onTypeChange(type: string): void {
    if (type !== 'physical' && type !== 'ebook' && type !== 'audiobook') return;
    // The type is part of the shared draft; the shell also reacts to the event
    // because a file never belongs to a paper record.
    this.model.type = type;
    this.typeChange.emit(type);
  }

  sanitizeDate(value: string | null): string | null {
    return sanitizeDate(value);
  }

  sanitizeIsbn(value: string | null): string | null {
    return sanitizeIsbn(value);
  }

  onIsbnEnter(event: Event): void {
    if (isImeComposing(event)) return;
    event.preventDefault();
    this.fetchMetadata.emit();
  }

  // --- Edit book -----------------------------------------------------------

  /** How many editions the book has, current edition included. */
  editionCount(): number {
    const book = this.book();
    return Math.max(1, book?.editionCount ?? 0, (book?.otherEditions?.length ?? 0) + 1);
  }

  /** A book with several editions gets the two tabs; a single one is one list. */
  showEditTabs(): boolean {
    return this.isEditMode() && this.editionCount() > 1;
  }

  isAudiobook(): boolean {
    return this.model.type === 'audiobook';
  }

  formatLabel(): string {
    const book = this.book();
    return formatOf({ type: book?.type ?? this.model.type, fileName: book?.fileName ?? null }).format;
  }

  /** "This edition" tab's hint: format · edition statement. */
  editionTabHint(): string {
    const statement = (this.model.edition ?? '').trim();
    return statement ? `${this.formatLabel()} · ${statement}` : this.formatLabel();
  }

  /** The cover header's line: format · publisher, named from what is loaded. */
  editionHeadline(): string {
    const publisher = (this.model.publisher ?? '').trim();
    return publisher ? `${this.formatLabel()} · ${publisher}` : this.formatLabel();
  }

  coverSrc(): string | null {
    const book = this.book();
    if (!book) return null;
    return coverImageUrl(
      {
        coverUrl: book.editionCoverUrl ?? book.coverUrl ?? null,
        coverVersion: book.coverVersion ?? null,
      },
      160,
    ) ?? borrowedCoverUrl(book.otherEditions, book.id, 160);
  }

  coverFormat() {
    return bookCoverFormat(this.book() ?? { type: this.model.type });
  }

  selectTab(tab: EditTab): void {
    this.activeTab.set(tab);
  }

  /** Tablist keyboard contract: arrows move and select, Home/End jump. */
  onTabKeydown(event: KeyboardEvent, index: number): void {
    const tabs: EditTab[] = ['book', 'edition'];
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (index + 1) % tabs.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (index - 1 + tabs.length) % tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    this.selectTab(tabs[next]);
    const tabId = tabs[next] === 'book' ? 'edit-tab-book' : 'edit-tab-edition';
    this.host.nativeElement.querySelector<HTMLElement>(`#${tabId}`)?.focus();
  }

  /** A detail is an input only when it has a value or was revealed from its chip. */
  showField(key: string): boolean {
    if (!this.isEditMode()) return true;
    return this.hasValue(key) || this.revealed().has(key);
  }

  private hasValue(key: string): boolean {
    const model = this.model;
    if (key === 'pageCount') {
      const count = model.pageCount;
      return count !== null && count !== undefined && String(count).trim() !== '' && Number(count) > 0;
    }
    if (key === 'collectionIds') return (model.collectionIds?.length ?? 0) > 0;
    const value = (model as unknown as Record<string, unknown>)[key];
    return value !== null && value !== undefined && String(value).trim() !== '';
  }

  /** Turns a chip into its input and puts focus in it. */
  reveal(key: string): void {
    if (!this.revealed().has(key)) {
      this.revealed.update((current) => new Set(current).add(key));
    }
    afterNextRender(() => this.focusRevealed(key), { injector: this.injector });
  }

  private focusRevealed(key: string): void {
    if (key === 'collectionIds') {
      this.host.nativeElement
        .querySelector<HTMLElement>(
          'app-collection-picker input[type="checkbox"], app-collection-picker button',
        )
        ?.focus();
      return;
    }
    const id = FIELD_IDS[key];
    if (id) this.host.nativeElement.querySelector<HTMLElement>(`#${id}`)?.focus();
  }

  /** Empty optional fields still folded in the Add a detail row. */
  chipsFor(mode: EditPanelMode): DetailChip[] {
    const defs: readonly DetailChip[] =
      mode === 'book'
        ? BOOK_CHIPS
        : mode === 'edition'
          ? this.editionChipDefs(true)
          : [...BOOK_CHIPS, ...this.editionChipDefs(false)];
    return defs.filter((chip) => this.allowedByFormat(chip.key) && !this.showField(chip.key));
  }

  private editionChipDefs(includeOwnText: boolean): DetailChip[] {
    return EDITION_CHIPS.filter(
      (chip) =>
        includeOwnText ||
        (chip.key !== 'editionSubtitle' && chip.key !== 'editionDescription'),
    );
  }

  /** Fields by format: audio has narrator/duration/ASIN; other formats pages/ISBN. */
  private allowedByFormat(key: string): boolean {
    if (key === 'narrator' || key === 'duration' || key === 'asin') return this.isAudiobook();
    if (key === 'pageCount' || key === 'isbn') return !this.isAudiobook();
    return true;
  }

  /** "Fill in from ISBN" focuses the ISBN field first when it is still empty. */
  fillFromIsbnClicked(): void {
    if (!sanitizeIsbn(this.model.isbn)) {
      this.reveal('isbn');
      return;
    }
    this.fillFromIsbn.emit();
  }

  pickEditCover(): void {
    this.editCoverInput()?.nativeElement.click();
  }

  onEditCoverInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (file) this.editCoverChosen.emit(file);
  }
}
