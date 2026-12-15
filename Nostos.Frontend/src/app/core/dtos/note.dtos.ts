// Nostos.Frontend/src/app/dtos/note.dtos.ts
import { formatAudioTime } from '../format';

/** Re-exported: the one audio-time format lives in core/format.ts. */
export { formatAudioTime };

export interface Note {
  id: string;
  bookId: string;
  content: string;
  cfiRange?: string;
  selectedText?: string;
  createdAt: string;
  bookTitle?: string;
  rawContent?: string | null;
  captureSource?: string;
  processingMode?: string;
  sourceAnchorKind?: string;
  sourceAnchorValue?: string | null;
  anchorVerified?: boolean;
  /**
   * The highlighter pen, by name (amber | sage | blue | rose). Absent or null
   * when none was recorded; `noteHighlightColour` resolves what to draw.
   */
  highlightColour?: string | null;
  /** `note` or `passage` (issue #1014); absent on older payloads, meaning note. */
  kind?: NoteKind;
  /** A passage's title. */
  passageTitle?: string | null;
  /** Where a passage ends, in the same terms as its start anchor. */
  passageEnd?: string | null;
  /** A passage's length in words; for a passage `selectedText` is only its opening. */
  passageWordCount?: number | null;
  /** The book's author, when known (issue #1038). */
  bookAuthor?: string | null;
  /**
   * The note's version (issue #1404): when it was last written. Sent back as
   * `baseUpdatedAt` so a save from an older copy is refused with 409.
   */
  updatedAt?: string;
  /**
   * A reader anchor that lost its verified place after the book's file was
   * replaced (issue #1887). The reader offers to pin it again.
   */
  anchorNeedsRepin?: boolean;
}

export type NoteKind = 'note' | 'passage';

/** The fields that make a note a passage, shared by every note shape. */
export interface PassageFields {
  kind?: NoteKind | string;
  passageTitle?: string | null;
  passageEnd?: string | null;
  passageWordCount?: number | null;
}

/**
 * A passage in full, for the passage viewer (issue #1014). Start and end are
 * in the terms `anchorKind` names: CFIs, page numbers or seconds.
 */
export interface Passage {
  id: string;
  bookId: string;
  bookTitle: string | null;
  title: string;
  anchorKind: 'epub_cfi' | 'pdf_page' | 'audio_timestamp' | string;
  start: string;
  end: string;
  html: string | null;
  text: string | null;
  wordCount: number;
  content: string;
  highlightColour: string | null;
  createdAt: string;
  /** The book's author, when known (issue #1038). */
  bookAuthor?: string | null;
}

/** Whether a note is a passage: a stretch of the book saved to be read again. */
export function isPassage(note: PassageFields | null | undefined): boolean {
  return note?.kind === 'passage';
}

/** Minutes a passage takes to read, at an unhurried 250 words a minute. */
export function passageReadingMinutes(words: number): number {
  return Math.max(1, Math.round(words / 250));
}

/** "6,800 words · 27 min", or the page range of a PDF passage, or a clip's length. */
export function passageSizeLabel(
  note: PassageFields & {
    sourceAnchorKind?: string;
    sourceAnchorValue?: string | null;
    anchorVerified?: boolean;
  },
): string {
  const kind = note.sourceAnchorKind?.toLowerCase();
  if (note.anchorVerified === false && (kind === 'pdf_page' || kind === 'audio_timestamp')) {
    return 'Needs re-pin';
  }
  if (kind === 'pdf_page') {
    const first = Number(note.sourceAnchorValue);
    const last = Number(note.passageEnd);
    if (Number.isInteger(first) && Number.isInteger(last)) {
      return first === last ? `Page ${first}` : `Pages ${first}–${last}`;
    }
  }
  if (kind === 'audio_timestamp') {
    const from = Number(note.sourceAnchorValue);
    const to = Number(note.passageEnd);
    if (Number.isFinite(from) && Number.isFinite(to) && to > from) {
      return `${formatAudioTime(from)}–${formatAudioTime(to)} · ${formatAudioTime(to - from)}`;
    }
  }
  const words = note.passageWordCount ?? 0;
  if (words <= 0) return 'Passage';
  return `${words.toLocaleString('en-US')} words · ${passageReadingMinutes(words)} min`;
}

/**
 * Whether a highlight carries a note of its own, beyond the passage it marks.
 * A plain highlight is saved with empty content.
 */
export function noteHasText(note: Pick<Note, 'content'>): boolean {
  return !!note.content?.trim();
}

/**
 * Resolve the location the active reader can consume for a saved note.
 *
 * cfiRange remains first because it is the established reader-navigation
 * contract used by manual notes/highlights. Assistant captures also persist a
 * typed source anchor; using it as a fallback makes older PDF captures (which
 * stored pdf_page but no cfiRange) navigable without migrating note rows.
 */
