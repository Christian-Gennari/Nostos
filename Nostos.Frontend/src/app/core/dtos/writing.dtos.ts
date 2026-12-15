export interface WritingDto {
  id: string;
  name: string;
  type: 'Folder' | 'Document';
  parentId?: string | null;
  updatedAt: string;
}

export interface WritingContentDto {
  id: string;
  name: string;
  content: string;
  updatedAt: string;
}

export interface CreateWritingDto {
  name: string;
  type: 'Folder' | 'Document';
  parentId?: string | null;
}

export interface UpdateWritingDto {
  name: string;
  content?: string;
  /**
   * The `updatedAt` this copy was loaded with (issue #1363). The server refuses
   * the save with 409 when the writing has changed since. Left out = no check.
   */
  baseUpdatedAt?: string;
}

export interface MoveWritingDto {
  newParentId?: string | null;
}

export interface AddWritingSourceDto {
  noteId: string;
}

export interface WritingSourceDto {
  id: string;
  bookId: string;
  bookTitle?: string | null;
  content: string;
  selectedText?: string | null;
  cfiRange?: string | null;
  createdAt: string;
  addedAt: string;
  sourceAnchorKind?: string;
  sourceAnchorValue?: string | null;
  anchorVerified?: boolean;
  anchorNeedsRepin?: boolean;
  /** A passage (issue #1014); `selectedText` is then only its opening. */
  kind?: 'note' | 'passage';
  passageTitle?: string | null;
  passageEnd?: string | null;
  passageWordCount?: number | null;
  /** The book's author, when known (issue #1038). */
  bookAuthor?: string | null;
}


/** How a writing is laid out when exported (issue #1164), as the server stores it. */
export interface WritingPageSetupDto {
  paper: 'a4' | 'letter';
  marginMm: number;
  font: string;
  lineSpacing: number;
  citationStyle: string;
}
