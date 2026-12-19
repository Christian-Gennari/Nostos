import {
  Component,
  input,
  output,
  signal,
  computed,
  inject,
  DestroyRef,
  ElementRef,
  ChangeDetectionStrategy,
  effect,
  untracked,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { DragDropModule, CdkDragMove } from '@angular/cdk/drag-drop';
import { buildFlatTree, FlatTreeNode, TreeItem } from './flat-tree.helper';
import { NostosIconComponent } from '../icon/nostos-icon.component';
import { IconButtonComponent } from '../icon-button/icon-button.component';
import { InlineRenameComponent } from '../inline-rename/inline-rename.component';
import { EmptyStateComponent } from '../empty-state/empty-state.component';
import { NOSTOS_MENU } from '../menu/menu.component';
import {
  AnchoredPopoverDirective,
  type PopoverPlacement,
} from '../anchored-popover/anchored-popover';

export interface DropIndicator {
  nodeId: string;
  zone: 'inside';
}

/** How long a truncated row name must stay hovered or focused before its full text shows. */
export const NAME_TOOLTIP_DELAY_MS = 500;

/** Under the name when there is room; flip above or to the trailing edge if not. */
const NAME_TOOLTIP_PLACEMENTS: readonly PopoverPlacement[] = [
  { side: 'bottom', align: 'start', gap: 6 },
  { side: 'top', align: 'start', gap: 6 },
  { side: 'bottom', align: 'end', gap: 6 },
  { side: 'top', align: 'end', gap: 6 },
];

export interface NameTooltipState {
  readonly text: string;
  readonly anchor: HTMLElement;
}

function isTruncatedText(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth;
}

function isKeyboardFocusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    // Engines (and jsdom) without :focus-visible fall back to no keyboard tip.
    return false;
  }
}

@Component({
  selector: 'app-flat-tree',
  imports: [
    IconButtonComponent,
    InlineRenameComponent,
    DragDropModule,
    NostosIconComponent,
    EmptyStateComponent,
    AnchoredPopoverDirective,
    ...NOSTOS_MENU,
  ],
  templateUrl: './flat-tree.component.html',
  styleUrls: ['./flat-tree.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.flat-tree--quiet]': "appearance() === 'quiet'" },
})
export class FlatTreeComponent {
  private readonly elRef = inject(ElementRef);

  readonly items = input.required<TreeItem[]>();
  readonly activeId = input<string | null>(null);
  readonly treatAllAsFolders = input(false);
  readonly editingId = input<string | null>(null);
  /** The owner's refusal of the last rename (the server said no). */
  readonly renameError = input<string | null>(null);
  /** A rename is being saved: the field holds its text and waits. */
  readonly renameBusy = input(false);
  /**
   * Refuse a name a sibling already has, before it is sent. On for the
   * Library's collections (the server refuses them too); off for Studio's
   * documents, where two drafts may share a name.
   */
  readonly rejectDuplicateNames = input(false);
  readonly emptyLabel = input('Nothing here yet');
  /**
   * `filled` marks the selected row with the solid primary pill (Studio's file
   * tree). `quiet` is for a tree sitting on the page ground beside other nav
   * rows (the Library's collections): the selected row takes the soft hover
   * tint, and counts are plain numbers rather than chips.
   */
  readonly appearance = input<'filled' | 'quiet'>('filled');
  /**
   * A MIME type of something the owner may drop onto a row (the Library drops
   * books onto collections). Empty: rows take only their own drag.
   */
  readonly acceptDropType = input<string | null>(null);
  /** Offer "New collection inside…" on each row. */
  readonly allowAddChild = input(false);

  readonly nodeSelected = output<TreeItem>();
  readonly nodeMoved = output<{ item: TreeItem; newParentId: string | null }>();
  readonly nodeRenamed = output<TreeItem>();
  readonly nodeDeleted = output<string>();
  readonly nodeRenameSaved = output<{ id: string; newName: string }>();
  readonly nodeRenameCancelled = output<void>();
  readonly nodeAddChild = output<TreeItem>();
  /** Something of `acceptDropType` was dropped on a row; `data` is its payload. */
  readonly dropped = output<{ item: TreeItem; data: string }>();
  readonly expandedIds = signal<Set<string>>(new Set());
  readonly dropIndicator = signal<DropIndicator | null>(null);
  readonly isDragging = signal(false);

