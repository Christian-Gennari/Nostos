import { Injectable, inject } from '@angular/core';
import { Router, NavigationEnd } from '@angular/router';
import { filter } from 'rxjs/operators';

export function isHomeUrl(url: string): boolean {
  return url === '/home' || url.startsWith('/home?') || url.startsWith('/home#');
}

export function isLibraryUrl(url: string): boolean {
  return (
    url === '/library' ||
    url.startsWith('/library/') ||
    url.startsWith('/library?') ||
    url.startsWith('/library#')
  );
}

export function isBooksUrl(url: string): boolean {
  return isHomeUrl(url) || isLibraryUrl(url);
}

@Injectable({
  providedIn: 'root',
})
export class NavigationHistoryService {
  private router = inject(Router);

  // Default entry points for each app
  private history: Record<string, string> = {
    '/books': '/home',
    '/home': '/home',
    '/library': '/library',
    '/brain': '/brain',
    '/studio': '/studio',
  };

  constructor() {
    this.router.events
      .pipe(filter((e) => e instanceof NavigationEnd))
      .subscribe((e: NavigationEnd) => {
        const url = e.urlAfterRedirects;

        // Remember the specific path for each "App"
        if (isHomeUrl(url)) {
          this.history['/home'] = url;
          this.history['/books'] = url;
        } else if (isLibraryUrl(url)) {
          this.history['/library'] = url;
          this.history['/books'] = url;
        } else if (url === '/brain' || url.startsWith('/brain/') || url.startsWith('/brain?')) {
          // The sorter is a screen of its own; the Brain reopens on the list it sorts.
          this.history['/brain'] = url.startsWith('/brain/unsorted/sort') ? url.replace('/unsorted/sort', '/unsorted') : url;
        } else if (url.startsWith('/studio')) {
          this.history['/studio'] = url;
        }
      });
  }

  /**
   * Returns the last visited URL for a given app section.
   * e.g. getLastUrl('/books') returns '/home' initially or '/library/book-123' after visiting it.
   */
  getLastUrl(appPrefix: string): string {
    return this.history[appPrefix] || appPrefix;
  }
}
