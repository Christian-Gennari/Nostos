/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  input,
  OnDestroy,
  output,
  ViewChild,
} from '@angular/core';
import type { DropdownOption } from '../../ui/dropdown/dropdown.component';
import { DropdownComponent } from '../../ui/dropdown/dropdown.component';
import { ButtonComponent } from '../../ui/button/button.component';
import { ChipComponent } from '../../ui/chip/chip.component';
import { InputDirective } from '../../ui/form-control/form-control.directive';
import { SearchFieldComponent } from '../../ui/search-field/search-field.component';
import { ViewToggleComponent, type ViewToggleOption } from '../../ui/view-toggle/view-toggle.component';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { BooksViewSwitchComponent } from '../../layout/books-view-switch/books-view-switch.component';

/** One clearable active filter, as the chip row renders it. */
export interface LibraryFilterChip {
  /** Which filter the chip clears: status, format, collection or search. */
  readonly key: string;
  readonly label: string;
}

/**
 * The shelf's toolbar and its active-filter strip: heading, search, sort, view,
 * select mode, Add book, and the chips that name the shelf on screen.
 *
 * WHY THIS EXISTS. It is presentational only — every value in and every intent out
 * — so the shelf's 1,400-line component stops owning the toolbar's markup and half
 * its stylesheet. The one thing it deliberately does NOT own is the sticky
 * positioning rules: the header must keep sticking to the scroller for the whole
 * page, and a host box would become the sticky containing block and unstick it as
 * soon as the toolbar's own height scrolled past. `:host` is therefore
 * `display: contents`, which keeps the header and the chip strip direct children of
 * the results column exactly as they were before the split.
 *
 * The phone drawer opener lives here too, because it is the row's leading control;
 * `scopeLabel` is the shelf's name that the chip row carries at touch widths.
 */
@Component({
  selector: 'app-library-toolbar',
  standalone: true,
  imports: [
    SearchFieldComponent,
    InputDirective,
    DropdownComponent,
    ButtonComponent,
    ChipComponent,
    ViewToggleComponent,
    NostosIconComponent,
    BooksViewSwitchComponent,
  ],
  templateUrl: './library-toolbar.component.html',
  styleUrls: ['./library-toolbar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'library-toolbar' },
})
export class LibraryToolbar implements AfterViewInit, OnDestroy {
  readonly searchQuery = input.required<string>();
  /** True once results scroll under the sticky header; gates the expensive glass blur. */
  readonly scrolled = input(false);
  readonly activeSort = input.required<string>();
  readonly sortOptions = input.required<readonly DropdownOption[]>();
  readonly viewMode = input.required<string>();
  readonly viewToggleOptions = input.required<readonly ViewToggleOption[]>();
  readonly selecting = input(false);
  readonly sidebarExpanded = input(false);
  /** The shelf on screen ("Favourites · Poetry"), for the phone's chip row. */
  readonly scopeLabel = input('All books');
  readonly chips = input.required<readonly LibraryFilterChip[]>();

  /**
   * Called with the field's `input` event, synchronously, outside Angular's
   * template-listener wrapper — the shelf debounces the value. A callback
   * instead of an `output()` because emitting an output marks the view dirty
   * and runs a change detection pass on every key (measured ~6 ms/key at 4x
   * throttle); a raw input only needs the shelf to hear the value.
   */
  readonly searchHandler = input<((event: Event) => void) | null>(null);
  readonly sortChanged = output<string>();
  readonly viewModeChanged = output<string>();
  readonly sidebarToggled = output<void>();
  readonly selectingToggled = output<void>();
  readonly addBook = output<void>();
  readonly chipCleared = output<string>();

  @ViewChild('searchInput') private searchInput?: ElementRef<HTMLInputElement>;

  /**
   * Listens natively instead of binding `(input)` in the template: a template
   * listener marks the view dirty on every key, running a change detection pass
   * (measured ~6 ms/key at 4x throttle). The typed text is the input's own; only
   * the debounced query update needs Angular.
   */
  private readonly onInput = (event: Event): void => this.searchHandler()?.(event);

  ngAfterViewInit(): void {
    this.searchInput?.nativeElement.addEventListener('input', this.onInput);
  }

  ngOnDestroy(): void {
    this.searchInput?.nativeElement.removeEventListener('input', this.onInput);
  }
}
