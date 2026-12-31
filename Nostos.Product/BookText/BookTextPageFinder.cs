using Nostos.Backend.Services.Library;
using Nostos.Shared.Dtos;

namespace Nostos.Product.BookText;

/// <summary>
/// Finds the place in a book's own text that a photographed page shows (issue
/// #2078). The page arrives as rough text recognition: good enough to
/// recognise the page, not good enough to quote. The words that are kept come
/// from the edition, so a misread letter never reaches a quote.
/// </summary>
public interface IBookTextPageFinder
{
    Task<BookTextPageFindResult> FindAsync(Guid bookId, string recognisedText, CancellationToken ct = default);
}

public enum BookTextPageFindStatus
{
    Found,
    /// <summary>
    /// There is text to search, but this page is not in it: another
    /// translation, another book, or a photo that could not be read.
    /// </summary>
    NotFound,
    /// <summary>A digital edition exists, but its text is not ready yet.</summary>
    TextNotReady,
    /// <summary>Neither the book nor another edition of it has text to search.</summary>
    NoDigitalEdition,
    BookNotFound,
}

public sealed record BookTextPageFindResult(BookTextPageFindStatus Status, BookTextPage? Page = null);

/// <summary>One sentence of the found text, and whether the photographed page holds it.</summary>
public sealed record BookTextPageSentence(string Text, bool OnPage, bool StartsParagraph);

/// <summary>The found page, with a little text on either side of it for a passage that runs over.</summary>
public sealed class BookTextPage
{
    private readonly QuoteWindow _window;
    private readonly IReadOnlyList<BookTextIndexedChunk> _chunks;
    private readonly IReadOnlyList<SentenceSpan> _spans;

    internal BookTextPage(
        Guid sourceBookId,
        double confidence,
        QuoteWindow window,
        IReadOnlyList<BookTextIndexedChunk> chunks,
        IReadOnlyList<SentenceSpan> spans,
        int pageStart,
        int pageEnd)
    {
        SourceBookId = sourceBookId;
        Confidence = confidence;
        _window = window;
        _chunks = chunks;
        _spans = spans;
        Sentences = spans
            .Select(span => new BookTextPageSentence(
                QuoteMatcher.Clean(window.Text[span.Start..span.End]),
                IsOn(span, pageStart, pageEnd),
                span.StartsParagraph))
            .ToList();
    }

    /// <summary>
    /// A running header or a page number counts as words of the page and moves
    /// its estimated edge a little into the neighbouring sentence, so a
    /// sentence is on the page only when a real part of it is.
    /// </summary>
    internal static bool IsOn(SentenceSpan span, int pageStart, int pageEnd)
    {
        var shared = Math.Min(span.End, pageEnd) - Math.Max(span.Start, pageStart);
        return shared > 0 && shared >= Math.Min((span.End - span.Start) / 2, 60);
    }

    public Guid SourceBookId { get; }

    /// <summary>The share of the recognised page that the edition also has, 0 to 1.</summary>
    public double Confidence { get; }

    public IReadOnlyList<BookTextPageSentence> Sentences { get; }

    /// <summary>The book's exact words from one sentence to another (0-based, inclusive), or null out of range.</summary>
    public BookTextResolvedQuote? Quote(int first, int last)
    {
        if (first < 0 || last < first || last >= _spans.Count)
            return null;

        var start = _spans[first].Start;
        var end = _spans[last].End;
        return new BookTextResolvedQuote(
            SourceBookId,
            QuoteMatcher.Clean(_window.Text[start..end]),
            _window.PdfPageOf(_chunks, start, end));
    }
}

public sealed class BookTextPageFinder(IBookTextIndex index, ILibraryService library) : IBookTextPageFinder
{
    /// <summary>Fewer recognised words than this cannot tell one page from another.</summary>
    public const int MinWords = 12;

    /// <summary>
    /// The share of the page's three-word runs the edition must hold. Poor
    /// recognition still keeps a good part of them; another translation of the
    /// same book keeps almost none.
    /// </summary>
    public const double MinConfidence = 0.25;

    private const int RunLength = 3;
    private const int Probes = 6;
    private const int ProbeWords = 12;
    private const int HitsPerProbe = 6;
    private const int MaxPlaces = 6;
    private const int NeighborRadius = 2;
    private const int ContextSentences = 3;

