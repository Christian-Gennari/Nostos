/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  ElementRef,
  EmbeddedViewRef,
  Injector,
  InjectionToken,
  OnDestroy,
  TemplateRef,
  ViewContainerRef,
  ViewEncapsulation,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { NostosIconComponent } from '../icon/nostos-icon.component';
import type { NostosIconName } from '../icon/nostos-icons';
import { isPhoneViewport } from '../breakpoints';
import {
  AnchoredPopoverSession,
  type PopoverCloseReason,
  type PopoverPlacement,
} from '../anchored-popover/anchored-popover';

export type MenuItemTone = 'default' | 'danger';

/** How a menu asks its trigger to close the popover. */
export interface MenuPopoverHost {
  closeFromMenu(reason: PopoverCloseReason): void;
}

/** Provided to the embedded menu template so `<nostos-menu>` can close itself. */
export const MENU_POPOVER_HOST = new InjectionToken<MenuPopoverHost>('NOSTOS_MENU_POPOVER_HOST');

const MENU_PLACEMENTS: readonly PopoverPlacement[] = [
  { side: 'bottom', align: 'end', gap: 4 },
  { side: 'top', align: 'end', gap: 4 },
  { side: 'bottom', align: 'start', gap: 4 },
  { side: 'top', align: 'start', gap: 4 },
];

const MENU_ITEM_SELECTOR = '.nostos-menu-item';

function enabledMenuItems(root: ParentNode | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
    (item) =>
      item.getAttribute('aria-disabled') !== 'true' &&
      !item.hasAttribute('disabled') &&
      item.getAttribute('aria-hidden') !== 'true',
  );
}

function menuItemLabel(item: HTMLElement): string {
  const label = item.querySelector('.nostos-menu-item__label')?.textContent ?? item.textContent ?? '';
  return label.trim().toLocaleLowerCase();
}

/**
 * Canonical action menu: the place for a row's secondary actions, so the row
 * itself can show one.
 *
 * The trigger opens a native `popover="auto"` in the top layer, anchored to
 * the trigger with CSS Anchor Positioning when supported and a clamped
 * viewport fallback otherwise. This file owns the surface, arrow-key and
 * type-ahead navigation, Escape, focus return and `role="menu"`; one import for
 * call sites:
 *
 *   <button appIconButton icon="dots-three" aria-label="More"
 *           [nostosMenuTriggerFor]="more"></button>
 *   <ng-template #more>
 *     <nostos-menu>
 *       <button nostosMenuItem icon="pencil-simple" (triggered)="edit()">Edit</button>
 *       <button nostosMenuItem icon="stack" hint="Group or split editions"
 *               (triggered)="editions()">Editions</button>
 *       <hr nostosMenuSeparator />
 *       <button nostosMenuItem icon="trash" tone="danger" (triggered)="remove()">Remove</button>
 *     </nostos-menu>
 *   </ng-template>
 *
 * A single-choice value belongs in `app-dropdown`, not here.
 *
 * At phone width (`PHONE_QUERY`) the menu opens as a bottom sheet instead of
 * hanging from its trigger: the same surface as the settings panel's sheet
 * (`.nostos-surface` inside a `.nostos-sheet-pane`, one keyframe, one grab
 * handle). The trigger decides when it opens, so a resize while open leaves it
 * as it was. A row that navigates is `<a nostosMenuItem href>` or a button that
 * calls the router; either closes the menu.
 */
@Component({
  selector: 'nostos-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The menu is mounted in the top layer at document level (or in a dialog).
  encapsulation: ViewEncapsulation.None,
  host: {
    class: 'nostos-menu nostos-surface',
    role: 'menu',
    '(keydown)': 'onKeydown($event)',
    '(click)': 'onClick($event)',
  },
  template: `<ng-content />`,
  styleUrl: './menu.component.css',
})
export class MenuComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly popoverHost = inject(MENU_POPOVER_HOST, { optional: true });

  onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const items = enabledMenuItems(this.host.nativeElement);
    if (!items.length) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const current = active ? items.indexOf(active) : -1;

    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        event.stopPropagation();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length;
        items[next].focus();
        return;
      }
      case 'Home':
        event.preventDefault();
        event.stopPropagation();
        items[0].focus();
        return;
      case 'End':
        event.preventDefault();
        event.stopPropagation();
        items[items.length - 1].focus();
        return;
      case 'Tab':
        // Leaving the menu system: close and let Tab move from the trigger.
        this.popoverHost?.closeFromMenu('tab');
        return;
      default:
        break;
    }

    if (event.key.length !== 1 || event.key === ' ' || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const key = event.key.toLocaleLowerCase();
    const start = current + 1;
    for (let offset = 0; offset < items.length; offset += 1) {
      const item = items[(start + offset) % items.length];
      if (menuItemLabel(item).startsWith(key)) {
        event.preventDefault();
        event.stopPropagation();
        item.focus();
        return;
      }
    }
  }

  onClick(event: Event): void {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLElement>(MENU_ITEM_SELECTOR);
    if (!item || !this.host.nativeElement.contains(item)) return;
    if (
      item.getAttribute('aria-disabled') === 'true' ||
      item.hasAttribute('disabled') ||
      item.hasAttribute('nostosMenuStepItem')
    ) {
      return;
    }
    this.popoverHost?.closeFromMenu('action');
  }
}

