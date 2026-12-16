/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import {
  AfterViewInit,
  Directive,
  ElementRef,
  OnDestroy,
  effect,
  inject,
  input,
  output,
} from '@angular/core';

/** The two native ways a popover can close without the owner asking. */
export type PopoverDismissReason = 'escape' | 'outside';

/**
 * Every reason a popover session can close. Only `escape` and `outside` come
 * from the browser; the rest are requested by the owner (a menu item chosen,
 * Tab leaving a menu, the trigger toggling itself).
 */
export type PopoverCloseReason = PopoverDismissReason | 'action' | 'tab' | 'trigger' | 'scroll';

export type PopoverSide = 'top' | 'bottom';
export type PopoverAlign = 'start' | 'end';

/** One candidate position, in the order the fallback should try them. */
export interface PopoverPlacement {
  readonly side: PopoverSide;
  readonly align: PopoverAlign;
  readonly gap?: number;
}

export interface PopoverRect {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface PopoverViewport {
  readonly width: number;
  readonly height: number;
}

export interface PopoverPosition {
  readonly top: number;
  readonly left: number;
  readonly side: PopoverSide;
  readonly align: PopoverAlign;
}

export const POPOVER_VIEWPORT_PADDING = 8;
export const POPOVER_TRY_FALLBACKS = 'flip-block, flip-inline, flip-block flip-inline';
const DEFAULT_PLACEMENTS: readonly PopoverPlacement[] = [{ side: 'bottom', align: 'start' }];

let nextAnchorId = 0;

/**
 * The CSS Anchor Positioning `position-area` for a placement.
 *
 * In LTR, `span-inline-end` aligns the popover's inline-start edge with the
 * anchor's inline-start edge (the popover grows toward the inline end), while
 * `span-inline-start` aligns their inline-end edges. The logical keywords keep
 * that behaviour in RTL and vertical writing modes.
 */
export function positionAreaFor(placement: PopoverPlacement): string {
  const block = placement.side === 'bottom' ? 'block-end' : 'block-start';
  const inline = placement.align === 'start' ? 'span-inline-end' : 'span-inline-start';
  return `${block} ${inline}`;
}

/** Whether this element can enter the browser top layer with `showPopover()`. */
export function supportsNativePopover(element: HTMLElement): boolean {
  const candidate = element as HTMLElement & { showPopover?: unknown; hidePopover?: unknown };
  return typeof candidate.showPopover === 'function' && typeof candidate.hidePopover === 'function';
}

/**
 * Whether the browser implements the CSS Anchor Positioning pieces we use.
 * Older engines (and jsdom) fall back to viewport-clamped coordinates.
 */
export function supportsAnchorPositioning(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('anchor-name', '--a') &&
    CSS.supports('position-area', 'block-end') &&
    CSS.supports('position-try-fallbacks', 'flip-block')
  );
}

export function nativePopoverIsOpen(element: HTMLElement): boolean {
  if (!supportsNativePopover(element)) return false;
  try {
    return element.matches(':popover-open');
  } catch {
    return false;
  }
}

/** Shows the native popover when supported. Returns whether it is now shown. */
export function showNativePopover(element: HTMLElement): boolean {
  const popover = element as HTMLElement & { showPopover?: () => void };
  if (typeof popover.showPopover !== 'function') return false;
  if (nativePopoverIsOpen(element)) return true;
  try {
    popover.showPopover();
    return true;
  } catch {
    return false;
  }
}

/** Hides the native popover when supported and open. Never throws. */
export function hideNativePopover(element: HTMLElement): void {
  const popover = element as HTMLElement & { hidePopover?: () => void };
  if (typeof popover.hidePopover !== 'function') return;
  try {
    if (nativePopoverIsOpen(element)) popover.hidePopover();
  } catch {
    // The browser may already have dismissed it.
  }
}

