import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { ModalStack } from './modal-stack.service';
import { IconButtonComponent } from '../icon-button/icon-button.component';

/**
 * How the shell presents itself.
 *
 * `sheet` is a form dialog: on a phone it takes the whole screen (see the
 * component's stylesheet for why), and on a wide viewport it is the centred
 * dialog it has always been. `dialog` is a compact question — a confirmation —
 * which stays centred at every width, because filling a phone screen with one
 * sentence and two buttons reads as an error state rather than a question.
 */
export type ModalShellVariant = 'sheet' | 'dialog';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * The geometry of the dialogs in Nostos, in one place.
 *
 * Before this existed the backdrop, the card, the internally scrolling body and
 * the pinned action row were copy-pasted into each dialog (`add-book-modal`,
 * `editions-modal`, `confirm-modal`), so "what a dialog looks like on a phone"
 * meant three edits and usually missed one. The shell owns that geometry.
 *
 * The shell is a native `<dialog>` opened with `showModal()`. The browser owns
 * the top layer, the inert page, focus containment and return, Escape and the
 * back gesture, and `::backdrop`. There is no manual backdrop element, role,
 * focus trap, Escape listener or z-index stack here.
 *
 * Callers own their content. The close control is the shell's: a dialog names
 * it with `closeLabel` ("Close import dialog") and the shell draws the one
 * icon button, in the one place, disabled while `busy`. A dialog that is not
 * dismissable by a button (a confirmation, whose actions are its way out) omits
 * `closeLabel`.
 *
 * The regions, top to bottom:
 *
 * - `[shellHeader]` — pinned. The caller's header markup, padding and divider
 *   supplied by the shell.
 * - `[shellTabs]` — optional, pinned, never scrolls (a tab strip that scrolls
 *   away is a tab strip you cannot use).
 * - default projection — the scrolling body.
 * - `[shellActions]` — pinned action row.
 *
 * Only the body scrolls, so the close control and the primary action stay
 * reachable however long the content is.
 *
 * Wrapper components whose host only renders `<app-modal-shell>` should declare
 * `:host { display: contents; }` so the wrapper never introduces an extra box
 * when placed inside a CSS grid or flex container.
 */
@Component({
  selector: 'app-modal-shell',
  standalone: true,
  imports: [IconButtonComponent],
  templateUrl: './modal-shell.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './modal-shell.component.css',
})
export class ModalShell {
  isOpen = input.required<boolean>();

  variant = input<ModalShellVariant>('sheet');

  /**
   * Desktop dialog width and height. Strings, because the callers' established
   * geometry differs (`90dvh` for the book form, a computed maximum for the
   * editions list) and the shell must not quietly restyle them.
   */
  maxWidth = input<string>('700px');
  maxHeight = input<string>('90dvh');

  /** True while the caller is saving: locks every dismissal path. */
  busy = input<boolean>(false);

  /**
   * Whether a backdrop tap closes. Left at the callers' existing behaviour —
   * on a phone a `sheet` fills the screen, so there is no backdrop to mis-tap.
   */
  dismissOnBackdrop = input<boolean>(true);

  /** `alertdialog` for destructive questions, `dialog` for everything else. */
  dialogRole = input<'dialog' | 'alertdialog'>('dialog');

  /** ARIA wiring, forwarded verbatim so callers keep their labelling. */
  ariaLabel = input<string | null>(null);
  ariaLabelledBy = input<string | null>(null);
  ariaDescribedBy = input<string | null>(null);

  /** Extra class(es) on the card, for a caller's own content styling. */
  cardClass = input<string>('');

  /** A hairline under the header. Off for compact cards that pad their own. */
  headDivider = input<boolean>(true);

  /**
   * Draws the shell's close button with this accessible name. Leave unset for a
   * dialog that closes through its actions only.
   */
  closeLabel = input<string | null>(null);

  /** Whether the close button takes focus on open (a dialog with nothing to fill in). */
  closeFocusInitial = input<boolean>(false);

  closed = output<void>();

  private readonly dialogRef = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly stack = inject(ModalStack);
  private readonly document = inject(DOCUMENT);

  /** The live dialog element, kept for cleanup when the host is destroyed. */
  private activeDialog: HTMLDialogElement | null = null;

  /** Pointer id when the current gesture began outside the card. */
  private backdropPointerId: number | null = null;

  /**
   * The control that had focus when the dialog opened. The browser returns
   * focus there on `dialog.close()`; keeping it as well lets the shell restore
   * focus when Angular destroys the dialog element instead of calling close.
   */
  private restoreOpener: HTMLElement | null = null;

  private destroyed = false;

