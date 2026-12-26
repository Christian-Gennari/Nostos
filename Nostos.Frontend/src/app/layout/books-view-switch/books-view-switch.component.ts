/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';

export type BooksView = 'home' | 'library';

/**
 * In-page segmented navigation between Home (the reading desk) and Library
 * (the full collection) inside the unified Books room.
 *
 * Uses real links (`<a>` + `aria-current="page"`) rather than `role="tablist"`
 * because Home and Library are distinct routes, while painting the exact same
 * track and raised-thumb recipe as `nostos-segmented` and `nostos-view-toggle`.
 */
@Component({
  selector: 'app-books-view-switch',
  standalone: true,
  imports: [RouterLink, NostosIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="books-switch" aria-label="Books views">
      <a
        class="books-switch__opt"
        routerLink="/home"
        [attr.aria-current]="active() === 'home' ? 'page' : null"
      >
        <nostos-icon
          name="house"
          [size]="14"
          [weight]="active() === 'home' ? 'fill' : 'regular'"
          aria-hidden="true"
        />
        <span>Home</span>
      </a>
      <a
        class="books-switch__opt"
        routerLink="/library"
        [attr.aria-current]="active() === 'library' ? 'page' : null"
      >
        <nostos-icon
          name="books"
          [size]="14"
          [weight]="active() === 'library' ? 'fill' : 'regular'"
          aria-hidden="true"
        />
        <span>Library</span>
      </a>
    </nav>
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        flex: none;
      }

      .books-switch {
        box-sizing: border-box;
        display: inline-flex;
        align-items: stretch;
        gap: 2px;
        padding: 3px;
        max-width: 100%;
        background: var(--bg-hover);
        border-radius: var(--radius-segment);
        box-shadow: inset 0 0 0 1px var(--border-color);
      }

      .books-switch__opt {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 28px;
        padding: 0 11px;
        border-radius: var(--radius-segment-option);
        background: transparent;
        color: var(--color-text-muted);
        font-family: var(--font-ui);
        font-size: var(--text-sm);
        font-weight: var(--fw-medium);
        line-height: 1.2;
        text-decoration: none;
        white-space: nowrap;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
        transition:
          color var(--motion-fast) var(--ease-plain),
          background-color var(--motion-fast) var(--ease-plain),
          box-shadow var(--motion-fast) var(--ease-plain);
      }

      @media (hover: hover) {
        .books-switch__opt:hover:not([aria-current='page']) {
          background: color-mix(in srgb, var(--color-text-main) 7%, transparent);
          color: var(--color-text-main);
        }
      }

      .books-switch__opt[aria-current='page'] {
        background: var(--control-active-fill);
        color: var(--control-active-ink);
        outline: 1px solid var(--border-color);
        outline-offset: -1px;
        box-shadow: var(--shadow-sm), var(--control-thumb-highlight);
        font-weight: var(--fw-semibold);
      }

      .books-switch__opt:focus-visible {
        outline: var(--focus-ring-width) solid var(--focus-ring);
        outline-offset: -2px;
      }

      /* Match nostos-segmented on touch: the track is the 44px rung. */
      @media (pointer: coarse), (hover: none), (max-width: 768px) {
        .books-switch__opt {
          min-height: calc(var(--control-h-touch) - 6px);
          padding: 0 13px;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .books-switch__opt {
          transition: none;
        }
      }
    `,
  ],
})
export class BooksViewSwitchComponent {
  readonly active = input.required<BooksView>();
}
