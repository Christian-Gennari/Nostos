import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModalShell } from './modal-shell.component';

describe('ModalShell', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<ModalShell>>;
  let shell: ModalShell;

  const dialog = () => fixture.nativeElement.querySelector('dialog.modal-card') as HTMLDialogElement;
  const card = () => dialog();
  const head = () => fixture.nativeElement.querySelector('.modal-head') as HTMLElement;

  const dispatchPointer = (
    element: HTMLElement,
    type: 'pointerdown' | 'pointerup' | 'pointercancel',
    pointerId = 1,
    clientX = 200,
    clientY = 200,
  ) => {
    const event = new Event(type, { bubbles: true }) as PointerEvent;
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    Object.defineProperty(event, 'clientX', { value: clientX });
    Object.defineProperty(event, 'clientY', { value: clientY });
    element.dispatchEvent(event);
  };

  const dispatchingCancel = () => {
    const event = new Event('cancel', { cancelable: true });
    dialog().dispatchEvent(event);
    return event;
  };

  const pressBackdrop = (pointerId = 1) => {
    const el = dialog();
    const rect = {
      left: 100,
      top: 100,
      right: 500,
      bottom: 400,
      width: 400,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect;
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect);
    dispatchPointer(el, 'pointerdown', pointerId, 10, 10);
    dispatchPointer(el, 'pointerup', pointerId, 10, 10);
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [ModalShell] }).compileComponents();

    fixture = TestBed.createComponent(ModalShell);
    shell = fixture.componentInstance;
    // isOpen is required; provide it before the first change detection.
    fixture.componentRef.setInput('isOpen', true);
    await fixture.whenStable();
  });

  afterEach(() => vi.restoreAllMocks());

  it('opens a native dialog while open and closes it when isOpen becomes false', async () => {
    expect(dialog().tagName).toBe('DIALOG');
    expect(dialog().open).toBe(true);
    expect(dialog().hasAttribute('open')).toBe(true);

    fixture.componentRef.setInput('isOpen', false);
    await fixture.whenStable();

    expect(dialog().open).toBe(false);
    expect(dialog().hasAttribute('open')).toBe(false);
  });

  it('has no manual backdrop, dialog role, aria-modal, focus trap or body scroll lock', () => {
    expect(fixture.nativeElement.querySelector('.modal-backdrop')).toBeNull();
    expect(dialog().getAttribute('role')).toBeNull();
    expect(dialog().getAttribute('aria-modal')).toBeNull();
    expect(fixture.nativeElement.querySelector('.cdk-focus-trap-anchor')).toBeNull();
    expect(document.documentElement.classList.contains('nostos-scroll-locked')).toBe(false);
  });

  it('forwards the caller\u2019s aria labelling, and omits it when the caller has none', () => {
    expect(dialog().getAttribute('aria-labelledby')).toBeNull();
    expect(dialog().getAttribute('aria-describedby')).toBeNull();

    fixture.componentRef.setInput('ariaLabelledBy', 'confirm-dialog-title');
    fixture.componentRef.setInput('ariaDescribedBy', 'confirm-dialog-description');
    fixture.detectChanges();

    expect(dialog().getAttribute('aria-labelledby')).toBe('confirm-dialog-title');
    expect(dialog().getAttribute('aria-describedby')).toBe('confirm-dialog-description');
  });

  it('uses the alertdialog role only for a destructive question', () => {
    expect(dialog().getAttribute('role')).toBeNull();

    fixture.componentRef.setInput('dialogRole', 'alertdialog');
    fixture.detectChanges();

    expect(dialog().getAttribute('role')).toBe('alertdialog');
  });

  it('applies the caller\u2019s card class and relies on the top layer for stacking', () => {
    fixture.componentRef.setInput('cardClass', 'confirm-modal-card');
    fixture.detectChanges();

    expect(dialog().classList).toContain('confirm-modal-card');
    expect(dialog().style.zIndex).toBe('');
  });

  it('marks a sheet as such, and leaves a dialog a centred card', () => {
    expect(dialog().classList).toContain('is-sheet');

    fixture.componentRef.setInput('variant', 'dialog');
    fixture.detectChanges();

    expect(dialog().classList).not.toContain('is-sheet');
    expect(fixture.nativeElement.querySelector('.modal-backdrop')).toBeNull();
  });

  it('binds the caller\u2019s own width and height as custom properties', () => {
    fixture.componentRef.setInput('maxWidth', '560px');
    fixture.componentRef.setInput('maxHeight', 'min(640px, calc(100vh - 2.5rem))');
    fixture.detectChanges();

    expect(card().style.getPropertyValue('--modal-max-width')).toBe('560px');
    expect(card().style.getPropertyValue('--modal-max-height')).toBe(
      'min(640px, calc(100vh - 2.5rem))',
    );
  });

  it('shows the header divider unless the caller opts out', () => {
    expect(head().classList).toContain('is-divided');

    fixture.componentRef.setInput('headDivider', false);
    fixture.detectChanges();

    expect(head().classList).not.toContain('is-divided');
  });

  it('emits closed when a pointer press starts and ends outside the dialog', () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);

    pressBackdrop();

    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('ignores a backdrop click when the caller forbids dismissal', () => {
    // A form dialog passes false: a stray thumb near the edge must not discard
    // a form the user has been filling in.
    const closed = vi.fn();
    shell.closed.subscribe(closed);
    fixture.componentRef.setInput('dismissOnBackdrop', false);
    fixture.detectChanges();

    pressBackdrop();

    expect(closed).not.toHaveBeenCalled();
  });

  it('does not close when the pointer press starts and ends inside the dialog', () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);
    const el = dialog();
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 100,
      right: 500,
      bottom: 400,
      width: 400,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);

    // A press on the card itself (not its content) is still inside the dialog.
    dispatchPointer(el, 'pointerdown', 1, 200, 200);
    dispatchPointer(el, 'pointerup', 1, 200, 200);

    expect(closed).not.toHaveBeenCalled();
  });

  it('does not close when a pointer drag starts inside the dialog and releases on the backdrop', () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);
    const el = dialog();
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 100,
      right: 500,
      bottom: 400,
      width: 400,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);

    dispatchPointer(el, 'pointerdown', 1, 200, 200);
    dispatchPointer(el, 'pointerup', 1, 10, 10);

    expect(closed).not.toHaveBeenCalled();
  });

  it('does not close when a pointer drag starts on the backdrop and releases inside', () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);
    const el = dialog();
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 100,
      right: 500,
      bottom: 400,
      width: 400,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);

    dispatchPointer(el, 'pointerdown', 1, 10, 10);
    dispatchPointer(el, 'pointerup', 1, 200, 200);

    expect(closed).not.toHaveBeenCalled();
  });

  it('reports a cancel request (Escape / back gesture) through closed and prevents the native close', () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);

    const event = dispatchingCancel();

    expect(closed).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('ignores cancel while closed', async () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);
    fixture.componentRef.setInput('isOpen', false);
    await fixture.whenStable();

    dispatchingCancel();

    expect(closed).not.toHaveBeenCalled();
  });

  it('locks every dismissal path while the caller is busy', () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();

    pressBackdrop();
    const cancel = dispatchingCancel();

    expect(closed).not.toHaveBeenCalled();
    expect(cancel.defaultPrevented).toBe(true);
  });

  it('unlocks again once the caller reports it is no longer busy', () => {
    const closed = vi.fn();
    shell.closed.subscribe(closed);

    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    pressBackdrop();
    expect(closed).not.toHaveBeenCalled();

    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    pressBackdrop();

    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('ModalShell native dialog methods', () => {
  const installDialogMethods = () => {
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      writable: true,
      value: showModal,
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      writable: true,
      value: close,
    });
    return { showModal, close };
  };

  afterEach(() => {
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
    delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
  });

  it('opens with showModal() and closes with close() when the browser provides them', async () => {
    const methods = installDialogMethods();
    await TestBed.configureTestingModule({ imports: [ModalShell] }).compileComponents();
    const fixture = TestBed.createComponent(ModalShell);
    fixture.componentRef.setInput('isOpen', true);
    await fixture.whenStable();
    const dialog = fixture.nativeElement.querySelector('dialog.modal-card') as HTMLDialogElement;

    expect(methods.showModal).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(true);

    fixture.componentRef.setInput('isOpen', false);
    await fixture.whenStable();

    expect(methods.close).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(false);
  });

  it('falls back to the open attribute when showModal() is unavailable', async () => {
    await TestBed.configureTestingModule({ imports: [ModalShell] }).compileComponents();
    const fixture = TestBed.createComponent(ModalShell);
    fixture.componentRef.setInput('isOpen', true);
    await fixture.whenStable();

    const dialog = fixture.nativeElement.querySelector('dialog.modal-card') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(dialog.hasAttribute('open')).toBe(true);
  });

  it('falls back to the open attribute when showModal() throws', async () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      writable: true,
      value: vi.fn(() => {
        throw new DOMException('Not allowed', 'InvalidStateError');
      }),
    });
    await TestBed.configureTestingModule({ imports: [ModalShell] }).compileComponents();
    const fixture = TestBed.createComponent(ModalShell);
    fixture.componentRef.setInput('isOpen', true);
    await fixture.whenStable();

    const dialog = fixture.nativeElement.querySelector('dialog.modal-card') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
  });
});

