/**
 * One transcript entry: a speaker's words, its sources and citations, its
 * artwork and its failure block.
 *
 * A presentation component on purpose. It derives the source/citation view
 * from the entry it was given and emits what the shell must own — navigation,
 * retry focusing and the review card's scroll anchor. It never sends a turn.
 */
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router } from '@angular/router';

import { ToastService } from '../../core/services/toast.service';
import { ButtonComponent } from '../button/button.component';
import { NostosIconComponent } from '../icon/nostos-icon.component';
import { IconButtonComponent } from '../icon-button/icon-button.component';
import { NostosDatePipe } from '../pipes/nostos-date.pipe';
import { AssistantAllowanceService } from './assistant-allowance.service';
import { AssistantChangesetCardComponent } from './changeset-card/assistant-changeset-card.component';
import { CapturedNoteTopicsComponent } from './captured-note-topics.component';
import {
  failureAction as failureActionFor,
  type AssistantFailureAction,
} from './assistant-failure';
import { AssistantMarkdownPipe } from './assistant-markdown.pipe';
import { replyForChangeset } from './assistant-changesets';
import { AssistantService } from './assistant.service';
import type {
  AssistantEntry,
  AssistantEvidenceReferenceDto,
  AssistantSourceReferenceDto,
  AssistantTurnArtifact,
} from './assistant.service';
import {
  buildEntrySourceView,
  canOpenEvidence,
  canOpenSource,
  citationPreviews,
  citedEvidence,
  citesSources as entryCitesSources,
  evidenceLabel,
  formatCitationNumbers,
  sourceRow,
  type EntrySourceDisplay,
  type EntrySourceItem,
  type SourceRow,
} from './assistant-sources';

/** Source rows shown before "Show n more". */
const SOURCES_AT_REST = 3;

/** What each action the assistant performs reads as on its result chip (issue #1748). */
const ACTION_LABELS: Record<string, string> = {
  notes_link_existing_topic: 'note linked to topic',
  notes_rewrite_capture: 'note rewritten',
  library_create_or_match_book: 'book added',
  library_update_book: 'book updated',
  library_move_book: 'book moved',
  library_create_collection: 'collection created',
  library_delete_collection: 'collection deleted',
  writings_create: 'draft created',
  reading_list_add: 'added to To read',
};

