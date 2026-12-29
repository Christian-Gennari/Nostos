/**
 * A book the user wants to read, owned or not yet. Not a library book: it
 * has no format, no file and no reading state.
 */
export interface ReadingListEntry {
  id: string;
  title: string;
  author: string | null;
  isbn: string | null;
  publishedDate: string | null;
  /** The user's own reason for wanting to read it. */
  why: string | null;
  /** Who or what recommended it, in the user's words. */
  recommendedBy: string | null;
  /** Slot on the ordered "Next up" shelf, lowest first; null means "Someday". */
  nextPosition: number | null;
  createdAt: string;
  /** A library book that looks like the same title, when there is one. */
  ownedBookId?: string | null;
  /** The owned library book's cover endpoint, when that book has a cover. */
  ownedCoverUrl?: string | null;
  /** Changes whenever the owned book's cover bytes change; build image URLs with `coverImageUrl`. */
  ownedCoverVersion?: string | null;
  /** Set only when the user explicitly linked a library book to the entry. */
  linkedBookId?: string | null;
  /** Close library matches for an unowned entry; an offer, never a silent link. */
  suggestedBooks?: ReadingListSuggestedBook[] | null;
  /** True when the owned library book's work is marked finished. */
  ownedBookFinished?: boolean;
}

/** A close library match offered on an unowned reading-list entry. */
export interface ReadingListSuggestedBook {
  id: string;
  title: string;
  author?: string | null;
  coverUrl?: string | null;
  coverVersion?: string | null;
}

export interface SaveReadingListEntry {
  title: string;
  author?: string | null;
  isbn?: string | null;
  publishedDate?: string | null;
  why?: string | null;
  recommendedBy?: string | null;
  /** Create only: put the new entry at the end of "Next up". */
  readNext?: boolean;
  /** Create only: link the new entry to this library book and fill missing fields from it. */
  bookId?: string | null;
}
