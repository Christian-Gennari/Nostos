import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';

/** The part of Cloud's `GET /api/cloud/account` summary the account menu shows. */
interface CloudAccountSummary {
  planName: string | null;
}

/**
 * The plan name of the signed-in Cloud account, for the account menu's chip.
 *
 * The session carries no plan, and onboarding's `selectedOffer` is only the
 * offer a checkout link named, so the subscription's own plan comes from the
 * Cloud account summary. It is read once, the first time the menu opens, and
 * nothing waits on it: until it answers (or if it fails) the chip is hidden.
 */
@Injectable({ providedIn: 'root' })
export class CloudAccountPlanService {
  private readonly http = inject(HttpClient);
  private requested = false;
  private readonly _planName = signal<string | null>(null);

  readonly planName = this._planName.asReadonly();

  /** Reads the plan once per page load; later calls do nothing. Cloud only. */
  load(): void {
    if (this.requested) return;
    this.requested = true;
    this.http.get<CloudAccountSummary>('/api/cloud/account').subscribe({
      next: (summary) => this._planName.set(summary?.planName?.trim() || null),
      // A failed read only hides the chip; the next page load asks again.
      error: () => {},
    });
  }
}
