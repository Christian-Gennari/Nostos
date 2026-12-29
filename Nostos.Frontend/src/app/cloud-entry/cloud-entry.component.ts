import { NoticeComponent } from '../ui/notice/notice.component';
import { Component, effect, inject, ChangeDetectionStrategy } from '@angular/core';
import { NostosDatePipe } from '../ui/pipes/nostos-date.pipe';
import { Router } from '@angular/router';
import { ButtonComponent } from '../ui/button/button.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { BrandLockupComponent } from '../ui/brand-lockup/brand-lockup.component';
import { CloudEntryService } from '../core/services/cloud-entry.service';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { ProgressComponent } from '../ui/progress/progress.component';
import { CloudSignInComponent } from './cloud-sign-in.component';
import { PAIRED_APP_URL, RETURN_TO_APP_LABEL } from '../pair/pair-return';

@Component({
  selector: 'app-cloud-entry',
  standalone: true,
  imports: [
    LoadingIndicatorComponent,
    ProgressComponent,
    ButtonComponent,
    NostosIconComponent,
    BrandLockupComponent,
    NostosDatePipe,
    CloudSignInComponent,
    NoticeComponent,
  ],
  templateUrl: './cloud-entry.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './cloud-entry.component.css',
})
export class CloudEntryComponent {
  readonly entry = inject(CloudEntryService);
  private readonly router = inject(Router);
  readonly returnToAppUrl = PAIRED_APP_URL;
  readonly returnToAppLabel = RETURN_TO_APP_LABEL;

  constructor() {
    effect(() => {
      const redirectUrl = this.entry.checkoutRedirect();
      if (redirectUrl) {
        this.navigateTo(redirectUrl);
      }
    });
  }

  navigateTo(url: string): void {
    globalThis.location.assign(url);
  }

  async checkout(): Promise<void> {
    const url = await this.entry.beginCheckout(this.entry.selectedOffer()?.offerId ?? null);
    if (url) this.navigateTo(url);
  }

  async checkSubscription(): Promise<void> {
    await this.entry.checkSubscription();
  }

  async manageSubscription(): Promise<void> {
    const url = await this.entry.openBillingPortal();
    if (url) this.navigateTo(url);
  }

  async cancelDeletion(): Promise<void> {
    await this.entry.cancelAccountDeletion();
  }

  async checkDeletionStatus(): Promise<void> {
    await this.entry.retryAccountDeletionStatus();
  }

  openImport(): void {
    this.entry.openManageLibraryFromFirstRun();
    void this.router.navigate(['/settings/library'], {
      queryParams: { action: 'import', source: 'first-run' },
    });
  }
}
