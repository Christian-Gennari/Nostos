// Define the valid types to match your backend Discriminator
export type BookType = 'physical' | 'ebook' | 'audiobook';

// --- NEW: Pagination Wrapper ---
export interface PaginatedResponse<T> {
  items: T[];
  totalCount: number;
  page: number;
  pageSize: number;
}

export interface LibraryStatusCountsDto {
  all: number;
  notStarted: number;
  reading: number;
  favorites: number;
  finished: number;
  unsorted: number;
  audiobooks?: number;
  ebooks?: number;
  pdfs?: number;
}

export interface BookChapter {
  title: string;
  startTime: number;
}

/** One track of a multi-track audiobook. `duration` is in seconds. */
export interface BookTrack {
  number: number;
  title: string;
  duration: number;
  bytes: number;
  contentType: string;
}

export interface EditionSummaryDto {
  id: string;
  type: 'ebook' | 'audiobook' | 'physical' | string;
  format?: string;
  progressPercent: number;
  finishedAt?: string | null;
  lastReadAt?: string | null;
  hasFile: boolean;
  fileName?: string | null;
  narrator?: string | null;
  duration?: string | null;
  edition?: string | null;
  /** The book's own title, so a sibling can be named rather than inferred. */
  title?: string;
  author?: string | null;
  /** Lets the book page's edition switcher tell two editions of one format apart. */
  publisher?: string | null;
  publishedDate?: string | null;
  /** This edition's own rating, an exception to the book's. 0 means none. */
  rating?: number;
  /** This edition's own review, an exception to the book's. Null means none. */
  personalReview?: string | null;
  /** The edition has a saved place (a paper page has no percentage without a page count). */
  hasPlace?: boolean;
  /** Appended (#1922). This edition's cover cache token; null when it has no cover. */
  coverVersion?: string | null;
}

export interface Book {
  id: string;
  title: string;
  subtitle: string | null;

  // Authorship
  author: string | null;
  editor: string | null;
  translator: string | null;
  narrator: string | null;

  description: string | null;

  // Polymorphic Fields
  type: BookType;
  edition: string | null;
  asin: string | null;
  duration: string | null;

  isbn: string | null;
  publisher: string | null;
  placeOfPublication: string | null;
  publishedDate: string | null;
  pageCount: number | null;
  language: string | null;
  categories: string | null;
  series: string | null;
  volumeNumber: string | null;
  createdAt: string;
  hasFile: boolean;
  fileName: string | null;
  coverUrl: string | null;
  /** Changes whenever the cover's bytes change; build image URLs with `coverImageUrl`. */
  coverVersion?: string | null;

  /**
   * Every collection this book belongs to. The sole source of truth — the
   * former singular `collectionId` is gone from responses, because a one-slot
   * field could not represent a book that sits in more than one collection.
   */
  collectionIds: string[];

  lastLocation: string | null;
  progressPercent: number;
  lastReadAt: string | null;
  /** The speed an audiobook plays at, saved with its position; null until one is chosen. */
  playbackRate?: number | null;

  // Metadata Fields. `rating`, `isFavorite` and `personalReview` are the BOOK's,
  // the same on every edition; the two below are this edition's own exceptions.
  rating: number;
  isFavorite: boolean;
  personalReview: string | null;
  /** This edition's own rating (the narration, for an audiobook). 0 means none. */
  editionRating?: number;
  /** This edition's own review, kept after grouping books that disagreed. Null means none. */
  editionReview?: string | null;
  finishedAt: string | null;

  workId?: string;
  editionCount?: number;
  otherEditions?: EditionSummaryDto[];

  chapters?: BookChapter[]; // <--- Add this

  /**
   * Where this book's file came from, when it was imported from an external
   * source rather than uploaded by hand. Absent otherwise.
   */
  source?: BookSource | null;

  /**
   * Life-cycle status: 0 = Ready, 1 = Downloading, 2 = Transcoding, 3 = Failed, 4 = UploadPending.
   */
  status?: number;
  statusMessage?: string | null;

  /**
   * The ordered tracks of a multi-track audiobook; absent for a single-file
   * book. Such a book has `hasFile` true and no `fileName`. Positions elsewhere
   * (lastLocation, chapters) stay in seconds across the whole book.
   */
  tracks?: BookTrack[] | null;

  /**
   * Appended (#1922). title, author, subtitle, description, categories, series
   * and volumeNumber above are the BOOK's values (shared by every edition).
   * These are this edition's own title, subtitle and blurb when they differ
   * from the book's (null means equal, or none). firstPublished is the book's.
   * editionCoverUrl is this edition's cover, like coverUrl.
   */
  editionDescription?: string | null;
  editionSubtitle?: string | null;
  editionTitle?: string | null;
  firstPublished?: string | null;
  editionCoverUrl?: string | null;

