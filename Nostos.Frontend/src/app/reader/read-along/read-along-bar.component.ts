import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import { EditionSummaryDto } from '../../core/dtos/book.dtos';
import { ButtonComponent } from '../../ui/button/button.component';
import { IconButtonComponent } from '../../ui/icon-button/icon-button.component';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { NOSTOS_MENU } from '../../ui/menu/menu.component';
import { PlaybackSpeedMenuComponent } from '../../ui/playback-speed-menu/playback-speed-menu.component';
import { RangeDirective } from '../../ui/range/range.directive';
import { ReadAlongController } from './read-along-controller';

/**
 * Floating companion audiobook transport inside the EPUB/PDF reader.
 *
 * Follows ReadAloudBarComponent's floating pill grammar: sits above the pager
 * (or beside it on wide viewports), fades out with immersive chrome while the
 * reader is resting, and keeps every transport button at a full 44px touch
 * target.
 */
@Component({
  selector: 'app-read-along-bar',
  standalone: true,
  imports: [
    ButtonComponent,
    IconButtonComponent,
    NostosIconComponent,
    PlaybackSpeedMenuComponent,
    RangeDirective,
    ...NOSTOS_MENU,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './read-along-bar.component.html',
  styleUrl: './read-along-bar.component.css',
})
export class ReadAlongBarComponent {
  readonly controller = inject(ReadAlongController);

  /** All playable companion audiobook editions on this work (for edition switching). */
  readonly editions = input<readonly EditionSummaryDto[]>([]);
  /** True while the reader's chrome is put away: the transport fades out with it. */
  readonly resting = input(false);
  /** True when dense sentence highlighting is supported for the open ebook (EPUB or PDF). */
  readonly canSyncText = input(false);
  /** True when this device can read the ebook aloud with an AI/device voice. */
  readonly canSwitchToReadAloud = input(false);
  /** True when handing off to the full audiobook player is offered in the options menu. */
  readonly canOpenFullAudioPlayer = input(true);

  readonly editionSelected = output<string>();
  readonly switchToReadAloud = output<void>();
  readonly returnToAudio = output<void>();
  readonly playFromHere = output<void>();
  readonly openInAudioReader = output<void>();

  readonly toggleLabel = computed(() =>
    this.controller.playing() ? 'Pause audiobook' : 'Play audiobook',
  );

  readonly buffering = computed(() => this.controller.loading() || this.controller.reconnecting());

  readonly statusLine = computed(() => {
    if (this.controller.reconnecting()) return 'Reconnecting audio…';
    if (this.controller.matching()) return 'Matching place…';
    return this.controller.currentChapter();
  });

  readonly hasMultipleEditions = computed(() => this.editions().length > 1);

  readonly hasAudioSource = computed(
    () => this.hasMultipleEditions() || this.canSwitchToReadAloud(),
  );

  readonly hasMenuItems = computed(
    () => this.canSyncText() || this.canOpenFullAudioPlayer() || this.hasAudioSource(),
  );

  editionLabel(edition: EditionSummaryDto): string {
    const parts = [edition.narrator, edition.edition, edition.duration].filter(
      (part): part is string => !!part?.trim(),
    );
    return parts.length > 0 ? `Audiobook · ${parts.join(', ')}` : 'Audiobook';
  }

  onScrub(event: Event): void {
    const value = parseFloat((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) {
      this.controller.seekTo(value, { persist: false });
    }
  }

  onScrubCommit(event: Event): void {
    const value = parseFloat((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) {
      this.controller.seekTo(value, { persist: true });
    }
  }
}
