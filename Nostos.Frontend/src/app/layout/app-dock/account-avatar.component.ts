import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { CloudSessionAccount } from '../../core/dtos/cloud-auth.dtos';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';

/**
 * The initials an account shows in its avatar: the first letters of the first
 * and last word of the display name, else the first letter of the email, else
 * nothing (the caller then shows a generic person glyph).
 */
export function accountInitials(account: Pick<CloudSessionAccount, 'displayName' | 'email'> | null): string {
  if (!account) return '';
  const name = (account.displayName ?? '').trim();
  // A provider that has no name for the account may echo the email as the
  // display name; that is not a name to take two initials from.
  if (name && !name.includes('@')) {
    const words = name.split(/\s+/).filter((word) => /\p{L}|\p{N}/u.test(word));
    const first = firstLetter(words[0]);
    const last = words.length > 1 ? firstLetter(words[words.length - 1]) : '';
    if (first) return (first + last).toLocaleUpperCase();
  }
  return firstLetter(account.email ?? name).toLocaleUpperCase();
}

function firstLetter(word: string | undefined): string {
  if (!word) return '';
  const match = word.match(/\p{L}|\p{N}/u);
  return match ? match[0] : '';
}

/**
 * A round initials badge on the brand accent, for the Cloud account menu. It is
 * decoration: the button or header around it carries the accessible name.
 */
@Component({
  selector: 'app-account-avatar',
  standalone: true,
  imports: [NostosIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'aria-hidden': 'true',
    '[style.--avatar-size.px]': 'size()',
  },
  template: `
    @if (initials(); as text) {
      {{ text }}
    } @else {
      <nostos-icon name="user" [size]="size() * 0.55"></nostos-icon>
    }
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        flex: none;
        align-items: center;
        justify-content: center;
        width: var(--avatar-size);
        height: var(--avatar-size);
        border-radius: 50%;
        background: var(--color-brand-accent-fill);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 16%, transparent);
        color: #fff;
        font-family: var(--font-ui);
        font-size: calc(var(--avatar-size) * 0.39);
        font-weight: 650;
        letter-spacing: 0.03em;
        line-height: 1;
        user-select: none;
      }

      @media (forced-colors: active) {
        :host {
          border: 1px solid CanvasText;
        }
      }
    `,
  ],
})
export class AccountAvatarComponent {
  readonly account = input<Pick<CloudSessionAccount, 'displayName' | 'email'> | null>(null);
  readonly size = input(28);
  readonly initials = computed(() => accountInitials(this.account()));
}