export function rectOf(element: Element): PopoverRect {
  const rect = element.getBoundingClientRect();
  return {
    top: rect.top,
    left: rect.left,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width || Math.max(0, rect.right - rect.left),
    height: rect.height || Math.max(0, rect.bottom - rect.top),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Viewport-aware fallback placement for browsers without CSS Anchor Positioning.
 * Tries each placement in order, flips when it overflows, and clamps into the
 * viewport when no candidate fits (e.g. a popover taller than the screen).
 */
export function placePopover(
  anchor: PopoverRect,
  popover: PopoverRect,
  viewport: PopoverViewport,
  placements: readonly PopoverPlacement[],
  padding = POPOVER_VIEWPORT_PADDING,
): PopoverPosition {
  const candidates = placements.length ? placements : DEFAULT_PLACEMENTS;
  const width = popover.width;
  const height = popover.height;
  const maxLeft = Math.max(padding, viewport.width - padding - width);
  const maxTop = Math.max(padding, viewport.height - padding - height);

  let chosen: { placement: PopoverPlacement; top: number; left: number } | null = null;
  let bestOverflow = Number.POSITIVE_INFINITY;

  for (const placement of candidates) {
    const gap = placement.gap ?? 0;
    const top = placement.side === 'bottom' ? anchor.bottom + gap : anchor.top - gap - height;
    const left = placement.align === 'start' ? anchor.left : anchor.right - width;
    const fits =
      left >= padding &&
      top >= padding &&
      left + width <= viewport.width - padding &&
      top + height <= viewport.height - padding;
    if (fits) {
      return { top, left, side: placement.side, align: placement.align };
    }
    const overflow =
      Math.max(0, padding - left) +
      Math.max(0, left + width - (viewport.width - padding)) +
      Math.max(0, padding - top) +
      Math.max(0, top + height - (viewport.height - padding));
    if (overflow < bestOverflow) {
      bestOverflow = overflow;
      chosen = { placement, top, left };
    }
  }

  const fallback = chosen ?? {
    placement: candidates[0],
    top: anchor.bottom + (candidates[0].gap ?? 0),
    left: anchor.left,
  };
  return {
    top: clamp(fallback.top, padding, maxTop),
    left: clamp(fallback.left, padding, maxLeft),
    side: fallback.placement.side,
    align: fallback.placement.align,
  };
}

interface SessionOptions {
  element: HTMLElement;
  anchor: HTMLElement | null;
  placements: readonly PopoverPlacement[];
  sheet?: boolean;
  padding?: number;
  closeOnAnchorOffscreen?: boolean;
  onDismiss: (reason: PopoverCloseReason) => void;
}

interface SessionUpdate {
  anchor?: HTMLElement | null;
  placements?: readonly PopoverPlacement[];
  sheet?: boolean;
  padding?: number;
  closeOnAnchorOffscreen?: boolean;
}

const FALLBACK_OPEN_CLASS = 'nostos-popover--fallback-open';
const activeSessions: AnchoredPopoverSession[] = [];
let globalEscapeDocument: Document | null = null;

function onGlobalEscapeCapture(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const top = activeSessions[activeSessions.length - 1];
  if (!top) return;
  if (!top.element.isConnected) {
    top.closeSilently();
    return;
  }
  // The topmost popover's own bubble listener runs after any focused control
  // inside it has had its say (a sub-view's Escape-to-back, a cancel button).
  if (top.element.contains(event.target as Node | null)) return;
  event.preventDefault();
  event.stopPropagation();
  top.dismiss('escape');
}

function syncGlobalEscapeListener(document: Document): void {
  if (activeSessions.length > 0 && !globalEscapeDocument) {
    globalEscapeDocument = document;
    document.addEventListener('keydown', onGlobalEscapeCapture, true);
  } else if (activeSessions.length === 0 && globalEscapeDocument) {
    globalEscapeDocument.removeEventListener('keydown', onGlobalEscapeCapture, true);
    globalEscapeDocument = null;
  }
}

/**
 * One open popover's lifecycle: top-layer show/hide, anchor positioning or the
 * viewport-clamped fallback, Escape and outside-press handling, and keeping
 * Angular state in step when the browser light-dismisses it.
 *
 * The element already carries its `popover` attribute (`auto` or `manual`) and
 * is inserted/rendered by its owner. This class adds the shared behaviour.
 */
export class AnchoredPopoverSession {
  readonly element: HTMLElement;
  private anchor: HTMLElement | null;
  private placements: readonly PopoverPlacement[];
  private sheet: boolean;
  private padding: number;
  private closeOnAnchorOffscreen: boolean;
  private readonly onDismiss: (reason: PopoverCloseReason) => void;

  private opened = false;
  private mode: 'auto' | 'manual' = 'auto';
  private nativeShown = false;
  private useAnchorCss = false;
  private raf = 0;
  private document: Document | null = null;
  private window: Window | null = null;
  private anchorElement: HTMLElement | null = null;
  private anchorName: string | null = null;
  private previousAnchorName = '';
  private pointerDownInAnchor = false;
  private fallbackDisplaySet = false;

  constructor(options: SessionOptions) {
    this.element = options.element;
    this.anchor = options.anchor;
    this.placements = options.placements;
    this.sheet = options.sheet ?? false;
    this.padding = options.padding ?? POPOVER_VIEWPORT_PADDING;
    this.closeOnAnchorOffscreen = options.closeOnAnchorOffscreen ?? false;
    this.onDismiss = options.onDismiss;
  }

  get isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    this.pointerDownInAnchor = false;
    this.mode = this.element.getAttribute('popover') === 'manual' ? 'manual' : 'auto';

    const document = this.element.ownerDocument;
    this.document = document;
    this.window = document.defaultView;

    this.element.addEventListener('toggle', this.onToggle);
    this.element.addEventListener('keydown', this.onElementKeydown);
    document.addEventListener('pointerdown', this.onDocumentPointerDown, true);
    document.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    this.window?.addEventListener('resize', this.onResize, { passive: true });

    if (!activeSessions.includes(this)) activeSessions.push(this);
    syncGlobalEscapeListener(document);

    const nativeAvailable = supportsNativePopover(this.element);
    this.useAnchorCss =
      nativeAvailable && !this.sheet && !!this.anchor && supportsAnchorPositioning();
    this.applyPositioningStyles();

    if (nativeAvailable) this.nativeShown = showNativePopover(this.element);
    if (!this.nativeShown) {
      // Without the Popover API (jsdom, old engines) a [popover] element can
      // still be hidden by a UA rule; author CSS shows our fallback explicitly.
      this.element.classList.add(FALLBACK_OPEN_CLASS);
      try {
        if (this.window?.getComputedStyle(this.element).display === 'none') {
          this.element.style.display = 'block';
          this.fallbackDisplaySet = true;
        }
      } catch {
        // No computed styles available (a bare DOM shim): leave it visible.
      }
    }
    if (!this.nativeShown && this.useAnchorCss) {
      // showPopover() threw: leave the centered top-layer assumption and use
      // the fixed-coordinate fallback instead.
      this.useAnchorCss = false;
      this.applyPositioningStyles();
    }
    if (!this.sheet && !this.useAnchorCss) this.positionFallback();
  }

  /** Live updates (origin, placement, sheet breakpoint) while open. */
  update(next: SessionUpdate): void {
    if (next.anchor !== undefined) this.anchor = next.anchor;
    if (next.placements !== undefined) this.placements = next.placements;
    if (next.sheet !== undefined) this.sheet = next.sheet;
    if (next.padding !== undefined) this.padding = next.padding;
    if (next.closeOnAnchorOffscreen !== undefined) {
      this.closeOnAnchorOffscreen = next.closeOnAnchorOffscreen;
    }
    if (!this.opened) return;
    this.useAnchorCss = this.nativeShown && !this.sheet && !!this.anchor && supportsAnchorPositioning();
    this.applyPositioningStyles();
    if (!this.sheet && !this.useAnchorCss) this.positionFallback();
  }

  /** Closes and reports the reason synchronously. Idempotent. */
  dismiss(reason: PopoverCloseReason): void {
    if (!this.opened) return;
    this.opened = false;
    this.cleanup();
    const wasNativeOpen = this.nativeShown && nativePopoverIsOpen(this.element);
    try {
      this.onDismiss(reason);
    } finally {
      if (wasNativeOpen) hideNativePopover(this.element);
    }
  }

  /** Tears down without reporting (owner destroyed, element removed). */
  closeSilently(): void {
    if (!this.opened) return;
    this.opened = false;
    this.cleanup();
    hideNativePopover(this.element);
  }

  private cleanup(): void {
    const document = this.document;
    this.element.classList.remove(FALLBACK_OPEN_CLASS);
    if (this.fallbackDisplaySet) {
      this.element.style.removeProperty('display');
      this.fallbackDisplaySet = false;
    }
    this.element.removeEventListener('toggle', this.onToggle);
    this.element.removeEventListener('keydown', this.onElementKeydown);
    document?.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
    document?.removeEventListener('scroll', this.onScroll, { capture: true });
    this.window?.removeEventListener('resize', this.onResize);
    const index = activeSessions.indexOf(this);
    if (index >= 0) activeSessions.splice(index, 1);
    if (document) syncGlobalEscapeListener(document);
    if (this.raf && this.window) {
      this.window.cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.clearAnchorName();
    this.clearPositionStyles();
  }

  private assignAnchorName(anchor: HTMLElement): void {
    if (this.anchorElement === anchor && this.anchorName) return;
    this.clearAnchorName();
    this.anchorElement = anchor;
    this.previousAnchorName = anchor.style.getPropertyValue('anchor-name');
    this.anchorName = `--nostos-anchor-${++nextAnchorId}`;
    anchor.style.setProperty('anchor-name', this.anchorName);
  }

  private clearAnchorName(): void {
    if (this.anchorElement && this.anchorName) {
      if (this.anchorElement.style.getPropertyValue('anchor-name') === this.anchorName) {
        if (this.previousAnchorName) {
          this.anchorElement.style.setProperty('anchor-name', this.previousAnchorName);
        } else {
          this.anchorElement.style.removeProperty('anchor-name');
        }
      }
    }
    this.anchorElement = null;
    this.anchorName = null;
    this.previousAnchorName = '';
  }

  private clearPositionStyles(): void {
    const style = this.element.style;
    style.removeProperty('position-anchor');
    style.removeProperty('position-area');
    style.removeProperty('position-try-fallbacks');
    style.removeProperty('margin-block-start');
    style.removeProperty('inset');
    style.removeProperty('left');
    style.removeProperty('top');
    style.removeProperty('right');
    style.removeProperty('bottom');
    style.removeProperty('position');
    style.removeProperty('margin');
  }

  private applyPositioningStyles(): void {
    const style = this.element.style;
    this.clearPositionStyles();
    if (this.sheet) {
      this.clearAnchorName();
      this.useAnchorCss = false;
      return;
    }
    if (this.useAnchorCss && this.anchor) {
      const primary = this.placements[0] ?? DEFAULT_PLACEMENTS[0];
      style.position = 'fixed';
      style.inset = 'auto';
      style.margin = '0';
      this.assignAnchorName(this.anchor);
      style.setProperty('position-anchor', this.anchorName);
      style.setProperty('position-area', positionAreaFor(primary));
      style.setProperty('position-try-fallbacks', POPOVER_TRY_FALLBACKS);
      style.setProperty('margin-block-start', `${primary.gap ?? 0}px`);
      return;
    }
    this.clearAnchorName();
    style.position = 'fixed';
    style.margin = '0';
    style.inset = 'auto';
  }

  private positionFallback(): void {
    if (this.sheet) return;
    const document = this.document;
    if (!document) return;
    const viewport = {
      width: this.window?.innerWidth ?? document.documentElement.clientWidth ?? 0,
      height: this.window?.innerHeight ?? document.documentElement.clientHeight ?? 0,
    };
    const anchorRect: PopoverRect = this.anchor
      ? rectOf(this.anchor)
      : {
          top: 52,
          bottom: 64,
          left: viewport.width,
          right: viewport.width,
          width: 0,
          height: 0,
        };
    const position = placePopover(
      anchorRect,
      rectOf(this.element),
      viewport,
      this.placements,
      this.padding,
    );
    this.element.style.left = `${Math.round(position.left)}px`;
    this.element.style.top = `${Math.round(position.top)}px`;
  }

  private handleViewportChange(): void {
    if (!this.opened) return;
    if (this.closeOnAnchorOffscreen && this.anchor) {
      const rect = this.anchor.getBoundingClientRect();
      const viewportWidth = this.window?.innerWidth ?? this.document?.documentElement.clientWidth ?? 0;
      const viewportHeight = this.window?.innerHeight ?? this.document?.documentElement.clientHeight ?? 0;
      if (
        rect.bottom < 0 ||
        rect.top > viewportHeight ||
        rect.right < 0 ||
        rect.left > viewportWidth
      ) {
        this.dismiss('scroll');
        return;
      }
    }
    if (!this.sheet && !this.useAnchorCss) this.positionFallback();
  }

  private scheduleViewportChange(): void {
    if (this.raf) return;
    const run = () => {
      this.raf = 0;
      this.handleViewportChange();
    };
    const raf = this.window?.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      this.raf = raf.call(this.window ?? globalThis, run);
    } else {
      run();
    }
  }

  private readonly onToggle = (event: Event): void => {
    const toggle = event as ToggleEvent;
    if (toggle.newState !== 'closed' || !this.opened) return;
    const suppress = this.pointerDownInAnchor;
    this.pointerDownInAnchor = false;
    this.opened = false;
    this.cleanup();
    // Clicking the anchor/trigger while open was the trigger toggling itself:
    // its click handler owns the close (and the state update), so do not also
    // report this as an outside dismissal.
    if (!suppress) this.onDismiss('outside');
  };

  private readonly onElementKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || !this.opened) return;
    event.preventDefault();
    event.stopPropagation();
    this.dismiss('escape');
  };

  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.opened) return;
    const target = event.target as Node | null;
    this.pointerDownInAnchor = !!(target && this.anchor?.contains(target));
    if (!target) return;
    if (this.element.contains(target)) return;
    if (this.anchor?.contains(target)) return;
    if (this.mode === 'manual' || !this.nativeShown) this.dismiss('outside');
  };

  private readonly onScroll = (event: Event): void => {
    if (!this.opened) return;
    const target = event.target;
    if (target instanceof Node && this.element.contains(target)) return;
    this.scheduleViewportChange();
  };

  private readonly onResize = (): void => {
    if (this.opened) this.scheduleViewportChange();
  };
}

