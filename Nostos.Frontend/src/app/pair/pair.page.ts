import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';

import { type CarrelPairingApproved, type CarrelPendingPairing, type CompanionKind, resolveCompanionKind } from '../core/dtos/carrel.dtos';
import { CarrelService, formatPairingCode, isCompletePairingCode } from '../core/services/carrel.service';
import { ToastService } from '../core/services/toast.service';
import { BadgeComponent } from '../ui/badge/badge.component';
import { BrandLockupComponent } from '../ui/brand-lockup/brand-lockup.component';
import { CompanionMarkComponent } from '../ui/companion-mark/companion-mark.component';
import { ButtonComponent } from '../ui/button/button.component';
import { InputDirective } from '../ui/form-control/form-control.directive';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { NoticeComponent } from '../ui/notice/notice.component';
import { NostosDatePipe } from '../ui/pipes/nostos-date.pipe';
import {
  PAIRED_APP_DENIED_URL,
  PAIRED_APP_URL,
  RETURN_TO_APP_LABEL,
  RETURN_TO_APP_PARAM,
  isReturnToApp,
} from './pair-return';

/** What the page says when a code names no waiting device. */
export const NO_WAITING_DEVICE =
  'No device is waiting with that code. Check the six characters on the device’s screen.';

/** What the page says when a device that was waiting has gone. */
export const CODE_ENDED = 'That code has expired. Start pairing again from the device.';

/**
 * `/pair` (WP8): the page a Carrel device's QR opens, and where a code typed
 * from the device's screen is approved. The device shows a code and waits; the
 * person finds it here, sees which device it is, and approves or denies it.
 * Opening the QR link (`/pair?code=K7Q-4MZ`) looks the code up straight away.
 * A paired phone opened in its own browser can add `return=app`: after the
 * person approves or denies it, the page offers the fixed link back to the
 * device's app. The code only looks the device up; approval always needs a tap.
 */
@Component({
  selector: 'app-pair-page',
  standalone: true,
  imports: [
    BadgeComponent,
    BrandLockupComponent,
    CompanionMarkComponent,
    ButtonComponent,
    InputDirective,
    NostosDatePipe,
    NostosIconComponent,
    NoticeComponent,
    RouterLink,
  ],
  templateUrl: './pair.page.html',
  styleUrl: './pair.page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PairPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly carrel = inject(CarrelService);
  private readonly toast = inject(ToastService);

  readonly code = signal('');
  /** The device the code names, once found. */
  readonly device = signal<CarrelPendingPairing | null>(null);
  /** The device that was approved on this page. */
  readonly approved = signal<CarrelPairingApproved | null>(null);
  readonly denied = signal(false);
  readonly error = signal<string | null>(null);
  readonly busy = signal<'find' | 'approve' | 'deny' | null>(null);
  /** True only when the link carried the fixed `return=app` value. */
  readonly returnToApp = signal(false);
  /** The fixed app link to offer after approving or denying, when it applies. */
  readonly returnLink = signal<string | null>(null);
  readonly returnLabel = RETURN_TO_APP_LABEL;

  readonly canFind = computed(() => isCompletePairingCode(this.code()) && this.busy() === null);

  deviceCompanion(device: CarrelPendingPairing): CompanionKind {
    return resolveCompanionKind(device.companion, device.deviceName);
  }

  companionLabel(kind: CompanionKind): string {
    if (kind === 'ruelle') return 'Ruelle';
    if (kind === 'mobile') return 'Phone';
    return 'Carrel';
  }

  devicePermissionSummary(device: CarrelPendingPairing): string {
    const companion = this.deviceCompanion(device);
    if (companion === 'ruelle' || companion === 'mobile') {
      return 'wants to sync your books, reading progress, highlights, margin notes, and topics.';
    }
    return 'wants to sync Studio drafts and download your highlights, notes, and passages for offline quoting.';
  }

  ngOnInit(): void {
    const query = this.route.snapshot.queryParamMap;
    this.returnToApp.set(isReturnToApp(query.get(RETURN_TO_APP_PARAM)));
    const prefill = query.get('code');
    if (!prefill) return;
    this.code.set(formatPairingCode(prefill));
    if (this.canFind()) this.find();
  }

  onCodeInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.code.set(formatPairingCode(input.value));
    // The form control shows the formatted code; a paste that completes it
    // should not need a second click.
    input.value = this.code();
    this.error.set(null);
    this.device.set(null);
    this.denied.set(false);
    this.returnLink.set(null);
    if (this.canFind()) this.find();
  }

  find(): void {
    const code = this.code();
    if (!isCompletePairingCode(code) || this.busy()) return;
    this.busy.set('find');
    this.error.set(null);
    this.denied.set(false);
    this.returnLink.set(null);
    this.carrel.findPending(code).subscribe({
      next: (device) => {
        this.busy.set(null);
        this.device.set(device);
      },
      error: (error: HttpErrorResponse) => {
        this.busy.set(null);
        this.device.set(null);
        this.returnLink.set(null);
        this.error.set(
          error.status === 404
            ? NO_WAITING_DEVICE
            : 'Could not reach this server to look the code up. Try again.',
        );
      },
    });
  }

  approve(): void {
    const device = this.device();
    if (!device || this.busy()) return;
    const returnToApp = this.shouldReturnToApp(device);
    this.busy.set('approve');
    this.error.set(null);
    this.carrel.approve(device.code).subscribe({
      next: (approved) => {
        this.busy.set(null);
        this.device.set(null);
        this.approved.set(approved);
        if (returnToApp) {
          this.returnLink.set(PAIRED_APP_URL);
          this.openPairedApp(PAIRED_APP_URL);
        }
        this.toast.success(`${approved.deviceName} can sync with Nostos`);
      },
      error: (error: HttpErrorResponse) => {
        this.busy.set(null);
        this.device.set(null);
        this.returnLink.set(null);
        this.error.set(error.status === 404 ? CODE_ENDED : 'Could not approve that device. Try again.');
      },
    });
  }

  deny(): void {
    const device = this.device();
    if (!device || this.busy()) return;
    const returnToApp = this.shouldReturnToApp(device);
    this.busy.set('deny');
    this.error.set(null);
    this.carrel.deny(device.code).subscribe({
      next: () => this.afterDeny(returnToApp),
      // Gone already is the same answer as denied.
      error: (error: HttpErrorResponse) => {
        if (error.status === 404) {
          this.afterDeny(returnToApp);
          return;
        }
        this.busy.set(null);
        this.error.set('Could not deny that device. Try again.');
      },
    });
  }

  /** Tries the fixed app link once; the button stays as the fallback. */
  openPairedApp(url: string): void {
    try {
      globalThis.location.assign(url);
    } catch {
      // A browser that refuses the custom scheme leaves the visible button.
    }
  }

  /** Back to the code field, for the next device. */
  startOver(): void {
    this.code.set('');
    this.device.set(null);
    this.approved.set(null);
    this.denied.set(false);
    this.error.set(null);
    this.busy.set(null);
    this.returnLink.set(null);
  }

  private shouldReturnToApp(device: CarrelPendingPairing): boolean {
    return this.returnToApp() && this.deviceCompanion(device) === 'mobile';
  }

  private afterDeny(returnToApp: boolean): void {
    const name = this.device()?.deviceName;
    this.busy.set(null);
    this.device.set(null);
    this.denied.set(true);
    this.returnLink.set(returnToApp ? PAIRED_APP_DENIED_URL : null);
    if (name) this.toast.success(`${name} was not paired`);
  }
}
