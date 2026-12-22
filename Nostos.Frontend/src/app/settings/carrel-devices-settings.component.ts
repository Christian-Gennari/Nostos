import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';

import {
  type CarrelDevice,
  type CarrelPendingPairing,
  type CompanionKind,
  resolveCompanionKind,
} from '../core/dtos/carrel.dtos';
import {
  CarrelService,
  formatPairingCode,
  isCompletePairingCode,
} from '../core/services/carrel.service';
import { ToastService } from '../core/services/toast.service';
import { BadgeComponent } from '../ui/badge/badge.component';
import { ButtonComponent } from '../ui/button/button.component';
import { CompanionMarkComponent } from '../ui/companion-mark/companion-mark.component';
import { ConfirmModal } from '../ui/confirm-modal/confirm-modal.component';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { InputDirective } from '../ui/form-control/form-control.directive';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { IconButtonComponent } from '../ui/icon-button/icon-button.component';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { NoticeComponent } from '../ui/notice/notice.component';
import { NostosDatePipe } from '../ui/pipes/nostos-date.pipe';
import {
  SegmentedComponent,
  type SegmentedOption,
} from '../ui/segmented/segmented.component';
import type { SettingsSection } from './settings-sections';

export type CompanionFilter = 'all' | CompanionKind;

export interface CompanionCatalogEntry {
  readonly kind: CompanionKind;
  readonly name: string;
  readonly category: string;
  readonly summary: string;
  readonly url: string;
  readonly host: string;
  readonly actionLabel: string;
}

const OFFICIAL_COMPANIONS: readonly CompanionCatalogEntry[] = [
  {
    kind: 'carrel',
    name: 'Carrel',
    category: 'Writing laptop',
    summary:
      'Distraction-free writing laptop. Syncs Markdown drafts two-way with Studio and pulls your highlights and notes for offline quoting.',
    url: 'https://carrel.nostos.page',
    host: 'carrel.nostos.page',
    actionLabel: 'Get Carrel',
  },
  {
    kind: 'ruelle',
    name: 'Ruelle',
    category: 'Kobo e-reader',
    summary:
      'Native Kobo e-reader companion. Syncs your books, reading progress, highlights, margin notes, and topics over Wi-Fi.',
    url: 'https://ruelle.nostos.page',
    host: 'ruelle.nostos.page',
    actionLabel: 'Get Ruelle',
  },
];

const NO_WAITING_DEVICE =
  'No device is waiting with that code. Check the characters on its screen or start pairing again.';
const CODE_ENDED =
  'That code is no longer active. Start pairing again on the device.';

/**
 * Settings → Companions: the single hub for connecting, pairing, and managing
 * dedicated Nostos companion devices (Carrel writing laptops and Ruelle Kobo
 * e-readers) on both Self-Hosted and Nostos Cloud.
 */
