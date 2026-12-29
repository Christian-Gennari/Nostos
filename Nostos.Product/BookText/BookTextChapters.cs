using Microsoft.Extensions.Logging;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Notes;
using Nostos.Product.Storage;

namespace Nostos.Product.BookText;

/// <summary>
/// Names the chapter of EPUB text the extractor found no heading for: a file
/// whose title is a styled paragraph rather than an h1-h6 has an empty heading
/// path, so a citation had no location and a chapter the user named could not
/// match it. The book's table of contents names it instead. Read when asked, so
/// books already indexed gain it without being indexed again.
/// </summary>
public sealed class BookTextChapters(
    IBookAssetStorage storage,
    EpubChapterCache cache,
    ILogger<BookTextChapters>? logger = null,
    IProductScratchStorage? scratch = null)
{
    private const long MaxFileBytes = 100 * 1024 * 1024;
    private readonly Dictionary<Guid, EpubChapters> _books = [];

    /// <summary>The headings as they are, or the contents' chapter when there are none.</summary>
    public async Task<IReadOnlyList<string>> HeadingsAsync(
        Guid bookId,
        IReadOnlyList<string> headings,
        BookTextSourceLocator? locator,
        CancellationToken ct)
    {
        if (headings.Any(heading => !string.IsNullOrWhiteSpace(heading))
            || locator is not EpubBookTextSourceLocator epub)
        {
            return headings;
        }

        if (!_books.TryGetValue(bookId, out var chapters))
            _books[bookId] = chapters = await LoadAsync(bookId, ct);
        return chapters.AtSection(epub.SpineIndex) is { } title ? [title] : headings;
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

            var key = EpubChapterCache.Key(bookId, info);
            if (cache.Get(key) is { } known)
                return known;

            var chapters = await EpubSections.ReadStoredAsync(storage, bookId, EpubChapters.Read, EpubChapters.None, scratch, ct);
            cache.Set(key, chapters);
            return chapters;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // The passage is true without its chapter.
            logger?.LogWarning(ex, "Could not read the chapters of book {BookId}.", bookId);
            return EpubChapters.None;
        }
    }
}
