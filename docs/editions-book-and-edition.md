# One book, many editions: what is shared and how switching works

Spike for [#1921](https://github.com/Christian-Gennari/Nostos/issues/1921).
Follows [#1256](https://github.com/Christian-Gennari/Nostos/issues/1256),
which moved what you *say* about a book (rating, favourite, review, status,
notes feed) onto the work. This spike covers what *describes* the book: title,
description, genres, series, covers, the Edit book dialog, and the per-copy facts.

**Status:** Decided. Option B below. Implementation is split into the issues
listed at the end.

## The problem, measured

Today every descriptive field lives on one edition (`BookModel.Metadata`), and
switching edition navigates to `/library/<editionId>`, which sets
`store.loading()` and re-renders the whole page from that edition. The page
therefore behaves as if a different book opened.

Seeded with the real metadata of *The Republic* from the Cloud library: the
Jowett EPUB, the audiobook, and the Penguin copy (an EPUB there, seeded here as
a paper book to show all three shapes), grouped as one book:

| EPUB (before) | Paper, after switching (before) |
| --- | --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/before-epub-desktop-dark.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/before-paper-desktop-dark.png) |

Switching from the EPUB to the paper copy changes the hero image and cover,
adds a subtitle, changes the translator line, replaces the synopsis with
"No description added." and drops the genres. Rating, favourite and the notes
feed stay, because #1300/#1301 moved them to the work.

### How often editions disagree (question 7)

Read-only, from two real libraries:

- **Cloud library** (via the Nostos MCP `get_book`): 105 editions count as 89
  books, and at least 12 books have 2–3 editions. Five of them read in full:

  | Book | Description | Other |
  | --- | --- | --- |
  | War and Peace (EPUB, audiobook) | **differ**: the EPUB's describes the Maude translation and its introduction; the audiobook's describes Thandiwe Newton's narration | |
  | The Republic (2 EPUBs, audiobook) | **differ** (Jowett EPUB vs audiobook blurb), and the Penguin EPUB has **none** | |
  | The Uncontrollability of the World (3) | identical (copied) | audiobook has no publisher |
  | The Magic Mountain (EPUB, audiobook) | identical (copied) | audiobook carries the EPUB's publisher *and year* (Everyman's, 2005): copied, wrong for the audio |
  | Thus Spoke Zarathustra (EPUB, audiobook) | audiobook has **none** | audiobook has no subtitle, publisher or year |

- **Retired self-hosted library** (copy of `nostos.db`): 78 editions, 74 works,
  4 with more than one edition.

  | Field | Agree | Differ | Empty everywhere |
  | --- | --- | --- | --- |
  | Title | 4 (one only by case: "War And Peace" / "War and Peace") | 0 | 0 |
  | Author | 4 | 0 | 0 |
  | Subtitle | 1 | 0 | 3 |
  | Description | 0 | 3 | 1 |
  | Genres | 1 | 2 (Justice: same tags in another order; War and Peace: "Fiction" vs "Classic Literature") | 1 |
  | Series | 1 | 0 | 3 |

What this says:

1. **Title and author practically always agree.** They are the book's.
2. **Descriptions differ often, and for a reason.** A blurb from a provider
   usually describes *that edition*: the translation, the introduction, the
   narrator. Forcing one description per book would throw that away.
3. **Missing values are common** (Penguin Republic, Zarathustra audio). These
   are what makes switching look broken.
4. **People copy metadata between editions by hand**, and copy too much (the
   Magic Mountain audiobook got the print publisher and year). Editing twice
   is a real cost and produces wrong data.
5. **Genres are tags, not a single value.** When they differ, both sides are
   still true of the book, so a union is right.

## What belongs where

