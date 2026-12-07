import { HighlightImportService } from '../core/services/highlight-import.service';
import { CalibreImportService } from '../core/services/calibre-import.service';
import { ReadwiseService } from '../core/services/readwise.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Type, signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { BehaviorSubject, Observable, Subject, of, throwError } from 'rxjs';
import {
  HttpErrorResponse,
  HttpEvent,
  HttpEventType,
  HttpHeaders,
  HttpResponse,
} from '@angular/common/http';

import { SettingsComponent } from './settings.component';
import { AiProviderSettingsComponent } from './ai-provider-settings/ai-provider-settings.component';
import { AssistantSettingsComponent } from './assistant-settings/assistant-settings.component';
import { EreaderAccessSettingsComponent } from './ereader-access-settings/ereader-access-settings.component';
import { ManagedBackupsSettingsComponent } from './managed-backups-settings/managed-backups-settings.component';
import { LocalBackupSettingsComponent } from './local-backup-settings/local-backup-settings.component';
import { NotesExportSettingsComponent } from './notes-export-settings/notes-export-settings.component';
import { PortableExportSettingsComponent } from './portable-export-settings/portable-export-settings.component';
import { ThemeSettingsComponent } from './theme-settings/theme-settings.component';
import { BackupService } from '../core/services/backup.service';
import { BackupStatus } from '../core/dtos/backup.dtos';
import { OpdsService } from '../core/services/opds.service';
import { ToastService } from '../core/services/toast.service';
import { ManagedOpdsAccess, OpdsInfo } from '../core/dtos/opds.dtos';
import {
  LIBRARY_PREFERENCES_STORAGE_KEY,
  LibraryPreferencesService,
} from '../core/services/library-preferences.service';
import { AssistantStatusService } from '../ui/assistant/assistant-status.service';
import { AiProviderService } from '../core/services/ai-provider.service';
import { ProviderSettingsService } from '../core/services/provider-settings.service';
import { ProviderSettingsItem, ProviderSettingsResponse } from '../core/dtos/provider.dtos';
import { DeploymentCapabilitiesService } from '../core/services/deployment-capabilities.service';
import { createDeploymentCapabilitiesServiceMock } from '../core/services/deployment-capabilities.testing';
import { ExternalMediaService } from '../core/services/external-media.service';
import { McpConnectedAppsService } from '../core/services/mcp-connected-apps.service';
import { CarrelService } from '../core/services/carrel.service';
import { DeploymentCapabilities } from '../core/dtos/deployment-capabilities.dtos';
import { CloudAiRefillService } from '../core/services/cloud-ai-refill.service';
import { CloudAuthService } from '../core/services/cloud-auth.service';
import { PortableLibraryService } from '../core/services/portable-library.service';
import { ManagedBackupsService } from '../core/services/managed-backups.service';
import { ManagedBackupListing } from '../core/dtos/managed-backups.dtos';
import { CloudAccountDeletionService } from '../core/services/cloud-account-deletion.service';
import { CloudAccountDeletionStatus } from '../core/dtos/cloud-account-deletion.dtos';
import { CloudEntryService } from '../core/services/cloud-entry.service';
import { LibraryImportFlowComponent } from '../library-transfer/components/library-import-flow.component';
import {
  LIBRARY_TRANSFER_TRANSPORT,
  LibraryTransferTransport,
} from '../library-transfer/services/library-transfer-transport';
import { MockLibraryTransferTransport } from '../library-transfer/testing/mock-library-transfer-transport';
import { LibraryTransferCoordinator } from '../library-transfer/services/library-transfer-coordinator.service';
import { HASH_WORKER_FACTORY } from '../core/uploads/hash/hash-worker';
import {
  TRANSFER_RESUME_STORAGE_KEY,
} from '../library-transfer/services/transfer-resume-store.service';
import {
  TRANSFER_TAB_LEASE_KEY,
  TransferTabLease,
} from '../library-transfer/services/transfer-tab-lease.service';
import { DelegatingTransport } from '../library-transfer/testing/delegating-transport';
import { GatedUploadTransport } from '../library-transfer/testing/transfer-transport-doubles';
import {
  createFile,
  portableArchiveFixture,
  portableManifest,
} from '../library-transfer/testing/zip-archive.fixture';
import { CloudManagedAiUsage } from '../core/dtos/cloud-ai-refill.dtos';
import {
  AiProviderModelsRequest,
  AiProviderModelsResponse,
  AiProviderSettings,
  AiProviderTestRequest,
  AiProviderTestResult,
  AiProviderUpdate,
} from '../core/dtos/ai-provider.dtos';

const toastMock = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
// `events` feeds FeedbackLinkService, which the import drop zone reaches
// through its Apple Books help line.
const routerMock = { navigate: vi.fn(), events: of([]) };

const readwiseServiceMock = {
  status: vi.fn(() => of({ connected: false, lastImportedAtUtc: null, importedThroughUtc: null })),
  connect: vi.fn(() => of({ connected: true, lastImportedAtUtc: null, importedThroughUtc: null })),
  disconnect: vi.fn(() => of({ connected: false, lastImportedAtUtc: null, importedThroughUtc: null })),
  preview: vi.fn(),
  commit: vi.fn(),
};

/** The instance of an extracted settings section rendered by the page. */
function section<T>(fixture: ComponentFixture<SettingsComponent>, type: Type<T>): T {
  const debugElement = fixture.debugElement.query(By.directive(type));
  if (!debugElement) throw new Error(`${type.name} is not on the page`);
  return debugElement.componentInstance as T;
}

const selfHostedCapabilities: DeploymentCapabilities = {
  deploymentMode: 'SelfHosted',
  requiresAuthentication: false,
  canConfigureAiProvider: true,
  managedAi: false,
  managedVoiceTranscription: false,
  usesCloudStorage: false,
  supportsLocalBackupConfiguration: true,
  supportsManagedBackups: false,
  supportsPrivateNetworkAccess: true,
  supportsEreaderAccess: true,
  usageMeteringAvailable: false,
  accountManagementUrl: null,
  feedbackUrl: null,
  supportsCalibreImport: true,
};

const cloudCapabilities: DeploymentCapabilities = {
  deploymentMode: 'Cloud',
  requiresAuthentication: true,
  canConfigureAiProvider: false,
  managedAi: true,
  managedVoiceTranscription: true,
  usesCloudStorage: true,
  supportsLocalBackupConfiguration: false,
  supportsManagedBackups: false,
  supportsPrivateNetworkAccess: false,
  supportsEreaderAccess: true,
  usageMeteringAvailable: true,
  accountManagementUrl: 'https://nostos.page/account',
  feedbackUrl: 'https://nostos.page/feedback?from=settings',
};

const capabilitiesGetMock = vi.fn(
  (_refresh?: boolean): Observable<DeploymentCapabilities> => of(selfHostedCapabilities),
);
const capabilitiesServiceMock = createDeploymentCapabilitiesServiceMock((refresh) =>
  capabilitiesGetMock(refresh),
);

const managedBackupListing: ManagedBackupListing = {
  retentionDays: 14,
  backups: [
    {
      id: 'nightly-backup-1',
      createdAtUtc: '2026-10-07T00:30:00Z',
      archiveBytes: 1_024,
      mediaBytes: 2_048,
      state: 'completed',
    },
  ],
};

const managedBackupsServiceMock = {
  getBackups: vi.fn((): Observable<ManagedBackupListing> => of(managedBackupListing)),
  restore: vi.fn(() =>
    of({
      backupId: managedBackupListing.backups[0].id,
      restoredAtUtc: '2026-10-09T14:00:00Z',
    }),
  ),
};

const managedAiUsage: CloudManagedAiUsage = {
  state: 'near_limit',
  renewsAtUtc: '2026-10-01T00:00:00Z',
  refill: {
    available: false,
    state: 'empty',
  },
};

const portableLibraryServiceMock = {
  exportArchive: vi.fn(
    (): Observable<HttpEvent<Blob>> =>
      of(
        new HttpResponse({
          body: new Blob(['portable']),
          headers: new HttpHeaders({
            'content-disposition': 'attachment; filename="nostos-export-test.nostos"',
          }),
        }),
      ),
  ),
  exportNotesMarkdown: vi.fn(
    (): Observable<HttpResponse<Blob>> =>
      of(
        new HttpResponse({
          body: new Blob(['zip']),
          headers: new HttpHeaders({
            'content-disposition': 'attachment; filename="nostos-notes-2026-10-24.zip"',
          }),
        }),
      ),
  ),
};

const cloudAuthServiceMock = {
  getSession: vi.fn(() =>
    of({
      authenticated: true,
      accountState: 'Active' as const,
      account: {
        id: '1e4df713-1a34-4fc7-9a90-c45169256845',
        displayName: 'Reader',
        email: 'reader@example.test',
      },
    }),
  ),
  logout: vi.fn(),
};

const cloudEntryServiceMock = {
  actionPending: signal(false),
  actionError: signal<string | null>(null),
  firstRunImportPending: signal(false),
  importPortableArchive: vi.fn(async () => {}),
  finishFirstRunAfterImport: vi.fn(),
  showAccountDeletionPending: vi.fn(),
};

const accountDeletionStatus: CloudAccountDeletionStatus = {
  state: 'GracePeriod',
  gracePeriodDays: 14,
  requestedAtUtc: '2026-10-01T12:00:00Z',
  eligibleAtUtc: '2026-10-15T12:00:00Z',
  completedAtUtc: null,
  canCancel: true,
  portableExportUrl: '/api/portability/export',
};

const cloudAccountDeletionServiceMock = {
  getStatus: vi.fn(() => of(accountDeletionStatus)),
  requestDeletion: vi.fn(() => of(accountDeletionStatus)),
  cancelDeletion: vi.fn(() => of({ ...accountDeletionStatus, state: 'Cancelled' })),
};

const cloudAiRefillServiceMock = {
  getUsage: vi.fn((): Observable<CloudManagedAiUsage> => of(managedAiUsage)),
};

/** A reachable catalogue address, as the server reports it behind its proxy. */
const remoteInfo: OpdsInfo = {
  enabled: true,
  catalogUrl: 'https://omenhub.example.ts.net:5215/opds/',
  urlSource: 'request',
  localOnly: false,
};

const managedDisabled: ManagedOpdsAccess = {
  enabled: false,
  username: null,
  password: null,
  createdAtUtc: null,
  rotatedAtUtc: null,
  revokedAtUtc: null,
};

const managedEnabled: ManagedOpdsAccess = {
  enabled: true,
  username: 'reader-example',
  password: null,
  createdAtUtc: '2026-09-24T17:00:00Z',
  rotatedAtUtc: '2026-09-24T17:00:00Z',
  revokedAtUtc: null,
};

const managedIssued: ManagedOpdsAccess = {
  ...managedEnabled,
  password: 'one-time-reader-password',
};

const managedRotated: ManagedOpdsAccess = {
  ...managedEnabled,
  password: 'replacement-reader-password',
  rotatedAtUtc: '2026-09-24T18:00:00Z',
};

const opdsServiceMock = {
  getInfo: vi.fn(() => of(remoteInfo)),
  getManagedAccess: vi.fn((): Observable<ManagedOpdsAccess> => of(managedDisabled)),
  enableManagedAccess: vi.fn((): Observable<ManagedOpdsAccess> => of(managedIssued)),
  rotateManagedPassword: vi.fn((): Observable<ManagedOpdsAccess> => of(managedRotated)),
  revokeManagedAccess: vi.fn(
    (): Observable<ManagedOpdsAccess> =>
      of({
        ...managedEnabled,
        enabled: false,
        password: null,
        revokedAtUtc: '2026-09-24T19:00:00Z',
      }),
  ),
};

/**
 * Effective AI provider settings. The LLM's key is stored server-side; the
 * voice key comes from the server environment. Both password fields must still
 * render empty — the API never returns a key.
 */
const aiProviderSettings: AiProviderSettings = {
  llm: {
    enabled: true,
    baseUrl: 'http://omenhub:20128/v1',
    model: 'qwen3-32b',
    hasKey: true,
    keyFromServerEnv: false,
  },
  stt: {
    enabled: false,
    baseUrl: 'http://omenhub:20128',
    model: 'groq/whisper-large-v3-turbo',
    hasKey: true,
    keyFromServerEnv: true,
  },
  embedding: {
    enabled: false,
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    model: 'alibaba/qwen3-embedding-0-6b',
    hasKey: false,
    keyFromServerEnv: false,
  },
  alignmentTranscription: {
    enabled: true,
    baseUrl: 'https://transcription.example/v1',
    model: 'alignment-whisper',
    hasKey: true,
    keyFromServerEnv: false,
    useVoiceTranscription: true,
    apiStyle: 'openai-multipart',
  },
};

const aiProviderServiceMock = {
  get: vi.fn((): Observable<AiProviderSettings> => of(aiProviderSettings)),
  update: vi.fn(
    (_update: AiProviderUpdate): Observable<AiProviderSettings> => of(aiProviderSettings),
  ),
  loadModels: vi.fn(
    (_request: AiProviderModelsRequest): Observable<AiProviderModelsResponse> =>
      of({ models: ['qwen3-32b', 'gpt-4o'] }),
  ),
  test: vi.fn(
    (_request: AiProviderTestRequest): Observable<AiProviderTestResult> =>
      of({ ok: true, detail: 'Reached the endpoint.' }),
  ),
};

/**
 * One enabled and one disabled source, as the management view sees them
 * (issue #774). Fresh objects per call so a test can mutate one without
 * leaking into the next.
 */
function providerSettingsFixture(): ProviderSettingsItem[] {
  return [
    {
      id: 'gutenberg',
      displayName: 'Project Gutenberg',
      description: 'Public-domain ebooks in many languages.',
      capabilities: ['search', 'ebookacquisition'],
      rightsNotice: 'Public domain in the USA (Project Gutenberg)',
      enabled: true,
      enabledByDefault: true,
    },
    {
      id: 'wikisource',
      displayName: 'Wikisource',
      description: 'Transcribed public-domain texts in many languages.',
      capabilities: ['search'],
      rightsNotice: null,
      enabled: false,
      enabledByDefault: true,
    },
  ];
}

const providerSettingsServiceMock = {
  list: vi.fn((): Observable<ProviderSettingsResponse> =>
    of({ providers: providerSettingsFixture() })),
  setEnabled: vi.fn(
    (providerId: string, enabled: boolean): Observable<ProviderSettingsItem> =>
      of({ ...providerSettingsFixture().find((p) => p.id === providerId)!, enabled }),
  ),
};

const backupServiceMock = {
  getStatus: vi.fn((): Observable<BackupStatus> =>
    of({
      isEnabled: false,
      provider: 'Local',
      lastBackupAt: null,
      lastBackupStatus: null,
      includeBookFiles: true,
      intervalHours: 168,
      maxBackups: 3,
    }),
  ),
  getSettings: vi.fn(() =>
    of({
      isEnabled: false,
      provider: 'Local',
      includeBookFiles: true,
      intervalHours: 168,
      maxBackups: 3,
    }),
  ),
  getHistory: vi.fn(() => of([])),
  updateSettings: vi.fn(() => of({})),
  triggerBackup: vi.fn(() => of({ status: 'Completed', sizeBytes: 0 })),
  getDownloadUrl: vi.fn(() => ''),
  importExisting: vi.fn(() => of([])),
  restore: vi.fn(() => of({ success: true, message: 'Restored.' })),
  deleteBackup: vi.fn(() => of(null)),
  getProgress: vi.fn(() => of({})),
};

/**
 * The assistant's server availability, driven by the test. Real requests are
 * covered by `AssistantStatusService`'s own spec; here the card only needs the
 * answer to change.
 */
const assistantStatusMock = {
  available: signal(true),
  ensureLoaded: vi.fn(),
  refresh: vi.fn(),
};

const mcpAccessTokensServiceMock = {
  list: vi.fn(() => of({ canCreate: true, apps: [] })),
  createToken: vi.fn(),
  revoke: vi.fn(),
  oauthStatus: vi.fn(() => of({ enabled: false, connectorUrl: null, requests: [] })),
  approveRequest: vi.fn(),
  denyRequest: vi.fn(),
};

const calibreImportServiceMock = {
  isOpen: signal(false),
  open: vi.fn(),
};

const carrelServiceMock = {
  devices: vi.fn(() => of({ devices: [] })),
  revoke: vi.fn(() => of(undefined as void)),
  findPending: vi.fn(),
  approve: vi.fn(),
  deny: vi.fn(),
};

