import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { OcrWord, selectionText } from './page-ocr';
import { WordRange, framePhoto, penStrokes, sentences } from './page-words';
import { objectUrl } from './object-url';

/** How near a word a tap must be, in pixels. */
const REACH = 28;
/** A finger that rests this long marks word by word; a quicker one taps or scrolls. */
const HOLD_MS = 350;
/** How long the pen takes over the whole passage. */
const PEN_MS = 700;

/**
 * The photographed page (issue #2085). It closes in on the text once that is
 * read, and the marked words carry the highlight the way a pen would leave it
 * on paper. With `marking` the page itself is where the person marks: a tap
 * keeps a sentence, a drag keeps exact words.
 */
@Component({
  selector: 'app-page-photo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './page-photo.component.html',
  styleUrl: './page-photo.component.css',
})
export class PagePhoto {
  readonly photo = input.required<Blob>();
  readonly words = input<readonly OcrWord[]>([]);
  readonly marked = input<WordRange | null>(null);
  /** The page takes taps and drags. */
  readonly marking = input(false);
  /** Brings the mark into view and draws it, as on a passage just found. */
  readonly reveal = input(false);

  readonly tapped = output<number>();
  readonly dragged = output<WordRange>();

  private readonly view = viewChild.required<ElementRef<HTMLElement>>('view');
  private readonly sheet = viewChild.required<ElementRef<HTMLElement>>('sheet');

  readonly url = objectUrl(this.photo);
  readonly size = signal<{ width: number; height: number } | null>(null);
  private readonly room = signal({ width: 0, height: 0 });

  readonly frame = computed(() => {
    const size = this.size();
    const room = this.room();
    return size && room.width > 0 ? framePhoto(this.words(), size, room) : null;
  });

  readonly strokes = computed(() => {
    const size = this.size();
    const marked = this.marked();
    if (!size || !marked) return [];
    const strokes = penStrokes(this.words(), marked, size.width, size.height);
    const ink = strokes.reduce((sum, stroke) => sum + stroke.length, 0);
    let drawn = 0;
    return strokes.map(({ points, length }) => {
      const delay = (drawn / ink) * PEN_MS;
      drawn += length;
      return { points, delay, duration: (length / ink) * PEN_MS };
    });
  });

  /** The page for a keyboard or a screen reader: every sentence can be found and kept. */
  readonly sentences = computed(() => {
    if (!this.marking()) return [];
    const marked = this.marked();
    return sentences(this.words()).flatMap((range) => {
      const boxes = this.words().slice(range.from, range.to + 1).flatMap((word) => word.box ?? []);
      if (boxes.length === 0) return [];
      const left = Math.min(...boxes.map((box) => box.left));
      const top = Math.min(...boxes.map((box) => box.top));
      return {
        from: range.from,
        text: selectionText(this.words(), range.from, range.to),
        marked: !!marked && range.from >= marked.from && range.from <= marked.to,
        left: left * 100,
        top: top * 100,
        width: (Math.max(...boxes.map((box) => box.right)) - left) * 100,
        height: (Math.max(...boxes.map((box) => box.bottom)) - top) * 100,
      };
    });
  });

  private press: { id: number; word: number | null; x: number; y: number; dragging: boolean } | null = null;
  private hold: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const destroyed = inject(DestroyRef);
    afterNextRender(() => {
      const view = this.view().nativeElement;
      const measure = () => this.room.set({ width: view.clientWidth, height: view.clientHeight });
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(view);
      // A held finger marks; without this the browser would take the drag as a scroll.
      const keep = (event: TouchEvent) => this.press?.dragging && event.cancelable && event.preventDefault();
      view.addEventListener('touchmove', keep, { passive: false });
      destroyed.onDestroy(() => {
        observer.disconnect();
        view.removeEventListener('touchmove', keep);
      });
    });
    destroyed.onDestroy(() => clearTimeout(this.hold));

    effect(() => {
      const frame = this.frame();
      const marked = this.marked();
      if (!this.reveal() || !frame || !marked) return;
      const first = this.words()[marked.from]?.box;
      if (first) this.view().nativeElement.scrollTop = frame.top + first.top * frame.height - this.room().height * 0.2;
    });
  }

  loaded(image: HTMLImageElement): void {
    this.size.set({ width: image.naturalWidth, height: image.naturalHeight });
  }

  down(event: PointerEvent): void {
    if (!this.marking() || this.press || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const word = this.wordAt(event, REACH);
    const press = { id: event.pointerId, word, x: event.clientX, y: event.clientY, dragging: false };
    this.press = press;
    if (word === null || event.pointerType === 'mouse') return;
    this.hold = setTimeout(() => {
      press.dragging = true;
      this.dragged.emit({ from: word, to: word });
    }, HOLD_MS);
  }

  move(event: PointerEvent): void {
    const press = this.press;
    if (!press || press.id !== event.pointerId) return;
    const far = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6;
    if (!press.dragging) {
      if (!far) return;
      if (event.pointerType !== 'mouse') {
        clearTimeout(this.hold);
        press.word = null;
      }
      if (press.word === null) return;
      press.dragging = true;
    }
    const to = this.wordAt(event, Infinity);
    if (to !== null && press.word !== null) {
      this.dragged.emit({ from: Math.min(press.word, to), to: Math.max(press.word, to) });
    }
  }

  up(event: PointerEvent): void {
    const press = this.press;
    if (press?.id !== event.pointerId) return;
    this.cancel();
    if (!press.dragging && press.word !== null) this.tapped.emit(press.word);
  }

  cancel(): void {
    clearTimeout(this.hold);
    this.press = null;
  }

  private wordAt(at: { clientX: number; clientY: number }, reach: number): number | null {
    const sheet = this.sheet().nativeElement.getBoundingClientRect();
    let nearest: number | null = null;
    let distance = reach;
    this.words().forEach(({ box }, index) => {
      if (!box) return;
      const x = at.clientX - sheet.left;
      const y = at.clientY - sheet.top;
      const across = Math.max(0, box.left * sheet.width - x, x - box.right * sheet.width);
      const down = Math.max(0, box.top * sheet.height - y, y - box.bottom * sheet.height);
      const away = Math.hypot(across, down);
      if (away < distance) {
        distance = away;
        nearest = index;
      }
    });
    return nearest;
  }
}
