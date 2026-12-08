import { CommonModule, DOCUMENT } from '@angular/common';
import { ChoiceRowComponent } from '../../ui/choice-row/choice-row.component';
import {
  AfterViewInit,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { catchError, forkJoin, map, of } from 'rxjs';

import { isImeComposing } from '../../core/ime';
import { WritingDto } from '../../core/dtos/writing.dtos';
import { ToastService } from '../../core/services/toast.service';
import { WritingsService } from '../../core/services/writings.service';
import { ButtonComponent } from '../../ui/button/button.component';
import { DialogActionsComponent } from '../../ui/dialog-actions/dialog-actions.component';
import { InputDirective } from '../../ui/form-control/form-control.directive';
import { NostosIconComponent } from '../../ui/icon/nostos-icon.component';
import { EmptyStateComponent } from '../../ui/empty-state/empty-state.component';
import { LoadingIndicatorComponent } from '../../ui/loading-indicator/loading-indicator.component';
import { ModalShell } from '../../ui/modal-shell/modal-shell.component';
import { IconTileComponent } from '../../ui/icon-tile/icon-tile.component';
import { CheckboxDirective } from '../../ui/check/check.directive';
import { SearchFieldComponent } from '../../ui/search-field/search-field.component';

export interface BrainWritingHandoffResult {
  succeededNoteIds: string[];
  failedNoteIds: string[];
}

@Component({
  standalone: true,
  selector: 'app-brain-writing-handoff',
  imports: [
    ChoiceRowComponent,
    SearchFieldComponent,
    CheckboxDirective,
    IconTileComponent,
    CommonModule,
    ModalShell,
    DialogActionsComponent,
    ButtonComponent,
    InputDirective,
    NostosIconComponent,
    EmptyStateComponent,
    LoadingIndicatorComponent,
  ],
  templateUrl: './brain-writing-handoff.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./brain-writing-handoff.component.css'],
})
export class BrainWritingHandoffComponent implements OnInit, AfterViewInit {
  readonly noteIds = input.required<readonly string[]>();

  readonly cancelled = output<void>();
  readonly completed = output<BrainWritingHandoffResult>();