@Component({
  selector: 'app-carrel-devices-settings',
  standalone: true,
  imports: [
    BadgeComponent,
    ButtonComponent,
    CompanionMarkComponent,
    ConfirmModal,
    EmptyStateComponent,
    IconButtonComponent,
    NostosIconComponent,
    InputDirective,
    LoadingIndicatorComponent,
    NoticeComponent,
    NostosDatePipe,
    RouterLink,
    SegmentedComponent,
  ],
  templateUrl: './carrel-devices-settings.component.html',
  styleUrls: [
    './settings-section.shared.css',
    './carrel-devices-settings.component.css',
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CarrelDevicesSettingsComponent implements OnInit {
  private readonly api = inject(CarrelService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly isCloud = input(false);
  readonly supportsEreaderAccess = input(false);
  readonly openSection = output<SettingsSection>();

  readonly companions = OFFICIAL_COMPANIONS;

  readonly devices = signal<CarrelDevice[] | null>(null);
  readonly loadFailed = signal(false);
  readonly pendingRevoke = signal<CarrelDevice | null>(null);
  readonly revoking = signal(false);

  // Server URL copy
  readonly serverUrl = signal(resolveServerOrigin());
  readonly isLocalOnlyOrigin = computed(() => !this.isCloud() && isLocalHostUrl(this.serverUrl()));
  readonly copiedUrl = signal(false);
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  // Inline quick pairing
  readonly pairCode = signal('');
  readonly pendingPairing = signal<CarrelPendingPairing | null>(null);
  readonly pairBusy = signal<'find' | 'approve' | 'deny' | null>(null);
  readonly pairError = signal<string | null>(null);
  readonly pairDenied = signal(false);
  readonly canFindCode = computed(
    () => this.pairBusy() === null && isCompletePairingCode(this.pairCode()),
  );

  // Device filtering
  readonly companionFilter = signal<CompanionFilter>('all');

  readonly carrelCount = computed(
    () => (this.devices() ?? []).filter((d) => this.deviceCompanion(d) === 'carrel').length,
  );
  readonly ruelleCount = computed(
    () => (this.devices() ?? []).filter((d) => this.deviceCompanion(d) === 'ruelle').length,
  );
  readonly mobileCount = computed(
    () => (this.devices() ?? []).filter((d) => this.deviceCompanion(d) === 'mobile').length,
  );
  readonly hasMixedCompanions = computed(
    () =>
      [this.carrelCount(), this.ruelleCount(), this.mobileCount()].filter((count) => count > 0)
        .length > 1,
  );

  readonly filterOptions = computed<readonly SegmentedOption<CompanionFilter>[]>(() => {
    const options: SegmentedOption<CompanionFilter>[] = [
      { value: 'all', label: `All (${(this.devices() ?? []).length})` },
      { value: 'carrel', label: `Carrel (${this.carrelCount()})` },
      { value: 'ruelle', label: `Ruelle (${this.ruelleCount()})` },
    ];
    if (this.mobileCount() > 0) {
      options.push({ value: 'mobile', label: `Phone (${this.mobileCount()})` });
    }
    return options;
  });

  readonly filteredDevices = computed(() => {
    const list = this.devices() ?? [];
    const filter = this.companionFilter();
    if (filter === 'all') return list;
    return list.filter((d) => this.deviceCompanion(d) === filter);
  });

  readonly revokeDescription = computed(() => {
    const target = this.pendingRevoke();
    if (!target) return '';
    const companion = this.deviceCompanion(target);
    if (companion === 'ruelle') {
      return 'The device loses access on its next sync and must pair again with a new code. Highlights, margin notes, and reading progress it already synced stay in your library.';
    }
    if (companion === 'mobile') {
      return 'The device loses access on its next sync and must pair again with a new code. Books, highlights, notes, and reading progress it already synced stay in your library.';
    }
    return 'The device loses access on its next sync and must pair again with a new code. Drafts it already synced stay in your library.';
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.copyTimer !== null) clearTimeout(this.copyTimer);
    });
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loadFailed.set(false);
    this.api.devices().subscribe({
      next: (page) => this.devices.set(page.devices),
      error: () => this.loadFailed.set(true),
    });
  }

  deviceCompanion(device: CarrelDevice): CompanionKind {
    return resolveCompanionKind(device.companion, device.name);
  }

  pendingCompanion(pairing: CarrelPendingPairing): CompanionKind {
    return resolveCompanionKind(pairing.companion, pairing.deviceName);
  }

  companionLabel(kind: CompanionKind): string {
    if (kind === 'ruelle') return 'Ruelle';
    if (kind === 'mobile') return 'Phone';
    return 'Carrel';
  }

  companionCount(kind: CompanionKind): number {
    if (kind === 'ruelle') return this.ruelleCount();
    if (kind === 'mobile') return this.mobileCount();
    return this.carrelCount();
  }

  pendingPermissionCopy(pairing: CarrelPendingPairing): string {
    const companion = this.pendingCompanion(pairing);
    if (companion === 'ruelle' || companion === 'mobile') {
      return 'Wants to sync your books, reading progress, highlights, margin notes, and topics.';
    }
    return 'Wants to sync Studio drafts and download your highlights, notes, and passages for offline quoting.';
  }

  async copyServerUrl(): Promise<void> {
    const url = this.serverUrl();
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(url);
      this.copiedUrl.set(true);
      if (this.copyTimer !== null) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => this.copiedUrl.set(false), 2200);
    } catch {
      this.toast.error('Could not copy server address');
    }
  }

  onPairCodeInput(event: Event): void {
    const inputEl = event.target as HTMLInputElement;
    const formatted = formatPairingCode(inputEl.value);
    inputEl.value = formatted;
    this.pairCode.set(formatted);
    this.pairError.set(null);
    this.pairDenied.set(false);
    if (isCompletePairingCode(formatted)) {
      this.findPendingDevice();
    }
  }

  findPendingDevice(): void {
    if (!this.canFindCode()) return;
    const formatted = formatPairingCode(this.pairCode());
    this.pairBusy.set('find');
    this.pairError.set(null);
    this.pairDenied.set(false);

    this.api.findPending(formatted).subscribe({
      next: (found) => {
        this.pairBusy.set(null);
        this.pendingPairing.set(found);
      },
      error: (error: HttpErrorResponse) => {
        this.pairBusy.set(null);
        this.pendingPairing.set(null);
        this.pairError.set(
          error.status === 404
            ? NO_WAITING_DEVICE
            : 'Could not reach this server. Try again in a moment.',
        );
      },
    });
  }

  approvePendingDevice(): void {
    const waiting = this.pendingPairing();
    if (!waiting || this.pairBusy() !== null) return;
    this.pairBusy.set('approve');
    this.pairError.set(null);

    this.api.approve(waiting.code).subscribe({
      next: (approved) => {
        const companion = resolveCompanionKind(
          approved.companion ?? waiting.companion,
          approved.deviceName,
        );
        const nowIso = new Date().toISOString();
        const added: CarrelDevice = {
          id: approved.deviceId,
          name: approved.deviceName,
          createdAt: nowIso,
          lastUsedAt: null,
          companion,
        };
        this.devices.update((current) => [added, ...(current ?? []).filter((d) => d.id !== added.id)]);
        if (this.companionFilter() !== 'all' && this.companionFilter() !== companion) {
          this.companionFilter.set('all');
        }
        this.pairBusy.set(null);
        this.pendingPairing.set(null);
        this.pairCode.set('');
        this.toast.success(`${approved.deviceName} can sync with Nostos`);
      },
      error: (error: HttpErrorResponse) => {
        this.pairBusy.set(null);
        if (error.status === 404) {
          this.pendingPairing.set(null);
          this.pairError.set(CODE_ENDED);
          return;
        }
        this.pairError.set('Could not approve that device. Try again.');
      },
    });
  }

  denyPendingDevice(): void {
    const waiting = this.pendingPairing();
    if (!waiting || this.pairBusy() !== null) return;
    this.pairBusy.set('deny');
    this.pairError.set(null);

    this.api.deny(waiting.code).subscribe({
      next: () => this.afterDeny(waiting.deviceName),
      error: (error: HttpErrorResponse) => {
        if (error.status === 404) {
          this.afterDeny(waiting.deviceName);
          return;
        }
        this.pairBusy.set(null);
        this.pairError.set('Could not deny that device. Try again.');
      },
    });
  }

  cancelInlinePairing(): void {
    if (this.pairBusy() !== null) return;
    this.pendingPairing.set(null);
    this.pairCode.set('');
    this.pairError.set(null);
    this.pairDenied.set(false);
  }

  requestRevoke(device: CarrelDevice): void {
    if (this.revoking()) return;
    this.pendingRevoke.set(device);
  }

  cancelRevoke(): void {
    if (this.revoking()) return;
    this.pendingRevoke.set(null);
  }

  confirmRevoke(): void {
    const device = this.pendingRevoke();
    if (!device || this.revoking()) return;
    this.revoking.set(true);
    this.api.revoke(device.id).subscribe({
      next: () => this.afterRevoke(device),
      error: (error: HttpErrorResponse) => {
        // Already gone is what was asked for.
        if (error.status === 404) {
          this.afterRevoke(device);
          return;
        }
        this.revoking.set(false);
        this.toast.error(`Could not revoke ${device.name}`);
      },
    });
  }

  private afterDeny(deviceName: string): void {
    this.pairBusy.set(null);
    this.pendingPairing.set(null);
    this.pairCode.set('');
    this.pairDenied.set(true);
    this.toast.success(`${deviceName} was not paired`);
  }

  private afterRevoke(device: CarrelDevice): void {
    this.revoking.set(false);
    this.pendingRevoke.set(null);
    this.devices.update((devices) => (devices ?? []).filter((d) => d.id !== device.id));
    const filter = this.companionFilter();
    if (
      !this.hasMixedCompanions() ||
      (filter !== 'all' && this.companionCount(filter) === 0)
    ) {
      this.companionFilter.set('all');
    }
    this.toast.success(`${device.name} can no longer sync`);
  }
}

function resolveServerOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin;
  }
  return 'https://app.nostos.page';
}

function isLocalHostUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}
