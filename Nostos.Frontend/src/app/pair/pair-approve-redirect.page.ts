import { ChangeDetectionStrategy, Component, OnInit, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { RETURN_TO_APP_PARAM, RETURN_TO_APP_VALUE, isReturnToApp } from './pair-return';

/**
 * `/approve`: where a Carrel device's QR points, because the device builds its
 * approval URL as `{server origin}/approve` (the protocol crate). Nostos's page
 * is `/pair`, so this keeps the code and hands over. The server also answers
 * `/approve` with this redirect; this route covers a frontend served alone.
 */
@Component({
  selector: 'app-pair-approve-redirect',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
})
export class PairApproveRedirectPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  ngOnInit(): void {
    const query = this.route.snapshot.queryParamMap;
    const code = query.get('code');
    const returnToApp = query.get(RETURN_TO_APP_PARAM);
    const queryParams: Record<string, string> = {};
    if (code) queryParams['code'] = code;
    if (isReturnToApp(returnToApp)) queryParams[RETURN_TO_APP_PARAM] = RETURN_TO_APP_VALUE;
    void this.router.navigate(['/pair'], {
      queryParams,
      replaceUrl: true,
    });
  }
}
