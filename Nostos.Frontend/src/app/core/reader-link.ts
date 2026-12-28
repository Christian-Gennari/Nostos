import type { ParamMap } from '@angular/router';

/** Why the reader was opened at a source position. */
export type ReaderNavigationIntent = 'lookup' | 'continue';

/** Every reader route query key that carries a source position or intent. */
export const READER_SOURCE_QUERY_KEYS = [
  'sourceCfi',
  'sourceHref',
  'sourceSpine',
  'sourceOffset',
  'sourceExcerpt',
  'sourceMark',
  'sourcePage',
  'sourcePageLabel',
  'sourceTime',
  'sourceNote',
  'intent',
] as const;

/** Source position parameters a link can pass to the reader. */
export interface ReaderSourceParams {
  sourceCfi?: string;
  sourceHref?: string;
  sourceSpine?: number;
  sourceOffset?: number;
  sourceExcerpt?: string;
  sourceMark?: string;
  sourcePage?: number;
  sourcePageLabel?: string;
  sourceTime?: number;
  sourceNote?: string;
}

/** A clean reader query object: the defined source params plus a required intent. */
export interface ReaderSourceQueryParams extends ReaderSourceParams {
  intent: ReaderNavigationIntent;
  [key: string]: string | number | undefined;
}

/** The keys that identify a source target (position or note) in the reader. */
const SOURCE_TARGET_KEYS = ['sourceCfi', 'sourceHref', 'sourcePage', 'sourceTime', 'sourceNote'] as const;

/** Build reader query params, keeping only defined source fields and always setting `intent`. */
export function readerSourceQueryParams(
  params: ReaderSourceParams,
  intent: ReaderNavigationIntent,
): ReaderSourceQueryParams {
  const query: Record<string, string | number> = {};
  for (const key of READER_SOURCE_QUERY_KEYS) {
    if (key === 'intent') continue;
    const value = params[key];
    if (value !== undefined && value !== null) query[key] = value;
  }
  query['intent'] = intent;
  return query as unknown as ReaderSourceQueryParams;
}

/** Read one query value from a ParamMap or a plain params record. */
function paramValue(
  params: ParamMap | Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  if (!params) return null;
  if (typeof (params as ParamMap).get === 'function') {
    const value = (params as ParamMap).get(key);
    if (value === null || value === undefined) return null;
    const text = String(value);
    return text.trim() !== '' ? text : null;
  }
  const value = (params as Record<string, unknown>)[key];
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.trim() !== '' ? text : null;
}

/** True when any query param names a source target in the reader. */
export function hasReaderSourceParams(
  params: ParamMap | Record<string, unknown> | null | undefined,
): boolean {
  return SOURCE_TARGET_KEYS.some((key) => paramValue(params, key) !== null);
}

/**
 * What the reader should do with the source params it was opened with.
 * Null means a normal open with no source target. Any source target without an
 * explicit `continue` (including old bookmarks with no intent) defaults to
 * `lookup`, so older links stay safe. An explicit `lookup` with no source target
 * is kept, so "open where I left off" from lookup mode can still return there.
 */
export function parseReaderNavigationIntent(
  params: ParamMap | null | undefined,
): ReaderNavigationIntent | null {
  const intent = String(params?.get('intent') ?? '').trim() || null;
  if (intent === 'lookup') return 'lookup';
  if (!hasReaderSourceParams(params)) return null;
  if (intent === 'continue') return 'continue';
  return 'lookup';
}

/** Query params that clear every reader source field with `queryParamsHandling: 'merge'`. */
export function clearedReaderSourceQueryParams(): Record<string, null> {
  const cleared: Record<string, null> = {};
  for (const key of READER_SOURCE_QUERY_KEYS) cleared[key] = null;
  return cleared;
}
