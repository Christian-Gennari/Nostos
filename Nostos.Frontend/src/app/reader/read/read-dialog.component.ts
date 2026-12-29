import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { ModalShell } from '../../ui/modal-shell/modal-shell.component';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { IconTileComponent } from '../../ui/icon-tile/icon-tile.component';
import { ChoiceRowComponent } from '../../ui/choice-row/choice-row.component';

/**
 * "Read the book": opened from the audiobook reader's header Read button when
 * a paired ebook exists. Offers the two ways to move into the text — keeping
 * the audiobook playing alongside it, or pausing audio and reading from here.
 */
@Component({
  selector: 'app-read-dialog',
  standalone: true,
  imports: [ModalShell, NostosIconComponent, IconTileComponent, ChoiceRowComponent],
  templateUrl: './read-dialog.component.html',
  styleUrl: './read-dialog.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReadDialog {
  isOpen = input.required<boolean>();
  bookTitle = input<string | null>(null);

  closed = output<void>();
  readAlong = output<void>();
  switchToEbook = output<void>();

  chooseReadAlong(): void {
    this.readAlong.emit();
  }

  chooseSwitchToEbook(): void {
    this.switchToEbook.emit();
  }
}
