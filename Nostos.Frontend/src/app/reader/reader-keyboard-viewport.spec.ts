import {
  keyboardInset,
  overlayKeyboardWhileReading,
  viewportTopOffset,
  withInteractiveWidget,
} from './reader-keyboard-viewport';

const APP_VIEWPORT =
  'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content';

/** The on-screen keyboard and visual viewport while a book is open (#1270, #1833). */
describe('reader keyboard viewport (#1270, #1833)', () => {
  it('switches the app viewport to let the keyboard overlay the page', () => {
    expect(withInteractiveWidget(APP_VIEWPORT, 'resizes-visual')).toBe(
      'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-visual',
    );
  });

  it('rewrites the key wherever it sits, and adds it when it is missing', () => {
    expect(withInteractiveWidget('interactive-widget=resizes-content, width=device-width', 'resizes-visual')).toBe(
      'interactive-widget=resizes-visual, width=device-width',
    );
    expect(withInteractiveWidget('width=device-width', 'resizes-visual')).toBe(
      'width=device-width, interactive-widget=resizes-visual',
    );
    expect(withInteractiveWidget('', 'resizes-visual')).toBe('interactive-widget=resizes-visual');
  });

  it('measures the keyboard from visualViewport', () => {
    // Pixel 7 portrait: 915 px layout, keyboard leaves 575 px visible.
    expect(keyboardInset(915, { height: 575, offsetTop: 0 })).toBe(340);
    // The visual viewport scrolled to keep the field in view.
    expect(keyboardInset(915, { height: 575, offsetTop: 40 })).toBe(300);
    expect(keyboardInset(915, { height: 914.6, offsetTop: 0 })).toBe(0);
  });

  it('never lifts the bar below the screen, and stays put without visualViewport', () => {
    expect(keyboardInset(915, { height: 915, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(800, { height: 760, offsetTop: 60.4 })).toBe(0);
    expect(keyboardInset(915, null)).toBe(0);
    expect(keyboardInset(915, undefined)).toBe(0);
  });

  it('measures visualViewport top pan without ever going negative (#1833)', () => {
    expect(viewportTopOffset({ offsetTop: 0 })).toBe(0);
    expect(viewportTopOffset({ offsetTop: 64.4 })).toBe(64);
    expect(viewportTopOffset({ offsetTop: -8 })).toBe(0);
    expect(viewportTopOffset(null)).toBe(0);
    expect(viewportTopOffset(undefined)).toBe(0);
  });

  describe('while the reader is mounted', () => {
    let meta: HTMLMetaElement;
    let host: HTMLElement;
    let listeners: Map<string, () => void>;
    let winListeners: Map<string, () => void>;
    let visual: { height: number; offsetTop: number; addEventListener: any; removeEventListener: any };
    let scrollToSpy: ReturnType<typeof vi.fn>;
    let win: Window;

    beforeEach(() => {
      meta = document.createElement('meta');
      meta.name = 'viewport';
      meta.setAttribute('content', APP_VIEWPORT);
      document.head.appendChild(meta);
      document.documentElement.classList.remove('nostos-reader-open');
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      host = document.createElement('div');
      listeners = new Map();
      winListeners = new Map();
      visual = {
        height: 844,
        offsetTop: 0,
        addEventListener: vi.fn((type: string, fn: () => void) => listeners.set(type, fn)),
        removeEventListener: vi.fn((type: string) => listeners.delete(type)),
      };
      scrollToSpy = vi.fn();
      win = {
        document,
        innerHeight: 844,
        scrollY: 0,
        scrollTo: scrollToSpy,
        visualViewport: visual,
        addEventListener: vi.fn((type: string, fn: () => void) => winListeners.set(type, fn)),
        removeEventListener: vi.fn((type: string) => winListeners.delete(type)),
      } as unknown as Window;
    });

    afterEach(() => {
      meta.remove();
      document.documentElement.classList.remove('nostos-reader-open');
    });

    it('overlays the keyboard, tracks bottom inset and top pan, clips root scroll, and puts everything back on teardown', () => {
      document.documentElement.scrollTop = 64;
      document.body.scrollTop = 64;
      (win as { scrollY: number }).scrollY = 64;

      const teardown = overlayKeyboardWhileReading(host, win);
      expect(meta.getAttribute('content')).toContain('interactive-widget=resizes-visual');
      expect(document.documentElement.classList.contains('nostos-reader-open')).toBe(true);
      expect(document.documentElement.scrollTop).toBe(0);
      expect(document.body.scrollTop).toBe(0);
      expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
      expect(host.style.getPropertyValue('--reader-keyboard-inset')).toBe('0px');
      expect(host.style.getPropertyValue('--reader-viewport-top')).toBe('0px');

      visual.height = 500;
      listeners.get('resize')!();
      expect(host.style.getPropertyValue('--reader-keyboard-inset')).toBe('344px');
      expect(host.style.getPropertyValue('--reader-viewport-top')).toBe('0px');

      visual.offsetTop = 44;
      listeners.get('scroll')!();
      expect(host.style.getPropertyValue('--reader-keyboard-inset')).toBe('300px');
      expect(host.style.getPropertyValue('--reader-viewport-top')).toBe('44px');

      // Any stray window scroll while reading is pulled back to 0.
      document.body.scrollTop = 28;
      winListeners.get('scroll')!();
      expect(document.body.scrollTop).toBe(0);

      teardown();
      expect(meta.getAttribute('content')).toBe(APP_VIEWPORT);
      expect(document.documentElement.classList.contains('nostos-reader-open')).toBe(false);
      expect(host.style.getPropertyValue('--reader-keyboard-inset')).toBe('');
      expect(host.style.getPropertyValue('--reader-viewport-top')).toBe('');
      expect(listeners.size).toBe(0);
      expect(winListeners.size).toBe(0);
    });
  });
});
