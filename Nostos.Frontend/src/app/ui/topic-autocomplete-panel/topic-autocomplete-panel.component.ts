import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Output,
  effect,
  inject,
  input,
  untracked,
} from '@angular/core';

import {
  AnchoredPopoverDirective,
  type PopoverDismissReason,
  type PopoverPlacement,
} from '../anchored-popover/anchored-popover';
import { NO_TOPICS_YET, TopicOptionComponent } from '../topic-option/topic-option.component';
import { TopicAutocompleteService } from './topic-autocomplete.service';

/** Above the textarea when there is room, below it when there is not. */
const PLACEMENTS: readonly PopoverPlacement[] = [
  { side: 'top', align: 'start', gap: 6 },
  { side: 'bottom', align: 'start', gap: 6 },
];

/**
 * The `[[` suggestions behind a note's words: a list anchored to the textarea,
 * above it when there is room and below it when there is not. It renders as a
 * native `popover="manual"` in the top layer, so a scrolling or clipping
 * ancestor (the reader panel, a card near the top of a list) cannot cut it off,
 * while focus stays in the textarea and sibling popovers are left alone. A
 * topic that is a label is added with the composer's **+ Topic** pill instead.
 */
@Component({
  standalone: true,
  selector: 'topic-autocomplete-panel',
  imports: [AnchoredPopoverDirective, TopicOptionComponent],
  templateUrl: './topic-autocomplete-panel.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./topic-autocomplete-panel.css'],
})
export class TopicAutocompletePanel {
  readonly auto = inject(TopicAutocompleteService);
  readonly noTopics = NO_TOPICS_YET;
  protected readonly placements = PLACEMENTS;

  /** The textarea the inline suggestion list hangs from. */
  readonly anchor = input<HTMLElement | null>(null);

  @Output() topicNameSelected = new EventEmitter<string>();
  @Output() cancelled = new EventEmitter<void>();

  constructor() {
    effect(() => {
      if (this.auto.keyboardMoves() === 0) return;
      const id = untracked(() => this.auto.activeOptionId());
      if (!id) return;
      document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  select(name: string, event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    this.auto.clear();
    this.topicNameSelected.emit(name);
  }

  cancel(event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    this.auto.clear();
    this.cancelled.emit();
  }

  protected onPopoverDismiss(_reason: PopoverDismissReason): void {
    this.auto.clear();
  }

  protected panelWidth(): number {
    const anchor = this.anchor();
    if (!anchor) return 240;
    const width = anchor.getBoundingClientRect?.().width || anchor.clientWidth || 0;
    return Math.min(Math.max(width, 240), 420);
  }
}
