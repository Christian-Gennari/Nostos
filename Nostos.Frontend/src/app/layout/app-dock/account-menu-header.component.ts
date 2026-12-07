import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { CloudSessionAccount } from '../../core/dtos/cloud-auth.dtos';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { AccountAvatarComponent } from './account-avatar.component';

/**
 * The profile header at the top of the Cloud account menu: who is signed in,
 * and on which plan when that is known. It is not a menu item (`role="none"`),
 * so arrow keys move straight between the actions below it.
 */
@Component({
  selector: 'app-account-menu-header',
  standalone: true,
  imports: [AccountAvatarComponent, NostosIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'none', 'data-testid': 'account-menu-header' },
  template: `
    <app-account-avatar class="who-avatar" [account]="account()" [size]="38"></app-account-avatar>
    <span class="who-text">
      <span class="who-name" data-testid="account-menu-name">{{ displayName() }}</span>
      @if (account()?.email; as email) {
        @if (email !== displayName()) {
          <span class="who-email" data-testid="account-menu-email">{{ email }}</span>
        }
      }
      @if (planName(); as plan) {
        <span class="who-plan" data-testid="account-menu-plan">
          <nostos-icon name="seal-check" [size]="12"></nostos-icon>
          {{ plan }}
        </span>
      }
    </span>
  `,
  styles: [
    `
      :host {
        display: flex;
        align-items: center;
        gap: 11px;
        min-width: 240px;
        max-width: 320px;
        padding: 10px 10px 9px;
        box-sizing: border-box;
      }

      .who-text {
        display: flex;
        min-width: 0;
        flex-direction: column;
        align-items: flex-start;
        gap: 1px;
      }

      .who-name {
        max-width: 100%;
        overflow: hidden;
        color: var(--color-text-main);
        font-size: 0.9rem;
        font-weight: 650;
        line-height: 1.25;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .who-email {
        max-width: 100%;
        overflow: hidden;
        color: var(--color-text-muted);
        font-size: 0.78rem;
        line-height: 1.35;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .who-plan {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 22px;
        margin-top: 7px;
        padding: 0 8px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--color-brand-accent) 12%, transparent);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-brand-accent) 18%, transparent);
        color: var(--color-brand-accent);
        font-size: 0.69rem;
        font-weight: 620;
        line-height: 1;
        white-space: nowrap;
      }

      /* At phone width the menu is a bottom sheet with larger rows. */
      @media (max-width: 768px) {
        :host {
          max-width: none;
          padding: 6px 12px 12px;
        }

        .who-avatar {
          --avatar-size: 44px !important;
        }

        .who-name {
          font-size: 1rem;
        }

        .who-email {
          font-size: 0.84rem;
        }
      }

      @media (forced-colors: active) {
        .who-plan {
          border: 1px solid CanvasText;
        }
      }
    `,
  ],
})
export class AccountMenuHeaderComponent {
  readonly account = input<CloudSessionAccount | null>(null);
  readonly planName = input<string | null>(null);

  displayName(): string {
    const account = this.account();
    return account?.displayName?.trim() || account?.email || 'Your account';
  }
}
