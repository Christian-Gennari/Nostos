import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Subject, of } from 'rxjs';
import { signal } from '@angular/core';
import { vi } from 'vitest';

import { AppDockComponent } from './app-dock.component';
import { DeploymentCapabilitiesService } from '../../core/services/deployment-capabilities.service';
import { createDeploymentCapabilitiesServiceMock } from '../../core/services/deployment-capabilities.testing';
import { DeploymentCapabilities } from '../../core/dtos/deployment-capabilities.dtos';
import { AssistantLauncherService } from '../../ui/assistant/assistant-launcher.service';
import { AssistantService } from '../../ui/assistant/assistant.service';
import { AssistantStatusService } from '../../ui/assistant/assistant-status.service';
import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { NOSTOS_ICONS } from '../../ui/icon/nostos-icons';
import { CloudEntryService } from '../../core/services/cloud-entry.service';
import { CloudAuthService } from '../../core/services/cloud-auth.service';
import { HttpTestingController } from '@angular/common/http/testing';
import { CloudSessionAccount } from '../../core/dtos/cloud-auth.dtos';
import { accountInitials } from './account-avatar.component';
import { installTestMatchMedia } from '../../ui/breakpoints.testing';

@Component({ standalone: true, template: '' })
class BlankComponent {}

const cloudCapabilities: DeploymentCapabilities = {
  deploymentMode: 'Cloud',
  requiresAuthentication: true,
  canConfigureAiProvider: false,
  managedAi: true,
  managedVoiceTranscription: true,
  usesCloudStorage: true,
  supportsLocalBackupConfiguration: false,
  supportsPrivateNetworkAccess: false,
  supportsEreaderAccess: true,
  usageMeteringAvailable: true,
  accountManagementUrl: 'https://nostos.page/account',
  feedbackUrl: 'https://nostos.page/feedback?from=settings',
};

const selfHostedCapabilities: DeploymentCapabilities = {
  ...cloudCapabilities,
  deploymentMode: 'SelfHosted',
  requiresAuthentication: false,
  managedAi: false,
  usesCloudStorage: false,
  supportsLocalBackupConfiguration: true,
  supportsPrivateNetworkAccess: true,
  usageMeteringAvailable: false,
  accountManagementUrl: null,
  feedbackUrl: null,
};

