/**
 * Test-only matchMedia for specs that depend on the viewport width or pointer.
 *
 * jsdom 31.1+ implements matchMedia against a fixed 1024×768 screen and a fine
 * pointer. Assigning window.innerWidth therefore no longer changes media
 * queries, so a spec must state the pointer it needs and width queries read
 * the width the spec sets.
 */
export type TestPointer = 'fine' | 'coarse';

export interface TestMatchMediaOptions {
  /** The input device the media queries describe. Defaults to a fine pointer. */
  pointer?: TestPointer;
  /** Whether prefers-color-scheme: dark matches. Defaults to false. */
  dark?: boolean;
  /** Whether prefers-reduced-motion: reduce matches. Defaults to false. */
  reducedMotion?: boolean;
}

export function installTestMatchMedia(options: TestMatchMediaOptions = {}): () => void {
  const pointer = options.pointer ?? 'fine';
  const hover = pointer === 'fine' ? 'hover' : 'none';
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (media: string): MediaQueryList => {
      const listeners = new Set<(event: MediaQueryListEvent) => void>();
      const list = {
        media,
        get matches(): boolean {
          return matches(media, pointer, hover, options);
        },
        onchange: null,
        addEventListener: (_type: string, listener: EventListenerOrEventListenerObject | null) => {
          if (listener) listeners.add(listener as (event: MediaQueryListEvent) => void);
        },
        removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject | null) => {
          if (listener) listeners.delete(listener as (event: MediaQueryListEvent) => void);
        },
        addListener: (listener: ((event: MediaQueryListEvent) => void) | null) => {
          if (listener) listeners.add(listener);
        },
        removeListener: (listener: ((event: MediaQueryListEvent) => void) | null) => {
          if (listener) listeners.delete(listener);
        },
        dispatchEvent: (event: Event) => {
          for (const listener of listeners) listener(event as MediaQueryListEvent);
          return true;
        },
      };
      return list as unknown as MediaQueryList;
    },
  });

  return () => {
    if (original) Object.defineProperty(window, 'matchMedia', original);
    else delete (window as { matchMedia?: unknown }).matchMedia;
  };
}

function matches(
  query: string,
  pointer: TestPointer,
  hover: 'hover' | 'none',
  options: TestMatchMediaOptions,
): boolean {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return query.split(',').some((part) => {
    const conditions = Array.from(
      part.matchAll(/\(\s*([a-z-]+)\s*:\s*([^)]+?)\s*\)/gi),
      (match) => [match[1].toLowerCase(), match[2].trim().toLowerCase()] as const,
    );
    if (conditions.length === 0) {
      const type = part.trim().toLowerCase();
      return type === '' || type === 'all' || type === 'screen';
    }
    return conditions.every(([feature, value]) => {
      switch (feature) {
        case 'max-width':
          return width <= pixels(value, 1024);
        case 'min-width':
          return width >= pixels(value, 0);
        case 'max-height':
          return height <= pixels(value, 768);
        case 'min-height':
          return height >= pixels(value, 0);
        case 'orientation':
          return value === (height >= width ? 'portrait' : 'landscape');
        case 'pointer':
        case 'any-pointer':
          return value === pointer;
        case 'hover':
        case 'any-hover':
          return value === hover;
        case 'prefers-color-scheme':
          return value === (options.dark ? 'dark' : 'light');
        case 'prefers-reduced-motion':
          return value === (options.reducedMotion ? 'reduce' : 'no-preference');
        default:
          return false;
      }
    });
  });
}

function pixels(value: string, fallback: number): number {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
  return match ? Number(match[1]) : fallback;
}
