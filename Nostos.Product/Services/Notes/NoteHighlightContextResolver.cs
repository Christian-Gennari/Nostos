using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Product.BookText;

namespace Nostos.Backend.Services.Notes;

/// <summary>
/// Up to one sentence immediately before and after a highlight in its book's
/// indexed text (issue #1890). Either side is null when unavailable.
/// </summary>
public sealed record NoteHighlightContext(string? Before, string? After);

/// <summary>
/// Resolves surrounding sentences for a bounded slice of highlight search hits
/// from <see cref="IBookTextIndex"/> (issue #1890). Reuses the existing book
/// text index without any schema changes or extra dependencies; books whose
/// text is not <see cref="BookTextIngestionStatus.Ready"/> (such as paper
/// books) are skipped with no index queries.
/// </summary>
public sealed partial class NoteHighlightContextResolver(
    IBookTextIndex index,
    TimeSpan? searchBudget = null)
{
    public const int MaxContextChars = 160;

    /// <summary>
    /// A side shorter than this many words is noise, not context: a lone
    /// closing quote mark, or the "But" that starts the highlight's own sentence.
    /// </summary>
    public const int MinContextWords = 3;
    public const int MaxIndexSearchesPerRequest = 20;
    public static readonly TimeSpan DefaultSearchBudget = TimeSpan.FromMilliseconds(750);
    private const int QueryTokenCount = 3;
    private const int CandidateLimitPerNote = 8;

    private readonly TimeSpan _searchBudget = searchBudget ?? DefaultSearchBudget;

    private static readonly char[] SentenceEndChars = ['.', '!', '?', '…'];
    private static readonly char[] ClosingPunctuation = ['"', '\'', '”', '’', '»', ')', ']'];

    public async Task<IReadOnlyDictionary<Guid, NoteHighlightContext>> ResolveAsync(
        IReadOnlyList<NoteModel> notes,
        CancellationToken ct = default)
    {
        var stopwatch = Stopwatch.StartNew();
        var result = new Dictionary<Guid, NoteHighlightContext>();
        if (notes.Count == 0)
            return result;

        var eligible = new List<EligibleNote>();
        foreach (var note in notes)
        {
            if (note.IsPassage() || string.IsNullOrWhiteSpace(note.SelectedText))
                continue;

            var expanded = TextLigatures.Expand(note.SelectedText)?.Trim();
            if (string.IsNullOrEmpty(expanded))
                continue;

            var dehyphenated = Dehyphenate(expanded).Text;
            var tokens = QuoteMatcher.Tokenize(dehyphenated);
            if (tokens.Count == 0)
                continue;

            eligible.Add(new EligibleNote(note, dehyphenated, tokens));
        }

        if (eligible.Count == 0)
            return result;

        var bookIds = eligible.Select(item => item.Note.BookId).Distinct().ToList();
        var states = await index.GetStatesAsync(bookIds, ct);
        var readyBooks = new HashSet<Guid>(
            states
                .Where(state => state.Status == BookTextIngestionStatus.Ready
                    && !string.IsNullOrEmpty(state.SourceSha256)
                    && !string.IsNullOrEmpty(state.ExtractorVersion))
                .Select(state => state.BookId));

        if (readyBooks.Count == 0)
            return result;

        var candidatesByNote = new Dictionary<Guid, List<BookTextIndexedChunk>>();
        var neighborQueries = new List<BookTextNeighborQuery>();
        var searchCache = new Dictionary<(Guid BookId, string Query), IReadOnlyList<BookTextSearchHit>>();

        foreach (var item in eligible)
        {
            if (!readyBooks.Contains(item.Note.BookId))
                continue;

            if (stopwatch.Elapsed >= _searchBudget)
                break;

            var longest = DistinctLongestTokens(item.Tokens);
            var primaryQuery = BuildTokenQuery(longest, offset: 0);
            var hits = await SearchWithBudgetAsync(item.Note.BookId, primaryQuery, searchCache, stopwatch, ct);

            if (hits is { Count: 0 } && longest.Count > QueryTokenCount && stopwatch.Elapsed < _searchBudget)
            {
                var nextQuery = BuildTokenQuery(longest, offset: QueryTokenCount);
                hits = await SearchWithBudgetAsync(item.Note.BookId, nextQuery, searchCache, stopwatch, ct);
            }

            if (hits is not { Count: > 0 })
                continue;

            var chunks = hits
                .Select(hit => hit.Chunk)
                .GroupBy(chunk => (chunk.SourceSha256, chunk.ExtractorVersion, chunk.Ordinal))
                .Select(group => group.First())
                .ToList();

            candidatesByNote[item.Note.Id] = chunks;
            foreach (var chunk in chunks)
            {
                neighborQueries.Add(new BookTextNeighborQuery(
                    chunk.BookId,
                    chunk.SourceSha256,
                    chunk.ExtractorVersion,
                    chunk.Ordinal));
            }
        }

        if (candidatesByNote.Count == 0)
            return result;

        var loadedNeighbors = await index.GetNeighborsManyAsync(neighborQueries, radius: 1, ct);
        var chunkMap = new Dictionary<(Guid BookId, string Sha, string Version, int Ordinal), BookTextIndexedChunk>();
        foreach (var list in candidatesByNote.Values)
        {
            foreach (var chunk in list)
                chunkMap.TryAdd((chunk.BookId, chunk.SourceSha256, chunk.ExtractorVersion, chunk.Ordinal), chunk);
        }
        foreach (var chunk in loadedNeighbors)
            chunkMap[(chunk.BookId, chunk.SourceSha256, chunk.ExtractorVersion, chunk.Ordinal)] = chunk;

        foreach (var item in eligible)
        {
            if (!candidatesByNote.TryGetValue(item.Note.Id, out var candidates))
                continue;

            var context = ResolveForNote(item, candidates, chunkMap);
            if (context is not null && (context.Before is not null || context.After is not null))
                result[item.Note.Id] = context;
        }

        return result;
    }

    private async Task<IReadOnlyList<BookTextSearchHit>?> SearchWithBudgetAsync(
        Guid bookId,
        string query,
        Dictionary<(Guid BookId, string Query), IReadOnlyList<BookTextSearchHit>> cache,
        Stopwatch stopwatch,
        CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(query))
            return null;

        var key = (bookId, query);
        if (cache.TryGetValue(key, out var cached))
            return cached;

        if (cache.Count >= MaxIndexSearchesPerRequest || stopwatch.Elapsed >= _searchBudget)
            return null;

        var hits = await index.SearchAsync(query, [bookId], CandidateLimitPerNote, ct);
        cache[key] = hits;
        return hits;
    }

    private static List<string> DistinctLongestTokens(IReadOnlyList<QuoteToken> tokens)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var distinct = new List<string>(tokens.Count);
        foreach (var token in tokens)
        {
            if (seen.Add(token.Value))
                distinct.Add(token.Value);
        }

        return distinct
            .OrderByDescending(word => word.Length)
            .ToList();
    }

    private static string BuildTokenQuery(IReadOnlyList<string> longestDistinctTokens, int offset) =>
        string.Join(' ', longestDistinctTokens.Skip(offset).Take(QueryTokenCount));

    private static NoteHighlightContext? ResolveForNote(
        EligibleNote item,
        IReadOnlyList<BookTextIndexedChunk> candidates,
        Dictionary<(Guid BookId, string Sha, string Version, int Ordinal), BookTextIndexedChunk> chunkMap)
    {
        var pdfPageHint = ParsePdfPageHint(item.Note);
        var epubSpineHint = ParseEpubSpineHint(item.Note);

        SpanCandidate? best = null;

        foreach (var revision in candidates.GroupBy(chunk => (chunk.SourceSha256, chunk.ExtractorVersion)))
        {
            var ordinals = new SortedSet<int>();
            foreach (var chunk in revision)
            {
                for (var ordinal = chunk.Ordinal - 1; ordinal <= chunk.Ordinal + 1; ordinal++)
                {
                    if (chunkMap.ContainsKey((item.Note.BookId, revision.Key.SourceSha256, revision.Key.ExtractorVersion, ordinal)))
                        ordinals.Add(ordinal);
                }
            }

            foreach (var run in SplitContiguousRuns(ordinals, item.Note.BookId, revision.Key.SourceSha256, revision.Key.ExtractorVersion, chunkMap))
            {
                var window = QuoteWindow.Join(run);
                var (dehyphenatedText, rawIndexMap) = Dehyphenate(window.Text);
                var spans = FindHighlightSpans(dehyphenatedText, item.ExpandedText, item.Tokens);
                foreach (var (start, end, exact) in spans)
                {
                    var rawOffset = rawIndexMap.Count > 0
                        ? rawIndexMap[Math.Clamp(start, 0, rawIndexMap.Count - 1)]
                        : 0;
                    var distance = AnchorDistance(window, run, rawOffset, pdfPageHint, epubSpineHint);
                    var candidate = new SpanCandidate(dehyphenatedText, start, end, exact, distance);
                    if (best is null || IsBetter(candidate, best.Value))
                        best = candidate;
                }
            }
        }

        if (best is not { } match)
            return null;

        var before = ExtractSentenceBefore(match.Text, match.Start);
        var after = ExtractSentenceAfter(match.Text, match.End);
        return before is null && after is null ? null : new NoteHighlightContext(before, after);
    }

    private static bool IsBetter(SpanCandidate candidate, SpanCandidate current)
    {
        if (candidate.AnchorDistance != current.AnchorDistance)
            return candidate.AnchorDistance < current.AnchorDistance;
        if (candidate.Exact != current.Exact)
            return candidate.Exact;
        return false;
    }

    private static List<List<BookTextIndexedChunk>> SplitContiguousRuns(
        SortedSet<int> ordinals,
        Guid bookId,
        string sha,
        string version,
        Dictionary<(Guid BookId, string Sha, string Version, int Ordinal), BookTextIndexedChunk> chunkMap)
    {
        var runs = new List<List<BookTextIndexedChunk>>();
        List<BookTextIndexedChunk>? current = null;
        var previousOrdinal = int.MinValue;

        foreach (var ordinal in ordinals)
        {
            var chunk = chunkMap[(bookId, sha, version, ordinal)];
            if (current is null || ordinal != previousOrdinal + 1)
            {
                current = [];
                runs.Add(current);
            }
            current.Add(chunk);
            previousOrdinal = ordinal;
        }

        return runs;
    }

    private static List<(int Start, int End, bool Exact)> FindHighlightSpans(
        string windowText,
        string expandedHighlight,
        IReadOnlyList<QuoteToken> highlightTokens)
    {
        var spans = FindNormalizedExactSpans(windowText, expandedHighlight);
        if (spans.Count > 0)
            return spans;

        return FindPhraseSpans(windowText, expandedHighlight, highlightTokens);
    }

    private static List<(int Start, int End, bool Exact)> FindNormalizedExactSpans(
        string windowText,
        string expandedHighlight)
    {
        var needle = CollapseWhitespace(expandedHighlight);
        if (string.IsNullOrEmpty(needle))
            return [];

        var (normalized, indexMap) = NormalizeWithIndexMap(windowText);
        if (normalized.Length == 0)
            return [];

        var checkLeftBoundary = char.IsLetterOrDigit(needle[0]);
        var checkRightBoundary = char.IsLetterOrDigit(needle[^1]);

        var results = new List<(int Start, int End, bool Exact)>();
        var cursor = 0;
        while (cursor < normalized.Length)
        {
            var at = normalized.IndexOf(needle, cursor, StringComparison.OrdinalIgnoreCase);
            if (at < 0)
                break;

            var end = at + needle.Length;
            var leftOk = !checkLeftBoundary || at == 0 || !char.IsLetterOrDigit(normalized[at - 1]);
            var rightOk = !checkRightBoundary || end == normalized.Length || !char.IsLetterOrDigit(normalized[end]);
            if (leftOk && rightOk)
            {
                var rawStart = indexMap[at];
                var rawEnd = indexMap[end - 1] + 1;
                results.Add((rawStart, rawEnd, true));
            }
            cursor = at + 1;
        }

        return results;
    }

    private static List<(int Start, int End, bool Exact)> FindPhraseSpans(
        string windowText,
        string expandedHighlight,
        IReadOnlyList<QuoteToken> highlightTokens)
    {
        var count = highlightTokens.Count;
        if (count == 0)
            return [];

        IReadOnlyList<QuoteToken> startPhrase;
        IReadOnlyList<QuoteToken> endPhrase;
        if (count == 1)
        {
            startPhrase = highlightTokens;
            endPhrase = highlightTokens;
        }
        else if (count <= 12)
        {
            var half = Math.Max(1, count / 2);
            startPhrase = highlightTokens.Take(half).ToList();
            endPhrase = highlightTokens.Skip(count - half).ToList();
        }
        else
        {
            startPhrase = highlightTokens.Take(6).ToList();
            endPhrase = highlightTokens.Skip(count - 6).ToList();
        }

        var maxChars = (expandedHighlight.Length * 3 / 2) + 200;
        return QuoteMatcher.FindSpans(windowText, startPhrase, endPhrase, maxChars)
            .Select(span => (span.Start, span.End, false))
            .ToList();
    }

    /// <summary>
    /// Removes a line-break hyphen (<c>-</c> or soft hyphen U+00AD) directly
    /// after a letter and followed by whitespace containing a line break and a
    /// lowercase letter, together with that whitespace. Returns an index map
    /// back to raw offsets in <paramref name="value"/>.
    /// </summary>
    internal static (string Text, List<int> RawIndexMap) Dehyphenate(string value)
    {
        var builder = new StringBuilder(value.Length);
        var map = new List<int>(value.Length);

        for (var i = 0; i < value.Length; i++)
        {
            var ch = value[i];
            if ((ch == '-' || ch == '\u00AD') && i > 0 && char.IsLetter(value[i - 1]))
            {
                var j = i + 1;
                var hasLineBreak = false;
                while (j < value.Length && char.IsWhiteSpace(value[j]))
                {
                    if (value[j] is '\n' or '\r')
                        hasLineBreak = true;
                    j++;
                }

                if (hasLineBreak && j < value.Length && char.IsLower(value[j]))
                {
                    i = j - 1;
                    continue;
                }
            }

            builder.Append(ch);
            map.Add(i);
        }

        return (builder.ToString(), map);
    }

    private static int AnchorDistance(
        QuoteWindow window,
        IReadOnlyList<BookTextIndexedChunk> run,
        int offset,
        int? pdfPageHint,
        int? epubSpineHint)
    {
        if (pdfPageHint is null && epubSpineHint is null)
            return int.MaxValue;

        var chunkIndex = window.ChunkAt(offset);
        var within = offset - window.Starts[chunkIndex];
        var segments = run[chunkIndex].SourceSegments;
        var segment = segments.FirstOrDefault(
            candidate => within >= candidate.TextStart && within < candidate.TextStart + candidate.TextLength)
            ?? segments.FirstOrDefault();

        return segment?.Locator switch
        {
            PdfBookTextSourceLocator pdf when pdfPageHint is { } page =>
                Math.Abs(pdf.PageIndex - (page - 1)),
            EpubBookTextSourceLocator epub when epubSpineHint is { } spine =>
                Math.Abs(epub.SpineIndex - spine),
            _ => int.MaxValue,
        };
    }

    private static int? ParsePdfPageHint(NoteModel note)
    {
        if (string.Equals(note.SourceAnchorKind, NoteAnchors.PdfPage, StringComparison.OrdinalIgnoreCase)
            && int.TryParse(note.SourceAnchorValue?.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var page)
            && page >= 1)
        {
            return page;
        }

        return NoteAnchors.PageFromLocation(note.CfiRange);
    }

    /// <summary>
    /// Extracts the 0-based raw spine index from an epub.js CFI such as
    /// <c>epubcfi(/6/14[id]!/4/2/1:23)</c> -> <c>(14 / 2) - 1 = 6</c>.
    /// </summary>
    private static int? ParseEpubSpineHint(NoteModel note)
    {
        var candidate = note.CfiRange?.Trim();
        if (string.IsNullOrEmpty(candidate) || !candidate.StartsWith("epubcfi(", StringComparison.Ordinal))
            candidate = note.SourceAnchorValue?.Trim();
        if (string.IsNullOrEmpty(candidate))
            return null;

        var match = EpubSpineStepRegex().Match(candidate);
        if (!match.Success)
            return null;

        if (int.TryParse(match.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var step)
            && step >= 2
            && step % 2 == 0)
        {
            return (step / 2) - 1;
        }

        return null;
    }

    internal static string? ExtractSentenceBefore(string text, int spanStart)
    {
        var end = Math.Clamp(spanStart, 0, text.Length);
        while (end > 0 && char.IsWhiteSpace(text[end - 1]))
            end--;
        if (end == 0)
            return null;

        // Skip terminal punctuation that ends this preceding sentence so we
        // walk back to the boundary before it instead of stopping immediately.
        var cursor = end - 1;
        while (cursor >= 0 && IsClosingPunctuation(text[cursor]))
            cursor--;
        while (cursor >= 0 && IsSentenceEnd(text[cursor]))
            cursor--;

        var sentenceStart = 0;
        for (var i = cursor; i >= 0; i--)
        {
            if (text[i] == '\n' && i > 0 && text[i - 1] == '\n')
            {
                sentenceStart = i + 1;
                break;
            }

            if (IsSentenceEnd(text[i]))
            {
                var after = i + 1;
                while (after < end && IsClosingPunctuation(text[after]))
                    after++;
                if (after < end && char.IsWhiteSpace(text[after]))
                {
                    sentenceStart = after + 1;
                    break;
                }
            }
        }

        var normalized = CollapseWhitespace(text[sentenceStart..end]);
        if (!IsUsefulContext(normalized))
            return null;

        return TruncateStart(normalized, MaxContextChars);
    }

    internal static string? ExtractSentenceAfter(string text, int spanEnd)
    {
        var start = Math.Clamp(spanEnd, 0, text.Length);
        while (start < text.Length && char.IsWhiteSpace(text[start]))
            start++;

        // If the highlight stopped right before its own closing punctuation
        // (e.g. a user selected up to the last word without the period), step
        // past that punctuation so the following sentence starts cleanly.
        if (start < text.Length && (IsSentenceEnd(text[start]) || IsClosingPunctuation(text[start])))
        {
            var probe = start;
            while (probe < text.Length && (IsSentenceEnd(text[probe]) || IsClosingPunctuation(text[probe])))
                probe++;
            if (probe >= text.Length)
                return null;
            if (char.IsWhiteSpace(text[probe]))
            {
                start = probe;
                while (start < text.Length && char.IsWhiteSpace(text[start]))
                    start++;
            }
        }

        if (start >= text.Length)
            return null;

        var sentenceEnd = text.Length;
        for (var i = start; i < text.Length; i++)
        {
            if (text[i] == '\n' && i + 1 < text.Length && text[i + 1] == '\n')
            {
                sentenceEnd = i;
                break;
            }

            if (IsSentenceEnd(text[i]))
            {
                var after = i + 1;
                while (after < text.Length && IsClosingPunctuation(text[after]))
                    after++;
                if (after >= text.Length || char.IsWhiteSpace(text[after]))
                {
                    sentenceEnd = after;
                    break;
                }
            }
        }

        var normalized = CollapseWhitespace(text[start..sentenceEnd]);
        if (!IsUsefulContext(normalized))
            return null;

        return TruncateEnd(normalized, MaxContextChars);
    }

    private static string TruncateStart(string value, int maxChars)
    {
        if (value.Length <= maxChars)
            return value;

        var sliceStart = value.Length - (maxChars - 1);
        var space = value.IndexOf(' ', sliceStart);
        if (space >= 0 && space < value.Length - 1)
            sliceStart = space + 1;

        var trimmed = value[sliceStart..].TrimStart();
        return trimmed.Length == 0 ? value : "…" + trimmed;
    }

    private static string TruncateEnd(string value, int maxChars)
    {
        if (value.Length <= maxChars)
            return value;

        var sliceEnd = maxChars - 1;
        var space = value.LastIndexOf(' ', sliceEnd);
        if (space > 0)
            sliceEnd = space;

        var trimmed = value[..sliceEnd].TrimEnd();
        return trimmed.Length == 0 ? value : trimmed + "…";
    }

    private static bool IsUsefulContext(string value) =>
        !string.IsNullOrEmpty(value) && QuoteMatcher.Tokenize(value).Count >= MinContextWords;

    private static bool IsSentenceEnd(char ch) => Array.IndexOf(SentenceEndChars, ch) >= 0;

    private static bool IsClosingPunctuation(char ch) => Array.IndexOf(ClosingPunctuation, ch) >= 0;

    private static string CollapseWhitespace(string value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return string.Empty;

        var builder = new StringBuilder(value.Length);
        var inSpace = false;
        foreach (var ch in value)
        {
            if (char.IsWhiteSpace(ch))
            {
                if (builder.Length > 0)
                    inSpace = true;
                continue;
            }

            if (inSpace)
            {
                builder.Append(' ');
                inSpace = false;
            }

            builder.Append(ch);
        }

        return builder.ToString();
    }

    private static (string Normalized, List<int> IndexMap) NormalizeWithIndexMap(string value)
    {
        var builder = new StringBuilder(value.Length);
        var map = new List<int>(value.Length);
        var pendingSpaceIndex = -1;

        for (var i = 0; i < value.Length; i++)
        {
            var ch = value[i];
            if (char.IsWhiteSpace(ch))
            {
                if (builder.Length > 0 && pendingSpaceIndex < 0)
                    pendingSpaceIndex = i;
                continue;
            }

            if (pendingSpaceIndex >= 0)
            {
                builder.Append(' ');
                map.Add(pendingSpaceIndex);
                pendingSpaceIndex = -1;
            }

            builder.Append(ch);
            map.Add(i);
        }

        return (builder.ToString(), map);
    }

    [GeneratedRegex(@"^epubcfi\(/\d+/(\d+)")]
    private static partial Regex EpubSpineStepRegex();

    private sealed record EligibleNote(
        NoteModel Note,
        string ExpandedText,
        IReadOnlyList<QuoteToken> Tokens);

    private readonly record struct SpanCandidate(
        string Text,
        int Start,
        int End,
        bool Exact,
        int AnchorDistance);
}
