import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AnchoredPopoverSession,
  placePopover,
  positionAreaFor,
  showNativePopover,
  supportsAnchorPositioning,
  type PopoverPlacement,
  type PopoverRect,
} from './anchored-popover';

const rect = (top: number, left: number, width: number, height: number): PopoverRect => ({
  top,
  left,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

const MENU_PLACEMENTS: readonly PopoverPlacement[] = [
  { side: 'bottom', align: 'end', gap: 4 },
  { side: 'top', align: 'end', gap: 4 },
  { side: 'bottom', align: 'start', gap: 4 },
  { side: 'top', align: 'start', gap: 4 },
];

describe('anchored popover positioning', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.querySelectorAll('.nostos-test-popover').forEach((el) => el.remove());
  });

  it('maps a placement to logical CSS position-area keywords', () => {
    expect(positionAreaFor({ side: 'bottom', align: 'start' })).toBe('block-end span-inline-end');
    expect(positionAreaFor({ side: 'bottom', align: 'end' })).toBe('block-end span-inline-start');
    expect(positionAreaFor({ side: 'top', align: 'start' })).toBe('block-start span-inline-end');
    expect(positionAreaFor({ side: 'top', align: 'end' })).toBe('block-start span-inline-start');
  });

  it('detects anchor positioning support through CSS.supports', () => {
    const spy = vi.spyOn(CSS, 'supports').mockReturnValue(false);
    expect(supportsAnchorPositioning()).toBe(false);
    spy.mockReturnValue(true);
    expect(supportsAnchorPositioning()).toBe(true);
  });

  it('places below the anchor when there is room, aligned to its trailing edge', () => {
    const position = placePopover(
      rect(100, 300, 80, 30),
      rect(0, 0, 200, 100),
      { width: 1280, height: 800 },
      MENU_PLACEMENTS,
    );
    expect(position).toMatchObject({ top: 134, left: 180, side: 'bottom', align: 'end' });
  });

  it('flips above the anchor when the bottom would overflow', () => {
    const position = placePopover(
      rect(700, 1160, 100, 40),
      rect(0, 0, 200, 100),
      { width: 1280, height: 800 },
      MENU_PLACEMENTS,
    );
    expect(position).toMatchObject({ top: 596, left: 1060, side: 'top', align: 'end' });
  });

  it('flips inline when the trailing alignment would overflow the left edge', () => {
    const position = placePopover(
      rect(100, 10, 50, 30),
      rect(0, 0, 200, 100),
      { width: 1280, height: 800 },
      MENU_PLACEMENTS,
    );
    expect(position).toMatchObject({ top: 134, left: 10, side: 'bottom', align: 'start' });
  });

  it('clamps into the viewport with padding when no placement fits', () => {
    const position = placePopover(
      rect(140, 20, 40, 30),
      rect(0, 0, 400, 300),
      { width: 300, height: 200 },
      MENU_PLACEMENTS,
    );
    expect(position.left).toBe(8);
    expect(position.top).toBe(8);
  });

  it('uses viewport-clamped fixed coordinates when anchor positioning is unavailable', () => {
    const anchor = document.createElement('button');
    const element = document.createElement('div');
    element.className = 'nostos-test-popover';
    element.setAttribute('popover', 'auto');
    document.body.append(anchor, element);

    vi.spyOn(CSS, 'supports').mockReturnValue(false);
    const original = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === anchor) return rect(700, 1160, 100, 40) as DOMRect;
      if (this === element) return rect(0, 0, 200, 100) as DOMRect;
      return original.call(this);
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    const onDismiss = vi.fn();
    const session = new AnchoredPopoverSession({
      element,
      anchor,
      placements: MENU_PLACEMENTS,
      onDismiss,
    });
    session.open();

    expect(anchor.style.getPropertyValue('anchor-name')).toBe('');
    expect(element.style.getPropertyValue('position-anchor')).toBe('');
    expect(element.style.left).toBe('1060px');
    expect(element.style.top).toBe('596px');
    expect(element.classList).toContain('nostos-popover--fallback-open');

    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onDismiss).toHaveBeenCalledWith('escape');
    session.closeSilently();
  });

  it('assigns anchor-name, position-anchor and position-area when supported natively', () => {
    const anchor = document.createElement('button');
    const element = document.createElement('div');
    element.className = 'nostos-test-popover';
    element.setAttribute('popover', 'auto');
    document.body.append(anchor, element);

    vi.spyOn(CSS, 'supports').mockReturnValue(true);
    let open = false;
    Object.defineProperty(element, 'showPopover', {
      configurable: true,
      value: () => {
        open = true;
      },
    });
    Object.defineProperty(element, 'hidePopover', {
      configurable: true,
      value: () => {
        open = false;
      },
    });
    Object.defineProperty(element, 'matches', {
      configurable: true,
      value: (selector: string) => (selector === ':popover-open' ? open : false),
    });

    const session = new AnchoredPopoverSession({
      element,
      anchor,
      placements: MENU_PLACEMENTS,
      onDismiss: vi.fn(),
    });
    session.open();
    expect(open).toBe(true);
    expect(anchor.style.getPropertyValue('anchor-name')).toMatch(/^--nostos-anchor-/);
    expect(element.style.getPropertyValue('position-anchor')).toBe(
      anchor.style.getPropertyValue('anchor-name'),
    );
    expect(element.style.getPropertyValue('position-area')).toBe('block-end span-inline-start');
    expect(element.style.getPropertyValue('position-try-fallbacks')).toBe(
      'flip-block, flip-inline, flip-block flip-inline',
    );
    expect(element.style.getPropertyValue('margin-block-start')).toBe('4px');

    session.closeSilently();
    expect(anchor.style.getPropertyValue('anchor-name')).toBe('');
    expect(open).toBe(false);
  });

  it('guards a throwing showPopover() and syncs a native toggle closed as an outside dismissal', () => {
    const throwing = document.createElement('div');
    Object.defineProperty(throwing, 'showPopover', {
      configurable: true,
      value: () => {
        throw new Error('not connected');
      },
    });
    Object.defineProperty(throwing, 'hidePopover', { configurable: true, value: () => undefined });
    expect(showNativePopover(throwing)).toBe(false);

    const anchor = document.createElement('button');
    const element = document.createElement('div');
    element.className = 'nostos-test-popover';
    element.setAttribute('popover', 'auto');
    document.body.append(anchor, element);
    let open = false;
    Object.defineProperty(element, 'showPopover', {
      configurable: true,
      value: () => {
        open = true;
      },
    });
    Object.defineProperty(element, 'hidePopover', {
      configurable: true,
      value: () => {
        open = false;
      },
    });
    Object.defineProperty(element, 'matches', {
      configurable: true,
      value: (selector: string) => (selector === ':popover-open' ? open : false),
    });
    const onDismiss = vi.fn();
    const session = new AnchoredPopoverSession({ element, anchor, placements: MENU_PLACEMENTS, onDismiss });
    session.open();
    expect(session.isOpen).toBe(true);

    // The browser light-dismissed the popover (outside press): report outside.
    open = false;
    const closed = new Event('toggle');
    Object.defineProperty(closed, 'newState', { value: 'closed' });
    element.dispatchEvent(closed);
    expect(onDismiss).toHaveBeenCalledWith('outside');
    expect(session.isOpen).toBe(false);
    expect(element.classList).not.toContain('nostos-popover--fallback-open');
  });
});
