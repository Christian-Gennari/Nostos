import { describe, expect, it } from 'vitest';
import { isImeComposing } from './ime';

describe('isImeComposing', () => {
  it('returns false for ordinary Enter keydowns', () => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: false });
    expect(isImeComposing(event)).toBe(false);
  });

  it('returns true when KeyboardEvent.isComposing is true', () => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true });
    expect(isImeComposing(event)).toBe(true);
  });

  it('returns true when keyCode is 229 (Safari IME confirmation fallback)', () => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 229 });
    expect(isImeComposing(event)).toBe(true);
  });
});
