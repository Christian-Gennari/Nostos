import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ModalShell } from './modal-shell.component';

@Component({
  standalone: true,
  imports: [ModalShell],
  template: `
    <app-modal-shell [isOpen]="open()" (closed)="open.set(false)">
      <input class="field" />
    </app-modal-shell>
  `,
})
class FocusHost {
  open = signal(false);
}

@Component({
  standalone: true,
  imports: [ModalShell],
  template: `
    @if (open()) {
      <app-modal-shell [isOpen]="true" (closed)="open.set(false)">
        <input class="field" />
      </app-modal-shell>
    }
  `,
})
class ConditionalFocusHost {
  open = signal(false);
}

describe('ModalShell focus', () => {
  afterEach(() => vi.restoreAllMocks());

  async function setup<T>(type: new () => T) {
    await TestBed.configureTestingModule({ imports: [type] }).compileComponents();
    const fixture = TestBed.createComponent(type);
    await fixture.whenStable();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    return { fixture, opener };
  }

  it('moves focus in on open, traps it through the native dialog and returns it to the opener on close', async () => {
    const { fixture, opener } = await setup(FocusHost);

    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
    const dialog = fixture.nativeElement.querySelector('dialog.modal-card') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(dialog.querySelector('.field'));
    expect(fixture.nativeElement.querySelectorAll('.cdk-focus-trap-anchor').length).toBe(0);

    fixture.componentInstance.open.set(false);
    await fixture.whenStable();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('returns focus when the dialog host is destroyed by a parent @if', async () => {
    const { fixture, opener } = await setup(ConditionalFocusHost);

    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
    expect(document.activeElement).toBe(
      fixture.nativeElement.querySelector('dialog.modal-card .field'),
    );

    fixture.componentInstance.open.set(false);
    await fixture.whenStable();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
