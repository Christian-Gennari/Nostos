/**
 * The fixed query value that asks `/pair` to offer the way back to a paired
 * phone's app. It is a word, never a URL: the page ignores every other value
 * and never derives a link from the query.
 */
export const RETURN_TO_APP_PARAM = 'return';
export const RETURN_TO_APP_VALUE = 'app';

/** The only links the page opens; neither carries a code, token or id. */
export const PAIRED_APP_URL = 'nostos://paired';
export const PAIRED_APP_DENIED_URL = 'nostos://paired?denied=1';

export const RETURN_TO_APP_LABEL = 'Return to the app';

/** True only for the exact fixed word `return=app`. */
export function isReturnToApp(value: string | null | undefined): boolean {
  return value === RETURN_TO_APP_VALUE;
}

/** The only paths whose `return=app` opens content from the app. */
const APP_ENTRY_PATHS = new Set(['/pair', '/pair/', '/approve', '/approve/']);

/**
 * True only when the page was opened from the mobile app: a pairing path with
 * the exact fixed `return=app` query value. A browser visit elsewhere is false.
 */
export function isOpenedFromAppLocation(
  location: Pick<Location, 'pathname' | 'search'>,
): boolean {
  if (!APP_ENTRY_PATHS.has(location.pathname.toLowerCase())) return false;
  return isReturnToApp(new URLSearchParams(location.search).get(RETURN_TO_APP_PARAM));
}
