using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Product.Alignment;
using Nostos.Shared.Enums;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Library snapshot feed for paired phones (<c>/mobile/v1/library</c>,
/// <c>/mobile/v1/library/revision</c> and <c>/mobile/v1/collections</c>).
/// A book row has no updated timestamp that covers every field, so the feed
/// sends complete pages stamped with the library revision. Reads stay inside
/// the database: no storage call is made, and format comes from the stored file
/// name only.
/// </summary>
public sealed class MobileLibraryService(ICarrelDeviceDirectory directory)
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
        var audioExtras = await LoadAudioExtrasAsync(db, pageRows, ct);
        var books = new List<MobileLibraryBookDto>(pageRows.Count);

        foreach (var row in pageRows)
            books.Add(ToBookDto(row, audioExtras.GetValueOrDefault(row.Id)));

        var next = hasMore && pageRows.Count > 0
            ? pageRows[^1].Id.ToString("D")
            : null;
        return new MobileLibraryPageResponse(revision, books, next);
    }

    public async Task<MobileLibraryBookDto?> GetBookAsync(
        string ownerKey,
        Guid bookId,
        CancellationToken ct)
    {
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var rows = await BooksQuery(db, null, 1, bookId).ToListAsync(ct);
        if (rows.Count == 0)
            return null;
        var audioExtras = await LoadAudioExtrasAsync(db, rows, ct);
        return ToBookDto(rows[0], audioExtras.GetValueOrDefault(rows[0].Id));
    }

    /// <summary>
    /// Heavy audiobook columns are read in one extra query only when the page
    /// actually holds audiobooks, so ebook and paper-book pages never select
    /// <c>TracksJson</c> or <c>ChaptersJson</c>.
    /// </summary>
    private static async Task<Dictionary<Guid, AudioFileExtras>> LoadAudioExtrasAsync(
        NostosDbContext db,
        IReadOnlyList<MobileLibraryBookRow> rows,
        CancellationToken ct)
    {
        var audioIds = rows
            .Where(row => row.IsAudio)
            .Select(row => row.Id)
            .ToList();
        if (audioIds.Count == 0)
            return [];

        var extras = await db.Books
            .AsNoTracking()
            .Where(book => audioIds.Contains(book.Id))
            .Select(book => new
            {
                book.Id,
                book.FileDetails.TracksJson,
                book.FileDetails.ChaptersJson,
            })
            .ToListAsync(ct);
        return extras.ToDictionary(
            item => item.Id,
            item => new AudioFileExtras(item.TracksJson, item.ChaptersJson));
    }

    private static MobileLibraryBookDto ToBookDto(
        MobileLibraryBookRow row,
        AudioFileExtras? audioExtras)
    {
        var isAudio = row.IsAudio;
        IReadOnlyList<BookTrack> trackList = isAudio
            ? BookTrackList.Parse(audioExtras?.TracksJson)
            : [];
        var durationSeconds = isAudio
            ? DurationSeconds(trackList, row.Duration)
            : null;
        var format = FormatFromFileName(row.FileName);
        if (format is null && trackList.Count > 0)
            format = FormatFromFileName(trackList[0].FileName);
        var tracks = TrackDtos(row.Id, trackList);
        var chapters = isAudio
            ? Chapters(audioExtras?.ChaptersJson, durationSeconds)
            : null;

        return new MobileLibraryBookDto(
            Id: row.Id.ToString("D"),
            WorkId: row.WorkId.ToString("D"),
            Type: isAudio ? "audiobook" : row.IsPhysical ? "physical" : "ebook",
            Title: row.Title,
            Author: row.Author,
            Subtitle: WorkValue(row.WorkSubtitle, row.Subtitle),
            Series: WorkValue(row.WorkSeries, row.Series),
            Volume: WorkValue(row.WorkVolume, row.Volume),
            Language: row.Language,
            Published: row.Published,
            Description: WorkValue(row.WorkDescription, row.Description),
            Format: format,
            HasFile: row.HasFile,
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
            Narrator: row.Narrator,
            AddedAt: FormatUtc(row.CreatedAt),
            MediaType: isAudio ? "audiobook" : null,
            DurationSeconds: durationSeconds,
            Tracks: tracks,
            Chapters: chapters,
            PageCount: row.PageCount,
            PersonalReview: row.PersonalReview,
            EditionRating: row.EditionRating,
            EditionReview: row.EditionReview,
            Publisher: row.Publisher,
            PlaceOfPublication: row.PlaceOfPublication,
            Isbn: row.Isbn,
            Asin: row.Asin,
            Edition: row.Edition,
            Editor: row.Editor,
            Translator: row.Translator,
            Categories: WorkValue(row.WorkCategories, row.Categories),
            FirstPublished: row.FirstPublished,
            EditionDescription: row.Description,
            EditionSubtitle: row.Subtitle);
    }

    private static string? WorkValue(string? workValue, string? editionValue) =>
        !string.IsNullOrWhiteSpace(workValue) ? workValue : editionValue;

    private static double? DurationSeconds(IReadOnlyList<BookTrack> tracks, string? storedDuration)
    {
        if (tracks.Count > 0)
        {
            var totalMs = tracks.Sum(track => Math.Max(0, track.DurationMs));
            if (totalMs > 0)
                return totalMs / 1000d;
        }

        return AlignmentAudioDuration.ParseSeconds(storedDuration);
    }

    private static IReadOnlyList<MobileLibraryTrackDto>? TrackDtos(
        Guid bookId,
        IReadOnlyList<BookTrack> tracks)
    {
        if (tracks.Count == 0)
            return null;

        var dtos = new List<MobileLibraryTrackDto>(tracks.Count);
        long offsetMs = 0;
        foreach (var track in tracks)
        {
            dtos.Add(new MobileLibraryTrackDto(
                Index: track.Number,
                Title: AudiobookManifest.TrackTitle(track),
                DurationSeconds: Math.Max(0, track.DurationMs) / 1000d,
                StartOffsetSeconds: offsetMs / 1000d,
                SizeBytes: track.Bytes,
                MimeType: track.ContentType,
                Etag: TrackEtag(bookId, track)));
            offsetMs += Math.Max(0, track.DurationMs);
        }

        return dtos;
    }

    private static string TrackEtag(Guid bookId, BookTrack track)
    {
        var identity = $"{bookId:D}:{track.Number}:{track.FileName}:{track.Bytes}:{track.Crc32:x8}";
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(identity));
        return $"\"{Convert.ToHexStringLower(hash)[..32]}\"";
    }

    private static IReadOnlyList<MobileLibraryChapterDto>? Chapters(
        string? chaptersJson,
        double? durationSeconds)
    {
        if (string.IsNullOrWhiteSpace(chaptersJson))
            return null;

        List<ChapterRow>? parsed;
        try
        {
            parsed = JsonSerializer.Deserialize<List<ChapterRow>>(
                chaptersJson,
                ChapterJsonOptions);
        }
        catch (JsonException)
        {
            return null;
        }

        if (parsed is null || parsed.Count == 0)
            return null;

        var ordered = parsed
            .Where(chapter => chapter.StartTime is { } start
                && double.IsFinite(start) && start >= 0)
            .OrderBy(chapter => chapter.StartTime!.Value)
            .ToList();
        if (ordered.Count == 0)
            return null;

        var dtos = new List<MobileLibraryChapterDto>(ordered.Count);
        for (var i = 0; i < ordered.Count; i++)
        {
            var title = string.IsNullOrWhiteSpace(ordered[i].Title)
                ? $"Chapter {i + 1}"
                : ordered[i].Title!.Trim();
            var start = ordered[i].StartTime!.Value;
            double? end = i + 1 < ordered.Count
                ? ordered[i + 1].StartTime!.Value
                : durationSeconds is { } total && total >= start ? total : null;
            dtos.Add(new MobileLibraryChapterDto(title, start, end));
        }

        return dtos;
    }

    private static readonly JsonSerializerOptions ChapterJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private sealed record ChapterRow(string? Title, double? StartTime);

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
        int take,
        Guid? bookId = null)
    {
        var query = db.Books
            .AsNoTracking()
            .Where(book => book.Status == BookStatus.Ready);

        if (bookId is { } id)
            query = query.Where(book => book.Id == id);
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
                book is AudioBookModel ? ((AudioBookModel)book).Narrator : null,
                book.CreatedAt,
                book.Metadata.Publisher,
                book.Metadata.PlaceOfPublication,
                book.Metadata.Edition,
                book.Metadata.Editor,
                book.Metadata.Translator,
                book.Metadata.Categories,
                book.Work!.Subtitle,
                book.Work!.Description,
                book.Work!.Categories,
                book.Work!.Series,
                book.Work!.VolumeNumber,
                book.Work!.FirstPublished,
                book.Work!.PersonalReview,
                book is EBookModel
                    ? ((EBookModel)book).PageCount
                    : book is PhysicalBookModel ? ((PhysicalBookModel)book).PageCount : null,
                book is EBookModel
                    ? ((EBookModel)book).Isbn
                    : book is PhysicalBookModel ? ((PhysicalBookModel)book).Isbn : null,
                book is AudioBookModel ? ((AudioBookModel)book).Asin : null,
                book.Progress.Rating,
                book.Progress.PersonalReview));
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
    string? Narrator,
    DateTime CreatedAt,
    string? Publisher,
    string? PlaceOfPublication,
    string? Edition,
    string? Editor,
    string? Translator,
    string? Categories,
    string? WorkSubtitle,
    string? WorkDescription,
    string? WorkCategories,
    string? WorkSeries,
    string? WorkVolume,
    string? FirstPublished,
    string? PersonalReview,
    int? PageCount,
    string? Isbn,
    string? Asin,
    int EditionRating,
    string? EditionReview);

internal sealed record AudioFileExtras(
    string? TracksJson,
    string? ChaptersJson);

internal sealed record MobileCollectionRow(
    Guid Id,
    string Name,
    Guid? ParentId);