  /** The truncated row name whose full text is showing, if any. */
  readonly nameTooltip = signal<NameTooltipState | null>(null);
  protected readonly tooltipPlacements = NAME_TOOLTIP_PLACEMENTS;
  private tooltipTimer: ReturnType<typeof setTimeout> | null = null;
  private tooltipTrigger: { el: HTMLElement; nodeId: string; kind: 'pointer' | 'focus' } | null =
    null;

  constructor() {
    const view = inject(DOCUMENT).defaultView;
    if (view) {
      view.addEventListener('scroll', this.onViewportChange, { capture: true, passive: true });
      view.addEventListener('resize', this.onViewportChange, { passive: true });
      inject(DestroyRef).onDestroy(() => {
        view.removeEventListener('scroll', this.onViewportChange, { capture: true });
        view.removeEventListener('resize', this.onViewportChange);
        this.hideNameTooltip();
      });
    }

    // A rename, a reload, or a row changing its label invalidates any open tip.
    effect(() => {
      this.items();
      this.editingId();
      untracked(() => this.hideNameTooltip());
    });

    // The marked row is never hidden inside a closed folder: a page made in a
    // folder, or opened from outside the list, shows where it lives.
    effect(() => {
      const id = this.activeId();
      if (!id) return;
      const items = this.items();
      const ancestors: string[] = [];
      let parent = items.find((i) => i.id === id)?.parentId ?? null;
      while (parent && !ancestors.includes(parent)) {
        ancestors.push(parent);
        parent = items.find((i) => i.id === parent)?.parentId ?? null;
      }
      // Once per place: a folder the reader then closes stays closed.
      const place = `${id}>${ancestors.join('>')}`;
      if (ancestors.length === 0 || place === this.lastRevealed) return;
      this.lastRevealed = place;
      untracked(() =>
        this.expandedIds.update((set) =>
          ancestors.every((a) => set.has(a)) ? set : new Set([...set, ...ancestors]),
        ),
      );
    });
  }

  private lastRevealed = '';
  private draggedNode: FlatTreeNode | null = null;
  private wasExpanded = false;

  /** The duplicate check for the row being renamed, when the owner wants one. */
  readonly renameValidate = computed(() => {
    const id = this.editingId();
    if (!id || !this.rejectDuplicateNames()) return null;
    const items = this.items();
    const parentId = items.find((item) => item.id === id)?.parentId ?? null;
    const taken = new Set(
      items
        .filter((item) => item.id !== id && (item.parentId ?? null) === parentId)
        .map((item) => item.name.trim().toLocaleLowerCase()),
    );
    return (name: string) =>
      taken.has(name.toLocaleLowerCase()) ? `“${name}” is already used here.` : null;
  });

  readonly treeNodes = computed(() =>
    buildFlatTree(this.items(), this.expandedIds(), this.treatAllAsFolders()),
  );