@Component({
  selector: 'button[nostosMenuItem], a[nostosMenuItem]',
  standalone: true,
  imports: [NostosIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'nostos-menu-item',
    role: 'menuitem',
    '[attr.type]': 'isLink ? null : "button"',
    '[attr.aria-disabled]': 'disabled() ? "true" : null',
    '[attr.tabindex]': 'disabled() ? -1 : null',
    '[class.nostos-menu-item--danger]': "tone() === 'danger'",
    '[class.nostos-menu-item--with-hint]': '!!hint()',
    '[class.nostos-menu-item--with-trailing]': '!!trailingIcon()',
    '(click)': 'onClick($event)',
  },
  template: `
    @if (icon(); as name) {
      <nostos-icon class="nostos-menu-item__icon" [name]="name" [size]="16" />
    }
    <span class="nostos-menu-item__label"><ng-content /></span>
    @if (hint(); as text) {
      <span class="nostos-menu-item__hint">{{ text }}</span>
    }
    @if (trailingIcon(); as name) {
      <nostos-icon class="nostos-menu-item__trailing" [name]="name" [size]="14" />
    }
  `,
})
export class MenuItemComponent {
  /** A link row (`<a nostosMenuItem href>`) keeps its own navigation. */
  protected readonly isLink = inject(ElementRef).nativeElement.tagName === 'A';
  readonly icon = input<NostosIconName | null>(null);
  /** Quiet trailing glyph (e.g. an arrow for actions that leave the current view). */
  readonly trailingIcon = input<NostosIconName | null>(null);
  readonly tone = input<MenuItemTone>('default');
  /**
   * A second, quieter line under the label, for a menu whose labels alone do
   * not say what each choice is for ("Editions": group or split editions).
   */
  readonly hint = input<string | null>(null);
  readonly disabled = input(false);
  readonly triggered = output<void>();

  onClick(event: Event): void {
    if (this.disabled()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.triggered.emit();
  }
}

/**
 * One choice of several (a voice, a speed): `role="menuitemradio"` with
 * `aria-checked`, and a check in a column every item keeps, so the labels
 * line up whichever one is chosen. Wrap a set in `nostosMenuGroup`.
 *
 *   <div nostosMenuGroup>
 *     @for (rate of rates; track rate) {
 *       <button nostosMenuItemRadio [checked]="rate === current()"
 *               (triggered)="choose(rate)">{{ rate }}×</button>
 *     }
 *   </div>
 */
@Component({
  selector: 'button[nostosMenuItemRadio]',
  standalone: true,
  imports: [NostosIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'nostos-menu-item nostos-menu-item--radio',
    role: 'menuitemradio',
    type: 'button',
    '[attr.aria-checked]': 'checked() ? "true" : "false"',
    '[attr.aria-disabled]': 'disabled() ? "true" : null',
    '[attr.tabindex]': 'disabled() ? -1 : null',
    '[class.nostos-menu-item--checked]': 'checked()',
    '[class.nostos-menu-item--with-hint]': '!!hint()',
    '(click)': 'onClick($event)',
  },
  template: `
    <span class="nostos-menu-item__check" aria-hidden="true">
      @if (checked()) {
        <nostos-icon name="check" [size]="16" />
      }
    </span>
    <span class="nostos-menu-item__label"><ng-content /></span>
    @if (hint(); as text) {
      <span class="nostos-menu-item__hint">{{ text }}</span>
    }
  `,
})
export class MenuItemRadioComponent {
  readonly checked = input(false);
  readonly hint = input<string | null>(null);
  readonly disabled = input(false);
  readonly triggered = output<void>();

  onClick(event: Event): void {
    if (this.disabled()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.triggered.emit();
  }
}

/** A set of `nostosMenuItemRadio` choices (`role="group"`). */
@Directive({
  selector: '[nostosMenuGroup]',
  standalone: true,
  host: { class: 'nostos-menu-group', role: 'group' },
})
export class MenuGroupDirective {}

@Directive({
  selector: 'hr[nostosMenuSeparator]',
  standalone: true,
  host: { class: 'nostos-menu-separator', role: 'separator' },
})
export class MenuSeparatorDirective {}

/**
 * Quiet section heading inside a menu (`role="presentation"` so arrow-key
 * navigation moves straight between actionable items).
 */
@Directive({
  selector: '[nostosMenuLabel]',
  standalone: true,
  host: { class: 'nostos-menu-label', role: 'presentation' },
})
export class MenuSectionLabelDirective {}

/** Opens a `nostos-menu` template from any native button. */
@Directive({
  selector: '[nostosMenuTriggerFor]',
  standalone: true,
  host: {
    'aria-haspopup': 'menu',
    '[attr.aria-expanded]': 'isOpen()',
    '(click)': 'onClick($event)',
    '(pointerdown)': 'onPointerDown()',
    '(keydown)': 'onKeydown($event)',
  },
})
export class MenuTriggerDirective implements OnDestroy {
  readonly nostosMenuTriggerFor = input.required<TemplateRef<unknown>>();
  readonly menuOpened = output<void>();
  readonly menuClosed = output<void>();

