import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { coverImageUrl } from '../core/cover-url';
import {
  DiscoverMood,
  DiscoverPick,
  DiscoverPreferences,
  DiscoverResponse,
  DiscoverShelfPick,
  UpdateDiscoverPreferences,
} from '../core/dtos/discover.dtos';
import { SaveReadingListEntry } from '../core/dtos/reading-list.dtos';
import { TO_READ_LABEL } from '../core/reading-status';
import { DiscoverService } from '../core/services/discover.service';
import { ImportService } from '../core/services/import.service';
import { ProvidersService } from '../core/services/providers.service';
import { ReadingListService } from '../core/services/reading-list.service';
import { ToastService } from '../core/services/toast.service';
import { BookCoverComponent, type BookCoverFormat } from '../ui/book-cover/book-cover.component';
import { ButtonComponent } from '../ui/button/button.component';
import { ChipComponent } from '../ui/chip/chip.component';
import { EmptyStateComponent } from '../ui/empty-state/empty-state.component';
import { IconButtonComponent } from '../ui/icon-button/icon-button.component';
import { NostosIconComponent } from '../ui/icon/nostos-icon.component';
import { LoadingIndicatorComponent } from '../ui/loading-indicator/loading-indicator.component';
import { SegmentedComponent, type SegmentedOption } from '../ui/segmented/segmented.component';
import { SwitchComponent } from '../ui/switch/switch.component';

const MOODS: readonly { value: DiscoverMood; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'short', label: 'Short & focused' },
  { value: 'atmospheric', label: 'Atmospheric' },
  { value: 'essays', label: 'Essays & ideas' },
  { value: 'audio', label: 'Audiobooks' },
];

const LENS_OPTIONS: readonly SegmentedOption<string>[] = [
  { value: 'library', label: 'Around my library' },
  { value: 'fresh', label: 'Fresh start' },
];

const DEFAULT_PREFERENCES = {
  useLibrary: true,
  useNotes: true,
  includeShelves: true,
  instantOnly: false,
  includeAudio: true,
} as const;

const INTERNAL_SOURCE_LABEL = 'editorial shelf';

interface PickOverride {
  entryId: string;
  tier: 'next' | 'someday';
}

export interface PickMeta {
  leading: string;
  freeLabel: string | null;
  trailing: string;
  hasAny: boolean;
}

/**
 * Discover: a calm reading table with warm editorial picks and quiet tuning.
 *
 * The tuning tray is closed by default, so the landing page stays a page of
 * book suggestions rather than a settings form. Each change saves at once and
 * refreshes the table behind the current picks.
 */
