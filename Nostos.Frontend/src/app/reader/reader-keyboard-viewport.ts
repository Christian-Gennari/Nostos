/**
 * The on-screen keyboard and visual viewport while a book is open (#1270, #1833).
 *
 * `index.html` asks for `interactive-widget=resizes-content`, so on Android
 * Chrome the keyboard shrinks the layout viewport and with it the reader. An
 * EPUB re-paginates into the shorter box and re-displays its last seen
 * location, which in a long section is pages away; closing the keyboard does
 * it again. While the reader is mounted the keyboard overlays the page instead
 * (`resizes-visual`, what iOS Safari always does). Under `resizes-visual`,
 * focus or text selection can still pan the visual viewport (`offsetTop > 0`)
 * or scroll the document root, clipping the top-docked selection bar (#1833).
 * This keeps the document root clipped at scroll 0 and publishes both
 * `--reader-keyboard-inset` (bottom occlusion) and `--reader-viewport-top`
 * (top pan) so top-docked chrome stays on screen. Other screens keep the
 * document's own setting: everything is put back when the reader goes.
 */

const INTERACTIVE_WIDGET = /(^|,)\s*interactive-widget\s*=\s*[^,]*/;
const READER_OPEN_CLASS = 'nostos-reader-open';

/** The viewport meta content with its `interactive-widget` set to `value`. */
export function withInteractiveWidget(content: string, value: string): string {
  if (INTERACTIVE_WIDGET.test(content)) {
    return content.replace(INTERACTIVE_WIDGET, (_match, lead: string) => `${lead}${lead ? ' ' : ''}interactive-widget=${value}`);
  }
  const trimmed = content.trim();
  return trimmed ? `${trimmed}, interactive-widget=${value}` : `interactive-widget=${value}`;
}

/**
 * How much of the layout viewport's bottom the keyboard covers, in whole
 * pixels: the layout height less the visible viewport's bottom edge. Zero
 * with no keyboard, and never negative (a pinch zoom can scroll the visual
 * viewport past the layout bottom by a fraction).
 */
export function keyboardInset(
  innerHeight: number,
  visual: { height: number; offsetTop: number } | null | undefined,
): number {
  if (!visual) return 0;
  const covered = innerHeight - (visual.height + visual.offsetTop);
  return covered > 0 ? Math.round(covered) : 0;
}

/**
 * How far the visual viewport has panned below the layout viewport's top edge,
 * in whole pixels (#1833). Zero at rest and never negative.
 */
export function viewportTopOffset(
  visual: { offsetTop: number } | null | undefined,
): number {
  if (!visual) return 0;
  return visual.offsetTop > 0 ? Math.round(visual.offsetTop) : 0;
}

function resetDocumentScroll(doc: Document, win: Window): void {
  if (doc.documentElement && doc.documentElement.scrollTop !== 0) {
    doc.documentElement.scrollTop = 0;
  }
  if (doc.body && doc.body.scrollTop !== 0) {
    doc.body.scrollTop = 0;
  }
  if (typeof win.scrollY === 'number' && win.scrollY !== 0 && typeof win.scrollTo === 'function') {
    win.scrollTo(0, 0);
  }
}

/**
 * While the reader is mounted: let the keyboard overlay the page, clip the
 * document root at scroll 0, and keep `--reader-keyboard-inset` and
 * `--reader-viewport-top` on `host` in sync with `visualViewport`. Returns the
 * teardown that restores the viewport meta, root class, and listeners.
 */
export function overlayKeyboardWhileReading(host: HTMLElement, win: Window = window): () => void {
  const doc = win.document;
  const root = doc.documentElement;
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const original = meta?.getAttribute('content') ?? null;
  if (meta && original !== null) {
    meta.setAttribute('content', withInteractiveWidget(original, 'resizes-visual'));
  }

  root?.classList?.add(READER_OPEN_CLASS);

  const visual = win.visualViewport ?? null;
  const update = () => {
    resetDocumentScroll(doc, win);
    host.style.setProperty('--reader-keyboard-inset', `${keyboardInset(win.innerHeight, visual)}px`);
    host.style.setProperty('--reader-viewport-top', `${viewportTopOffset(visual)}px`);
  };
  update();
  visual?.addEventListener('resize', update);
  visual?.addEventListener('scroll', update);
  const hasWinEvents = typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function';
  if (hasWinEvents) {
    win.addEventListener('scroll', update, { passive: true });
    win.addEventListener('resize', update);
  }

  return () => {
    visual?.removeEventListener('resize', update);
    visual?.removeEventListener('scroll', update);
    if (hasWinEvents) {
      win.removeEventListener('scroll', update);
      win.removeEventListener('resize', update);
    }
    host.style.removeProperty('--reader-keyboard-inset');
    host.style.removeProperty('--reader-viewport-top');
    root?.classList?.remove(READER_OPEN_CLASS);
    if (meta && original !== null) meta.setAttribute('content', original);
  };
}
