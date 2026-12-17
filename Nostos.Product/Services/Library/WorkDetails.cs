using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Services.Library;

/// <summary>
/// The book-level details one edition page shows. <see cref="SourceEdition"/>
/// is the edition every per-field fallback came from (the earliest-added
/// edition with a description, else the earliest-added edition).
/// </summary>
public sealed record WorkDetailsValues(
    string Title,
    string? Author,
    string? Subtitle,
    string? Description,
    string? Categories,
    string? Series,
    string? VolumeNumber,
    string? FirstPublished,
    BookModel? SourceEdition);

/// <summary>
/// The one place that decides a book's descriptive values (#1922).
///
/// The book's own value lives on the work; when a work field is unset
/// (null/whitespace/empty) the value comes from the source edition: the
/// earliest-added edition that has a description, else the earliest-added
/// edition. One source edition for all fallbacks keeps title, subtitle and
/// blurb from the same copy, and earliest-added keeps it stable as a reader
/// switches editions. Genres are the exception: the case-insensitive union of
/// every edition's genres, source edition first.
/// </summary>
public static class WorkDetails
{
    public static WorkDetailsValues Resolve(WorkModel work, IEnumerable<BookModel> editions)
    {
        ArgumentNullException.ThrowIfNull(work);
        ArgumentNullException.ThrowIfNull(editions);

        var ordered = editions
            .Where(edition => edition is not null)
            .GroupBy(edition => edition.Id)
            .Select(group => group.First())
            .OrderBy(edition => edition.CreatedAt)
            .ThenBy(edition => edition.Id.ToString("D"), StringComparer.Ordinal)
            .ToList();

        var source = ordered.FirstOrDefault(edition => !string.IsNullOrWhiteSpace(edition.Metadata.Description))
            ?? ordered.FirstOrDefault();

        string? FromSource(Func<BookModel, string?> read) =>
            source is null ? null : read(source);

        string? ResolveField(string? workValue, Func<BookModel, string?> read) =>
            !string.IsNullOrWhiteSpace(workValue) ? workValue : FromSource(read);

        // Work.Title / Work.Author were written only when the work was created
        // before #1922, so in an existing library they can be stale after a
        // rename. The work's value counts only while some edition still carries
        // it; otherwise the source edition's (a rename now writes both).
        var title = !string.IsNullOrWhiteSpace(work.Title)
                && ordered.Any(edition => SameAfterTrim(edition.Title, work.Title))
            ? work.Title
            : source?.Title ?? work.Title;
        var author = !string.IsNullOrWhiteSpace(work.Author)
                && ordered.Any(edition => SameAfterTrim(edition.Author, work.Author))
            ? work.Author
            : source?.Author ?? work.Author;

        string? categories;
        if (!string.IsNullOrWhiteSpace(work.Categories))
        {
            categories = work.Categories;
        }
        else
        {
            // Source edition first, then the remaining editions in earliest-added
            // order; de-duplicate case-insensitively keeping the first spelling.
            var inUnionOrder = new List<BookModel>(ordered.Count);
            if (source is not null)
                inUnionOrder.Add(source);
            inUnionOrder.AddRange(ordered.Where(edition => source is null || edition.Id != source.Id));
            categories = UnionCategories(inUnionOrder);
        }

        return new WorkDetailsValues(
            Title: title,
            Author: author,
            Subtitle: ResolveField(work.Subtitle, edition => edition.Metadata.Subtitle),
            Description: ResolveField(work.Description, edition => edition.Metadata.Description),
            Categories: categories,
            Series: ResolveField(work.Series, edition => edition.Metadata.Series),
            VolumeNumber: ResolveField(work.VolumeNumber, edition => edition.Metadata.VolumeNumber),
            // First published is the work's own fact: an edition's published
            // date says when THAT copy came out (a 2007 Penguin reprint), so it
            // is never used as the book's first publication.
            FirstPublished: string.IsNullOrWhiteSpace(work.FirstPublished) ? null : work.FirstPublished,
            SourceEdition: source);
    }

    /// <summary>
    /// All editions of <paramref name="edition"/>'s work: explicit
    /// <paramref name="editions"/> when the caller loaded them, otherwise the
    /// work's loaded collection, always including the edition itself (a
    /// hand-built model may not have it in the navigation). The current
    /// edition instance wins so its own metadata is what the mapper reads.
    /// </summary>
    public static IReadOnlyList<BookModel> AllEditions(
        BookModel edition,
        IEnumerable<BookModel>? editions = null)
    {
        ArgumentNullException.ThrowIfNull(edition);
        var byId = new Dictionary<Guid, BookModel>();

        if (editions is not null)
        {
            foreach (var candidate in editions)
            {
                if (candidate is not null)
                    byId[candidate.Id] = candidate;
            }
        }

        if (edition.Work?.Books is { Count: > 0 } workBooks)
        {
            foreach (var candidate in workBooks)
            {
                if (candidate is not null)
                    byId.TryAdd(candidate.Id, candidate);
            }
        }

        byId[edition.Id] = edition;
        return byId.Values.ToList();
    }

    /// <summary>A blank edition value never counts as its own exception.</summary>
    public static string? OwnValue(string? editionValue, string? bookValue) =>
        string.IsNullOrWhiteSpace(editionValue)
        || string.Equals(editionValue, bookValue, StringComparison.Ordinal)
            ? null
            : editionValue;

    private static bool SameAfterTrim(string? left, string? right) =>
        string.Equals(left?.Trim(), right?.Trim(), StringComparison.Ordinal);

    private static string? UnionCategories(IReadOnlyList<BookModel> editions)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var parts = new List<string>();
        foreach (var edition in editions)
        {
            var raw = edition.Metadata.Categories;
            if (string.IsNullOrWhiteSpace(raw))
                continue;

            foreach (var part in raw.Split(
                ',',
                StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                if (part.Length > 0 && seen.Add(part))
                    parts.Add(part);
            }
        }

        return parts.Count == 0 ? null : string.Join(", ", parts);
    }
}

/// <summary>
/// Batch-loads sibling editions for resolvers and serializers, never one query
/// per book. The read shape leaves the large locations cache behind.
/// </summary>
public static class WorkEditionsQuery
{
    public static Task<List<BookModel>> ForWorkAsync(
        NostosDbContext db,
        Guid workId,
        CancellationToken ct = default) =>
        ForWorksAsync(db, [workId], ct);

    public static Task<List<BookModel>> ForWorksAsync(
        NostosDbContext db,
        IReadOnlyCollection<Guid> workIds,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        if (workIds.Count == 0)
            return Task.FromResult(new List<BookModel>());

        var ids = workIds.Where(id => id != Guid.Empty).Distinct().ToList();
        if (ids.Count == 0)
            return Task.FromResult(new List<BookModel>());

        return db.Books.AsNoTracking()
            .Where(book => ids.Contains(book.WorkId))
            .Select(BookReadShapes.WithoutLocations)
            .ToListAsync(ct);
    }
}
