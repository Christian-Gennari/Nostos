using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Shared.Enums;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Library snapshot feed for paired phones (<c>/mobile/v1/library</c>,
/// <c>/mobile/v1/library/revision</c> and <c>/mobile/v1/collections</c>).
/// A book row has no updated timestamp that covers every field, so the feed
/// sends complete pages stamped with the library revision.
/// </summary>
public sealed class MobileLibraryService(
    ICarrelDeviceDirectory directory,
    IBookAssetStorage bookAssets)
{
    public const int DefaultLimit = 100;
    public const int MaxLimit = 200;

    public async Task<string> GetRevisionAsync(string ownerKey, CancellationToken ct)
    {
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        return await ReadRevisionAsync(db, ct);
    }

    public async Task<MobileLibraryRevisionResponse> GetRevisionResponseAsync(
        string ownerKey,
        CancellationToken ct) =>
        new(await GetRevisionAsync(ownerKey, ct));

    public async Task<MobileLibraryPageResponse> ListLibraryAsync(
        string ownerKey,
        Guid? after,
        int limit,
        CancellationToken ct)
    {
        if (limit is < 1 or > MaxLimit)
            throw new ArgumentOutOfRangeException(nameof(limit));

        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var revision = await ReadRevisionAsync(db, ct);
        var rows = await BooksQuery(db, after, limit + 1).ToListAsync(ct);

        var hasMore = rows.Count > limit;
        var pageRows = hasMore ? rows.Take(limit).ToList() : rows;
        var books = new List<MobileLibraryBookDto>(pageRows.Count);

        foreach (var row in pageRows)
        {
            var format = FormatFromFileName(row.FileName);
            long? fileSize = null;
            if (row.HasFile)
            {
                var info = await bookAssets.GetBookFileInfoAsync(row.Id, ct);
                if (info is not null)
                {
                    fileSize = info.Length;
                    format = FormatFromFileName(info.FileName) ?? format;
                }
            }

            books.Add(new MobileLibraryBookDto(
                Id: row.Id.ToString("D"),
                WorkId: row.WorkId.ToString("D"),
                Type: row.IsAudio ? "audiobook" : row.IsPhysical ? "physical" : "ebook",
                Title: row.Title,
                Author: row.Author,
                Subtitle: row.Subtitle,
                Series: row.Series,
                Volume: row.Volume,
                Language: row.Language,
                Published: row.Published,
                Description: row.Description,
                Format: format,
                HasFile: row.HasFile,
                FileSize: fileSize,
                CoverVersion: row.CoverFileName is null ? null : row.CoverVersion,
                CollectionIds: row.CollectionIds
                    .OrderBy(id => id)
                    .Select(id => id.ToString("D"))
                    .ToList(),
                Rating: row.WorkRating,
                Favourite: row.WorkFavorite,
                ReadingStatus: ReadingStatusFor(row.ProgressPercent, row.Location, row.FinishedAt),
                ProgressPercent: row.ProgressPercent,
                Location: row.Location,
                LastReadAt: FormatUtc(row.LastReadAt),
                FinishedAt: FormatUtc(row.FinishedAt),
                Duration: row.Duration,
                Narrator: row.Narrator));
        }

        var next = hasMore && pageRows.Count > 0
            ? pageRows[^1].Id.ToString("D")
            : null;
        return new MobileLibraryPageResponse(revision, books, next);
    }

    public async Task<MobileCollectionsResponse> ListCollectionsAsync(
        string ownerKey,
        CancellationToken ct)
    {
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var revision = await ReadRevisionAsync(db, ct);
        var rows = await CollectionsQuery(db).ToListAsync(ct);
        var collections = rows
            .Select(row => new MobileCollectionDto(
                row.Id.ToString("D"),
                row.Name,
                row.ParentId?.ToString("D")))
            .ToList();
        return new MobileCollectionsResponse(revision, collections);
    }

    internal static IQueryable<MobileLibraryBookRow> BooksQuery(
        NostosDbContext db,
        Guid? after,
        int take)
    {
        var query = db.Books
            .AsNoTracking()
            .Where(book => book.Status == BookStatus.Ready);

        if (after is { } cursor)
            query = query.Where(book => book.Id > cursor);

        return query
            .OrderBy(book => book.Id)
            .Take(take)
            .Select(book => new MobileLibraryBookRow(
                book.Id,
                book.WorkId,
                book is AudioBookModel,
                book is PhysicalBookModel,
                book.Title,
                book.Author,
                book.Metadata.Subtitle,
                book.Metadata.Series,
                book.Metadata.VolumeNumber,
                book.Metadata.Language,
                book.Metadata.PublishedDate,
                book.Metadata.Description,
                book.FileDetails.FileName,
                book.FileDetails.HasFile,
                book.FileDetails.CoverFileName,
                book.FileDetails.CoverVersion,
                book.BookCollections.Select(link => link.CollectionId).ToList(),
                book.Work!.Rating,
                book.Work!.IsFavorite,
                book.Progress.ProgressPercent,
                book.Progress.LastLocation,
                book.Progress.LastReadAt,
                book.Progress.FinishedAt,
                book is AudioBookModel ? ((AudioBookModel)book).Duration : null,
                book is AudioBookModel ? ((AudioBookModel)book).Narrator : null));
    }

    internal static IQueryable<MobileCollectionRow> CollectionsQuery(NostosDbContext db) =>
        db.Collections
            .AsNoTracking()
            .OrderBy(collection => collection.Name)
            .ThenBy(collection => collection.Id)
            .Select(collection => new MobileCollectionRow(
                collection.Id,
                collection.Name,
                collection.ParentId));

    internal static async Task<string> ReadRevisionAsync(
        NostosDbContext db,
        CancellationToken ct)
    {
        var revision = await db.LibraryStates
            .AsNoTracking()
            .Select(state => state.StateVersion)
            .FirstOrDefaultAsync(ct);
        return NormalizeRevision(revision);
    }

    internal static string NormalizeRevision(string? revision) =>
        string.IsNullOrEmpty(revision) || revision.Any(c => !char.IsAsciiDigit(c))
            ? "0"
            : revision;

    private static string? FormatFromFileName(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
            return null;

        var extension = Path.GetExtension(fileName);
        return extension.Length > 1 ? extension[1..].ToLowerInvariant() : null;
    }

    private static string ReadingStatusFor(
        int progressPercent,
        string? location,
        DateTime? finishedAt)
    {
        if (finishedAt is not null || progressPercent >= 100)
            return "finished";
        if (progressPercent > 0 || !string.IsNullOrWhiteSpace(location))
            return "reading";
        return "unread";
    }

    private static string? FormatUtc(DateTime? value) =>
        value is null
            ? null
            : DateTime.SpecifyKind(value.Value, DateTimeKind.Utc)
                .ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
}

internal sealed record MobileLibraryBookRow(
    Guid Id,
    Guid WorkId,
    bool IsAudio,
    bool IsPhysical,
    string Title,
    string? Author,
    string? Subtitle,
    string? Series,
    string? Volume,
    string? Language,
    string? Published,
    string? Description,
    string? FileName,
    bool HasFile,
    string? CoverFileName,
    string? CoverVersion,
    List<Guid> CollectionIds,
    int WorkRating,
    bool WorkFavorite,
    int ProgressPercent,
    string? Location,
    DateTime? LastReadAt,
    DateTime? FinishedAt,
    string? Duration,
    string? Narrator);

internal sealed record MobileCollectionRow(
    Guid Id,
    string Name,
    Guid? ParentId);
