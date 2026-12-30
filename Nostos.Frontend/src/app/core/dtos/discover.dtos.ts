export interface DiscoverPreferences {
  excludedCollectionIds: string[];
  dismissedCount: number;
}

export interface UpdateDiscoverPreferences {
  excludedCollectionIds?: string[];
}

/** A book the reader does not have, and why it is suggested. */
export interface DiscoverPick {
  key: string;
  title: string;
  author: string;
  isbn: string | null;
  publishedDate: string | null;
  lengthLabel: string | null;
  /** The reason, as a sentence that names the reader's own books or notes. */
  why: string;
  /** What to keep as "recommended by" when the book is saved. */
  recommendedBy: string;
  coverUrl: string | null;
  readingListEntryId: string | null;
  readingListTier: 'next' | 'someday' | null;
  ownedBookId: string | null;
  description?: string | null;
  /** On the lead book only: a sentence about it from one of the reader's books. */
  quote?: string | null;
  quoteFrom?: string | null;
}

export interface DiscoverSection {
  id: string;
  title: string;
  picks: DiscoverPick[];
}

/** A first visit reads the library within a time limit; ask again until it is done. */
export interface DiscoverProgress {
  booksRead: number;
  booksTotal: number;
  detailsPending: boolean;
}

export interface DiscoverCollectionOption {
  id: string;
  name: string;
  bookCount: number;
}

export interface DiscoverResponse {
  preferences: DiscoverPreferences;
  libraryBookCount: number;
  spotlight: DiscoverPick | null;
  sections: DiscoverSection[];
  collections: DiscoverCollectionOption[];
  progress: DiscoverProgress;
}

export interface DiscoverNote {
  noteId: string;
  bookId: string;
  bookTitle: string;
  kind: 'note' | 'highlight';
  text: string;
}

export interface DiscoverPassage {
  bookId: string;
  bookTitle: string;
  bookAuthor: string | null;
  text: string;
  location: string | null;
  /** The app path that opens the reader at the passage. */
  readerPath: string;
  /** A footnote or bibliography line: where the book is named, not something said about it. */
  isReference: boolean;
}

export interface DiscoverBook {
  book: DiscoverPick;
  pageCount: number | null;
  description: string | null;
  descriptionSource: string | null;
  descriptionUrl: string | null;
  catalogUrl: string | null;
  notes: DiscoverNote[];
  passages: DiscoverPassage[];
  sameAuthor: { bookId: string; title: string }[];
}

export interface DiscoverCopy {
  providerId: string;
  providerName: string;
  externalId: string;
  title: string;
  author: string | null;
  mediaKind: string;
  detail: string | null;
}

export interface DiscoverCopies {
  copies: DiscoverCopy[];
}
