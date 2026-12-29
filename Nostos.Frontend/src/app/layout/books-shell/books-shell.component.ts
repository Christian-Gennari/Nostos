/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { DrawerFocusDirective } from '../../core/directives/drawer-focus.directive';
import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { BooksSidebarBridgeService } from '../../library/books-sidebar-bridge.service';
import { SidebarCollections } from '../../library/sidebar-collections/sidebar-collections.component';
import { PHONE_QUERY } from '../../ui/breakpoints';
import { lockScrollWhile } from '../../ui/scroll-lock/scroll-lock.service';

/**
 * The Books room's frame, matching Brain's shape: one persistent left sidebar
 * (`Home`, `All books`, reading states, `To read`, `Media`, and `Collections`)
 * shared across `/home` and `/library` so switching views never remounts the
 * sidebar or shifts the floating dock. On phones the sidebar acts as a slide-in
 * drawer opened from the top-left menu trigger on both views.
 */
@Component({
  selector: 'app-books-shell',
  standalone: true,
  imports: [DrawerFocusDirective, RouterOutlet, SidebarCollections],
  templateUrl: './books-shell.component.html',
  styleUrl: './books-shell.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BooksShell {
  private readonly preferences = inject(LibraryPreferencesService);
  protected readonly bridge = inject(BooksSidebarBridgeService);

  readonly sidebarExpanded = this.preferences.sidebarExpanded;

  constructor() {
    lockScrollWhile(() => this.sidebarExpanded(), PHONE_QUERY);
  }

  toggleSidebar(): void {
    this.preferences.setSidebarExpanded(!this.sidebarExpanded());
  }
}
