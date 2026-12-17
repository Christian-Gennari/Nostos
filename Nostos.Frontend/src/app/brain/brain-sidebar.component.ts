import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

import type { TopicDto } from '../core/services/topics.service';
import { LibraryPreferencesService } from '../core/services/library-preferences.service';
import { DropdownComponent, type DropdownOption } from '../ui/dropdown/dropdown.component';
import { IconButtonComponent } from '../ui/icon-button/icon-button.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { BrandLockupComponent } from '../ui/brand-lockup/brand-lockup.component';
import { InlineRenameComponent } from '../ui/inline-rename/inline-rename.component';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { NOSTOS_MENU } from '../ui/menu/menu.component';
import { BrainStateService } from './brain-state.service';
import { BrainTopicActionsService } from './brain-topic-actions.service';
import { isTopicSort } from './brain.helpers';

/**
 * The Brain's sidebar: the fixed places (All notes, Passages, Unsorted, Map)
 * with their counts, then every topic. Built like the Library's sidebar, with
 * topics in the place collections have there.
 */
@Component({
  selector: 'app-brain-sidebar',
  standalone: true,
  imports: [
    RouterLink,
    RouterLinkActive,
    DropdownComponent,
    IconButtonComponent,
    NostosIconComponent,
    BrandLockupComponent,
    InlineRenameComponent,
    EmptyStateComponent,
    ...NOSTOS_MENU,
  ],
  templateUrl: './brain-sidebar.component.html',
  styleUrls: ['./brain-sidebar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BrainSidebarComponent {
  readonly state = inject(BrainStateService);
  readonly actions = inject(BrainTopicActionsService);
  private readonly preferences = inject(LibraryPreferencesService);

  /**
   * The Library's one sidebar preference: the shelf's toggle and this one move
   * together, and the shell reads the same signal for the column's width.
   */
  readonly expanded = this.preferences.sidebarExpanded;

  /**
   * Fine-pointer rows show their rename/delete overlay on hover or focus and
   * hide the touch menu in CSS; touch rows are the reverse. Rendering only the
   * one the pointer can use keeps the other's icon components out of the
   * initial change-detection pass. Without matchMedia, as in jsdom, the touch
   * menu is rendered.
   */
  private readonly finePointer = signal(matchesFinePointer());
  private readonly activeTopicId = signal<string | null>(null);
  readonly sortOptions = [
    { value: 'usage', label: 'Most used' },
    { value: 'az', label: 'A–Z' },
  ] satisfies readonly DropdownOption[];

  constructor() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(FINE_POINTER_QUERY);
    this.finePointer.set(media.matches);
    const onChange = (event: MediaQueryListEvent) => {
      this.finePointer.set(event.matches);
      this.activeTopicId.set(null);
    };
    media.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => media.removeEventListener('change', onChange));
  }

  showFineActions(topicId: string): boolean {
    return this.finePointer() && this.activeTopicId() === topicId;
  }

  showTouchMenu(): boolean {
    return !this.finePointer();
  }

  onListMouseOver(event: MouseEvent): void {
    if (!this.finePointer()) return;
    const row = this.rowShell(event.target);
    if (!row) return;
    const id = row.dataset['topicShell'];
    if (id) this.activeTopicId.set(id);
  }

  onListMouseOut(event: MouseEvent): void {
    if (!this.finePointer()) return;
    const row = this.rowShell(event.target);
    const id = row?.dataset['topicShell'];
    if (!row || !id || this.activeTopicId() !== id) return;
    if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
    if (row.contains(document.activeElement)) return;
    this.activeTopicId.set(null);
  }

  onListFocusIn(event: FocusEvent): void {
    if (!this.finePointer()) return;
    const id = this.rowShell(event.target)?.dataset['topicShell'];
    if (id) this.activeTopicId.set(id);
  }

  onListFocusOut(event: FocusEvent): void {
    if (!this.finePointer()) return;
    const row = this.rowShell(event.target);
    const id = row?.dataset['topicShell'];
    if (!row || !id || this.activeTopicId() !== id) return;
    if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
    if (row.matches(':hover')) return;
    this.activeTopicId.set(null);
  }

  private rowShell(target: EventTarget | null): HTMLElement | null {
    return target instanceof Element ? target.closest<HTMLElement>('[data-topic-shell]') : null;
  }

  setSort(value: string): void {
    if (isTopicSort(value)) this.state.setTopicSort(value);
  }

  /** The Library's own toggle: one setting decides both sidebars. */
  toggle(): void {
    this.preferences.setSidebarExpanded(!this.expanded());
  }

  isRenaming(topic: TopicDto): boolean {
    return this.actions.renameId() === topic.id && this.actions.renameSurface() === 'sidebar';
  }
}

const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

function matchesFinePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(FINE_POINTER_QUERY).matches
    : false;
}
