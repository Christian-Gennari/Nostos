# Backend — Data Models

## Overview

The backend uses Entity Framework Core 10 with SQLite. All models live in `Nostos.Backend.Data.Models`. The `NostosDbContext` configures relationships, discriminators, and indexes.

## Entity Relationship Diagram

```
┌──────────────┐     ┌──────────────────┐     ┌──────────────┐
│  Collection   │────<│     BookModel      │────<│   NoteModel   │
│              │  M:M │  (TPH inheritance) │  1:M │              │
└──────────────┘     └──────────────────┘     └──────┬───────┘
      │ self-ref                                       │ M:M
      │ ParentId                                       │
      ↓                                          ┌─────┴──────┐
┌──────────────┐                                │NoteTopicModel  │
│  Collection   │                                └─────┬──────┘
│  (children)   │                                       │ M:M
└──────────────┘                                 ┌─────┴──────┐
                                                  │TopicModel   │
┌──────────────┐                                 └────────────┘
│ WritingModel  │ self-referencing
│  (tree)       │ ParentId → WritingModel
└──────────────┘
```

## BookModel (Abstract Base — TPH Inheritance)

Table-per-hierarchy (TPH) with discriminator column `BookType`.

| Property       | Type              | Description                            |
| -------------- | ----------------- | -------------------------------------- |
| `Id`           | `Guid`            | Primary key (auto-generated)           |
| `Title`        | `string`          | **Required**                           |
| `Author`       | `string?`         | Author name(s)                         |
| `Metadata`     | `BookMetadata`    | Owned type — detailed metadata         |
| `Progress`     | `ReadingProgress` | Owned type — reading state             |
| `FileDetails`  | `FileInfoDetails` | Owned type — file references           |
| `CreatedAt`    | `DateTime`        | UTC creation timestamp                 |
| `BookCollections` | `ICollection<BookCollectionModel>` | Membership in any number of collections |

### Discriminator Values

| Subclass            | `BookType`    | Extra Fields                   |
| ------------------- | ------------- | ------------------------------ |
| `PhysicalBookModel` | `"physical"`  | `Isbn`, `PageCount`            |
| `EBookModel`        | `"ebook"`     | `Isbn`, `PageCount`            |
| `AudioBookModel`    | `"audiobook"` | `Asin`, `Duration`, `Narrator` |

**A physical book has no file.** `FileInfoDetails.HasFile` must be false for a
`PhysicalBookModel`: it is a metadata-only record, and uploads to one are refused
(#332). The rule is enforced at save time in `NostosDbContext`, so any code path
that would create the shape fails instead of writing a row that shows paper
controls beside a working Read button. Only the ebook and audiobook models carry
a file. A physical book is a claim the reader makes about a copy they own; it is
never the default for a book that arrived with a file (see `BookLookupService`,
which leaves the format empty, and Add Book, which takes it from the file).

Rows created before #332 could still hold both; `ConvertLegacyPhysicalBooksWithFiles`
converts them by the file's extension (`LegacyPhysicalFileBook`, shared with the
portable import), moving `PhysicalBookModel_Isbn` / `PhysicalBookModel_PageCount`
into the ebook columns and leaving a row alone when its saved position is the
paper reader's `{"page":N}`. See
`docs/runbooks/legacy-physical-books-with-files.md`.

### BookMetadata (Owned)

| Property             | Type      | Description                  |
| -------------------- | --------- | ---------------------------- |
| `Subtitle`           | `string?` | Book subtitle                |
| `Description`        | `string?` | Synopsis/description         |
| `Editor`             | `string?` | Editor name                  |
| `Translator`         | `string?` | Translator name              |
| `Publisher`          | `string?` | Publisher                    |
| `PlaceOfPublication` | `string?` | City of publication          |
| `PublishedDate`      | `string?` | Publication date (free-form) |
| `Language`           | `string?` | Language code                |
| `Categories`         | `string?` | Comma-separated categories   |
| `Edition`            | `string?` | Edition info                 |
| `Series`             | `string?` | Series name                  |
| `VolumeNumber`       | `string?` | Volume within series         |