describe('AppDockComponent', () => {
  let capabilities: DeploymentCapabilities;
  const account = signal<CloudSessionAccount | null>(null);
  const planName = signal<string | null>(null);
  const logout = vi.fn(() => Promise.resolve());
  let restoreMatchMedia: () => void;

  beforeEach(() => {
    restoreMatchMedia = installTestMatchMedia();
    capabilities = cloudCapabilities;
    account.set({ id: 'acct-1', displayName: 'Alex Morgan', email: 'alex@example.com' });
    planName.set('Reader plan');
    logout.mockClear();
    TestBed.configureTestingModule({
      providers: [
        { provide: CloudEntryService, useValue: { account, planName } },
        { provide: CloudAuthService, useValue: { logout } },
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: '**', component: BlankComponent }]),
        {
          provide: DeploymentCapabilitiesService,
          useValue: createDeploymentCapabilitiesServiceMock(() => of(capabilities)),
        },
      ],
    });
  });

  afterEach(() => {
    restoreMatchMedia();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    // A menu left open by a test lives in the overlay container, outside the fixture.
    document.querySelectorAll('.cdk-overlay-container').forEach((node) => (node.innerHTML = ''));
  });

  const byTestId = (id: string): HTMLElement | null =>
    document.querySelector(`[data-testid="${id}"]`);

  function render(width: number): ComponentFixture<AppDockComponent> {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    const fixture = TestBed.createComponent(AppDockComponent);
    fixture.detectChanges();
    return fixture;
  }

  it('puts Books first, then the other primary destinations in both layouts', () => {
    const labels = (fixture: ComponentFixture<AppDockComponent>) =>
      Array.from<Element>(
        fixture.nativeElement.querySelectorAll('.dock-item .label'),
      ).map((label) => label.textContent?.trim());

    const wide = labels(render(1280));
    expect(wide.slice(0, 3)).toEqual(['Books', 'Brain', 'Studio']);
    const narrow = labels(render(390));
    expect(narrow).toEqual(['Books', 'Brain', 'Studio', 'You']);
  });

  it('marks Books active on both /home and /library, and pops back to /home when re-clicked on /library', async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/home');
    const fixture = render(1280);
    await fixture.whenStable();
    fixture.detectChanges();

    const activeTitles = () =>
      Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.dock-item.active')).map(
        (item) => item.getAttribute('title'),
      );
    expect(activeTitles()).toEqual(['Books']);

    await router.navigateByUrl('/library');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(activeTitles()).toEqual(['Books']);

    const booksItem = fixture.nativeElement.querySelector(
      'a.dock-item[title="Books"]',
    ) as HTMLAnchorElement;
    booksItem.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.url).toBe('/home');
    expect(activeTitles()).toEqual(['Books']);
  });

  it('replaces Feedback and Settings with one account avatar on a wide Cloud shell', async () => {
    await TestBed.inject(Router).navigateByUrl('/library');
    const fixture = render(1280);
    const avatar = fixture.nativeElement.querySelector(
      '[data-testid="dock-account"]',
    ) as HTMLButtonElement;

    expect(avatar).toBeTruthy();
    expect(avatar.tagName).toBe('BUTTON');
    expect(avatar.textContent?.trim()).toBe('AM');
    expect(avatar.getAttribute('aria-label')).toBe('Account: Alex Morgan');
    expect(avatar.getAttribute('title')).toBe('Alex Morgan');
    expect(avatar.getAttribute('aria-haspopup')).toBe('menu');
    expect(avatar.getAttribute('aria-expanded')).toBe('false');
    expect(avatar.classList).toContain('dock-item-utility');

    // One utility, one hairline before it: no gear, no Feedback icon, no More.
    expect(fixture.nativeElement.querySelectorAll('.dock-item-utility').length).toBe(1);
    expect(fixture.nativeElement.querySelector('[data-testid="dock-feedback"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('a[href="/settings"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="dock-more"]')).toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.dock-divider').length).toBe(1);
  });

  it('opens the account menu with the profile, Settings, billing, feedback and Sign out', async () => {
    await TestBed.inject(Router).navigateByUrl('/library');
    const fixture = render(1280);
    const avatar = fixture.nativeElement.querySelector(
      '[data-testid="dock-account"]',
    ) as HTMLButtonElement;

    avatar.click();
    fixture.detectChanges();

    expect(avatar.getAttribute('aria-expanded')).toBe('true');
    expect(avatar.classList).toContain('dock-item-open');
    expect(byTestId('account-menu-name')?.textContent?.trim()).toBe('Alex Morgan');
    expect(byTestId('account-menu-email')?.textContent?.trim()).toBe('alex@example.com');
    expect(byTestId('account-menu-plan')?.textContent?.trim()).toBe('Reader plan');

    const items = Array.from(document.querySelectorAll('[data-testid="account-menu"] [role="menuitem"]'))
      .map((item) => item.textContent?.trim());
    expect(items).toEqual(['Settings', 'Account & billing', 'Send feedback', 'Sign out']);
    // Search everything stays in the palette shortcut on a wide shell.
    expect(byTestId('account-menu-search')).toBeNull();

    const billing = byTestId('account-menu-billing') as HTMLAnchorElement;
    expect(billing.href).toBe('https://nostos.page/account');
    expect(billing.target).toBe('_blank');
    expect(billing.rel).toBe('noopener noreferrer');
    const feedback = byTestId('account-menu-feedback') as HTMLAnchorElement;
    expect(feedback.href).toBe('https://nostos.page/feedback?from=library');
    expect(feedback.target).toBe('_blank');
  });

  it('reads the subscription plan once, when the account menu first opens', () => {
    planName.set(null);
    const fixture = render(1280);
    const http = TestBed.inject(HttpTestingController);
    const avatar = fixture.nativeElement.querySelector(
      '[data-testid="dock-account"]',
    ) as HTMLButtonElement;
    http.expectNone('/api/cloud/account');

    avatar.click();
    fixture.detectChanges();
    // The menu does not wait for the plan.
    expect(byTestId('account-menu-header')).toBeTruthy();
    expect(byTestId('account-menu-plan')).toBeNull();

    http.expectOne('/api/cloud/account').flush({ planName: 'Standard Monthly' });
    fixture.detectChanges();
    expect(byTestId('account-menu-plan')?.textContent?.trim()).toBe('Standard Monthly');

    avatar.click();
    fixture.detectChanges();
    avatar.click();
    fixture.detectChanges();
    http.expectNone('/api/cloud/account');
  });

  // Read on open, the plan arrived while the menu animated in and it grew.
  it('asks for the plan as the pointer reaches the avatar, before the menu opens', () => {
    planName.set(null);
    const fixture = render(1280);
    const http = TestBed.inject(HttpTestingController);
    const avatar = fixture.nativeElement.querySelector(
      '[data-testid="dock-account"]',
    ) as HTMLButtonElement;

    avatar.dispatchEvent(new Event('pointerenter'));
    http.expectOne('/api/cloud/account').flush({ planName: 'Standard Monthly' });

    avatar.click();
    fixture.detectChanges();
    expect(byTestId('account-menu-plan')?.textContent?.trim()).toBe('Standard Monthly');
    http.expectNone('/api/cloud/account');
  });

  it('signs out from the account menu through the same BFF logout as Settings', () => {
    const fixture = render(1280);
    (fixture.nativeElement.querySelector('[data-testid="dock-account"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    byTestId('account-menu-sign-out')!.click();
    fixture.detectChanges();

    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('opens Settings from the account menu', () => {
    const fixture = render(1280);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl');
    (fixture.nativeElement.querySelector('[data-testid="dock-account"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    byTestId('account-menu-settings')!.click();

    expect(navigate).toHaveBeenCalledWith('/settings');
  });

  it('hides Account & billing, Send feedback and the plan chip when they are unknown', () => {
    capabilities = { ...cloudCapabilities, accountManagementUrl: null, feedbackUrl: null };
    planName.set(null);
    const fixture = render(1280);
    (fixture.nativeElement.querySelector('[data-testid="dock-account"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(byTestId('account-menu-billing')).toBeNull();
    expect(byTestId('account-menu-feedback')).toBeNull();
    expect(byTestId('account-menu-plan')).toBeNull();
    const items = Array.from(document.querySelectorAll('[data-testid="account-menu"] [role="menuitem"]'))
      .map((item) => item.textContent?.trim());
    expect(items).toEqual(['Settings', 'Sign out']);
  });

  it('closes the account menu on Escape and returns focus to the avatar', () => {
    const fixture = render(1280);
    const avatar = fixture.nativeElement.querySelector(
      '[data-testid="dock-account"]',
    ) as HTMLButtonElement;
    avatar.focus();
    avatar.click();
    fixture.detectChanges();
    expect(document.querySelector('[data-testid="account-menu"]')).toBeTruthy();

    document
      .querySelector('[data-testid="account-menu"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    fixture.detectChanges();

    expect(document.querySelector('[data-testid="account-menu"]')).toBeNull();
    expect(avatar.classList).not.toContain('dock-item-open');
    expect(document.activeElement).toBe(avatar);
  });

  it('keeps the SelfHosted wide shell on the gear and Feedback, with no avatar', () => {
    capabilities = { ...selfHostedCapabilities, feedbackUrl: 'https://example.org/feedback' };
    const fixture = render(1280);

    expect(fixture.nativeElement.querySelector('[data-testid="dock-account"]')).toBeNull();
    const utilities = fixture.nativeElement.querySelectorAll('.dock-item-utility');
    expect(utilities[utilities.length - 1].getAttribute('title')).toBe('Settings');
  });

  it('omits Feedback for SelfHosted with no empty utility placeholder', () => {
    capabilities = selfHostedCapabilities;
    const fixture = render(1280);

    expect(fixture.nativeElement.querySelector('[data-testid="dock-feedback"]')).toBeNull();
    // Settings alone is the utility group: one hairline, one icon button, and
    // nothing reserved for the absent Cloud action.
    expect(fixture.nativeElement.querySelectorAll('.dock-divider').length).toBe(1);
    const labels = Array.from<Element>(
      fixture.nativeElement.querySelectorAll('.dock-item .label'),
    ).map((label) => label.textContent?.trim());
    expect(labels).toEqual(['Books', 'Brain', 'Studio', 'Settings']);
    const utilities = fixture.nativeElement.querySelectorAll('.dock-item-utility');
    expect(utilities.length).toBe(1);
    expect(utilities[0].getAttribute('title')).toBe('Settings');
  });

  describe('Ask Nostos launcher', () => {
    function enableAssistant(): void {
      TestBed.inject(LibraryPreferencesService).assistantEnabled.set(true);
      TestBed.inject(AssistantStatusService).available.set(true);
    }

    it('is absent while Ask Nostos is off, with no divider reserved for it', () => {
      const fixture = render(1280);

      expect(fixture.nativeElement.querySelector('[data-testid="assistant-trigger"]')).toBeNull();
      // Only the utility divider: Feedback and Settings.
      expect(fixture.nativeElement.querySelectorAll('.dock-divider').length).toBe(1);
      expect(render(390).nativeElement.querySelector('[data-testid="assistant-trigger"]')).toBeNull();
    });

    it('sits between the destinations and the utilities on a wide shell', () => {
      enableAssistant();
      const fixture = render(1280);
      const ask = fixture.nativeElement.querySelector(
        '[data-testid="assistant-trigger"]',
      ) as HTMLButtonElement;

      expect(ask).toBeTruthy();
      expect(ask.classList).toContain('dock-ask');
      expect(ask.hasAttribute('data-assistant-launcher')).toBe(true);
      expect(ask.getAttribute('aria-label')).toBe('Ask Nostos');
      expect(ask.querySelector('.dock-ask-key')?.textContent?.trim()).toMatch(/^(⌘ J|Ctrl J)$/);
      // Destinations, divider, Ask, divider, utilities.
      const order = Array.from<Element>(fixture.nativeElement.querySelector('.dock-bar').children)
        .filter((el) => !el.classList.contains('dock-pill'))
        .map((el) =>
          el.classList.contains('dock-divider')
            ? '|'
            : el.classList.contains('dock-ask')
              ? 'Ask'
              : el.classList.contains('dock-item-account')
                ? 'Account'
                : el.querySelector('.label')?.textContent?.trim(),
        );
      expect(order).toEqual(['Books', 'Brain', 'Studio', '|', 'Ask', '|', 'Account']);
    });

    it('takes the centre slot of the phone rail', () => {
      enableAssistant();
      const fixture = render(390);
      const labels = Array.from<Element>(
        fixture.nativeElement.querySelectorAll('.dock-item .label'),
      ).map((label) => label.textContent?.trim());

      expect(labels).toEqual(['Books', 'Brain', 'Ask', 'Studio', 'You']);
      const ask = fixture.nativeElement.querySelector(
        '[data-testid="assistant-trigger"]',
      ) as HTMLButtonElement;
      expect(ask.classList).toContain('dock-item-ask');
      expect(ask.hasAttribute('data-assistant-launcher')).toBe(true);
    });

    it('toggles the assistant and mirrors whether it is open', () => {
      enableAssistant();
      const fixture = render(1280);
      const launcher = TestBed.inject(AssistantLauncherService);
      const assistant = TestBed.inject(AssistantService);
      const toggles: number[] = [];
      launcher.toggleRequested.subscribe(() => toggles.push(1));
      const ask = fixture.nativeElement.querySelector(
        '[data-testid="assistant-trigger"]',
      ) as HTMLButtonElement;

      expect(ask.getAttribute('aria-expanded')).toBe('false');
      ask.click();
      expect(toggles.length).toBe(1);

      assistant.open();
      fixture.detectChanges();
      expect(ask.getAttribute('aria-expanded')).toBe('true');
    });

    it('hosts the launcher only while the dock is on screen', () => {
      const launcher = TestBed.inject(AssistantLauncherService);
      expect(launcher.dockHosted()).toBe(false);

      const fixture = render(1280);
      expect(launcher.dockHosted()).toBe(true);

      fixture.destroy();
      expect(launcher.dockHosted()).toBe(false);
    });
  });

  it('fills the selected destination icon and leaves the others regular', async () => {
    await TestBed.inject(Router).navigateByUrl('/studio');
    const fixture = render(1280);
    await fixture.whenStable();
    fixture.detectChanges();

    const firstPath = (svg: string) => /\sd="([^"]+)"/.exec(svg)?.[1] ?? '';
    const iconOf = (title: string) =>
      (fixture.nativeElement.querySelector(`.dock-item[title="${title}"] nostos-icon`) as HTMLElement)
        .innerHTML;
    expect(iconOf('Studio')).toContain(firstPath(NOSTOS_ICONS['pen-nib'].fill));
    expect(iconOf('Books')).toContain(firstPath(NOSTOS_ICONS.books.regular));
  });

  it('puts You, with the avatar, in the final slot of a narrow Cloud shell with Ask off', () => {
    const fixture = render(390);

    expect(fixture.nativeElement.querySelector('[data-testid="dock-more"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="dock-feedback"]')).toBeNull();
    const labels = Array.from<Element>(
      fixture.nativeElement.querySelectorAll('.dock-item .label'),
    ).map((label) => label.textContent?.trim());
    expect(labels).toEqual(['Books', 'Brain', 'Studio', 'You']);
    const you = fixture.nativeElement.querySelector('[data-testid="dock-account"]') as HTMLButtonElement;
    expect(you.tagName).toBe('BUTTON');
    expect(you.classList).toContain('dock-item');
    expect(you.classList).not.toContain('dock-item-open');
    expect(you.getAttribute('aria-label')).toBe('Account: Alex Morgan');
    expect(you.querySelector('app-account-avatar')?.textContent?.trim()).toBe('AM');
  });

  it('opens the You sheet with the profile, Search everything and Sign out', () => {
    const fixture = render(390);
    const you = fixture.nativeElement.querySelector('[data-testid="dock-account"]') as HTMLButtonElement;

    you.click();
    fixture.detectChanges();

    expect(you.classList).toContain('dock-item-open');
    expect(byTestId('account-menu-header')).toBeTruthy();
    const items = Array.from(document.querySelectorAll('[data-testid="account-menu"] [role="menuitem"]'))
      .map((item) => item.textContent?.trim());
    expect(items).toEqual([
      'Search everything',
      'Settings',
      'Account & billing',
      'Send feedback',
      'Sign out',
    ]);
  });

  it('gives a narrow SelfHosted shell the same More slot, with no feedback link', () => {
    capabilities = selfHostedCapabilities;
    const fixture = render(390);

    expect(fixture.nativeElement.querySelector('[data-testid="dock-more"]')).toBeTruthy();
    const labels = Array.from<Element>(
      fixture.nativeElement.querySelectorAll('.dock-item .label'),
    ).map((label) => label.textContent?.trim());
    expect(labels).toEqual(['Books', 'Brain', 'Studio', 'More']);
  });

  it('opens and closes the More menu from the dock trigger', () => {
    capabilities = selfHostedCapabilities;
    const fixture = render(390);
    const more = fixture.nativeElement.querySelector(
      '[data-testid="dock-more"]',
    ) as HTMLButtonElement;

    expect(document.querySelector('.nostos-menu')).toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.getAttribute('aria-haspopup')).toBe('menu');

    more.click();
    fixture.detectChanges();
    expect(document.querySelector('.nostos-menu')).toBeTruthy();
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(more.classList).toContain('dock-item-open');

    more.click();
    fixture.detectChanges();
    expect(document.querySelector('.nostos-menu')).toBeNull();
    expect(more.classList).not.toContain('dock-item-open');
  });

  it('shows More before capabilities resolve and keeps it after', () => {
    const pending = new Subject<DeploymentCapabilities>();
    TestBed.overrideProvider(DeploymentCapabilitiesService, {
      useValue: createDeploymentCapabilitiesServiceMock(() => pending.asObservable()),
    });

    const fixture = render(390);

    // More does not wait on the answer: the dock does not shift when it lands.
    expect(fixture.nativeElement.querySelector('[data-testid="dock-more"]')).toBeTruthy();
    const labels = () =>
      Array.from<Element>(fixture.nativeElement.querySelectorAll('.dock-item .label')).map(
        (label) => label.textContent?.trim(),
      );
    expect(labels()).toEqual(['Books', 'Brain', 'Studio', 'More']);

    pending.next(selfHostedCapabilities);
    fixture.detectChanges();

    expect(labels()).toEqual(['Books', 'Brain', 'Studio', 'More']);
    expect(fixture.nativeElement.querySelector('[data-testid="dock-more"]')).toBeTruthy();
  });

  it('turns More into You in the same slot once Cloud capabilities land', () => {
    const pending = new Subject<DeploymentCapabilities>();
    TestBed.overrideProvider(DeploymentCapabilitiesService, {
      useValue: createDeploymentCapabilitiesServiceMock(() => pending.asObservable()),
    });
    const fixture = render(390);
    const labels = () =>
      Array.from<Element>(fixture.nativeElement.querySelectorAll('.dock-item .label')).map(
        (label) => label.textContent?.trim(),
      );

    pending.next(cloudCapabilities);
    fixture.detectChanges();

    expect(labels()).toEqual(['Books', 'Brain', 'Studio', 'You']);
  });

  it('closes the More menu when the viewport crosses to the wide shell', () => {
    capabilities = { ...selfHostedCapabilities, feedbackUrl: 'https://example.org/feedback' };
    const fixture = render(390);

    (fixture.nativeElement.querySelector('[data-testid="dock-more"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(document.querySelector('.nostos-menu')).toBeTruthy();

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();

    expect(document.querySelector('.nostos-menu')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="dock-more"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('a[title="Settings"]')).toBeTruthy();
  });

  it('closes the account sheet when the viewport crosses to the wide shell', () => {
    const fixture = render(390);

    (fixture.nativeElement.querySelector('[data-testid="dock-account"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(document.querySelector('[data-testid="account-menu"]')).toBeTruthy();

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();

    expect(document.querySelector('[data-testid="account-menu"]')).toBeNull();
    const avatar = fixture.nativeElement.querySelector('[data-testid="dock-account"]') as HTMLButtonElement;
    expect(avatar.classList).toContain('dock-item-utility');
    expect(avatar.classList).not.toContain('dock-item-open');
  });
});

describe('accountInitials', () => {
  it('takes the first letters of the first and last name', () => {
    expect(accountInitials({ displayName: 'Alex Morgan', email: null })).toBe('AM');
    expect(accountInitials({ displayName: 'ada lovelace byron', email: null })).toBe('AB');
    expect(accountInitials({ displayName: 'Åsa', email: null })).toBe('Å');
  });

  it('falls back to the email when there is no usable name', () => {
    expect(accountInitials({ displayName: '', email: 'reader@example.com' })).toBe('R');
    expect(accountInitials({ displayName: 'reader@example.com', email: 'reader@example.com' })).toBe('R');
  });

  it('is empty when nothing is known, so the avatar shows a person glyph', () => {
    expect(accountInitials(null)).toBe('');
    expect(accountInitials({ displayName: '  ', email: null })).toBe('');
  });
});
