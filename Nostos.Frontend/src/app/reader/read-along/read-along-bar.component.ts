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
  /** True when the open ebook can jump to a matched location or provide an excerpt. */
  readonly canMatchPlace = input(true);
  /** True when dense sentence highlighting is supported for the open ebook (EPUB or PDF). */
  readonly canSyncText = input(false);

  readonly editionSelected = output<string>();
  readonly matchPageToAudio = output<void>();
  readonly matchAudioToPage = output<void>();
  readonly prepareSync = output<void>();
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
    const syncProgress = this.controller.syncProgressLabel();
    if (syncProgress) return syncProgress;
    return this.controller.currentChapter();
  });

  readonly hasMultipleEditions = computed(() => this.editions().length > 1);

  readonly syncMenuIcon = computed(() => {
    const status = this.controller.syncStatus();
    if (status?.status === 'Ready' || status?.stale) return 'arrows-clockwise';
    return 'highlighter';
  });

  readonly syncMenuLabel = computed(() => {
    const progress = this.controller.syncProgressLabel();
    if (progress) return progress;
    const status = this.controller.syncStatus();
    if (!status) return 'Sync text';
    if (!status.sttAvailable && status.status === 'NotStarted') return 'Live text sync unavailable';
    if (status.stale) return 'Re-sync text';
    if (status.status === 'Ready') return 'Re-sync text';
    if (status.status === 'Failed') return 'Retry text sync';
    return 'Sync text';
  });

  readonly syncMenuHint = computed<string | null>(() => {
    const status = this.controller.syncStatus();
    if (this.controller.syncInProgress()) {
      return 'Highlighting updates as audio is aligned';
    }
    if (!status) return 'Highlight sentences and turn pages with audio';
    if (!status.sttAvailable && status.status === 'NotStarted') {
      return 'Configure speech-to-text in Settings';
    }
    if (status.stale) {
      return 'Edition files changed since last sync';
    }
    if (status.status === 'Ready') {
      const pct = Math.round(status.coverageRatio * 100);
      if (status.coverageRatio > 0 && status.coverageRatio < 0.7) {
        return `Text synced · ${pct}% matched (partial coverage)`;
      }
      return pct > 0 ? `Text synced · ${pct}% matched` : 'Text synced';
    }
    if (status.status === 'Failed') {
      return status.errorMessage || 'Previous sync attempt failed';
    }
    return 'Highlight sentences and turn pages with audio';
  });

  readonly syncMenuDisabled = computed(() => {
    if (this.controller.loading() || this.controller.syncPreparing() || this.controller.syncInProgress()) {
      return true;
    }
    const status = this.controller.syncStatus();
    if (status && !status.sttAvailable) return true;
    return false;
  });

  editionLabel(edition: EditionSummaryDto): string {
    const parts = [edition.narrator, edition.edition, edition.duration].filter(
      (part): part is string => !!part?.trim(),
    );
    return parts.length > 0 ? `Audiobook · ${parts.join(', ')}` : 'Audiobook';
  }

  onScrub(event: Event): void {
    const value = parseFloat((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) {
      this.controller.seekTo(value);
    }
  }
}