  readonly isOpen = signal(false);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);

  private session: AnchoredPopoverSession | null = null;
  private wrapper: HTMLDivElement | null = null;
  private embeddedView: EmbeddedViewRef<unknown> | null = null;
  private triggerPointerClosing = false;

  ngOnDestroy(): void {
    const session = this.session;
    this.session = null;
    session?.closeSilently();
    this.wrapper?.remove();
    this.wrapper = null;
    try {
      this.embeddedView?.destroy();
    } catch {
      // The view may already be destroyed with its owner.
    }
    this.embeddedView = null;
  }

  /** Programmatic close (e.g. the reader opening another tool): returns focus. */
  close(): void {
    this.requestClose('trigger');
  }

  protected onPointerDown(): void {
    this.triggerPointerClosing = this.isOpen();
  }

  protected onClick(event: MouseEvent): void {
    if (this.triggerPointerClosing) {
      this.triggerPointerClosing = false;
      if (this.isOpen()) {
        this.requestClose('trigger');
        return;
      }
    }
    if (this.isOpen()) {
      this.requestClose('trigger');
      return;
    }
    if (event.defaultPrevented) return;
    this.openMenu('first');
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && this.isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.requestClose('escape');
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (!this.isOpen()) this.openMenu(event.key === 'ArrowDown' ? 'first' : 'last');
      else this.focusItem(event.key === 'ArrowDown' ? 'first' : 'last');
    }
  }

  private openMenu(focus: 'first' | 'last'): void {
    if (this.isOpen()) return;
    const template = this.nostosMenuTriggerFor();
    const document = this.document;
    const wrapper = document.createElement('div');
    const sheet = isPhoneViewport();
    wrapper.className = sheet
      ? 'nostos-popover nostos-menu-popover nostos-sheet-pane'
      : 'nostos-popover nostos-menu-popover';
    wrapper.setAttribute('popover', 'auto');

    const menuHost: MenuPopoverHost = {
      closeFromMenu: (reason) => this.requestClose(reason),
    };
    const viewInjector = Injector.create({
      providers: [{ provide: MENU_POPOVER_HOST, useValue: menuHost }],
      parent: this.injector,
    });
    const view = this.viewContainer.createEmbeddedView(template, undefined, {
      injector: viewInjector,
    });
    view.detectChanges();
    this.wrapper = wrapper;
    this.embeddedView = view;
    for (const node of view.rootNodes) wrapper.appendChild(node);

    const trigger = this.host.nativeElement;
    // A modal <dialog> makes the rest of the page inert, so a menu opened from
    // inside one mounts in that dialog and enters the top layer above it.
    // Everywhere else it mounts at document level, as the shared overlay did.
    const dialog = trigger.closest('dialog[open]');
    (dialog ?? document.body).appendChild(wrapper);

    this.isOpen.set(true);
    const session = new AnchoredPopoverSession({
      element: wrapper,
      anchor: trigger,
      placements: MENU_PLACEMENTS,
      sheet,
      closeOnAnchorOffscreen: true,
      onDismiss: (reason) => this.finishClose(reason),
    });
    this.session = session;
    session.open();
    this.menuOpened.emit();
    this.focusItem(focus);
  }

  private focusItem(which: 'first' | 'last'): void {
    const items = enabledMenuItems(this.wrapper);
    const target = which === 'first' ? items[0] : items[items.length - 1];
    target?.focus();
  }

  private requestClose(reason: PopoverCloseReason): void {
    if (!this.isOpen()) return;
    const session = this.session;
    if (session?.isOpen) {
      session.dismiss(reason);
      return;
    }
    this.finishClose(reason);
  }

  private finishClose(reason: PopoverCloseReason): void {
    const wasOpen = this.isOpen();
    this.triggerPointerClosing = false;
    const wrapper = this.wrapper;
    const view = this.embeddedView;
    this.wrapper = null;
    this.embeddedView = null;
    this.session = null;
    if (wrapper) wrapper.remove();
    if (view) {
      try {
        view.destroy();
      } catch {
        // Already destroyed.
      }
    }
    if (!wasOpen) return;
    this.isOpen.set(false);
    this.menuClosed.emit();
    if (reason !== 'outside' && reason !== 'scroll') {
      const trigger = this.host.nativeElement;
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    }
  }
}

/** Everything a template needs to declare and open a menu. */
export const NOSTOS_MENU = [
  MenuComponent,
  MenuItemComponent,
  MenuItemRadioComponent,
  MenuGroupDirective,
  MenuSeparatorDirective,
  MenuSectionLabelDirective,
  MenuTriggerDirective,
] as const;
