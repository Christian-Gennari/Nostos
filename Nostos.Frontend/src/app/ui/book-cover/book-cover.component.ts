/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { NostosIconComponent } from '../icon/nostos-icon.component';
import { BloomArtDirective } from '../bloom-art/bloom-art.directive';
import { NOSTOS_CONCEPTS } from '../icon/nostos-concepts';
import type { NostosIconName } from '../icon/nostos-icons';
import { BOOK_FORMAT_LABEL } from '../../core/book-format';
import { coverCloth, coverMonogram, coverTitleSize } from './generated-cover';

/**
 * Fixed thumbnail rungs (2:3 unless the caller's class sets its own box), or
 * `fill` for a frame the surface already owns (Library grid card, Book detail).
 *
 *   xs   22×32   command palette row
 *   sm   32×46   Library list row
 *   md   36×54   Reading list "Someday" row, add-book results
 *   lg   84×126  Reading list "Next up" shelf
 */
export type BookCoverSize = 'xs' | 'sm' | 'md' | 'lg' | 'fill';

/** How the artwork arrives: as it decodes, a soft fade, or the Library's lens bloom. */
export type BookCoverReveal = 'none' | 'fade' | 'bloom';

export type BookCoverFormat = 'audiobook' | 'ebook' | 'pdf' | 'physical';

/**
 * The format a placeholder names, from whatever a surface knows about the book.
 * Null when nothing says (a reading-list wish, a discovery result).
 */
export function bookCoverFormat(
  book: { type?: string | null; format?: string | null; fileName?: string | null } | null | undefined,
): BookCoverFormat | null {
  if (!book) return null;
  const type = book.type?.toLowerCase() ?? '';
  const format = book.format?.trim().toLowerCase() ?? '';
  const extension = book.fileName?.split('.').pop()?.trim().toLowerCase() ?? '';
  if (type === 'audiobook' || type === 'audio' || format === 'audiobook' || format === 'audio') return 'audiobook';
  if (type === 'physical' || format === 'physical') return 'physical';
  if (type === 'pdf' || format === 'pdf' || extension === 'pdf') return 'pdf';
  if (type || format || extension) return 'ebook';
  return null;
}

const ICON_SIZE: Record<BookCoverSize, number> = { xs: 13, sm: 16, md: 18, lg: 28, fill: 48 };

/**
 * A book's cover, or — when it has none, or the image fails — a generated one:
 * title and author on a cloth whose colour follows the title, the same on every
 * surface. A thumbnail too narrow for a title shows one letter of it. Only a
 * cover with no title to show (an unnamed upload) falls back to the format
 * glyph on the image ground.
 *
 * The host is the cover's box. Surfaces that frame the cover themselves (a
 * card with badges and hover actions) use `size="fill"` inside that frame and
 * keep their own border and shadow; thumbnails take a rung and get a hairline.
 */
