/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { CompanionKind } from '../../core/dtos/carrel.dtos';
import { NostosIconComponent } from '../icon/nostos-icon.component';

/**
 * Official rounded-square brand tile for Nostos companions (Carrel terracotta
 * mark, Ruelle bookcloth indigo mark), or the phone glyph for a paired phone.
 * The tiles follow the same 1024×1024 rx=205 family geometry as
 * `nostos-brand-lockup`.
 */
@Component({
  selector: 'app-companion-mark',
  standalone: true,
  imports: [NostosIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (companion() === 'mobile') {
      <nostos-icon name="device-mobile" [size]="size()" [label]="ariaLabel()" />
    } @else if (companion() === 'ruelle') {
      <svg
        class="mark"
        [attr.width]="size()"
        [attr.height]="size()"
        viewBox="0 0 1024 1024"
        role="img"
        [attr.aria-label]="ariaLabel()"
        focusable="false"
      >
        <rect width="1024" height="1024" rx="205" fill="#24394E" />
        <path
          d="M 290 764 L 290 510 A 232 234 0 0 1 716 381 L 587 448 A 106 108 0 0 0 394 510 L 394 764 Z"
          fill="#FFFFFF"
        />
        <circle cx="646" cy="676" r="88" fill="#E5A93B" />
      </svg>
    } @else {
      <svg
        class="mark"
        [attr.width]="size()"
        [attr.height]="size()"
        viewBox="0 0 1024 1024"
        role="img"
        [attr.aria-label]="ariaLabel()"
        focusable="false"
      >
        <rect width="1024" height="1024" rx="205" fill="#7D3B25" />
        <path
          d="M 687.38 456 A 240 240 0 1 0 687.38 576 L 594.17 576 A 142 142 0 1 1 625.21 456 Z"
          fill="#FFFFFF"
        />
        <rect x="745" y="276" width="66" height="480" fill="#E5A93B" />
      </svg>
    }
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        flex: none;
        line-height: 0;
      }

      .mark {
        display: block;
      }
    `,
  ],
})
export class CompanionMarkComponent {
  readonly companion = input.required<CompanionKind>();
  readonly size = input<number>(32);

  protected readonly ariaLabel = computed(() =>
    this.companion() === 'ruelle'
      ? 'Ruelle'
      : this.companion() === 'mobile'
        ? 'Phone'
        : 'Carrel',
  );
}
