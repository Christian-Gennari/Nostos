import { AfterViewInit, Directive, ElementRef, inject } from '@angular/core';

/**
 * Reveals an image out of a lens defocus instead of letting it pop in sharp.
 *
 * Adds `.bloom-art` (start state: opacity 0) plus, once the browser actually has
 * pixels, `.is-bloomed` — which plays the global `bloom-in` keyframes
 * (blur 12px -> 0, scale 1.03 -> 1, opacity 0 -> 1).
 *
 * The reveal is bound to the element's own `load`/`error` event rather than to
 * tag insertion, because an `<img>` inserted before its bytes arrive would play
 * the whole animation on an empty box. `error` reveals too: a cover that fails
 * to load must degrade to the paper ground behind it, never stay invisible.
 *
 * `complete` is checked after view init because a cached image can finish
 * decoding before Angular attaches these listeners, and `load` will never fire
 * for us in that case.
 *
 * The class is written straight to the DOM, not through a signal binding: a
 * signal write schedules Angular change detection, and lazy covers loading
 * during a Library scroll fired dozens of full-shelf checks (measured 27
 * requestAnimationFrame change-detection passes, 577ms in the scroll trace).
 * The stylesheet keys the reveal off the class alone, so no template binding
 * is needed.
 */
@Directive({
  selector: 'img[appBloomArt]',
  host: {
    class: 'bloom-art',
  },
})
export class BloomArtDirective implements AfterViewInit {
  private readonly host = inject<ElementRef<HTMLImageElement>>(ElementRef);

  constructor() {
    const img = this.host.nativeElement;
    const reveal = () => img.classList.add('is-bloomed');
    img.addEventListener('load', reveal);
    img.addEventListener('error', reveal);
  }

  ngAfterViewInit(): void {
    const img = this.host.nativeElement;
    if (img.complete) img.classList.add('is-bloomed');
  }
}
