import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Observable, of, throwError } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

import {
  BookSyncStatusDto,
  PrepareBookSyncRequest,
  SyncMapDocumentDto,
  SyncMapFetchResult,
} from '../dtos/sync-map.dtos';

/**
 * Client for dense audiobook-to-EPUB read-along sync map endpoints.
 */
@Injectable({ providedIn: 'root' })
export class SyncMapService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = '/api/books';

  getStatus(textBookId: string, audioBookId: string): Observable<BookSyncStatusDto> {
    return this.http.get<BookSyncStatusDto>(
      `${this.apiUrl}/${encodeURIComponent(textBookId)}/sync/${encodeURIComponent(audioBookId)}/status`,
    );
  }

  prepare(
    textBookId: string,
    audioBookId: string,
    request: PrepareBookSyncRequest = {},
  ): Observable<BookSyncStatusDto> {
    return this.http.post<BookSyncStatusDto>(
      `${this.apiUrl}/${encodeURIComponent(textBookId)}/sync/${encodeURIComponent(audioBookId)}/prepare`,
      request,
    );
  }

  getMap(
    textBookId: string,
    audioBookId: string,
    ifNoneMatch?: string | null,
  ): Observable<SyncMapFetchResult> {
    let headers = new HttpHeaders();
    if (ifNoneMatch) {
      const normalized = ifNoneMatch.startsWith('"') || ifNoneMatch.startsWith('W/"')
        ? ifNoneMatch
        : `"${ifNoneMatch}"`;
      headers = headers.set('If-None-Match', normalized);
    }

    return this.http
      .get<SyncMapDocumentDto>(
        `${this.apiUrl}/${encodeURIComponent(textBookId)}/sync/${encodeURIComponent(audioBookId)}/map`,
        { headers, observe: 'response' },
      )
      .pipe(
        map((response): SyncMapFetchResult => {
          if (response.status === 304 || !response.body) {
            return { notModified: true };
          }
          const rawEtag = response.headers.get('ETag');
          const etag = rawEtag ? rawEtag.replace(/^W\//, '').replace(/^"|"$/g, '') : null;
          return { notModified: false, map: response.body, etag };
        }),
        catchError((err: unknown) => {
          if (err instanceof HttpErrorResponse && err.status === 304) {
            return of<SyncMapFetchResult>({ notModified: true });
          }
          return throwError(() => err);
        }),
      );
  }

  delete(textBookId: string, audioBookId: string): Observable<void> {
    return this.http.delete<void>(
      `${this.apiUrl}/${encodeURIComponent(textBookId)}/sync/${encodeURIComponent(audioBookId)}`,
    );
  }
}
