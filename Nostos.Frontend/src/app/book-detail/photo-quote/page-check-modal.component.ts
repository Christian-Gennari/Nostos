import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';

import { ButtonComponent } from '../../ui/button/button.component';
import { DialogActionsComponent } from '../../ui/dialog-actions/dialog-actions.component';
import { TextareaDirective } from '../../ui/form-control/form-control.directive';
import { FormFieldComponent } from '../../ui/form-field/form-field.component';
import { ModalShell } from '../../ui/modal-shell/modal-shell.component';

/**
 * A quote that AI read from a photo, beside that photo (issue #2079). The
 * note is already saved; this is where a misread word is put right.
 */
@Component({
  selector: 'app-page-check-modal',
  standalone: true,
  imports: [FormsModule, ModalShell, ButtonComponent, DialogActionsComponent, FormFieldComponent, TextareaDirective],
  templateUrl: './page-check-modal.component.html',
  styleUrl: './page-check-modal.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageCheckModal {
  private readonly sanitizer = inject(DomSanitizer);

  readonly photo = input.required<Blob>();
  readonly quote = input.required<string>();

  readonly closed = output<void>();
  readonly checked = output<string>();

  readonly text = linkedSignal(() => this.quote());

  private url: string | null = null;
  readonly photoUrl = computed(() => {
    this.release();
    this.url = URL.createObjectURL(this.photo());
    return this.sanitizer.bypassSecurityTrustUrl(this.url);
  });

  ngOnDestroy(): void {
    this.release();
  }

  private release(): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }
}
