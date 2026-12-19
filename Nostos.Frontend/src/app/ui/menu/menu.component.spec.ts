import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { NOSTOS_MENU } from './menu.component';
import { installTestMatchMedia } from '../breakpoints.testing';

@Component({
  standalone: true,
  imports: [...NOSTOS_MENU],
  template: `
    <button type="button" id="trigger" [nostosMenuTriggerFor]="more">More</button>
    <button type="button" id="behind" (click)="log.push('behind')">Behind</button>
    <ng-template #more>
      <nostos-menu>
        <div nostosMenuLabel>Actions</div>
        <button nostosMenuItem icon="pencil-simple" (triggered)="log.push('edit')">Edit</button>
        <button nostosMenuItem [disabled]="true" (triggered)="log.push('locked')">Locked</button>
        <hr nostosMenuSeparator />
        <button
          nostosMenuItem
          icon="arrow-square-out"
          trailingIcon="arrow-right"
          hint="Opens in another view"
          (triggered)="log.push('switch')"
        >
          Switch
        </button>
        <button nostosMenuItem icon="trash" tone="danger" (triggered)="log.push('remove')">
          Remove
        </button>
      </nostos-menu>
    </ng-template>
  `,
})
class Host {
  log: string[] = [];
}

describe('Menu', () => {
  let fixture: ComponentFixture<Host>;
  let restoreMatchMedia: () => void;

  const trigger = (): HTMLButtonElement => fixture.nativeElement.querySelector('#trigger');
  const menu = (): HTMLElement | null => document.querySelector('.nostos-menu');
  const wrapper = (): HTMLElement | null =>
    document.querySelector('.nostos-menu-popover') as HTMLElement | null;
  const items = (): HTMLButtonElement[] =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.nostos-menu-item'));

  beforeEach(async () => {
    restoreMatchMedia = installTestMatchMedia();
    await TestBed.configureTestingModule({ imports: [Host] }).compileComponents();
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.nostos-menu-popover').forEach((el) => el.remove());
    restoreMatchMedia();
    vi.restoreAllMocks();
  });

  it('is closed until its trigger is used, and says so to assistive tech', () => {
    expect(menu()).toBeNull();
    expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');

    trigger().click();
    fixture.detectChanges();

    expect(menu()?.getAttribute('role')).toBe('menu');
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(items().map((item) => item.querySelector('.nostos-menu-item__label')?.textContent?.trim())).toEqual([
      'Edit',
      'Locked',
      'Switch',
      'Remove',
    ]);
    expect(items().every((item) => item.getAttribute('role') === 'menuitem')).toBe(true);
  });

  it('runs the chosen action once and closes', () => {
    trigger().click();
    fixture.detectChanges();

    items()[0].click();
    fixture.detectChanges();

    expect(fixture.componentInstance.log).toEqual(['edit']);
    expect(menu()).toBeNull();
  });

  it('does not run a disabled item', () => {
    trigger().click();
    fixture.detectChanges();

    expect(items()[1].getAttribute('aria-disabled')).toBe('true');
    items()[1].click();
    fixture.detectChanges();

    expect(fixture.componentInstance.log).toEqual([]);
    expect(menu()).not.toBeNull();
  });

  it('marks a destructive item and renders icons, trailing icon, section label, and separator', () => {
    trigger().click();
    fixture.detectChanges();

    const sectionLabel = document.querySelector('.nostos-menu-label');
    expect(sectionLabel?.textContent?.trim()).toBe('Actions');
    expect(sectionLabel?.getAttribute('role')).toBe('presentation');

    expect(items()[2].classList).toContain('nostos-menu-item--with-hint');
    expect(items()[2].classList).toContain('nostos-menu-item--with-trailing');
    expect(items()[2].querySelector('.nostos-menu-item__icon')).toBeTruthy();
    expect(items()[2].querySelector('.nostos-menu-item__trailing')).toBeTruthy();

    expect(items()[3].classList).toContain('nostos-menu-item--danger');
    expect(items()[0].querySelector('nostos-icon')).toBeTruthy();
    expect(items()[1].querySelector('nostos-icon')).toBeNull();
    expect(document.querySelector('hr.nostos-menu-separator')?.getAttribute('role')).toBe('separator');
  });

  it('closes on Escape and returns focus to its trigger', () => {
    trigger().focus();
    trigger().click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(items()[0]);

    menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
    fixture.detectChanges();

    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it('moves through enabled items with arrows, Home/End and type-ahead, and closes on Tab', () => {
    trigger().click();
    fixture.detectChanges();
    const enabled = () => items().filter((item) => item.getAttribute('aria-disabled') !== 'true');
    expect(document.activeElement).toBe(enabled()[0]);

    const press = (key: string) => {
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      );
      fixture.detectChanges();
    };

    press('ArrowDown');
    expect(document.activeElement).toBe(enabled()[1]); // skips the disabled item
    press('End');
    expect(document.activeElement).toBe(enabled()[enabled().length - 1]);
    press('Home');
    expect(document.activeElement).toBe(enabled()[0]);
    press('ArrowUp');
    expect(document.activeElement).toBe(enabled()[enabled().length - 1]);
    press('s');
    expect(document.activeElement).toBe(enabled()[1]); // "Switch"

    press('Tab');
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('opens as a native auto popover wrapper, mounts at document level, and uses the fallback coordinates', () => {
    trigger().click();
    fixture.detectChanges();

    const host = wrapper()!;
    expect(host.getAttribute('popover')).toBe('auto');
    expect(host.classList).toContain('nostos-popover');
    expect(host.classList).toContain('nostos-menu-popover');
    expect(host.classList).toContain('nostos-popover--fallback-open');
    expect(host.parentElement).toBe(document.body);
    expect(host.style.left).toMatch(/px$/);
    expect(host.style.top).toMatch(/px$/);
  });

  it('light-dismisses on an outside pointer press in the fallback path, but not inside the menu', () => {
    trigger().click();
    fixture.detectChanges();

    items()[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    fixture.detectChanges();
    expect(menu()).not.toBeNull();

    fixture.nativeElement.querySelector('#behind').dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    fixture.detectChanges();

    expect(menu()).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(fixture.componentInstance.log).toEqual([]);
  });

  it('flips and aligns to the anchor edge when near the bottom and right of the viewport', () => {
    const original = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === trigger()) {
        return { top: 700, bottom: 740, left: 1160, right: 1260, width: 100, height: 40 } as DOMRect;
      }
      if (this.classList.contains('nostos-menu-popover')) {
        return { top: 0, bottom: 100, left: 0, right: 200, width: 200, height: 100 } as DOMRect;
      }
      return original.call(this);
    });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    trigger().click();
    fixture.detectChanges();

    // Below the trigger it would overflow the bottom; flip above and keep the
    // trailing edge aligned to the trigger (1260 - 200 = 1060, above: 700 - 4 - 100 = 596).
    const host = wrapper()!;
    expect(host.style.left).toBe('1060px');
    expect(host.style.top).toBe('596px');
  });

  describe('at phone width', () => {
    afterEach(() => Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 }));

    it('opens as a bottom sheet on the shared surface, and as a popover again when wide', () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      trigger().click();
      fixture.detectChanges();
      return Promise.resolve().then(() => {
        expect(menu()!.classList).toContain('nostos-surface');
        expect(wrapper()!.classList).toContain('nostos-sheet-pane');

        trigger().click();
        fixture.detectChanges();
        expect(menu()).toBeNull();

        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
        trigger().click();
        fixture.detectChanges();
        return Promise.resolve().then(() => {
          expect(menu()).not.toBeNull();
          expect(wrapper()!.classList).not.toContain('nostos-sheet-pane');
        });
      });
    });

    it('closes on Escape and returns focus to the trigger', async () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      trigger().click();
      fixture.detectChanges();
      await Promise.resolve();

      menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      fixture.detectChanges();

      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(trigger());
    });

    it('uses a sheet wrapper only when opened at phone width', async () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
      trigger().click();
      fixture.detectChanges();
      await Promise.resolve();

      expect(menu()).not.toBeNull();
      expect(wrapper()!.classList).not.toContain('nostos-sheet-pane');

      trigger().click();
      fixture.detectChanges();
      expect(menu()).toBeNull();

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      trigger().click();
      fixture.detectChanges();
      await Promise.resolve();

      expect(wrapper()!.classList).toContain('nostos-sheet-pane');
    });
  });

  // The page scrolls inside its own container, not the window, so the menu
  // has to hear any element's scroll to stay with its trigger.
  describe('when a scroll container moves the trigger', () => {
    const scrollSomething = async () => {
      fixture.nativeElement.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      fixture.detectChanges();
    };
    const triggerAt = (top: number) =>
      vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue(
        { top, bottom: top + 40, left: 0, right: 80, width: 80, height: 40, x: 0, y: top } as DOMRect,
      );

    it('stays open while the trigger is still on screen', async () => {
      trigger().click();
      fixture.detectChanges();
      triggerAt(200);

      await scrollSomething();

      expect(menu()).not.toBeNull();
    });

    it('closes once the trigger has scrolled out of view', async () => {
      trigger().click();
      fixture.detectChanges();
      triggerAt(-100);

      await scrollSomething();

      expect(menu()).toBeNull();
      expect(trigger().getAttribute('aria-expanded')).toBe('false');
    });
  });
});
