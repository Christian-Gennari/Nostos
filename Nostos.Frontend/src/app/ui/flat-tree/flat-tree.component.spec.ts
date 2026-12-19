import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CdkDragMove } from '@angular/cdk/drag-drop';

import { FlatTreeComponent, NAME_TOOLTIP_DELAY_MS } from './flat-tree.component';

const items = [
  { id: 'a', name: 'Alpha', parentId: null },
  { id: 'b', name: 'Beta', parentId: null },
  { id: 'c', name: 'Child', parentId: 'a' },
  { id: 'd', name: 'Grandchild', parentId: 'c' },
];

describe('FlatTreeComponent', () => {
  let component: FlatTreeComponent;
  let fixture: ComponentFixture<FlatTreeComponent>;

  function expandAlpha(): void {
    const aRow = fixture.nativeElement.querySelector('[data-node-id="a"]') as HTMLElement;
    (aRow.querySelector('.toggle-btn') as HTMLButtonElement).click();
    fixture.detectChanges();
    // Also expand Child so Grandchild is visible; rows: a, c, d, b.
    const cRow = fixture.nativeElement.querySelector('[data-node-id="c"]') as HTMLElement;
    (cRow.querySelector('.toggle-btn') as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  function mockRowRect(selector: string, top: number, bottom: number): void {
    const el = fixture.nativeElement.querySelector(selector) as HTMLElement;
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      top,
      bottom,
      left: 0,
      right: 0,
      width: 0,
      height: bottom - top,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as unknown as DOMRect);
  }

  function dragMove(y: number): void {
    component.onDragMoved({ pointerPosition: { x: 0, y } } as unknown as CdkDragMove);
  }

  function dragNode(index: number): void {
    component.onDragStarted(component.treeNodes()[index]);
  }

  function row(id: string): HTMLElement {
    return fixture.nativeElement.querySelector(`[data-node-id="${id}"]`) as HTMLElement;
  }

  /** Opens a row's touch menu and returns the items now in the overlay. */
  function rowMenuItems(id: string): HTMLButtonElement[] {
    (row(id).querySelector('.row-menu-trigger') as HTMLButtonElement).click();
    fixture.detectChanges();
    return Array.from(document.querySelectorAll<HTMLButtonElement>('.nostos-menu-item'));
  }

  function closeMenus(): void {
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove());
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FlatTreeComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(FlatTreeComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('items', items);
    fixture.componentRef.setInput('treatAllAsFolders', true);
    fixture.detectChanges();
  });

  it('hovering a folder row emits an inside drop zone (no above/below)', () => {
    dragNode(1); // Beta
    dragMove(0); // pointer over the first row (Alpha)

    expect(component.dropIndicator()).toEqual({ nodeId: 'a', zone: 'inside' });
  });

  it('below all rows emits the root drop zone', () => {
    expandAlpha(); // exposes Child (parentId 'a'), which is draggable to root
    dragNode(1); // Child
    dragMove(500); // below every row

    expect(component.dropIndicator()).toEqual({ nodeId: '__root__', zone: 'inside' });
  });

  it('dropping inside a folder emits nodeMoved with that folder as parent', () => {
    const moved = vi.fn();
    component.nodeMoved.subscribe(moved);

    dragNode(1); // Beta
    dragMove(0); // over Alpha
    component.onDragEnded();

    expect(moved).toHaveBeenCalledWith({ item: items[1], newParentId: 'a' });
  });

  it('root drop emits nodeMoved with a null parent', () => {
    const moved = vi.fn();
    component.nodeMoved.subscribe(moved);

    expandAlpha();
    dragNode(1); // Child
    dragMove(500);
    component.onDragEnded();

    expect(moved).toHaveBeenCalledWith({ item: items[2], newParentId: null });
  });

  it('cycle guard rejects dropping an ancestor into its own descendant', () => {
    const moved = vi.fn();
    component.nodeMoved.subscribe(moved);

    expandAlpha(); // rows: Alpha, Child, Grandchild, Beta
    mockRowRect('[data-node-id="a"]', 0, 50);
    mockRowRect('[data-node-id="c"]', 100, 150);
    mockRowRect('[data-node-id="d"]', 200, 250);
    mockRowRect('[data-node-id="b"]', 300, 350);

    dragNode(1); // Child
    dragMove(225); // over Grandchild, which is a descendant of Child

    expect(component.dropIndicator()).toBeNull();
    component.onDragEnded();
    expect(moved).not.toHaveBeenCalled();
  });

  it('no-op guard rejects dropping a folder into its current parent', () => {
    const moved = vi.fn();
    component.nodeMoved.subscribe(moved);

    expandAlpha(); // rows: Alpha, Child, Grandchild, Beta
    mockRowRect('[data-node-id="a"]', 0, 50);
    mockRowRect('[data-node-id="c"]', 100, 150);
    mockRowRect('[data-node-id="d"]', 200, 250);
    mockRowRect('[data-node-id="b"]', 300, 350);

    dragNode(1); // Child (already inside Alpha)
    dragMove(25); // over Alpha

    expect(component.dropIndicator()).toBeNull();
    component.onDragEnded();
    expect(moved).not.toHaveBeenCalled();
  });

  it('only ever emits inside or root drop zones across many pointer positions', () => {
    expandAlpha(); // rows: Alpha, Child, Grandchild, Beta
    mockRowRect('[data-node-id="a"]', 0, 50);
    mockRowRect('[data-node-id="c"]', 100, 150);
    mockRowRect('[data-node-id="d"]', 200, 250);
    mockRowRect('[data-node-id="b"]', 300, 350);

    const zones = new Set<string>();

    dragNode(3); // Beta
    for (const y of [10, 120, 220]) {
      dragMove(y);
      const indicator = component.dropIndicator();
      if (indicator) zones.add(indicator.zone);
    }
    component.onDragEnded();

    dragNode(1); // Child
    dragMove(400); // below all rows -> root zone
    const rootIndicator = component.dropIndicator();
    if (rootIndicator) zones.add(rootIndicator.zone);

    expect(zones.size).toBeGreaterThan(0);
    expect([...zones].every((z) => z === 'inside')).toBe(true);
  });

  it('keyboard Enter still selects the node', () => {
    const selected = vi.fn();
    component.nodeSelected.subscribe(selected);

    const aRow = fixture.nativeElement.querySelector('[data-node-id="a"]') as HTMLElement;
    aRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });

  it('selects the row from a click on the folder glyph, not just the name', () => {
    const selected = vi.fn();
    component.nodeSelected.subscribe(selected);

    (row('b').querySelector('.type-icon') as HTMLElement).click();

    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
  });

  describe('touch row menu', () => {
    afterEach(closeMenus);

    it('opens from its own trigger without selecting the row', () => {
      const selected = vi.fn();
      component.nodeSelected.subscribe(selected);

      const items = rowMenuItems('b');

      expect(selected).not.toHaveBeenCalled();
      expect(items.map((item) => item.textContent?.trim())).toEqual(['Rename', 'Delete']);
      expect(fixture.nativeElement.querySelector('[data-node-id="b"] .row-menu-trigger')).toBeTruthy();
    });

    it('wires Rename and Delete to the existing outputs', () => {
      const renamed = vi.fn();
      const deleted = vi.fn();
      component.nodeRenamed.subscribe(renamed);
      component.nodeDeleted.subscribe(deleted);

      rowMenuItems('b').find((item) => item.textContent?.trim() === 'Rename')!.click();
      expect(renamed).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));

      rowMenuItems('b').find((item) => item.textContent?.trim() === 'Delete')!.click();
      expect(deleted).toHaveBeenCalledWith('b');
    });

    it('offers "New collection inside" only when the owner allows children', () => {
      fixture.componentRef.setInput('allowAddChild', true);
      fixture.detectChanges();

      const added = vi.fn();
      component.nodeAddChild.subscribe(added);

      const items = rowMenuItems('b');
      expect(items.map((item) => item.textContent?.trim())).toEqual([
        'New collection inside',
        'Rename',
        'Delete',
      ]);

      items[0].click();
      expect(added).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    });

    it('offers "Move to root" only for a nested row and moves it', () => {
      expandAlpha(); // exposes Child

      const moved = vi.fn();
      component.nodeMoved.subscribe(moved);

      const items = rowMenuItems('c');
      expect(items.map((item) => item.textContent?.trim())).toEqual(['Move to root', 'Rename', 'Delete']);

      items[0].click();
      expect(moved).toHaveBeenCalledWith({
        item: expect.objectContaining({ id: 'c' }),
        newParentId: null,
      });
    });
  });

  describe('while a row is being renamed', () => {
    let input: HTMLInputElement;
    let selected: ReturnType<typeof vi.fn<(node: unknown) => void>>;
    let saved: ReturnType<typeof vi.fn<(rename: unknown) => void>>;

    beforeEach(() => {
      selected = vi.fn<(node: unknown) => void>();
      saved = vi.fn<(rename: unknown) => void>();
      component.nodeSelected.subscribe((node) => selected(node));
      component.nodeRenameSaved.subscribe((rename) => saved(rename));
      fixture.componentRef.setInput('editingId', 'a');
      fixture.detectChanges();
      input = fixture.nativeElement.querySelector('.inline-rename-input');
    });

    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      return event;
    };

    it('lets Space type a space instead of selecting the row', () => {
      expect(press(' ').defaultPrevented).toBe(false);
      expect(selected).not.toHaveBeenCalled();
    });

    const typeName = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };

    it('saves on Enter without also selecting the row', () => {
      typeName('New name');
      press('Enter');
      expect(saved).toHaveBeenCalledWith({ id: 'a', newName: 'New name' });
      expect(selected).not.toHaveBeenCalled();
    });

    it('saves when the field is left with a changed name', () => {
      typeName('  Left behind  ');
      input.dispatchEvent(new FocusEvent('blur'));
      expect(saved).toHaveBeenCalledWith({ id: 'a', newName: 'Left behind' });
    });

    it('cancels, without saving, when the field is left unchanged or empty', () => {
      const cancelled = vi.fn();
      component.nodeRenameCancelled.subscribe(() => cancelled());
      typeName('');
      input.dispatchEvent(new FocusEvent('blur'));
      expect(saved).not.toHaveBeenCalled();
      expect(cancelled).toHaveBeenCalledTimes(1);
    });

    it('cancels on Escape', () => {
      const cancelled = vi.fn();
      component.nodeRenameCancelled.subscribe(() => cancelled());
      typeName('Changed');
      press('Escape');
      expect(cancelled).toHaveBeenCalledTimes(1);
      expect(saved).not.toHaveBeenCalled();
    });

    it('says under the field why an empty name cannot be saved', () => {
      typeName('');
      press('Enter');
      fixture.detectChanges();
      const error = fixture.nativeElement.querySelector('.inline-rename-error') as HTMLElement;
      expect(error.textContent).toBe('A name is required.');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(saved).not.toHaveBeenCalled();
    });

    it('refuses a sibling’s name when the owner asks for unique names', () => {
      fixture.componentRef.setInput('rejectDuplicateNames', true);
      fixture.detectChanges();
      const sibling = component.items().find((item) => item.id !== 'a' && (item.parentId ?? null) === null)!;
      typeName(sibling.name.toUpperCase());
      press('Enter');
      fixture.detectChanges();
      expect(saved).not.toHaveBeenCalled();
      expect(fixture.nativeElement.querySelector('.inline-rename-error')?.textContent).toContain('is already used here');
    });

    it('shows the owner’s refusal under the field', () => {
      fixture.componentRef.setInput('renameError', 'A collection with that name already exists here.');
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.inline-rename-error')?.textContent).toBe(
        'A collection with that name already exists here.',
      );
    });

    it('offers no Save or Cancel buttons', () => {
      const row = fixture.nativeElement.querySelector('[data-node-id="a"]') as HTMLElement;
      expect(row.querySelector('button[aria-label="Save name"]')).toBeNull();
      expect(row.querySelector('button[aria-label="Cancel rename"]')).toBeNull();
    });

    it('leaves the arrow keys to the caret', () => {
      expect(press('ArrowRight').defaultPrevented).toBe(false);
      expect(press('ArrowLeft').defaultPrevented).toBe(false);
    });
  });

  describe('drops from outside the tree', () => {
    const TYPE = 'application/x-test';

    function drag(type: 'dragover' | 'drop' | 'dragleave', row: HTMLElement, types: string[], payload = '["x"]'): Event {
      const event = new Event(type, { bubbles: true, cancelable: true });
      (event as unknown as { dataTransfer: unknown }).dataTransfer = {
        types,
        getData: () => payload,
        dropEffect: 'none',
      };
      row.dispatchEvent(event);
      return event;
    }

    beforeEach(() => {
      fixture.componentRef.setInput('acceptDropType', TYPE);
      fixture.detectChanges();
    });

    it('lights the row under an accepted drag and emits the payload on drop', () => {
      const row = fixture.nativeElement.querySelector('[data-node-id="b"]') as HTMLElement;
      const dropped = vi.fn();
      component.dropped.subscribe(dropped);

      expect(drag('dragover', row, [TYPE]).defaultPrevented).toBe(true);
      fixture.detectChanges();
      expect(row.getAttribute('data-drop-zone')).toBe('inside');

      drag('drop', row, [TYPE], '["book-1"]');
      fixture.detectChanges();
      expect(dropped).toHaveBeenCalledWith({ item: expect.objectContaining({ id: 'b' }), data: '["book-1"]' });
      expect(row.getAttribute('data-drop-zone')).toBeNull();
    });

    it('ignores drags of anything else', () => {
      const row = fixture.nativeElement.querySelector('[data-node-id="b"]') as HTMLElement;
      const dropped = vi.fn();
      component.dropped.subscribe(dropped);

      expect(drag('dragover', row, ['Files']).defaultPrevented).toBe(false);
      drag('drop', row, ['Files']);
      expect(dropped).not.toHaveBeenCalled();
    });

    it('offers "New collection inside…" on a row only when asked to', () => {
      expect(fixture.nativeElement.querySelector('[aria-label^="New collection inside"]')).toBeNull();
      fixture.componentRef.setInput('allowAddChild', true);
      fixture.detectChanges();
      const add = fixture.nativeElement.querySelector('[data-node-id="b"] [aria-label^="New collection inside"]') as HTMLButtonElement;
      const emitted = vi.fn();
      component.nodeAddChild.subscribe(emitted);
      add.click();
      expect(emitted).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    });
  });

  describe('truncated name tooltip', () => {
    function nameOf(id: string): HTMLElement {
      return row(id).querySelector('.node-name') as HTMLElement;
    }

    function setWidths(el: HTMLElement, clientWidth: number, scrollWidth: number): void {
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
      Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
    }

    function pointer(type: string, pointerType = 'mouse'): Event {
      const event = new MouseEvent(type, { bubbles: false });
      Object.defineProperty(event, 'pointerType', { configurable: true, value: pointerType });
      return event;
    }

    function tooltip(): HTMLElement | null {
      return fixture.nativeElement.querySelector('.name-tooltip') as HTMLElement | null;
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows the full name after a long hover only when the label is truncated', () => {
      vi.useFakeTimers();
      const name = nameOf('b');
      setWidths(name, 120, 240);

      name.dispatchEvent(pointer('pointerenter'));
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS - 1);
      fixture.detectChanges();
      expect(tooltip()).toBeNull();

      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(tooltip()?.textContent?.trim()).toBe('Beta');
      expect(tooltip()?.getAttribute('aria-hidden')).toBe('true');
      expect(component.nameTooltip()?.text).toBe('Beta');
    });

    it('never opens for a label that fits', () => {
      vi.useFakeTimers();
      const name = nameOf('b');
      setWidths(name, 120, 120);

      name.dispatchEvent(pointer('pointerenter'));
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS * 2);
      fixture.detectChanges();

      expect(component.nameTooltip()).toBeNull();
      expect(tooltip()).toBeNull();
    });

    it('cancels a pending tip when the pointer leaves before the delay', () => {
      vi.useFakeTimers();
      const name = nameOf('b');
      setWidths(name, 120, 240);

      name.dispatchEvent(pointer('pointerenter'));
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS - 1);
      name.dispatchEvent(pointer('pointerleave'));
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS);
      fixture.detectChanges();

      expect(component.nameTooltip()).toBeNull();
    });

    it('rechecks truncation just before opening', () => {
      vi.useFakeTimers();
      const name = nameOf('b');
      setWidths(name, 120, 240);

      name.dispatchEvent(pointer('pointerenter'));
      setWidths(name, 120, 120);
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS);
      fixture.detectChanges();

      expect(component.nameTooltip()).toBeNull();
    });

    it('ignores synthesized touch pointers', () => {
      vi.useFakeTimers();
      const name = nameOf('b');
      setWidths(name, 120, 240);

      name.dispatchEvent(pointer('pointerenter', 'touch'));
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS);
      fixture.detectChanges();

      expect(component.nameTooltip()).toBeNull();
    });

    it('reveals on keyboard focus-visible and hides when focus leaves', () => {
      vi.useFakeTimers();
      const name = nameOf('b');
      setWidths(name, 120, 240);
      const rowEl = row('b');
      vi.spyOn(rowEl, 'matches').mockImplementation(
        (selector) => selector === ':focus-visible',
      );

      rowEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS);
      fixture.detectChanges();
      expect(component.nameTooltip()?.text).toBe('Beta');

      rowEl.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      fixture.detectChanges();
      expect(component.nameTooltip()).toBeNull();
    });

    it('closes an open tip when the pointer leaves', () => {
      vi.useFakeTimers();
      const name = nameOf('b');
      setWidths(name, 120, 240);

      name.dispatchEvent(pointer('pointerenter'));
      vi.advanceTimersByTime(NAME_TOOLTIP_DELAY_MS);
      fixture.detectChanges();
      expect(tooltip()).toBeTruthy();

      name.dispatchEvent(pointer('pointerleave'));
      fixture.detectChanges();

      expect(component.nameTooltip()).toBeNull();
      expect(tooltip()).toBeNull();
    });
  });

  it('opens the folders above the marked row, once', () => {
    fixture.componentRef.setInput('activeId', 'd');
    fixture.detectChanges();

    expect(component.treeNodes().map((n) => n.id)).toEqual(['a', 'c', 'd', 'b']);

    // Closing a folder afterwards is respected.
    component.expandedIds.set(new Set());
    fixture.detectChanges();
    expect(component.treeNodes().map((n) => n.id)).toEqual(['a', 'b']);
  });
});
