import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { signal } from '@angular/core';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { CloudEntryComponent } from './cloud-entry.component';
import { CloudSignInComponent } from './cloud-sign-in.component';
import { CloudEntryService, CloudEntryView } from '../core/services/cloud-entry.service';
import { CloudSignInService } from '../core/services/cloud-sign-in.service';

describe('CloudEntryComponent', () => {
  let mockEntry: {
    view: ReturnType<typeof signal<CloudEntryView>>;
    openedFromApp: ReturnType<typeof signal<boolean>>;
    actionPending: ReturnType<typeof signal<boolean>>;
    actionError: ReturnType<typeof signal<string | null>>;
    checkoutRedirect: ReturnType<typeof signal<string | null>>;
    productReady: ReturnType<typeof signal<boolean>>;
    selectedOffer: ReturnType<typeof signal<any>>;
    accountDeletionStatus: ReturnType<typeof signal<any>>;
    accountDeletionStatusLoading: ReturnType<typeof signal<boolean>>;
    accountDeletionStatusFailed: ReturnType<typeof signal<boolean>>;
    accountDeletionActionPending: ReturnType<typeof signal<boolean>>;
    accountDeletionActionError: ReturnType<typeof signal<string | null>>;
    accountDeletionSessionExpired: ReturnType<typeof signal<boolean>>;
    deletionExportUrl: ReturnType<typeof signal<string | null>>;
    canCancelDeletion: ReturnType<typeof signal<boolean>>;
    accountManagementUrl: ReturnType<typeof signal<string | null>>;
    beginCheckout: ReturnType<typeof vi.fn>;
    checkSubscription: ReturnType<typeof vi.fn>;
    cancelAccountDeletion: ReturnType<typeof vi.fn>;
    retryAccountDeletionStatus: ReturnType<typeof vi.fn>;
    loginUrl: ReturnType<typeof vi.fn>;
    startFresh: ReturnType<typeof vi.fn>;
    openManageLibraryFromFirstRun: ReturnType<typeof vi.fn>;
  };
  const routerMock = { navigate: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    routerMock.navigate.mockClear();
    mockEntry = {
      view: signal<CloudEntryView>({
        kind: 'subscription_required',
        onboarding: {
          state: 'subscription_required',
          subscriptionStatus: 'None',
          ready: false,
          canCheckout: true,
          canCheckSubscription: false,
          canManageSubscription: false,
          canRetry: false,
          selectedOffer: {
            offerId: 'standard-monthly',
            planName: 'Standard',
            billingCadence: 'Monthly',
          },
        },
      }),
      actionPending: signal(false),
      openedFromApp: signal(false),
      actionError: signal<string | null>(null),
      checkoutRedirect: signal<string | null>(null),
      productReady: signal(false),
      selectedOffer: signal({
        offerId: 'standard-monthly',
        planName: 'Standard',
        billingCadence: 'Monthly',
      }),
      accountDeletionStatus: signal<any>(null),
      accountDeletionStatusLoading: signal(false),
      accountDeletionStatusFailed: signal(false),
      accountDeletionActionPending: signal(false),
      accountDeletionActionError: signal<string | null>(null),
      accountDeletionSessionExpired: signal(false),
      deletionExportUrl: signal<string | null>(null),
      canCancelDeletion: signal(true),
      accountManagementUrl: signal<string | null>(null),
      beginCheckout: vi.fn(),
      checkSubscription: vi.fn(),
      cancelAccountDeletion: vi.fn(),
      retryAccountDeletionStatus: vi.fn(),
      loginUrl: vi.fn().mockReturnValue('/api/auth/login'),
      startFresh: vi.fn(),
      openManageLibraryFromFirstRun: vi.fn(),
    };

    TestBed.configureTestingModule({
      imports: [CloudEntryComponent],
      providers: [
        { provide: CloudEntryService, useValue: mockEntry },
        {
          provide: CloudSignInService,
          useValue: {
            options: vi.fn().mockResolvedValue(null),
            loadClerk: vi.fn(),
          },
        },
        { provide: Router, useValue: routerMock },
      ],
    });
  });

  function renderFirstRun(): void {
    mockEntry.view.set({ kind: 'first_run' });
  }

  function importChoice(
    fixture: ReturnType<typeof TestBed.createComponent>,
  ): HTMLButtonElement {
    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ) as HTMLButtonElement[];
    const choice = buttons.find((button) =>
      (button.textContent ?? '').includes('Import an existing Nostos library'),
    );
    if (!choice) throw new Error('Import choice button not found');
    return choice;
  }

  it('shows provisioning with the shared indeterminate progress bar and no extra spinner', () => {
    mockEntry.view.set({ kind: 'provisioning' });
    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const bar = compiled.querySelector('nostos-progress.cloud-entry__progress') as HTMLElement;
    expect(bar).toBeTruthy();
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-label')).toBe('Preparing your library');
    expect(bar.classList.contains('nostos-progress--indeterminate')).toBe(true);
    expect(compiled.querySelector('nostos-loading-indicator')).toBeNull();
  });

  it('renders plan summary and active Continue to checkout button when selectedOffer is present', () => {
    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Continue with Standard on Monthly billing');

    const button = compiled.querySelector('button.nostos-button--primary') as HTMLButtonElement;
    expect(button).toBeTruthy();
    expect(button.textContent).toContain('Continue to checkout');
    expect(button.disabled).toBe(false);

    button.click();
    expect(mockEntry.beginCheckout).toHaveBeenCalledWith('standard-monthly');
  });

  it('renders View Nostos Cloud plans link when selectedOffer is null (direct login)', () => {
    mockEntry.selectedOffer.set(null);
    mockEntry.view.set({
      kind: 'subscription_required',
      onboarding: {
        state: 'subscription_required',
        subscriptionStatus: 'None',
        ready: false,
        canCheckout: true,
        canCheckSubscription: false,
        canManageSubscription: false,
        canRetry: false,
        selectedOffer: null,
      },
    });

    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Choose a plan on our pricing page to start your Nostos Cloud library');

    const link = compiled.querySelector('a.nostos-button--primary') as HTMLAnchorElement;
    expect(link).toBeTruthy();
    expect(link.textContent).toContain('View Nostos Cloud plans');
    expect(link.getAttribute('href')).toBe('https://nostos.page/pricing');
  });

  it('renders Check subscription button if canCheckSubscription is true without changing view state', () => {
    mockEntry.view.set({
      kind: 'subscription_required',
      onboarding: {
        state: 'subscription_pending',
        subscriptionStatus: 'Pending',
        ready: false,
        canCheckout: true,
        canCheckSubscription: true,
        canManageSubscription: false,
        canRetry: false,
        selectedOffer: {
          offerId: 'standard-monthly',
          planName: 'Standard',
          billingCadence: 'Monthly',
        },
      },
    });

    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const checkBtn = compiled.querySelector('button.nostos-button--secondary') as HTMLButtonElement;
    expect(checkBtn).toBeTruthy();
    expect(checkBtn.textContent).toContain('Check subscription');

    checkBtn.click();
    expect(mockEntry.checkSubscription).toHaveBeenCalledTimes(1);
  });

  it('shows the pending deadline and both grace-period actions', () => {
    mockEntry.view.set({ kind: 'account_deletion' });
    mockEntry.accountDeletionStatus.set({
      state: 'GracePeriod',
      gracePeriodDays: 14,
      requestedAtUtc: '2026-10-01T12:00:00Z',
      eligibleAtUtc: '2026-10-15T12:00:00Z',
      completedAtUtc: null,
      canCancel: true,
      portableExportUrl: '/api/portability/export',
    });
    mockEntry.deletionExportUrl.set('/api/portability/export');
    mockEntry.accountManagementUrl.set('https://nostos.page/account');

    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.textContent).toContain('Deletion pending');
    expect(compiled.textContent).toContain('15 Oct 2026');
    expect(compiled.querySelector('a[href="/api/portability/export"]')?.textContent)
      .toContain('Export my library');
    expect(compiled.textContent).toContain('Cancel deletion');
    expect(compiled.querySelector('a[href="https://nostos.page/account"]')?.textContent)
      .toContain('Account & billing');
    expect(compiled.textContent).toContain(
      'Your subscription will not renew while deletion is pending',
    );
    expect(compiled.textContent).toContain(
      'Cancel deletion before your paid period ends to keep your subscription',
    );
    expect(compiled.textContent).toContain(
      'after it ends, cancelling deletion still restores your account and library',
    );
    expect(compiled.textContent).toContain('you will need to subscribe again');

    const cancel = Array.from(compiled.querySelectorAll('button')).find((button) =>
      (button.textContent ?? '').includes('Cancel deletion'),
    ) as HTMLButtonElement;
    cancel.click();
    expect(mockEntry.cancelAccountDeletion).toHaveBeenCalledTimes(1);
  });

  it('omits Continue to checkout button when canCheckout is false', () => {
    mockEntry.view.set({
      kind: 'subscription_required',
      onboarding: {
        state: 'subscription_required',
        subscriptionStatus: 'None',
        ready: false,
        canCheckout: false,
        canCheckSubscription: true,
        canManageSubscription: false,
        canRetry: false,
        selectedOffer: {
          offerId: 'standard-monthly',
          planName: 'Standard',
          billingCadence: 'Monthly',
        },
      },
    });

    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    const checkoutBtn = compiled.querySelector('button.nostos-button--primary') as HTMLButtonElement;
    expect(checkoutBtn).toBeFalsy();

    const checkBtn = compiled.querySelector('button.nostos-button--secondary') as HTMLButtonElement;
    expect(checkBtn).toBeTruthy();
  });

  it('redirects when checkoutRedirect signal emits a url', () => {
    const fixture = TestBed.createComponent(CloudEntryComponent);
    const navigateSpy = vi.spyOn(fixture.componentInstance, 'navigateTo').mockImplementation(() => {});

    TestBed.flushEffects();

    mockEntry.checkoutRedirect.set('https://nostos.page/pay?_ptxn=txn_123');
    TestBed.flushEffects();

    expect(navigateSpy).toHaveBeenCalledWith('https://nostos.page/pay?_ptxn=txn_123');
  });

  it('routes first-run import through Manage library with import selected', () => {
    renderFirstRun();
    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();

    expect(importChoice(fixture)).toBeTruthy();
    expect(fixture.nativeElement.querySelector('app-library-import-flow')).toBeNull();
    expect(fixture.nativeElement.querySelector('input[type="file"]')).toBeNull();

    importChoice(fixture).click();

    expect(mockEntry.openManageLibraryFromFirstRun).toHaveBeenCalledTimes(1);
    expect(routerMock.navigate).toHaveBeenCalledWith(['/settings/library'], {
      queryParams: { action: 'import', source: 'first-run' },
    });
  });

  function onboarding(overrides: Record<string, unknown> = {}) {
    return {
      state: 'subscription_required',
      subscriptionStatus: 'None',
      ready: false,
      canCheckout: true,
      canCheckSubscription: true,
      canManageSubscription: true,
      canRetry: false,
      selectedOffer: {
        offerId: 'standard-monthly',
        planName: 'Standard',
        billingCadence: 'Monthly',
      },
      ...overrides,
    } as any;
  }

  function renderEntry(): { fixture: ReturnType<typeof TestBed.createComponent<CloudEntryComponent>>; compiled: HTMLElement } {
    const fixture = TestBed.createComponent(CloudEntryComponent);
    fixture.detectChanges();
    return { fixture, compiled: fixture.nativeElement as HTMLElement };
  }

  function expectNoPaymentPolicySurfaces(compiled: HTMLElement): void {
    const text = compiled.textContent ?? '';
    expect(compiled.querySelectorAll('a[href*="nostos.page/pricing"]').length).toBe(0);
    expect(compiled.querySelectorAll('a[href*="nostos.page/account"]').length).toBe(0);
    expect(text).not.toContain('Paddle');
    expect(text).not.toContain('Continue to checkout');
    expect(text).not.toContain('Re-subscribe');
    expect(text).not.toContain('Manage subscription');
    expect(text).not.toContain('Update payment');
    expect(text).not.toContain('View Nostos Cloud plans');
    expect(text).not.toContain('Account & billing');
    expect(text).not.toContain('Standard');
    expect(text).not.toContain('Monthly');
  }

  function expectReturnToAppLink(compiled: HTMLElement): HTMLAnchorElement {
    const link = compiled.querySelector('[data-testid="cloud-entry-return-app"]') as HTMLAnchorElement | null;
    expect(link).not.toBeNull();
    expect(link!.tagName).toBe('A');
    expect(link!.getAttribute('href')).toBe('nostos://paired');
    expect(link!.textContent?.trim()).toBe('Return to the app');
    return link!;
  }

  describe('opened from the mobile app', () => {
    beforeEach(() => {
      mockEntry.openedFromApp.set(true);
    });

    it('signed_out keeps brand copy and disables sign-up on the embedded form', async () => {
      mockEntry.view.set({ kind: 'signed_out' });
      const { fixture, compiled } = renderEntry();
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();

      expect(compiled.textContent).toContain('Come home to your reading.');
      expect(compiled.textContent).toContain('Sign in to your Nostos Cloud account to pair this phone.');
      expect(compiled.textContent).not.toContain('Sign in or create an account to open your private Nostos library.');

      const signIn = fixture.debugElement.query(By.directive(CloudSignInComponent));
      expect(signIn).toBeTruthy();
      expect(signIn.componentInstance.allowSignUp()).toBe(false);
      expect(compiled.querySelector('app-cloud-sign-in button')?.textContent?.trim()).toBe('Sign in');
    });

    it('subscription_required hides pricing, plan and checkout and offers Check again + Return to the app', () => {
      mockEntry.view.set({ kind: 'subscription_required', onboarding: onboarding() });
      const { compiled } = renderEntry();

      expectNoPaymentPolicySurfaces(compiled);
      expect(compiled.textContent).toContain('Nostos Cloud');
      expect(compiled.textContent).toContain('An active Nostos Cloud library is needed.');
      expect(compiled.textContent).toContain(
        'Manage your Nostos Cloud account in a browser outside the app, then check again.',
      );
      expectReturnToAppLink(compiled);

      const check = Array.from(compiled.querySelectorAll('button')).find((b) =>
        (b.textContent ?? '').includes('Check again'),
      ) as HTMLButtonElement;
      expect(check).toBeTruthy();
      check.click();
      expect(mockEntry.checkSubscription).toHaveBeenCalledTimes(1);
    });

    it('subscription_required without Check again still offers the Return to the app link', () => {
      mockEntry.view.set({
        kind: 'subscription_required',
        onboarding: onboarding({ canCheckSubscription: false }),
      });
      const { compiled } = renderEntry();

      expectNoPaymentPolicySurfaces(compiled);
      expectReturnToAppLink(compiled);
      expect(compiled.querySelectorAll('button').length).toBe(0);
    });

    it('payment_recovery hides Paddle, update payment, plan and cadence and offers Check again + Return to the app', () => {
      mockEntry.view.set({
        kind: 'payment_recovery',
        onboarding: onboarding({ state: 'past_due', subscriptionStatus: 'PastDue' }),
      });
      const { compiled } = renderEntry();

      expectNoPaymentPolicySurfaces(compiled);
      expect(compiled.textContent).toContain('Access');
      expect(compiled.textContent).toContain('Your Nostos Cloud library needs attention.');
      expect(compiled.textContent).toContain(
        'Manage your Nostos Cloud account in a browser outside the app, then check again.',
      );
      expectReturnToAppLink(compiled);

      const check = Array.from(compiled.querySelectorAll('button')).find((b) =>
        (b.textContent ?? '').includes('Check again'),
      ) as HTMLButtonElement;
      expect(check).toBeTruthy();
      check.click();
      expect(mockEntry.checkSubscription).toHaveBeenCalledTimes(1);
      expect(mockEntry.beginCheckout).not.toHaveBeenCalled();
    });

    it.each([
      ['canceled', { state: 'canceled', subscriptionStatus: 'Canceled' }],
      ['inactive', { state: 'inactive', subscriptionStatus: 'Inactive' }],
    ])('%s hides pricing, plan, re-subscribe and manage subscription and offers Check again + Return to the app', (kind, state) => {
      mockEntry.view.set({ kind: kind as CloudEntryView['kind'], onboarding: onboarding(state) });
      const { compiled } = renderEntry();

      expectNoPaymentPolicySurfaces(compiled);
      expect(compiled.textContent).toContain('Access');
      expect(compiled.textContent).toContain('This Nostos Cloud library isn’t active.');
      expect(compiled.textContent).toContain(
        'Manage your Nostos Cloud account in a browser outside the app, then check again.',
      );
      expect(compiled.textContent).not.toContain('Your subscription has ended.');
      expect(compiled.textContent).not.toContain('Your subscription isn’t active.');
      expectReturnToAppLink(compiled);

      const check = Array.from(compiled.querySelectorAll('button')).find((b) =>
        (b.textContent ?? '').includes('Check again'),
      ) as HTMLButtonElement;
      expect(check).toBeTruthy();
      check.click();
      expect(mockEntry.checkSubscription).toHaveBeenCalledTimes(1);
      expect(mockEntry.beginCheckout).not.toHaveBeenCalled();
    });

    it('account_deletion hides billing copy and link and adds Return to the app', () => {
      mockEntry.view.set({ kind: 'account_deletion' });
      mockEntry.accountDeletionStatus.set({
        state: 'GracePeriod',
        gracePeriodDays: 14,
        requestedAtUtc: '2026-10-01T12:00:00Z',
        eligibleAtUtc: '2026-10-15T12:00:00Z',
        completedAtUtc: null,
        canCancel: true,
        portableExportUrl: '/api/portability/export',
      });
      mockEntry.accountDeletionStatusFailed.set(true);
      mockEntry.accountDeletionSessionExpired.set(true);
      mockEntry.deletionExportUrl.set('/api/portability/export');
      mockEntry.accountManagementUrl.set('https://nostos.page/account');

      const { compiled } = renderEntry();
      const text = compiled.textContent ?? '';

      expect(text).toContain('Deletion pending');
      expect(text).toContain('15 Oct 2026');
      expect(text).not.toContain('Account & billing');
      expect(text).not.toContain('Your subscription will not renew while deletion is pending');
      expect(text).not.toContain('subscribe again');
      expect(compiled.querySelectorAll('a[href*="nostos.page/account"]').length).toBe(0);
      expect(compiled.querySelector('a[href="/api/portability/export"]')).not.toBeNull();
      expect(text).toContain('Export my library');
      expect(text).toContain('Cancel deletion');
      expect(text).toContain('Check status');
      expect(text).toContain('Sign in again');
      expect(compiled.querySelector('a[href="/api/auth/login"]')).not.toBeNull();
      expectReturnToAppLink(compiled);

      const cancel = Array.from(compiled.querySelectorAll('button')).find((button) =>
        (button.textContent ?? '').includes('Cancel deletion'),
      ) as HTMLButtonElement;
      cancel.click();
      expect(mockEntry.cancelAccountDeletion).toHaveBeenCalledTimes(1);
    });
  });

  it('signed_out keeps the browser copy and sign-up when not opened from the app', () => {
    mockEntry.openedFromApp.set(false);
    mockEntry.view.set({ kind: 'signed_out' });
    const { compiled } = renderEntry();

    expect(compiled.textContent).toContain('Sign in or create an account to open your private Nostos library.');
    expect(compiled.textContent).not.toContain('pair this phone');
  });
});
