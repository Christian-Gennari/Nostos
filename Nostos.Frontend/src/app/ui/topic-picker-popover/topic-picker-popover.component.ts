import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  AnchoredPopoverDirective,
  type PopoverDismissReason,
  type PopoverPlacement,
} from '../anchored-popover/anchored-popover';
import { isPhoneViewport } from '../breakpoints';
import { ButtonComponent } from '../button/button.component';
import { IconButtonComponent } from '../icon-button/icon-button.component';
import { ModalShell } from '../modal-shell/modal-shell.component';
import type { TopicDto } from '../../core/services/topics.service';
import { NostosIconComponent } from '../icon/nostos-icon.component';
import { InputDirective } from '../form-control/form-control.directive';
import { TRY_AGAIN } from '../empty-state/empty-state.component';
import { NO_TOPICS_MATCH, NO_TOPICS_YET, TopicOptionComponent } from '../topic-option/topic-option.component';
import { hasTopic, newTopicName, rankTopicChoices, topicChoices } from '../note-item/note-item.helpers';
import { NO_TOPIC_SUGGESTIONS, TOPIC_SUGGESTIONS_FAILED } from './topic-suggestion-copy';

/** Placement under/over the trigger, flipping and clamping at the edges. */
const PLACEMENTS: readonly PopoverPlacement[] = [
  { side: 'bottom', align: 'start', gap: 6 },
  { side: 'top', align: 'start', gap: 6 },
  { side: 'bottom', align: 'end', gap: 6 },
];

/**
 * Where AI topic suggestions are; `off` hides the group entirely. `empty` is a
 * finished turn that found nothing (a result, not an outage), `error` a turn
 * that failed and can be asked again.
 */
export type TopicSuggestionState = 'off' | 'loading' | 'ready' | 'empty' | 'error';

interface PickerOption {
  kind: 'topic' | 'create' | 'suggestion';
  name: string;
  count?: number;
}

let nextPickerId = 0;

/**
 * Choose a topic for a note: type to filter, Enter to take the highlighted
 * name, a new name creates the topic. AI suggestions, when the caller has
 * them, are a quiet group under the matches.
 *
 * It is a listbox driven from its own text field (focus stays in the field,
 * the active option is announced through aria-activedescendant). On a wide
 * viewport it is a native `popover="auto"` anchored to its trigger (top layer
 * + CSS Anchor Positioning when supported); at phone width it is a modal sheet
 * instead: a popover under the field would sit behind the soft keyboard, so
 * the field goes to the top and the list scrolls in the space above it.
 */
