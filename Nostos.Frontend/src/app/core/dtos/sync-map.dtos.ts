/**
 * Wire contracts for audiobook-to-EPUB dense sync maps
 * (`/api/books/{textBookId}/sync/{audioBookId}/*`).
 */

export type BookSyncStatusValue =
  | 'NotStarted'
  | 'Queued'
  | 'Processing'
  | 'Partial'
  | 'Ready'
  | 'Failed';

export interface BookSyncStatusDto {
  status: BookSyncStatusValue;
  stale: boolean;
  sttAvailable: boolean;
  completedChunks: number;
  totalChunks: number;
  cueCount: number;
  coverageRatio: number;
  etag: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAtUtc: string | null;
  completedAtUtc: string | null;
}

export interface PrepareBookSyncRequest {
  priorityAudioSeconds?: number | null;
  prioritySpineIndex?: number | null;
  force?: boolean;
}

export interface SyncMapCueDto {
  startMs: number;
  endMs: number;
  spineIndex: number;
  resourceHref: string;
  startOffset: number;
  endOffset: number;
  globalStartOffset: number;
  globalEndOffset: number;
  confidence: number;
  /** PDF read-along anchoring (zero-based physical page index). */
  pageIndex?: number | null;
  /** Normalized offset in the PDF page's text layer. */
  normalizedOffset?: number | null;
  /** Extracted sentence text used to re-anchor against local pdf.js page text. */
  anchorText?: string | null;
}

export interface SyncMapGapDto {
  startMs: number;
  endMs: number;
  reason: string;
}

export interface SyncMapDocumentDto {
  version: number;
  textBookId: string;
  audioBookId: string;
  textRevision: string;
  audioRevision: string;
  generatorVersion: string;
  isPartial: boolean;
  totalAudioSeconds: number;
  coverageRatio: number;
  cues: SyncMapCueDto[];
  gaps: SyncMapGapDto[];
}

export type SyncMapFetchResult =
  | { notModified: true }
  | { notModified: false; map: SyncMapDocumentDto; etag: string | null };