export function noteNavigationTarget(note: Note): string | number | null {
  const legacy = note.cfiRange?.trim();
  if (legacy) return legacy;

  if (!note.anchorVerified || !note.sourceAnchorValue) return null;

  const value = note.sourceAnchorValue.trim();
  if (!value) return null;

  switch (note.sourceAnchorKind?.toLowerCase()) {
    case 'epub_cfi':
      return value;
    case 'pdf_page': {
      const page = Number(value);
      return Number.isInteger(page) && page > 0 ? page : null;
    }
    case 'audio_timestamp':
      // Assistant audio captures store the time only in the typed anchor.
      return parseAudioSeconds(value) === null ? null : value;
    default:
      return null;
  }
}

/**
 * True when a highlight, note or passage lost the place it was verified at
 * (issue #1887), usually after the book's file was replaced. Imported and
 * paper-book anchors are not reader anchors and never wait here.
 */
export function noteNeedsRepin(note: {
  anchorVerified?: boolean;
  sourceAnchorKind?: string;
  anchorNeedsRepin?: boolean;
}): boolean {
  if (note.anchorNeedsRepin === true) return true;
  const kind = note.sourceAnchorKind?.toLowerCase();
  return (
    note.anchorVerified === false &&
    (kind === 'epub_cfi' || kind === 'pdf_page' || kind === 'audio_timestamp')
  );
}

export function parseAudioSeconds(value: string | null | undefined): number | null {
  const text = value?.trim() ?? '';
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const seconds = Number(text);
  return Number.isFinite(seconds) ? seconds : null;
}

/**
 * The playback time an audiobook note was taken at, in seconds across the
 * whole book, or null when it has none. Only meaningful for a note in an
 * audiobook: a PDF note's `cfiRange` can be a bare number too, so the caller
 * decides the format.
 */
export function noteAudioSeconds(note: Note): number | null {
  if (note.anchorVerified && note.sourceAnchorKind?.toLowerCase() === 'audio_timestamp') {
    const anchored = parseAudioSeconds(note.sourceAnchorValue);
    if (anchored !== null) return anchored;
  }
  return parseAudioSeconds(note.cfiRange);
}

/**
 * Where an imported highlight sits, in the terms its e-reader recorded. These
 * are never verified reader locations, so they stay out of
 * `noteNavigationTarget`: each needs the open reader to interpret it.
 */
export interface ImportedNoteLocation {
  /** The highlighted text, which a text reader can look up in the book. */
  text: string | null;
  /** Spine item of a KOReader position, to settle a passage that repeats. */
  spineIndex: number | null;
  /** Where a KOReader highlight or page bookmark starts in a reflowable book. */
  xpointer: string | null;
  /** KOReader's page: the real page of a PDF. */
  page: number | null;
}

export function importedNoteLocation(note: {
  selectedText?: string | null;
  sourceAnchorKind?: string;
  sourceAnchorValue?: string | null;
}): ImportedNoteLocation | null {
  const text = note.selectedText?.trim() || null;
  const kind = note.sourceAnchorKind?.toLowerCase();
  const value = note.sourceAnchorValue?.trim() ?? '';

  let spineIndex: number | null = null;
  let xpointer: string | null = null;
  let page: number | null = null;
  if (kind === 'koreader_xpointer') {
    // Stored as `start|end`. crengine numbers a book's spine items as
    // DocFragment[1..n].
    xpointer = value.split('|')[0] || null;
    const fragment = /\/DocFragment\[(\d+)\]/.exec(xpointer ?? '');
    if (fragment) spineIndex = Number(fragment[1]) - 1;
  } else if (kind === 'koreader_page' && /^\d+$/.test(value) && Number(value) > 0) {
    page = Number(value);
  }

  return text || xpointer || page !== null ? { text, spineIndex, xpointer, page } : null;
}

/** True for a note whose anchor is another reading app's own position. */
export function isImportedAnchor(kind: string | undefined): boolean {
  return /^(koreader|kobo|kindle|readwise|applebooks)_/i.test(kind ?? '');
}

/**
 * True for a quote Ask Nostos or a connected app (MCP, `mcp`) saved: words
 * from the book, which a reader may look up and draw (issues #1338, #1467). Nothing else has this shape. A highlight made
 * in a reader has a location, a typed note has no quote, a photographed page is
 * `photo`. `FoundNoteLocation` on the server holds the same rule.
 */
export function isAskNostosQuote(note: Note): boolean {
  return (
    (note.kind ?? 'note') === 'note' &&
    ['text', 'mcp'].includes(note.captureSource ?? 'text') &&
    !!note.selectedText?.trim() &&
    ['unknown', 'epub_cfi', 'pdf_page'].includes(note.sourceAnchorKind ?? 'unknown')
  );
}

/**
 * The page an Ask Nostos quote in a PDF belongs on, when it still has nothing
 * to draw there: a known page, and either no location or one with no rects.
 */