@Component({
  selector: '[appAssistantEntry]',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    ButtonComponent,
    IconButtonComponent,
    NostosIconComponent,
    NostosDatePipe,
    AssistantMarkdownPipe,
    AssistantChangesetCardComponent,
    CapturedNoteTopicsComponent,
  ],
  templateUrl: './assistant-entry.component.html',
  styleUrl: './assistant-entry.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssistantEntryComponent {
  private readonly assistantService = inject(AssistantService);
  private readonly allowance = inject(AssistantAllowanceService);
  private readonly router = inject(Router, { optional: true });
  private readonly toast = inject(ToastService);

  readonly entry = input.required<AssistantEntry>();

  /** The shell navigates; this component only says what was chosen. */
  readonly evidenceSelected = output<AssistantEvidenceReferenceDto>();
  readonly sourceSelected = output<AssistantSourceReferenceDto>();
  readonly failureActionSelected = output<AssistantFailureAction>();
  /** This exact turn was replayed; the shell returns the view to its reply. */
  readonly retried = output<void>();
  readonly changesetDetailsToggled = output<{ changesetId: string; open: boolean }>();

  /**
   * The reply as it reads now. The server's review sentence stops being true
   * once its card is applied, undone or set aside, so it is dropped then.
   */
  readonly replyText = computed(() => {
    const entry = this.entry();
    const changeset = (entry.artifacts ?? []).find(
      (artifact): artifact is Extract<AssistantTurnArtifact, { kind: 'changeset' }> =>
        artifact.kind === 'changeset',
    );
    return replyForChangeset(entry.text, changeset?.changeset ?? null);
  });

  /** An answer is worth keeping; the sentence above a change card is not. */
  readonly canCopy = computed(() => {
    const entry = this.entry();
    return entry.kind === 'assistant'
      && !!this.replyText()
      && !(entry.artifacts ?? []).some((artifact) => artifact.kind === 'changeset');
  });

  readonly sourceView = computed(() => buildEntrySourceView(this.entry()));
  /** A long answer's sources stay short until asked: the answer is the point. */
  readonly showAllSources = signal(false);
  readonly hiddenSources = computed(() => {
    const total = this.sourceView().items.length;
    return this.showAllSources() || total <= SOURCES_AT_REST + 1 ? 0 : total - SOURCES_AT_REST;
  });
  readonly visibleSources = computed(() => {
    const items = this.sourceView().items;
    return this.hiddenSources() ? items.slice(0, SOURCES_AT_REST) : items;
  });
  readonly citesSources = computed(() => entryCitesSources(this.entry()));
  readonly previews = computed(() => citationPreviews(this.entry()));

  /**
   * Book source groups are collapsed by default. The key includes the visible
   * entry identity because the same book may legitimately occur in many turns.
   */
  readonly expandedSourceGroups = signal<Set<string>>(new Set());

  readonly failureAction = computed<AssistantFailureAction>(() => {
    const entry = this.entry();
    const retryable = this.assistantService.retryableTurnId() === entry.turnId;
    const bookId = this.assistantService.bookIdForTurn(entry.turnId);
    const action = failureActionFor(this.failureCode(), {
      retryable,
      canConfigureAiProvider: this.allowance.canConfigureAiProvider(),
      accountManagementUrl: this.allowance.accountManagementUrl(),
      bookId,
    });

    // A retry control is only real while this exact turn is still the stored
    // one. An older failure keeps its sentence and Details, and still leads
    // somewhere concrete instead of offering a button that cannot replay it.
    if (action.kind === 'retry' && !retryable) {
      return bookId
        ? { kind: 'book', label: 'Open the book', bookId }
        : { kind: 'settings', label: 'Open Settings' };
    }
    return action;
  });

  /** The Cloud renewal date, only for the allowance failure that needs it. */
  readonly allowanceRenewsAt = computed<string | null>(() =>
    this.failureCode() === 'ai_usage_limit_reached'
      ? this.allowance.usage()?.renewsAtUtc ?? null
      : null,
  );

  sourceGroupNumbers(display: EntrySourceDisplay): string {
    if (display.kind !== 'group') return '';
    return formatCitationNumbers(
      display.items.flatMap((item) => (item.kind === 'evidence' ? [item.number] : [])),
    );
  }

  sourceGroupId(entryId: string, bookId: string): string {
    return `assistant-source-group-${encodeURIComponent(entryId)}-${encodeURIComponent(bookId)}`;
  }

  isSourceGroupExpanded(entryId: string, bookId: string): boolean {
    return this.expandedSourceGroups().has(`${entryId}:${bookId}`);
  }

  toggleSourceGroup(entryId: string, bookId: string): void {
    const key = `${entryId}:${bookId}`;
    this.expandedSourceGroups.update((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  /** The answer as text to keep elsewhere: its words, without the citation markers. */
  copyReply(): void {
    const text = this.replyText().replace(/[ \t]*\[\^\d+\]/g, '').trim();
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard) {
      this.toast.error('Copying is not available in this browser');
      return;
    }
    clipboard.writeText(text).then(
      () => this.toast.success('Answer copied'),
      () => this.toast.error('Could not copy the answer'),
    );
  }

  /** A click on a citation marker opens its source, as the sources row does. */
  onReplyClick(event: MouseEvent): void {
    const link = (event.target as Element | null)?.closest?.('a.assistant-cite-link');
    if (!link) return;
    event.preventDefault();
    const number = Number(link.textContent?.trim());
    const evidence = citedEvidence(this.entry())[number - 1];
    if (evidence) this.evidenceSelected.emit(evidence);
  }

  evidenceLabel(evidence: AssistantEvidenceReferenceDto): string {
    return evidenceLabel(evidence);
  }

  sourceRow(item: EntrySourceItem): SourceRow {
    return sourceRow(item);
  }

  canOpenItem(item: EntrySourceItem): boolean {
    return item.kind === 'evidence'
      ? canOpenEvidence(item.evidence, !!this.router)
      : canOpenSource(item.source, !!this.router);
  }

  openItem(item: EntrySourceItem): void {
    if (item.kind === 'evidence') this.evidenceSelected.emit(item.evidence);
    else this.sourceSelected.emit(item.source);
  }

  showProposalArtifact(artifact: AssistantTurnArtifact): boolean {
    if (artifact.kind !== 'proposal') return false;
    return !(this.entry().suggestions ?? []).some((suggestion) =>
      suggestion.noteId === artifact.proposal.noteId
      && (suggestion.value ?? suggestion.label) ===
        (artifact.proposal.value ?? artifact.proposal.label));
  }

  artifactLabel(artifact: AssistantTurnArtifact): string {
    switch (artifact.kind) {
      case 'capture':
        return 'Saved note';
      case 'action':
        return `Changed · ${this.humanizeCapability(artifact.capability)}`;
      case 'failure':
        // Cancelled failures are not rendered: the turn's stop message owns that state.
        // A real failure is the error entry's one block (#1556), not a second
        // "Failed · …" label. An incomplete turn's reply already explains what
        // is left; the label only marks it, and never says "Failed" about
        // changes that were applied.
        return artifact.state === 'incomplete' ? 'Not finished' : '';
      case 'proposal':
        return `Proposed · ${artifact.proposal.label}: ${artifact.proposal.reason}`;
      case 'changeset':
        return '';
      case 'evidence':
        return this.evidenceLabel(artifact.evidence);
    }
  }

  /** The raw typed code, kept behind Details for support. */
  failureCode(): string {
    const entry = this.entry();
    const artifact = (entry.artifacts ?? []).find(
      (candidate): candidate is Extract<AssistantTurnArtifact, { kind: 'failure' }> =>
        candidate.kind === 'failure' && candidate.state !== 'cancelled',
    ) ?? null;
    return entry.meta ?? artifact?.code ?? 'assistant_turn_failed';
  }

  /** Replay this exact turn through the same TurnId (§1560). */
  onRetryFailure(): void {
    if (!this.assistantService.retryTurn(this.entry().turnId)) return;
    this.retried.emit();
  }

  onFailureAction(action: AssistantFailureAction): void {
    this.failureActionSelected.emit(action);
  }

  onChangesetDetailsToggled(changesetId: string, open: boolean): void {
    this.changesetDetailsToggled.emit({ changesetId, open });
  }

  private humanizeCapability(capability: string): string {
    return ACTION_LABELS[capability] ?? capability.replaceAll('_', ' ');
  }
}
