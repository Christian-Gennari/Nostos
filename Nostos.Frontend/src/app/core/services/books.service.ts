import { Injectable } from '@angular/core';
import { HttpClient, HttpContext, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { LIBRARY_WRITE_HANDLED } from './library-changes.service';
import { catchError, map, Observable, throwError } from 'rxjs';
import {
  Book,
  BookLookupMetadata,
  CreateBookDto,
  UpdateBookDto,
  UpdateProgressDto,
  PaginatedResponse,
  LibraryStatusCountsDto,
  WorkMembershipDto,
  LinkableBookDto,
} from '../dtos/book.dtos';
import { BookFilter, BookSort } from '../dtos/book.enums';

export interface BookListOptions {
  filter?: BookFilter | string;
  sort?: BookSort | string;
  search?: string;
  page?: number;
  pageSize?: number;
  collectionId?: string;
  groupByWork?: boolean;
  format?: string | null;
}

export interface BookFileVersionDto {
  version: string;
  bytes: number;
}

export interface BookLocationsDto {
  locations: string;
}

export type BookLookupErrorReason =
  | 'invalid-isbn'
  | 'not-found'
  | 'unavailable'
  | 'unexpected';

export class BookLookupError extends Error {
  constructor(
    public readonly reason: BookLookupErrorReason,
    public readonly status: number,
  ) {
    super(`Book lookup failed: ${reason}`);
    this.name = 'BookLookupError';
  }
}

export interface BookFileMetadata {
  title: string | null;
  author: string | null;
  language: string | null;
  pageCount: number | null;
}

@Injectable({ providedIn: 'root' })
export class BooksService {
  constructor(private http: HttpClient) {}

  list(options: BookListOptions = {}): Observable<PaginatedResponse<Book>> {
    let params = new HttpParams();

    if (options.filter) params = params.set('filter', options.filter);
    if (options.sort) params = params.set('sort', options.sort);
    if (options.search) params = params.set('search', options.search);
    if (options.collectionId) params = params.set('collectionId', options.collectionId);
    if (options.format) params = params.set('format', options.format);
    if (options.groupByWork !== undefined) {
      params = params.set('groupByWork', options.groupByWork.toString());
    }

    params = params.set('page', options.page ?? 1);
    params = params.set('pageSize', options.pageSize ?? 20);

    return this.http.get<PaginatedResponse<Book>>('/api/books', { params });
  }

  getStatusCounts(): Observable<LibraryStatusCountsDto> {
    return this.http.get<LibraryStatusCountsDto>('/api/books/status-counts');
  }

  get(id: string): Observable<Book> {
    return this.http.get<Book>(`/api/books/${id}`);
  }

  create(dto: CreateBookDto): Observable<Book> {
    return this.http.post<Book>('/api/books', dto);
  }

  /**
   * Creates a book, or returns the one already in the library that the server
   * recognised as the same edition. `created` is false for the latter, so the
   * caller can tell "added" from "already here" before touching its file.
   */
  createOrMatch(dto: CreateBookDto): Observable<{ book: Book; created: boolean }> {
    return this.http
      .post<Book>('/api/books', dto, { observe: 'response' })
      .pipe(map((response) => ({ book: response.body as Book, created: response.status === 201 })));
  }

  /**
   * `handledLocally`: the caller applies the result itself, so this tab's own
   * change announcement need not make screens re-read (see `LIBRARY_WRITE_HANDLED`).
   */
  update(id: string, dto: UpdateBookDto, options?: { handledLocally?: boolean }): Observable<Book> {
    return this.http.put<Book>(`/api/books/${id}`, dto, {
      context: new HttpContext().set(LIBRARY_WRITE_HANDLED, options?.handledLocally === true),
    });
  }

  delete(id: string): Observable<void> {
    return this.http.delete<void>(`/api/books/${id}`);
  }

  updateProgress(
    id: string,
    location: string,
    percentage: number,
    playbackRate?: number,
    options?: { reopen?: boolean },
  ): Observable<any> {
    const dto: UpdateProgressDto = {
      location,
      percentage,
      ...(playbackRate != null ? { playbackRate } : {}),
      ...(options?.reopen === true ? { reopen: true } : {}),
    };
    return this.http.put(`/api/books/${id}/progress`, dto);
  }

  resetProgress(id: string, allEditions = false): Observable<any> {
    return this.http.post(`/api/books/${id}/progress/reset`, null, allEditions ? { params: { allEditions: true } } : {});
  }

  /** Restore the place remembered before a large progress jump; answers the updated book. */
  restorePreJumpProgress(bookId: string): Observable<Book> {
    return this.http.post<Book>(`/api/books/${bookId}/progress/restore-pre-jump`, null);
  }

  /** Dismiss the remembered pre-jump place without moving progress; answers the updated book. */
  dismissPreJumpProgress(bookId: string): Observable<Book> {
    return this.http.post<Book>(`/api/books/${bookId}/progress/dismiss-pre-jump`, null);
  }

  /**
   * Merge this book into another book's work, so both become editions of one
   * work. Deliberately metadata-blind — differing title/author is exactly the
   * case this exists for.
   */
  linkWork(id: string, targetBookId: string): Observable<WorkMembershipDto> {
    return this.http.post<WorkMembershipDto>(`/api/books/${id}/work/link`, { targetBookId });
  }

  /**
   * Books in other works that look like the same book (same title, author
   * spelled alike), one per work. An offer only: nothing is linked by asking.
   */
  workSuggestions(id: string): Observable<LinkableBookDto[]> {
    return this.http.get<LinkableBookDto[]>(`/api/books/${id}/work/suggestions`);
  }

  /** Split this book out into its own new work. */
  unlinkWork(id: string): Observable<WorkMembershipDto> {
    return this.http.post<WorkMembershipDto>(`/api/books/${id}/work/unlink`, null);
  }

  // --- Cached Locations Management (instant epub progress state calculation) ---
  getLocations(id: string): Observable<BookLocationsDto> {
    return this.http.get<BookLocationsDto>(`/api/books/${id}/locations`);
  }

  saveLocations(id: string, locations: string): Observable<void> {
    return this.http.post<void>(`/api/books/${id}/locations`, { locations });
  }

  /** Which bytes the book's file holds right now. */
  getFileVersion(id: string): Observable<BookFileVersionDto> {
    return this.http.get<BookFileVersionDto>(`/api/books/${id}/file/version`);
  }

  /** `replace` must be true to overwrite a file the book already has (409 `book_has_file` otherwise). */
  uploadFile(bookId: string, file: File, replace = false): Observable<any> {
    const formData = new FormData();
    formData.append('file', file);

    return this.http.post(`/api/books/${bookId}/file${replace ? '?replace=true' : ''}`, formData, {
      reportProgress: true,
      observe: 'events',
    });
  }

  /**
   * What an EPUB or PDF says about itself, read by the server. Nothing is
   * stored; the add-book form uses it to prefill title, author and language.
   */
  readFileMetadata(file: File): Observable<BookFileMetadata> {
    const formData = new FormData();
    formData.append('file', file);

    return this.http.post<BookFileMetadata>('/api/books/file-metadata', formData);
  }

  /**
   * Several audio files that become the tracks of one audiobook. The server
   * puts them in natural file-name order, so the order sent does not matter.
   */
  uploadTracks(bookId: string, files: File[]): Observable<any> {
    const formData = new FormData();
    for (const file of files) formData.append('files', file, file.name);

    return this.http.post(`/api/books/${bookId}/tracks`, formData, {
      reportProgress: true,
      observe: 'events',
    });
  }

  uploadCover(bookId: string, file: File): Observable<any> {
    const formData = new FormData();
    formData.append('file', file);

    return this.http.post(`/api/books/${bookId}/cover`, formData, {
      reportProgress: true,
      observe: 'events',
    });
  }

  deleteCover(bookId: string): Observable<void> {
    return this.http.delete<void>(`/api/books/${bookId}/cover`);
  }

  /** Metadata for an ISBN. It carries no book type: that is the caller's to choose. */
  lookup(isbn: string): Observable<BookLookupMetadata> {
    return this.http.get<BookLookupMetadata>(`/api/books/lookup/${encodeURIComponent(isbn)}`).pipe(
      catchError((error: unknown) => {
        if (!(error instanceof HttpErrorResponse)) {
          return throwError(() => error);
        }

        const reason: BookLookupErrorReason =
          error.status === 400
            ? 'invalid-isbn'
            : error.status === 404
              ? 'not-found'
              : error.status === 0 || error.status >= 500
                ? 'unavailable'
                : 'unexpected';

        return throwError(() => new BookLookupError(reason, error.status));
      }),
    );
  }
}

export type { Book };
