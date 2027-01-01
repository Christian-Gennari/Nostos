import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';

import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { AssistantStatusService } from '../../ui/assistant/assistant-status.service';
import { AssistantVoiceService } from '../../ui/assistant/assistant-voice.service';
import { ButtonComponent } from '../../ui/button/button.component';
import { InputDirective, TextareaDirective } from '../../ui/form-control/form-control.directive';
import { FormFieldComponent } from '../../ui/form-field/form-field.component';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { ModalShell } from '../../ui/modal-shell/modal-shell.component';
import { NoteComposerComponent, draftForNote, draftToSave } from '../../ui/note-composer/note-composer.component';
import { ProgressComponent } from '../../ui/progress/progress.component';
import { QuoteBlockComponent } from '../../ui/quote-block/quote-block.component';
import type { PageCaptureJob, PageReading } from './page-capture.service';
import { OcrWord, printedPage, selectionText } from './page-ocr';
import { PagePhoto } from './page-photo.component';
import { WordRange, findOnPage, tapWord } from './page-words';

/** What the person wants kept, in their words. */
export interface PageCaptureWords {
  words: string;
  spoken: boolean;
  /** Only a page the person typed; null leaves it to the photo. */
  page: number | null;
}

/** A passage marked by hand: the quote as checked, the person's comment, the page. */
export interface PhotoQuote {
  text: string;
  comment: string;
  page: number | null;
  /** The note's pill topics (issue #1448). */
  topics?: string[];
}

export type PhotoQuoteStep = 'say' | 'finding' | 'unclear' | 'mark' | 'kept';

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/**
 * A quote from a photo of a page, from photo to saved note in one dialog
 * (issue #2085). The photographed page stays in view all the way: the person
 * says what to keep, Nostos finds it, and the passage is highlighted on the
 * photo itself. Where Nostos cannot find it, or without AI, the person marks
 * it there (issue #1292).
 *
 * `job` is what became of the words; without one the person has not said yet.
 */