export function pdfQuotePageToLocate(note: Note): number | null {
  if (noteNeedsRepin(note)) return null;
  if (!isAskNostosQuote(note) || note.sourceAnchorKind !== 'pdf_page') return null;
  const page = Number(note.sourceAnchorValue);
  if (!Number.isInteger(page) || page < 1) return null;

  const stored = note.cfiRange?.trim();
  if (!stored) return page;
  try {
    const location = JSON.parse(stored) as { pageNumber?: unknown; rects?: unknown };
    const blank = location.pageNumber === page && Array.isArray(location.rects) && location.rects.length === 0;
    return blank ? page : null;
  } catch {
    return null;
  }
}

export interface CreateNoteDto {
  content: string;
  cfiRange?: string;
  selectedText?: string;
  /** The pen a highlight is made with, by name. */
  highlightColour?: string;
  /** Typed source anchor; omitted leaves the server default (`unknown`). */
  sourceAnchorKind?: string;
  sourceAnchorValue?: string;
  anchorVerified?: boolean;
  /** Where the words came from ("photo" for a photographed page); the server default is `text`. */
  captureSource?: string;
  /** A passage (issue #1014): start in the anchor, end here, text in selectedText. */
  kind?: NoteKind;
  passageTitle?: string;
  passageEnd?: string;
  passageHtml?: string;
  /** Pill topics (issue #1446): the server writes each as a `[[Name]]` line. */
  topics?: string[];
}

export interface UpdateNoteDto {
  content: string;
  selectedText?: string; // <--- ADDED
  /** Omitted leaves the stored pen as it is. */
  highlightColour?: string;
  /** A passage's title; omitted leaves it as it is. */
  passageTitle?: string;
  /**
   * The note's pill topics (issue #1446). With them, `content` is the words
   * only and a pill topic left out is removed; omitted sends the whole text.
   */
  topics?: string[];
  /**
   * The `updatedAt` this copy was loaded with (issue #1404). The server refuses
   * the save with 409 when the note has changed since. Left out = no check.
   */
  baseUpdatedAt?: string;
}

/** A new place for a stale highlight or passage (issue #1887). */
export interface RepinNoteDto {
  sourceAnchorKind: 'epub_cfi' | 'pdf_page' | 'audio_timestamp' | string;
  sourceAnchorValue: string;
  cfiRange?: string;
  passageEnd?: string;
  selectedText?: string;
}

/**
 * A note found by searching note text, or listed in the unlinked-note review
 * queue (issues #158, #256). `snippet` is the fragment around the match, so a row
 * can show why it matched without the whole note body travelling to the index.
 */
export interface NoteSearchHit {
  id: string;
  bookId: string;
  bookTitle: string | null;
  content: string;
  selectedText: string | null;
  snippet: string | null;
  topicNames: string[];
  createdAt: string;
  cfiRange?: string | null;
  sourceAnchorKind?: string;
  sourceAnchorValue?: string | null;
  anchorVerified?: boolean;
  captureSource?: string;
  processingMode?: string;
  hasRawContent?: boolean;
  kind?: NoteKind;
  passageTitle?: string | null;
  passageEnd?: string | null;
  passageWordCount?: number | null;
  /** The book's author, when known (issue #1038). */
  bookAuthor?: string | null;
  /** The highlighter pen, by name; absent on older payloads. */
  highlightColour?: string | null;
  /** The format of the edition the note was made in; null when its book is gone. */
  bookFormat?: 'audiobook' | 'pdf' | 'ebook' | 'physical' | string | null;
  /** How many editions the note's book has; the card names the format only above one. */
  editionCount?: number;
  /** The note's book (work), which the Brain's Book filter keys on. */
  workId?: string | null;
  /** The note's version (issue #1404); see `Note.updatedAt`. */
  updatedAt?: string;
  /** The anchor lost its place after a file replace (issue #1887). */
  anchorNeedsRepin?: boolean;
  /** Up to one sentence before the highlight from indexed book text (issue #1890). */
  contextBefore?: string | null;
  /** Up to one sentence after the highlight from indexed book text (issue #1890). */
  contextAfter?: string | null;
}

export interface NoteRawTranscript {
  id: string;
  rawContent: string | null;
  content: string;
  processingMode: string;
}

/**
 * One bounded page of the unlinked-note review queue (issue #256).
 *
 * `totalCount` is the point of the envelope: review mode walks the whole set, and
 * a bare page of 50 would otherwise read as "the unlinked notes".
 */
export interface NoteSearchPage {
  items: NoteSearchHit[];
  totalCount: number;
  offset: number;
  limit: number;
}

/** How many notes each of the Brain's fixed places holds. */
export interface NoteSummary {
  total: number;
  passages: number;
  unsorted: number;
}

/** A book with notes in one place of the Brain, for its Book filter. */
export interface NoteBookFacet {
  bookId: string;
  bookTitle: string;
  bookAuthor: string | null;
  noteCount: number;
  /** What the Book filter keys on: one entry per book, however many editions. */
  workId?: string | null;
}

/** The order a list of notes is shown in. */
export type NoteOrder = 'newest' | 'oldest' | 'book';

/** The notes a topic link or unlink changed, and every listed note as it now is. */
export interface TopicLinkResult {
  changedNoteIds: string[];
  notes: NoteSearchHit[];
}