  private readonly writingsService = inject(WritingsService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  readonly destinations = signal<WritingDto[]>([]);
  readonly destinationListScrollbarWidth = signal(0);
  readonly destinationFilter = signal('');
  readonly loadingDestinations = signal(true);
  readonly destinationError = signal(false);
  readonly selectedWritingId = signal<string | null>(null);
  readonly newWritingMode = signal(false);
  readonly newWritingTitle = signal('');
  readonly openWritingAfterAdd = signal(false);
  readonly saving = signal(false);

  readonly documentDestinations = computed(() =>
    this.destinations().filter((writing) => writing.type === 'Document')
  );

  readonly filteredDestinations = computed(() => {
    const query = this.destinationFilter().trim().toLocaleLowerCase();
    if (!query) return this.documentDestinations();
    return this.documentDestinations().filter((writing) =>
      writing.name.toLocaleLowerCase().includes(query)
    );
  });

  readonly selectedWriting = computed(() => {
    const selectedId = this.selectedWritingId();
    return selectedId
      ? this.documentDestinations().find((writing) => writing.id === selectedId) ?? null
      : null;
  });

  readonly sourceCount = computed(() => this.uniqueNoteIds().length);

  readonly canConfirm = computed(
    () =>
      !this.loadingDestinations() &&
      !this.saving() &&
      (this.newWritingMode()
        ? this.newWritingTitle().trim().length > 0
        : this.selectedWriting() !== null)
  );

  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private focusTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.focusTimer !== null) {
        clearTimeout(this.focusTimer);
        this.focusTimer = null;
      }
    });
  }

  ngOnInit(): void {
    this.loadDestinations();
  }

  ngAfterViewInit(): void {
    this.destinationListScrollbarWidth.set(this.measureDestinationListScrollbarWidth());
  }

  loadDestinations(): void {
    this.loadingDestinations.set(true);
    this.destinationError.set(false);

    this.writingsService.list().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (items) => {
        this.destinations.set(items);
        this.loadingDestinations.set(false);
        if (!this.documentDestinations().length) this.chooseNew();
      },
      error: () => {
        this.loadingDestinations.set(false);
        this.destinationError.set(true);
      },
    });
  }

  chooseExisting(writingId: string): void {
    if (this.saving()) return;
    if (!this.documentDestinations().some((writing) => writing.id === writingId)) return;
    this.newWritingMode.set(false);
    this.selectedWritingId.set(writingId);
  }

  chooseNew(): void {
    if (this.saving()) return;
    this.selectedWritingId.set(null);
    this.newWritingMode.set(true);
    afterNextRender(
      () => {
        if (this.focusTimer !== null) clearTimeout(this.focusTimer);
        this.focusTimer = setTimeout(() => {
          this.focusTimer = null;
          if (this.newWritingMode() && !this.saving()) {
            const titleInput = this.host.nativeElement.querySelector(
              '.title-field input'
            ) as HTMLInputElement | null;
            titleInput?.focus({ preventScroll: true });
          }
        });
      },
      { injector: this.injector }
    );
  }

  cancel(): void {
    if (this.saving()) return;
    this.cancelled.emit();
  }

  confirmFromTitle(event: Event): void {
    if (isImeComposing(event)) return;
    event.preventDefault();
    if (this.canConfirm()) this.confirm();
  }

  confirm(): void {
    if (!this.canConfirm()) return;

    const noteIds = this.uniqueNoteIds();
    if (!noteIds.length) {
      this.completed.emit({ succeededNoteIds: [], failedNoteIds: [] });
      return;
    }

    this.saving.set(true);

    if (this.newWritingMode()) {
      const name = this.newWritingTitle().trim() || 'Untitled document';
      this.writingsService
        .create({
          name,
          type: 'Document',
          parentId: null,
        })
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (writing) => {
            // A partial source failure must retry against this same document,
            // never create a second writing on the next click.
            this.destinations.update((items) => [
              ...items.filter((item) => item.id !== writing.id),
              writing,
            ]);
            this.newWritingMode.set(false);
            this.selectedWritingId.set(writing.id);
            this.addToWriting(writing, noteIds);
          },
          error: () => {
            this.saving.set(false);
            this.toast.error('Could not create the document');
          },
        });
      return;
    }

    const writing = this.selectedWriting();
    if (!writing) {
      this.saving.set(false);
      return;
    }

    this.addToWriting(writing, noteIds);
  }

  private addToWriting(writing: WritingDto, noteIds: string[]): void {
    this.writingsService.listSources(writing.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (existingSources) => {
        const existingIds = new Set(existingSources.map((source) => source.id));
        const alreadyKept = noteIds.filter((noteId) => existingIds.has(noteId));
        const missing = noteIds.filter((noteId) => !existingIds.has(noteId));

        if (!missing.length) {
          this.finishAttempt(writing, alreadyKept, [], [], alreadyKept.length);
          return;
        }

        forkJoin(
          missing.map((noteId) =>
            this.writingsService.addSource(writing.id, noteId).pipe(
              map(() => ({ noteId, ok: true as const })),
              catchError(() => of({ noteId, ok: false as const }))
            )
          )
        ).pipe(takeUntilDestroyed(this.destroyRef)).subscribe((results) => {
          const added = results.filter((result) => result.ok).map((result) => result.noteId);
          const failed = results.filter((result) => !result.ok).map((result) => result.noteId);
          this.finishAttempt(writing, alreadyKept, added, failed, alreadyKept.length);
        });
      },
      error: () => {
        this.saving.set(false);
        this.toast.error('Could not check the kept sources');
      },
    });
  }

  private finishAttempt(
    writing: WritingDto,
    alreadyKept: string[],
    added: string[],
    failed: string[],
    alreadyCount: number
  ): void {
    this.saving.set(false);

    const succeeded = [...alreadyKept, ...added];
    const label = succeeded.length === 1 ? 'source' : 'sources';

    if (failed.length) {
      const failedLabel = failed.length === 1 ? 'source' : 'sources';
      const alreadySuffix = alreadyCount ? ` · ${alreadyCount} already there` : '';
      this.toast.error(
        `Kept ${succeeded.length} ${label} with “${writing.name}”; ${failed.length} ${failedLabel} could not be added${alreadySuffix}`
      );
      this.completed.emit({ succeededNoteIds: succeeded, failedNoteIds: failed });
      return;
    }

    if (added.length === 0 && alreadyCount > 0) {
      this.toast.info(
        `${alreadyCount === 1 ? 'This source is' : 'These sources are'} already kept with “${writing.name}”`
      );
    } else {
      const alreadySuffix = alreadyCount ? ` · ${alreadyCount} already there` : '';
      this.toast.success(
        `Kept ${succeeded.length} ${label} with “${writing.name}”${alreadySuffix}`
      );
    }

    if (this.openWritingAfterAdd()) {
      void this.router.navigateByUrl(`/studio?writingId=${encodeURIComponent(writing.id)}`);
    }

    this.completed.emit({ succeededNoteIds: succeeded, failedNoteIds: [] });
  }

  private measureDestinationListScrollbarWidth(): number {
    const body = this.document.body;
    if (!body) return 0;

    const probe = this.document.createElement('div');
    probe.style.cssText =
      'position:fixed;left:-1000px;top:0;width:100px;height:100px;overflow-y:scroll;scrollbar-gutter:stable;box-sizing:border-box;padding:0;border:0;visibility:hidden;pointer-events:none;';
    body.appendChild(probe);
    const width = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    return Math.max(0, width);
  }

  private uniqueNoteIds(): string[] {
    return [...new Set(this.noteIds().filter((noteId) => !!noteId))];
  }
}