### ReadingProgress (Owned)

| Property          | Type        | Description                    |
| ----------------- | ----------- | ------------------------------ |
| `LastLocation`    | `string?`   | Epub CFI or page reference     |
| `ProgressPercent` | `int`       | 0–100                          |
| `Rating`          | `int`       | This edition's own rating, an exception to the book's (`WorkModel.Rating`); 0 = none |
| `PersonalReview`  | `string?`   | This edition's own review, an exception to the book's; null = none |
| `LastReadAt`      | `DateTime?` | Last reading session timestamp |
| `FinishedAt`      | `DateTime?` | Completion timestamp           |

### FileInfoDetails (Owned)

| Property        | Type      | Description                         |
| --------------- | --------- | ----------------------------------- |
| `HasFile`       | `bool`    | Whether a file is uploaded          |
| `FileName`      | `string?` | Stored filename (e.g., `book.epub`) |
| `CoverFileName` | `string?` | Cover filename (e.g., `cover.jpg`)  |
| `ChaptersJson`  | `string?` | JSON array of chapters (audio)      |
| `LocationsJson` | `string?` | Cached epub locations for progress  |

## CollectionModel

Hierarchical folders for organizing books. Self-referencing parent-child.

| Property   | Type                           | Description                     |
| ---------- | ------------------------------ | ------------------------------- |
| `Id`       | `Guid`                         | Primary key                     |
| `Name`     | `string`                       | Collection name                 |
| `ParentId` | `Guid?`                        | Parent collection (null = root) |
| `Parent`   | `CollectionModel?`             | Navigation property             |
| `Children` | `ICollection<CollectionModel>` | Child collections               |

**Index:** `ParentId`

## NoteModel

User annotations with wiki-link topic support.

| Property       | Type                            | Description                                           |
| -------------- | ------------------------------- | ----------------------------------------------------- |
| `Id`           | `Guid`                          | Primary key                                           |
| `Content`      | `string`                        | **Required** — Note text (may contain `[[topics]]`)   |
| `CfiRange`     | `string?`                       | Epub CFI range (for highlight positioning)            |
| `SelectedText` | `string?`                       | Highlighted text from the book                        |
| `HighlightColour` | `string?`                     | Highlighter pen by name (`amber`, `sage`, `blue`, `rose`); `null` = none recorded, drawn amber |
| `CreatedAt`    | `DateTime`                      | UTC creation timestamp                                |
| `BookId`       | `Guid`                          | FK to Book                                            |
| `Book`         | `BookModel?`                    | Navigation property                                   |
| `NoteTopics`   | `ICollection<NoteTopicModel>`   | Linked topics                                         |

**Index:** `BookId`

## TopicModel

Auto-created from `[[brackets]]` in notes.

| Property         | Type                          | Description                                  |
| ---------------- | ----------------------------- | -------------------------------------------- |
| `Id`             | `Guid`                        | Primary key                                  |
| `Topic`          | `string`                      | Topic name as the reader wrote it            |
| `NormalizedName` | `string`                      | Name folded to its identity key; unique      |
| `Description`    | `string?`                     | The reader's own words (max 4000 characters) |
| `KindId`         | `Guid?`                       | Optional kind; null when the topic is untyped |
| `KindSource`     | `string?`                     | Who set the kind (`reader`, `assistant`, `connected-app`); null exactly when `KindId` is null |
| `NoteTopics`     | `ICollection<NoteTopicModel>` | Linked notes                                 |

**Indexes:** `NormalizedName` (unique, one topic per name in any case), `KindId`.

**Kind invariant.** `KindSource` is null exactly when `KindId` is null. No database constraint enforces this. The foreign key `FK_Topics_TopicKinds_KindId` is `ON DELETE SET NULL`, which clears only `KindId`, so `TopicRepository.DeleteKindAsync` clears `KindSource` itself in the same transaction. Any new code that clears or deletes a kind must do the same. `Kind` is the inverse navigation of `TopicKindModel.Topics`.