/**
 * The regions are the reason the shell exists, so they are asserted through a
 * host that projects into them the way the real callers do.
 */
@Component({
  standalone: true,
  imports: [ModalShell],
  template: `
    <app-modal-shell [isOpen]="true">
      <header class="host-head" shellHeader>Heading</header>
      <div class="host-tabs" shellTabs>Tabs</div>
      <p class="host-body">Body</p>
      <div class="host-actions" shellActions>Actions</div>
    </app-modal-shell>
  `,
})
class ProjectionHost {}

describe('ModalShell projection', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<ProjectionHost>>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [ProjectionHost] }).compileComponents();
    fixture = TestBed.createComponent(ProjectionHost);
    await fixture.whenStable();
  });

  it('puts the header, tabs, body and actions in their own regions', () => {
    const el = fixture.nativeElement;

    expect(el.querySelector('dialog.modal-card .modal-head .host-head')).toBeTruthy();
    expect(el.querySelector('.modal-card > .host-tabs')).toBeTruthy();
    expect(el.querySelector('.modal-scroll .host-body')).toBeTruthy();
    expect(el.querySelector('.modal-card > .host-actions')).toBeTruthy();
  });

  it('scrolls ONLY the body — header, tabs and actions stay put', () => {
    // A long form must not carry its save button or its close control off the
    // screen; that is the whole point of the shell.
    const scroller = fixture.nativeElement.querySelector('.modal-scroll');

    expect(scroller.querySelector('.host-body')).toBeTruthy();
    expect(scroller.querySelector('.host-head')).toBeNull();
    expect(scroller.querySelector('.host-tabs')).toBeNull();
    expect(scroller.querySelector('.host-actions')).toBeNull();
  });
});