  private toggleExpandState(nodeId: string): void {
    this.expandedIds.update((set) => {
      const next = new Set(set);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }

  toggleExpand(event: MouseEvent, node: FlatTreeNode): void {
    event.stopPropagation();
    if (!node.expandable) return;
    this.hideNameTooltip();
    this.toggleExpandState(node.id);
  }

  /** Open a row so a child just added to it is visible. */
  expand(nodeId: string): void {
    this.expandedIds.update((set) => new Set(set).add(nodeId));
  }

  handleSelect(node: FlatTreeNode): void {
    this.hideNameTooltip();
    this.nodeSelected.emit(node.originalData);
  }

  // ── Truncated name tooltip ──────────────────────────────────
  // The full text is already in the DOM (the ellipsis is painted, not cut),
  // so this is a sighted-pointer/keyboard aid only: it never replaces the
  // accessible name and is marked decorative.

  onNamePointerEnter(node: FlatTreeNode, event: Event): void {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === 'touch') return;
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    this.scheduleNameTooltip(node, target, 'pointer');
  }

  onNamePointerLeave(event: Event): void {
    const pointer = event as PointerEvent;
    if (pointer.pointerType === 'touch') return;
    const target = event.currentTarget as HTMLElement | null;
    if (this.tooltipTrigger?.el === target) this.hideNameTooltip();
  }

  onRowFocusIn(node: FlatTreeNode, event: FocusEvent): void {
    if (event.target !== event.currentTarget) return;
    const row = event.currentTarget as HTMLElement | null;
    if (!row || !isKeyboardFocusVisible(row)) return;
    const name = row.querySelector<HTMLElement>('.node-name');
    if (name) this.scheduleNameTooltip(node, name, 'focus');
  }

  onRowFocusOut(): void {
    if (this.tooltipTrigger?.kind === 'focus') this.hideNameTooltip();
  }

  hideNameTooltip(): void {
    this.clearTooltipTimer();
    this.tooltipTrigger = null;
    if (this.nameTooltip()) this.nameTooltip.set(null);
  }

  private scheduleNameTooltip(
    node: FlatTreeNode,
    anchor: HTMLElement,
    kind: 'pointer' | 'focus',
  ): void {
    this.hideNameTooltip();
    if (!isTruncatedText(anchor)) return;
    this.tooltipTrigger = { el: anchor, nodeId: node.id, kind };
    this.tooltipTimer = setTimeout(() => {
      this.tooltipTimer = null;
      const trigger = this.tooltipTrigger;
      if (!trigger || trigger.el !== anchor || trigger.nodeId !== node.id) return;
      if (!anchor.isConnected || this.editingId() === node.id) return;
      const current = this.items().find((item) => item.id === node.id);
      if (!current || current.name !== node.name) return;
      if (!isTruncatedText(anchor)) return;
      this.nameTooltip.set({ text: node.name, anchor });
    }, NAME_TOOLTIP_DELAY_MS);
  }

  private clearTooltipTimer(): void {
    if (this.tooltipTimer === null) return;
    clearTimeout(this.tooltipTimer);
    this.tooltipTimer = null;
  }

  private readonly onViewportChange = (): void => {
    if (this.tooltipTimer !== null || this.tooltipTrigger || this.nameTooltip()) {
      this.hideNameTooltip();
    }
  };

  /**
   * `event` is absent when the move comes from the touch row menu: that menu
   * renders in the CDK overlay, outside the row, so there is no row click to
   * keep it from.
   */
  moveToRoot(node: FlatTreeNode, event?: Event): void {
    event?.stopPropagation();
    this.hideNameTooltip();
    this.nodeMoved.emit({ item: node.originalData, newParentId: null });
  }

  // ── Drag & Drop ──────────────────────────────────────────────

  private carriesAccepted(event: DragEvent): boolean {
    const type = this.acceptDropType();
    return !!type && !!event.dataTransfer?.types.includes(type);
  }

  onExternalDragOver(event: DragEvent, node: FlatTreeNode): void {
    if (!this.carriesAccepted(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    if (this.dropIndicator()?.nodeId !== node.id) this.dropIndicator.set({ nodeId: node.id, zone: 'inside' });
  }

  onExternalDragLeave(event: DragEvent, node: FlatTreeNode): void {
    if (!this.carriesAccepted(event)) return;
    const to = event.relatedTarget as Node | null;
    if (to && (event.currentTarget as HTMLElement).contains(to)) return;
    if (this.dropIndicator()?.nodeId === node.id) this.dropIndicator.set(null);
  }

  onExternalDrop(event: DragEvent, node: FlatTreeNode): void {
    const type = this.acceptDropType();
    if (!type || !this.carriesAccepted(event)) return;
    event.preventDefault();
    this.dropIndicator.set(null);
    this.dropped.emit({ item: node.originalData, data: event.dataTransfer!.getData(type) });
  }

  onDragStarted(node: FlatTreeNode): void {
    this.hideNameTooltip();
    this.draggedNode = node;
    this.isDragging.set(true);

    // Collapse expanded folder so children visually travel with it
    if (node.isExpanded) {
      this.wasExpanded = true;
      this.expandedIds.update((set) => {
        const next = new Set(set);
        next.delete(node.id);
        return next;
      });
    } else {
      this.wasExpanded = false;
    }
  }

  onDragMoved(event: CdkDragMove): void {
    if (!this.draggedNode) return;

    const pointerY = event.pointerPosition.y;
    const rows: NodeListOf<HTMLElement> = this.elRef.nativeElement.querySelectorAll(
      '.tree-row:not(.cdk-drag-placeholder)',
    );

    let indicator: DropIndicator | null = null;

    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (pointerY < rect.top || pointerY > rect.bottom) continue;

      const nodeId = row.dataset['nodeId'];
      if (!nodeId || nodeId === this.draggedNode.id) break;

      const node = this.treeNodes().find((n) => n.id === nodeId);
      if (!node) break;

      // Honest drop model: only "drop inside a folder" is offered. No above/below
      // insertion zones; siblings stay alphabetically sorted.
      if (node.type === 'Folder') {
        indicator = { nodeId, zone: 'inside' };

        // Validate: reject no-ops and circular nesting
        if (
          this.draggedNode.parentId === nodeId ||
          this.isDescendantOf(nodeId, this.draggedNode.id)
        ) {
          indicator = null;
        }
      }

      break;
    }

    // Below all rows → root drop zone
    if (!indicator && rows.length > 0 && this.draggedNode.parentId !== null) {
      const lastRow = rows[rows.length - 1];
      const lastRect = lastRow.getBoundingClientRect();
      if (pointerY > lastRect.bottom) {
        indicator = { nodeId: '__root__', zone: 'inside' };
      }
    }

    this.dropIndicator.set(indicator);
  }

  onDragEnded(): void {
    const dragged = this.draggedNode;
    const indicator = this.dropIndicator();

    if (dragged && indicator) {
      this.performDrop(dragged, indicator);
    } else if (dragged && this.wasExpanded) {
      // Restore expanded state for cancelled drag
      this.expandedIds.update((set) => {
        const s = new Set(set);
        s.add(dragged.id);
        return s;
      });
    }

    this.draggedNode = null;
    this.isDragging.set(false);
    this.dropIndicator.set(null);
    this.wasExpanded = false;
  }

  private performDrop(dragged: FlatTreeNode, indicator: DropIndicator): void {
    // Root drop zone
    if (indicator.nodeId === '__root__') {
      if (dragged.parentId !== null) {
        this.nodeMoved.emit({ item: dragged.originalData, newParentId: null });
      }
      return;
    }

    const targetNode = this.treeNodes().find((n) => n.id === indicator.nodeId);
    if (!targetNode) return;

    const newParentId = targetNode.id;
    this.expandedIds.update((set) => {
      const s = new Set(set);
      s.add(targetNode.id);
      return s;
    });

    if (dragged.parentId === newParentId) return;
    if (this.isDescendantOf(newParentId, dragged.id)) {
      return;
    }

    this.nodeMoved.emit({ item: dragged.originalData, newParentId });
  }

  private isDescendantOf(nodeId: string, potentialAncestorId: string): boolean {
    if (nodeId === potentialAncestorId) return true;
    const allItems = this.items();
    let currentId: string | null = nodeId;
    while (currentId !== null) {
      const item = allItems.find((i) => i.id === currentId);
      if (!item) return false;
      const pid = item.parentId ?? null;
      if (pid === potentialAncestorId) return true;
      currentId = pid;
    }
    return false;
  }

  // ── Keyboard Navigation ──────────────────────────────────────

  onKeydown(event: KeyboardEvent, node: FlatTreeNode): void {
    // Only keys aimed at the row itself. Keys typed into the inline rename
    // field bubble up here too: Space used to be swallowed (a name could not
    // contain one), Enter selected the row on top of saving the rename, and
    // the arrow keys folded folders while moving the caret.
    if (event.target !== event.currentTarget) return;
    switch (event.key) {
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.handleSelect(node);
        break;
      case 'ArrowRight':
        if (node.expandable && !node.isExpanded) {
          event.preventDefault();
          this.toggleExpandState(node.id);
        }
        break;
      case 'ArrowLeft':
        if (node.expandable && node.isExpanded) {
          event.preventDefault();
          this.toggleExpandState(node.id);
        }
        break;
    }
  }
}