## TopicKindModel

A reader-editable category for topics. A library has at most 12 (`TopicKindModel.MaxKinds`). Six built-ins are seeded by the `AddTopicKinds` migration (Person, Idea, Place, Work, Event, Field); the reader can rename, recolour or delete each of them.

| Property         | Type                          | Description                                                  |
| ---------------- | ----------------------------- | ------------------------------------------------------------ |
| `Id`             | `Guid`                        | Primary key                                                  |
| `Name`           | `string`                      | Display name, max 100; setting it updates `NormalizedName`   |
| `NormalizedName` | `string`                      | Name folded to its identity key, max 100; unique             |
| `ColorKey`       | `string`                      | Palette key, max 16, `kind-1` … `kind-12`; unique            |
| `SortOrder`      | `int`                         | Display order, 1..N                                          |
| `CreatedAt`      | `DateTime`                    | UTC creation timestamp                                       |
| `Topics`         | `ICollection<TopicModel>`     | Topics carrying this kind                                    |

**Indexes:** `NormalizedName` (unique), `ColorKey` (unique).

## NoteTopicModel (Join Table)

Many-to-many between Notes and Topics. Composite key `{ NoteId, TopicId }`.

| Property  | Type   | Description                |
| --------- | ------ | -------------------------- |
| `NoteId`  | `Guid` | FK to Note (composite PK)  |
| `TopicId` | `Guid` | FK to Topic (composite PK) |

## BookCollectionModel (Join Table)

Many-to-many between Books and Collections — **the only record of membership**.
`Books.CollectionId` was dropped, so a book being in several collections is
representable and no mirror column needs keeping in sync.

| Property       | Type       | Description                                     |
| -------------- | ---------- | ----------------------------------------------- |
| `BookId`       | `Guid`     | FK to Book (composite PK), **Cascade** on delete |
| `CollectionId` | `Guid`     | FK to Collection (composite PK), **Restrict**    |
| `AddedAt`      | `DateTime` | When the membership was created                  |

Delete behaviour is deliberately asymmetric: `Cascade` from Book so deleting a
book cannot strand membership rows, `Restrict` from Collection so a non-empty
collection cannot be removed by raw SQL behind the service's back (the service
deletes membership rows itself, then the collection). Anything that serialises a
book must `Include(b => b.BookCollections)`.

## WritingModel

Hierarchical file system for the writing studio.

| Property    | Type                        | Description                       |
| ----------- | --------------------------- | --------------------------------- |
| `Id`        | `Guid`                      | Primary key                       |
| `Name`      | `string`                    | **Required** — File/folder name   |
| `Type`      | `WritingType`               | `Folder` or `Document` (enum)     |
| `Content`   | `string?`                   | Markdown content (documents only) |
| `ParentId`  | `Guid?`                     | Parent folder (null = root)       |
| `Parent`    | `WritingModel?`             | Navigation property               |
| `Children`  | `ICollection<WritingModel>` | Children (cascade delete)         |
| `CreatedAt` | `DateTime`                  | UTC creation timestamp            |
| `UpdatedAt` | `DateTime`                  | UTC last modification timestamp   |

**Index:** `ParentId`  
**Delete behavior:** Cascade (deleting a folder deletes all descendants)

## Database Indexes

| Table             | Column(s)        | Type       |
| ----------------- | ---------------- | ---------- |
| `Books`           | `Title`          | Non-unique |
| `Books`           | `Author`         | Non-unique |
| `BookCollections` | `CollectionId`   | Non-unique |
| `Notes`           | `BookId`         | Non-unique |
| `Collections`     | `ParentId`       | Non-unique |
| `Writings`        | `ParentId`       | Non-unique |
| `Topics`          | `NormalizedName` | **Unique** |
| `Topics`          | `KindId`         | Non-unique |
| `TopicKinds`      | `NormalizedName` | **Unique** |
| `TopicKinds`      | `ColorKey`       | **Unique** |