  constructor() {
    // Open shells form a stack so non-dialog surfaces (the command palette and
    // phone drawers) know a dialog is above them. Escape itself belongs to the
    // browser's top layer: `cancel` fires on the topmost modal dialog only.
    let release: (() => void) | null = null;
    effect(() => {
      const open = this.isOpen();
      if (open && !release) release = this.stack.register(this);
      else if (!open && release) {
        release();
        release = null;
      }
    });

    effect(() => {
      const open = this.isOpen();
      const dialog = this.dialogRef().nativeElement;
      this.activeDialog = dialog;
      if (open) this.openDialog(dialog);
      else this.closeDialog(dialog);
    });

    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      release?.();
      release = null;
      const dialog = this.activeDialog;
      this.activeDialog = null;
      if (dialog) this.closeDialog(dialog);
    });
  }

  /**
   * A close request from the browser (Escape or the back gesture). The shell
   * keeps its Angular state as the source of truth: a close is always
   * prevented here and reported through `closed`; a busy dialog simply stays
   * open.
   */
  onCancel(event: Event): void {
    if (!this.isOpen() || event.defaultPrevented) return;
    event.preventDefault();
    if (this.busy()) return;
    this.closed.emit();
  }

  /**
   * Fallback for a dialog the browser closed itself (for example a
   * `<form method="dialog">` inside caller content): report it so the caller's
   * `isOpen` binding can catch up.
   */
  onNativeClose(): void {
    if (!this.destroyed && this.isOpen()) this.closed.emit();
  }

  onBackdropPointerDown(event: PointerEvent): void {
    if (!this.isOpen()) return;
    // A drag that begins inside the card can finish over the backdrop. Remember
    // where the gesture began so that release is not mistaken for an outside click.
    this.backdropPointerId = this.isOutsideDialog(event) ? event.pointerId : null;
  }

  onBackdropPointerUp(event: PointerEvent): void {
    if (!this.isOpen()) return;
    const beganOutside = this.backdropPointerId === event.pointerId;
    this.backdropPointerId = null;

    if (
      beganOutside &&
      this.isOutsideDialog(event) &&
      this.dismissOnBackdrop() &&
      !this.busy()
    ) {
      this.closed.emit();
    }
  }

  onBackdropPointerCancel(event: PointerEvent): void {
    if (this.backdropPointerId === event.pointerId) {
      this.backdropPointerId = null;
    }
  }

  private openDialog(dialog: HTMLDialogElement): void {
    if (dialog.open) return;
    const active = this.document.activeElement;
    this.restoreOpener =
      active instanceof HTMLElement && active !== this.document.body ? active : null;
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
        return;
      } catch {
        // Fall through to the attribute fallback below (e.g. a test double or
        // a document where the dialog cannot enter the top layer).
      }
    }
    this.openFallback(dialog);
  }

  private closeDialog(dialog: HTMLDialogElement): void {
    const opener = this.restoreOpener;
    this.restoreOpener = null;

    if (dialog.open) {
      if (typeof dialog.close === 'function') {
        try {
          dialog.close();
        } catch {
          // Fall through to removing the attribute below.
        }
      }
      if (dialog.open) dialog.removeAttribute('open');
    }
    this.ensureFocusReturned(opener, dialog);
  }

  /**
   * jsdom and old engines have no `showModal()`/`close()`. Keep the dialog
   * visible through its `open` attribute and provide the focus and return the
   * browser would otherwise provide, so component tests still exercise the
   * same focus contract. Real browsers never take this path.
   */
  private openFallback(dialog: HTMLDialogElement): void {
    dialog.setAttribute('open', '');
    const target =
      dialog.querySelector<HTMLElement>('[autofocus]') ??
      dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    target?.focus({ preventScroll: true });
  }

  /**
   * The browser returns focus on `dialog.close()`, but destroying the element
   * (an `@if (isOpen())` wrapper) or the fallback path can leave focus on
   * `<body>`. Restore it only when focus is not already somewhere useful.
   */
  private ensureFocusReturned(opener: HTMLElement | null, dialog: HTMLDialogElement): void {
    if (!opener?.isConnected) return;
    const active = this.document.activeElement;
    if (
      !active ||
      active === this.document.body ||
      active === dialog ||
      dialog.contains(active)
    ) {
      opener.focus({ preventScroll: true });
    }
  }

  /**
   * Whether a pointer event lies outside the dialog box. Test the coordinates,
   * not only `event.target`: the dialog is also the target for its own padding,
   * and the browser reports a backdrop press as a press on the dialog. In a
   * layout-less environment (jsdom returns a zero rect) fall back to the target.
   */
  private isOutsideDialog(event: PointerEvent): boolean {
    const dialog = this.activeDialog;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return event.target === dialog;
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  }
}
