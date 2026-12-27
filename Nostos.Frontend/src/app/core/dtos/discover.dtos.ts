export type DiscoverMood = 'all' | 'short' | 'atmospheric' | 'essays' | 'audio';

export interface DiscoverPreferences {
  useLibrary: boolean;
  useNotes: boolean;
  includeShelves: boolean;
  instantOnly: boolean;
  includeAudio: boolean;
  excludedCollectionIds: string[];
  dismissedCount: number;
}

export interface UpdateDiscoverPreferences {
  useLibrary?: boolean;
  useNotes?: boolean;
  includeShelves?: boolean;
  instantOnly?: boolean;
  includeAudio?: boolean;
  excludedCollectionIds?: string[];
}

export interface DiscoverPick {
  key: string;
  title: string;
  author: string;
  isbn: string | null;
  publishedDate: string | null;
  lengthLabel: string | null;
  formatLabel: string;
  mediaKind: 'ebook' | 'audiobook' | 'book' | string;
  sourceLabel: string;
  why: string;
  signal: string;
  recommendedBy: string;
  isInstantDownload: boolean;
  providerId: string | null;
  externalId: string | null;
  coverUrl: string | null;
  readingListEntryId: string | null;
  readingListTier: 'next' | 'someday' | null;
  ownedBookId: string | null;
}

export interface DiscoverShelfPick {
  kind: 'reading-list' | 'library' | string;
  title: string;
  author: string | null;
  why: string;
  originLabel: string;
  readingListEntryId: string | null;
  bookId: string | null;
  coverUrl: string | null;
  coverVersion: string | null;
  format: 'ebook' | 'audiobook' | 'pdf' | 'physical' | null;
}

export interface DiscoverCollectionOption {
  id: string;
  name: string;
  bookCount: number;
}

export interface DiscoverResponse {
  preferences: DiscoverPreferences;
  mood: DiscoverMood;
  libraryBookCount: number;
  usingLibrarySignals: boolean;
  spotlight: DiscoverPick | null;
  table: DiscoverPick[];
  waitingOnShelves: DiscoverShelfPick[];
  collections: DiscoverCollectionOption[];
}
