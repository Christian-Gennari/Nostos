using System;
using System.Collections.Generic;

namespace Nostos.Shared.Dtos;

public record PaginatedResponse<T>(IEnumerable<T> Items, int TotalCount, int Page, int PageSize);

public record LibraryStatusCountsDto(
    int All,
    int NotStarted,
    int Reading,
    int Favorites,
    int Finished,
    int Unsorted,
    int Audiobooks = 0,
    int Ebooks = 0,
    int Pdfs = 0);

public record BookChapterDto(string Title, double StartTime);

// Separate DTO for the heavy locations JSON to avoid bloating the main list
public record BookLocationsDto(string Locations);

/// <summary>
/// Which bytes the book's file holds right now. <paramref name="Version"/> is
/// opaque and moves whenever the stored file does; a client keeps the bytes
/// under it. <paramref name="Bytes"/> is the file's length.
/// </summary>
public record BookFileVersionDto(string Version, long Bytes);

public record EditionSummaryDto(
    Guid Id,
    string Type,
    string? Format,
    int ProgressPercent,
    DateTime? FinishedAt,
    DateTime? LastReadAt,
    bool HasFile,
    string? FileName,
    string? Narrator,
    string? Duration,
    string? Edition,
    // APPENDED (positional record, so inserting renumbers every existing
    // client's JSON). The multi-edition management UI has to NAME the book it
    // will detach, and a summary that carries only format metadata cannot: it
    // left the unlink row showing the current book's own title for its sibling.
    string Title = "",
    string? Author = null,
    // APPENDED for the book page's edition switcher (#1086): two editions of
    // one format are told apart by their edition, year or publisher, and a
    // summary without the last two left them numbered "Physical 1"/"Physical 2".
    string? Publisher = null,
    string? PublishedDate = null,
    // APPENDED. This edition's OWN rating and review, an exception to the
    // book's (BookDto.Rating / PersonalReview). 0 / null means none.
    int Rating = 0,
    string? PersonalReview = null,
    // APPENDED. True when the edition has a saved place (a paper book's page
    // has no percentage without a page count), so a client can tell the
    // edition is in progress without the location itself.
    bool HasPlace = false,
    // APPENDED (#1922). The cover cache-buster of this edition, null when it
    // has no cover; lets the cover stack cache and tell a missing cover apart.
    string? CoverVersion = null
);

public record BookDto(
    string Type,
    Guid Id,
    string Title,
    string? Subtitle,
    string? Author,
    string? Editor,
    string? Translator,
    string? Narrator,
    string? Description,
    string? Isbn,
    string? Asin,
    string? Duration,
    int? PageCount,
    string? Publisher,
    string? PlaceOfPublication,
    string? PublishedDate,
    string? Edition,
    string? Language,
    string? Categories,
    string? Series,
    string? VolumeNumber,
    DateTime CreatedAt,
    bool HasFile,
    string? FileName,
    string? CoverUrl,
    string? LastLocation,
    int ProgressPercent,
    int Rating,
    bool IsFavorite,
    string? PersonalReview,
    DateTime? LastReadAt,
    DateTime? FinishedAt,
    IEnumerable<BookChapterDto>? Chapters,
    Guid? WorkId = null,
    int EditionCount = 1,
    IEnumerable<EditionSummaryDto>? OtherEditions = null,
    // Multi-collection membership. APPENDED deliberately: BookDto is a
    // positional record, so inserting a field would renumber the JSON of every
    // existing client. This is the sole representation of membership.
    IEnumerable<Guid>? CollectionIds = null,
    // Provenance for a book whose file came from an external provider.
    // APPENDED for the same reason as CollectionIds above. Deliberately small:
    // this is where a file came from, not a licensing surface.
    BookSourceDto? Source = null,
    // Life-cycle status for create-on-confirm imports. Ready = 0, Downloading = 1,
    // Transcoding = 2, Failed = 3, UploadPending = 4. APPENDED to preserve positional record stability.
    Nostos.Shared.Enums.BookStatus Status = Nostos.Shared.Enums.BookStatus.Ready,
    string? StatusMessage = null,
    // The ordered tracks of a multi-track audiobook; null for a single-file
    // book. Such a book reports HasFile = true with no FileName: the tracks are
    // its media. APPENDED to preserve positional record stability.
    IEnumerable<BookTrackDto>? Tracks = null,
    // Changes whenever the cover's bytes change; null without a cover. A client
    // adds it to the cover URL as ?v= so the image can be cached for good.
    // APPENDED to preserve positional record stability.
    string? CoverVersion = null,
    // APPENDED. Rating, IsFavorite and PersonalReview above are the BOOK's
    // (shared by every edition). These are this edition's own exceptions:
    // 0 / null means none. The favourite has no exception.
    int EditionRating = 0,
    string? EditionReview = null,
    // APPENDED. The speed this audiobook plays at, saved with its reading
    // position so another device opens at it. Null until one is chosen.
    double? PlaybackRate = null,
    // APPENDED (#1922). The existing Title, Author, Subtitle, Description,
    // Categories, Series and VolumeNumber above are the BOOK's resolved values
    // (the work's, else the source edition's). These are this edition's own
    // title/subtitle/blurb when they differ from the book's; null means equal
    // (or none). FirstPublished is the book's value; EditionCoverUrl is this
    // edition's cover URL (CoverUrl stays the edition's too).
    string? EditionDescription = null,
    string? EditionSubtitle = null,
    string? EditionTitle = null,
    string? FirstPublished = null,
    string? EditionCoverUrl = null,
    // APPENDED. Safety net for a large progress jump: where the book was before
    // the jump, while that place is unexpired (14 days). Null when none.
    string? PreJumpLocation = null,
    int? PreJumpPercent = null,
    DateTime? PreJumpRecordedAt = null
);

