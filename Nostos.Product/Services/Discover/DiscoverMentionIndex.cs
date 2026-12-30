using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using Nostos.Product.BookText;

namespace Nostos.Backend.Services.Discover;

/// <summary>A book cited by one imported book, and in how many places.</summary>
public sealed record BookMention(CitedBook Book, int Count);

/// <summary>What was found so far, and how many books there were to read.</summary>
public sealed record MentionReading(
    IReadOnlyDictionary<Guid, IReadOnlyList<BookMention>> ByBook,
    int Read,
    int Total)
{
    public bool Complete => Read >= Total;
}

public sealed record LeadQuote(string Text, string From);

/// <summary>
/// Remembers which books each imported book cites. The result depends only on
/// the exact source file and the extractor, so it never goes stale; it is
/// derived data and is read again after a restart.
/// </summary>
public sealed class DiscoverMentionCache
{
    private const int MaxBooks = 2000;
    private const int MaxQuotes = 1000;
    private readonly ConcurrentDictionary<string, LeadQuote?> _quotes = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, IReadOnlyList<BookMention>> _books = new(StringComparer.Ordinal);

    public bool TryGet(string key, out IReadOnlyList<BookMention> mentions) => _books.TryGetValue(key, out mentions!);

    public void Set(string key, IReadOnlyList<BookMention> mentions)
    {
        if (_books.Count >= MaxBooks)
        {
            foreach (var old in _books.Keys.Take(MaxBooks / 4))
                _books.TryRemove(old, out _);
        }

        _books[key] = mentions;
    }

    /// <summary>
    /// The sentence a lead book opens with, or null when no book says anything.
    /// The key names the exact set of the reader's books that were asked.
    /// </summary>
    public bool TryGetQuote(string key, IEnumerable<Guid> bookIds, out LeadQuote? quote) =>
        _quotes.TryGetValue(QuoteKey(key, bookIds), out quote);

    public void SetQuote(string key, IEnumerable<Guid> bookIds, LeadQuote? quote)
    {
        if (_quotes.Count >= MaxQuotes)
            _quotes.Clear();
        _quotes[QuoteKey(key, bookIds)] = quote;
    }

    private static string QuoteKey(string key, IEnumerable<Guid> bookIds)
    {
        var ids = string.Concat(bookIds.Order().Select(id => id.ToString("N")));
        return $"{key}:{Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(ids)))}";
    }
}

/// <summary>Reads the references in the user's imported books from the text index.</summary>
public sealed class DiscoverMentionIndex(IBookTextIndex index, DiscoverMentionCache cache)
{
    /// <summary>
    /// The words of a publication note, so the index returns the notes and
    /// bibliography pages of a book instead of all of it. The capital OR is an
    /// operator to the index, not a word.
    /// </summary>
    private const string ReferenceWords =
        "university OR press OR trans OR london OR york OR penguin OR routledge OR blackwell OR translated"
        + " OR edited OR bibliography OR oxford OR cambridge OR books OR publishers";

    private const int PagesPerBook = 100;

    /// <summary>
    /// Reads the books in the order given until the time is up. Books read
    /// before cost nothing, so asking again always gets further.
    /// </summary>
    public async Task<MentionReading> ReadAsync(
        IReadOnlyList<Guid> bookIds, TimeSpan budget, CancellationToken ct)
    {
        var clock = Stopwatch.StartNew();
        var states = (await index.GetStatesAsync(bookIds, ct))
            .Where(state => state.Status == BookTextIngestionStatus.Ready && state.ChunkCount > 0)
            .ToList();
        var found = new Dictionary<Guid, IReadOnlyList<BookMention>>();
        foreach (var state in states)
        {
            var key = $"{state.BookId:N}:{state.SourceSha256}:{state.ExtractorVersion}:{BookCitationExtractor.Version}";
            if (!cache.TryGet(key, out var mentions))
            {
                if (clock.Elapsed > budget)
                    continue;
                mentions = await ReadBookAsync(state.BookId, ct);
                cache.Set(key, mentions);
            }

            found[state.BookId] = mentions;
        }

        return new MentionReading(found, found.Count, states.Count);
    }

    /// <summary>The passages of these books that match, best first.</summary>
    public Task<IReadOnlyList<BookTextSearchHit>> SearchAsync(
        string words, IReadOnlyList<Guid> bookIds, int limit, CancellationToken ct) =>
        index.SearchAsync(words, bookIds, limit, ct);

    private async Task<IReadOnlyList<BookMention>> ReadBookAsync(Guid bookId, CancellationToken ct)
    {
        var hits = await index.SearchAsync(ReferenceWords, [bookId], PagesPerBook, ct);
        return hits
            .SelectMany(hit => BookCitationExtractor.Extract(hit.Chunk.Text))
            .GroupBy(book => book.Key, StringComparer.Ordinal)
            .Select(group => new BookMention(group.MaxBy(book => book.Author.Length)!, group.Count()))
            .ToList();
    }
}
