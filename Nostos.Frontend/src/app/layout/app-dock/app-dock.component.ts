import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  Router,
  RouterLink,
  RouterLinkActive,
  type UrlTree,
} from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  NavigationHistoryService,
  isBooksUrl,
  isLibraryUrl,
} from '../../core/services/navigation-history.service';
import { FeedbackLinkService } from '../../core/services/feedback-link.service';
import { LibraryFilterService } from '../../library/library-filter.service';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { isPhoneViewport } from '../../ui/breakpoints';
import { NOSTOS_MENU } from '../../ui/menu/menu.component';
import { CommandPaletteService } from '../../ui/command-palette/command-palette.service';
import { AssistantLauncherService } from '../../ui/assistant/assistant-launcher.service';
import { DeploymentCapabilitiesService } from '../../core/services/deployment-capabilities.service';
import { CloudEntryService } from '../../core/services/cloud-entry.service';
import { CloudAuthService } from '../../core/services/cloud-auth.service';
import { CloudAccountPlanService } from '../../core/services/cloud-account-plan.service';
import { AccountAvatarComponent } from './account-avatar.component';
import { AccountMenuHeaderComponent } from './account-menu-header.component';

/** The phone rail's breakpoint, matching the dock's own stylesheet. */
const isNarrowViewport = isPhoneViewport;