| Belongs to the **book** (stays still when you switch) | Belongs to **this edition** (changes when you switch) |
| --- | --- |
| Title, author | Format, file, progress, place, finished date (already per edition) |
| Subtitle | Edition statement ("2nd edition, revised") |
| Description | *About this edition*: the edition's own blurb, shown only when it differs |
| Genres | Publisher, place of publication, published date |
| Series and volume | ISBN / ASIN, page count / duration |
| First published (new, optional) | Translator, editor, narrator, language |
| | Cover: each edition keeps its own. The covers are shown as a stack (below) |
| Rating, favourite, review, notes feed (done in #1300/#1301) | Edition rating/review exceptions (done), collections (per edition by decision) |

Translator sits with the edition on purpose: Jowett and Lee are two different
Republics on the page. A translation with its own title in another language
("Der Zauberberg") stays an edition of the work; its own title shows in "This
edition" when it differs from the book's.

## Options considered

### A. Edit once, write to every edition (no model change)

Shared fields stay on the editions. "Edit book" writes the shared fields to
every edition of the work; the page labels the synopsis "same in all 3
editions".

![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/optA-paper-desktop-dark.png)

- No migration, nothing changes for export, OPDS, Kobo or Cloud.
- Existing disagreements stay until the reader edits them, so switching still
  changes the page for most grouped books today.
- An edition-specific blurb has nowhere to live: writing to all editions
  overwrites the War and Peace narration blurb with the translation blurb.
- Hero, cover, subtitle and translator still jump on switch.

### B. A book layer on the work, with an edition layer under it (chosen)

The page shows the book's details from the work, and a clearly separate
"This edition" block for the copy. Switching changes only that block and the
action strip (Read / Listen / page counter).

| Paper, desktop dark | Audiobook, desktop dark |
| --- | --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/optB-paper-desktop-dark.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/optB-audio-desktop-dark.png) |

| Paper, desktop light | Paper, phone light | Audiobook, phone dark |
| --- | --- | --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/optB-paper-desktop-light.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/optB-paper-phone-light.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/optB-audio-phone-dark.png) |

- The title, synopsis, genres, series, rating and notes are identical on all
  three edition pages.
- The covers are a stack: the edition you are on is in front, the others show
  behind it (see "Covers" below).
- The audiobook's own blurb is kept and shown as "About this edition" under
  the edition block, not lost and not in the synopsis.
- The paper copy's "Second edition, revised" and "Translated by Desmond Lee"
  move from the hero to "This edition", where they are true.
- On phone the "This edition" block sits directly under the action strip, so
  the part that changes is next to the switcher that changed it (on desktop it
  is the rail under "About the book").

### C. Editions as tabs, with "differs" markers (no model change)

Keep one page per edition, show the editions as tabs, mark fields that differ
and offer "Use the Ebook's description".

![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/optC-paper-desktop-dark.png)

- Makes the disagreement visible, but asks the reader to reconcile metadata
  field by field. It treats the symptom: the page is still the edition's.
- Tabs duplicate the edition switcher pill.

**Why B:** it is the only option where switching edition leaves the book
alone, keeps edition-specific text, and lets the reader fix a description once.
It also matches the decision already taken for rating and review (the book's
value on the work, the edition's own value as an exception), so the API and
the mental model stay one shape.

## Edit book

The dialog today (`add-book-modal` in edit mode, `add-book-metadata-form`)
shows 19 controls in five groups on one long scroll, plus a "Library record /
Edit metadata" card that says nothing. Every empty field is an empty input:
for the paper Republic, 8 of the 19 are empty. "Book type" is shown but
disabled in edit mode. Two labels carry "(Harvard)", a citation-style detail.
It has no idea of editions, so a description typed here goes to one copy.

The redesign, for edit mode only (Add book keeps its own flow):

1. **Two tabs: "The book" (all 3 editions) and "This edition" (Paper · 2nd
   edition).** Each tab is short, and the label says where a change goes. A
   single-edition book has no tabs: one list, book fields first.
2. **Only filled fields are inputs.** Empty optional fields are an "Add a
   detail" row of chips; a chip turns into its input. The paper copy's edition
   tab shows 7 inputs instead of 12.
3. **Fields by format.** Narrator, duration and ASIN only for an audiobook;
   page count and ISBN not for one.
4. **The cover and the lookup sit with the edition**: the thumbnail with
   "Change cover", and "Fill in from ISBN" (a lookup fills empty fields and
   shows what it changed; it never overwrites a book field the reader wrote).
5. **Removed:** the "Library record" card, the disabled "Book type" (the tab
   says the format), the "(Harvard)" notes, and the review. The review is what
   you say about the book, like the stars, so it is written in place on the
   book page ("Write a review" under the stars, the existing "My review" block
   becomes editable).

| Before (desktop) | The book tab | This edition tab |
| --- | --- | --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/before-edit-paper-desktop-dark.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/edit2-book-desktop-dark.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/edit2-edition-desktop-dark.png) |

| Before (phone) | The book tab | This edition tab |
| --- | --- | --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/before-edit-paper-phone-light.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/edit2-book-phone-light.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/edit2-edition-phone-light.png) |

## The model for B

### Storage