    public async Task<BookTextPageFindResult> FindAsync(
        Guid bookId,
        string recognisedText,
        CancellationToken ct = default)
    {
        if ((await library.GetBookAsync(bookId, ct)).Data is not BookDto book)
            return new(BookTextPageFindStatus.BookNotFound);

        var sources = await BookTextEditions.ReadyAsync(index, library, book, ct);
        if (sources.Ready.Count == 0)
        {
            return new(sources.AnyPending
                ? BookTextPageFindStatus.TextNotReady
                : BookTextPageFindStatus.NoDigitalEdition);
        }

        var words = QuoteMatcher.Tokenize(recognisedText).Select(token => token.Value).ToList();
        if (words.Count < MinWords)
            return new(BookTextPageFindStatus.NotFound);

        BookTextPage? best = null;
        foreach (var source in sources.Ready)
        {
            var page = await FindInAsync(source, words, ct);
            if (page is not null && page.Confidence > (best?.Confidence ?? 0))
                best = page;
            // The first edition that clearly holds the page supplies it.
            if (best is { Confidence: >= 0.6 })
                break;
        }

        return best is { Confidence: >= MinConfidence }
            ? new(BookTextPageFindStatus.Found, best)
            : new(BookTextPageFindStatus.NotFound);
    }

    private async Task<BookTextPage?> FindInAsync(BookTextEdition source, List<string> words, CancellationToken ct)
    {
        // Several probes from different parts of the page, each a set of
        // alternatives: a misread word costs one alternative, not the search.
        // "OR" is what one index needs to be told and the other ignores.
        var places = new Dictionary<int, (BookTextIndexedChunk Chunk, double Votes)>();
        foreach (var probe in ProbesOf(words))
        {
            var hits = await index.SearchAsync(string.Join(" OR ", probe), [source.Book.Id], HitsPerProbe, ct);
            for (var rank = 0; rank < hits.Count; rank++)
            {
                var chunk = hits[rank].Chunk;
                var votes = places.TryGetValue(chunk.Ordinal, out var held) ? held.Votes : 0;
                places[chunk.Ordinal] = (chunk, votes + 1.0 / (rank + 1));
            }
        }

        var runs = RunsOf(words);
        BookTextPage? best = null;
        foreach (var (hit, _) in places.Values.OrderByDescending(place => place.Votes).Take(MaxPlaces))
        {
            var chunks = (await index.GetNeighborsAsync(
                    hit.BookId, hit.SourceSha256, hit.ExtractorVersion, hit.Ordinal, NeighborRadius, ct))
                .Append(hit)
                .GroupBy(chunk => chunk.Ordinal)
                .Select(group => group.First())
                .OrderBy(chunk => chunk.Ordinal)
                .ToList();
            var page = Read(source.Book.Id, chunks, words.Count, runs);
            if (page is not null && page.Confidence > (best?.Confidence ?? 0))
                best = page;
        }

        return best;
    }

    private static IEnumerable<IReadOnlyList<string>> ProbesOf(List<string> words)
    {
        var step = Math.Max(ProbeWords, words.Count / Probes);
        for (var at = 0; at < words.Count; at += step)
        {
            // Long words carry the page; "the" and "and" are on every page.
            var probe = words
                .Skip(at)
                .Take(step)
                .Where(word => word.Length >= 4)
                .Distinct(StringComparer.Ordinal)
                .OrderByDescending(word => word.Length)
                .Take(ProbeWords)
                .ToList();
            if (probe.Count > 0)
                yield return probe;
        }
    }

    /// <summary>Every run of three words, with where it first stands.</summary>
    private static Dictionary<string, int> RunsOf(IReadOnlyList<string> words)
    {
        var runs = new Dictionary<string, int>(StringComparer.Ordinal);
        for (var i = 0; i + RunLength <= words.Count; i++)
            runs.TryAdd(RunAt(words, i), i);
        return runs;
    }

    private static string RunAt(IReadOnlyList<string> words, int at) =>
        string.Join(' ', words[at], words[at + 1], words[at + 2]);

