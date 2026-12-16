/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { BreakpointObserver } from '@angular/cdk/layout';
import { DOCUMENT } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  ViewEncapsulation,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Subscription } from 'rxjs';
import {
  AnchoredPopoverDirective,
  type PopoverDismissReason,
  type PopoverPlacement,
} from '../anchored-popover/anchored-popover';
import { PHONE_QUERY } from '../breakpoints';
import { IconButtonComponent } from '../icon-button/icon-button.component';

/** Below this width the panel is a sheet along the bottom edge, not a popover. */
export const SETTINGS_POPOVER_SHEET_QUERY = PHONE_QUERY;

export type SettingsPopoverDismissal = 'escape' | 'outside' | 'close';

/** Under its button, hanging from the button's trailing edge; flipped when there is no room. */
const PLACEMENTS: readonly PopoverPlacement[] = [
  { side: 'bottom', align: 'end', gap: 6 },
  { side: 'bottom', align: 'start', gap: 6 },
  { side: 'top', align: 'end', gap: 6 },
];

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * The settings panel a toolbar button opens: the reader's View settings, the
 * Studio's Page settings. One surface, one width (`--settings-popover-width`),
 * one set of rules, in a native `popover="auto"` top-layer panel anchored to
 * its trigger:
 *
 * - it hangs under its button, and moves with it on scroll and resize;
 * - at phone width (768px) it is a sheet along the bottom edge, full width;
 * - Escape and a press outside it say so through `dismissed`, and the caller
 *   closes it (a press on its own button is that button's toggle, not outside);
 * - focus moves in when it opens, and back to the button when it closes with
 *   focus still inside it. After a press elsewhere focus stays where it went.
 *
 * It does not dim or cover the page: a setting is judged on the page itself.
 * It exists while it is open, so the caller wraps it in `@if`:
 *
 *   @if (open()) {
 *     <nostos-settings-popover [origin]="button" label="View settings"
 *                              (dismissed)="open.set(false)">
 *       …rows…
 *     </nostos-settings-popover>
 *   }
 *
 * A layer inside it that handles Escape itself (a sub-view's "back") calls
 * `preventDefault()`, and the panel leaves that Escape alone.
 *
 * `heading` adds the shared title row (the serif title and the one close
 * button, which says `close` through `dismissed`); both panels use it so the
 * reader's View settings and the Studio's Page settings look alike. Without a
 * heading the panel is only its content.
 *
 * Focus return has one exception, on purpose: the Studio sets
 * `[restoreFocus]="false"` because closing Page settings hands focus to the
 * writing surface (the page the writer was typing on), not to the Aa button.
 * Every other caller keeps the default and gets focus back on its button.
 */
@Component({
  selector: 'nostos-settings-popover',
  standalone: true,
  imports: [IconButtonComponent, AnchoredPopoverDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The panel's classes/selectors are global surface primitives; keep None.
  encapsulation: ViewEncapsulation.None,
  template: `
    <div
      #pane
      class="nostos-popover nostos-settings-popover-pane"
      [class.nostos-sheet-pane]="sheet()"
      [class.nostos-settings-popover-pane--popover]="!sheet()"
      popover="auto"
      appAnchoredPopover
      [anchor]="origin()"
      [placements]="placements"
      [panelSheet]="sheet()"
      (dismissed)="onPopoverDismiss($event)"
    >
      <div
        class="nostos-settings-popover-panel nostos-surface"
        role="dialog"
        aria-modal="false"
        [attr.aria-label]="label() ?? heading()"
        [attr.aria-labelledby]="labelledBy()"
        [attr.data-testid]="testId()"
      >
        @if (heading(); as title) {
          <div class="nostos-surface-heading nostos-settings-popover-heading">
            <h2>{{ title }}</h2>
            <button
              appIconButton
              type="button"
              icon="x"
              [attr.aria-label]="'Close ' + title.toLowerCase()"
              [attr.title]="'Close ' + title.toLowerCase()"
              (click)="closeFromButton()"
            ></button>
          </div>
        }
        <ng-content />
      </div>
    </div>
  `,
  styleUrl: './settings-popover.component.css',
})
export class SettingsPopoverComponent implements AfterViewInit, OnDestroy {
  /** The button that opens it: the panel hangs from it and focus returns to it. */
  readonly origin = input.required<HTMLElement | null>();
  readonly label = input<string | null>(null);
  /** A visible title with the shared close button; also the panel's accessible name. */
  readonly heading = input<string | null>(null);
  readonly labelledBy = input<string | null>(null);
  readonly testId = input<string | null>(null);
  /**
   * What takes focus on opening: a selector inside the panel, `true` for its
   * first control, or `false` when the caller places focus itself.
   */
  readonly initialFocus = input<string | boolean>(true);
  /** Whether focus goes back to `origin` when the panel closes with focus inside it. */
  readonly restoreFocus = input(true);

  readonly dismissed = output<SettingsPopoverDismissal>();

  protected readonly placements = PLACEMENTS;
  private readonly breakpoints = inject(BreakpointObserver);
  private readonly document = inject(DOCUMENT);
  protected readonly sheet = signal(
    this.breakpoints.isMatched(SETTINGS_POPOVER_SHEET_QUERY),
  );
  private readonly pane = viewChild.required<ElementRef<HTMLElement>>('pane');
  private readonly subscriptions = new Subscription();
  private paneEl: HTMLElement | null = null;
  private destroyed = false;
  /**
   * Whether focus is in the panel. Tracked as it moves, because by the time
   * the panel is destroyed its content has already left the page, and focus
   * with it.
   */
  private focusInside = false;
  /** Remembered when a dismissal callback runs, before the browser hides it. */
  private focusInsideAtDismiss: boolean | null = null;

  private readonly onFocusIn = (event: FocusEvent) => {
    const pane = this.paneEl;
    this.focusInside = !!pane?.contains(event.target as Node);
  };

  private readonly onFocusOut = (event: FocusEvent) => {
    if (event.relatedTarget) return; // focusin says where it went
    // Focus left for nothing (a press on the page): it is not coming back
    // here. Browsers also send this as a focused control is removed with the
    // panel, before it leaves the page, so it is judged a moment later: a
    // control that is gone did not move focus away.
    const target = event.target as Node;
    const pane = this.paneEl;
    queueMicrotask(() => {
      if (target.isConnected && pane && !pane.contains(this.document.activeElement)) {
        this.focusInside = false;
      }
    });
  };

  ngAfterViewInit(): void {
    const pane = this.pane().nativeElement;
    this.paneEl = pane;
    this.document.addEventListener('focusin', this.onFocusIn, true);
    pane.addEventListener('focusout', this.onFocusOut);

    this.subscriptions.add(
      this.breakpoints.observe(SETTINGS_POPOVER_SHEET_QUERY).subscribe(({ matches }) => {
        this.sheet.set(matches);
      }),
    );

    const focus = this.initialFocus();
    if (focus !== false) {
      const selector = typeof focus === 'string' ? focus : FOCUSABLE;
      queueMicrotask(() => {
        if (this.destroyed) return;
        this.paneEl?.querySelector<HTMLElement>(selector)?.focus();
      });
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.subscriptions.unsubscribe();
    this.document.removeEventListener('focusin', this.onFocusIn, true);
    const pane = this.paneEl;
    this.paneEl = null;
    pane?.removeEventListener('focusout', this.onFocusOut);
    const focusInside =
      this.focusInsideAtDismiss ?? (this.focusInside || !!pane?.contains(this.document.activeElement));
    const origin = this.origin();
    if (focusInside && this.restoreFocus() && origin?.isConnected) {
      origin.focus({ preventScroll: true });
    }
  }

  protected onPopoverDismiss(reason: PopoverDismissReason): void {
    this.rememberFocusBeforeDismiss();
    this.dismissed.emit(reason);
  }

  protected closeFromButton(): void {
    this.rememberFocusBeforeDismiss();
    this.dismissed.emit('close');
  }

  private rememberFocusBeforeDismiss(): void {
    const focusInside = this.focusInside || !!this.paneEl?.contains(this.document.activeElement);
    this.focusInsideAtDismiss = focusInside;
    this.focusInside = focusInside;
  }
}
