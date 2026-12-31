import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { LibraryPreferencesService } from '../../core/services/library-preferences.service';
import { AssistantStatusService } from '../../ui/assistant/assistant-status.service';
import { AssistantVoiceService } from '../../ui/assistant/assistant-voice.service';
import { ButtonComponent } from '../../ui/button/button.component';
import { DialogActionsComponent } from '../../ui/dialog-actions/dialog-actions.component';
import { InputDirective, TextareaDirective } from '../../ui/form-control/form-control.directive';
import { FormFieldComponent } from '../../ui/form-field/form-field.component';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { ModalShell } from '../../ui/modal-shell/modal-shell.component';

/** What the person wants kept, in their words. */
export interface PageCaptureWords {
  words: string;
  spoken: boolean;
  /** Only a page the person typed; null leaves it to the photo. */
  page: number | null;
}

/**
 * The one step after photographing a page (issue #2078): say or type which
 * part to keep and what you think of it. Save works while recording, so
 * photo, speak, Save is the whole of it.
 */
@Component({
  selector: 'app-page-capture-modal',
  standalone: true,
  imports: [
    FormsModule,
    ModalShell,
    ButtonComponent,
    DialogActionsComponent,
    FormFieldComponent,
    InputDirective,
    TextareaDirective,
    NostosIconComponent,
  ],
  // Its own recorder: the assistant's must not see this recording.
  providers: [AssistantVoiceService],
  templateUrl: './page-capture-modal.component.html',
  styleUrl: './page-capture-modal.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageCaptureModal {
  readonly voice = inject(AssistantVoiceService);
  private readonly voiceWanted = inject(LibraryPreferencesService).assistantVoiceEnabled;
  readonly photosToAi = inject(LibraryPreferencesService).pagePhotosToAi;
  private readonly server = inject(AssistantStatusService);
  /** Offered only when it works: words lost after speaking them are the worst outcome here. */
  readonly voiceEnabled = computed(() => this.voiceWanted() && this.server.voiceAvailable());

  /** The page the book is at, shown as the field's placeholder. */
  readonly page = input<number | null>(null);
  readonly pageCount = input<number | null>(null);
  /** Paper has a printed page to save; an ebook has none. */
  readonly paper = input(true);

  readonly closed = output<void>();
  readonly byHand = output<string>();
  readonly save = output<PageCaptureWords>();

  readonly words = signal('');
  readonly typedPage = signal<number | null>(null);
  private spoken = false;
  private saveWhenHeard = false;

  readonly canSave = computed(
    () => this.voice.isRecording() || (this.words().trim().length > 0 && !this.voice.isBusy()),
  );

  readonly elapsed = computed(() => {
    const seconds = this.voice.elapsedSeconds();
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  });

  constructor() {
    this.voice.onTranscript = (text) => {
      this.spoken = true;
      this.words.update((words) => [words.trim(), text].filter(Boolean).join(' '));
      if (this.saveWhenHeard) this.submit();
      this.saveWhenHeard = false;
    };
  }

  record(): void {
    this.saveWhenHeard = false;
    this.voice.start();
  }

  setPage(value: string): void {
    const page = Number.parseInt(value, 10);
    this.typedPage.set(Number.isFinite(page) && page > 0 ? page : null);
  }

  submit(): void {
    if (this.voice.isRecording()) {
      this.saveWhenHeard = true;
      this.voice.stop();
      return;
    }
    if (!this.words().trim()) return;
    this.save.emit({ words: this.words().trim(), spoken: this.spoken, page: this.typedPage() });
  }

  close(): void {
    this.voice.cancel();
    this.closed.emit();
  }

  pickByHand(): void {
    this.voice.cancel();
    this.byHand.emit(this.words().trim());
  }

  ngOnDestroy(): void {
    this.voice.cancel();
  }
}
