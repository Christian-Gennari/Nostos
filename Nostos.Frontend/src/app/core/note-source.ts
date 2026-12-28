import {
  importedNoteLocation,
  isImportedAnchor,
  noteNeedsRepin,
  type Note,
  type NoteSearchHit,
} from './dtos/note.dtos';
import type { NoteContextDto } from './services/topics.service';
import { readerSourceQueryParams, type ReaderSourceQueryParams } from './reader-link';

/** The note shapes whose source location can be opened. */
export type NoteSourceNote = NoteSearchHit | NoteContextDto | Note;

/** The reader query params that open a note's source passage. */
export type NoteSourceParams = ReaderSourceQueryParams;

/** Where in its book a note points, or null when it has no usable location. */
export function noteSourceParams(note: NoteSourceNote): NoteSourceParams | null {
  if (noteNeedsRepin(note)) return null;
  const anchor = note.anchorVerified ? note.sourceAnchorValue?.trim() : null;
  const kind = note.sourceAnchorKind?.toLowerCase();
  // A quote's anchor may be only the page the reader was on; its own location
  // is the passage.
  const cfi = note.cfiRange?.trim();
  if (cfi?.startsWith('epubcfi(')) return readerSourceQueryParams({ sourceCfi: cfi }, 'lookup');
  if (kind === 'pdf_page' && anchor) {
    const page = Number(anchor);
    if (Number.isInteger(page) && page > 0) {
      return readerSourceQueryParams({ sourcePage: page }, 'lookup');
    }
  }
  if (kind === 'epub_cfi' && anchor) return readerSourceQueryParams({ sourceCfi: anchor }, 'lookup');
  if (kind === 'audio_timestamp' && anchor) {
    const sourceTime = Number(anchor);
    if (Number.isFinite(sourceTime) && sourceTime >= 0) {
      return readerSourceQueryParams({ sourceTime }, 'lookup');
    }
  }

  // An imported highlight has no location until the reader has found it in
  // the book, so the link names the note and the reader looks it up.
  if (isImportedAnchor(note.sourceAnchorKind) && importedNoteLocation(note)) {
    return readerSourceQueryParams(
      { sourceNote: 'noteId' in note ? note.noteId : note.id },
      'lookup',
    );
  }
  return null;
}

/** Where a note's "open" link goes: its place in the reader, or the book's page. */
export interface NoteSourceLink {
  commands: Array<string | number>;
  queryParams: NoteSourceParams | null;
  label: 'Return to passage' | 'Open book';
}

export function noteSourceLink(note: NoteSourceNote): NoteSourceLink {
  const queryParams = noteSourceParams(note);
  return {
    commands: [queryParams ? '/read' : '/library', note.bookId],
    queryParams,
    label: queryParams ? 'Return to passage' : 'Open book',
  };
}
