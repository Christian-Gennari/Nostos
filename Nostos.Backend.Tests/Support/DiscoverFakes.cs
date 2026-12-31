using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Services.Discover;
using Nostos.Product.BookText;

namespace Nostos.Backend.Tests.Support;

/// <summary>A library of book text held in memory, for tests that read but never index.</summary>
public sealed class FakeBookTextIndex : IBookTextIndex
{
    private readonly List<BookTextIndexedChunk> _chunks = [];

    public int Searches { get; private set; }

    public void Add(Guid bookId, string text, string? heading = null, BookTextSourceLocator? locator = null)
    {
        _chunks.Add(new BookTextIndexedChunk(
            Guid.NewGuid(), bookId, new string('a', 64), "test", BookTextSourceFormat.Pdf, _chunks.Count, text,
            heading is null ? [] : [heading],
            [new BookTextSourceSegment(0, text.Length, locator ?? new PdfBookTextSourceLocator(11, "12"))]));
    }

    public Task<BookTextIngestionState?> GetStateAsync(Guid bookId, CancellationToken ct = default)
    {
        var count = _chunks.Count(chunk => chunk.BookId == bookId);
        return Task.FromResult(count == 0 ? null : new BookTextIngestionState(
            bookId, BookTextIngestionStatus.Ready, "book.pdf", BookTextSourceFormat.Pdf, new string('a', 64), "test",
            null, null, 1, count, 1000, DateTime.UtcNow));
    }

    public Task<IReadOnlyList<BookTextSearchHit>> SearchAsync(
        string query, IReadOnlyList<Guid> bookIds, int maxCandidates, CancellationToken ct = default)
    {
        Searches++;
        var words = query.Split(' ').Where(word => word != "OR").ToList();
        return Task.FromResult<IReadOnlyList<BookTextSearchHit>>(_chunks
            .Where(chunk => bookIds.Contains(chunk.BookId)
                && words.Any(word => chunk.Text.Contains(word, StringComparison.OrdinalIgnoreCase)))
            .Take(maxCandidates)
            .Select(chunk => new BookTextSearchHit(chunk, 1))
            .ToList());
    }

    public Task EnsureSchemaAsync(CancellationToken ct = default) => Task.CompletedTask;

    public Task ScheduleAsync(Guid bookId, string sourceFileName, BookTextSourceFormat format, CancellationToken ct = default) =>
        Task.CompletedTask;

    public Task<BookTextIngestionWork?> TryClaimNextAsync(TimeSpan staleAfter, CancellationToken ct = default) =>
        Task.FromResult<BookTextIngestionWork?>(null);

    public Task<bool> ReplaceReadyAsync(
        BookTextSourceRevision revision, IReadOnlyList<BookTextIndexedChunk> chunks, long characterCount,
        int expectedAttempt, CancellationToken ct = default) => Task.FromResult(false);

    public Task<bool> MarkFailedAsync(
        Guid bookId, string errorCode, string errorMessage, bool unsupported, int expectedAttempt,
        CancellationToken ct = default) => Task.FromResult(false);

    public Task DeleteBookAsync(Guid bookId, CancellationToken ct = default) => Task.CompletedTask;

    public Task<IReadOnlyList<BookTextIndexedChunk>> GetNeighborsAsync(
        Guid bookId, string sourceSha256, string extractorVersion, int ordinal, int radius, CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyList<BookTextIndexedChunk>>([]);
}

/// <summary>A public catalogue that knows only what a test told it, and never uses the network.</summary>
public sealed class FakeDiscoverCatalog : IDiscoverCatalog
{
    private readonly Dictionary<string, DiscoverFacts> _books = new(StringComparer.Ordinal);
    private readonly Dictionary<string, IReadOnlyList<DiscoverAuthorBook>> _authors = new(StringComparer.Ordinal);

    /// <summary>While true, every lookup is still running.</summary>
    public bool Busy { get; set; }

    /// <summary>While true, a book that was not added is unknown instead of only undescribed.</summary>
    public bool Strict { get; set; }

    public void Add(string title, string author, string? description = null, string? cover = null, int? year = 1970) =>
        _books[BookCitationExtractor.KeyFor(author, title)!] = new DiscoverFacts(
            title, author, year, 240, "9780226025988", cover, "https://openlibrary.org/works/OL1W",
            description, description is null ? null : "Open Library", null);

    public void AddAuthor(string author, params string[] titles) =>
        _authors[author] = titles.Select(title => new DiscoverAuthorBook(title, author, 1920)).ToList();

    public DiscoverLookup? Peek(string title, string author) => Busy ? null : new DiscoverLookup(Known(title, author));

    public bool IsUnknown(string title, string author) => Strict && !Busy && Known(title, author) is null;

    public Task<DiscoverFacts?> FindAsync(string title, string author, CancellationToken ct) =>
        Task.FromResult(Known(title, author));

    public Task<DiscoverFacts> DescribeAsync(DiscoverFacts facts, CancellationToken ct) => Task.FromResult(facts);

    public IReadOnlyList<DiscoverAuthorBook>? PeekAuthor(string author) =>
        Busy ? null : _authors.GetValueOrDefault(author) ?? [];

    public Task SettleAsync(TimeSpan limit, CancellationToken ct) => Task.CompletedTask;

    private DiscoverFacts? Known(string title, string author) =>
        BookCitationExtractor.KeyFor(author, title) is { } key ? _books.GetValueOrDefault(key) : null;
}

public static class DiscoverFakes
{
    public static IServiceCollection AddDiscoverFakes(
        this IServiceCollection services, FakeBookTextIndex index, FakeDiscoverCatalog catalog)
    {
        services.RemoveAll<IBookTextIndex>();
        services.AddSingleton<IBookTextIndex>(index);
        services.RemoveAll<IDiscoverCatalog>();
        services.AddSingleton<IDiscoverCatalog>(catalog);
        services.RemoveAll<DiscoverMentionCache>();
        services.AddSingleton<DiscoverMentionCache>();
        return services;
    }
}
