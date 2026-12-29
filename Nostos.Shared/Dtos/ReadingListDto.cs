using System;
using System.Collections.Generic;

namespace Nostos.Shared.Dtos;

/// <summary>
/// A book the user wants to read, whether or not they own it yet.
/// <paramref name="NextPosition"/> is the slot on the ordered "Next up" shelf,
/// or null for "Someday". <paramref name="OwnedBookId"/> names a library book
/// that this entry is linked to (explicitly, or by an exact ISBN/title match),
/// so the list can open it and show its cover (<paramref name="OwnedCoverUrl"/>,
/// <paramref name="OwnedCoverVersion"/>). <paramref name="LinkedBookId"/> is set
/// only for an explicit link the user chose. <paramref name="SuggestedBooks"/>
/// carries close library matches for an unowned entry; they are an offer, never
/// a silent link. <paramref name="OwnedBookFinished"/> is true when the owned
/// library book's work is marked finished.
/// </summary>
public sealed record ReadingListEntryDto(
    Guid Id,
    string Title,
    string? Author,
    string? Isbn,
    string? PublishedDate,
    string? Why,
    string? RecommendedBy,
    int? NextPosition,
    DateTime CreatedAt,
    Guid? OwnedBookId = null,
    string? OwnedCoverUrl = null,
    string? OwnedCoverVersion = null,
    Guid? LinkedBookId = null,
    IReadOnlyList<ReadingListSuggestedBookDto>? SuggestedBooks = null,
    bool OwnedBookFinished = false
);

/// <summary>A close library match offered on an unowned entry.</summary>
public sealed record ReadingListSuggestedBookDto(
    Guid Id,
    string Title,
    string? Author = null,
    string? CoverUrl = null,
    string? CoverVersion = null
);

/// <summary>
/// Create or fully replace an entry's own fields. <paramref name="ReadNext"/>
/// only applies on create; the shelf is otherwise set with
/// <see cref="SetReadingListNextDto"/>. <paramref name="BookId"/> only applies
/// on create: when set, the entry is explicitly linked to that library book
/// and any missing title, author, ISBN or published date is filled from it.
/// </summary>
public sealed record SaveReadingListEntryDto(
    string? Title,
    string? Author = null,
    string? Isbn = null,
    string? PublishedDate = null,
    string? Why = null,
    string? RecommendedBy = null,
    bool ReadNext = false,
    Guid? BookId = null
);

/// <summary>
/// The whole "Next up" shelf, in reading order. Entries not named go to
/// "Someday", so promote, demote and reorder are all this one replacement.
/// </summary>
public sealed record SetReadingListNextDto(IReadOnlyList<Guid>? Ids);

/// <summary>The library book an entry turned into.</summary>
public sealed record ReadingListAcquiredDto(Guid BookId);

/// <summary>
/// Links an entry to a library book, or unlinks it when <paramref name="BookId"/>
/// is null. Unlinking also suppresses the automatic title/ISBN hint until the
/// user links a book again.
/// </summary>
public sealed record LinkReadingListEntryDto(Guid? BookId);