  /**
   * Append-only progress-jump safety net: the saved place before a large jump,
   * while it is unexpired (14 days). Null when there is nothing to offer.
   */
  preJumpLocation?: string | null;
  preJumpPercent?: number | null;
  preJumpRecordedAt?: string | null;
}

/**
 * Provenance of an imported book. `rightsStatement` carries the SOURCE's own
 * wording — it is quoted, not a claim by Nostos that the work is unrestricted
 * everywhere.
 */
export interface BookSource {
  providerId: string;
  providerDisplayName: string;
  externalId: string;
  sourceUrl: string | null;
  assetFormat: string | null;
  rightsStatement: string | null;
  acquiredAt: string;
}

// --- MANUAL WORK MEMBERSHIP (issue #143) ---
// The override for automatic multi-edition grouping. Only WorkId moves; every
// book-level value (file, progress, notes, rating, review, collections,
// metadata) belongs to the book and is untouched. Grouping combines the
// rating, favourite and review; a rating or review that differs stays on its
// edition.

/** Result of a link/unlink: where the book ended up, and the group's new size. */
export interface WorkMembershipDto {
  bookId: string;
  workId: string;
  editionCount: number;
  /** Set when a merge emptied a work and it was removed. */
  removedWorkId?: string | null;
}

/** A candidate row in the "link this book to…" picker. */
export interface LinkableBookDto {
  id: string;
  title: string;
  author: string | null;
  workId?: string | null;
  editionCount?: number;
  /** The book's own format, for a candidate that is a single edition. */
  type?: string;
  fileName?: string | null;
}

export interface CreateBookDto {
  type: BookType;
  title: string;
  subtitle: string | null;

  author: string | null;
  editor: string | null;
  translator: string | null;
  narrator: string | null;

  description: string | null;

  edition: string | null;
  asin: string | null;
  duration: string | null;

  isbn: string | null;
  publisher: string | null;
  placeOfPublication: string | null;
  publishedDate: string | null;
  pageCount: number | null;
  language: string | null;
  categories: string | null;
  series: string | null;
  volumeNumber: string | null;

  /**
   * Membership set — the authoritative shape.
   */
  collectionIds?: string[];

  /** Explicitly marks create as the first half of a local-file upload. */
  fileUploadExpected?: boolean;

  /**
   * A local file comes with this create, on either upload path. The server
   * then never matches an edition that already has its own file: the new
   * file becomes another edition of the same work.
   */
  fileAttached?: boolean;
  /** Adds the book as another edition of this one, whatever its title says. */
  editionOfBookId?: string;

  // Initial Metadata
  rating?: number;
  isFavorite?: boolean;
  personalReview?: string | null;
  finishedAt?: string | null;

  /** First publication from the Open Library work record, when present. */
  firstPublished?: string | null;
}

/**
 * What an ISBN lookup returns: metadata for an edition, and no book type.
 * A catalogue cannot know whether someone holds the paper book, an ebook or an
 * audiobook, so the format is the caller's to decide (Add Book takes it from
 * the attached file).
 */
export type BookLookupMetadata = Omit<CreateBookDto, 'type'>;

export interface UpdateBookDto {
  title?: string;
  subtitle?: string | null;

  author?: string | null;
  editor?: string | null;
  translator?: string | null;
  narrator?: string | null;

  description?: string | null;

  edition?: string | null;
  asin?: string | null;
  duration?: string | null;

  isbn?: string | null;
  publisher?: string | null;
  placeOfPublication?: string | null;
  publishedDate?: string | null;
  pageCount?: number | null;
  language?: string | null;
  categories?: string | null;
  series?: string | null;
  volumeNumber?: string | null;

  /**
   * Full replacement membership set. Sending `[]` clears every collection —
   * which the singular nullable `collectionId` could never express, so
   * "remove from collection" did nothing. Omit the field to leave membership
   * untouched (e.g. a rating-only update).
   */
  collectionIds?: string[];

  // Update Fields
  rating?: number;
  isFavorite?: boolean;
  personalReview?: string | null;
  /** This edition's own rating: 0 to 5, 0 clears it. */
  editionRating?: number;
  /** This edition's own review; an empty string clears it. */
  editionReview?: string | null;
  finishedAt?: string | null;
  isFinished?: boolean;
  /**
   * Appended (#1922). firstPublished writes the book's value; editionDescription
   * and editionSubtitle write this edition's own. Omitted leaves them; '' clears.
   */
  firstPublished?: string | null;
  editionDescription?: string | null;
  editionSubtitle?: string | null;
}

export interface UpdateProgressDto {
  location: string;
  percentage: number;
  /** An audiobook's chosen speed; left out, the saved one stays. */
  playbackRate?: number;
  /** True when a lookup landing asks the server to reopen the book's progress. */
  reopen?: boolean;
}
