import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { NOSTOS_MENU } from './menu.component';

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

  const trigger = (): HTMLButtonElement => fixture.nativeElement.querySelector('#trigger');
  const menu = (): HTMLElement | null => document.querySelector('.nostos-menu');
  const backdrop = (): HTMLElement | null => document.querySelector('.cdk-overlay-backdrop');
  const items = (): HTMLButtonElement[] =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.nostos-menu-item'));

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [Host] }).compileComponents();
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
  });

  afterEach(() => document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove()));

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

  it('closes on Escape', () => {
    trigger().click();
    fixture.detectChanges();

    menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    fixture.detectChanges();

    expect(menu()).toBeNull();
  });

  describe('at phone width', () => {
    afterEach(() => Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 }));

    it('opens as a bottom sheet on the shared surface, and as a popover again when wide', () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      trigger().click();
      fixture.detectChanges();
      return Promise.resolve().then(() => {
        expect(menu()!.classList).toContain('nostos-surface');
        expect(menu()!.closest('.nostos-sheet-pane')).toBeTruthy();

        trigger().click();
        fixture.detectChanges();
        expect(menu()).toBeNull();

        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
        trigger().click();
        fixture.detectChanges();
        return Promise.resolve().then(() => {
          expect(menu()).not.toBeNull();
          expect(menu()!.closest('.nostos-sheet-pane')).toBeNull();
        });
      });
    });

    it('attaches a transparent backdrop that closes the sheet without activating elements behind it', async () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      trigger().click();
      fixture.detectChanges();
      await Promise.resolve();

      const sheetBackdrop = backdrop();
      expect(sheetBackdrop).not.toBeNull();
      expect(sheetBackdrop!.classList).toContain('cdk-overlay-transparent-backdrop');

      sheetBackdrop!.click();
      fixture.detectChanges();

      expect(menu()).toBeNull();
      expect(fixture.componentInstance.log).toEqual([]);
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

    it('creates no backdrop at wide viewport, then attaches one when reopened at phone width', async () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
      trigger().click();
      fixture.detectChanges();
      await Promise.resolve();

      expect(menu()).not.toBeNull();
      expect(backdrop()).toBeNull();

      trigger().click();
      fixture.detectChanges();
      expect(menu()).toBeNull();

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      trigger().click();
      fixture.detectChanges();
      await Promise.resolve();

      expect(backdrop()).not.toBeNull();
      expect(backdrop()!.classList).toContain('cdk-overlay-transparent-backdrop');
    });
  });

  // A trigger on a fractional pixel (the centred dock) put the popover there
  // too, and the content jumped a pixel when its entrance animation ended.
  it('nudges a popover that lands between pixels onto whole pixels', async () => {
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (!this.classList.contains('cdk-overlay-pane')) return real.call(this);
      return {
        left: 676.594,
        top: 481.156,
        right: 926.594,
        bottom: 727,
        width: 250,
        height: 245.844,
      } as DOMRect;
    });

    trigger().click();
    fixture.detectChanges();
    await Promise.resolve();

    const pane = menu()!.closest<HTMLElement>('.cdk-overlay-pane')!;
    const [top, right, bottom, left] = [
      pane.style.marginTop,
      pane.style.marginRight,
      pane.style.marginBottom,
      pane.style.marginLeft,
    ].map(parseFloat);
    expect(left).toBeCloseTo(0.406, 3);
    expect(right).toBeCloseTo(-0.406, 3);
    expect(top).toBeCloseTo(-0.156, 3);
    expect(bottom).toBeCloseTo(0.156, 3);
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