@Component({
  standalone: true,
  selector: 'app-app-dock',
  imports: [
    RouterLink,
    RouterLinkActive,
    NostosIconComponent,
    AccountAvatarComponent,
    AccountMenuHeaderComponent,
    ...NOSTOS_MENU,
  ],
  template: `
    <nav class="app-dock-container" aria-label="Main navigation">
      <div class="dock-bar" #dockBar [class.has-pending]="pendingDestination() !== null">
        <span class="dock-pill" aria-hidden="true"></span>
        <a
          [routerLink]="getLink('/books')"
          (click)="handleDockClick('/books', $event)"
          [class.active]="booksActive()"
          [attr.aria-current]="booksActive() ? 'page' : null"
          [class.pending]="pendingDestination() === '/books'"
          class="dock-item"
          title="Books"
        >
          <span class="dock-icon">
            <nostos-icon
              name="books"
              [size]="20"
              [weight]="isSelected('/books', booksActive()) ? 'fill' : 'regular'"
            ></nostos-icon>
          </span>
          <span class="label">Books</span>
        </a>

        <a
          [routerLink]="getLink('/brain')"
          (click)="handleDockClick('/brain', $event)"
          routerLinkActive="active"
          #brainRla="routerLinkActive"
          [class.pending]="pendingDestination() === '/brain'"
          class="dock-item"
          title="Brain"
        >
          <span class="dock-icon">
            <nostos-icon
              name="brain"
              [size]="20"
              [weight]="isSelected('/brain', brainRla.isActive) ? 'fill' : 'regular'"
            ></nostos-icon>
          </span>
          <span class="label">Brain</span>
        </a>

        @if (isNarrow() && launcher.available()) {
          <!-- On the phone rail Ask Nostos takes the centre slot, between the
               destinations, so it is one thumb-reach from either side. -->
          <button
            type="button"
            class="dock-item dock-item-ask"
            data-assistant-launcher
            data-testid="assistant-trigger"
            (click)="launcher.toggle()"
            aria-haspopup="dialog"
            [attr.aria-expanded]="launcher.isOpen()"
            title="Ask Nostos"
          >
            <span class="dock-icon dock-ask-tile">
              <nostos-icon name="sparkle" [size]="20" weight="fill"></nostos-icon>
            </span>
            <span class="label">Ask</span>
          </button>
        }

        <a
          [routerLink]="getLink('/studio')"
          (click)="handleDockClick('/studio', $event)"
          routerLinkActive="active"
          #studioRla="routerLinkActive"
          [class.pending]="pendingDestination() === '/studio'"
          class="dock-item"
          title="Studio"
        >
          <span class="dock-icon">
            <nostos-icon
              name="pen-nib"
              [size]="20"
              [weight]="isSelected('/studio', studioRla.isActive) ? 'fill' : 'regular'"
            ></nostos-icon>
          </span>
          <span class="label">Studio</span>
        </a>

        @if (isNarrow() && isCloud()) {
          <!-- On Cloud the fifth slot is the account: You, with the avatar as
               its icon. The same account menu opens as a bottom sheet at this
               width, with Search everything first (it was More's job). -->
          <button
            type="button"
            class="dock-item dock-item-account"
            [class.dock-item-open]="accountOpen()"
            [nostosMenuTriggerFor]="accountMenu"
            (menuOpened)="onAccountMenuOpened()"
            (menuClosed)="accountOpen.set(false)"
            (pointerenter)="prefetchAccountPlan()"
            (pointerdown)="prefetchAccountPlan()"
            (focus)="prefetchAccountPlan()"
            [attr.aria-label]="accountLabel()"
            [title]="accountTitle()"
            data-testid="dock-account"
          >
            <span class="dock-icon">
              <app-account-avatar [account]="account()" [size]="24"></app-account-avatar>
            </span>
            <span class="label" aria-hidden="true">You</span>
          </button>
        } @else if (isNarrow()) {
          <!-- One More on every SelfHosted phone: the menu holds Search
               everything and Settings. It opens as a bottom sheet at this width
               (nostos-menu). -->
          <button
            type="button"
            class="dock-item"
            [class.dock-item-open]="moreOpen()"
            [nostosMenuTriggerFor]="more"
            (menuOpened)="moreOpen.set(true)"
            (menuClosed)="moreOpen.set(false)"
            title="More"
            data-testid="dock-more"
          >
            <span class="dock-icon">
              <nostos-icon name="dots-three" [size]="20"></nostos-icon>
            </span>
            <span class="label">More</span>
          </button>
          <ng-template #more>
            <nostos-menu aria-label="More" data-testid="utility-sheet">
              @if (feedbackUrl(); as feedbackHref) {
                <a
                  nostosMenuItem
                  icon="paper-plane-tilt"
                  [href]="feedbackHref"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="utility-sheet-feedback"
                  >Send feedback</a
                >
              }
              <button
                nostosMenuItem
                icon="binoculars"
                data-testid="utility-sheet-search"
                (triggered)="palette.open()"
              >
                Search everything
              </button>
              <button
                nostosMenuItem
                icon="gear-six"
                data-testid="utility-sheet-settings"
                (triggered)="router.navigateByUrl('/settings')"
              >
                Settings
              </button>
            </nostos-menu>
          </ng-template>
        } @else {
          @if (launcher.available()) {
            <span class="dock-divider" aria-hidden="true"></span>
            <!-- Looks like a field because it is the way into one: pressing it
                 grows the Ask Nostos panel up out of the dock. -->
            <button
              type="button"
              class="dock-ask"
              data-assistant-launcher
              data-testid="assistant-trigger"
              (click)="launcher.toggle()"
              aria-haspopup="dialog"
              [attr.aria-expanded]="launcher.isOpen()"
              aria-label="Ask Nostos"
            >
              <nostos-icon
                class="dock-ask-glyph"
                name="sparkle"
                [size]="16"
                [weight]="launcher.isOpen() ? 'fill' : 'regular'"
              ></nostos-icon>
              <span class="dock-ask-label">Ask Nostos<span class="dock-ask-ellipsis">…</span></span>
              <kbd class="dock-ask-key" aria-hidden="true">{{ launcher.shortcutLabel }}</kbd>
            </button>
          }
          <!-- Feedback and Settings are utilities, not destinations: one hairline
               sets them apart, and they are icon-only so the dock reads
               Books / Brain / Studio first. The label stays in the DOM as the
               accessible name and the tooltip carries it for the pointer. -->
          <span class="dock-divider" aria-hidden="true"></span>
          @if (isCloud()) {
            <!-- On Cloud one avatar replaces Feedback and Settings: both move
                 into the account menu with Sign out. -->
            <button
              type="button"
              class="dock-item dock-item-utility dock-item-account"
              [class.dock-item-open]="accountOpen()"
              [nostosMenuTriggerFor]="accountMenu"
              (menuOpened)="onAccountMenuOpened()"
              (menuClosed)="accountOpen.set(false)"
              (pointerenter)="prefetchAccountPlan()"
              (pointerdown)="prefetchAccountPlan()"
              (focus)="prefetchAccountPlan()"
              [attr.aria-label]="accountLabel()"
              [title]="accountTitle()"
              data-testid="dock-account"
            >
              <span class="dock-icon">
                <app-account-avatar [account]="account()" [size]="28"></app-account-avatar>
              </span>
            </button>
          } @else {
          @if (feedbackUrl(); as feedbackHref) {
            <a
              class="dock-item dock-item-utility"
              [href]="feedbackHref"
              target="_blank"
              rel="noopener noreferrer"
              title="Send feedback (opens in a new tab)"
              aria-label="Send feedback (opens in a new tab)"
              data-testid="dock-feedback"
            >
              <span class="dock-icon">
                <nostos-icon name="paper-plane-tilt" [size]="20"></nostos-icon>
              </span>
              <span class="label">Send feedback (opens in a new tab)</span>
            </a>
          }
          <a
            routerLink="/settings"
            (click)="handleDockClick('/settings', $event)"
            routerLinkActive="active"
            #settingsRla="routerLinkActive"
            [class.pending]="pendingDestination() === '/settings'"
            class="dock-item dock-item-utility"
            title="Settings"
          >
            <span class="dock-icon">
              <nostos-icon
                name="gear-six"
                [size]="20"
                [weight]="isSelected('/settings', settingsRla.isActive) ? 'fill' : 'regular'"
              ></nostos-icon>
            </span>
            <span class="label">Settings</span>
          </a>
          }
        }
      </div>
    </nav>

    <ng-template #accountMenu>
      <nostos-menu aria-label="Account" class="account-menu" data-testid="account-menu">
        <app-account-menu-header [account]="account()" [planName]="planName()"></app-account-menu-header>
        <hr nostosMenuSeparator />
        @if (isNarrow()) {
          <button
            nostosMenuItem
            icon="binoculars"
            data-testid="account-menu-search"
            (triggered)="palette.open()"
          >
            Search everything
          </button>
        }
        <button
          nostosMenuItem
          icon="gear-six"
          data-testid="account-menu-settings"
          (triggered)="router.navigateByUrl('/settings')"
        >
          Settings
        </button>
        @if (accountManagementUrl(); as accountHref) {
          <a
            nostosMenuItem
            icon="credit-card"
            trailingIcon="arrow-up-right"
            [href]="accountHref"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="account-menu-billing"
            >Account &amp; billing</a
          >
        }
        @if (feedbackUrl(); as feedbackHref) {
          <a
            nostosMenuItem
            icon="paper-plane-tilt"
            trailingIcon="arrow-up-right"
            [href]="feedbackHref"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="account-menu-feedback"
            >Send feedback</a
          >
        }
        <hr nostosMenuSeparator />
        <button
          nostosMenuItem
          icon="sign-out"
          data-testid="account-menu-sign-out"
          (triggered)="signOut()"
        >
          Sign out
        </button>
      </nostos-menu>
    </ng-template>
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
  styles: [
    `
      :host {
        position: fixed;
        bottom: var(--dock-float-bottom);
        left: var(--dock-anchor-x, 50%);
        z-index: var(--layer-navigation);
        width: auto;
        padding: 0;
        transform: translateX(-50%);
        transition: left var(--motion-slow) var(--ease-standard);
      }

      .app-dock-container {
        width: max-content;
        /* The --dock-* tokens: on light the dock floats on a layered cast; on dark
           a lifted obsidian glass capsule separates cleanly over dense covers.
           NOTE: no backticks in this file - these styles live in a template
           literal, and a backtick terminates it. */
        border: 1px solid var(--dock-border);
        border-radius: var(--radius-dock);
        overflow: clip;
        background: color-mix(in srgb, var(--dock-surface) 90%, transparent);
        -webkit-backdrop-filter: blur(20px) saturate(1.3);
        backdrop-filter: blur(20px) saturate(1.3);
        box-shadow: var(--dock-shadow);
      }

      .dock-bar {
        position: relative;
        display: flex;
        align-items: center;
        gap: 3px;
        /* The bar's total height is the token the Ask Nostos panel opens above,
           so the two can never drift. The 1px borders are outside it. */
        box-sizing: border-box;
        height: calc(var(--dock-bar-h) - 2px);
        padding: 0 5px;
      }

      /* The selected item's pill. It is one element that slides between items
         (positioned by movePill), so a route change reads as motion rather than
         two unrelated repaints. */
      .dock-pill {
        position: absolute;
        top: 4px;
        bottom: 4px;
        left: 0;
        z-index: 0;
        width: 0;
        border-radius: calc(var(--radius-dock) - 5px);
        background: var(--dock-pill);
        box-shadow:
          inset 0 0 0 1px color-mix(in srgb, var(--dock-border) 55%, transparent),
          var(--control-thumb-highlight);
        opacity: 0;
        pointer-events: none;
        transition:
          transform var(--motion-base) var(--ease-spring),
          width var(--motion-base) var(--ease-spring),
          opacity var(--motion-fast) ease;
      }

      .dock-item {
        position: relative;
        z-index: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        height: 40px;
        padding: 0 14px 0 12px;
        border: 0;
        /* Links and the native buttons must paint exactly the same at rest.
           In particular, a button's default ButtonFace is not a dock state. */
        -webkit-appearance: none;
        appearance: none;
        background: transparent;
        /* Concentric with the container: the item sits 5px inside the box edge
           (4px bar inset + 1px border), so the inner corner is the outer one
           minus that gap. */
        border-radius: calc(var(--radius-dock) - 5px);
        color: var(--color-text-muted);
        cursor: pointer;
        font-family: var(--font-ui);
        font-size: inherit;
        line-height: inherit;
        text-decoration: none;
        white-space: nowrap;
        transition:
          background-color var(--motion-fast) ease,
          color var(--motion-fast) ease,
          transform var(--motion-fast) var(--ease-out);
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
      }

      .dock-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }

      /* Touch browsers may retain :hover after a tap. More is not a route
         and therefore must not look selected after its sheet closes. */
      @media (hover: hover) {
        .dock-item:hover {
          background: var(--dock-hover);
          color: var(--color-text-main);
        }
      }

      .dock-item:active {
        transform: scale(0.96);
      }

      .dock-item:focus-visible,
      .dock-ask:focus-visible {
        /* Width comes from the shared token like every other ring in the app. The
           COLOUR stays local and deliberately so: an accent-coloured ring
           distinguishes "this dock item" from the neutral slate used everywhere
           else. That is a role difference, not drift. */
        outline: var(--focus-ring-width) solid var(--color-accent);
        outline-offset: -2px;
      }

      /* The selected item: the sliding pill paints behind it, so the item itself
         stays transparent and only its ink changes. RouterLinkActive cannot
         update until navigation commits; a pending item carries the user's
         intent during that gap, and while one exists it outranks the outgoing
         active item. */
      .dock-item.pending,
      .dock-bar:not(.has-pending) .dock-item.active {
        background: transparent;
        color: var(--dock-item-active-ink);
      }

      /* The narrow-viewport More sheet's trigger while it is open. Deliberately
         not the active class: that one also owns the sliding route pill. */
      .dock-item-open {
        background: var(--dock-hover);
        color: var(--dock-item-active-ink);
      }

      /* The account trigger: the avatar is the whole icon. While its menu is
         open a ring in the brand accent says which control owns it. */
      .dock-item-account app-account-avatar {
        transition: box-shadow var(--motion-fast) ease;
      }

      .dock-item-account.dock-item-open app-account-avatar,
      .dock-item-account[aria-expanded='true'] app-account-avatar {
        box-shadow:
          0 0 0 2px var(--dock-surface),
          0 0 0 3.5px var(--color-brand-accent);
      }

      .label {
        font-size: 0.8125rem;
        font-weight: 550;
        letter-spacing: 0.005em;
        line-height: 1;
      }

      .dock-item.pending .label,
      .dock-bar:not(.has-pending) .dock-item.active .label {
        font-weight: 620;
      }

      .dock-divider {
        align-self: center;
        flex: none;
        width: 1px;
        height: 20px;
        margin: 0 5px;
        background: color-mix(in srgb, var(--dock-border) 72%, transparent);
      }

      /* Utilities are square, icon-only buttons; the label is kept as the
         accessible name. */
      .dock-item-utility {
        width: 40px;
        padding: 0;
      }

      .dock-item-utility .label {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }

      /* The Ask Nostos launcher: an inset field inside the bar. */
      .dock-ask {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 8px;
        width: 236px;
        height: 36px;
        box-sizing: border-box;
        margin: 0 1px;
        padding: 0 7px 0 11px;
        border: 1px solid color-mix(in srgb, var(--dock-border) 82%, transparent);
        -webkit-appearance: none;
        appearance: none;
        border-radius: calc(var(--radius-dock) - 6px);
        background: var(--dock-field);
        box-shadow: inset 0 1px 2px color-mix(in srgb, var(--color-text-main) 4%, transparent);
        color: var(--color-text-muted);
        cursor: text;
        font-family: var(--font-ui);
        font-size: 0.8125rem;
        font-weight: 500;
        line-height: 1;
        text-align: left;
        white-space: nowrap;
        transition:
          border-color var(--motion-fast) ease,
          color var(--motion-fast) ease,
          background-color var(--motion-fast) ease,
          box-shadow var(--motion-fast) ease;
        touch-action: manipulation;
      }

      .dock-ask-glyph {
        flex: none;
        color: var(--color-brand-accent);
      }

      .dock-ask-label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .dock-ask-key {
        flex: none;
        padding: 3px 6px;
        border: 1px solid color-mix(in srgb, var(--dock-border) 90%, transparent);
        border-radius: 5px;
        background: var(--dock-surface);
        box-shadow: 0 1px 0 color-mix(in srgb, var(--dock-border) 85%, transparent);
        color: var(--color-text-muted);
        font-family: inherit;
        font-size: 0.65rem;
        font-weight: 600;
        letter-spacing: 0.02em;
        line-height: 1.1;
      }

      @media (hover: hover) {
        .dock-ask:hover {
          border-color: var(--control-border-hover);
          background: color-mix(in srgb, var(--dock-field) 55%, var(--dock-surface));
          color: var(--color-text-main);
        }
      }

      .dock-ask[aria-expanded='true'] {
        border-color: var(--color-brand-accent);
        background: color-mix(in srgb, var(--color-brand-accent) 8%, var(--dock-surface));
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-brand-accent) 20%, transparent);
        color: var(--color-text-main);
      }

      /* Mid widths (tablets, split windows): the dock gives its width back.
         Unselected destinations go icon-only (the tooltip still names them), the
         selected one keeps its label, and the Ask field becomes a short pill. */
      @media (max-width: 1199px) and (min-width: 769px) {
        .dock-item:not(.dock-item-utility) {
          min-width: 40px;
          padding: 0 12px;
        }

        .dock-bar.has-pending .dock-item:not(.pending) .label,
        .dock-bar:not(.has-pending) .dock-item:not(.active) .label {
          display: none;
        }

        .dock-ask {
          width: auto;
          padding: 0 13px 0 11px;
        }

        .dock-ask-ellipsis,
        .dock-ask-key {
          display: none;
        }
      }

      @media (max-width: 768px) {
        :host {
          right: 0;
          bottom: 0;
          left: 0;
          width: 100%;
          transform: none;
          transition: none;
        }

        .app-dock-container {
          /* The desktop dock is a floating pill sized to its content
             (width: max-content). On phones the dock is a full-bleed rail, so
             the container must stretch, otherwise it collapses to a narrow
             left-aligned pill with sub-44px tap targets. */
          width: 100%;
          max-width: none;
          border-top: 1px solid color-mix(in srgb, var(--dock-border) 82%, transparent);
          border-right: 0;
          border-bottom: 0;
          border-left: 0;
          border-radius: 0;
          background: color-mix(in srgb, var(--dock-surface) 92%, transparent);
          -webkit-backdrop-filter: blur(20px) saturate(1.3);
          backdrop-filter: blur(20px) saturate(1.3);
          /* The phone dock is a full-bleed rail, so its cast points UP. */
          box-shadow: var(--dock-shadow-rail);
          /* The rail's TOTAL height is the token the shell reserves for it, and it
             is set here rather than on the inner bar because this element owns the
             remaining 1px border. The inset is part of the height on a notched
             phone, matching the shell's reserve. */
          box-sizing: border-box;
          height: calc(var(--dock-rail-h) + env(safe-area-inset-bottom, 0px));
        }

        .dock-bar {
          width: 100%;
          justify-content: space-around;
          gap: 0;
          box-sizing: border-box;
          height: 100%;
          padding: 2px 6px env(safe-area-inset-bottom, 0px);
        }

        /* On the rail the selected marker is a pill around the icon, not a
           slab behind the whole item: five items share 390px, so a slab
           would touch its neighbours. */
        .dock-pill {
          display: none;
        }

        .dock-item {
          min-width: 0;
          height: 100%;
          min-height: 44px;
          flex: 1;
          flex-direction: column;
          gap: 3px;
          padding: 0;
          border-radius: 0;
        }

        .dock-icon {
          width: 52px;
          /* Six items at 320px give each item less than 52px: shrink the icon
             pill with its item instead of overlapping its neighbours. */
          max-width: 100%;
          min-width: 0;
          height: 28px;
          border-radius: 999px;
          transition:
            background-color var(--motion-base) var(--ease-out),
            box-shadow var(--motion-base) var(--ease-out),
            color var(--motion-fast) ease,
            transform var(--motion-fast) var(--ease-out);
        }

        .dock-item.pending .dock-icon,
        .dock-bar:not(.has-pending) .dock-item.active .dock-icon,
        .dock-item-open .dock-icon {
          background: var(--dock-pill);
          box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dock-border) 55%, transparent);
        }

        .dock-item-open {
          background: transparent;
        }

        /* The hover wash belongs to the pill on touch, not the whole column. */
        .dock-item:hover {
          background: transparent;
        }

        .dock-item:active {
          transform: none;
        }

        .dock-item:active .dock-icon {
          transform: scale(0.94);
        }

        .label {
          /* 0.7rem is the floor: below ~11px the labels stop being readable at
             arm's length (mobile-dock.spec). */
          max-width: 100%;
          overflow: hidden;
          font-size: 0.7rem;
          font-weight: 500;
          letter-spacing: 0.01em;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .dock-item.pending .label,
        .dock-bar:not(.has-pending) .dock-item.active .label {
          font-weight: 650;
        }

        /* Ask Nostos is an action, not a place: a brand-accent tinted pill matching
           the selected pill geometry so it stands apart cleanly without overpowering
           the rest of the rail, filling solid while the assistant sheet is open. */
        .dock-ask-tile {
          background: color-mix(in srgb, var(--color-brand-accent) 14%, transparent);
          color: var(--color-brand-accent);
          box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-brand-accent) 26%, transparent);
        }

        .dock-item-ask {
          color: var(--color-brand-accent);
        }

        .dock-item-ask .label {
          font-weight: 620;
        }

        .dock-item-ask[aria-expanded='true'] .dock-ask-tile {
          background: var(--color-brand-accent-fill);
          color: #fff;
          box-shadow:
            0 2px 8px color-mix(in srgb, var(--color-brand-accent-fill) 32%, transparent),
            var(--control-thumb-highlight);
        }
      }

      @media (forced-colors: active) {
        .app-dock-container {
          border-color: CanvasText;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        :host,
        .dock-item,
        .dock-icon,
        .dock-ask,
        .dock-pill {
          transition: none;
        }
      }
    `,
  ],
})
export class AppDockComponent {
  private historyService = inject(NavigationHistoryService);
  readonly router = inject(Router);
  private filters = inject(LibraryFilterService);
  private dockBar = viewChild<ElementRef<HTMLElement>>('dockBar');

  readonly palette = inject(CommandPaletteService);
  /** Whether the More menu is open: the trigger reads as pressed. */
  readonly moreOpen = signal(false);
  readonly feedbackUrl = inject(FeedbackLinkService).url;
  readonly isCloud = inject(DeploymentCapabilitiesService).isCloud;
  readonly accountManagementUrl = inject(DeploymentCapabilitiesService).accountManagementUrl;
  private readonly cloudEntry = inject(CloudEntryService);
  private readonly cloudAuth = inject(CloudAuthService);
  /** The signed-in Cloud account, for the avatar and the menu header. */
  readonly account = this.cloudEntry.account;
  private readonly accountPlan = inject(CloudAccountPlanService);
  /**
   * The account's plan for the header chip: the subscription's plan once the
   * account summary answers, else the offer onboarding named; null hides it.
   */
  readonly planName = computed(() => this.accountPlan.planName() ?? this.cloudEntry.planName());
  /** Whether the Cloud account menu is open: the avatar shows a ring. */
  readonly accountOpen = signal(false);
  readonly accountLabel = computed(() => {
    const name = this.account()?.displayName?.trim();
    return name ? `Account: ${name}` : 'Account';
  });
  readonly accountTitle = computed(() => {
    const account = this.account();
    return account?.displayName?.trim() || account?.email || 'Account';
  });
  readonly launcher = inject(AssistantLauncherService);

  /** Destination chosen by the pointer but not yet committed by the router. */
  readonly pendingDestination = signal<string | null>(null);

  /** Current router URL so the unified Books slot tracks both /home and /library*. */
  readonly currentUrl = signal(this.router.url);
  readonly booksActive = computed(() => isBooksUrl(this.currentUrl()));

  /** The dock's own breakpoint, because the two branches render different DOM. */
  readonly isNarrow = signal(isNarrowViewport());

  constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.currentUrl.set(event.urlAfterRedirects);
        this.pendingDestination.set(null);
        this.movePill();
      } else if (event instanceof NavigationCancel || event instanceof NavigationError) {
        this.pendingDestination.set(null);
        this.movePill();
      }
    });
    // While the dock is on screen it carries the Ask Nostos launcher, so the
    // assistant's own floating capsule stands down.
    const detachLauncher = this.launcher.attachDock(
      inject<ElementRef<HTMLElement>>(ElementRef).nativeElement,
    );
    let resizeObserver: ResizeObserver | null = null;
    inject(DestroyRef).onDestroy(() => {
      detachLauncher();
      resizeObserver?.disconnect();
    });

    afterNextRender(() => {
      this.movePill();
      // The bar's contents change width without a route change: the Ask
      // launcher and Feedback appear once their answers arrive, and the
      // webfont settles after first paint. Re-measure whenever the bar does.
      const bar = this.dockBar()?.nativeElement;
      if (bar && typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => this.movePill());
        resizeObserver.observe(bar);
      }
    });
  }

  /** The item that reads as selected: the pending one, else the active route. */
  isSelected(prefix: string, routeActive: boolean): boolean {
    const pending = this.pendingDestination();
    return pending !== null ? pending === prefix : routeActive;
  }

  @HostListener('window:resize')
  onResize(): void {
    const narrow = isNarrowViewport();
    // Crossing the breakpoint swaps the trigger elements, and the CDK closes
    // their menus with them.
    if (narrow !== this.isNarrow()) this.accountOpen.set(false);
    this.isNarrow.set(narrow);
    if (!narrow) this.moreOpen.set(false);
    this.movePill();
  }

  private movePill(): void {
    // routerLinkActive settles on the next frame; measure after that so the
    // pill never chases a stale item.
    requestAnimationFrame(() => {
      const bar = this.dockBar()?.nativeElement;
      const pill = bar?.querySelector<HTMLElement>('.dock-pill');
      if (!bar || !pill) return;
      const active =
        bar.querySelector<HTMLElement>('.dock-item.pending') ??
        bar.querySelector<HTMLElement>('.dock-item.active');
      if (!active) {
        pill.style.opacity = '0';
        return;
      }
      const barRect = bar.getBoundingClientRect();
      const itemRect = active.getBoundingClientRect();
      pill.style.opacity = '1';
      pill.style.width = `${itemRect.width}px`;
      pill.style.transform = `translateX(${itemRect.left - barRect.left}px)`;
    });
  }

  onAccountMenuOpened(): void {
    this.accountOpen.set(true);
    this.accountPlan.load();
  }

  /**
   * Asks for the plan as the pointer or focus reaches the avatar, so the chip
   * is usually there when the menu opens. Read on open, it arrived while the
   * menu was still animating in and the menu grew under the pointer.
   */
  prefetchAccountPlan(): void {
    this.accountPlan.load();
  }

  /** Exactly what Settings → Account → Sign out does: clear the kept books, then leave through the BFF. */
  signOut(): void {
    void this.cloudAuth.logout();
  }

  getLink(prefix: string): UrlTree {
    // History stores the complete URL so Brain can restore evidence deep-links
    // such as /brain/topics/<id> or /brain/map?focus=<id>. RouterLink interprets a plain string
    // as navigation commands, so parse the remembered URL first to preserve its
    // path, query params and fragment as URL structure.
    return this.router.parseUrl(this.historyService.getLastUrl(prefix));
  }

  handleDockClick(prefix: string, event: Event) {
    if (prefix === '/books' && isBooksUrl(this.router.url)) {
      event.preventDefault();
      this.pendingDestination.set(null);
      // Re-clicking Books while in the Library clears filters and returns to Home.
      if (isLibraryUrl(this.router.url)) {
        this.filters.clearAll();
        void this.router.navigateByUrl('/home');
      }
      return;
    }

    if (this.router.url.startsWith(prefix)) {
      event.preventDefault();
      this.pendingDestination.set(null);
      return;
    }

    // A click event runs before RouterLink starts navigation. Paint the intended
    // destination now; RouterLinkActive becomes authoritative on completion.
    this.pendingDestination.set(prefix);
    this.movePill();
  }
}
