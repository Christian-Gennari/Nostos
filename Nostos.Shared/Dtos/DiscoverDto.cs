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
    Guid? OwnedBookId);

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
    IReadOnlyList<DiscoverCollectionOptionDto> Collections);

public sealed record DiscoverDismissRequestDto(string Key);
