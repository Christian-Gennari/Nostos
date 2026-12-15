import { formatAudioTime, parseAudioSeconds, type Note, type NoteSearchHit } from '../../core/dtos/note.dtos';
import { normalizeSearchText } from '../../core/search-text';
import type { TopicDto } from '../../core/services/topics.service';

import { isReferenceLine, splitTopics } from '../note-composer/topic-text';

export { isReferenceLine };

// A candidate reference: [[ then text with no [[, ]], | or line break, then ]].
// The same shape as TopicReferences on the server; a candidate is a reference
// only when its name passes isValidTopicName.
const REFERENCE = /\[\[((?:(?!\[\[|\]\])[^\r\n|])*)\]\]/g;

/**
 * `text` with each `[[Topic]]` reference replaced by `render(name)`. Anything
 * else (an unclosed `[[`, `[[]]`, `[[a|b]]`, a stray `]]`) stays as typed.
 */
export function replaceTopicReferences(text: string, render: (name: string) => string): string {
  return text.replace(REFERENCE, (match, raw: string) =>
    isValidTopicName(raw) ? render(raw.trim()) : match);
}

/**
 * A note's own words as the card shows them. Lines that hold only `[[Topic]]`
 * references are left out, because the card lists the topics as chips right
 * under the text; a reference inside a sentence stays, as a link.
 */
export function thoughtForDisplay(content: string | null | undefined): string {
  return splitTopics(content).words;
}

/**
 * Where in its book the note sits, in words a reader uses: a page, a time in
 * the recording. Only a verified location is shown, the same rule the card's
 * "Open in book" link follows; an EPUB location has no number worth showing.
 */
export function noteLocationLabel(
  note: Pick<NoteSearchHit, 'sourceAnchorKind' | 'sourceAnchorValue' | 'anchorVerified'> & {
    kind?: string;
    passageEnd?: string | null;
  },
): string | null {
  const value = note.sourceAnchorValue?.trim() ?? '';
  // A page typed by hand on a paper book is the reader's word and never opens
  // anything, so it shows without being verified (issue #1377).
  if (note.sourceAnchorKind?.toLowerCase() === 'physical_page') {
    return /^[1-9]\d*$/.test(value) ? `p. ${value}` : null;
  }
  if (!note.anchorVerified) return null;
  switch (note.sourceAnchorKind?.toLowerCase()) {
    case 'pdf_page': {
      if (!/^[1-9]\d*$/.test(value)) return null;
      // A passage spans pages: name the range, not just where it starts.
      const end = note.kind === 'passage' ? (note.passageEnd?.trim() ?? '') : '';
      return /^[1-9]\d*$/.test(end) && Number(end) > Number(value) ? `pp. ${value}–${end}` : `p. ${value}`;
    }
    case 'audio_timestamp': {
      const seconds = parseAudioSeconds(value);
      return seconds === null ? null : formatAudioTime(seconds);
    }
    default:
      return null;
  }
}

/** True when a name is already one of the note's topics, ignoring case and spaces. */
export function hasTopic(names: readonly string[], name: string): boolean {
  const wanted = name.trim().toLocaleLowerCase();
  return names.some((existing) => existing.trim().toLocaleLowerCase() === wanted);
}

/** A topic with its name folded once for matching (see {@link normalizeSearchText}). */
export interface TopicChoice {
  topic: TopicDto;
  key: string;
}

/** Fold every name once, most used first, so a keystroke only filters. */
export function topicChoices(topics: readonly TopicDto[]): TopicChoice[] {
  return topics
    .map((topic) => ({ topic, key: normalizeSearchText(topic.name.trim()) }))
    .sort((a, b) => b.topic.usageCount - a.topic.usageCount || a.key.localeCompare(b.key));
}

/**
 * The topics a picker offers for `query`: an exact match first, then names
 * that start with it, then names that contain it, accents ignored; most used
 * first within each. Names the note already has are left out.
 */
export function rankTopicChoices(
  choices: readonly TopicChoice[],
  query: string,
  exclude: readonly string[],
  limit = 8,
): TopicDto[] {
  const q = normalizeSearchText(query.trim());
  const excluded = new Set(exclude.map((name) => normalizeSearchText(name.trim())));
  const groups: TopicDto[][] = [[], [], []];
  for (const { topic, key } of choices) {
    if (excluded.has(key)) continue;
    const rank = !q || key.startsWith(q) ? (key === q ? 0 : 1) : key.includes(q) ? 2 : -1;
    if (rank >= 0 && groups[rank].length < limit) groups[rank].push(topic);
  }
  return groups.flat().slice(0, limit);
}

/**
 * Whether a name can stand inside `[[ ]]` and be read back as itself: the
 * server's rule (TopicReferences.IsValidName), so the picker never offers a
 * name the server refuses.
 */
export function isValidTopicName(name: string): boolean {
  const topic = name.trim();
  return topic.length > 0 && topic.length <= 200
    && !topic.includes('[[') && !topic.includes(']]')
    && !topic.endsWith(']') && !topic.startsWith('[')
    && !topic.includes('|') && !/[\r\n]/.test(topic);
}

/**
 * The name typed in a picker when it would create a new topic: a valid name
 * that is not already a topic.
 */
export function newTopicName(topics: readonly TopicDto[], query: string): string | null {
  const name = query.trim().replace(/\s+/g, ' ');
  if (!isValidTopicName(name)) return null;
  return topics.some((topic) => topic.name.toLocaleLowerCase() === name.toLocaleLowerCase()) ? null : name;
}

/** Topics by trimmed, lower-cased name: what chips and inline links resolve against. */
export function topicLookup(topics: readonly TopicDto[]): ReadonlyMap<string, TopicDto> {
  return new Map(topics.map((topic) => [topic.name.trim().toLocaleLowerCase(), topic]));
}

/**
 * The address of the inline `[[Topic]]` link a plain left click landed on, so
 * the app can open it without a page load; null for a modified click (new tab)
 * or a click anywhere else.
 */
export function inlineTopicHref(event: MouseEvent): string | null {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a.topic-tag');
  return link?.getAttribute('href') ?? null;
}

/**
 * A book's note (the reader's list, a Studio source) in the shape the note item
 * shows, with the topics it carries. Those lists do not carry topics, so the
 * caller supplies them; none shows none.
 */
export function noteAsItem(note: Note, topicNames: readonly string[] = []): NoteSearchHit {
  return {
    id: note.id,
    bookId: note.bookId,
    bookTitle: note.bookTitle ?? null,
    bookAuthor: note.bookAuthor ?? null,
    content: note.content ?? '',
    selectedText: note.selectedText ?? null,
    snippet: null,
    topicNames: [...topicNames],
    createdAt: note.createdAt,
    cfiRange: note.cfiRange ?? null,
    sourceAnchorKind: note.sourceAnchorKind,
    sourceAnchorValue: note.sourceAnchorValue,
    anchorVerified: note.anchorVerified,
    anchorNeedsRepin: note.anchorNeedsRepin,
    captureSource: note.captureSource,
    processingMode: note.processingMode,
    hasRawContent: !!note.rawContent,
    kind: note.kind,
    passageTitle: note.passageTitle,
    passageEnd: note.passageEnd,
    passageWordCount: note.passageWordCount,
    ...(note.highlightColour !== undefined ? { highlightColour: note.highlightColour } : {}),
  };
}
