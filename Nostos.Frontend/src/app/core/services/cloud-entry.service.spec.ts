import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject, of, throwError } from 'rxjs';
import { vi } from 'vitest';

import { BooksService } from './books.service';
import { CloudAuthService } from './cloud-auth.service';
import { CloudEntryService } from './cloud-entry.service';
import { CloudOnboardingService } from './cloud-onboarding.service';
import { DeploymentCapabilitiesService } from './deployment-capabilities.service';
import { createDeploymentCapabilitiesServiceMock } from './deployment-capabilities.testing';
import { PortableLibraryService } from './portable-library.service';
import { isOpenedFromAppLocation } from '../../pair/pair-return';

describe('CloudEntryService', () => {
  let service: CloudEntryService;
  let capabilities: { get: ReturnType<typeof vi.fn<(refresh?: boolean) => Observable<any>>> };
  let capabilitiesMock: ReturnType<typeof createDeploymentCapabilitiesServiceMock>;
  let auth: {
    getSession: ReturnType<typeof vi.fn>;
    loginUrl: ReturnType<typeof vi.fn>;
  };
  let onboarding: {
    getState: ReturnType<typeof vi.fn>;
    provision: ReturnType<typeof vi.fn>;
    createCheckout: ReturnType<typeof vi.fn>;
    reconcileSubscription: ReturnType<typeof vi.fn>;
    createBillingPortal: ReturnType<typeof vi.fn>;
  };
  let books: { getStatusCounts: ReturnType<typeof vi.fn> };

  const markerKey = 'nostos.cloud.first-run.1e4df713-1a34-4fc7-9a90-c45169256845';

  const statusCounts = (all: number) => ({
    all,
    notStarted: all,
    reading: 0,
    favorites: 0,
    finished: 0,
    unsorted: all,
  });

  const cloudCapabilities = {
    deploymentMode: 'Cloud' as const,
    requiresAuthentication: true,
    canConfigureAiProvider: false,
    managedAi: true,
    managedVoiceTranscription: true,
    usesCloudStorage: true,
    supportsLocalBackupConfiguration: false,
    supportsPrivateNetworkAccess: false,
    usageMeteringAvailable: true,
  };

  const session = {
    authenticated: true,
    accountState: 'Unknown' as const,
    account: {
      id: '1e4df713-1a34-4fc7-9a90-c45169256845',
      displayName: 'Reader',
      email: 'reader@example.test',
    },
  };

  beforeEach(() => {
    localStorage.clear();
    history.replaceState({}, '', '/');

    capabilities = { get: vi.fn() };
    capabilitiesMock = createDeploymentCapabilitiesServiceMock((refresh) => capabilities.get(refresh));
    auth = { getSession: vi.fn(), loginUrl: vi.fn() };
    onboarding = {
      getState: vi.fn(),
      provision: vi.fn(),
      createCheckout: vi.fn(),
      reconcileSubscription: vi.fn(),
      createBillingPortal: vi.fn(),
    };
    books = { getStatusCounts: vi.fn().mockReturnValue(of(statusCounts(0))) };

    TestBed.configureTestingModule({
      providers: [
        CloudEntryService,
        { provide: DeploymentCapabilitiesService, useValue: capabilitiesMock },
        { provide: CloudAuthService, useValue: auth },
        { provide: CloudOnboardingService, useValue: onboarding },
        {
          provide: PortableLibraryService,
          useValue: { importArchive: vi.fn().mockReturnValue(of({})) },
        },
        { provide: BooksService, useValue: books },
      ],
    });

    service = TestBed.inject(CloudEntryService);
  });

  it('leaves SelfHosted on the normal product path without Cloud auth', async () => {
    capabilities.get.mockReturnValue(of({
      ...cloudCapabilities,
      deploymentMode: 'SelfHosted',
      requiresAuthentication: false,
    }));

    await service.initialize();

    expect(service.productReady()).toBe(true);
    expect(auth.getSession).not.toHaveBeenCalled();
    expect(onboarding.getState).not.toHaveBeenCalled();
    expect(books.getStatusCounts).not.toHaveBeenCalled();
  });

  describe('the session read on a returning Cloud browser', () => {
    it('starts alongside the capabilities, not after them', async () => {
      localStorage.setItem('nostos.deployment-mode', 'Cloud');
      const pendingCapabilities = new Subject<typeof cloudCapabilities>();
      capabilities.get.mockReturnValue(pendingCapabilities);
      auth.getSession.mockReturnValue(of({ authenticated: false, accountState: null, account: null }));
      auth.loginUrl.mockReturnValue('/api/auth/login');

      const done = service.initialize();
      expect(auth.getSession).toHaveBeenCalledTimes(1);

      pendingCapabilities.next(cloudCapabilities);
      pendingCapabilities.complete();
      await done;
      expect(auth.getSession).toHaveBeenCalledTimes(1);
      expect(service.view().kind).toBe('signed_out');
    });

    it('is never sent by a browser that last saw a SelfHosted server', async () => {
      localStorage.setItem('nostos.deployment-mode', 'SelfHosted');
      capabilities.get.mockReturnValue(of({ ...cloudCapabilities, deploymentMode: 'SelfHosted' }));

      await service.initialize();

      expect(auth.getSession).not.toHaveBeenCalled();
      expect(localStorage.getItem('nostos.deployment-mode')).toBe('SelfHosted');
    });

    it('is read again in order when the early read failed', async () => {
      localStorage.setItem('nostos.deployment-mode', 'Cloud');
      capabilities.get.mockReturnValue(of(cloudCapabilities));
      auth.getSession
        .mockReturnValueOnce(throwError(() => new Error('network')))
        .mockReturnValue(of({ authenticated: false, accountState: null, account: null }));
      auth.loginUrl.mockReturnValue('/api/auth/login');

      await service.initialize();

      expect(auth.getSession).toHaveBeenCalledTimes(2);
      expect(service.view().kind).toBe('signed_out');
    });

    it('is remembered once a Cloud host has answered', async () => {
      capabilities.get.mockReturnValue(of(cloudCapabilities));
      auth.getSession.mockReturnValue(of({ authenticated: false, accountState: null, account: null }));
      auth.loginUrl.mockReturnValue('/api/auth/login');

      await service.initialize();

      expect(localStorage.getItem('nostos.deployment-mode')).toBe('Cloud');
    });
  });

  it('shows the hosted sign-in path for a signed-out Cloud user', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({
      authenticated: false,
      accountState: null,
      account: null,
    }));
    auth.loginUrl.mockReturnValue('/api/auth/login?returnUrl=%2Flibrary');

    await service.initialize();

    expect(service.view().kind).toBe('signed_out');
    expect(service.productReady()).toBe(false);

    expect(service.loginUrl()).toBe('/api/auth/login?returnUrl=%2Flibrary');
    expect(auth.loginUrl).toHaveBeenCalledWith('/', null);
  });

  it('passes prompt=login to auth service when returning from an explicit sign out', () => {
    history.replaceState({}, '', '/start?signedOut=true');

    service.loginUrl();
    expect(auth.loginUrl).toHaveBeenCalledWith('/start?signedOut=true', null, 'login');
  });

  it('builds the post-sign-in login URL without prompt, signedOut marker or hash', () => {
    history.replaceState({}, '', '/start?signedOut=true&offer=Pro-Annual#factor-one');

    service.continueUrl();
    expect(auth.loginUrl).toHaveBeenCalledWith('/start?offer=Pro-Annual', null);
  });

  it('keeps the pair code and return value through sign-in', async () => {
    history.replaceState({}, '', '/pair?code=K7Q-4MZ&return=app');
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({
      authenticated: false,
      accountState: null,
      account: null,
    }));
    auth.loginUrl.mockReturnValue(
      '/api/auth/login?returnUrl=%2Fpair%3Fcode%3DK7Q-4MZ%26return%3Dapp',
    );

    await service.initialize();

    expect(service.view().kind).toBe('signed_out');
    expect(service.loginUrl()).toBe(
      '/api/auth/login?returnUrl=%2Fpair%3Fcode%3DK7Q-4MZ%26return%3Dapp',
    );
    expect(auth.loginUrl).toHaveBeenCalledWith('/pair?code=K7Q-4MZ&return=app', null);

    service.continueUrl();
    expect(auth.loginUrl).toHaveBeenLastCalledWith('/pair?code=K7Q-4MZ&return=app', null);
  });

  it('preserves a raw start offer through authentication without trusting it as checkout state', async () => {
    history.replaceState({}, '', '/start?offer=Pro-Annual');
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({
      authenticated: false,
      accountState: null,
      account: null,
    }));
    auth.loginUrl.mockReturnValue(
      '/api/auth/login?returnUrl=%2Fstart%3Foffer%3DPro-Annual',
    );

    await service.initialize();

    expect(service.loginUrl()).toBe(
      '/api/auth/login?returnUrl=%2Fstart%3Foffer%3DPro-Annual',
    );
    expect(auth.loginUrl).toHaveBeenCalledWith('/start?offer=Pro-Annual', 'Pro-Annual');
    expect(service.selectedOffer()).toBeNull();
  });

  it('uses the server-validated canonical offer for checkout', async () => {
    history.replaceState({}, '', '/start?offer=Pro-Annual');
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_required',
      subscriptionStatus: 'None',
      ready: false,
      canCheckout: true,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
      selectedOffer: {
        offerId: 'pro-annual',
        planName: 'Pro',
        billingCadence: 'Annual',
      },
    }));
    onboarding.createCheckout.mockReturnValue(of({
      url: 'https://checkout.example.test/session',
    }));

    await service.initialize();

    expect(onboarding.getState).toHaveBeenCalledWith('Pro-Annual');
    expect(service.selectedOffer()).toEqual({
      offerId: 'pro-annual',
      planName: 'Pro',
      billingCadence: 'Annual',
    });

    const url = await service.beginCheckout(service.selectedOffer()?.offerId ?? null);

    expect(url).toBe('https://checkout.example.test/session');
    expect(onboarding.createCheckout).toHaveBeenCalledWith('pro-annual');
  });

  it('passes the selected offer to reconcileSubscription so the selection is retained across checks', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'checkout_pending',
      subscriptionStatus: 'None',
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
    }));
    onboarding.reconcileSubscription.mockReturnValue(of({
      state: 'checkout_pending',
      subscriptionStatus: 'None',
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
    }));

    await service.initialize();
    expect(service.selectedOffer()?.offerId).toBe('standard-monthly');

    await service.checkSubscription();
    expect(onboarding.reconcileSubscription).toHaveBeenCalledWith('standard-monthly');
    expect(service.selectedOffer()?.offerId).toBe('standard-monthly');
  });

  it('does not submit an unvalidated browser offer to checkout', async () => {
    history.replaceState({}, '', '/start?offer=pro-annual');
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_required',
      subscriptionStatus: 'None',
      ready: false,
      canCheckout: true,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
      selectedOffer: null,
    }));

    await service.initialize();

    expect(await service.beginCheckout('pro-annual')).toBeNull();
    expect(onboarding.createCheckout).not.toHaveBeenCalled();
    expect(service.actionError()).toContain('valid Cloud plan');
  });

  it('keeps the selected offer across a refresh of the start URL', async () => {
    history.replaceState({}, '', '/start?offer=standard-annual');
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_required',
      subscriptionStatus: 'None',
      ready: false,
      canCheckout: true,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
      selectedOffer: {
        offerId: 'standard-annual',
        planName: 'Standard',
        billingCadence: 'Annual',
      },
    }));

    await service.initialize();
    await service.initialize(true);

    expect(onboarding.getState).toHaveBeenNthCalledWith(1, 'standard-annual');
    expect(onboarding.getState).toHaveBeenNthCalledWith(2, 'standard-annual');
    expect(service.selectedOffer()?.offerId).toBe('standard-annual');
  });

  it('never flashes the normal app while subscription access is missing', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_required',
      subscriptionStatus: 'None',
      ready: false,
      canCheckout: true,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));

    await service.initialize();

    expect(service.view().kind).toBe('subscription_required');
    expect(service.productReady()).toBe(false);
  });

  it('starts idempotent provisioning for an entitled new account', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'ready_to_provision',
      subscriptionStatus: 'Trial',
      ready: false,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: true,
    }));
    onboarding.provision.mockReturnValue(of({
      state: 'ready',
      subscriptionStatus: 'Trial',
      ready: true,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));

    await service.initialize();

    expect(onboarding.provision).toHaveBeenCalledTimes(1);
    expect(books.getStatusCounts).toHaveBeenCalledTimes(1);
    expect(service.view().kind).toBe('first_run');
    expect(service.productReady()).toBe(false);

    service.startFresh();
    expect(service.productReady()).toBe(true);
  });

  it('opens first-run import in Manage library without consuming the first-run marker', async () => {
    localStorage.setItem(markerKey, 'pending');
    capabilities.get.mockReturnValue(of({
      ...cloudCapabilities,
      supportsLibraryMigration: true,
    }));
    auth.getSession.mockReturnValue(of({ ...session, accountState: 'Active' }));
    onboarding.getState.mockReturnValue(of({
      state: 'ready',
      subscriptionStatus: 'Active',
      ready: true,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));
    books.getStatusCounts.mockReturnValue(of(statusCounts(0)));

    await service.initialize();

    expect(service.view().kind).toBe('first_run');
    expect(service.firstRunImportPending()).toBe(true);

    service.openManageLibraryFromFirstRun();

    expect(service.productReady()).toBe(true);
    expect(service.firstRunImportPending()).toBe(true);
    expect(localStorage.getItem(markerKey)).toBe('pending');
  });

  it('sends a schema-upgraded populated library straight to the product and clears the marker', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({ ...session, accountState: 'Active' }));
    onboarding.getState.mockReturnValue(of({
      state: 'ready_to_provision',
      subscriptionStatus: 'Active',
      ready: false,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: true,
    }));
    onboarding.provision.mockReturnValue(of({
      state: 'ready',
      subscriptionStatus: 'Active',
      ready: true,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));
    books.getStatusCounts.mockReturnValue(of(statusCounts(7)));

    await service.initialize();

    expect(books.getStatusCounts).toHaveBeenCalledTimes(1);
    expect(service.view().kind).toBe('product');
    expect(service.productReady()).toBe(true);
    expect(localStorage.getItem(markerKey)).toBeNull();
  });

  it('clears a stale pending marker and enters the product when the library is populated', async () => {
    localStorage.setItem(markerKey, 'pending');

    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({ ...session, accountState: 'Active' }));
    onboarding.getState.mockReturnValue(of({
      state: 'ready',
      subscriptionStatus: 'Active',
      ready: true,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));
    books.getStatusCounts.mockReturnValue(of(statusCounts(3)));

    await service.initialize();

    expect(service.view().kind).toBe('product');
    expect(service.productReady()).toBe(true);
    expect(localStorage.getItem(markerKey)).toBeNull();
  });

  it('fails towards the product and keeps the marker when the emptiness check cannot answer', async () => {
    localStorage.setItem(markerKey, 'pending');

    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({ ...session, accountState: 'Active' }));
    onboarding.getState.mockReturnValue(of({
      state: 'ready',
      subscriptionStatus: 'Active',
      ready: true,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));
    books.getStatusCounts.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 503, statusText: 'Service Unavailable' })),
    );

    await service.initialize();

    expect(service.view().kind).toBe('product');
    expect(service.productReady()).toBe(true);
    expect(localStorage.getItem(markerKey)).toBe('pending');
  });

  it('resumes polling from server state after refresh during provisioning', async () => {
    vi.useFakeTimers();

    try {
      capabilities.get.mockReturnValue(of(cloudCapabilities));
      auth.getSession.mockReturnValue(of(session));
      onboarding.getState
        .mockReturnValueOnce(
          of({
            state: 'provisioning',
            subscriptionStatus: 'Active',
            ready: false,
            canCheckout: false,
            canCheckSubscription: false,
            canManageSubscription: false,
            canRetry: false,
          }),
        )
        .mockReturnValueOnce(
          of({
            state: 'ready',
            subscriptionStatus: 'Active',
            ready: true,
            canCheckout: false,
            canCheckSubscription: false,
            canManageSubscription: false,
            canRetry: false,
          }),
        );

      await service.initialize();

      expect(service.view().kind).toBe('provisioning');
      expect(onboarding.provision).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1500);

      expect(service.productReady()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ready returning accounts enter the normal app directly', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({
      ...session,
      accountState: 'Active',
    }));
    onboarding.getState.mockReturnValue(of({
      state: 'ready',
      subscriptionStatus: 'Active',
      ready: true,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));

    await service.initialize();

    expect(service.productReady()).toBe(true);
    expect(service.view().kind).toBe('product');
  });

  it('fails closed on the migration capability and finishes first run after a shared import', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({ ...session, accountState: 'Active' }));
    onboarding.getState.mockReturnValue(of({
      state: 'ready',
      subscriptionStatus: 'Active',
      ready: true,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: false,
    }));

    await service.initialize();
    expect(service.supportsLibraryMigration()).toBe(false);
    expect(service.supportsSafeActivation()).toBe(false);

    capabilities.get.mockReturnValue(
      of({
        ...cloudCapabilities,
        supportsLibraryMigration: true,
        supportsSafeActivation: true,
      }),
    );
    localStorage.setItem('nostos.cloud.first-run.1e4df713-1a34-4fc7-9a90-c45169256845', 'pending');

    await service.initialize(true);

    expect(service.supportsLibraryMigration()).toBe(true);
    expect(service.view().kind).toBe('first_run');

    service.finishFirstRunAfterImport();

    expect(service.view().kind).toBe('product');
    expect(service.productReady()).toBe(true);
    expect(
      localStorage.getItem('nostos.cloud.first-run.1e4df713-1a34-4fc7-9a90-c45169256845'),
    ).toBeNull();
  });

  it('does not let disabled accounts enter or trigger provisioning', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({
      ...session,
      accountState: 'Disabled',
    }));

    await service.initialize();

    expect(service.view().kind).toBe('account_unavailable');
    expect(onboarding.getState).not.toHaveBeenCalled();
    expect(onboarding.provision).not.toHaveBeenCalled();
  });

  it('treats deletion-requested accounts as unavailable without provisioning', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of({
      ...session,
      accountState: 'DeletionRequested',
    }));

    await service.initialize();

    expect(service.view().kind).toBe('account_unavailable');
    expect(onboarding.getState).not.toHaveBeenCalled();
    expect(onboarding.provision).not.toHaveBeenCalled();
  });

  it('auto-advances to checkout when visiting /start with valid offer and canCheckout', async () => {
    history.replaceState({}, '', '/start?offer=standard-monthly');
    sessionStorage.clear();

    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_required',
      subscriptionStatus: 'None',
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
    }));
    onboarding.createCheckout.mockReturnValue(of({ url: 'https://nostos.page/pay?_ptxn=auto_123' }));

    await service.initialize();

    expect(service.checkoutRedirect()).toBe('https://nostos.page/pay?_ptxn=auto_123');
    expect(onboarding.createCheckout).toHaveBeenCalledWith('standard-monthly');
    expect(sessionStorage.getItem('nostos_cloud_auto_checkout_1e4df713-1a34-4fc7-9a90-c45169256845_standard-monthly')).toBe('attempted');
  });

  it('auto-advances to checkout with canonical offer ID even if query case differs', async () => {
    history.replaceState({}, '', '/start?offer=Pro-Annual');
    sessionStorage.clear();

    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_required',
      subscriptionStatus: 'None',
      ready: false,
      canCheckout: true,
      canCheckSubscription: true,
      canManageSubscription: false,
      canRetry: false,
      selectedOffer: {
        offerId: 'pro-annual',
        planName: 'Pro',
        billingCadence: 'Annual',
      },
    }));
    onboarding.createCheckout.mockReturnValue(of({ url: 'https://nostos.page/pay?_ptxn=canonical_pro' }));

    await service.initialize();

    expect(service.checkoutRedirect()).toBe('https://nostos.page/pay?_ptxn=canonical_pro');
    expect(onboarding.createCheckout).toHaveBeenCalledWith('pro-annual');
    expect(sessionStorage.getItem('nostos_cloud_auto_checkout_1e4df713-1a34-4fc7-9a90-c45169256845_pro-annual')).toBe('attempted');
  });

  it('does not auto-advance when returning to /start if sessionStorage marker is already set', async () => {
    history.replaceState({}, '', '/start?offer=standard-monthly');
    sessionStorage.setItem('nostos_cloud_auto_checkout_1e4df713-1a34-4fc7-9a90-c45169256845_standard-monthly', 'attempted');

    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_required',
      subscriptionStatus: 'None',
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
    }));

    await service.initialize();

    expect(service.checkoutRedirect()).toBeNull();
    expect(onboarding.createCheckout).not.toHaveBeenCalled();
    expect(service.view().kind).toBe('subscription_required');
  });

  it('maps a pending checkout cleanly to subscription_required with canCheckSubscription intact', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'checkout_pending',
      subscriptionStatus: 'Pending',
      ready: false,
      canCheckout: true,
      canCheckSubscription: true,
      canManageSubscription: false,
      canRetry: false,
      selectedOffer: {
        offerId: 'pro-annual',
        planName: 'Pro',
        billingCadence: 'Annual',
      },
    }));

    await service.initialize();

    expect(service.view().kind).toBe('subscription_required');
    expect(service.view().onboarding?.canCheckSubscription).toBe(true);
    expect(service.selectedOffer()?.planName).toBe('Pro');
    expect(service.productReady()).toBe(false);
  });

  it('keeps the legacy pending state cleanly on the subscription_required path', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'subscription_pending',
      subscriptionStatus: 'Pending',
      ready: false,
      canCheckout: true,
      canCheckSubscription: true,
      canManageSubscription: false,
      canRetry: false,
      selectedOffer: null,
    }));

    await service.initialize();

    expect(service.view().kind).toBe('subscription_required');
    expect(service.productReady()).toBe(false);
  });

  it('routes past-due billing to payment recovery instead of fully inactive', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'past_due',
      subscriptionStatus: 'PastDue',
      ready: false,
      canCheckout: false,
      canCheckSubscription: true,
      canManageSubscription: true,
      canRetry: false,
      selectedOffer: {
        offerId: 'pro-annual',
        planName: 'Pro',
        billingCadence: 'Annual',
      },
    }));

    await service.initialize();

    expect(service.view().kind).toBe('payment_recovery');
    expect(service.productReady()).toBe(false);
  });

  it('classifies legacy inactive snapshots by subscription status', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));

    onboarding.getState.mockReturnValue(of({
      state: 'subscription_inactive',
      subscriptionStatus: 'PastDue',
      ready: false,
      canCheckout: false,
      canCheckSubscription: true,
      canManageSubscription: true,
      canRetry: false,
      selectedOffer: null,
    }));
    await service.initialize();
    expect(service.view().kind).toBe('payment_recovery');

    onboarding.getState.mockReturnValue(of({
      state: 'subscription_inactive',
      subscriptionStatus: 'Canceled',
      ready: false,
      canCheckout: true,
      canCheckSubscription: true,
      canManageSubscription: false,
      canRetry: false,
      selectedOffer: null,
    }));
    await service.initialize();
    expect(service.view().kind).toBe('canceled');

    onboarding.getState.mockReturnValue(of({
      state: 'subscription_inactive',
      subscriptionStatus: 'Inactive',
      ready: false,
      canCheckout: false,
      canCheckSubscription: true,
      canManageSubscription: true,
      canRetry: false,
      selectedOffer: null,
    }));
    await service.initialize();
    expect(service.view().kind).toBe('inactive');
    expect(service.productReady()).toBe(false);
  });

  it('retries failed provisioning through the idempotent provision call', async () => {
    capabilities.get.mockReturnValue(of(cloudCapabilities));
    auth.getSession.mockReturnValue(of(session));
    onboarding.getState.mockReturnValue(of({
      state: 'provisioning_failed',
      subscriptionStatus: 'Active',
      ready: false,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: true,
      selectedOffer: null,
    }));
    onboarding.provision.mockReturnValue(of({
      state: 'provisioning',
      subscriptionStatus: 'Active',
      ready: false,
      canCheckout: false,
      canCheckSubscription: false,
      canManageSubscription: false,
      canRetry: true,
      selectedOffer: null,
    }));

    await service.initialize();
    expect(service.view().kind).toBe('provisioning_failed');

    await service.retry();
    expect(onboarding.provision).toHaveBeenCalledTimes(1);
    expect(service.view().kind).toBe('provisioning');
  });

  describe('opened from the mobile app', () => {
    it('recognises only /pair or /approve with the exact return=app value', () => {
      expect(isOpenedFromAppLocation({ pathname: '/pair', search: '?code=K7Q-4MZ&return=app' })).toBe(true);
      expect(isOpenedFromAppLocation({ pathname: '/pair/', search: '?return=app' })).toBe(true);
      expect(isOpenedFromAppLocation({ pathname: '/approve', search: '?code=K7Q-4MZ&return=app' })).toBe(true);
      expect(isOpenedFromAppLocation({ pathname: '/APPROVE/', search: '?return=app' })).toBe(true);
      expect(isOpenedFromAppLocation({ pathname: '/Pair', search: '?return=app' })).toBe(true);

      expect(isOpenedFromAppLocation({ pathname: '/start', search: '?return=app' })).toBe(false);
      expect(isOpenedFromAppLocation({ pathname: '/pair', search: '?code=K7Q-4MZ' })).toBe(false);
      expect(isOpenedFromAppLocation({ pathname: '/pair', search: '?return=APP' })).toBe(false);
      expect(isOpenedFromAppLocation({ pathname: '/pair', search: '?return=nope' })).toBe(false);
      expect(isOpenedFromAppLocation({ pathname: '/pairing', search: '?return=app' })).toBe(false);
      expect(isOpenedFromAppLocation({ pathname: '/pair/extra', search: '?return=app' })).toBe(false);
    });

    it.each([
      '/pair?code=K7Q-4MZ&return=app',
      '/approve?code=K7Q-4MZ&return=app',
    ])('marks %s as opened from the app', async (url) => {
      history.replaceState({}, '', url);
      capabilities.get.mockReturnValue(of(cloudCapabilities));
      auth.getSession.mockReturnValue(of({
        authenticated: false,
        accountState: null,
        account: null,
      }));
      auth.loginUrl.mockReturnValue('/api/auth/login');

      expect(service.openedFromApp()).toBe(false);
      await service.initialize();
      expect(service.openedFromApp()).toBe(true);
      expect(service.view().kind).toBe('signed_out');
    });

    it('stays false for a normal browser visit to /pair without return=app', async () => {
      history.replaceState({}, '', '/pair?code=K7Q-4MZ');
      capabilities.get.mockReturnValue(of(cloudCapabilities));
      auth.getSession.mockReturnValue(of({
        authenticated: false,
        accountState: null,
        account: null,
      }));
      auth.loginUrl.mockReturnValue('/api/auth/login');

      await service.initialize();
      expect(service.openedFromApp()).toBe(false);
      expect(service.view().kind).toBe('signed_out');
    });

    it('never creates checkout or a billing portal when opened from the app', async () => {
      history.replaceState({}, '', '/pair?code=K7Q-4MZ&return=app');
      capabilities.get.mockReturnValue(of(cloudCapabilities));
      auth.getSession.mockReturnValue(of(session));
      onboarding.getState.mockReturnValue(of({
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
      }));

      await service.initialize();

      expect(service.openedFromApp()).toBe(true);
      expect(service.view().kind).toBe('subscription_required');
      expect(await service.beginCheckout('standard-monthly')).toBeNull();
      expect(await service.openBillingPortal()).toBeNull();
      expect(onboarding.createCheckout).not.toHaveBeenCalled();
      expect(onboarding.createBillingPortal).not.toHaveBeenCalled();
      expect(service.checkoutRedirect()).toBeNull();
    });

    it('never auto-advances checkout when the app-origin flag is set', async () => {
      history.replaceState({}, '', '/start?offer=standard-monthly');
      sessionStorage.clear();
      capabilities.get.mockReturnValue(of(cloudCapabilities));
      auth.getSession.mockReturnValue(of(session));
      onboarding.getState.mockReturnValue(of({
        state: 'subscription_required',
        subscriptionStatus: 'None',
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
      }));

      await service.initialize();
      expect(service.openedFromApp()).toBe(false);
      expect(onboarding.createCheckout).toHaveBeenCalledTimes(1);

      onboarding.createCheckout.mockClear();
      service.checkoutRedirect.set(null);
      service.openedFromApp.set(true);
      await (service as unknown as {
        maybeAutoAdvanceCheckout: (snapshot: unknown) => Promise<void>;
      }).maybeAutoAdvanceCheckout(service.view().onboarding);

      expect(onboarding.createCheckout).not.toHaveBeenCalled();
      expect(service.checkoutRedirect()).toBeNull();
    });
  });
});