@Component({
  selector: 'app-photo-quote-modal',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    FormsModule,
    ModalShell,
    ButtonComponent,
    FormFieldComponent,
    InputDirective,
    TextareaDirective,
    NostosIconComponent,
    NoteComposerComponent,
    ProgressComponent,
    QuoteBlockComponent,
    PagePhoto,
  ],
  // Its own recorder: the assistant's must not see this recording.
  providers: [AssistantVoiceService],
  templateUrl: './photo-quote-modal.component.html',
  styleUrl: './photo-quote-modal.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PhotoQuoteModal {
  readonly voice = inject(AssistantVoiceService);
  private readonly preferences = inject(LibraryPreferencesService);
  private readonly server = inject(AssistantStatusService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly reading = input.required<PageReading>();
  readonly job = input<PageCaptureJob | null>(null);
  readonly bookTitle = input('');
  /** Nostos can find the passage from the person's words. */
  readonly ai = input(false);
  /** The page the book is at. */
  readonly page = input<number | null>(null);
  readonly pageCount = input<number | null>(null);
  /** Paper has a printed page to save; an ebook has none. */
  readonly paper = input(true);
  /** A passage marked by hand is being saved. */
  readonly busy = input(false);

  readonly closed = output<void>();
  /** Another photo, in place of this one. */
  readonly retake = output<void>();
  readonly say = output<PageCaptureWords>();
  readonly save = output<PhotoQuote>();
  /** The quote as it stands after comparing it with the photo. */
  readonly checked = output<string>();
  /** AI may read the photo. */
  readonly allowed = output<void>();
  readonly discarded = output<void>();

  readonly photosToAi = this.preferences.pagePhotosToAi;
  /** Offered only when it works: words lost after speaking them are the worst outcome here. */
  readonly voiceEnabled = computed(() => this.preferences.assistantVoiceEnabled() && this.server.voiceAvailable());
  readonly touch = coarse();

  /** A value that starts again with every photo. */
  private perPhoto<T>(start: T) {
    return linkedSignal<PageReading, T>({ source: this.reading, computation: () => start });
  }

  /** The page's words, or null while it is being read. */
  readonly pageWords = this.perPhoto<readonly OcrWord[] | null>(null);

  readonly words = this.perPhoto('');
  /** Typing or speaking, once the person chose; else what suits the device. */
  private readonly chosen = this.perPhoto<'type' | 'speak' | null>(null);
  readonly typing = computed(
    () => !this.voiceEnabled() || (this.chosen() ?? (this.touch ? 'speak' : 'type')) === 'type',
  );
  private spoken = false;
  private saveWhenHeard = false;

  /** The person marks the passage, whatever Nostos found. */
  private readonly marking = this.perPhoto(false);
  readonly marked = this.perPhoto<WordRange | null>(null);
  readonly quote = this.perPhoto('');
  readonly comment = this.perPhoto('');
  readonly topics = this.perPhoto<readonly string[]>([]);

  private readonly typedPage = this.perPhoto<{ page: number | null } | null>(null);
  readonly pageValue = computed(() => {
    const typed = this.typedPage();
    if (typed) return typed.page;
    return this.job()?.page ?? printedPage(this.pageWords() ?? [], this.page(), this.pageCount()) ?? this.page();
  });

  readonly step = computed<PhotoQuoteStep>(() => {
    if (this.marking()) return 'mark';
    const state = this.job()?.state;
    if (!state) return this.ai() ? 'say' : 'mark';
    return state === 'working' ? 'finding' : state === 'needs-you' ? 'unclear' : 'kept';
  });

  readonly note = computed(() => this.job()?.note);
  readonly noteDraft = computed(() => draftForNote(this.note()?.content));
  readonly checkedQuote = linkedSignal(() => this.note()?.selectedText ?? '');
  readonly quoteChanged = computed(() => this.checkedQuote().trim() !== (this.note()?.selectedText ?? '').trim());

  /** What is highlighted on the photo. */
  readonly shown = computed(() => {
    if (this.step() === 'mark') return this.marked();
    return this.step() === 'kept' ? findOnPage(this.pageWords() ?? [], this.note()?.selectedText ?? '') : null;
  });

  readonly elapsed = computed(() => {
    const seconds = this.voice.elapsedSeconds();
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });

  /** Words or a mark a stray click beside the dialog must not lose. */
  readonly unsaved = computed(
    () =>
      this.voice.isBusy() ||
      (this.step() === 'say' && !!this.words().trim()) ||
      (this.step() === 'mark' && !!(this.quote().trim() || this.comment().trim())) ||
      (this.step() === 'kept' && this.quoteChanged()),
  );

  constructor() {
    effect((cleanup) => {
      const { words } = this.reading();
      let current = true;
      cleanup(() => (current = false));
      untracked(() => this.voice.cancel());
      this.spoken = false;
      words.then(
        (read) => current && this.pageWords.set(read),
        (error) => {
          // The person sees "no text"; the console says why (a missing engine
          // file, an unsupported browser) for whoever is debugging it.
          console.warn('Photo quote: reading the page failed', error);
          if (current) this.pageWords.set([]);
        },
      );
    });

    this.voice.onTranscript = (text) => {
      this.spoken = true;
      this.words.update((words) => [words.trim(), text].filter(Boolean).join(' '));
      if (this.saveWhenHeard) this.submitWords();
      else this.chosen.set('type');
      this.saveWhenHeard = false;
    };

    // The controls change with the step: focus follows, and the new title is read out.
    effect(() => {
      this.step();
      const typing = this.typing();
      afterNextRender(
        () => {
          const panel = this.host.nativeElement.querySelector('.capture-panel');
          const field = typing && this.step() === 'say' ? panel?.querySelector<HTMLElement>('textarea') : null;
          (field ?? panel?.querySelector<HTMLElement>('h3'))?.focus({ preventScroll: true });
        },
        { injector: this.injector },
      );
    });
  }

  // --- Say ---

  record(): void {
    this.saveWhenHeard = false;
    this.chosen.set('speak');
    this.voice.start();
  }

  /** Stops listening and keeps the passage at once, or lets the words be edited first. */
  finishSpeaking(keep: boolean): void {
    this.saveWhenHeard = keep;
    this.voice.stop();
  }

  type(): void {
    this.chosen.set('type');
  }

  submitWords(): void {
    const words = this.words().trim();
    if (!words) return;
    this.say.emit({ words, spoken: this.spoken, page: this.typedPage()?.page ?? null });
  }

  setPage(value: string): void {
    const page = Number.parseInt(value, 10);
    this.typedPage.set({ page: Number.isFinite(page) && page > 0 ? page : null });
  }

  // --- Mark ---

  /** Marking takes over, with what was said or saved as the comment. */
  markByHand(): void {
    this.voice.cancel();
    const note = this.note();
    if (note) {
      const draft = this.noteDraft();
      this.comment.set(draft.words);
      this.topics.set(draft.topics);
    } else if (!this.comment().trim()) {
      this.comment.set(this.job()?.words ?? this.words().trim());
    }
    this.marking.set(true);
  }

  sayInstead(): void {
    this.marking.set(false);
  }

  tap(index: number): void {
    this.mark(tapWord(this.pageWords() ?? [], this.marked(), index));
  }

  mark(range: WordRange | null): void {
    this.marked.set(range);
    this.quote.set(range ? selectionText(this.pageWords() ?? [], range.from, range.to) : '');
  }

  submitQuote(): void {
    if (!this.quote().trim() || this.busy()) return;
    const note = draftToSave({ words: this.comment(), topics: [...this.topics()] });
    this.save.emit({
      text: this.quote().trim(),
      comment: note.words,
      page: this.paper() ? this.pageValue() : null,
      ...(note.topics.length ? { topics: note.topics } : {}),
    });
  }

  close(): void {
    this.voice.cancel();
    this.closed.emit();
  }

  ngOnDestroy(): void {
    this.voice.cancel();
  }
}