/// <summary>
/// One track of a multi-track audiobook. <paramref name="Duration"/> is in
/// seconds; positions elsewhere (progress, chapters) stay in seconds across the
/// whole book, and a client maps them onto tracks with these durations.
/// </summary>
public sealed record BookTrackDto(
    int Number,
    string Title,
    double Duration,
    long Bytes,
    string ContentType
);

/// <summary>
/// Compact "where did this file come from" indication for an acquired book.
/// The rights field carries the SOURCE's own wording and nothing more — Nostos
/// does not turn it into a claim that the work is unrestricted everywhere.
/// </summary>
public sealed record BookSourceDto(
    string ProviderId,
    string ProviderDisplayName,
    string ExternalId,
    string? SourceUrl,
    string? AssetFormat,
    string? RightsStatement,
    DateTime AcquiredAt
);

public record CreateBookDto(
    string Type,
    string Title,
    string? Subtitle,
    string? Author,
    string? Editor,
    string? Translator,
    string? Narrator,
    string? Description,
    string? Isbn,
    string? Asin,
    string? Duration,
    string? Publisher,
    string? PlaceOfPublication,
    string? PublishedDate,
    string? Edition,
    int? PageCount,
    string? Language,
    string? Categories,
    string? Series,
    string? VolumeNumber,
    int Rating = 0,
    bool IsFavorite = false,
    string? PersonalReview = null,
    DateTime? FinishedAt = null,
    /**
     * Inbound compatibility only: the singular collection is translated into a
     * single-element membership set by the endpoint. Not populated on responses
     * (membership is reported as CollectionIds).
     */
    Guid? CollectionId = null,
    IReadOnlyList<Guid>? CollectionIds = null,
    // Explicit create intent for the local-file flow. A digital record without
    // a file is otherwise legitimate, so incomplete upload state must never be
    // inferred from HasFile/FileName.
    bool FileUploadExpected = false,
    // A local file accompanies this create, whichever upload path carries it.
    // Unlike FileUploadExpected it does not hide the row: the resumable path
    // keeps the book visible while parts arrive. Either flag stops the create
    // from matching an edition that already has its own file.
    bool FileAttached = false,
    // APPENDED (#1926). The Open Library work record's first_publish_date,
    // when a lookup found one; null when the work record is missing or has none.
    string? FirstPublished = null,
    // The person is adding another edition of this book from its page. The new
    // row joins that book's work whatever its title says, and an edition of the
    // same type never stands in for it. An ISBN or ASIN the library already has
    // still resolves to that book, which then joins the work.
    Guid? EditionOfBookId = null
);

public record UpdateBookDto(
    string? Title,
    string? Subtitle,
    string? Author,
    string? Editor,
    string? Translator,
    string? Narrator,
    string? Description,
    string? Isbn,
    string? Asin,
    string? Duration,
    string? Publisher,
    string? PlaceOfPublication,
    string? PublishedDate,
    string? Edition,
    int? PageCount,
    string? Language,
    string? Categories,
    string? Series,
    string? VolumeNumber,
    int? Rating,
    bool? IsFavorite,
    string? PersonalReview,
    DateTime? FinishedAt,
    bool? IsFinished,
    // Inbound compatibility (see CreateBookDto.CollectionId).
    Guid? CollectionId = null,
    bool ClearCollection = false,
    IReadOnlyList<Guid>? CollectionIds = null,
    // APPENDED. This edition's own rating, an exception to the book's: 0..5,
    // 0 clears it, null leaves it. Rating / IsFavorite / PersonalReview above
    // write the book's values.
    int? EditionRating = null,
    // APPENDED. This edition's own review, an exception to the book's: an
    // empty string clears it, null leaves it.
    string? EditionReview = null,
    // APPENDED (#1922). FirstPublished writes the book's (work's) value;
    // EditionDescription / EditionSubtitle write THIS edition's own blurb and
    // subtitle. Null leaves them unchanged (old clients that do not send the
    // appended fields never wipe the edition's own values).
    string? FirstPublished = null,
    string? EditionDescription = null,
    string? EditionSubtitle = null
);

public record UpdateProgressDto(
    string Location,
    int Percentage,
    double? PlaybackRate = null,
    // APPENDED. Explicit "Read again": clear FinishedAt and store this position.
    // Omitted by older clients, so it must default to false.
    bool? Reopen = null);

/// <summary>
/// Full replacement set of collections a book belongs to. An empty list clears
/// every membership — which is how "remove from collection" is finally
/// expressible (the legacy nullable CollectionId could not distinguish
/// "leave unchanged" from "clear").
/// </summary>
public sealed record UpdateBookCollectionsDto(IReadOnlyList<Guid> CollectionIds);

/// <summary>
/// Manual work-membership link: make this book an edition of the same work as
/// <paramref name="TargetBookId"/>, regardless of whether their title/author
/// metadata match. The two work groups are merged, with the target's work as
/// the survivor.
/// </summary>
public sealed record LinkWorkDto(Guid TargetBookId);

/// <summary>
/// A book in another work that looks like the same book (same title, author
/// spelled alike). Only ever an offer: the client asks before linking.
/// </summary>
public sealed record EditionSuggestionDto(
    Guid Id,
    string Title,
    string? Author,
    Guid WorkId,
    int EditionCount,
    string Type,
    string? FileName);

/// <summary>What an uploaded EPUB or PDF says about itself; every field may be null.</summary>
public sealed record BookFileMetadataDto(string? Title, string? Author, string? Language, int? PageCount);
