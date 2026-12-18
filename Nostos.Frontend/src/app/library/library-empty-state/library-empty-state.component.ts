/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ButtonComponent } from '../../ui/button/button.component';
import { EmptyStateComponent } from '../../ui/empty-state/empty-state.component';

/**
 * What the shelf says when it has no books to show (issue #1202): the search
 * found nothing, the filters did not, or the library is genuinely empty — each
 * with the one action that resolves it.
 *
 * One empty state for both views, extracted so the wording and the "which one
 * emptied it" decision live in one place instead of inside two `@for … @empty`
 * blocks. The caller only says what it knows: the search text and whether any
 * filter is on.
 *
 * The genuinely empty library also shows the first-quote path: add or import,
 * keep a line, cite it in Studio. New readers who uploaded books but never
 * kept or cited a line did not know that path existed, and highlight import
 * lives in Settings, out of sight from an empty shelf.
 */
@Component({
  selector: 'app-library-empty-state',
  standalone: true,
  imports: [EmptyStateComponent, ButtonComponent, RouterLink],
  template: `
    @if (search()) {
      <nostos-empty-state icon="book" [message]="searchMessage()">
        <button appButton variant="secondary" size="sm" type="button" (click)="clearSearch.emit()">Clear search</button>
      </nostos-empty-state>
    } @else if (hasFilters()) {
      <nostos-empty-state icon="book" message="Nothing matches these filters">
        <button appButton variant="secondary" size="sm" type="button" (click)="clearFilters.emit()">Clear filters</button>
      </nostos-empty-state>
    } @else {
      <nostos-empty-state icon="book" message="Your library is empty">
        <section class="first-quote" aria-labelledby="first-quote-title" data-testid="first-quote-guide">
          <h2 id="first-quote-title" class="first-quote__title">Start your first quote</h2>
          <ol class="first-quote__steps">
            <li>Add a book, or bring in highlights you already have from Kindle, Readwise, Kobo or Apple Books.</li>
            <li>Keep a line you want to remember.</li>
            <li>Open Studio, type &#64;, and pick the line. It arrives with its source attached.</li>
          </ol>
        </section>
        <button appButton variant="primary" type="button" (click)="addBook.emit()">Add your first book</button>
        <a
          appButton
          variant="secondary"
          routerLink="/settings"
          [queryParams]="importQuery"
          data-testid="first-quote-import"
          >Import highlights</a
        >
      </nostos-empty-state>
    }
  `,
  styles: [
    `
      :host {
        display: block;
      }

      /* Sits in the empty state's action row, on a line of its own above the
         two actions (a full-width flex item forces the wrap). The steps read
         left-aligned in a centred column. */
      .first-quote {
        display: grid;
        flex: 0 0 100%;
        justify-items: center;
        margin: 0.5rem 0 0.75rem;
      }

      .first-quote__title {
        margin: 0 0 0.5rem;
        color: var(--color-text-main);
        font-size: var(--text-sm);
        font-weight: var(--fw-medium);
      }

      .first-quote__steps {
        display: grid;
        box-sizing: border-box;
        max-width: 30rem;
        gap: 0.35rem;
        margin: 0;
        padding-left: 1.5rem;
        color: var(--color-text-light);
        font-size: var(--text-sm);
        line-height: 1.5;
        text-align: left;
      }

      .first-quote__steps li::marker {
        color: var(--color-text-muted);
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'books-empty-state' },
})
export class LibraryEmptyState {
  /** The search text, trimmed: empty when there is none. */
  readonly search = input('', { transform: (value: string) => value.trim() });
  /** Whether a status, format or collection filter is on. */
  readonly hasFilters = input(false);

  readonly clearSearch = output<void>();
  readonly clearFilters = output<void>();
  readonly addBook = output<void>();

  /** Settings opens on its Import section, where highlight imports start. */
  protected readonly importQuery = { section: 'import' };

  protected readonly searchMessage = computed(() => `No books match "${this.search()}"`);
}
