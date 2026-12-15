import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { ModalShell } from './modal-shell.component';
import { ModalStack } from './modal-stack.service';

@Component({
  standalone: true,
  imports: [ModalShell],
  template: `
    <app-modal-shell [isOpen]="outerOpen()" (closed)="outerClosed()">
      <input class="outer-field" />
      <button class="outer-close">Close</button>
    </app-modal-shell>
    <app-modal-shell [isOpen]="innerOpen()" (closed)="innerClosed()">
      <input class="inner-field" />
    </app-modal-shell>
  `,
})
class StackHost {
  outerOpen = signal(true);
  innerOpen = signal(false);
  outerClosed = vi.fn(() => this.outerOpen.set(false));
  innerClosed = vi.fn(() => this.innerOpen.set(false));
}

const cancel = (dialog: Element) => {
  const event = new Event('cancel', { cancelable: true });
  dialog.dispatchEvent(event);
  return event;
};

describe('Escape across stacked dialogs', () => {
  async function setup() {
    await TestBed.configureTestingModule({ imports: [StackHost] }).compileComponents();
    const fixture = TestBed.createComponent(StackHost);
    await fixture.whenStable();
    return fixture;
  }

  const dialogs = (fixture: ReturnType<typeof TestBed.createComponent<StackHost>>) =>
    Array.from(fixture.nativeElement.querySelectorAll('dialog.modal-card')) as HTMLDialogElement[];

  it('closes only the top shell when two are open', async () => {
    const fixture = await setup();
    const host = fixture.componentInstance;
    host.innerOpen.set(true);
    await fixture.whenStable();
    const [outer, inner] = dialogs(fixture);

    cancel(inner);
    await fixture.whenStable();
    expect(host.innerClosed).toHaveBeenCalledTimes(1);
    expect(host.outerClosed).not.toHaveBeenCalled();

    cancel(outer);
    await fixture.whenStable();
    expect(host.outerClosed).toHaveBeenCalledTimes(1);
  });

  it('prevents the browser close and emits closed once', async () => {
    const fixture = await setup();
    const host = fixture.componentInstance;

    const event = cancel(dialogs(fixture)[0]);

    expect(event.defaultPrevented).toBe(true);
    expect(host.outerClosed).toHaveBeenCalledTimes(1);
  });

  it('reports whether any layer is open, so surfaces behind can stand down', async () => {
    const fixture = await setup();
    const stack = TestBed.inject(ModalStack);
    expect(stack.hasOpen()).toBe(true);

    fixture.componentInstance.outerOpen.set(false);
    await fixture.whenStable();
    expect(stack.hasOpen()).toBe(false);
  });
});
