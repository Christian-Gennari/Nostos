/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** How many `--cover-cloth-N` tokens styles.css declares. */
export const COVER_CLOTH_COUNT = 8;

/**
 * Which cloth (1-based) a generated cover is bound in. It depends on the title
 * alone, which every surface knows, so a book has one colour everywhere. The
 * Android app computes the same number (`coverClothIndex` in GeneratedCover.kt):
 * change the hash or the palette order in both, or a book changes colour
 * between the two.
 */
export function coverCloth(title: string): number {
  const key = title.trim().toLowerCase().replace(/\s+/g, ' ');
  // FNV-1a over UTF-16 code units, 32 bit.
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193) >>> 0;
  }
  return (hash % COVER_CLOTH_COUNT) + 1;
}

/**
 * A leading article, with something left after it. The title's language is not
 * known here, so this is one list for the languages books most often come in.
 * `coverMonogram` in GeneratedCover.kt has the same list.
 */
const LEADING_ARTICLE =
  /^[^\p{L}\p{N}]*(?:(?:the|a|an|den|det|de|en|ett|der|die|das|ein|eine|het|een|le|la|les|un|une|el|los|las|una|il|lo|gli)\s+|l['’]\s*)(?=.*[\p{L}\p{N}])/iu;

/**
 * The letter a thumbnail too small for a title shows: the first one after a
 * leading article, or half a shelf would read "T".
 */
export function coverMonogram(title: string): string {
  const filed = title.replace(LEADING_ARTICLE, '');
  const first = filed.match(/[\p{L}\p{N}]/u)?.[0] ?? title.trim().charAt(0);
  return first.toUpperCase();
}

/**
 * The title's size in percent of the cover's width: smaller for a long title,
 * and small enough that its longest word fits on one line.
 */
export function coverTitleSize(title: string): number {
  const text = title.trim();
  const base = text.length > 80 ? 8 : text.length > 45 ? 9.5 : 13;
  const longest = Math.max(1, ...text.split(/\s+/).map((word) => word.length));
  // 78% of the width is type area; a Newsreader letter averages 0.54em.
  return Math.round(Math.max(6, Math.min(base, 78 / (longest * 0.54))) * 10) / 10;
}