    private static BookTextPage? Read(
        Guid bookId,
        IReadOnlyList<BookTextIndexedChunk> chunks,
        int pageWords,
        Dictionary<string, int> runs)
    {
        var window = QuoteWindow.Join(chunks);
        var tokens = QuoteMatcher.Tokenize(window.Text);
        var values = tokens.Select(token => token.Value).ToList();

        // Where the edition says three words the page says too.
        var shared = new List<(int At, string Run)>();
        for (var i = 0; i + RunLength <= values.Count; i++)
        {
            var run = RunAt(values, i);
            if (runs.ContainsKey(run))
                shared.Add((i, run));
        }

        if (shared.Count == 0)
            return null;

        // The page is the stretch of about its own length that shares most.
        var width = Math.Max(pageWords, MinWords) * 5 / 4;
        var (from, to, most) = (0, 0, 0);
        for (int left = 0, right = 0; right < shared.Count; right++)
        {
            while (shared[right].At - shared[left].At > width)
                left++;
            if (right - left + 1 > most)
                (from, to, most) = (left, right, right - left + 1);
        }

        var found = shared.Skip(from).Take(to - from + 1).Select(item => item.Run).Distinct(StringComparer.Ordinal).Count();
        var confidence = (double)found / runs.Count;

        // Misread words at the top or bottom are still on the page: count them
        // back in from the first and last run that did match.
        var firstToken = Math.Max(0, shared[from].At - runs[shared[from].Run]);
        var lastToken = Math.Min(
            tokens.Count - 1,
            shared[to].At + Math.Max(RunLength, pageWords - runs[shared[to].Run]) - 1);
        if (lastToken < firstToken)
            return null;

        var pageStart = tokens[firstToken].Start;
        var pageEnd = tokens[lastToken].End;
        var sentences = SentenceSplitter.Split(window.Text);
        var onPage = sentences.FindIndex(span => BookTextPage.IsOn(span, pageStart, pageEnd));
        var past = sentences.FindLastIndex(span => BookTextPage.IsOn(span, pageStart, pageEnd));
        if (onPage < 0 || past < onPage)
            return null;

        var first = Math.Max(0, onPage - ContextSentences);
        var last = Math.Min(sentences.Count - 1, past + ContextSentences);
        return new BookTextPage(
            bookId, confidence, window, chunks,
            sentences.GetRange(first, last - first + 1), pageStart, pageEnd);
    }
}

internal readonly record struct SentenceSpan(int Start, int End, bool StartsParagraph);

/// <summary>
/// Splits running text into sentences for pointing at, not for grammar: a
/// passage is always a run of them, so a split too many does no harm.
/// </summary>
internal static class SentenceSplitter
{
    /// <summary>A sentence longer than this is also split at its semicolons.</summary>
    private const int LongSentence = 400;

    private const string Closing = "\"'”’»)]";

    private static readonly HashSet<string> Abbreviations = new(StringComparer.OrdinalIgnoreCase)
    {
        "mr", "mrs", "ms", "dr", "st", "prof", "vs", "cf", "etc", "vol", "no", "pp",
    };

    public static List<SentenceSpan> Split(string text)
    {
        var spans = new List<SentenceSpan>();
        var at = 0;
        while (at < text.Length)
        {
            var end = text.IndexOf("\n\n", at, StringComparison.Ordinal);
            if (end < 0)
                end = text.Length;
            Paragraph(text, at, end, spans);
            at = end + 2;
        }

        return spans;
    }

    private static void Paragraph(string text, int from, int to, List<SentenceSpan> spans)
    {
        var start = from;
        var opens = true;
        void Add(int end)
        {
            var (first, last) = (start, end);
            while (first < last && char.IsWhiteSpace(text[first])) first++;
            while (last > first && char.IsWhiteSpace(text[last - 1])) last--;
            if (last > first)
            {
                spans.Add(new SentenceSpan(first, last, opens));
                opens = false;
            }

            start = end;
        }

        for (var i = from; i < to; i++)
        {
            var stop = text[i] is '.' or '!' or '?' or '…';
            var pause = text[i] == ';' && i - start > LongSentence;
            if (!stop && !pause)
                continue;

            var end = i + 1;
            while (end < to && (text[end] is '.' or '!' or '?' or '…' || Closing.Contains(text[end])))
                end++;
            if (end < to && !char.IsWhiteSpace(text[end]))
            {
                i = end - 1;
                continue;
            }

            var next = end;
            while (next < to && char.IsWhiteSpace(text[next]))
                next++;
            // "No!" he said: a small letter carries the sentence on.
            if (stop && next < to && char.IsLower(text[next]))
            {
                i = end - 1;
                continue;
            }

            if (text[i] == '.' && end == i + 1 && IsAbbreviation(text, start, i))
                continue;

            Add(end);
            i = end - 1;
        }

        Add(to);
    }

    private static bool IsAbbreviation(string text, int from, int dot)
    {
        var at = dot;
        while (at > from && char.IsLetter(text[at - 1]))
            at--;
        var word = text[at..dot];
        return word.Length == 1 && word != "I" && char.IsUpper(word[0]) || Abbreviations.Contains(word);
    }
}