const externalMediaServiceMock = {
  status: vi.fn(() =>
    of({
      configured: true,
      mounted: true,
      linkedBooks: 0,
      scan: { status: 'idle', startedAt: null, finishedAt: null, examined: 0, total: 0, error: null },
    }),
  ),
  scan: vi.fn(() =>
    of({
      scan: { status: 'idle', startedAt: null, finishedAt: null, examined: 0, total: 0, error: null },
      summary: null,
      items: [],
      matchingItems: 0,
      unsupportedSamples: [],
      missing: [],
    }),
  ),
  importState: vi.fn(() =>
    of({ status: 'idle', startedAt: null, finishedAt: null, total: 0, completed: 0, current: null, outcomes: [] }),
  ),
};

describe('SettingsComponent backup-only surface', () => {
  let fixture: ComponentFixture<SettingsComponent>;
  const routeQuery = new Map<string, string>();
  const routeParamMap = new BehaviorSubject(convertToParamMap({}));
  const routeStub = {
    queryParamMap: routeParamMap.asObservable(),
    snapshot: {
      data: { manageLibraryPage: false },
      get queryParamMap() {
        return routeParamMap.value;
      },
    },
  };

  async function configure(): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [SettingsComponent],
      providers: [
        { provide: ActivatedRoute, useValue: routeStub },
        { provide: Router, useValue: routerMock },
        { provide: BackupService, useValue: backupServiceMock },
        { provide: OpdsService, useValue: opdsServiceMock },
        { provide: ToastService, useValue: toastMock },
        { provide: AssistantStatusService, useValue: assistantStatusMock },
        { provide: AiProviderService, useValue: aiProviderServiceMock },
        { provide: ProviderSettingsService, useValue: providerSettingsServiceMock },
        { provide: DeploymentCapabilitiesService, useValue: capabilitiesServiceMock },
        { provide: CloudAiRefillService, useValue: cloudAiRefillServiceMock },
        { provide: CloudAuthService, useValue: cloudAuthServiceMock },
        { provide: CloudEntryService, useValue: cloudEntryServiceMock },
        { provide: CloudAccountDeletionService, useValue: cloudAccountDeletionServiceMock },
        { provide: PortableLibraryService, useValue: portableLibraryServiceMock },
        { provide: ManagedBackupsService, useValue: managedBackupsServiceMock },
        { provide: ExternalMediaService, useValue: externalMediaServiceMock },
        { provide: CalibreImportService, useValue: calibreImportServiceMock },
        { provide: McpConnectedAppsService, useValue: mcpAccessTokensServiceMock },
        { provide: CarrelService, useValue: carrelServiceMock },
        { provide: ReadwiseService, useValue: readwiseServiceMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SettingsComponent);
    fixture.detectChanges();
  }

  function openManageLibraryPage(
    requestedCapabilities?: DeploymentCapabilities,
    queryParams: Record<string, string> = {},
  ): void {
    const capabilities = fixture.componentInstance.deploymentCapabilities();
    if (requestedCapabilities) {
      capabilitiesGetMock.mockReturnValue(of(requestedCapabilities));
    } else if (capabilities) {
      capabilitiesGetMock.mockReturnValue(of(capabilities));
    }
    fixture.destroy();
    routeStub.snapshot.data.manageLibraryPage = true;
    routeQuery.clear();
    for (const [key, value] of Object.entries(queryParams)) routeQuery.set(key, value);
    routeParamMap.next(convertToParamMap(Object.fromEntries(routeQuery)));
    fixture = TestBed.createComponent(SettingsComponent);
    fixture.detectChanges();
  }

  beforeEach(async () => {
    routeStub.snapshot.data.manageLibraryPage = false;
    routeQuery.clear();
    routeParamMap.next(convertToParamMap({}));
    localStorage.clear();
    cloudEntryServiceMock.actionPending.set(false);
    cloudEntryServiceMock.actionError.set(null);
    cloudEntryServiceMock.firstRunImportPending.set(false);
    cloudEntryServiceMock.importPortableArchive.mockClear();
    cloudEntryServiceMock.finishFirstRunAfterImport.mockClear();
    cloudEntryServiceMock.showAccountDeletionPending.mockClear();
    cloudAccountDeletionServiceMock.getStatus.mockClear();
    cloudAccountDeletionServiceMock.requestDeletion.mockClear();
    cloudAccountDeletionServiceMock.requestDeletion.mockReturnValue(of(accountDeletionStatus));
    cloudAccountDeletionServiceMock.cancelDeletion.mockClear();
    capabilitiesServiceMock.reset();
    capabilitiesGetMock.mockClear();
    capabilitiesGetMock.mockReturnValue(of(selfHostedCapabilities));
    managedBackupsServiceMock.getBackups.mockClear();
    managedBackupsServiceMock.getBackups.mockReturnValue(of(managedBackupListing));
    managedBackupsServiceMock.restore.mockClear();
    managedBackupsServiceMock.restore.mockReturnValue(
      of({
        backupId: managedBackupListing.backups[0].id,
        restoredAtUtc: '2026-10-09T14:00:00Z',
      }),
    );
    portableLibraryServiceMock.exportArchive.mockClear();
    portableLibraryServiceMock.exportArchive.mockReturnValue(
      of(
        new HttpResponse({
          body: new Blob(['portable']),
          headers: new HttpHeaders({
            'content-disposition': 'attachment; filename="nostos-export-test.nostos"',
          }),
        }),
      ),
    );
    cloudAuthServiceMock.getSession.mockClear();
    cloudAuthServiceMock.getSession.mockReturnValue(
      of({
        authenticated: true,
        accountState: 'Active',
        account: {
          id: '1e4df713-1a34-4fc7-9a90-c45169256845',
          displayName: 'Reader',
          email: 'reader@example.test',
        },
      }),
    );
    cloudAuthServiceMock.logout.mockClear();
    cloudAiRefillServiceMock.getUsage.mockClear();
    cloudAiRefillServiceMock.getUsage.mockReturnValue(of(managedAiUsage));
    opdsServiceMock.getInfo.mockClear();
    opdsServiceMock.getInfo.mockReturnValue(of(remoteInfo));
    opdsServiceMock.getManagedAccess.mockClear();
    opdsServiceMock.getManagedAccess.mockReturnValue(of(managedDisabled));
    opdsServiceMock.enableManagedAccess.mockClear();
    opdsServiceMock.enableManagedAccess.mockReturnValue(of(managedIssued));
    opdsServiceMock.rotateManagedPassword.mockClear();
    opdsServiceMock.rotateManagedPassword.mockReturnValue(of(managedRotated));
    opdsServiceMock.revokeManagedAccess.mockClear();
    opdsServiceMock.revokeManagedAccess.mockReturnValue(
      of({
        ...managedEnabled,
        enabled: false,
        password: null,
        revokedAtUtc: '2026-09-24T19:00:00Z',
      }),
    );
    toastMock.error.mockClear();
    toastMock.success.mockClear();
    assistantStatusMock.available.set(true);
    assistantStatusMock.refresh.mockClear();
    aiProviderServiceMock.get.mockClear();
    aiProviderServiceMock.get.mockReturnValue(of(aiProviderSettings));
    aiProviderServiceMock.update.mockClear();
    aiProviderServiceMock.update.mockReturnValue(of(aiProviderSettings));
    aiProviderServiceMock.loadModels.mockClear();
    aiProviderServiceMock.loadModels.mockReturnValue(
      of<AiProviderModelsResponse>({ models: ['qwen3-32b', 'gpt-4o'] }),
    );
    aiProviderServiceMock.test.mockClear();
    aiProviderServiceMock.test.mockReturnValue(
      of<AiProviderTestResult>({ ok: true, detail: 'Reached the endpoint.' }),
    );
    providerSettingsServiceMock.list.mockClear();
    providerSettingsServiceMock.list.mockReturnValue(
      of<ProviderSettingsResponse>({ providers: providerSettingsFixture() }),
    );
    providerSettingsServiceMock.setEnabled.mockClear();
    providerSettingsServiceMock.setEnabled.mockImplementation(
      (providerId: string, enabled: boolean) =>
        of({ ...providerSettingsFixture().find((p) => p.id === providerId)!, enabled }),
    );

    await configure();
  });

  afterEach(() => {
    localStorage.clear();
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it('switches settings surfaces locally without hash navigation', () => {
    const nav = fixture.debugElement.queryAll(By.css('.settings-nav-item'));
    expect(
      nav.map((item) =>
        item.query(By.css('.settings-nav-copy')).nativeElement.textContent.trim(),
      ),
    ).toEqual(['General', 'Library', 'Import', 'Assistant', 'AI connections', 'Backups & data']);
    expect(
      Array.from(fixture.nativeElement.querySelectorAll('.settings-nav-label')).map((label) =>
        ((label as HTMLElement).textContent ?? '').trim(),
      ),
    ).toEqual(['Preferences', 'This server']);
    expect(fixture.componentInstance.activeSettingsSection()).toBe('general');
    expect(fixture.nativeElement.querySelector('#general').hidden).toBe(false);
    expect(fixture.nativeElement.querySelector('#assistant').hidden).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('.settings-nav a').length).toBe(0);

    const hashBefore = window.location.hash;
    nav[3].nativeElement.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('assistant');
    expect(fixture.nativeElement.querySelector('#general').hidden).toBe(true);
    expect(fixture.nativeElement.querySelector('#assistant').hidden).toBe(false);
    expect(window.location.hash).toBe(hashBefore);
  });

  it('mirrors the open section to ?section= so it survives a reload', () => {
    routerMock.navigate.mockClear();
    navItem('Assistant').click();

    expect(routerMock.navigate).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ queryParams: { section: 'assistant' }, replaceUrl: true }),
    );
  });

  it('opens the section a ?section= link names', () => {
    routeParamMap.next(convertToParamMap({ section: 'assistant' }));
    fixture.detectChanges();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('assistant');
    expect(fixture.nativeElement.querySelector('#assistant').hidden).toBe(false);
  });

  it('sends ?section=backups to the Backups & data route', () => {
    routerMock.navigate.mockClear();
    routeParamMap.next(convertToParamMap({ section: 'backups' }));
    fixture.detectChanges();

    expect(routerMock.navigate).toHaveBeenCalledWith(
      ['/settings/library'],
      expect.objectContaining({ replaceUrl: true }),
    );
  });

  it('ignores a ?section= link to a section this deployment does not have', () => {
    routeParamMap.next(convertToParamMap({ section: 'account' }));
    fixture.detectChanges();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('general');
  });

  it('loads book providers when the tab opens and lists enabled and disabled sources', () => {
    expect(providerSettingsServiceMock.list).not.toHaveBeenCalled();

    const tab = navItem('Library');
    tab.click();
    fixture.detectChanges();

    expect(providerSettingsServiceMock.list).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.activeSettingsSection()).toBe('library');
    expect((fixture.nativeElement.querySelector('#library') as HTMLElement).hidden).toBe(
      false,
    );

    const card = fixture.nativeElement.querySelector(
      '[data-testid="book-providers-card"]',
    ) as HTMLElement;
    expect(card.textContent).toContain('Project Gutenberg');
    expect(card.textContent).toContain('Wikisource');
    expect(card.textContent).toContain('Public-domain ebooks in many languages.');
    expect(providerToggle('gutenberg').checked).toBe(true);
    expect(providerToggle('wikisource').checked).toBe(false);
    expect(providerToggle('gutenberg').getAttribute('aria-label')).toBe(
      'Disable Project Gutenberg',
    );
    expect(providerToggle('wikisource').getAttribute('aria-label')).toBe('Enable Wikisource');

    // Reopening a successfully loaded tab does not re-fetch.
    tab.click();
    fixture.detectChanges();
    expect(providerSettingsServiceMock.list).toHaveBeenCalledTimes(1);
  });

  it('toggling a source calls setEnabled and shows the server answer', () => {
    openProviders();
    providerSettingsServiceMock.setEnabled.mockReturnValue(
      of({ ...providerSettingsFixture()[0], enabled: false }),
    );

    const toggle = providerToggle('gutenberg');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(providerSettingsServiceMock.setEnabled).toHaveBeenCalledWith('gutenberg', false);
    expect(providerToggle('gutenberg').checked).toBe(false);
    expect(providerToggle('gutenberg').getAttribute('aria-label')).toBe(
      'Enable Project Gutenberg',
    );
  });

  it('reverts the checkbox and toasts when a save fails', () => {
    openProviders();
    const result = new Subject<ProviderSettingsItem>();
    providerSettingsServiceMock.setEnabled.mockReturnValue(result);

    const toggle = providerToggle('gutenberg');
    expect(toggle.checked).toBe(true);

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);

    result.error(new Error('nope'));
    fixture.detectChanges();

    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-label')).toBe('Disable Project Gutenberg');
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(
      fixture.nativeElement.querySelector('[data-testid="book-providers-save-failed"]'),
    ).toBeTruthy();
  });

  it('renders an in-place error when the provider list fails to load and retries on reopen', () => {
    providerSettingsServiceMock.list.mockReturnValue(throwError(() => new Error('down')));
    openProviders();

    expect(
      fixture.nativeElement.querySelector('[data-testid="book-providers-load-failed"]'),
    ).toBeTruthy();
    expect(providerSettingsServiceMock.list).toHaveBeenCalledTimes(1);

    // Leaving and reopening retries rather than leaving the tab stuck.
    navItem('General').click();
    fixture.detectChanges();
    navItem('Library').click();
    fixture.detectChanges();

    expect(providerSettingsServiceMock.list).toHaveBeenCalledTimes(2);
  });

  function navItem(label: string): HTMLButtonElement {
    const items = Array.from(
      fixture.nativeElement.querySelectorAll('.settings-nav-item'),
    ) as HTMLButtonElement[];
    return items.find((item) => (item.textContent ?? '').trim() === label)!;
  }

  function providerToggle(id: string): HTMLInputElement {
    return fixture.nativeElement.querySelector(
      `[data-testid="provider-toggle-${id}"]`,
    ) as HTMLInputElement;
  }

  function openProviders(): void {
    navItem('Library').click();
    fixture.detectChanges();
  }

  it('keeps Settings as a quiet utility surface without redundant page or section marketing', () => {
    expect(fixture.nativeElement.querySelector('.settings-header')).toBeNull();
    expect(fixture.nativeElement.querySelector('.settings-overview')).toBeNull();

    const pageText = (fixture.nativeElement.textContent ?? '').replace(/\s+/g, ' ');
    expect(pageText).not.toContain('Shape the quiet systems behind your reading space.');
    expect(pageText).not.toContain('Keep your library safe and reachable.');

    expect(fixture.nativeElement.querySelector('#general-heading')?.textContent.trim()).toBe(
      'General',
    );

    const activeNav = fixture.nativeElement.querySelector(
      '.settings-nav-item.is-active',
    ) as HTMLElement;
    expect(activeNav.textContent?.replace(/\s+/g, ' ').trim()).toBe('General');
    expect(activeNav.querySelector('small')).toBeNull();
  });

  it('does not show or load Cloud account controls in self-hosted mode', () => {
    const navText = fixture.nativeElement.querySelector('.settings-nav')?.textContent ?? '';
    expect(navText).not.toContain('Account');
    expect(fixture.nativeElement.querySelector('[data-testid="cloud-account-settings"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="cloud-account-management-link"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="cloud-account-deletion-row"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="managed-ai-refill-link"]')).toBeNull();
    expect(cloudAuthServiceMock.getSession).not.toHaveBeenCalled();
    expect(cloudAccountDeletionServiceMock.requestDeletion).not.toHaveBeenCalled();
  });

  it('keeps account deletion hidden in Cloud when its server capability is absent or off', () => {
    capabilitiesServiceMock.setCapabilities(cloudCapabilities);
    fixture.detectChanges();
    const accountTab = Array.from(
      fixture.nativeElement.querySelectorAll('.settings-nav-item'),
    ).find((item: any) => (item.textContent ?? '').includes('Account')) as HTMLButtonElement;
    accountTab.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="cloud-account-settings"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="cloud-account-deletion-row"]')).toBeNull();
    expect(cloudAccountDeletionServiceMock.requestDeletion).not.toHaveBeenCalled();
  });

  it('shows the deletion control only when the Cloud host advertises the capability', () => {
    capabilitiesServiceMock.setCapabilities({
      ...cloudCapabilities,
      supportsAccountDeletion: true,
    });
    fixture.detectChanges();
    const accountTab = Array.from(
      fixture.nativeElement.querySelectorAll('.settings-nav-item'),
    ).find((item: any) => (item.textContent ?? '').includes('Account')) as HTMLButtonElement;
    accountTab.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="cloud-account-deletion-row"]')).not.toBeNull();
    expect(cloudAccountDeletionServiceMock.requestDeletion).not.toHaveBeenCalled();
  });

  it('keeps SelfHosted local backup settings and never requests managed backups when the capability is off', () => {
    openManageLibraryPage(selfHostedCapabilities);

    expect(fixture.nativeElement.querySelector('#manage-library-protect-heading')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="managed-backups-card"]')).toBeNull();
    expect(managedBackupsServiceMock.getBackups).not.toHaveBeenCalled();
  });

  it('warns when automatic backup is off and the last backup is old, and Turn on enables it', () => {
    const old = new Date(Date.now() - 70 * 86_400_000).toISOString();
    backupServiceMock.getStatus.mockReturnValueOnce(
      of({
        isEnabled: false,
        provider: 'Local',
        lastBackupAt: old,
        lastBackupStatus: 'Completed',
        includeBookFiles: true,
        intervalHours: 168,
        maxBackups: 3,
      }),
    );
    backupServiceMock.getStatus.mockReturnValueOnce(
      of({
        isEnabled: false,
        provider: 'Local',
        lastBackupAt: old,
        lastBackupStatus: 'Completed',
        includeBookFiles: true,
        intervalHours: 168,
        maxBackups: 3,
      }),
    );
    backupServiceMock.updateSettings.mockClear();
    backupServiceMock.updateSettings.mockReturnValueOnce(
      of({ isEnabled: true, provider: 'Local', includeBookFiles: true, intervalHours: 168, maxBackups: 3 }),
    );
    openManageLibraryPage(selfHostedCapabilities);
    const warning = fixture.nativeElement.querySelector('[data-testid="backup-warning"]') as HTMLElement;
    expect(warning.textContent).toContain('Automatic backup is off. The last backup was 70 days ago.');
    (warning.querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(backupServiceMock.updateSettings).toHaveBeenCalledWith({ isEnabled: true });
    expect(fixture.nativeElement.querySelector('[data-testid="backup-warning"]')?.textContent).toContain(
      'older than your schedule allows',
    );
  });

  it('shows no backup warning on a fresh SelfHosted install', () => {
    openManageLibraryPage(selfHostedCapabilities);
    expect(fixture.nativeElement.querySelector('[data-testid="backup-warning"]')).toBeNull();
  });

  it('summarises Cloud nightly backups and keeps the restore list collapsed until asked', () => {
    managedBackupsServiceMock.getBackups.mockReturnValue(
      of({
        ...managedBackupListing,
        backups: [
          ...managedBackupListing.backups,
          { ...managedBackupListing.backups[0], id: 'nightly-backup-0', createdAtUtc: '2026-10-06T00:30:00Z' },
        ],
      }),
    );
    openManageLibraryPage({
      ...cloudCapabilities,
      supportsManagedBackups: true,
      supportsManagedBackupRestore: true,
    });

    const card = fixture.nativeElement.querySelector(
      '[data-testid="managed-backups-card"]',
    ) as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('Nightly backups');
    expect(card.textContent).toContain('up to 14 days');
    expect(
      card.querySelector('[data-testid="managed-backups-latest"]')?.textContent,
    ).toContain('Last backup 7 Oct 2026');
    expect(card.textContent).not.toContain('Archive');
    expect(card.textContent).not.toContain('protected media');
    expect(card.textContent).not.toContain('Completed');
    expect(card.querySelectorAll('[data-testid="managed-backup"]')).toHaveLength(0);

    const toggle = card.querySelector(
      '[data-testid="managed-backups-toggle"]',
    ) as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    fixture.detectChanges();

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(card.querySelectorAll('[data-testid="managed-backup"]')).toHaveLength(2);
    const restoreButtons = card.querySelectorAll(
      '[data-testid="managed-backup-restore"]',
    );
    expect(restoreButtons).toHaveLength(2);
    expect(restoreButtons[0].textContent).toContain('Restore');
    expect(managedBackupsServiceMock.restore).not.toHaveBeenCalled();
    expect(managedBackupsServiceMock.getBackups).toHaveBeenCalledTimes(1);
  });

  it('shows only the last backup, with no list or Restore action, when the host cannot restore', () => {
    openManageLibraryPage({
      ...cloudCapabilities,
      supportsManagedBackups: true,
      supportsManagedBackupRestore: false,
    });

    const card = fixture.nativeElement.querySelector('[data-testid="managed-backups-card"]');
    expect(card).not.toBeNull();
    expect(card.querySelector('[data-testid="managed-backups-latest"]')).not.toBeNull();
    expect(card.querySelector('[data-testid="managed-backups-toggle"]')).toBeNull();
    expect(card.querySelectorAll('[data-testid="managed-backup"]')).toHaveLength(0);
    expect(card.querySelector('[data-testid="managed-backup-restore"]')).toBeNull();

    section(fixture, ManagedBackupsSettingsComponent).requestManagedRestore('nightly-backup-1');
    expect(section(fixture, ManagedBackupsSettingsComponent).pendingManagedRestore()).toBeNull();
    expect(managedBackupsServiceMock.restore).not.toHaveBeenCalled();
  });

  it('does not expose managed restore in SelfHosted mode', () => {
    openManageLibraryPage();
    fixture.detectChanges();

    expect(managedBackupsServiceMock.getBackups).not.toHaveBeenCalled();
    expect(
      fixture.nativeElement.querySelector('[data-testid="managed-backups-card"]'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-testid="managed-backup-restore"]'),
    ).toBeNull();
    expect(managedBackupsServiceMock.restore).not.toHaveBeenCalled();
  });

  it('requires destructive confirmation before calling restore', () => {

    openManageLibraryPage({
      ...cloudCapabilities,
      supportsManagedBackups: true,
      supportsManagedBackupRestore: true,
    });

    const component = section(fixture, ManagedBackupsSettingsComponent);
    component.requestManagedRestore('nightly-backup-1');
    fixture.detectChanges();

    expect(managedBackupsServiceMock.restore).not.toHaveBeenCalled();
    expect(component.pendingManagedRestore()).toBe('nightly-backup-1');

    const dialog = fixture.nativeElement.querySelector(
      '.confirm-modal-card',
    ) as HTMLElement;

    expect(dialog.textContent).toContain('Replace your current library');
    expect(dialog.textContent).toContain('Restore library');

    component.cancelManagedRestore();

    expect(component.pendingManagedRestore()).toBeNull();
    expect(managedBackupsServiceMock.restore).not.toHaveBeenCalled();
  });

  it('blocks duplicate submissions and dismissal while restoring', () => {

    const pending = new Subject<{
      backupId: string;
      restoredAtUtc: string;
    }>();

    managedBackupsServiceMock.restore.mockReturnValue(
      pending.asObservable(),
    );

    openManageLibraryPage({
      ...cloudCapabilities,
      supportsManagedBackups: true,
      supportsManagedBackupRestore: true,
    });

    const component = section(fixture, ManagedBackupsSettingsComponent);
    component.requestManagedRestore('nightly-backup-1');
    component.confirmManagedRestore();
    component.confirmManagedRestore();
    component.cancelManagedRestore();

    fixture.detectChanges();

    expect(managedBackupsServiceMock.restore).toHaveBeenCalledTimes(1);
    expect(managedBackupsServiceMock.restore).toHaveBeenCalledWith(
      'nightly-backup-1',
      { confirm: true },
    );
    expect(component.managedRestoreBusy()).toBe(true);
    expect(component.pendingManagedRestore()).toBe('nightly-backup-1');

    const status = fixture.nativeElement.querySelector(
      '[data-testid="managed-restore-progress"]',
    ) as HTMLElement;

    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).not.toMatch(/\d+%/u);

    component.managedBackupsExpanded.set(true);
    fixture.detectChanges();

    const button = fixture.nativeElement.querySelector(
      '[data-testid="managed-backup-restore"]',
    ) as HTMLButtonElement;

    expect(button.disabled).toBe(true);
  });

  it('keeps unknown restore outcomes visible and prevents retry', () => {

    managedBackupsServiceMock.restore.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 0 })),
    );

    openManageLibraryPage({
      ...cloudCapabilities,
      supportsManagedBackups: true,
      supportsManagedBackupRestore: true,
    });

    const component = section(fixture, ManagedBackupsSettingsComponent);
    component.requestManagedRestore('nightly-backup-1');
    component.confirmManagedRestore();
    fixture.detectChanges();

    expect(component.managedRestoreBusy()).toBe(false);
    expect(component.managedRestoreUncertain()).toBe(true);
    expect(component.managedRestoreError()).toContain(
      'may already have been replaced',
    );

    component.requestManagedRestore('nightly-backup-1');

    expect(component.pendingManagedRestore()).toBeNull();
    expect(managedBackupsServiceMock.restore).toHaveBeenCalledTimes(1);

    const error = fixture.nativeElement.querySelector(
      '[data-testid="managed-restore-error"]',
    ) as HTMLElement;

    expect(error.getAttribute('role')).toBe('alert');
  });

  it('reports verified rejection without treating it as an unknown outcome', () => {

    managedBackupsServiceMock.restore.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 422 })),
    );

    openManageLibraryPage({
      ...cloudCapabilities,
      supportsManagedBackups: true,
      supportsManagedBackupRestore: true,
    });

    const component = section(fixture, ManagedBackupsSettingsComponent);
    component.requestManagedRestore('nightly-backup-1');
    component.confirmManagedRestore();

    expect(component.managedRestoreBusy()).toBe(false);
    expect(component.managedRestoreUncertain()).toBe(false);
    expect(component.managedRestoreError()).toContain(
      'failed staged restore verification',
    );
  });

  it('shows the authenticated Cloud identity and signs out through the BFF', () => {
    capabilitiesGetMock.mockReturnValue(of(cloudCapabilities));
    render();

    expect(cloudAuthServiceMock.getSession).toHaveBeenCalledTimes(1);
    const accountTab = Array.from(
      fixture.nativeElement.querySelectorAll('.settings-nav-item'),
    ).find((item: any) => (item.textContent ?? '').includes('Account')) as HTMLButtonElement | undefined;
    expect(accountTab).toBeTruthy();

    accountTab!.click();
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector(
      '[data-testid="cloud-account-settings"]',
    ) as HTMLElement;
    expect(card.textContent).toContain('Reader');
    expect(card.textContent).toContain('reader@example.test');

    const manageAccount = card.querySelector(
      '[data-testid="cloud-account-management-link"]',
    ) as HTMLAnchorElement;
    expect(manageAccount.textContent).toContain('Manage account & billing');
    expect(manageAccount.href).toBe('https://nostos.page/account');
    expect(manageAccount.target).toBe('_blank');

    const signOut = Array.from(card.querySelectorAll('button')).find((button: any) =>
      (button.textContent ?? '').includes('Sign out'),
    ) as HTMLButtonElement;
    signOut.click();

    expect(cloudAuthServiceMock.logout).toHaveBeenCalledTimes(1);
  });

  it('links the AGPL licence and the source code', () => {
    fixture.detectChanges();

    const note = fixture.nativeElement.querySelector('[data-testid="settings-license-note"]');
    const hrefs = Array.from(note.querySelectorAll('a')).map((a) => (a as HTMLAnchorElement).href);
    expect(hrefs).toEqual([
      'https://www.gnu.org/licenses/agpl-3.0.html',
      'https://github.com/Christian-Gennari/Nostos',
    ]);
  });

  it('renders the General surface with a working Light/Dark choice', () => {
    fixture.componentInstance.setSettingsSection('general');
    fixture.detectChanges();

    const headers = fixture.debugElement
      .queryAll(By.css('.card-header h2'))
      .map((h) => h.nativeElement.textContent.trim());
    expect(headers).toContain('Colour theme');

    const options = fixture.debugElement.queryAll(By.css('.theme-card'));
    expect(
      options.map((o) => o.nativeElement.querySelector('strong')?.textContent.trim()),
    ).toEqual(['Follow system', 'Light', 'Sepia', 'Mist', "Writer's Study", 'Dark']);

    // Follows the system by default; in a test environment matchMedia reports
    // no dark preference, so the day theme (Light) is on.
    expect(options[0].nativeElement.classList.contains('is-active')).toBe(true);
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();

    options[5].nativeElement.click();
    fixture.detectChanges();

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('nostos.theme')).toBe('dark');
  });

  it('offers the day and night themes only while following the system (#1074)', () => {
    const slots = () => fixture.debugElement.query(By.css('[data-testid="theme-slots"]'));
    expect(slots()).not.toBeNull();
    const day = slots().queryAll(By.css('[data-testid="theme-day"] .seg-opt'));
    expect(day.map((o) => o.nativeElement.textContent.trim())).toEqual(['Light', 'Sepia']);
    const night = slots().queryAll(By.css('[data-testid="theme-night"] .seg-opt'));
    expect(night.map((o) => o.nativeElement.textContent.trim())).toEqual(['Mist', "Writer's Study", 'Dark']);

    day[1].nativeElement.click();
    fixture.detectChanges();
    expect(localStorage.getItem('nostos.theme.day')).toBe('sepia');
    expect(document.documentElement.getAttribute('data-palette')).toBe('sepia');

    section(fixture, ThemeSettingsComponent).setTheme('mist');
    fixture.detectChanges();
    expect(slots()).toBeNull();
    expect(document.documentElement.getAttribute('data-palette')).toBe('mist');

    section(fixture, ThemeSettingsComponent).setTheme('system');
    section(fixture, ThemeSettingsComponent).setDayTheme('light');
    fixture.detectChanges();
    expect(document.documentElement.hasAttribute('data-palette')).toBe(false);
  });

  it('moves between theme cards with the arrow keys, as one radio group', () => {
    const cards = () => fixture.debugElement.queryAll(By.css('.theme-card')).map((c) => c.nativeElement as HTMLElement);
    expect(cards().filter((c) => c.tabIndex === 0)).toHaveLength(1);
    cards()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(cards()[1].getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem('nostos.theme')).toBe('light');
    section(fixture, ThemeSettingsComponent).setTheme('system');
  });

  it('reverts to light and clears the attribute when Light is chosen', () => {
    section(fixture, ThemeSettingsComponent).setTheme('dark');
    fixture.detectChanges();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    section(fixture, ThemeSettingsComponent).setTheme('light');
    fixture.detectChanges();
    // Removing the attribute (not setting 'light') keeps `:root` the single
    // owner of the light values.
    expect(document.documentElement.getAttribute('data-theme')).toBeNull();
    expect(localStorage.getItem('nostos.theme')).toBe('light');
  });

  it('keeps the backup delete question open and busy until the server answers', () => {
    openManageLibraryPage();
    const component = section(fixture, LocalBackupSettingsComponent);
    const answer = new Subject<null>();
    backupServiceMock.deleteBackup.mockReturnValueOnce(answer.asObservable());

    component.pendingBackupDelete.set('b1');
    component.confirmBackupDelete();
    expect(component.deletingBackup()).toBe(true);
    component.cancelBackupDelete();
    expect(component.pendingBackupDelete()).toBe('b1');

    answer.error(new Error('offline'));
    expect(component.deletingBackup()).toBe(false);
    expect(component.pendingBackupDelete()).toBe('b1');
    expect(toastMock.error).toHaveBeenCalledWith('Could not delete the backup');

    backupServiceMock.deleteBackup.mockReturnValueOnce(of(null));
    component.confirmBackupDelete();
    expect(component.pendingBackupDelete()).toBeNull();
    expect(toastMock.success).toHaveBeenCalledWith('Backup deleted');
  });

  it('keeps the backup restore question open and busy until the server answers', () => {
    openManageLibraryPage();
    const component = section(fixture, LocalBackupSettingsComponent);
    const answer = new Subject<{ success: boolean; message: string }>();
    backupServiceMock.restore.mockReturnValueOnce(answer.asObservable());

    component.pendingRestore.set('b1');
    component.confirmRestore();
    expect(component.restoring()).toBe(true);
    expect(component.pendingRestore()).toBe('b1');
    component.cancelRestore();
    expect(component.pendingRestore()).toBe('b1');

    answer.next({ success: true, message: 'Restored.' });
    answer.complete();
    expect(component.restoring()).toBe(false);
    expect(component.pendingRestore()).toBeNull();
    expect(toastMock.success).toHaveBeenCalledWith('Restored.');
  });

  it('shows no owner-only controls or owner API calls while capabilities are loading', () => {
    const pending = new Subject<DeploymentCapabilities>();
    capabilitiesGetMock.mockReturnValueOnce(pending.asObservable());
    backupServiceMock.getStatus.mockClear();
    backupServiceMock.getSettings.mockClear();
    backupServiceMock.getHistory.mockClear();
    opdsServiceMock.getInfo.mockClear();
    aiProviderServiceMock.get.mockClear();

    render();

    expect(
      fixture.nativeElement.querySelector('[data-testid="settings-capabilities-loading"]'),
    ).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[data-testid="ai-provider-settings-card"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('#library')).toBeNull();
    expect(backupServiceMock.getStatus).not.toHaveBeenCalled();
    expect(backupServiceMock.getSettings).not.toHaveBeenCalled();
    expect(backupServiceMock.getHistory).not.toHaveBeenCalled();
    expect(opdsServiceMock.getInfo).not.toHaveBeenCalled();
    expect(aiProviderServiceMock.get).not.toHaveBeenCalled();
  });

  it('fails closed when the capability manifest cannot be loaded', () => {
    capabilitiesGetMock.mockReturnValueOnce(
      throwError(() => new Error('capabilities offline')),
    );
    backupServiceMock.getStatus.mockClear();
    backupServiceMock.getSettings.mockClear();
    backupServiceMock.getHistory.mockClear();
    opdsServiceMock.getInfo.mockClear();
    aiProviderServiceMock.get.mockClear();

    render();

    expect(
      fixture.nativeElement.querySelector('[data-testid="settings-capabilities-error"]'),
    ).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[data-testid="ai-provider-settings-card"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('#library')).toBeNull();
    expect(backupServiceMock.getStatus).not.toHaveBeenCalled();
    expect(backupServiceMock.getSettings).not.toHaveBeenCalled();
    expect(backupServiceMock.getHistory).not.toHaveBeenCalled();
    expect(opdsServiceMock.getInfo).not.toHaveBeenCalled();
    expect(aiProviderServiceMock.get).not.toHaveBeenCalled();
  });

  it('keeps Cloud Library settings for managed e-reader access without server-owner plumbing', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    backupServiceMock.getStatus.mockClear();
    backupServiceMock.getSettings.mockClear();
    backupServiceMock.getHistory.mockClear();
    opdsServiceMock.getInfo.mockClear();
    opdsServiceMock.getManagedAccess.mockClear();
    aiProviderServiceMock.get.mockClear();

    render();

    expect(fixture.componentInstance.deploymentCapabilities()?.deploymentMode).toBe('Cloud');
    expect(fixture.componentInstance.activeSettingsSection()).toBe('general');
    expect(
      fixture.debugElement
        .queryAll(By.css('.settings-nav-copy'))
        .map((item) => item.nativeElement.textContent.trim()),
    ).toEqual(['General', 'Library', 'Import', 'Assistant', 'Backups & data', 'Account']);
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="settings-nav-infrastructure-label"]')
        ?.textContent.trim(),
    ).toBe('Your account');

    expect(fixture.nativeElement.querySelector('#connections')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="ereader-access-card"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[data-testid="ai-provider-settings-card"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('#ai-llm-base-url')).toBeNull();
    expect(fixture.nativeElement.querySelector('#ai-llm-model')).toBeNull();
    expect(fixture.nativeElement.querySelector('#ai-llm-api-key')).toBeNull();
    expect(fixture.nativeElement.querySelector('#ai-stt-base-url')).toBeNull();
    expect(fixture.nativeElement.querySelector('#ai-stt-model')).toBeNull();
    expect(fixture.nativeElement.querySelector('#ai-stt-api-key')).toBeNull();

    const pageText = (fixture.nativeElement.textContent ?? '').replace(/\s+/g, ' ');
    expect(pageText).toContain('E-reader access');
    expect(pageText).toContain('never your Nostos account password');
    expect(pageText).not.toContain('Import from disk');
    expect(pageText).not.toContain('Tailscale');
    expect(pageText).not.toContain('Opds:Enabled');
    expect(pageText).not.toContain(aiProviderSettings.llm.baseUrl);

    expect(backupServiceMock.getStatus).not.toHaveBeenCalled();
    expect(backupServiceMock.getSettings).not.toHaveBeenCalled();
    expect(backupServiceMock.getHistory).not.toHaveBeenCalled();
    expect(opdsServiceMock.getInfo).toHaveBeenCalledTimes(1);
    expect(opdsServiceMock.getManagedAccess).toHaveBeenCalledTimes(1);
    expect(aiProviderServiceMock.get).not.toHaveBeenCalled();
  });

  it('keeps qualitative Ask Nostos usage state and hands refill management to the account site', () => {
    expect(fixture.nativeElement.querySelector('[data-testid="managed-ai-usage-card"]')).toBeNull();
    expect(cloudAiRefillServiceMock.getUsage).not.toHaveBeenCalled();

    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    render();

    const card = fixture.nativeElement.querySelector(
      '[data-testid="managed-ai-usage-card"]',
    ) as HTMLElement;
    const text = (card.textContent ?? '').replace(/\s+/g, ' ').trim();
    const refillLink = card.querySelector(
      '[data-testid="managed-ai-refill-link"]',
    ) as HTMLAnchorElement;

    expect(card).not.toBeNull();
    expect(text).toContain('Your included Ask Nostos allowance is nearly used.');
    expect(text).toContain('Renews 1 Oct 2026.');
    expect(text).not.toContain('AI refill balance');
    expect(text).not.toContain('refill capacity');
    expect(card.querySelectorAll('.setting-row').length).toBe(1);
    expect(card.querySelectorAll('a[href]').length).toBe(1);
    expect(refillLink.textContent).toContain('Manage on nostos.page');
    expect(text).not.toContain('Add refill');
    expect(text).not.toContain('Paddle');
    expect(card.querySelector('[data-testid="ai-refill-pack"]')).toBeNull();
    expect(refillLink.href).toBe('https://nostos.page/account');
    expect(cloudAiRefillServiceMock.getUsage).toHaveBeenCalledTimes(1);
  });

  it('fails closed for refill usage when usage metering is not advertised', () => {
    capabilitiesGetMock.mockReturnValueOnce(
      of({ ...cloudCapabilities, usageMeteringAvailable: false }),
    );
    render();

    expect(fixture.nativeElement.querySelector('[data-testid="managed-ai-usage-card"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="managed-ai-refill-link"]')).toBeNull();
    expect(cloudAiRefillServiceMock.getUsage).not.toHaveBeenCalled();
  });

  it('offers External media only when the server reports the capability', () => {
    externalMediaServiceMock.status.mockClear();
    capabilitiesGetMock.mockReturnValueOnce(
      of({ ...selfHostedCapabilities, supportsExternalMediaLibraries: true }),
    );

    render();

    const nav = fixture.nativeElement.querySelector('[data-testid="settings-nav-external"]') as HTMLButtonElement;
    expect(nav.textContent).toContain('External media');
    nav.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('external');
    expect(fixture.nativeElement.querySelector('[data-testid="external-media-card"]')).toBeTruthy();
    expect(externalMediaServiceMock.status).toHaveBeenCalled();
  });

  it('shows no External media entry and asks the server nothing without the capability', () => {
    externalMediaServiceMock.status.mockClear();

    for (const capabilities of [selfHostedCapabilities, cloudCapabilities]) {
      capabilitiesGetMock.mockReturnValueOnce(of(capabilities));
      render();

      expect(fixture.nativeElement.querySelector('[data-testid="settings-nav-external"]')).toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="external-media-card"]')).toBeNull();
      fixture.destroy();
    }
    expect(externalMediaServiceMock.status).not.toHaveBeenCalled();
  });

  it('offers the Calibre import as a help line in the drop zone, and hides it on Cloud', () => {
    render();
    navItem('Import').click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="import-calibre-card"]')).toBeNull();
    const calibre = fixture.nativeElement.querySelector(
      '[data-testid="import-help-calibre"]',
    ) as HTMLElement;
    expect(calibre).toBeTruthy();
    expect(calibre.textContent).toContain('The Calibre library folder this server can see.');

    (calibre.querySelector('[aria-expanded]') as HTMLButtonElement).click();
    fixture.detectChanges();
    calibreImportServiceMock.open.mockClear();
    (calibre.querySelector('[data-testid="import-help-calibre-open"]') as HTMLButtonElement).click();
    expect(calibreImportServiceMock.open).toHaveBeenCalled();
    fixture.destroy();

    capabilitiesGetMock.mockReturnValue(of(cloudCapabilities));
    render();
    navItem('Import').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="import-help-calibre"]')).toBeNull();
  });

  it('offers the Calibre upload on Cloud when the host advertises it', () => {
    capabilitiesGetMock.mockReturnValue(of({ ...cloudCapabilities, supportsCalibreUpload: true }));
    render();
    navItem('Import').click();
    fixture.detectChanges();

    const calibre = fixture.nativeElement.querySelector(
      '[data-testid="import-help-calibre"]',
    ) as HTMLElement;
    expect(calibre).toBeTruthy();
    expect(calibre.textContent).toContain('A zip of your Calibre library');
    fixture.destroy();
    capabilitiesGetMock.mockReturnValue(of(selfHostedCapabilities));
  });

  it('offers Connected apps when the server keeps a record of them', () => {
    mcpAccessTokensServiceMock.list.mockClear();
    capabilitiesGetMock.mockReturnValueOnce(
      of({ ...selfHostedCapabilities, supportsMcpConnectedApps: true }),
    );

    render();

    const nav = fixture.nativeElement.querySelector('[data-testid="settings-nav-apps"]') as HTMLButtonElement;
    expect(nav.textContent).toContain('Connected apps');
    nav.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('apps');
    expect(fixture.nativeElement.querySelector('[data-testid="connected-apps-card"]')).toBeTruthy();
    expect(mcpAccessTokensServiceMock.list).toHaveBeenCalled();
  });

  it('offers Connected apps on Cloud too once Cloud advertises it', () => {
    capabilitiesGetMock.mockReturnValueOnce(
      of({ ...cloudCapabilities, supportsMcpConnectedApps: true }),
    );

    render();

    expect(fixture.nativeElement.querySelector('[data-testid="settings-nav-apps"]')).toBeTruthy();
  });

  it('hides Connected apps and asks for nothing without the capability', () => {
    mcpAccessTokensServiceMock.list.mockClear();

    for (const capabilities of [selfHostedCapabilities, cloudCapabilities, { ...cloudCapabilities, supportsMcpConnectedApps: false }]) {
      capabilitiesGetMock.mockReturnValueOnce(of(capabilities));
      render();

      expect(fixture.nativeElement.querySelector('[data-testid="settings-nav-apps"]')).toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="connected-apps-card"]')).toBeNull();
      fixture.destroy();
    }
    expect(mcpAccessTokensServiceMock.list).not.toHaveBeenCalled();
  });

  it('offers Devices when the server serves the Carrel Sync Protocol', () => {
    capabilitiesGetMock.mockReturnValueOnce(
      of({ ...selfHostedCapabilities, supportsCarrelDevices: true }),
    );

    render();

    const nav = fixture.nativeElement.querySelector('[data-testid="settings-nav-devices"]') as HTMLButtonElement;
    expect(nav.textContent).toContain('Companions');
    nav.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('devices');
    expect(fixture.nativeElement.querySelector('[data-testid="carrel-devices-card"]')).toBeTruthy();
    expect(carrelServiceMock.devices).toHaveBeenCalled();
  });

  it('hides Devices and asks for nothing without the capability', () => {
    for (const capabilities of [selfHostedCapabilities, cloudCapabilities]) {
      capabilitiesGetMock.mockReturnValueOnce(of(capabilities));
      render();

      expect(fixture.nativeElement.querySelector('[data-testid="settings-nav-devices"]')).toBeNull();
      expect(fixture.nativeElement.querySelector('[data-testid="carrel-devices-card"]')).toBeNull();
      fixture.destroy();
    }
  });

  it('keeps Cloud Backups & data available for portable export without e-reader access', () => {
    capabilitiesGetMock.mockReturnValueOnce(
      of({ ...cloudCapabilities, supportsEreaderAccess: false }),
    );
    opdsServiceMock.getInfo.mockClear();
    opdsServiceMock.getManagedAccess.mockClear();

    render();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('general');
    expect(
      fixture.debugElement
        .queryAll(By.css('.settings-nav-copy'))
        .map((item) => item.nativeElement.textContent.trim()),
    ).toEqual(['General', 'Library', 'Import', 'Assistant', 'Backups & data', 'Account']);
    expect(fixture.nativeElement.querySelector('[data-testid="manage-library-open"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.manage-library-groups')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="ereader-access-card"]')).toBeNull();
    expect(opdsServiceMock.getInfo).not.toHaveBeenCalled();
    expect(opdsServiceMock.getManagedAccess).not.toHaveBeenCalled();

    openManageLibraryPage();
    expect(fixture.nativeElement.querySelector('[data-testid="cloud-portable-export-card"]')).toBeTruthy();
  });

  it('offers one Cloud export action and keeps it out of SelfHosted settings', () => {
    expect(fixture.nativeElement.querySelector('[data-testid="cloud-portable-export-card"]')).toBeNull();

    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    render();
    openManageLibraryPage();

    const card = fixture.nativeElement.querySelector(
      '[data-testid="cloud-portable-export-card"]',
    ) as HTMLElement;
    const action = card.querySelector(
      '[data-testid="cloud-portable-export-action"]',
    ) as HTMLButtonElement;

    expect(card.textContent).toContain('one library archive (.nostos)');
    expect(card.textContent).toContain('stored EPUB, PDF, and audiobook files');
    expect(action.textContent).toContain('Export all my Nostos data');
  });

  it('shows export progress and completes the download through the portability service', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    const pending = new Subject<HttpEvent<Blob>>();
    portableLibraryServiceMock.exportArchive.mockReturnValueOnce(pending.asObservable());
    render();
    openManageLibraryPage();

    const component = section(fixture, PortableExportSettingsComponent);
    const saveSpy = vi
      .spyOn(
        component as unknown as {
          savePortableArchive: (blob: Blob | null, disposition: string | null) => void;
        },
        'savePortableArchive',
      )
      .mockImplementation(() => {});

    const action = fixture.nativeElement.querySelector(
      '[data-testid="cloud-portable-export-action"]',
    ) as HTMLButtonElement;
    action.click();
    fixture.detectChanges();

    expect(portableLibraryServiceMock.exportArchive).toHaveBeenCalledTimes(1);
    expect(action.disabled).toBe(true);
    expect(
      fixture.nativeElement.querySelector('.portable-export-status')?.textContent,
    ).toContain('Preparing your archive');

    pending.next({
      type: HttpEventType.DownloadProgress,
      loaded: 50,
      total: 100,
    });
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('.portable-export-status')?.textContent,
    ).toContain('50%');

    const blob = new Blob(['portable']);
    pending.next(
      new HttpResponse({
        body: blob,
        headers: new HttpHeaders({
          'content-disposition': 'attachment; filename="nostos-export-test.nostos"',
        }),
      }),
    );
    pending.complete();
    fixture.detectChanges();

    expect(saveSpy).toHaveBeenCalledWith(
      blob,
      'attachment; filename="nostos-export-test.nostos"',
    );
    expect(component.portableExportBusy()).toBe(false);
    expect(component.portableExportProgress()).toBeNull();
    expect(toastMock.success).toHaveBeenCalledWith('Your Nostos export is ready');
  });

  it('leaves a clear inline error when Cloud export fails', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    portableLibraryServiceMock.exportArchive.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server error' })),
    );
    render();
    openManageLibraryPage();

    const action = fixture.nativeElement.querySelector(
      '[data-testid="cloud-portable-export-action"]',
    ) as HTMLButtonElement;
    action.click();
    fixture.detectChanges();

    const error = fixture.nativeElement.querySelector(
      '.portable-export-status.is-error',
    ) as HTMLElement;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain('Your data was not changed');
    expect(section(fixture, PortableExportSettingsComponent).portableExportBusy()).toBe(false);
    expect(toastMock.error).toHaveBeenCalledWith('Could not export your Nostos data');
  });

  it('offers notes as Markdown on SelfHosted and Cloud alike', () => {
    for (const capabilities of [selfHostedCapabilities, cloudCapabilities]) {
      capabilitiesGetMock.mockReturnValueOnce(of(capabilities));
      render();
      openManageLibraryPage(capabilities);

      const card = fixture.nativeElement.querySelector(
        '[data-testid="markdown-notes-export-card"]',
      ) as HTMLElement;
      expect(card).toBeTruthy();
      expect(card.textContent).toContain('Notes as Markdown');
      expect(card.textContent).toContain('cannot be imported back');
      expect(
        (card.querySelector('[data-testid="markdown-notes-export-writings"]') as HTMLInputElement).checked,
      ).toBe(true);
      fixture.destroy();
    }
  });

  it('downloads the notes zip, with or without writings', () => {
    portableLibraryServiceMock.exportNotesMarkdown.mockClear();
    render();
    openManageLibraryPage();

    const component = section(fixture, NotesExportSettingsComponent);
    const saveSpy = vi
      .spyOn(component as unknown as { saveDownload: (blob: Blob, name: string) => void }, 'saveDownload')
      .mockImplementation(() => {});

    const writings = fixture.nativeElement.querySelector(
      '[data-testid="markdown-notes-export-writings"]',
    ) as HTMLInputElement;
    writings.click();
    fixture.detectChanges();
    (fixture.nativeElement.querySelector('[data-testid="markdown-notes-export-action"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(portableLibraryServiceMock.exportNotesMarkdown).toHaveBeenCalledWith(false);
    expect(saveSpy).toHaveBeenCalledWith(expect.any(Blob), 'nostos-notes-2026-10-24.zip');
    expect(component.notesExportBusy()).toBe(false);
    expect(toastMock.success).toHaveBeenCalledWith('Your notes are ready.');
  });

  it('says plainly when the notes export fails', () => {
    portableLibraryServiceMock.exportNotesMarkdown.mockReturnValueOnce(
      throwError(() => new HttpErrorResponse({ status: 500, statusText: 'Server error' })),
    );
    render();
    openManageLibraryPage();

    (fixture.nativeElement.querySelector('[data-testid="markdown-notes-export-action"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('[data-testid="markdown-notes-export-card"]') as HTMLElement;
    const error = card.querySelector('.portable-export-status.is-error') as HTMLElement;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain('Nothing was changed');
    expect(section(fixture, NotesExportSettingsComponent).notesExportBusy()).toBe(false);
  });

  it('keeps the Cloud voice toggle as product intent instead of provider configuration', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    aiProviderServiceMock.update.mockClear();
    render();

    const toggle = fixture.nativeElement.querySelector(
      '[data-testid="managed-voice-transcription-toggle"]',
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(TestBed.inject(LibraryPreferencesService).assistantVoiceEnabled()).toBe(false);
    expect(aiProviderServiceMock.update).not.toHaveBeenCalled();
  });

  it('offers Backups & data as one nav entry and keeps its cards off the other sections', () => {
    const entries = fixture.nativeElement.querySelectorAll('[data-testid="manage-library-open"]');
    expect(entries).toHaveLength(1);
    expect((entries[0] as HTMLElement).textContent).toContain('Backups & data');
    expect(fixture.nativeElement.querySelector('.manage-library-groups')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="ereader-access-card"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[data-testid="import-drop-card"]')).toBeTruthy();
  });

  it('offers a reading history import from Goodreads and StoryGraph', () => {
    navItem('Import').click();
    fixture.detectChanges();

    const dropZone = fixture.nativeElement.querySelector('[data-testid="import-drop-zone"]') as HTMLElement;
    expect(dropZone).toBeTruthy();
    expect(dropZone.textContent).toContain('Drop an export here, or choose a file');
    expect(dropZone.querySelector('[data-testid="import-help-goodreads"]')?.textContent).toContain(
      'My Books → Import and export',
    );
    expect(dropZone.querySelector('[data-testid="import-help-storygraph"]')?.textContent).toContain(
      'Manage Account → Export StoryGraph Library',
    );
  });

  it('opens Apple Books steps from a link', () => {
    const highlightImport = TestBed.inject(HighlightImportService);
    const open = vi.spyOn(highlightImport, 'open');
    routerMock.navigate.mockClear();
    routeParamMap.next(convertToParamMap({ section: 'import', open: 'applebooks' }));
    fixture.detectChanges();

    expect(open).toHaveBeenCalledWith('applebooks');
    expect(fixture.componentInstance.activeSettingsSection()).toBe('import');
    expect(routerMock.navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { open: null } }));
  });

  it('gathers every way into Nostos under Import, as help rather than buttons', () => {
    navItem('Import').click();
    fixture.detectChanges();

    const section = fixture.nativeElement.querySelector('[data-testid="settings-import-section"]') as HTMLElement;
    expect(section.hidden).toBe(false);
    expect(section.querySelector('[data-testid="import-drop-zone-button"]')?.tagName).toBe('BUTTON');

    const help = Array.from(section.querySelectorAll('[data-testid^="import-help-"]')).map((row) =>
      row.getAttribute('data-testid'),
    );
    for (const id of ['kobo', 'koreader', 'kindle', 'applebooks', 'readwise', 'goodreads', 'storygraph']) {
      expect(help).toContain(`import-help-${id}`);
    }
    expect(section.querySelector('[data-testid="highlight-import-action"]')).toBeNull();
    expect(section.querySelector('[data-testid="import-action-reading-history"]')).toBeNull();
    expect(section.querySelector('[data-testid="import-action-archive"]')).toBeNull();

    const highlightImport = TestBed.inject(HighlightImportService);
    const open = vi.spyOn(highlightImport, 'open');
    const appleBooks = section.querySelector('[data-testid="import-help-applebooks"]') as HTMLElement;
    (appleBooks.querySelector('[aria-expanded]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (appleBooks.querySelector('[data-testid="import-help-applebooks-open"]') as HTMLButtonElement).click();
    expect(open).toHaveBeenCalledWith('applebooks');
  });

  it('offers the Readwise export API from its help line, beside the CSV steps', () => {
    navItem('Import').click();
    fixture.detectChanges();

    const entry = fixture.nativeElement.querySelector('[data-testid="import-help-readwise"]') as HTMLElement;
    expect(entry.textContent).toContain('Export a CSV, or connect with a token');
    (entry.querySelector('[aria-expanded]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(entry.textContent).toContain('In Readwise, open Export and choose CSV');
    const connect = entry.querySelector('[data-testid="readwise-connect"]') as HTMLButtonElement;
    expect(connect).not.toBeNull();
    expect(connect.textContent).toContain('Connect with a token');
    expect(entry.querySelector('[data-testid="readwise-import-now"]')).toBeNull();
  });

  it('offers the Nostos archive in the same drop zone when the host imports one', () => {
    capabilitiesGetMock.mockReturnValue(
      of({ ...selfHostedCapabilities, supportsLibraryMigration: true }),
    );
    fixture.destroy();
    fixture = TestBed.createComponent(SettingsComponent);
    fixture.detectChanges();
    navItem('Import').click();
    fixture.detectChanges();

    const section = fixture.nativeElement.querySelector('[data-testid="settings-import-section"]') as HTMLElement;
    expect(section.querySelector('[data-testid="import-help-archive"]')).not.toBeNull();
    expect(section.textContent).toContain('A .nostos archive exported from another Nostos.');
  });

  it('describes Backups & data for this deployment and marks it as the open section', () => {
    openManageLibraryPage();

    expect(
      fixture.nativeElement.querySelector('[data-testid="manage-library-summary"]')?.textContent,
    ).toContain('Backups help you recover this self-hosted installation.');
    expect(
      fixture.nativeElement.querySelector('.settings-nav-item.is-active')?.textContent.trim(),
    ).toBe('Backups & data');
  });

  it('returns from Backups & data to another section by route', () => {
    openManageLibraryPage();
    routerMock.navigate.mockClear();
    navItem('Assistant').click();

    expect(routerMock.navigate).toHaveBeenCalledWith(['/settings'], {
      queryParams: { section: 'assistant' },
    });
  });

  it('opens the dedicated Backups & data route from its nav entry', () => {
    routerMock.navigate.mockClear();
    fixture.nativeElement
      .querySelector('[data-testid="manage-library-open"]')
      .click();

    expect(routerMock.navigate).toHaveBeenCalledWith(['/settings/library']);
  });

  it('shows the legacy Cloud import on the selected first-run Manage library route', async () => {
    openManageLibraryPage(cloudCapabilities, {
      action: 'import',
      source: 'first-run',
    });

    const importSection = fixture.nativeElement.querySelector(
      '[data-testid="first-run-cloud-import"]',
    ) as HTMLElement;
    expect(importSection).toBeTruthy();
    expect(importSection).toBe(document.activeElement);
    expect(importSection.classList.contains('is-selected')).toBe(true);
    expect(importSection.querySelector('input[type="file"]')?.getAttribute('accept')).toContain(
      '.nostos',
    );

    const archive = new File(['archive'], 'library.nostos');
    await section(fixture, PortableExportSettingsComponent).importFirstRunArchive({
      target: { files: [archive], value: 'selected' },
    } as unknown as Event);

    expect(cloudEntryServiceMock.importPortableArchive).toHaveBeenCalledWith(archive);
  });

  it('focuses a pending first-run import when the route query changes in place', async () => {
    cloudEntryServiceMock.firstRunImportPending.set(true);
    openManageLibraryPage(cloudCapabilities);

    const importSection = fixture.nativeElement.querySelector(
      '[data-testid="first-run-cloud-import"]',
    ) as HTMLElement;
    expect(importSection).toBeTruthy();
    expect(document.activeElement).not.toBe(importSection);

    routeParamMap.next(convertToParamMap({ action: 'import', source: 'first-run' }));
    fixture.detectChanges();

    await vi.waitFor(() => expect(document.activeElement).toBe(importSection));
  });

  it('renders the existing Backup and Backup history cards on Backups & data', () => {
    openManageLibraryPage();
    const headers = fixture.debugElement
      .queryAll(By.css('#data .card-header h2'))
      .map((h) => h.nativeElement.textContent.trim());
    expect(headers).toContain('Backup');
    expect(headers).toContain('Backup history');
    // The dedicated page starts with its first capability-gated task group.
    expect(headers[0]).toBe('Backup');
  });

  it('keeps Backup history collapsed until the toggle is used', () => {
    backupServiceMock.getHistory.mockReturnValueOnce(
      of([
        {
          id: 'local-backup-1',
          createdAt: '2026-10-07T00:30:00Z',
          sizeBytes: 1_024,
          provider: 'Local',
          status: 'Completed',
          includeBookFiles: true,
        },
      ]) as never,
    );
    openManageLibraryPage();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const toggle = root.querySelector(
      '[data-testid="backup-history-toggle"]',
    ) as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('Show backups');
    expect(root.querySelector('#backup-history-list')).toBeNull();

    toggle.click();
    fixture.detectChanges();

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toContain('Hide backups');
    expect(root.querySelectorAll('#backup-history-list .history-item')).toHaveLength(1);
    expect(root.querySelector('#backup-history-list')?.textContent).toContain('Restore');
  });

  it('words backup statuses and tones them: In progress is neutral, Failed the one alarm', () => {
    const entry = (id: string, status: string) => ({
      id,
      createdAt: '2026-10-07T00:30:00Z',
      sizeBytes: 1_024,
      provider: 'Local',
      status,
      includeBookFiles: true,
    });
    backupServiceMock.getHistory.mockReturnValueOnce(
      of([entry('a', 'InProgress'), entry('b', 'Completed'), entry('c', 'Failed')]) as never,
    );
    openManageLibraryPage();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector('[data-testid="backup-history-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const badges = Array.from(root.querySelectorAll('#backup-history-list .history-actions [appBadge]')) as HTMLElement[];
    expect(badges.map((b) => b.textContent?.trim())).toEqual(['In progress', 'Completed', 'Failed']);
    expect(badges[0].className).not.toMatch(/danger|success/);
    expect(badges[1].className).toMatch(/success/);
    expect(badges[2].className).toMatch(/danger/);
  });

  it('exposes the automatic-backup toggle and manual backup action', () => {
    openManageLibraryPage();
    const toggles = fixture.debugElement.queryAll(By.css('input[type="checkbox"]'));
    // Automatic Backup + Include Book Files + the Reading assistant toggle (W1)
    // + the AI provider card's voice transcription and embeddings toggles,
    // and one plain checkbox: whether the notes export carries writings.
    expect(toggles.length).toBe(8);
    expect(fixture.debugElement.queryAll(By.css('label.nostos-switch')).length).toBe(7);
    const buttons = fixture.debugElement
      .queryAll(By.css('button'))
      .map((b) => b.nativeElement.textContent.trim());
    expect(buttons).toContain('Back up now');
    expect(buttons).toContain('Scan for backups');
  });

  it('uses the canonical button primitive instead of a Settings-local btn family', () => {
    expect(fixture.debugElement.queryAll(By.css('button.btn')).length).toBe(0);
    expect(fixture.debugElement.queryAll(By.css('button.nostos-button')).length).toBeGreaterThan(0);
  });

  it('asks through ConfirmModal before restoring (no direct restore)', () => {
    openManageLibraryPage();
    const component = section(fixture, LocalBackupSettingsComponent);
    backupServiceMock.restore.mockClear();

    component.restoreBackup('b1');
    expect(component.pendingRestore()).toBe('b1');
    expect(backupServiceMock.restore).not.toHaveBeenCalled();

    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.confirm-modal-card')).toBeTruthy();

    component.confirmRestore();
    expect(backupServiceMock.restore).toHaveBeenCalledWith('b1');
    expect(component.pendingRestore()).toBeNull();
  });

  it('cancelling restore performs nothing', () => {
    openManageLibraryPage();
    const component = section(fixture, LocalBackupSettingsComponent);
    backupServiceMock.restore.mockClear();

    component.restoreBackup('b1');
    component.cancelRestore();
    expect(component.pendingRestore()).toBeNull();
    expect(backupServiceMock.restore).not.toHaveBeenCalled();
  });

  it('downloads a backup from a link, without opening a window', () => {
    openManageLibraryPage();
    const component = section(fixture, LocalBackupSettingsComponent);
    backupServiceMock.getDownloadUrl.mockReturnValue('/api/backup/download/b1');
    const open = vi.spyOn(window, 'open');
    let clicked: HTMLAnchorElement | null = null;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked = this;
    });

    component.downloadBackup('b1');

    expect(open).not.toHaveBeenCalled();
    expect(clicked).not.toBeNull();
    expect(clicked!.getAttribute('href')).toBe('/api/backup/download/b1');
    expect(clicked!.hasAttribute('download')).toBe(true);
    expect(document.body.contains(clicked)).toBe(false);
    click.mockRestore();
    open.mockRestore();
  });

  it('asks through ConfirmModal before deleting a backup', () => {
    openManageLibraryPage();
    const component = section(fixture, LocalBackupSettingsComponent);
    backupServiceMock.deleteBackup.mockClear();

    component.deleteBackup('b9');
    expect(component.pendingBackupDelete()).toBe('b9');
    expect(backupServiceMock.deleteBackup).not.toHaveBeenCalled();

    component.confirmBackupDelete();
    expect(backupServiceMock.deleteBackup).toHaveBeenCalledWith('b9');
    expect(component.pendingBackupDelete()).toBeNull();
  });

  // ------------------------------------------------------------------
  // E-reader access (issue #187)
  // ------------------------------------------------------------------

  it('renders the E-reader access card with the catalogue address and one copy action', () => {
    const headers = cardHeaders();
    expect(headers).toContain('E-reader access');
    expect(
      fixture.nativeElement.querySelector('#library')?.contains(erCard()),
    ).toBe(true);

    expect(catalogUrlText()).toBe(remoteInfo.catalogUrl);

    const copy = copyButton();
    expect(copy).toBeTruthy();
    expect(copy!.textContent).toContain('Copy URL');
  });

  it('leads with plain language and keeps OPDS as the secondary protocol name', () => {
    const heading = cardHeading('E-reader access');
    expect(heading).toContain('E-reader access');
    expect(heading).not.toMatch(/OPDS/u);

    const text = cardBodyText();
    expect(text).toContain('e-reader');
    expect(text).toMatch(/OPDS catalogue/u);
  });

  it('copies the address in one action and confirms it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    installClipboard(writeText);

    copyButton()!.click();
    await flush();

    expect(writeText).toHaveBeenCalledWith(remoteInfo.catalogUrl);
    expect(section(fixture, EreaderAccessSettingsComponent).copied()).toBe(true);
    fixture.detectChanges();
    expect(copyButton()!.textContent).toContain('Copied');
    expect(toastMock.success).toHaveBeenCalled();
  });

  it('reports a refused clipboard instead of silently doing nothing', async () => {
    installClipboard(vi.fn(() => Promise.reject(new Error('denied'))));

    copyButton()!.click();
    await flush();

    expect(section(fixture, EreaderAccessSettingsComponent).copied()).toBe(false);
    expect(toastMock.error).toHaveBeenCalled();
    // The address stays on screen, selectable, as the manual fallback.
    expect(catalogUrlText()).toBe(remoteInfo.catalogUrl);
  });

  it('warns when the address is only reachable from this computer', () => {
    renderWith({
      enabled: true,
      catalogUrl: 'http://localhost:5214/opds/',
      urlSource: 'request',
      localOnly: true,
    });

    const warning = fixture.nativeElement.querySelector('.catalog-note--warning');
    expect(warning).toBeTruthy();
    expect((warning as HTMLElement).textContent).toContain('only works on this computer');

    // Still shown — a reader running on this machine can use it — but never
    // without that warning.
    expect(catalogUrlText()).toContain('localhost');
    expect(fixture.nativeElement.querySelectorAll('.catalog-note--warning').length).toBe(1);
  });

  it('offers no connection address when the server has e-reader access turned off', () => {
    renderWith({ enabled: false, catalogUrl: null, urlSource: 'request', localOnly: false });

    expect(fixture.nativeElement.querySelector('.catalog-url')).toBeNull();
    expect(copyButton()).toBeNull();
    expect(cardBodyText()).toContain('turned off');
  });

  it('says the setting could not be read rather than presenting a guess', () => {
    opdsServiceMock.getInfo.mockReturnValue(throwError(() => new Error('offline')));
    render();

    expect(cardBodyText()).toContain('Could not read this setting');
    expect(fixture.nativeElement.querySelector('.catalog-url')).toBeNull();
  });

  it('shows a loading indicator, not a blank card, while the e-reader details load', () => {
    opdsServiceMock.getInfo.mockReturnValue(new Subject<OpdsInfo>().asObservable());
    render();

    expect(erCard()?.querySelector('nostos-loading-indicator')).toBeTruthy();
    expect(cardBodyText()).not.toContain('Could not read this setting');
  });

  it('shows the managed Cloud enable state and catalogue without fabricating credentials', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    opdsServiceMock.getManagedAccess.mockReturnValueOnce(of(managedDisabled));

    render();

    expect(catalogUrlText()).toBe(remoteInfo.catalogUrl);
    expect(fixture.nativeElement.querySelector('[data-testid="managed-opds-disabled"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('[data-testid="enable-managed-opds"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.managed-opds-username')).toBeNull();
    expect(fixture.nativeElement.querySelector('.managed-opds-password')).toBeNull();
  });

  it('shows and copies a newly-created managed password only from the create response', async () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    opdsServiceMock.getManagedAccess.mockReturnValueOnce(of(managedDisabled));
    const writeText = vi.fn(() => Promise.resolve());
    installClipboard(writeText);

    render();

    (fixture.nativeElement.querySelector(
      '[data-testid="enable-managed-opds"]',
    ) as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(opdsServiceMock.enableManagedAccess).toHaveBeenCalledTimes(1);
    expect(
      (fixture.nativeElement.querySelector('.managed-opds-username') as HTMLElement).textContent,
    ).toContain(managedIssued.username);
    expect(
      (fixture.nativeElement.querySelector('.managed-opds-password') as HTMLElement).textContent,
    ).toContain(managedIssued.password);
    expect(
      fixture.nativeElement.querySelector('[data-testid="managed-opds-one-time-secret"]'),
    ).toBeTruthy();

    (fixture.nativeElement.querySelector(
      '[data-testid="copy-managed-opds-details"]',
    ) as HTMLButtonElement).click();
    await flush();

    expect(writeText).toHaveBeenCalledWith(
      `Catalogue: ${remoteInfo.catalogUrl}\nUsername: ${managedIssued.username}\nPassword: ${managedIssued.password}`,
    );
  });

  it('does not pretend it can reveal an existing managed password later', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    opdsServiceMock.getManagedAccess.mockReturnValueOnce(of(managedEnabled));

    render();

    expect(fixture.nativeElement.querySelector('.managed-opds-password')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="copy-managed-opds-details"]')).toBeNull();
    expect(cardBodyText()).toContain('password is not shown again');
    expect(cardBodyText()).toContain('regenerate it');
  });

  it('regenerates the managed password and explains that the old password stops working', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    opdsServiceMock.getManagedAccess.mockReturnValueOnce(of(managedEnabled));

    render();

    (fixture.nativeElement.querySelector(
      '[data-testid="rotate-managed-opds-password"]',
    ) as HTMLButtonElement).click();
    fixture.detectChanges();

    // Regenerating cuts off every reader on the old password, so it asks first.
    expect(opdsServiceMock.rotateManagedPassword).not.toHaveBeenCalled();
    expect(section(fixture, EreaderAccessSettingsComponent).pendingOpdsRotate()).toBe(true);
    section(fixture, EreaderAccessSettingsComponent).rotateManagedOpdsPassword();
    fixture.detectChanges();

    expect(opdsServiceMock.rotateManagedPassword).toHaveBeenCalledTimes(1);
    expect(section(fixture, EreaderAccessSettingsComponent).pendingOpdsRotate()).toBe(false);
    expect(
      (fixture.nativeElement.querySelector('.managed-opds-password') as HTMLElement).textContent,
    ).toContain(managedRotated.password);
    expect(cardBodyText()).toContain('immediately disconnects readers');
  });

  it('requires confirmation before revoking managed e-reader access', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    opdsServiceMock.getManagedAccess.mockReturnValueOnce(of(managedEnabled));

    render();

    (fixture.nativeElement.querySelector(
      '[data-testid="revoke-managed-opds"]',
    ) as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(section(fixture, EreaderAccessSettingsComponent).pendingOpdsRevoke()).toBe(true);
    expect(opdsServiceMock.revokeManagedAccess).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.confirm-modal-card')).toBeTruthy();

    section(fixture, EreaderAccessSettingsComponent).confirmManagedOpdsRevoke();
    fixture.detectChanges();

    expect(opdsServiceMock.revokeManagedAccess).toHaveBeenCalledTimes(1);
    expect(section(fixture, EreaderAccessSettingsComponent).pendingOpdsRevoke()).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="managed-opds-disabled"]')).toBeTruthy();
  });

  it('fails closed when managed credential state cannot be read', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    opdsServiceMock.getManagedAccess.mockReturnValueOnce(
      throwError(() => new Error('managed OPDS offline')),
    );

    render();

    expect(cardBodyText()).toContain('Could not read this setting');
    expect(fixture.nativeElement.querySelector('.managed-opds-username')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="enable-managed-opds"]')).toBeNull();
  });

  it('keeps the current managed state when a management request fails', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    opdsServiceMock.getManagedAccess.mockReturnValueOnce(of(managedDisabled));
    opdsServiceMock.enableManagedAccess.mockReturnValueOnce(
      throwError(() => new Error('enable failed')),
    );

    render();

    (fixture.nativeElement.querySelector(
      '[data-testid="enable-managed-opds"]',
    ) as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(toastMock.error).toHaveBeenCalledWith('Could not enable e-reader access');
    expect(fixture.nativeElement.querySelector('[data-testid="managed-opds-disabled"]')).toBeTruthy();
  });

  // ------------------------------------------------------------------
  // Reading assistant (W1)
  // ------------------------------------------------------------------

  it('renders the Ask Nostos card with the available copy and an off toggle by default', () => {
    expect(cardHeaders()).toContain('Ask Nostos');

    const card = assistantCard();
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain(
      'Read, capture and organise anywhere in Nostos. Changes are applied with Undo, or shown for review first.',
    );

    const toggle = assistantToggle();
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-disabled')).toBeNull();
    expect(toggle.checked).toBe(false);
  });

  it('records the assistant choice through the existing preferences service', () => {
    const preferences = TestBed.inject(LibraryPreferencesService);
    expect(preferences.assistantEnabled()).toBe(false);

    assistantToggle().checked = true;
    assistantToggle().dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(preferences.assistantEnabled()).toBe(true);
  });

  it('persists enabling the assistant across a reload', async () => {
    assistantToggle().checked = true;
    assistantToggle().dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(JSON.parse(localStorage.getItem(LIBRARY_PREFERENCES_STORAGE_KEY)!).assistantEnabled).toBe(
      true,
    );

    // A reload is a fresh injector reading the same localStorage.
    TestBed.resetTestingModule();
    await configure();

    expect(TestBed.inject(LibraryPreferencesService).assistantEnabled()).toBe(true);
    expect(assistantToggle().checked).toBe(true);
  });

  it('defaults the assistant toggle off for preferences stored before it existed', async () => {
    localStorage.setItem(
      LIBRARY_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        viewMode: 'list',
        sort: 'lastread',
        pageSize: 50,
        sidebarExpanded: false,
        groupByWork: false,
      }),
    );

    TestBed.resetTestingModule();
    await configure();

    const preferences = TestBed.inject(LibraryPreferencesService);
    expect(preferences.assistantEnabled()).toBe(false);
    expect(preferences.assistantVoiceEnabled()).toBe(true);
    // The older choices survive: the missing fields are not corruption.
    expect(preferences.viewMode()).toBe('list');
    expect(preferences.pageSize()).toBe(50);
    expect(assistantToggle().checked).toBe(false);
  });

  it('renders the toggle off and non-interactive when the server is unavailable', () => {
    assistantStatusMock.available.set(false);
    render();

    // The card stays visible; the supporting sentence is substituted in place.
    const card = assistantCard();
    expect(card).not.toBeNull();
    expect(card!.textContent?.replace(/\s+/g, ' ')).toContain(
      'Connect an AI provider in AI connections to turn this on.',
    );
    expect(card!.textContent).not.toContain('Read, capture and organise anywhere in Nostos');

    const toggle = assistantToggle();
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-disabled')).toBe('true');
    expect(toggle.checked).toBe(false);
    // Muted, never an alarm: the canonical switch keeps the native checkbox disabled.
    expect(toggle.closest('label.nostos-switch')).not.toBeNull();
  });

  it('links the setup hint straight to AI connections', () => {
    assistantStatusMock.available.set(false);
    render();

    const link = fixture.nativeElement.querySelector(
      '[data-testid="assistant-setup-hint"] .label-link',
    ) as HTMLAnchorElement;
    expect(link.textContent?.trim()).toBe('AI connections');
    expect(link.getAttribute('href')).toBe('/settings?section=connections');
    link.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.activeSettingsSection()).toBe('connections');
  });

  it('uses product copy for an unavailable managed Cloud assistant', () => {
    capabilitiesGetMock.mockReturnValueOnce(of(cloudCapabilities));
    assistantStatusMock.available.set(false);
    render();

    const card = assistantCard();
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain('Ask Nostos is temporarily unavailable.');
    expect(card!.textContent).not.toContain('Connect an AI provider');
  });

  it('never records a preference while the assistant is unavailable', () => {
    assistantStatusMock.available.set(false);
    render();

    const preferences = TestBed.inject(LibraryPreferencesService);
    preferences.setAssistantEnabled(false);

    // The guard is belt-and-braces behind the disabled control.
    section(fixture, AssistantSettingsComponent).setAssistantEnabled({
      target: { checked: true },
    } as unknown as Event);

    expect(preferences.assistantEnabled()).toBe(false);
  });

  it('offers no capture-wording setting: Ask Nostos saves your words as you gave them', () => {
    render();

    expect(fixture.nativeElement.querySelector('[data-testid="capture-processing-mode"]')).toBeNull();
    expect(assistantCard()!.textContent).not.toContain('Saved thought wording');
  });

  // ------------------------------------------------------------------
  // AI provider
  // ------------------------------------------------------------------

  it('renders the AI provider card with the effective values and both keys empty', () => {
    const card = aiCard();
    expect(card).not.toBeNull();

    expect(inputValue('#ai-llm-base-url')).toBe(aiProviderSettings.llm.baseUrl);
    expect(inputValue('#ai-llm-model')).toBe(aiProviderSettings.llm.model);
    expect(inputValue('#ai-stt-base-url')).toBe(aiProviderSettings.stt.baseUrl);
    expect(inputValue('#ai-stt-model')).toBe(aiProviderSettings.stt.model);

    // The API never returns a key, so neither password field may carry one.
    expect(inputValue('#ai-llm-api-key')).toBe('');
    expect(inputValue('#ai-stt-api-key')).toBe('');
    expect(input('#ai-llm-api-key').type).toBe('password');
    expect(input('#ai-stt-api-key').type).toBe('password');
  });

  it('says a key is configured, and where it comes from, without rendering it', () => {
    const llm = cardSection('ai-provider-llm');
    expect(llm.textContent).toContain('Configured');
    expect(llm.textContent).not.toContain('server environment variable');
    expect(buttonByText('ai-provider-llm', 'Clear')).toBeTruthy();

    const stt = cardSection('ai-provider-stt');
    expect(stt.textContent).toContain('using the server environment variable');
    expect(buttonByText('ai-provider-stt', 'Clear')).toBeTruthy();
  });

  it('renders the reviewed intro and field helpers on both sections', () => {
    const card = aiCard()!;
    expect(card.textContent).toContain(
      'Notes, voice recordings and book passages are sent directly to the OpenAI-compatible endpoints configured below.',
    );
    expect(card.textContent).toContain('Base URL, including /v1.');
    expect(card.textContent).toContain('Exact model name expected by the endpoint.');
    expect(card.textContent).toContain('Stored on your server. Never returned to the browser.');
    expect(card.textContent).toContain('Send voice recordings to the transcription endpoint.');
    expect(card.textContent).toContain('Enable voice transcription');
  });

  it('offers the reviewed placeholders, and calls out an already-configured key', () => {
    expect(input('#ai-llm-base-url').placeholder).toBe('https://api.openai.com/v1');
    expect(input('#ai-stt-base-url').placeholder).toBe('https://api.openai.com/v1');
    expect(input('#ai-llm-model').placeholder).toBe('e.g. gpt-4o-mini');
    expect(input('#ai-stt-model').placeholder).toBe('e.g. whisper-1');
    // Both sections have a key already (one stored, one from the environment).
    expect(input('#ai-llm-api-key').placeholder).toBe('Configured on server (leave blank to keep)');
    expect(input('#ai-stt-api-key').placeholder).toBe('Configured on server (leave blank to keep)');
  });

  it('offers the unauthenticated key placeholder when no key is configured', () => {
    aiProviderServiceMock.get.mockReturnValueOnce(
      of<AiProviderSettings>({
        llm: { enabled: false, baseUrl: '', model: '', hasKey: false, keyFromServerEnv: false },
        stt: { enabled: false, baseUrl: '', model: '', hasKey: false, keyFromServerEnv: false },
      }),
    );
    render();

    expect(input('#ai-llm-api-key').placeholder).toBe('Leave empty if unauthenticated');
    expect(input('#ai-stt-api-key').placeholder).toBe('Leave empty if unauthenticated');
  });

  it('omits apiKey when the key was never touched', () => {
    setInputValue('#ai-llm-model', 'gpt-4o');
    clickSave();

    expect(aiProviderServiceMock.update).toHaveBeenCalledTimes(1);
    const body = aiProviderServiceMock.update.mock.calls[0][0];
    expect(body.llm).toEqual({ model: 'gpt-4o' });
    expect(body.stt).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(body.llm, 'apiKey')).toBe(false);
    expect(saveStatusText()).toBe('Saved.');
  });

  it('sends apiKey: "" only after Clear, and says what will be used instead', () => {
    clickButton('ai-provider-llm', 'Clear');
    expect(llmStatusText()).toBe('Key removed. Falling back to environment variable if present.');

    clickSave();
    expect(aiProviderServiceMock.update.mock.calls[0][0].llm).toEqual({ apiKey: '' });
    expect(saveStatusText()).toBe('Saved.');
  });

  it('sends a typed key, then never leaves it in the DOM after the save', () => {
    setInputValue('#ai-llm-api-key', 'sk-typed');
    clickSave();

    expect(aiProviderServiceMock.update.mock.calls[0][0].llm).toEqual({ apiKey: 'sk-typed' });
    // The typed value is spent: a successful save re-seeds from the response,
    // which never carries a key.
    expect(inputValue('#ai-llm-api-key')).toBe('');
  });

  it('loads models into the datalist while keeping the field free-text', () => {
    aiProviderServiceMock.loadModels.mockReturnValueOnce(
      of<AiProviderModelsResponse>({ models: ['alpha', 'beta', 'gamma'] }),
    );

    clickButton('ai-provider-llm', 'Load models');

    const options = Array.from(
      fixture.nativeElement.querySelectorAll('#ai-llm-model-options option'),
    ).map((option) => (option as HTMLOptionElement).value);
    expect(options).toEqual(['alpha', 'beta', 'gamma']);
    expect(llmStatusText()).toBe('Loaded 3 models.');

    const model = input('#ai-llm-model');
    expect(model.getAttribute('list')).toBe('ai-llm-model-options');
    expect(model.readOnly).toBe(false);
    expect(model.disabled).toBe(false);
  });

  it('says so when the endpoint returns no models', () => {
    aiProviderServiceMock.loadModels.mockReturnValueOnce(
      of<AiProviderModelsResponse>({ models: [] }),
    );
    clickButton('ai-provider-llm', 'Load models');
    expect(llmStatusText()).toBe('No models returned by endpoint.');
  });

  it('renders the success detail inline after Test connection', () => {
    aiProviderServiceMock.test.mockReturnValueOnce(
      of<AiProviderTestResult>({ ok: true, detail: 'Connected. 42 models.' }),
    );
    clickButton('ai-provider-llm', 'Test connection');

    expect(aiProviderServiceMock.test.mock.calls[0][0]).toEqual({
      kind: 'llm',
      baseUrl: aiProviderSettings.llm.baseUrl,
      model: aiProviderSettings.llm.model,
      apiKey: undefined,
    });
    expect(llmStatusText()).toBe('Connected. 42 models.');
    expect(statusElement('ai-provider-llm').classList.contains('is-ok')).toBe(true);
  });

  it('renders the error inline when the test reports failure', () => {
    aiProviderServiceMock.test.mockReturnValueOnce(
      of<AiProviderTestResult>({ ok: false, error: '401 Unauthorized' }),
    );
    clickButton('ai-provider-llm', 'Test connection');

    expect(llmStatusText()).toBe('401 Unauthorized');
    expect(statusElement('ai-provider-llm').classList.contains('is-error')).toBe(true);
  });

  it('wraps a transport failure rather than showing a bare HTTP message', () => {
    aiProviderServiceMock.test.mockReturnValueOnce(
      throwError(() => ({ error: { error: 'Connection refused' } })),
    );
    clickButton('ai-provider-llm', 'Test connection');

    expect(llmStatusText()).toBe('Connection failed: Connection refused');
  });

  it('wraps a failed model lookup with the load-specific message', () => {
    aiProviderServiceMock.loadModels.mockReturnValueOnce(
      throwError(() => ({ error: { error: 'Endpoint rejected the request' } })),
    );
    clickButton('ai-provider-llm', 'Load models');

    expect(llmStatusText()).toBe('Could not load models: Endpoint rejected the request');
    expect(statusElement('ai-provider-llm').classList.contains('is-error')).toBe(true);
  });

  it('uses the reviewed in-flight label while a connection test runs', () => {
    const pending = new Subject<AiProviderTestResult>();
    aiProviderServiceMock.test.mockReturnValueOnce(pending);

    clickButton('ai-provider-llm', 'Test connection');
    expect(buttonByText('ai-provider-llm', 'Testing connection…')!.disabled).toBe(true);

    pending.next({ ok: true, detail: 'Connection verified.' });
    pending.complete();
    fixture.detectChanges();

    expect(llmStatusText()).toBe('Connection verified.');
  });

  it('sends the voice toggle as the stt section', () => {
    const toggle = fixture.nativeElement.querySelector(
      '[data-testid="voice-transcription-toggle"]',
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    clickSave();
    expect(aiProviderServiceMock.update.mock.calls[0][0]).toEqual({ stt: { enabled: true } });
  });

  it('renders alignment transcription from server defaults below voice transcription', () => {
    const section = cardSection('ai-provider-alignment');
    const voice = cardSection('ai-provider-stt');

    expect(section).not.toBeNull();
    expect(voice.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.textContent).toContain('Alignment transcription');
    expect(section.textContent).toContain('same sentence');

    const enabled = section.querySelector(
      '[data-testid="alignment-transcription-toggle"]',
    ) as HTMLInputElement;
    const useVoice = section.querySelector(
      '[data-testid="alignment-use-voice-toggle"]',
    ) as HTMLInputElement;

    expect(enabled.checked).toBe(true);
    expect(useVoice.checked).toBe(true);
    expect(section.textContent).toContain('Alignment uses your voice transcription provider.');
    expect(section.querySelector('#ai-alignment-base-url')).toBeNull();
    expect(section.querySelector('#ai-alignment-model')).toBeNull();
    expect(section.querySelector('#ai-alignment-api-key')).toBeNull();
    expect(section.querySelector('#ai-alignment-api-style')).toBeNull();
    expect(buttonByText('ai-provider-alignment', 'Test connection')).toBeTruthy();
  });

  it('shows the alignment fields when voice inheritance is turned off', () => {
    const useVoice = fixture.nativeElement.querySelector(
      '[data-testid="alignment-use-voice-toggle"]',
    ) as HTMLInputElement;

    useVoice.checked = false;
    useVoice.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(inputValue('#ai-alignment-base-url')).toBe(
      aiProviderSettings.alignmentTranscription!.baseUrl,
    );
    expect(inputValue('#ai-alignment-model')).toBe(
      aiProviderSettings.alignmentTranscription!.model,
    );
    expect(inputValue('#ai-alignment-api-key')).toBe('');
    expect(input('#ai-alignment-api-key').type).toBe('password');

    expect(fixture.nativeElement.querySelector('#ai-alignment-api-style')).not.toBeNull();
    expect(section(fixture, AiProviderSettingsComponent).aiAlignment().apiStyle).toBe('openai-multipart');
    expect(section(fixture, AiProviderSettingsComponent).alignmentApiStyleOptions).toEqual([
      { value: 'openai-multipart', label: 'OpenAI-compatible (multipart upload)' },
      { value: 'json-base64', label: 'JSON (base64 audio)' },
    ]);
    expect(cardSection('ai-provider-alignment').textContent).toContain(
      'Most transcription providers use the multipart upload format.',
    );
    expect(buttonByText('ai-provider-alignment', 'Clear')).toBeTruthy();

    useVoice.checked = true;
    useVoice.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('#ai-alignment-base-url')).toBeNull();
    expect(fixture.nativeElement.querySelector('#ai-alignment-api-style')).toBeNull();
    expect(cardSection('ai-provider-alignment').textContent).toContain(
      'Alignment uses your voice transcription provider.',
    );
  });

  it('sends alignment inheritance changes without touching the key', () => {
    const useVoice = fixture.nativeElement.querySelector(
      '[data-testid="alignment-use-voice-toggle"]',
    ) as HTMLInputElement;
    useVoice.checked = false;
    useVoice.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    clickSave();

    expect(aiProviderServiceMock.update).toHaveBeenCalledTimes(1);
    expect(aiProviderServiceMock.update.mock.calls[0][0]).toEqual({
      alignmentTranscription: {
        useVoiceTranscription: false,
        enabled: true,
        baseUrl: 'https://transcription.example/v1',
        model: 'alignment-whisper',
        apiStyle: 'openai-multipart',
      },
    });
    expect(
      Object.prototype.hasOwnProperty.call(
        aiProviderServiceMock.update.mock.calls[0][0].alignmentTranscription,
        'apiKey',
      ),
    ).toBe(false);
  });

  it('saves alignment endpoint, model, API style and enable switch without an untouched key', () => {
    const useVoice = fixture.nativeElement.querySelector(
      '[data-testid="alignment-use-voice-toggle"]',
    ) as HTMLInputElement;
    useVoice.checked = false;
    useVoice.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    setInputValue('#ai-alignment-base-url', 'https://alignment.example/v1');
    setInputValue('#ai-alignment-model', 'custom-alignment-model');

    section(fixture, AiProviderSettingsComponent).setAiAlignmentApiStyle('json-base64');
    fixture.detectChanges();

    const enabled = fixture.nativeElement.querySelector(
      '[data-testid="alignment-transcription-toggle"]',
    ) as HTMLInputElement;
    enabled.checked = false;
    enabled.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    clickSave();

    expect(aiProviderServiceMock.update.mock.calls[0][0]).toEqual({
      alignmentTranscription: {
        enabled: false,
        baseUrl: 'https://alignment.example/v1',
        model: 'custom-alignment-model',
        useVoiceTranscription: false,
        apiStyle: 'json-base64',
      },
    });
  });

  it('uses alignment key replacement and explicit clear semantics', () => {
    const useVoice = fixture.nativeElement.querySelector(
      '[data-testid="alignment-use-voice-toggle"]',
    ) as HTMLInputElement;
    useVoice.checked = false;
    useVoice.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    setInputValue('#ai-alignment-api-key', 'sk-alignment');
    clickSave();

    expect(aiProviderServiceMock.update.mock.calls[0][0]).toEqual({
      alignmentTranscription: {
        useVoiceTranscription: false,
        enabled: true,
        baseUrl: 'https://transcription.example/v1',
        model: 'alignment-whisper',
        apiStyle: 'openai-multipart',
        apiKey: 'sk-alignment',
      },
    });
    // The successful save re-seeds server state, including voice inheritance,
    // so the key field is hidden again until the toggle is turned off.
    const toggleAgain = fixture.nativeElement.querySelector(
      '[data-testid="alignment-use-voice-toggle"]',
    ) as HTMLInputElement;
    toggleAgain.checked = false;
    toggleAgain.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    clickButton('ai-provider-alignment', 'Clear');
    clickSave();

    expect(aiProviderServiceMock.update.mock.calls[1][0]).toEqual({
      alignmentTranscription: {
        useVoiceTranscription: false,
        enabled: true,
        baseUrl: 'https://transcription.example/v1',
        model: 'alignment-whisper',
        apiStyle: 'openai-multipart',
        apiKey: '',
      },
    });
  });

  it('tests the alignment provider without hidden overrides while inheriting voice', () => {
    clickButton('ai-provider-alignment', 'Test connection');

    expect(aiProviderServiceMock.test).toHaveBeenCalledTimes(1);
    expect(aiProviderServiceMock.test.mock.calls[0][0]).toEqual({
      kind: 'alignmentStt',
      baseUrl: undefined,
      model: undefined,
      apiKey: undefined,
      useVoiceTranscription: true,
      apiStyle: undefined,
    });
    expect(statusElement('ai-provider-alignment').textContent).toContain(
      'Reached the endpoint.',
    );
    expect(statusElement('ai-provider-stt')).toBeNull();
  });

  it('tests and loads models using unsaved alignment provider fields', () => {
    const useVoice = fixture.nativeElement.querySelector(
      '[data-testid="alignment-use-voice-toggle"]',
    ) as HTMLInputElement;
    useVoice.checked = false;
    useVoice.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    setInputValue('#ai-alignment-base-url', 'https://alignment.example/v1');
    setInputValue('#ai-alignment-model', 'custom-model');
    setInputValue('#ai-alignment-api-key', 'sk-unsaved');

    clickButton('ai-provider-alignment', 'Test connection');

    expect(aiProviderServiceMock.test.mock.calls[0][0]).toEqual({
      kind: 'alignmentStt',
      baseUrl: 'https://alignment.example/v1',
      model: 'custom-model',
      apiKey: 'sk-unsaved',
      useVoiceTranscription: false,
      apiStyle: 'openai-multipart',
    });

    aiProviderServiceMock.loadModels.mockReturnValueOnce(
      of<AiProviderModelsResponse>({ models: ['custom-model', 'other-model'] }),
    );
    clickButton('ai-provider-alignment', 'Load models');

    expect(aiProviderServiceMock.loadModels.mock.calls[0][0]).toEqual({
      kind: 'alignmentStt',
      baseUrl: 'https://alignment.example/v1',
      apiKey: 'sk-unsaved',
    });
    expect(
      fixture.nativeElement.querySelectorAll('#ai-alignment-model-options option').length,
    ).toBe(2);
  });

  it('hides alignment settings when the server does not expose the section', () => {
    aiProviderServiceMock.get.mockReturnValueOnce(
      of<AiProviderSettings>({
        llm: aiProviderSettings.llm,
        stt: aiProviderSettings.stt,
        embedding: aiProviderSettings.embedding,
      }),
    );
    render();

    expect(cardSection('ai-provider-alignment')).toBeNull();

    setInputValue('#ai-llm-model', 'gpt-4o');
    clickSave();

    expect(aiProviderServiceMock.update.mock.calls[0][0]).toEqual({
      llm: { model: 'gpt-4o' },
    });
  });

  it('renders the embeddings section with its effective values and an empty key', () => {
    const section = cardSection('ai-provider-embedding');
    expect(section).not.toBeNull();
    expect(section.textContent).toContain('Embeddings');
    expect(section.textContent).toContain('Ask Nostos keeps using keyword search');

    expect(inputValue('#ai-embedding-base-url')).toBe(aiProviderSettings.embedding!.baseUrl);
    expect(inputValue('#ai-embedding-model')).toBe(aiProviderSettings.embedding!.model);
    expect(inputValue('#ai-embedding-api-key')).toBe('');
    expect(input('#ai-embedding-api-key').type).toBe('password');
    expect(input('#ai-embedding-base-url').placeholder).toBe('https://api.openai.com/v1');
    expect(input('#ai-embedding-model').placeholder).toBe('e.g. text-embedding-3-small');
    // No key is configured for this section, so there is nothing to clear.
    expect(buttonByText('ai-provider-embedding', 'Clear')).toBeNull();
  });

  it('hides the embeddings section when the host does not report one', () => {
    aiProviderServiceMock.get.mockReturnValueOnce(
      of<AiProviderSettings>({ llm: aiProviderSettings.llm, stt: aiProviderSettings.stt }),
    );
    render();

    expect(cardSection('ai-provider-embedding')).toBeNull();
    expect(cardSection('ai-provider-llm')).not.toBeNull();

    setInputValue('#ai-llm-model', 'gpt-4o');
    clickSave();
    expect(aiProviderServiceMock.update.mock.calls[0][0]).toEqual({ llm: { model: 'gpt-4o' } });
  });

  it('saves the embedding endpoint, model, key and toggle as the embedding section only', () => {
    setInputValue('#ai-embedding-base-url', 'http://ollama.lan:11434/v1');
    setInputValue('#ai-embedding-model', 'qwen3-embedding:0.6b');
    setInputValue('#ai-embedding-api-key', 'sk-embedding');
    const toggle = fixture.nativeElement.querySelector(
      '[data-testid="embedding-toggle"]',
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    clickSave();

    expect(aiProviderServiceMock.update.mock.calls[0][0]).toEqual({
      embedding: {
        enabled: true,
        baseUrl: 'http://ollama.lan:11434/v1',
        model: 'qwen3-embedding:0.6b',
        apiKey: 'sk-embedding',
      },
    });
    // Re-seeded from the response: the typed key never stays in the DOM.
    expect(inputValue('#ai-embedding-api-key')).toBe('');
  });

  it('tests and loads models for the embedding kind with the unsaved field values', () => {
    aiProviderServiceMock.test.mockReturnValueOnce(
      of<AiProviderTestResult>({
        ok: true,
        detail: 'Reached alibaba/qwen3-embedding-0-6b (1024 dimensions).',
      }),
    );

    clickButton('ai-provider-embedding', 'Test connection');

    expect(aiProviderServiceMock.test.mock.calls[0][0]).toEqual({
      kind: 'embedding',
      baseUrl: aiProviderSettings.embedding!.baseUrl,
      model: aiProviderSettings.embedding!.model,
      apiKey: undefined,
    });
    const status = statusElement('ai-provider-embedding');
    expect(status.textContent).toContain('1024 dimensions');
    expect(status.classList.contains('is-ok')).toBe(true);
    // The outcome belongs to this section, not its neighbours.
    expect(statusElement('ai-provider-llm')).toBeNull();

    aiProviderServiceMock.loadModels.mockReturnValueOnce(
      of<AiProviderModelsResponse>({ models: ['alibaba/qwen3-embedding-0-6b'] }),
    );
    clickButton('ai-provider-embedding', 'Load models');

    expect(aiProviderServiceMock.loadModels.mock.calls[0][0]).toMatchObject({ kind: 'embedding' });
    expect(
      fixture.nativeElement.querySelectorAll('#ai-embedding-model-options option').length,
    ).toBe(1);
  });

  it('disables Save, Load and Test while a request is in flight', () => {
    const pending = new Subject<AiProviderModelsResponse>();
    aiProviderServiceMock.loadModels.mockReturnValueOnce(pending);

    clickButton('ai-provider-llm', 'Load models');

    expect(buttonByText('ai-provider-llm', 'Loading models…')!.disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(buttonByText('ai-provider-stt', 'Test connection')!.disabled).toBe(true);

    pending.next({ models: ['one'] });
    pending.complete();
    fixture.detectChanges();

    expect(saveButton().disabled).toBe(false);
    expect(llmStatusText()).toBe('Loaded 1 models.');
  });

  it('reports an unreadable provider setting in place instead of guessing', () => {
    aiProviderServiceMock.get.mockReturnValueOnce(throwError(() => new Error('offline')));
    render();

    const card = aiCard();
    expect(card!.textContent).toContain('Could not load the AI provider settings.');
    expect(card!.querySelector('#ai-llm-base-url')).toBeNull();
  });

  // ------------------------------------------------------------------

  function aiCard(): HTMLElement | null {
    return fixture.nativeElement.querySelector(
      '[data-testid="ai-provider-settings-card"]',
    ) as HTMLElement | null;
  }

  function cardSection(testid: string): HTMLElement {
    return fixture.nativeElement.querySelector(`[data-testid="${testid}"]`) as HTMLElement;
  }

  function input(id: string): HTMLInputElement {
    return fixture.nativeElement.querySelector(id) as HTMLInputElement;
  }

  function inputValue(id: string): string {
    return input(id).value;
  }

  function setInputValue(id: string, value: string): void {
    const element = input(id);
    element.value = value;
    element.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function buttonByText(testid: string, text: string): HTMLButtonElement | null {
    const buttons = Array.from(
      cardSection(testid).querySelectorAll('button'),
    ) as HTMLButtonElement[];
    return buttons.find((button) => (button.textContent ?? '').trim().includes(text)) ?? null;
  }

  function clickButton(testid: string, text: string): void {
    const button = buttonByText(testid, text);
    expect(button).not.toBeNull();
    button!.click();
    fixture.detectChanges();
  }

  function saveButton(): HTMLButtonElement {
    return fixture.nativeElement.querySelector(
      '[data-testid="ai-provider-save"]',
    ) as HTMLButtonElement;
  }

  function clickSave(): void {
    saveButton().click();
    fixture.detectChanges();
  }

  function statusElement(testid: string): HTMLElement {
    return cardSection(testid).querySelector('.provider-status') as HTMLElement;
  }

  function llmStatusText(): string {
    return (statusElement('ai-provider-llm').textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function saveStatusText(): string {
    const element = fixture.nativeElement.querySelector(
      '.provider-save-status',
    ) as HTMLElement | null;
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function cardHeaders(): string[] {
    return fixture.debugElement
      .queryAll(By.css('.card-header h2'))
      .map((h) => h.nativeElement.textContent.trim());
  }

  function cardHeading(title: string): string {
    return cardHeaders().find((h) => h === title) ?? '';
  }

  function assistantCard(): HTMLElement | null {
    return fixture.nativeElement.querySelector(
      '[data-testid="assistant-settings-card"]',
    ) as HTMLElement | null;
  }

  function assistantToggle(): HTMLInputElement {
    return fixture.nativeElement.querySelector(
      '[data-testid="assistant-enabled-toggle"]',
    ) as HTMLInputElement;
  }

  function erCard(): HTMLElement | null {
    const cards = Array.from(
      fixture.nativeElement.querySelectorAll('.settings-card'),
    ) as HTMLElement[];
    return (
      cards.find((c) => c.querySelector('h2')?.textContent?.trim() === 'E-reader access') ?? null
    );
  }

  function cardBodyText(): string {
    const card = erCard();
    if (!card) return '';
    const clone = card.cloneNode(true) as HTMLElement;
    clone.querySelector('h2')?.remove();
    return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function catalogUrlText(): string {
    return (erCard()?.querySelector('.catalog-url')?.textContent ?? '').trim();
  }

  function copyButton(): HTMLButtonElement | null {
    const buttons = Array.from(erCard()?.querySelectorAll('button') ?? []) as HTMLButtonElement[];
    return (
      buttons.find((b) => /Copy URL|Copied/u.test(b.textContent ?? '')) ?? null
    );
  }

  function installClipboard(writeText: (text: string) => Promise<void>): void {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
  }

  function flush(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /** Re-renders the card with a different server answer. */
  function renderWith(info: OpdsInfo): void {
    opdsServiceMock.getInfo.mockReturnValue(of(info));
    render();
  }

  /** Re-renders with whatever the mock currently answers. */
  function render(): void {
    fixture?.destroy();
    fixture = TestBed.createComponent(SettingsComponent);
    fixture.detectChanges();
  }
});

describe('SettingsComponent shared library transfer host', () => {
  const CHUNK = 4 * 1024 * 1024;
  const routeParamMap = new BehaviorSubject(convertToParamMap({}));
  let fixture: ComponentFixture<SettingsComponent>;
  let mock: MockLibraryTransferTransport;

  async function configure(
    capabilities: DeploymentCapabilities,
    options: ConstructorParameters<typeof MockLibraryTransferTransport>[0] = {},
    wrap?: (inner: MockLibraryTransferTransport) => DelegatingTransport,
  ): Promise<void> {
    TestBed.resetTestingModule();
    localStorage.clear();
    routeParamMap.next(convertToParamMap({}));
    capabilitiesServiceMock.reset();
    capabilitiesGetMock.mockClear();
    capabilitiesGetMock.mockReturnValue(of(capabilities));
    portableLibraryServiceMock.exportArchive.mockClear();
    toastMock.success.mockClear();
    toastMock.error.mockClear();

    mock = new MockLibraryTransferTransport({ chunkSizeBytes: CHUNK, ...options });
    const transport: LibraryTransferTransport = wrap ? wrap(mock) : mock;

    await TestBed.configureTestingModule({
      imports: [SettingsComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            queryParamMap: routeParamMap.asObservable(),
            snapshot: { data: { manageLibraryPage: true }, queryParamMap: routeParamMap.value },
          },
        },
        { provide: BackupService, useValue: backupServiceMock },
        { provide: OpdsService, useValue: opdsServiceMock },
        { provide: ToastService, useValue: toastMock },
        { provide: AssistantStatusService, useValue: assistantStatusMock },
        { provide: AiProviderService, useValue: aiProviderServiceMock },
        { provide: ProviderSettingsService, useValue: providerSettingsServiceMock },
        { provide: DeploymentCapabilitiesService, useValue: capabilitiesServiceMock },
        { provide: CloudAiRefillService, useValue: cloudAiRefillServiceMock },
        { provide: CloudAuthService, useValue: cloudAuthServiceMock },
        { provide: CloudEntryService, useValue: cloudEntryServiceMock },
        { provide: CloudAccountDeletionService, useValue: cloudAccountDeletionServiceMock },
        { provide: PortableLibraryService, useValue: portableLibraryServiceMock },
        { provide: ReadwiseService, useValue: readwiseServiceMock },
        { provide: LIBRARY_TRANSFER_TRANSPORT, useValue: transport },
        { provide: HASH_WORKER_FACTORY, useValue: () => null },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SettingsComponent);
    fixture.detectChanges();
  }

  function coordinator(): LibraryTransferCoordinator {
    return TestBed.inject(LibraryTransferCoordinator);
  }

  function importFlow(): LibraryImportFlowComponent {
    return fixture.debugElement.query(By.directive(LibraryImportFlowComponent))
      .componentInstance;
  }

  function testId(id: string): HTMLElement | null {
    return fixture.nativeElement.querySelector(`[data-testid="${id}"]`);
  }

  async function portableFile(): Promise<File> {
    return createFile(await portableArchiveFixture(portableManifest()));
  }

  function selectFile(file: File): void {
    importFlow().onFileSelected({
      target: { files: [file], value: 'picked' },
    } as unknown as Event);
    fixture.detectChanges();
  }

  async function waitForKind(kind: string): Promise<void> {
    await vi.waitFor(() => expect(coordinator().state().kind).toBe(kind), { timeout: 5_000 });
    fixture.detectChanges();
  }

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    fixture?.destroy();
    localStorage.removeItem(TRANSFER_RESUME_STORAGE_KEY);
    localStorage.removeItem(TRANSFER_TAB_LEASE_KEY);
    vi.useRealTimers();
  });

  it('renders the card only when migration is advertised, in both modes', async () => {
    // Capability off (every real deployment today): exactly main's surface.
    await configure(selfHostedCapabilities);
    const groupTitles = () =>
      Array.from(fixture.nativeElement.querySelectorAll('.manage-library-group-title')).map(
        (heading: any) => heading.textContent.trim(),
      );
    expect(groupTitles()).toEqual(['Protect this installation', 'Take your notes elsewhere']);
    expect(testId('library-transfer-card')).toBeNull();
    expect(testId('library-transfer-host')).toBeNull();
    expect(testId('cloud-portable-export-card')).toBeNull();
    expect(testId('cloud-portable-export-action')).toBeNull();
    expect(mock.calls.preflight).toBe(0);
    expect(mock.calls.createJob).toBe(0);
    expect(mock.calls.getJob).toBe(0);
    expect(mock.calls.uploadChunk).toBe(0);

    await configure(cloudCapabilities);
    expect(groupTitles()).toEqual(['Move to another Nostos', 'Take your notes elsewhere']);
    expect(testId('library-transfer-card')).toBeNull();
    expect(testId('library-transfer-host')).toBeNull();
    expect(testId('cloud-portable-export-card')).toBeTruthy();
    expect(testId('cloud-portable-export-action')).toBeTruthy();

    // Capability on: the shared host replaces the Cloud-only card in both modes.
    await configure({
      ...selfHostedCapabilities,
      supportsLibraryMigration: true,
      supportsSafeActivation: true,
    });
    expect(groupTitles()).toEqual([
      'Protect this installation',
      'Move to another Nostos',
      'Take your notes elsewhere',
    ]);

    const card = testId('library-transfer-card') as HTMLElement;
    expect(card).toBeTruthy();
    expect(card.getAttribute('aria-labelledby')).toBe('library-transfer-heading');
    expect(card.querySelector('#library-transfer-heading')?.textContent).toContain(
      'Move your library',
    );

    const host = testId('library-transfer-host') as HTMLElement;
    expect(host).toBeTruthy();
    expect(testId('library-export-flow')).toBeTruthy();
    expect(testId('library-import-flow')).toBeTruthy();
    expect(testId('cloud-portable-export-card')).toBeNull();
    expect(testId('cloud-portable-export-action')).toBeNull();

    // Entries are real buttons; the file input is triggered from the picker.
    expect((testId('export-start') as HTMLButtonElement).tagName).toBe('BUTTON');
    expect((testId('import-choose-file') as HTMLButtonElement).tagName).toBe('BUTTON');
    expect(
      fixture.nativeElement.querySelector('input[type="file"][data-testid="library-import-file-input"]'),
    ).toBeTruthy();
    const groups = Array.from(host.querySelectorAll('[role="group"]')).map((group) =>
      group.getAttribute('aria-label'),
    );
    expect(groups).toEqual(['Export library', 'Import library']);

    // Slice B8: the host forwards the server capability instead of hard-coding
    // false (the old gated assertion is intentionally replaced).
    expect(importFlow().supportsSafeActivation()).toBe(true);

    await configure({ ...cloudCapabilities, supportsLibraryMigration: true });
    expect(groupTitles()).toEqual(['Move to another Nostos', 'Take your notes elsewhere']);
    expect(testId('library-transfer-host')).toBeTruthy();
    expect(testId('library-export-flow')).toBeTruthy();
    expect(testId('library-import-flow')).toBeTruthy();
    expect(testId('cloud-portable-export-card')).toBeNull();
  });

  it('selects the import group when the persistent transfer indicator reopens this page', async () => {
    await configure({ ...cloudCapabilities, supportsLibraryMigration: true, supportsSafeActivation: true });

    const importEntry = testId('library-transfer-import-entry') as HTMLElement;
    expect(importEntry.classList.contains('transfer-host__entry--selected')).toBe(false);

    routeParamMap.next(convertToParamMap({ action: 'import' }));
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(importEntry.classList.contains('transfer-host__entry--selected')).toBe(true);
      expect(document.activeElement).toBe(importEntry);
    });
  });

  it('separates portable library transfer from the local operational Backup when migration is on', async () => {
    await configure({ ...selfHostedCapabilities, supportsLibraryMigration: true });

    const pageText = (fixture.nativeElement.textContent ?? '').replace(/\s+/g, ' ');
    expect(pageText).toContain(
      'Library archives are for moving your library between Nostos installations.',
    );
    expect(pageText).toContain(
      'Backups are for recovering this self-hosted installation. They are not library archives.',
    );

    const transferCard = testId('library-transfer-card') as HTMLElement;
    const backupPurpose = testId('backup-purpose') as HTMLElement;
    expect(backupPurpose).toBeTruthy();
    expect(transferCard.contains(backupPurpose)).toBe(false);

    const backupButtons = Array.from(
      fixture.nativeElement.querySelectorAll('button'),
    ).map((button: any) => (button.textContent ?? '').trim());
    expect(backupButtons).toContain('Back up now');
    expect(backupButtons).toContain('Scan for backups');
    expect(transferCard.textContent).not.toContain('Back up now');
    expect(transferCard.textContent).not.toContain('Scan for backups');
  });

  it('runs the import happy path through the Settings host with the mock transport', async () => {
    await configure({
      ...selfHostedCapabilities,
      supportsLibraryMigration: true,
      supportsSafeActivation: true,
    });
    const completed = vi.spyOn(fixture.componentInstance, 'onLibraryTransferCompleted');

    const file = await portableFile();
    selectFile(file);
    await waitForKind('ready-empty');

    // Slice B8: with safe activation advertised the empty path hands off to
    // the real controller instead of showing the gated explanation.
    expect(testId('import-activation-unavailable')).toBeNull();
    expect(mock.calls.createJob).toBe(1);
    expect(mock.uploadedChunks.length).toBeGreaterThan(0);

    await vi.waitFor(() => expect(mock.calls.activateJob).toBe(1), { timeout: 5_000 });
    const state = coordinator().state();
    const jobId = state.kind === 'ready-empty' ? state.jobId : '';
    mock.completeActivation(jobId);

    await vi.waitFor(() => expect(testId('import-completed')).toBeTruthy(), { timeout: 5_000 });
    expect(completed).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
  });

  it('shows the server current counts before a confirmed replacement', async () => {
    await configure(
      {
        ...selfHostedCapabilities,
        supportsLibraryMigration: true,
        supportsSafeActivation: true,
      },
      { destinationStatus: 'Populated', existingCounts: { books: 11, notes: 4 } },
    );

    const file = await portableFile();
    selectFile(file);
    await waitForKind('replacement-confirmation');

    // The host fetches fresh destination facts before the user confirms, so
    // the dialog shows the server's counts rather than the preflight estimate.
    await vi.waitFor(() => expect(testId('replacement-conflict')).toBeTruthy(), {
      timeout: 5_000,
    });
    expect(testId('replacement-existing')?.textContent).toContain('11 books');
    expect(mock.calls.activateJob).toBe(1);
    expect(mock.activationRequests[0]).toEqual({
      destinationRevision: 'rev-1',
      confirmReplacement: false,
    });

    (fixture.nativeElement.querySelector('.replacement-confirm') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mock.calls.activateJob).toBe(2), { timeout: 5_000 });
    expect(mock.activationRequests[1]).toEqual({
      destinationRevision: 'rev-1',
      confirmReplacement: true,
    });

    const state = coordinator().state();
    const jobId = state.kind === 'replacement-confirmation' ? state.jobId : '';
    mock.completeActivation(jobId);
    await vi.waitFor(() => expect(testId('import-completed')).toBeTruthy(), { timeout: 5_000 });
  });

  it('adopts the tab lease after leaving and re-entering Settings and releases it on completion', async () => {
    await configure(
      { ...selfHostedCapabilities, supportsLibraryMigration: true },
      {},
      (inner) => new GatedUploadTransport(inner),
    );
    const transport = TestBed.inject(LIBRARY_TRANSFER_TRANSPORT) as GatedUploadTransport;
    const lease = TestBed.inject(TransferTabLease);

    const file = await portableFile();
    selectFile(file);
    await waitForKind('uploading');
    await vi.waitFor(() => expect(transport.pending.length).toBeGreaterThan(0));
    expect(localStorage.getItem(TRANSFER_TAB_LEASE_KEY)).not.toBeNull();
    expect(lease.heartbeatActive).toBe(true);

    fixture.destroy();
    fixture = TestBed.createComponent(SettingsComponent);
    fixture.detectChanges();

    // The root-scoped coordinator still owns the transfer; the new host adopts
    // the same-tab lease and shows the running state.
    expect(coordinator().state().kind).toBe('uploading');
    expect(testId('import-uploading')).toBeTruthy();

    await transport.releaseUntil(() => coordinator().state().kind === 'ready-empty');
    await waitForKind('ready-empty');

    const state = coordinator().state();
    const jobId = state.kind === 'ready-empty' ? state.jobId : '';
    mock.setJobState(jobId, 'Completed');
    await coordinator().refreshStatus();
    await waitForKind('completed');

    expect(localStorage.getItem(TRANSFER_TAB_LEASE_KEY)).toBeNull();
    expect(lease.heartbeatActive).toBe(false);
  });

});
