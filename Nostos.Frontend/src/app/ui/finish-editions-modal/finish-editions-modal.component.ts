/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FinishEditionsService } from '../../core/services/finish-editions.service';
import type { FinishEditionsChoice } from '../../core/finish-editions';
import { ConfirmModal } from '../confirm-modal/confirm-modal.component';

/**
 * Root-hosted presentation of {@link FinishEditionsService}'s pending
 * question. The service answers every call site with the reader's choice; this
 * component only binds that question to the shared ConfirmModal with its
 * optional middle action.
 */
@Component({
  selector: 'app-finish-editions-modal',
  standalone: true,
  imports: [ConfirmModal],
  template: `
    <app-confirm-modal
      [isOpen]="!!pending()"
      [heading]="pending()?.prompt?.heading ?? ''"
      [description]="pending()?.prompt?.description ?? ''"
      [confirmLabel]="pending()?.prompt?.confirmLabel ?? ''"
      [secondaryLabel]="pending()?.prompt?.secondaryLabel ?? ''"
      [cancelLabel]="pending()?.prompt?.cancelLabel ?? ''"
      tone="neutral"
      (confirm)="answer('all')"
      (secondary)="answer('only')"
      (cancel)="answer('cancel')"
    />
  `,
  styles: [':host { display: contents; }'],
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class FinishEditionsModal {
  private readonly finishEditions = inject(FinishEditionsService);
  readonly pending = this.finishEditions.pending;

  answer(choice: FinishEditionsChoice): void {
    this.finishEditions.resolve(choice);
  }
}
