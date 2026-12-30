import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, tap } from 'rxjs';
import {
  DiscoverBook,
  DiscoverCopies,
  DiscoverPick,
  DiscoverPreferences,
  DiscoverResponse,
  UpdateDiscoverPreferences,
} from '../dtos/discover.dtos';

/** The page as the reader left it, so coming back from a book does not start again. */
export interface DiscoverVisit {
  seed: number;
  response: DiscoverResponse;
  scrollTop: number;
}

/** The books that the reader's own books, notes and authors lead to. */
@Injectable({ providedIn: 'root' })
export class DiscoverService {
  private readonly http = inject(HttpClient);

  visit: DiscoverVisit | null = null;

  get(seed: number): Observable<DiscoverResponse> {
    const params = new HttpParams().set('seed', seed);
    return this.http.get<DiscoverResponse>('/api/discover', { params });
  }

  book(title: string, author: string): Observable<DiscoverBook> {
    return this.http.get<DiscoverBook>('/api/discover/book', { params: { title, author } });
  }

  /** Free editions of exactly this book in the catalogues Nostos can import from. */
  copies(title: string, author: string): Observable<DiscoverCopies> {
    return this.http.get<DiscoverCopies>('/api/discover/copies', { params: { title, author } });
  }

  updatePreferences(patch: UpdateDiscoverPreferences): Observable<DiscoverPreferences> {
    return this.http.put<DiscoverPreferences>('/api/discover/preferences', patch);
  }

  /** "Not for me": the book is not suggested again. */
  dismiss(key: string): Observable<void> {
    return this.http
      .post<void>('/api/discover/dismiss', { key })
      .pipe(tap(() => this.dropFromVisit(key)));
  }

  restore(key: string): Observable<void> {
    return this.http
      .post<void>('/api/discover/restore', { key })
      .pipe(tap(() => (this.visit = null)));
  }

  reset(): Observable<DiscoverPreferences> {
    return this.http.post<DiscoverPreferences>('/api/discover/reset', {});
  }

  /** What the list already knows about a book, to show while its page loads. */
  known(title: string, author: string): DiscoverPick | null {
    const response = this.visit?.response;
    if (!response) return null;
    return (
      [response.spotlight, ...response.sections.flatMap((section) => section.picks)].find(
        (pick) => pick?.title === title && pick.author === author,
      ) ?? null
    );
  }

  private dropFromVisit(key: string): void {
    if (!this.visit) return;
    const { response } = this.visit;
    this.visit.response = {
      ...response,
      preferences: {
        ...response.preferences,
        dismissedCount: response.preferences.dismissedCount + 1,
      },
      spotlight: response.spotlight?.key === key ? null : response.spotlight,
      sections: response.sections
        .map((section) => ({
          ...section,
          picks: section.picks.filter((pick) => pick.key !== key),
        }))
        .filter((section) => section.picks.length > 0),
    };
  }
}
