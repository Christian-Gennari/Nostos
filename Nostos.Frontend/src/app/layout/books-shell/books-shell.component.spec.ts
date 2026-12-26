/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CollectionsService } from '../../core/services/collections.service';
import { LibraryChangesService } from '../../core/services/library-changes.service';
import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { ReadingListService } from '../../core/services/reading-list.service';
import { ToastService } from '../../core/services/toast.service';
import { BooksSidebarBridgeService } from '../../library/books-sidebar-bridge.service';
import { installTestMatchMedia } from '../../ui/breakpoints.testing';
import { BooksShell } from './books-shell.component';

@Component({ standalone: true, template: '<p>Child view</p>' })
class DummyChild {}

describe('BooksShell', () => {
  let fixture: ComponentFixture<BooksShell>;
  let component: BooksShell;
  let restoreMatchMedia: () => void;

  beforeEach(async () => {
    restoreMatchMedia = installTestMatchMedia();
    localStorage.clear();

    await TestBed.configureTestingModule({
      imports: [BooksShell],
      providers: [
        provideRouter([{ path: '**', component: DummyChild }]),
        {
          provide: CollectionsService,
          useValue: {
            list: vi.fn(() => of([])),
            getCounts: vi.fn(() => of([])),
          },
        },
        {
          provide: ReadingListService,
          useValue: {
            loaded: signal(true),
            count: signal(0),
            load: vi.fn(() => of([])),
          },
        },
        {
          provide: ToastService,
          useValue: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
        },
        {
          provide: LibraryChangesService,
          useValue: { watch: () => new Subject<void>() },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(BooksShell);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    restoreMatchMedia();
  });

  it('reflects sidebarExpanded on .layout-wrapper.books-layout directly', () => {
    const preferences = TestBed.inject(LibraryPreferencesService);
    preferences.setSidebarExpanded(false);
    fixture.detectChanges();

    const wrapper = fixture.nativeElement.querySelector('.layout-wrapper.books-layout') as HTMLElement;
    expect(wrapper.classList.contains('sidebar-collapsed')).toBe(true);

    component.toggleSidebar();
    fixture.detectChanges();

    expect(preferences.sidebarExpanded()).toBe(true);
    expect(wrapper.classList.contains('sidebar-collapsed')).toBe(false);
  });

  it('forwards sidebar book drop events through BooksSidebarBridgeService', () => {
    const bridge = TestBed.inject(BooksSidebarBridgeService);
    const received = vi.fn();
    const sub = bridge.booksDropped$.subscribe(received);

    bridge.emitBooksDropped({ collectionId: 'c1', bookIds: ['b1'] });
    expect(received).toHaveBeenCalledWith({ collectionId: 'c1', bookIds: ['b1'] });
    sub.unsubscribe();
  });
});
