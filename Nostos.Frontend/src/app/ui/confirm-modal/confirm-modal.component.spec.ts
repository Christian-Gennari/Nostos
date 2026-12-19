import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConfirmModal } from './confirm-modal.component';

describe('ConfirmModal', () => {
  let component: ConfirmModal;
  let fixture: ComponentFixture<ConfirmModal>;

  const card = () => fixture.nativeElement.querySelector('.confirm-modal-card') as HTMLDialogElement;
  const dialog = () => fixture.nativeElement.querySelector('dialog.confirm-modal-card') as HTMLDialogElement;

  const pressBackdrop = () => {
    const backdrop = dialog();
    for (const type of ['pointerdown', 'pointerup'] as const) {
      const event = new Event(type, { bubbles: true }) as PointerEvent;
      Object.defineProperty(event, 'pointerId', { value: 1 });
      backdrop.dispatchEvent(event);
    }
  };

  const cancel = () => {
    const event = new Event('cancel', { cancelable: true });
    dialog().dispatchEvent(event);
    return event;
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ConfirmModal],
    }).compileComponents();

    fixture = TestBed.createComponent(ConfirmModal);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('isOpen', false);
    fixture.componentRef.setInput('heading', 'Delete book?');
    fixture.detectChanges();
  });

  afterEach(() => vi.restoreAllMocks());

  it('is not visible when isOpen is false', () => {
    expect(fixture.nativeElement.querySelector('.confirm-modal-card')).toBeNull();
  });

  it('opens as a native modal dialog with Cancel focused first and returns focus to the opener', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();

    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(dialog().tagName).toBe('DIALOG');
    expect(dialog().open).toBe(true);
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('.btn-cancel'));

    fixture.componentRef.setInput('isOpen', false);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('renders the caller-supplied heading, description and actions when open', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('heading', 'Delete “Meditations”?');
    fixture.componentRef.setInput('description', 'This action cannot be undone.');
    fixture.detectChanges();

    const dialogEl = card();
    expect(dialogEl).toBeTruthy();
    expect(dialogEl.querySelector('.confirm-title')?.textContent).toContain('Delete “Meditations”?');
    expect(dialogEl.querySelector('.confirm-description')?.textContent).toContain(
      'This action cannot be undone.',
    );
    const actions = dialogEl.querySelector('app-dialog-actions') as HTMLElement;
    const confirmButton = dialogEl.querySelector('.btn-confirm') as HTMLButtonElement;
    const cancelButton = dialogEl.querySelector('.btn-cancel') as HTMLButtonElement;

    expect(actions).toBeTruthy();
    expect(actions.classList).toContain('nostos-dialog-actions--inset');
    expect(actions.classList).toContain('nostos-dialog-actions--stack-narrow');
    expect(confirmButton.type).toBe('button');
    expect(cancelButton.type).toBe('button');
    expect(cancelButton.classList).toContain('nostos-button--secondary');
  });

  it('omits the description paragraph and its aria reference when none is given', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const dialogEl = card();
    expect(dialogEl.querySelector('.confirm-description')).toBeNull();
    expect(dialogEl.getAttribute('aria-describedby')).toBeNull();
  });

  it('exposes the alertdialog role and wires the heading as its label, without redundant ARIA', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const dialogEl = card();
    expect(dialogEl.getAttribute('role')).toBe('alertdialog');
    expect(dialogEl.getAttribute('aria-modal')).toBeNull();
    expect(dialogEl.querySelector('#confirm-dialog-title')?.textContent).toContain('Delete book?');
    expect(dialogEl.getAttribute('aria-labelledby')).toBe('confirm-dialog-title');
  });

  it('uses the danger tone by default and the neutral tone on request', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const dialogEl = card();
    const confirmButton = () => dialogEl.querySelector('.btn-confirm') as HTMLButtonElement;

    expect(confirmButton().classList).toContain('nostos-button--danger');
    expect(confirmButton().classList).not.toContain('nostos-button--primary');
    expect(dialogEl.querySelector('.confirm-mark')).toBeTruthy();

    fixture.componentRef.setInput('tone', 'neutral');
    fixture.detectChanges();

    expect(confirmButton().classList).toContain('nostos-button--primary');
    expect(confirmButton().classList).not.toContain('nostos-button--danger');
    expect(dialogEl.querySelector('.confirm-mark')).toBeNull();
  });

  it('emits cancel on Cancel button click', () => {
    const cancelSpy = vi.fn();
    component.cancel.subscribe(cancelSpy);

    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const cancelBtn = fixture.nativeElement.querySelector('.btn-cancel') as HTMLButtonElement;
    cancelBtn.click();

    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it('emits confirm on the action button click', () => {
    const confirmSpy = vi.fn();
    component.confirm.subscribe(confirmSpy);

    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const confirmBtn = fixture.nativeElement.querySelector('.btn-confirm') as HTMLButtonElement;
    confirmBtn.click();

    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  it('omits the optional middle action by default', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.btn-alternate')).toBeNull();
  });

  it('renders an optional middle action between Cancel and Confirm and emits secondary', () => {
    const secondarySpy = vi.fn();
    component.secondary.subscribe(secondarySpy);

    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('secondaryLabel', 'Only this edition');
    fixture.detectChanges();

    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('app-dialog-actions button'),
    ) as HTMLButtonElement[];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      'Cancel',
      'Only this edition',
      'Delete',
    ]);
    const secondary = buttons[1];
    expect(secondary.classList).toContain('nostos-button--secondary');
    secondary.click();
    expect(secondarySpy).toHaveBeenCalledTimes(1);
  });

  it('locks the optional middle action while busy', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('secondaryLabel', 'Only this edition');
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();

    const secondary = fixture.nativeElement.querySelector('.btn-alternate') as HTMLButtonElement;
    expect(secondary.disabled).toBe(true);
  });

  it('emits cancel on a native cancel request (Escape / back gesture) and prevents the native close', () => {
    const cancelSpy = vi.fn();
    component.cancel.subscribe(cancelSpy);

    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const event = cancel();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('locks the dialog and shows the busy label while a destructive action is in flight', () => {
    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('confirmLabel', 'Delete Permanently');
    fixture.componentRef.setInput('busyLabel', 'Deleting…');
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();

    const confirmBtn = fixture.nativeElement.querySelector('.btn-confirm') as HTMLButtonElement;
    const cancelBtn = fixture.nativeElement.querySelector('.btn-cancel') as HTMLButtonElement;

    expect(confirmBtn.disabled).toBe(true);
    expect(cancelBtn.disabled).toBe(true);
    expect(confirmBtn.getAttribute('aria-busy')).toBe('true');
    expect(confirmBtn.textContent).toContain('Deleting…');
  });

  it('cannot be dismissed by backdrop press or cancel while busy', () => {
    const cancelSpy = vi.fn();
    component.cancel.subscribe(cancelSpy);

    fixture.componentRef.setInput('isOpen', true);
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();

    pressBackdrop();
    const event = cancel();

    expect(cancelSpy).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('dismisses on backdrop press when idle', () => {
    const cancelSpy = vi.fn();
    component.cancel.subscribe(cancelSpy);

    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    pressBackdrop();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});