New nullable columns on `WorkModel`: `Subtitle`, `Description`, `Categories`,
`Series`, `VolumeNumber`, `FirstPublished`. `Title` and `Author` already
exist. Covers stay on the editions.

The edition columns stay as they are. Nothing is deleted or moved, so the
migration is `AddColumn` only: no backfill, no guard table, and `Down()` drops
columns that held only values the reader typed after the upgrade (the edition
values they would fall back to are still there). The Cloud PostgreSQL
migration is the same six `ADD COLUMN`s.

### Reading: one resolver

`WorkDetails.Resolve(work, editions)` is the only place that decides what the
book shows. For each field: the work's value when set; otherwise the value of
the **source edition**, the earliest-added edition that has a description
(else the earliest-added edition). One source edition for all fallbacks keeps
the fields coherent (title, subtitle and blurb from the same copy), and
earliest-added keeps it stable: it does not move when you start reading
another edition, unlike the Library's primary edition. Genres are the
exception: the union of every edition's genres, de-duplicated case-insensitively,
in source-edition order.

Applied to the measured data: Republic shows the Jowett description and the
audiobook's blurb appears as "About this edition"; Penguin shows the same
synopsis instead of "No description added."; Zarathustra's audiobook shows
the EPUB's subtitle and description; Uncontrollability and Magic Mountain show
one description and no "About this edition" (theirs is identical).

### The API keeps the #1300 shape

As with `Rating`/`EditionRating`, the existing `BookDto` fields become the
**book's** resolved values, and the edition's own values are **appended**
(`BookDto` is a positional record):

- `Description`, `Subtitle`, `Categories`, `Series`, `VolumeNumber`, `Title`,
  `Author`: the book's (resolved). `CoverUrl` stays the edition's.
- Appended: `EditionDescription`, `EditionSubtitle`, `EditionTitle` (null when
  the edition's equals the book's), `FirstPublished`.
- For the stack: append `CoverVersion` to `EditionSummaryDto` (null when the
  edition has no cover). The summary has the id but no cover facts today, so
  a client cannot tell a missing cover from a present one or cache it.

Writes follow the same rule. In an update, `Description`, `Subtitle`,
`Categories`, `Series`, `VolumeNumber`, `Title`, `Author` write the work;
appended `EditionDescription` / `EditionSubtitle` write the edition. A
single-edition book behaves exactly as today from the reader's side.

Title and author need one extra rule because search, OPDS and Kobo (Ruelle
sends `Book.Title`) read `Book.Title`: renaming the book
writes `Work.Title` and every edition whose title equalled the old book title.
An edition with its own title (a translation) keeps it. This also fixes a
present bug: `Work.Title` is written only when a work is created, so after a
rename it no longer names the book (it is used only for grouping keys today,
which is why nobody saw it).

### Covers: a stack, the active edition in front

There is no single "book cover" to choose. Each edition keeps its own cover,
and a book with several editions shows them as a **stack**: the edition in
front, the others offset behind it so a strip of each real cover shows. One
picture then says both "this is the copy you are on" and "there are more".

**Book page.** The cover in front is the edition you are on; the blurred hero
art follows it. Switching edition moves the chosen cover to the front like a
card shuffled to the top of a deck: it slides out from behind the stack, lifts
onto it and glides to the front, while the cover you leave settles straight
behind it (a View Transition, with a plain swap under
`prefers-reduced-motion`). So the stack on the page reads as a deck: the
editions you have had in front sit nearest, most recent first, and the rest
keep their format order. Clicking a cover behind the front one switches to that
edition, the same as the pill.

**An edition without a cover (#2056).** It is still a card in the stack, so it
can be flipped to. What it shows is resolved when the page is drawn and never
stored: its own cover, else a sibling's (a book-shaped one before an
audiobook's), else a generated cover with the title and author on a cloth
whose colour follows the title. A thumbnail too narrow for a title shows its
first letter after a leading article ("The Metamorphosis" shows M). In front, a borrowed or generated cover names
its format. "Remove cover" is offered only for an image the edition itself has.
The rule is `resolveBookCover` in `core/cover-url.ts`; the Android app follows
the same one.

| Switching edition, desktop (light and dark) |
| --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/book-detail-edition-switch-desktop.png) |

**Library.** Today the format glyphs appear only on hover, so at rest a book
with three editions looks the same as a book with one. The card becomes the
same stack, at rest: front is the edition the Library already chooses (the
most recently read, `SelectPrimaryEdition`), so the card shows what you are
reading. The format glyphs keep their meaning and gain one: hovering a glyph
brings that edition's cover to the front of the card, and clicking it opens
that edition. On touch, a tap on a glyph opens that edition. The list view
uses the same stack at thumbnail size.

