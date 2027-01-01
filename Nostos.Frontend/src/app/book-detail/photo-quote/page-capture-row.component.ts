import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { ButtonComponent } from '../../ui/button/button.component';
import { LoadingIndicatorComponent } from '../../ui/loading-indicator/loading-indicator.component';
import { objectUrl } from './object-url';
import type { PageCaptureJob } from './page-capture.service';

/** A photo quote on its way, or waiting for the person, on the book's page (issue #2085). */
@Component({
  selector: 'app-page-capture-row',
  standalone: true,
  imports: [ButtonComponent, LoadingIndicatorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <img [src]="url()" alt="" />
    <p role="status">{{ says() }}</p>
    @if (job().state === 'working') {
      <nostos-loading-indicator decorative size="sm" />
    } @else {
      <button appButton type="button" variant="secondary" size="sm" (click)="opened.emit()">
        {{ job().state === 'check' ? 'Compare' : 'Open' }}
      </button>
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      width: 100%;
      max-width: 26rem;
      padding: 0.5rem 0.75rem 0.5rem 0.5rem;
      border: 1px solid var(--border-color);
      border-radius: var(--radius-surface);
      background: var(--bg-surface);
      text-align: left;
    }

    img {
      flex: none;
      width: 2.25rem;
      height: 3rem;
      border-radius: var(--radius-sm);
      object-fit: cover;
    }

    p {
      flex: 1;
      min-width: 0;
      margin: 0;
      font-size: var(--text-sm);
      line-height: 1.4;
      color: var(--color-text-main);
    }
  `,
})
export class PageCaptureRow {
  readonly job = input.required<PageCaptureJob>();
  readonly opened = output<void>();

  readonly url = objectUrl(() => this.job().reading.photo);
  readonly says = computed(() => {
    const job = this.job();
    if (job.state === 'working') return 'Finding the passage. You can read on.';
    return job.state === 'check' ? 'Saved from your photo. Compare the words with the page.' : job.reason;
  });
}