@Component({
  selector: 'app-topic-picker-popover',
  standalone: true,
  imports: [NgTemplateOutlet, NostosIconComponent, InputDirective, TopicOptionComponent, ModalShell, IconButtonComponent, ButtonComponent, AnchoredPopoverDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #fieldTpl>
      <label class="visually-hidden" [attr.for]="inputId">{{ label() }}</label>
      <input
        appInput
        [controlSize]="sheet ? 'normal' : 'compact'"
        class="picker-field"
        type="text"
        autocomplete="off"
        enterkeyhint="done"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded="true"
        [id]="inputId"
        [attr.aria-controls]="listId"
        [attr.aria-activedescendant]="activeId()"
        [placeholder]="placeholder()"
        [value]="query()"
        (input)="setQuery($any($event.target).value)"
        (keydown)="onKeydown($event)"
      />
    </ng-template>

    <ng-template #listTpl>
      <ul class="picker-list" role="listbox" [id]="listId" [attr.aria-label]="label()">
        @for (option of options(); track option.kind + option.name; let i = $index) {
          @if (option.kind === 'suggestion' && (i === 0 || options()[i - 1].kind !== 'suggestion')) {
            <li class="picker-group" role="presentation">
              <nostos-icon concept="aiSuggestion" [size]="12" />Suggested
            </li>
          }
          <li
            appTopicOption
            role="option"
            [id]="optionId(i)"
            [name]="option.name"
            [kind]="option.kind"
            [count]="option.count"
            [active]="i === active()"
            [attr.aria-selected]="i === active()"
            (mousedown)="$event.preventDefault()"
            (mouseenter)="active.set(i)"
            (click)="choose(option)"
          ></li>
        }
        @if (options().length === 0 && suggestionState() !== 'loading') {
          <li class="picker-empty" role="presentation">{{ query().trim() ? noMatch : noTopics }}</li>
        }
      </ul>
      <!-- The suggestion state is a status, not an option: a listbox may hold
           only options, and a failure offers a button. -->
      @if (suggestionState() === 'loading') {
        <div class="picker-group picker-status" role="status">
          <nostos-icon concept="aiSuggestion" [size]="12" />Finding suggestions…
        </div>
      } @else if (suggestionState() === 'empty') {
        <div class="picker-group picker-status" role="status">{{ noSuggestions }}</div>
      } @else if (suggestionState() === 'error') {
        <div class="picker-group picker-status" role="status">
          {{ suggestionsFailed }}
          <button
            appButton
            variant="link"
            size="sm"
            type="button"
            (mousedown)="$event.preventDefault()"
            (click)="retrySuggestions()"
          >{{ tryAgain }}</button>
        </div>
      }
    </ng-template>

    @if (sheet) {
      <app-modal-shell
        [isOpen]="true"
        variant="sheet"
        class="picker-sheet"
        [maxWidth]="'460px'"
        [maxHeight]="'min(560px, calc(100dvh - 2.5rem))'"
        [ariaLabel]="label()"
        (closed)="closed.emit()"
      >
        <div shellHeader class="sheet-head">
          <div class="sheet-title-row">
            <h2 class="sheet-title">{{ label() }}</h2>
            <button
              appIconButton
              type="button"
              icon="x"
              [glyphSize]="18"
              class="sheet-close"
              title="Close"
              aria-label="Close"
              (click)="closed.emit()"
            ></button>
          </div>
          <ng-container [ngTemplateOutlet]="fieldTpl"></ng-container>
        </div>
        <ng-container [ngTemplateOutlet]="listTpl"></ng-container>
      </app-modal-shell>
    } @else {
      <div
        class="nostos-popover nostos-topic-picker-pane"
        popover="auto"
        appAnchoredPopover
        [anchor]="resolvedOrigin()"
        [placements]="placements"
        (dismissed)="onPopoverDismiss($event)"
      >
        <div class="picker" role="dialog" [attr.aria-label]="label()">
          <ng-container [ngTemplateOutlet]="fieldTpl"></ng-container>
          <ng-container [ngTemplateOutlet]="listTpl"></ng-container>
        </div>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
      }

      .picker {
        width: min(20rem, calc(100vw - 2rem));
        padding: 0.4rem;
        border: 1px solid var(--border-color);
        border-radius: var(--radius-popover);
        background: var(--bg-surface);
        box-shadow: var(--shadow-md);
      }

      .picker-field {
        width: 100%;
      }

      .picker-list {
        list-style: none;
        margin: 0.35rem 0 0;
        padding: 0;
        max-height: 17rem;
        overflow-y: auto;
      }

      .picker-group {
        display: flex;
        align-items: center;
        gap: 0.35rem;
        margin-top: 0.35rem;
        padding: 0.45rem 0.6rem 0.2rem;
        border-top: 1px solid var(--border-color);
        color: var(--color-text-light);
        font-size: 0.68rem;
        font-weight: var(--fw-semibold);
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }

      .picker-status {
        font-weight: var(--fw-regular);
        letter-spacing: 0;
        text-transform: none;
        font-size: var(--text-xs);
      }

      .picker-empty {
        padding: 0.6rem;
        color: var(--color-text-light);
        font-size: var(--text-sm);
      }

      /* Phone sheet: the shell owns the card; the list fills what is left. */
      .sheet-head {
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
      }

      .sheet-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }

      .sheet-title {
        margin: 0;
        color: var(--color-text-main);
        font-size: 1.05rem;
        font-weight: var(--fw-medium);
        line-height: 1.3;
      }

      .sheet-close {
        flex-shrink: 0;
        margin: -0.35rem -0.4rem -0.35rem 0;
      }

      .picker-sheet .picker-field {
        /* 16px: anything smaller makes iOS zoom the page when the field takes focus. */
        font-size: var(--text-md);
      }

      .picker-sheet .picker-list {
        margin: 0;
        padding: 0.375rem;
        max-height: none;
      }
    `,
  ],
})
export class TopicPickerPopoverComponent implements AfterViewInit, OnDestroy {
  /** Every topic there is, to choose from. */
  readonly topics = input<readonly TopicDto[]>([]);
  /** Names the note already has; they are not offered again. */
  readonly exclude = input<readonly string[]>([]);
  /** AI suggestions for this note, already free of names it has. */
  readonly suggestions = input<readonly string[]>([]);
  /** The AI suggestion turn: `ready`, `empty` (nothing found) or a failure. */
  readonly suggestionState = input<TopicSuggestionState>('off');
  readonly label = input('Add a topic');
  readonly placeholder = input('Find or create a topic…');
  /** The control that opened the picker: anchors the popover and gets focus back. */
  readonly origin = input<HTMLElement | null>(null);

  readonly chosen = output<string>();
  readonly closed = output<void>();
  /** Try again in the failure state: ask the same note's request once more. */
  readonly suggestionRetry = output<void>();

  readonly noTopics = NO_TOPICS_YET;
  readonly noMatch = NO_TOPICS_MATCH;
  readonly noSuggestions = NO_TOPIC_SUGGESTIONS;
  readonly suggestionsFailed = TOPIC_SUGGESTIONS_FAILED;
  readonly tryAgain = TRY_AGAIN;

  readonly inputId = `topic-picker-${nextPickerId++}`;
  readonly listId = `${this.inputId}-list`;

  /** Phone width: a sheet, not a popover. Fixed for the life of the picker. */
  readonly sheet = isPhoneViewport();
  protected readonly placements = PLACEMENTS;

  readonly query = signal('');
  readonly active = signal(0);

  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** What had focus when the picker opened, when no explicit origin was given. */
  private readonly initialOrigin = (() => {
    const active = this.document.activeElement;
    return active instanceof HTMLElement && active !== this.document.body ? active : null;
  })();
  private opener: HTMLElement | null = null;
  private destroyed = false;
  protected readonly resolvedOrigin = computed(() => this.origin() ?? this.initialOrigin);

  /** Every topic folded for matching once per list, not once per keystroke. */
  private readonly choices = computed(() => topicChoices(this.topics()));

  readonly options = computed<PickerOption[]>(() => {
    const exclude = this.exclude();
    const options: PickerOption[] = rankTopicChoices(this.choices(), this.query(), exclude)
      .map((topic) => ({ kind: 'topic', name: topic.name, count: topic.usageCount }));
    const create = newTopicName(this.topics(), this.query());
    if (create && !hasTopic(exclude, create)) options.push({ kind: 'create', name: create });
    if (this.suggestionState() === 'ready') {
      const q = this.query().trim().toLocaleLowerCase();
      for (const name of this.suggestions()) {
        if (hasTopic(exclude, name) || hasTopic(options.map((o) => o.name), name)) continue;
        if (q && !name.toLocaleLowerCase().includes(q)) continue;
        options.push({ kind: 'suggestion', name });
      }
    }
    return options;
  });

  readonly activeId = computed(() => (this.options().length ? this.optionId(this.active()) : null));

  ngAfterViewInit(): void {
    this.opener = this.resolvedOrigin();
    queueMicrotask(() => {
      if (this.destroyed) return;
      this.document.getElementById(this.inputId)?.focus();
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    // Closing hands focus back to the opener, unless the user already moved it
    // somewhere else on purpose (focus is then outside the picker).
    const origin = this.opener ?? this.resolvedOrigin();
    this.opener = null;
    if (!origin?.isConnected) return;
    const active = this.document.activeElement;
    if (!active || active === this.document.body || this.host.nativeElement.contains(active)) {
      origin.focus({ preventScroll: true });
    }
  }

  protected onPopoverDismiss(_reason: PopoverDismissReason): void {
    this.closed.emit();
  }

  optionId(index: number): string {
    return `${this.inputId}-option-${index}`;
  }

  setQuery(value: string): void {
    this.query.set(value);
    this.active.set(0);
  }

  onKeydown(event: KeyboardEvent): void {
    const count = this.options().length;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (count) this.active.set((this.active() + 1) % count);
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (count) this.active.set((this.active() - 1 + count) % count);
        break;
      case 'Enter': {
        event.preventDefault();
        const option = this.options()[this.active()];
        if (option) this.choose(option);
        break;
      }
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.closed.emit();
        break;
    }
  }

  choose(option: PickerOption): void {
    this.chosen.emit(option.name);
  }

  /**
   * Ask again. The field keeps focus: the button is replaced by the loading
   * row, and a keyboard user must stay in the picker they are typing into.
   */
  retrySuggestions(): void {
    this.suggestionRetry.emit();
    this.document.getElementById(this.inputId)?.focus();
  }
}
