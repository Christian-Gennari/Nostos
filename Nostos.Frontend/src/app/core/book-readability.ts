/**
 * Copyright (C) 2026 Christian Gennari
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** The fields that decide whether the in-app reader can open a book's file. */
export interface BookReadabilityShape {
  type?: string | null;
  fileName?: string | null;
  hasFile?: boolean | null;
}

/**
 * TXT and MOBI files are accepted and kept for download, but the reader
 * cannot open them, so a book's page says so instead of offering "Read book".
 */
export function isDownloadOnlyBook(book: BookReadabilityShape | null | undefined): boolean {
  if (!book || book.type?.toLowerCase() === 'audiobook') return false;
  const extension = book.fileName?.split('.').pop()?.trim().toLowerCase();
  return extension === 'txt' || extension === 'mobi' || extension === 'azw3';
}

/**
 * The one rule for whether Book Detail and Home offer the reader: the edition
 * has a file and that file is one the reader can open. A paper book, a
 * metadata-only edition and a download-only file all stay on the book page.
 */
export function canOpenReader(book: BookReadabilityShape | null | undefined): boolean {
  if (!book?.hasFile) return false;
  const type = book.type?.toLowerCase();
  if (type === 'audiobook') return true;
  return !isDownloadOnlyBook(book);
}
