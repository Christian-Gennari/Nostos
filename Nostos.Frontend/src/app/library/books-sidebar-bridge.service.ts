/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

export interface BooksDroppedEvent {
  collectionId: string;
  bookIds: string[];
}

/**
 * Coordinates the persistent Books sidebar (owned by `BooksShell`) with the
 * active Library view inside `<router-outlet>` without remounting the sidebar
 * across `/home` ↔ `/library` transitions.
 */
@Injectable({ providedIn: 'root' })
export class BooksSidebarBridgeService {
  readonly booksDropped$ = new Subject<BooksDroppedEvent>();
  readonly refreshCounts$ = new Subject<void>();
  readonly refreshStatusCounts$ = new Subject<void>();

  emitBooksDropped(event: BooksDroppedEvent): void {
    this.booksDropped$.next(event);
  }

  requestRefreshCounts(): void {
    this.refreshCounts$.next();
  }

  requestRefreshStatusCounts(): void {
    this.refreshStatusCounts$.next();
  }
}