@Component({
  selector: 'app-discover',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    RouterLink,
    BookCoverComponent,
    ButtonComponent,
    ChipComponent,
    EmptyStateComponent,
    IconButtonComponent,
    LoadingIndicatorComponent,
    NostosIconComponent,
    SegmentedComponent,
    SwitchComponent,
  ],
  templateUrl: './discover.component.html',
  styleUrl: './discover.component.css',
})
export class DiscoverComponent implements OnInit {
  private readonly discover = inject(DiscoverService);
  private readonly readingList = inject(ReadingListService);
  private readonly providers = inject(ProvidersService);
  private readonly imports = inject(ImportService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly toReadLabel = TO_READ_LABEL;
  protected readonly nextUpLabel = 'Next up';
  protected readonly moods = MOODS;
  protected readonly lensOptions = LENS_OPTIONS;

  readonly mood = signal<DiscoverMood>('all');
  readonly seed = signal(0);
  readonly response = signal<DiscoverResponse | null>(null);
  readonly loaded = signal(false);
  readonly loadFailed = signal(false);
  readonly busy = signal(false);
  readonly tuneOpen = signal(false);
  readonly savingPrefs = signal(false);
  readonly acquiringKey = signal<string | null>(null);
  readonly shelfBusyId = signal<string | null>(null);

  private readonly busyKeys = signal<ReadonlySet<string>>(new Set());
  private readonly queuedKeys = signal<ReadonlySet<string>>(new Set());
  private readonly pickOverrides = signal<ReadonlyMap<string, PickOverride>>(new Map());
  private readonly ownedOverrides = signal<ReadonlyMap<string, string>>(new Map());
  private loadSeq = 0;

  protected readonly readingListLoaded = this.readingList.loaded;
  private readonly tuneButton = viewChild('tuneButton', { read: ElementRef });

  readonly preferences = computed(() => this.response()?.preferences ?? null);
  readonly spotlight = computed(() => this.response()?.spotlight ?? null);
  readonly table = computed(() => this.response()?.table ?? []);
  readonly waitingOnShelves = computed(() => this.response()?.waitingOnShelves ?? []);
  readonly collections = computed(() => this.response()?.collections ?? []);
  readonly dismissedCount = computed(() => this.preferences()?.dismissedCount ?? 0);
  readonly hasPicks = computed(() => {
    const res = this.response();
    return !!res && (!!res.spotlight || res.table.length > 0);
  });

  readonly lens = computed(() => (this.preferences()?.useLibrary === false ? 'fresh' : 'library'));

  readonly subtitle = computed(() => {
    const res = this.response();
    if (this.preferences()?.useLibrary === false || (res !== null && !res.usingLibrarySignals)) {
      return 'Fresh start · exploring outside your shelves';
    }
    return null;
  });

  readonly toReadCount = computed(() =>
    this.readingListLoaded() ? this.readingList.count() : 0,
  );

  readonly customizationCount = computed(() => {
    const prefs = this.preferences();
    if (!prefs) return 0;
    let count = 0;
    if (!prefs.useLibrary) {
      count += 1;
    } else if (prefs.useNotes !== DEFAULT_PREFERENCES.useNotes) {
      count += 1;
    }
    if (prefs.includeShelves !== DEFAULT_PREFERENCES.includeShelves) count += 1;
    if (prefs.instantOnly !== DEFAULT_PREFERENCES.instantOnly) count += 1;
    if (prefs.includeAudio !== DEFAULT_PREFERENCES.includeAudio) count += 1;
    count += prefs.excludedCollectionIds.length;
    return count;
  });

  readonly tuneLabel = computed(() => {
    const count = this.customizationCount();
    return count > 0 ? `Tune preferences, ${count} changed` : 'Tune preferences';
  });

  ngOnInit(): void {
    if (!this.readingList.loaded()) {
      this.readingList
        .load()
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({ error: () => undefined });
    }
    this.reload();
  }

  reload(): void {
    const seq = ++this.loadSeq;
    this.loadFailed.set(false);
    this.busy.set(true);
    this.discover
      .get(this.mood(), this.seed())
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          if (seq === this.loadSeq) this.busy.set(false);
        }),
      )
      .subscribe({
        next: (res) => {
          if (seq !== this.loadSeq) return;
          this.response.set(res);
          this.pickOverrides.set(new Map());
          this.ownedOverrides.set(new Map());
          this.loaded.set(true);
        },
        error: () => {
          if (seq !== this.loadSeq) return;
          this.loaded.set(false);
          this.loadFailed.set(true);
        },
      });
  }

  toggleTune(): void {
    this.tuneOpen.update((open) => !open);
  }

  closeTuneOnEscape(event: Event): void {
    if (!this.tuneOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    this.tuneOpen.set(false);
    (this.tuneButton()?.nativeElement as HTMLButtonElement | undefined)?.focus();
  }

  refreshPicks(): void {
    if (this.busy()) return;
    this.seed.update((seed) => seed + 1);
    this.reload();
  }

  setMood(mood: DiscoverMood): void {
    if (this.mood() === mood) return;
    this.mood.set(mood);
    this.reload();
  }

  setLens(value: string | number): void {
    this.updatePreferences({ useLibrary: value === 'library' });
  }

  setSwitch(
    field: 'useNotes' | 'includeShelves' | 'instantOnly' | 'includeAudio',
    event: Event,
  ): void {
    const checked = (event.target as HTMLInputElement).checked;
    const patch: UpdateDiscoverPreferences = {};
    if (field === 'useNotes') patch.useNotes = checked;
    else if (field === 'includeShelves') patch.includeShelves = checked;
    else if (field === 'instantOnly') patch.instantOnly = checked;
    else patch.includeAudio = checked;
    this.updatePreferences(patch);
  }

  updatePreferences(patch: UpdateDiscoverPreferences): void {
    const current = this.response();
    if (!current || this.savingPrefs()) return;

    const previous = current.preferences;
    this.response.set({
      ...current,
      preferences: this.applyPatch(previous, patch),
    });
    this.savingPrefs.set(true);
    this.discover
      .updatePreferences(patch)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.savingPrefs.set(false)),
      )
      .subscribe({
        next: (prefs) => {
          this.response.update((res) => (res ? { ...res, preferences: prefs } : res));
          this.reload();
        },
        error: () => {
          this.response.update((res) => (res ? { ...res, preferences: previous } : res));
          this.toast.error('Could not save your tuning');
        },
      });
  }

  toggleCollection(id: string): void {
    const prefs = this.preferences();
    if (!prefs || this.savingPrefs()) return;
    const excludedCollectionIds = prefs.excludedCollectionIds.includes(id)
      ? prefs.excludedCollectionIds.filter((entry) => entry !== id)
      : [...prefs.excludedCollectionIds, id];
    this.updatePreferences({ excludedCollectionIds });
  }

  isCollectionExcluded(id: string): boolean {
    return this.preferences()?.excludedCollectionIds.includes(id) ?? false;
  }

  resetPreferences(): void {
    if (this.savingPrefs()) return;
    this.savingPrefs.set(true);
    this.discover
      .reset()
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.savingPrefs.set(false)),
      )
      .subscribe({
        next: (prefs) => {
          this.response.update((res) => (res ? { ...res, preferences: prefs } : res));
          this.toast.success('Preferences reset to defaults');
          this.reload();
        },
        error: () => this.toast.error('Could not reset your preferences'),
      });
  }

  pickFormat(pick: DiscoverPick): BookCoverFormat | null {
    if (pick.mediaKind === 'ebook') return 'ebook';
    if (pick.mediaKind === 'audiobook') return 'audiobook';
    return null;
  }

  pickTier(pick: DiscoverPick): 'next' | 'someday' | null {
    return this.pickOverrides().get(pick.key)?.tier ?? pick.readingListTier;
  }

  pickOwnedBookId(pick: DiscoverPick): string | null {
    return this.ownedOverrides().get(pick.key) ?? pick.ownedBookId;
  }

  pickEntryId(pick: DiscoverPick): string | null {
    return this.pickOverrides().get(pick.key)?.entryId ?? pick.readingListEntryId;
  }

  isBusy(key: string): boolean {
    return this.busyKeys().has(key);
  }

  isQueued(key: string): boolean {
    return this.queuedKeys().has(key);
  }

  pickMeta(pick: DiscoverPick): PickMeta {
    const length = pick.lengthLabel?.trim() || null;
    const isAudio = pick.mediaKind.toLowerCase() === 'audiobook';
    const audioLabel =
      !pick.isInstantDownload && isAudio && !length?.toLowerCase().includes('audio')
        ? 'Audiobook'
        : null;
    const leading = [length, audioLabel].filter((part): part is string => !!part).join(' · ');
    const freeLabel = pick.isInstantDownload ? (isAudio ? 'Free audiobook' : 'Free') : null;
    const rawSource = pick.sourceLabel?.trim() || '';
    const trailing =
      rawSource && rawSource.toLowerCase() !== INTERNAL_SOURCE_LABEL ? rawSource : '';
    return {
      leading,
      freeLabel,
      trailing,
      hasAny: !!(leading || freeLabel || trailing),
    };
  }

  shelfCover(item: DiscoverShelfPick): string | null {
    return coverImageUrl(
      { coverUrl: item.coverUrl, coverVersion: item.coverVersion },
      160,
    );
  }

  shelfFormat(item: DiscoverShelfPick): BookCoverFormat | null {
    const format = item.format?.toLowerCase();
    if (
      format === 'ebook' ||
      format === 'audiobook' ||
      format === 'pdf' ||
      format === 'physical'
    ) {
      return format;
    }
    return null;
  }

  shelfKey(item: DiscoverShelfPick): string {
    return `${item.kind}:${item.readingListEntryId ?? item.bookId ?? item.title}`;
  }

  savePick(pick: DiscoverPick, readNext: boolean): void {
    if (this.isBusy(pick.key)) return;
    this.setBusy(pick.key, true);

    const entry: SaveReadingListEntry = {
      title: pick.title,
      author: pick.author || null,
      isbn: pick.isbn,
      publishedDate: pick.publishedDate,
      why: pick.why,
      recommendedBy: pick.recommendedBy,
      readNext,
    };

    this.readingList
      .add(entry)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.setBusy(pick.key, false)),
      )
      .subscribe({
        next: (created) => {
          this.setOverride(pick.key, created.id, readNext ? 'next' : 'someday');
          this.toast.success(
            `Saved “${pick.title}” to ${readNext ? 'Next up' : 'Someday'}`,
            {
              label: `View ${this.toReadLabel}`,
              run: () => {
                void this.router.navigateByUrl('/library/to-read');
              },
            },
          );
        },
        error: () => this.toast.error('Could not save the book'),
      });
  }

  movePickToNext(pick: DiscoverPick): void {
    const entryId = this.pickEntryId(pick);
    if (!entryId || this.isBusy(pick.key) || this.pickTier(pick) === 'next') return;
    this.setBusy(pick.key, true);

    const ids = [entryId, ...this.nextIds().filter((id) => id !== entryId)];
    this.readingList
      .setNext(ids)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.setBusy(pick.key, false)),
      )
      .subscribe({
        next: () => {
          this.setOverride(pick.key, entryId, 'next');
          this.toast.success(`Moved “${pick.title}” to Next up`);
        },
        error: () => this.toast.error('Could not move the book to Next up'),
      });
  }

  acquirePick(pick: DiscoverPick): void {
    if (this.acquiringKey() || !pick.providerId || !pick.externalId) return;
    if (this.isQueued(pick.key)) return;

    this.acquiringKey.set(pick.key);
    this.providers
      .acquire(pick.providerId, { externalId: pick.externalId, includeCover: true })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.acquiringKey.set(null)),
      )
      .subscribe({
        next: (acquisition) => {
          if (acquisition.state === 'failed' || acquisition.state === 'cancelled') {
            const message = acquisition.message?.trim();
            this.toast.error(
              message ? `Could not start the download: ${message}` : 'Could not start the download',
            );
            return;
          }
          const bookId = acquisition.bookId;
          if (bookId) {
            this.ownedOverrides.update((map) => new Map(map).set(pick.key, bookId));
            this.queuedKeys.update((keys) => {
              const next = new Set(keys);
              next.delete(pick.key);
              return next;
            });
            this.toast.success(`“${pick.title}” is in your library`);
            return;
          }
          this.queuedKeys.update((keys) => new Set(keys).add(pick.key));
          this.imports.ensureConnected();
          this.toast.success(`“${pick.title}” is downloading`);
        },
        error: () => this.toast.error('Could not start the download'),
      });
  }

  dismissPick(pick: DiscoverPick): void {
    if (this.isBusy(pick.key)) return;
    this.setBusy(pick.key, true);
    this.discover
      .dismiss(pick.key)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.setBusy(pick.key, false)),
      )
      .subscribe({
        next: () => {
          this.removePick(pick.key);
          this.toast.success(`Dismissed “${pick.title}”`);
        },
        error: () => this.toast.error('Could not dismiss the pick'),
      });
  }

  moveShelfToNext(item: DiscoverShelfPick): void {
    const entryId = item.readingListEntryId;
    if (!entryId || this.shelfBusyId()) return;
    this.shelfBusyId.set(entryId);

    const ids = [entryId, ...this.nextIds().filter((id) => id !== entryId)];
    this.readingList
      .setNext(ids)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.shelfBusyId.set(null)),
      )
      .subscribe({
        next: () => {
          this.response.update((res) =>
            res
              ? {
                  ...res,
                  waitingOnShelves: res.waitingOnShelves.filter(
                    (entry) => entry.readingListEntryId !== entryId,
                  ),
                }
              : res,
          );
          this.pickOverrides.update((map) => {
            const next = new Map(map);
            const picks = [
              ...(this.spotlight() ? [this.spotlight() as DiscoverPick] : []),
              ...this.table(),
            ];
            for (const pick of picks) {
              const currentId = next.get(pick.key)?.entryId ?? pick.readingListEntryId;
              if (currentId === entryId) next.set(pick.key, { entryId, tier: 'next' });
            }
            return next;
          });
          this.toast.success(`Moved “${item.title}” to Next up`);
        },
        error: () => this.toast.error('Could not move the book to Next up'),
      });
  }

  private removePick(key: string): void {
    this.response.update((res) => {
      if (!res) return res;
      const preferences = {
        ...res.preferences,
        dismissedCount: res.preferences.dismissedCount + 1,
      };
      const keptTable = res.table.filter((pick) => pick.key !== key);
      if (res.spotlight?.key === key) {
        return {
          ...res,
          preferences,
          spotlight: keptTable[0] ?? null,
          table: keptTable.slice(1),
        };
      }
      return { ...res, preferences, table: keptTable };
    });
  }

  private setBusy(key: string, busy: boolean): void {
    this.busyKeys.update((current) => {
      const next = new Set(current);
      if (busy) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  private setOverride(key: string, entryId: string, tier: 'next' | 'someday'): void {
    this.pickOverrides.update((map) => new Map(map).set(key, { entryId, tier }));
  }

  private nextIds(): string[] {
    return this.readingList.next().map((entry) => entry.id);
  }

  private applyPatch(
    base: DiscoverPreferences,
    patch: UpdateDiscoverPreferences,
  ): DiscoverPreferences {
    return {
      useLibrary: patch.useLibrary ?? base.useLibrary,
      useNotes: patch.useNotes ?? base.useNotes,
      includeShelves: patch.includeShelves ?? base.includeShelves,
      instantOnly: patch.instantOnly ?? base.instantOnly,
      includeAudio: patch.includeAudio ?? base.includeAudio,
      excludedCollectionIds: patch.excludedCollectionIds ?? base.excludedCollectionIds,
      dismissedCount: base.dismissedCount,
    };
  }
}
