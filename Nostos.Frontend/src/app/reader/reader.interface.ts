// src/app/reader/reader.interface.ts
import { Signal } from '@angular/core';
import { ImportedNoteLocation, Note } from '../core/dtos/note.dtos';
import { HighlightColour } from './highlight-colours';
import { ReaderReadAloud } from './read-aloud/read-aloud.types';
import { PassageDraft, PassageMark } from './passage/passage-mark';

export interface TocItem {
  label: string;
  target: string | number; // CFI (epub), Page Number (pdf), or Timestamp (audio)
  children?: TocItem[];
}

export interface ReaderProgress {
  label: string; // "Page 5 of 200" or "05:12 / 14:00 or 12% of book"
  percentage: number; // 0 to 100 (for progress bars)
  /**
   * 0–100 through the current chapter; null when no chapter can be placed
   * (#1269). Presentation only: `percentage` stays book-relative and is what is
   * saved, synced and shown in the library.
   */
  chapterPercentage?: number | null;
  /** The chapter `chapterPercentage` measures, when it has a title. */
  chapterLabel?: string | null;
  tooltip?: string; // "1% ≈ 4 min" (The pop-up hint) (For ebook)
  pageNumber?: number; // Current page number (For PDF readers)
  pageCount?: number; // Total number of pages (For PDF readers)
  /** Printed/logical PDF PageLabels value, presentation only; never a navigation key. */
  pageLabel?: string | null;
}

export interface ReaderSourceTarget {
  type: 'pdf' | 'epub' | 'audio';
  pdfPage?: number;
  audioTime?: number;
  pdfPageLabel?: string | null;
  epubCfi?: string | null;
  epubResourceHref?: string | null;
  epubSpineIndex?: number | null;
  epubTextOffset?: number | null;
  excerpt?: string | null;
  /** Mark the sentence at the EPUB position once the reader has landed on it. */
  markSentence?: boolean;
}

/** A new reader anchor for re-pinning a stale highlight or passage (#1887). */
export interface RepinAnchor {
  cfiRange?: string;
  sourceAnchorKind: 'epub_cfi' | 'pdf_page' | 'audio_timestamp';
  sourceAnchorValue: string;
  passageEnd?: string;
  selectedText?: string;
}

export type ReaderSearchStatus = 'idle' | 'searching' | 'ready' | 'not-found';

export interface ReaderSearchState {
  status: ReaderSearchStatus;
  current: number;
  total: number;
}

export interface IReader {
  // Navigation
  next(): void;
  previous(): void;
  goTo(target: string | number): void;
  /** True for a right-to-left book: the left arrow turns forward (#1388). */
  isRtl?(): boolean;
  goToSource?(target: ReaderSourceTarget): void | Promise<void>;
  /** Opens an imported highlight by its text and its e-reader's position. */
  goToPassage?(location: ImportedNoteLocation): void | Promise<void>;
  /** The current selection as the new anchor of a stale highlight (#1887). */
  repinSelectionAnchor?(note: Note): RepinAnchor | null;
  /** The current page or playing time as the new anchor of a stale highlight. */
  repinPlaceAnchor?(note: Note): RepinAnchor | null;
  /** Redraw a saved highlight after its anchor was re-pinned. */
  refreshHighlight?(note: Note): void;

  // Data Extraction
  getCurrentLocation(): string | null; // For saving notes

  // View Controls
  zoomIn(): void;
  zoomOut(): void;

  // Search. The shell owns the UI; each text reader owns its format mechanics.
  /** True only when the mounted reader can accept a search query right now. */
  searchAvailable?: Signal<boolean>;
  searchState?: Signal<ReaderSearchState>;
  search?(query: string): void | Promise<void>;
  nextSearchResult?(): void | Promise<void>;
  previousSearchResult?(): void | Promise<void>;
  clearSearch?(): void;

  // Highlight Management
  removeHighlight(identifier: string): void;
  /** Redraws a saved highlight after its pen was changed from the note's edit UI. */
  recolourHighlight?(note: Note, colour: HighlightColour): void;
  /**
   * Saves the pending mark; `content` is optional note text for EPUB/PDF,
   * `colour` a pen chosen in the same gesture (default: the book's pen), and
   * `topics` the note's pill topics (issue #1448), written by the server.
   */
  commitHighlight(content?: string, colour?: HighlightColour, topics?: readonly string[]): void;
  discardHighlight(): void;

  // Passages (issue #1014): two marks, in either order, and what lies between.
  /** The selection on offer as one end of a passage. */
  passageMarkFromSelection?(): PassageMark | null;
  /** Where the reader is now (the page on screen, the playing time) as one end. */
  passageMarkHere?(): PassageMark | null;
  /** The passage between two marks of this reader, in book order. */
  buildPassage?(a: PassageMark, b: PassageMark): Promise<PassageDraft | null>;

  /** Present on a reader whose text can be read aloud. */
  readAloud?: ReaderReadAloud;

  // Reactive State
  toc: Signal<TocItem[]>;
  progress: Signal<ReaderProgress>;
  currentLocationTarget?: Signal<string | number | null>;

  // Lookup mode. The shell coordinates these so a lookup sends no progress write.
  /** Writes a debounced reading position now, before a jump into lookup mode. Returns true if a write was started. */
  flushPendingProgress?(): boolean;
  /** Drops a debounced reading position, so a lookup jump never writes it. */
  cancelPendingProgress?(): void;
  /** Saves the current place immediately (Read from here / Read again). */
  saveCurrentPlaceNow?(options?: { reopen?: boolean }): { location: string; percentage: number } | null;
  /** Returns to a saved place without writing a slightly different position over it. */
  returnToSavedPlace?(location: string): void | Promise<void>;
  /** The current reading percentage (0..100), for the lookup bar and state. */
  getCurrentProgressPercent?(): number;
  /** Whether a saved location is the place the reader currently displays. */
  matchesSavedLocation?(savedLocation: string): boolean;
}
