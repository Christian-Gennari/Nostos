import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { EditionSummaryDto } from '../../core/dtos/book.dtos';
import { ModalShell } from '../../ui/modal-shell/modal-shell.component';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { IconTileComponent } from '../../ui/icon-tile/icon-tile.component';
import { ChoiceRowComponent } from '../../ui/choice-row/choice-row.component';

/**
 * "Listen while reading": the ways this ebook can be heard without leaving the
 * page, one row each. A paired audiobook plays alongside the text; read aloud
 * speaks the page with a text-to-speech voice. The reader stays open either
 * way, which is what separates this from switching to another edition.
 */
@Component({
  selector: 'app-listen-dialog',
  standalone: true,
  imports: [ModalShell, NostosIconComponent, IconTileComponent, ChoiceRowComponent],
  templateUrl: './listen-dialog.component.html',
  styleUrl: './listen-dialog.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ListenDialog {
  isOpen = input.required<boolean>();
  bookTitle = input<string | null>(null);
  /** Playable audiobook editions of the same work. */
  audiobooks = input<EditionSummaryDto[]>([]);
  /** The paired audiobook can mark the sentence it is reading (EPUB with book sync). */
  syncsText = input(false);
  /** This device has a voice for the book's text. */
  readAloudOffered = input(false);

  closed = output<void>();
  /** Emitted inside the tap, so a phone lets the audio start. */
  listenAlong = output<string>();
  readAloud = output<void>();

  audiobookDetails(edition: EditionSummaryDto): string {
    return [edition.duration, edition.narrator, edition.edition]
      .filter((detail): detail is string => !!detail?.trim())
      .join(' • ');
  }

  chooseAudiobook(edition: EditionSummaryDto): void {
    this.listenAlong.emit(edition.id);
  }

  chooseReadAloud(): void {
    this.readAloud.emit();
  }
}
