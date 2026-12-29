import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { EditionSummaryDto } from '../../core/dtos/book.dtos';
import { ModalShell } from '../../ui/modal-shell/modal-shell.component';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { IconTileComponent } from '../../ui/icon-tile/icon-tile.component';
import { ChoiceRowComponent } from '../../ui/choice-row/choice-row.component';

/**
 * "Listen": every way this ebook can be heard, one row each — reading along
 * with a paired audiobook, switching to the full audiobook player, or reading
 * aloud with a text-to-speech voice.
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
  /** The paired audiobook can mark the sentence it is reading (EPUB/PDF with book sync). */
  syncsText = input(false);
  /** This device has a voice for the book's text. */
  readAloudOffered = input(false);

  closed = output<void>();
  /** Emitted inside the tap, so a phone lets the audio start. */
  listenAlong = output<string>();
  openFullAudioPlayer = output<void>();
  readAloud = output<void>();

  audiobookDetails(edition: EditionSummaryDto): string {
    return [edition.duration, edition.narrator, edition.edition]
      .filter((detail): detail is string => !!detail?.trim())
      .join(' • ');
  }

  chooseAudiobook(edition: EditionSummaryDto): void {
    this.listenAlong.emit(edition.id);
  }

  chooseFullAudioPlayer(): void {
    this.openFullAudioPlayer.emit();
  }

  chooseReadAloud(): void {
    this.readAloud.emit();
  }
}
