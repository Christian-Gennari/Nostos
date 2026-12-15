import { Injectable } from '@angular/core';

/**
 * The open layers, in the order they opened.
 *
 * Native modal `<dialog>` elements answer Escape themselves through their
 * `cancel` event, but other layers (the command palette and phone drawers)
 * still listen for Escape on the document and need to know whether a dialog is
 * open above them. Every layer registers while it is open; the top one owns
 * Escape, and layers behind it stand down. Dialog shells register too so
 * surfaces like the reader's drawers do not close under an open modal.
 */
@Injectable({ providedIn: 'root' })
export class ModalStack {
  private readonly layers: object[] = [];

  /** Puts the layer on top. Returns the call that takes it off again. */
  register(layer: object): () => void {
    this.unregister(layer);
    this.layers.push(layer);
    return () => this.unregister(layer);
  }

  unregister(layer: object): void {
    const index = this.layers.indexOf(layer);
    if (index >= 0) this.layers.splice(index, 1);
  }

  isTop(layer: object): boolean {
    return this.layers.length > 0 && this.layers[this.layers.length - 1] === layer;
  }

  /** True while any layer is open: surfaces behind them should not claim Escape. */
  hasOpen(): boolean {
    return this.layers.length > 0;
  }

  /**
   * The shared Escape rule. Returns true when `layer` should close for this
   * event, after claiming it. A key a focused control already used
   * (`defaultPrevented`, e.g. a dropdown closing its list) closes nothing.
   */
  claimEscape(layer: object, event: Event): boolean {
    if (event.defaultPrevented || !this.isTop(layer)) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
}