@Component({
  selector: 'nostos-book-cover',
  standalone: true,
  imports: [NostosIconComponent, BloomArtDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (showImage()) {
      @if (reveal() === 'bloom') {
        <img
          appBloomArt
          class="nostos-book-cover__img"
          [src]="src()"
          [alt]="altText()"
          [attr.loading]="loading()"
          decoding="async"
          (error)="onError()"
        />
      } @else {
        <img
          class="nostos-book-cover__img"
          [class.is-fading]="reveal() === 'fade'"
          [class.is-loaded]="loaded()"
          [src]="src()"
          [alt]="altText()"
          [attr.loading]="loading()"
          decoding="async"
          (load)="loaded.set(true)"
          (error)="onError()"
        />
      }
      @if (showFormat() && formatLabel()) {
        <span class="nostos-book-cover__tag" aria-hidden="true">{{ formatLabel() }}</span>
      }
    } @else if (generated(); as cover) {
      <span
        class="nostos-book-cover__generated"
        [style.background-color]="cover.cloth"
        [attr.role]="decorative() ? null : 'img'"
        [attr.aria-label]="decorative() ? null : altText()"
        [attr.aria-hidden]="decorative() ? 'true' : null"
      >
        <span class="nostos-book-cover__monogram">{{ cover.monogram }}</span>
        <span class="nostos-book-cover__title" [style.font-size]="cover.titleSize">{{ cover.title }}</span>
        @if (cover.author) {
          <span class="nostos-book-cover__author">{{ cover.author }}</span>
        }
        @if (showFormat() && formatLabel()) {
          <span class="nostos-book-cover__format">{{ formatLabel() }}</span>
        }
      </span>
    } @else {
      <span
        class="nostos-book-cover__placeholder"
        [attr.role]="decorative() ? null : 'img'"
        [attr.aria-label]="decorative() ? null : altText()"
        [attr.aria-hidden]="decorative() ? 'true' : null"
      >
        <nostos-icon [name]="icon()" [size]="iconPx()" [weight]="size() === 'fill' || size() === 'lg' ? 'thin' : 'light'" />
      </span>
    }
  `,
  host: {
    class: 'nostos-book-cover',
    '[class.nostos-book-cover--xs]': "size() === 'xs'",
    '[class.nostos-book-cover--sm]': "size() === 'sm'",
    '[class.nostos-book-cover--md]': "size() === 'md'",
    '[class.nostos-book-cover--lg]': "size() === 'lg'",
    '[class.nostos-book-cover--fill]': "size() === 'fill'",
    '[class.is-placeholder]': '!showImage()',
  },
  styles: [
    `
      :host {
        display: block;
        position: relative;
        flex: none;
        box-sizing: border-box;
        overflow: hidden;
        aspect-ratio: 2 / 3;
        background: var(--surface-image-ground);
        color: var(--color-text-faint);
        border-radius: var(--radius-sm);
        /* A hairline so a pale cover, or the empty ground, still has an edge. */
        border: 1px solid var(--border-color);
      }

      :host(.nostos-book-cover--xs) {
        width: 1.375rem;
        height: 2rem;
        border-radius: 3px;
      }
      :host(.nostos-book-cover--sm) {
        width: 32px;
        height: 46px;
      }
      :host(.nostos-book-cover--md) {
        width: 2.25rem;
        height: 3.375rem;
      }
      :host(.nostos-book-cover--lg) {
        width: 5.25rem;
        height: 7.875rem;
      }
      /* The surface's frame is the box, its border and its corner. */
      :host(.nostos-book-cover--fill) {
        width: 100%;
        height: 100%;
        aspect-ratio: auto;
        border: 0;
        border-radius: inherit;
        background: transparent;
      }

      .nostos-book-cover__img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: cover;
        image-rendering: high-quality;
        /* No backface-visibility: hidden: the image has no 3D transform, and
           the hint forced a layerization pass for every cover on scroll
           (measured Layerize 1470ms -> 635ms over 4s of wheel scrolling). */
      }

      /* Bloom: while the reveal runs the art is its own composited layer, whose
         edge snaps to a device pixel; overscanning by 1px keeps the ground from
         showing as a hairline column inside the frame (see library.component.css). */
      .nostos-book-cover__img.bloom-art {
        width: calc(100% + 2px);
        height: calc(100% + 2px);
        margin: -1px;
        max-width: none;
        max-height: none;
      }

      .nostos-book-cover__img.is-fading {
        opacity: 0;
        transition: opacity var(--book-cover-fade, var(--motion-base)) var(--ease-out, ease-out);
      }
      .nostos-book-cover__img.is-fading.is-loaded {
        opacity: 1;
      }

      .nostos-book-cover__placeholder {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
      }

      /* The generated cover: sized in percent of its own width, so one drawing
         serves a phone card and the book page. */
      .nostos-book-cover__generated {
        container-type: inline-size;
        display: flex;
        flex-direction: column;
        position: relative;
        box-sizing: border-box;
        width: 100%;
        height: 100%;
        overflow: hidden;
        color: var(--cover-cloth-ink);
        font-family: var(--font-reading);
        text-align: start;
        background-image: linear-gradient(to right, var(--cover-cloth-spine) 0 5%, transparent 5%);
      }
      .nostos-book-cover__title,
      .nostos-book-cover__author,
      .nostos-book-cover__format {
        margin-inline: 13cqi 8cqi;
      }
      .nostos-book-cover__title {
        margin-top: 13cqi;
        font-weight: 500;
        line-height: 1.16;
        overflow-wrap: anywhere;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 6;
        overflow: hidden;
        flex: none;
      }
      .nostos-book-cover__author {
        margin-top: 5cqi;
        font-size: max(0.625rem, 7cqi);
        line-height: 1.25;
        opacity: 0.85;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        overflow: hidden;
        flex: none;
      }
      .nostos-book-cover__format {
        margin-top: auto;
        margin-bottom: 8cqi;
        font-family: var(--font-ui);
        font-size: max(0.625rem, 5.5cqi);
        line-height: 1.2;
        opacity: 0.85;
      }
      .nostos-book-cover__monogram {
        display: none;
        margin: auto;
        font-size: 56cqi;
        line-height: 1;
        /* Centres the capital, not its line box: Newsreader's capitals sit
           0.1em above the middle of the line. */
        translate: 0 0.1em;
      }
      @container (max-width: 84px) {
        .nostos-book-cover__author,
        .nostos-book-cover__format {
          display: none;
        }
      }
      @container (max-width: 72px) {
        .nostos-book-cover__title {
          display: none;
        }
        .nostos-book-cover__monogram {
          display: block;
        }
      }

      /* Tells a borrowed image apart from the edition it was borrowed from. */
      .nostos-book-cover__tag {
        position: absolute;
        top: 0.5rem;
        left: 0.5rem;
        padding: 0.2rem 0.45rem;
        border-radius: var(--radius-sm);
        background: var(--cover-tag-surface);
        color: var(--cover-cloth-ink);
        font-family: var(--font-ui);
        font-size: var(--text-xs);
        line-height: 1.2;
      }

      @media (prefers-reduced-motion: reduce) {
        .nostos-book-cover__img.is-fading {
          transition: none;
        }
      }
    `,
  ],
})
export class BookCoverComponent {
  /** The image URL; null or empty shows the placeholder. */
  readonly src = input<string | null | undefined>(null);
  /** The book's title, for the image's alternative text. */
  readonly bookTitle = input<string | null | undefined>(null);
  /** The author, for a generated cover. */
  readonly bookAuthor = input<string | null | undefined>(null);
  /**
   * Names the format on the cover: a tag over an image, a line on a generated
   * one. For the edition stack, where siblings can otherwise look the same.
   */
  readonly showFormat = input(false, { transform: booleanAttribute });
  /** Overrides the alternative text built from the title. */
  readonly alt = input<string | null | undefined>(null);
  /** For a cover beside its own title: the image is announced as nothing. */
  readonly decorative = input(false, { transform: booleanAttribute });
  readonly size = input<BookCoverSize>('sm');
  /** The format `showFormat` and the placeholder's glyph name; null is a book in general. */
  readonly format = input<BookCoverFormat | null | undefined>(null);
  readonly loading = input<'lazy' | 'eager'>('lazy');
  readonly reveal = input<BookCoverReveal>('none');
  /** Overrides the rung's glyph size. */
  readonly iconSize = input<number | null>(null);

  /** The URL that failed to load; a new URL gets its own chance. */
  private readonly failedSrc = signal<string | null>(null);
  protected readonly loaded = signal(false);

  protected readonly showImage = computed(() => {
    const src = this.src();
    return !!src && src !== this.failedSrc();
  });

  protected readonly altText = computed(() => {
    if (this.decorative()) return '';
    const alt = this.alt();
    if (alt != null) return alt;
    const title = this.bookTitle()?.trim();
    return title ? `${title} cover` : 'Book cover';
  });

  /** What a generated cover shows; null without a title. */
  protected readonly generated = computed(() => {
    const title = this.bookTitle()?.trim();
    if (!title) return null;
    return {
      title,
      author: this.bookAuthor()?.trim() || null,
      monogram: coverMonogram(title),
      titleSize: `${coverTitleSize(title)}cqi`,
      cloth: `var(--cover-cloth-${coverCloth(title)})`,
    };
  });

  protected readonly formatLabel = computed(() => {
    const format = this.format();
    return format ? BOOK_FORMAT_LABEL[format] : null;
  });

  protected readonly icon = computed<NostosIconName>(() => {
    const format = this.format();
    return format ? NOSTOS_CONCEPTS[format] : 'book';
  });

  protected readonly iconPx = computed(() => this.iconSize() ?? ICON_SIZE[this.size()]);

  protected onError(): void {
    this.failedSrc.set(this.src() ?? null);
  }
}