/**
 * Opens a native popover anchored to an element, with CSS Anchor Positioning
 * when supported and a clamped `getBoundingClientRect()` fallback otherwise.
 *
 * Put it on the element that already has `popover="auto"` (or `"manual"`) and
 * is rendered only while open. Escape and outside presses close it; native
 * light-dismiss is mirrored back through `dismissed`.
 */
@Directive({
  selector: '[appAnchoredPopover]',
  standalone: true,
})
export class AnchoredPopoverDirective implements AfterViewInit, OnDestroy {
  /** The trigger/anchor element the popover hangs from. */
  readonly anchor = input<HTMLElement | null>(null);
  /** Ordered fallback placements; the first is the CSS anchor position. */
  readonly placements = input<readonly PopoverPlacement[]>(DEFAULT_PLACEMENTS);
  /** True while the owner renders the popover as a bottom sheet (no anchor). */
  readonly panelSheet = input(false);
  /** Close once the anchor scrolls out of the viewport (menus). */
  readonly closeOnAnchorOffscreen = input(false);
  readonly padding = input(POPOVER_VIEWPORT_PADDING);
  readonly dismissed = output<PopoverDismissReason>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private session: AnchoredPopoverSession | null = null;

  constructor() {
    effect(() => {
      const anchor = this.anchor();
      const placements = this.placements();
      const sheet = this.panelSheet();
      const close = this.closeOnAnchorOffscreen();
      const padding = this.padding();
      if (this.session) {
        this.session.update({ anchor, placements, sheet, closeOnAnchorOffscreen: close, padding });
      }
    });
  }

  ngAfterViewInit(): void {
    const element = this.host.nativeElement;
    if (!element.hasAttribute('popover')) element.setAttribute('popover', 'auto');
    this.session = new AnchoredPopoverSession({
      element,
      anchor: this.anchor(),
      placements: this.placements(),
      sheet: this.panelSheet(),
      padding: this.padding(),
      closeOnAnchorOffscreen: this.closeOnAnchorOffscreen(),
      onDismiss: (reason) => {
        if (reason === 'escape' || reason === 'outside') this.dismissed.emit(reason);
      },
    });
    this.session.open();
  }

  ngOnDestroy(): void {
    const session = this.session;
    this.session = null;
    session?.closeSilently();
  }
}
