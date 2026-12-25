import { Injectable, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';

import { DeploymentCapabilitiesService } from './deployment-capabilities.service';

/**
 * The broad product areas the canonical feedback page accepts as an origin
 * hint. This is the whole `?from=` vocabulary the app may emit, so the link can
 * never carry a route parameter, a title, an id or any other user content.
 */
export type FeedbackOrigin =
  | 'library'
  | 'reader'
  | 'brain'
  | 'studio'
  | 'settings';

/**
 * Maps the current route to the broad product area it belongs to. Returns null
 * for routes outside the product shell; the capability URL's own default origin
 * then stands unchanged.
 */
export function feedbackOriginForUrl(url: string): FeedbackOrigin | null {
  const path = (url ?? '').split(/[?#]/, 1)[0];
  // Home is the reading room: keep the feedback site's existing 'library'
  // origin vocabulary rather than sending an origin it does not know.
  if (path === '/home') return 'library';
  if (path === '/library' || path.startsWith('/library/')) return 'library';
  if (path.startsWith('/read/')) return 'reader';
  if (path === '/brain' || path.startsWith('/brain/')) return 'brain';
  if (path === '/studio') return 'studio';
  if (path === '/settings') return 'settings';
  return null;
}

/** Replaces the capability URL's origin hint with the current product area. */
export function withFeedbackOrigin(url: string, origin: FeedbackOrigin): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('from', origin);
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * The one place that builds the app's feedback destination.
 *
 * The server capability URL is authoritative for whether a feedback surface
 * exists at all (Cloud) and for the canonical page; this service only rewrites
 * its harmless `from=` hint to the current broad product area. Settings no
 * longer carries its own copy of the link.
 */
@Injectable({ providedIn: 'root' })
export class FeedbackLinkService {
  private readonly router = inject(Router);
  private readonly deploymentCapabilities = inject(DeploymentCapabilitiesService);

  private readonly currentUrl = signal(this.router.url ?? '');

  /** The Cloud feedback destination for the current area, or null otherwise. */
  readonly url = computed(() => {
    if (!this.deploymentCapabilities.isCloud()) return null;
    const feedbackUrl = this.deploymentCapabilities.feedbackUrl();
    if (!feedbackUrl) return null;

    const origin = feedbackOriginForUrl(this.currentUrl());
    return origin ? withFeedbackOrigin(feedbackUrl, origin) : feedbackUrl;
  });

  constructor() {
    this.router.events
      .pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.currentUrl.set(this.router.url ?? ''));

    // Ensure the shared capability contract is requested even when this service
    // is mounted outside app bootstrap (e.g. standalone component specs).
    if (
      this.deploymentCapabilities.capabilities() === null &&
      !this.deploymentCapabilities.loading() &&
      !this.deploymentCapabilities.failed()
    ) {
      this.deploymentCapabilities.get().pipe(takeUntilDestroyed()).subscribe({ error: () => {} });
    }
  }
}
