import { Passage } from '../../core/dtos/note.dtos';
import { readerSourceQueryParams, type ReaderSourceQueryParams } from '../../core/reader-link';
import { noteWikilinksToText } from '../pipes/note-format.pipe';

/**
 * The passage as markup for the viewer: its saved reading markup when there is
 * some (EPUB), otherwise its plain text set as paragraphs. The markup was
 * sanitised to reading tags when it was saved, and Angular sanitises it again
 * on binding.
 */
export function passageBodyHtml(passage: Pick<Passage, 'html' | 'text' | 'content'>): string {
  const body = passageTextHtml(passage);
  if (!body) return '';
  // The reader's note opens the first page and turns away with it, its topic
  // links read as the words they show in a card.
  const note = noteWikilinksToText(passage.content ?? '').trim();
  return note ? `<aside class="pv-note">${escapeHtml(note)}</aside>${body}` : body;
}

function passageTextHtml(passage: Pick<Passage, 'html' | 'text'>): string {
  const html = passage.html?.trim();
  if (html) return html;
  const text = passage.text?.trim();
  if (!text) return '';
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
    .join('');
}

/** Reader route query params that open the book at a passage's start. */
export function passageSourceParams(
  passage: Pick<Passage, 'anchorKind' | 'start'>,
): ReaderSourceQueryParams | null {
  const start = passage.start?.trim();
  if (!start) return null;
  switch (passage.anchorKind) {
    case 'epub_cfi':
      return readerSourceQueryParams({ sourceCfi: start }, 'lookup');
    case 'pdf_page': {
      const page = Number(start);
      return Number.isInteger(page) && page > 0
        ? readerSourceQueryParams({ sourcePage: page }, 'lookup')
        : null;
    }
    case 'audio_timestamp': {
      const time = Number(start);
      return Number.isFinite(time) && time >= 0
        ? readerSourceQueryParams({ sourceTime: time }, 'lookup')
        : null;
    }
    default:
      return null;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Text selected on a PDF page, as a quote: ligature glyphs (ﬁ, ﬂ, …) spelled
 * as their letters, line breaks and runs of space as one space. A line that
 * ends in a hyphen is joined to the next, without the hyphen.
 */
export function pdfSelectionText(raw: string): string {
  return raw
    .replace(/[\uFB00-\uFB04]/g, (ligature) => ligature.normalize('NFKC'))
    .replace(/\u00AD/g, '')
    .replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}
