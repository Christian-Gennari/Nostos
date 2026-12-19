using System.Collections.Concurrent;
using Microsoft.Extensions.Logging;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Notes;
using Nostos.Product.Storage;

namespace Nostos.Backend.Integrations.Mcp;

/// <summary>
/// The chapters of the EPUBs read most recently, kept for the process. The key
/// holds the stored file's own version, so a replaced file is read again.
/// </summary>
internal sealed class McpChapterCache
{
    private const int Capacity = 256;
    private readonly ConcurrentDictionary<string, EpubChapters> _books = new(StringComparer.Ordinal);

    public static string Key(Guid bookId, StoredAssetInfo info) =>
        $"{bookId:N}:{info.EntityTag}:{info.Length}:{info.LastModified.UtcTicks}";

    public EpubChapters? Get(string key) => _books.GetValueOrDefault(key);

    public void Set(string key, EpubChapters chapters)
    {
        if (_books.Count >= Capacity)
            _books.Clear();
        _books[key] = chapters;
    }
}

/// <summary>
/// The chapter an EPUB note is in, for its citation (issue #1952). Scoped to
/// one request: each book is looked up once however many of its notes are
/// cited, and only when a note has a place that could name a chapter.
/// </summary>
internal sealed class McpChapters(
    IBookAssetStorage storage,
    McpChapterCache cache,
    ILogger<McpChapters> logger,
    IProductScratchStorage? scratch = null)
{
    /// <summary>
    /// A topic's notes can come from a hundred books. One request reads at most
    /// this many files that are not cached; a note past it has no chapter.
    /// </summary>
    internal const int MaxFilesRead = 12;

    /// <summary>A larger EPUB is not copied out of storage for a citation.</summary>
    internal const long MaxFileBytes = 100 * 1024 * 1024;

    private readonly Dictionary<Guid, EpubChapters> _books = [];
    private int _filesRead;

    /// <summary>
    /// The CFI that says for certain where a note's words are, or null. The
    /// Studio's rule (a verified <c>epub_cfi</c>), and one more: a quote with no
    /// location in the book has as its anchor the page the reader was on when
    /// Ask Nostos kept it, which is not where the quote stands.
    /// </summary>
    internal static string? CertainCfi(McpNotePlace place)
    {
        if (!place.Verified || !string.Equals(place.Kind?.Trim(), NoteAnchors.EpubCfi, StringComparison.OrdinalIgnoreCase))
            return null;
        if (!string.IsNullOrWhiteSpace(place.CfiRange))
            return place.CfiRange.Trim();
        return place.IsPassage || !place.HasQuote ? place.Value?.Trim() : null;
    }

    public async Task<string?> ChapterAsync(Guid bookId, McpNotePlace place, CancellationToken ct)
    {
        if (CertainCfi(place) is not { } cfi)
            return null;
        if (!_books.TryGetValue(bookId, out var chapters))
            _books[bookId] = chapters = await LoadAsync(bookId, ct);
        return chapters.At(cfi);
    }

    private async Task<EpubChapters> LoadAsync(Guid bookId, CancellationToken ct)
    {
        try
        {
            if (await storage.GetBookFileInfoAsync(bookId, ct) is not { } info
                || !string.Equals(Path.GetExtension(info.FileName), ".epub", StringComparison.OrdinalIgnoreCase)
                || info.Length > MaxFileBytes)
            {
                return EpubChapters.None;
            }

            var key = McpChapterCache.Key(bookId, info);
            if (cache.Get(key) is { } known)
                return known;
            if (_filesRead >= MaxFilesRead)
                return EpubChapters.None;

            _filesRead++;
            var chapters = await EpubSections.ReadStoredAsync(storage, bookId, EpubChapters.Read, EpubChapters.None, scratch, ct);
            cache.Set(key, chapters);
            return chapters;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The citation is true without its chapter, and a note that was
            // just saved or changed must not be answered as a failure.
            logger.LogWarning(ex, "Could not read the chapters of book {BookId} for a citation.", bookId);
            return EpubChapters.None;
        }
    }
}

/// <summary>What a note stores about where it is, as far as its citation needs it.</summary>
internal sealed record McpNotePlace(
    string? Kind,
    string? Value,
    bool Verified,
    string? CfiRange,
    bool HasQuote,
    bool IsPassage);
