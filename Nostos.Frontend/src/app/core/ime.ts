/**
 * Returns true while an Input Method Editor (IME) is actively composing text
 * (e.g. Japanese, Chinese, Korean, or dead-key composition).
 *
 * Checks both `event.isComposing` and `event.keyCode === 229` (VK_PROCESSKEY)
 * so Safari's out-of-order `compositionend` / confirming-`Enter` sequence
 * (WebKit bug 165004) never submits incomplete text prematurely.
 */
export function isImeComposing(event: Event): boolean {
  const keyboard = event as KeyboardEvent;
  return Boolean(keyboard.isComposing || keyboard.keyCode === 229);
}
