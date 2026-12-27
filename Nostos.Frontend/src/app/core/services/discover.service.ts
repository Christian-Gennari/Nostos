import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import {
  DiscoverMood,
  DiscoverPreferences,
  DiscoverResponse,
  UpdateDiscoverPreferences,
} from '../dtos/discover.dtos';

/** The Discover page's picks and tuning preferences. */
@Injectable({ providedIn: 'root' })
export class DiscoverService {
  private readonly http = inject(HttpClient);

  get(mood: DiscoverMood, seed: number): Observable<DiscoverResponse> {
    const params = new HttpParams().set('mood', mood).set('seed', seed);
    return this.http.get<DiscoverResponse>('/api/discover', { params });
  }

  updatePreferences(patch: UpdateDiscoverPreferences): Observable<DiscoverPreferences> {
    return this.http.put<DiscoverPreferences>('/api/discover/preferences', patch);
  }

  dismiss(key: string): Observable<void> {
    return this.http.post<void>('/api/discover/dismiss', { key });
  }

  reset(): Observable<DiscoverPreferences> {
    return this.http.post<DiscoverPreferences>('/api/discover/reset', {});
  }
}