| Library before | Library with stacks |
| --- | --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/before-library-desktop-dark.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/stack-library-desktop-dark.png) |

| Hover on the audiobook glyph | Light | Phone, before | Phone, stacks | Phone, dark |
| --- | --- | --- | --- | --- |
| ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/stack-library-hover-desktop-dark.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/stack-library-desktop-light.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/before-library-phone-light.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/stack-library-phone-light.png) | ![](../Nostos.Frontend/e2e/visual-evidence/1921-editions-spike/stack-library-phone-dark.png) |

Rules for the stack, so it stays quiet:

- At most three covers show (front plus two). A fourth and later edition shows
  in the glyphs, not in the stack.
- **A stack is no heavier than a single card.** One shadow for the whole
  stack (`filter: drop-shadow` on the group follows the union outline), using
  the same `--cover-shadow` token a single card uses, so light and dark keep
  their values. Each layer keeps the card's 1px `--border-color` hairline and
  no shadow of its own; the covers behind are 8% darker per step. Per-cover
  shadows, or a deeper shadow for stacks, read as dark halos (first mockup:
  `stack-library-heavy-shadow-desktop-light.png`).
- The offset is fixed (8px per step in the grid, 5px on phone, 14px on the
  book page), up and to the right, so every card keeps its footprint and the
  grid stays aligned.
- A single-edition book is drawn exactly as today.

### Grouping and splitting

Grouping copies nothing: the resolver reads the editions as they are. Splitting
an edition off (`UnlinkWorkCoreAsync`) gives the new work the old work's
values only where the split edition has none of its own, the same treatment
rating and review already get there.

### Metadata lookups

A provider lookup (Open Library, Google Books, Audible) run from "Edit book"
fills the **edition** fields and the edition blurb, and fills a **book** field
only when the book has no value. It never replaces a description the reader
wrote. `FirstPublished` comes from the Open Library work record
(`/works/{id}.json`, `first_publish_date`) when it has one; today
`BookLookupService` reads only the edition endpoints.

### Switching without reloading the page

`switchEdition` keeps its URL (`/library/<editionId>`, so links, the back
button and the active-edition preference keep working) but loads the sibling
with `loadBook(id, { background: true })`, so the page keeps its scroll
position and only the edition block and action strip change.

## Who reads these fields

Everything that serialises a book must use the resolver, not
`book.Metadata.*`. From `grep Metadata.Description`: `MappingExtensions.ToDto`,
`OpdsEndpoints` (feed summary), `AudiobookPackage` (package metadata),
`LibraryChangesetDiff`/`LibraryChangesetService` (undo snapshots), portable
export/import/verification (`PortableWork` gains appended optional fields;
older archives carry none and resolve from editions), and the MCP `get_book` /
`update_book` tools.

## Implementation issues

Each is one PR, in this order:

1. [#1922](https://github.com/Christian-Gennari/Nostos/issues/1922) Backend: book details on the work (columns, resolver, `BookDto` and update
   semantics, title propagation, export/backup, changeset, OPDS, audiobook
   package, MCP). Includes the PostgreSQL migration note for Cloud.
2. [#1923](https://github.com/Christian-Gennari/Nostos/issues/1923) Book page: "About the book" / "This edition", cover stack with
   the active edition in front, "About this edition", same-page switch, phone
   order.
3. [#1924](https://github.com/Christian-Gennari/Nostos/issues/1924) Edit book: two tabs, only filled fields, "Add a detail" chips,
   fields by format, review written on the page.
4. [#1925](https://github.com/Christian-Gennari/Nostos/issues/1925) Cover stacks in the Library grid and list, glyph hover brings an
   edition's cover to the front.
5. [#1926](https://github.com/Christian-Gennari/Nostos/issues/1926) Metadata lookups fill book fields only when empty; `FirstPublished` from
   the Open Library work record.

## How the mockups were made

The mockups are the real production build on a throwaway backend
(`e2e/support/launch-fixture.mjs`), seeded with `scripts/seed.py` and `scripts/seed2.py` in the
evidence folder, with the page rearranged in the browser by `mutate.mjs`
(book page), `mutate-lib.mjs` (Library) and `mutate-modal2.mjs` (Edit book)
before the screenshot. They show layout and content, not
final styling or motion. Before shots are unmodified `main` (d043bc7b).
