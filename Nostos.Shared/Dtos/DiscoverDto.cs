using System;
using System.Collections.Generic;

namespace Nostos.Shared.Dtos;

public sealed record DiscoverPreferencesDto(
    bool UseLibrary,
    bool UseNotes,
    bool IncludeShelves,
    bool InstantOnly,
    bool IncludeAudio,
    IReadOnlyList<Guid> ExcludedCollectionIds,
    int DismissedCount);

public sealed record UpdateDiscoverPreferencesDto(
    bool? UseLibrary = null,
    bool? UseNotes = null,
    bool? IncludeShelves = null,
    bool? InstantOnly = null,
    bool? IncludeAudio = null,
    IReadOnlyList<Guid>? ExcludedCollectionIds = null);

public sealed record DiscoverPickDto(
    string Key,
    string Title,
    string Author,
    string? Isbn,
    string? PublishedDate,
    string? LengthLabel,
    string FormatLabel,
    string MediaKind,
    string SourceLabel,
    string Why,
    string Signal,
    string RecommendedBy,
    bool IsInstantDownload,
    string? ProviderId,
    string? ExternalId,
    string? CoverUrl,
    Guid? ReadingListEntryId,
    string? ReadingListTier,
    Guid? OwnedBookId,
    string? Description = null,
    string? Quote = null,
    string? QuoteFrom = null);

public sealed record DiscoverShelfPickDto(
    string Kind,
    string Title,
    string? Author,
    string Why,
    string OriginLabel,
    Guid? ReadingListEntryId,
    Guid? BookId,
    string? CoverUrl,
    string? CoverVersion,
    string? Format);

public sealed record DiscoverCollectionOptionDto(
    Guid Id,
    string Name,
    int BookCount);

public sealed record DiscoverResponseDto(
    DiscoverPreferencesDto Preferences,
    string Mood,
    int LibraryBookCount,
    bool UsingLibrarySignals,
    DiscoverPickDto? Spotlight,
    IReadOnlyList<DiscoverPickDto> Table,
    IReadOnlyList<DiscoverShelfPickDto> WaitingOnShelves,
    IReadOnlyList<DiscoverCollectionOptionDto> Collections,
    IReadOnlyList<DiscoverSectionDto>? Sections = null,
    DiscoverProgressDto? Progress = null);

/// <summary>Books that one part of the reader's library leads to.</summary>
/// <param name="Id">Stable within a response: cited, topic:…, notes, collection:…, authors.</param>
/// <param name="Title">The heading a reader sees.</param>
public sealed record DiscoverSectionDto(
    string Id,
    string Title,
    IReadOnlyList<DiscoverPickDto> Picks);

/// <summary>
/// How much of the library this answer is based on. A first visit reads the
/// books within a time limit; a client asks again until nothing is left.
/// </summary>
/// <param name="BooksRead">Imported books whose references are known.</param>
/// <param name="BooksTotal">Imported books with searchable text.</param>
/// <param name="DetailsPending">True while covers and descriptions are still being looked up.</param>
public sealed record DiscoverProgressDto(
    int BooksRead,
    int BooksTotal,
    bool DetailsPending);

/// <summary>Everything Nostos can say about one suggested book.</summary>
public sealed record DiscoverBookDto(
    DiscoverPickDto Book,
    int? PageCount,
    string? Description,
    string? DescriptionSource,
    string? DescriptionUrl,
    string? CatalogUrl,
    IReadOnlyList<DiscoverNoteDto> Notes,
    IReadOnlyList<DiscoverPassageDto> Passages,
    IReadOnlyList<DiscoverOwnedBookDto> SameAuthor);

/// <summary>Something the reader kept that names the book.</summary>
/// <param name="Kind">note (their words) or highlight (the book's).</param>
public sealed record DiscoverNoteDto(
    Guid NoteId,
    Guid BookId,
    string BookTitle,
    string Kind,
    string Text);

/// <summary>What one of the reader's books says about the book.</summary>
/// <param name="ReaderPath">The app path that opens the book at the passage.</param>
/// <param name="IsReference">A footnote or bibliography line: where the book is named, not something said about it.</param>
public sealed record DiscoverPassageDto(
    Guid BookId,
    string BookTitle,
    string? BookAuthor,
    string Text,
    string? Location,
    string ReaderPath,
    bool IsReference);

public sealed record DiscoverOwnedBookDto(
    Guid BookId,
    string Title);

/// <summary>Free copies of one suggested book from the enabled sources.</summary>
public sealed record DiscoverCopiesDto(
    IReadOnlyList<DiscoverCopyDto> Copies);

public sealed record DiscoverCopyDto(
    string ProviderId,
    string ProviderName,
    string ExternalId,
    string Title,
    string? Author,
    string MediaKind,
    string? Detail);

public sealed record DiscoverDismissRequestDto(string Key);
