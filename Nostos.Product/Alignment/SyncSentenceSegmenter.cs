using Nostos.Product.BookText;

namespace Nostos.Product.Alignment;

/// <summary>
/// One sentence extracted from an EPUB block with exact normalized resource
/// offsets (matching <c>rangeForNormalizedResourceSpan</c>) and tokenized words
/// (excluding ruby reading aids).
/// </summary>
public sealed record SyncBookSentence(
    int Index,
    int SpineIndex,
    string ResourceHref,
    int ResourceStartOffset,
    int ResourceEndOffset,
    int GlobalStartOffset,
    int GlobalEndOffset,
    string Text,
    IReadOnlyList<AlignmentToken> Tokens,
    string? AnchorText = null);

/// <summary>
/// Deterministic sentence segmenter over <see cref="BookTextExtractedDocument"/>
/// EPUB blocks. Preserves exact normalized resource and global offsets so every
/// emitted cue highlights cleanly in the live EPUB DOM without DOM mutation.
/// </summary>
public static class SyncSentenceSegmenter
{
    private const int MaxClauseLength = 240;

    private static readonly HashSet<string> CommonAbbreviations = new(StringComparer.OrdinalIgnoreCase)
    {
        "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "mt",
        "rev", "gen", "col", "lt", "sgt", "capt", "hon",
        "vs", "etc", "eg", "ie", "al", "fig", "no", "vol", "ch", "pp",
        "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
    };

    public static IReadOnlyList<SyncBookSentence> Segment(
        BookTextExtractedDocument document,
        IReadOnlyDictionary<int, IReadOnlyList<BookTextRange>>? readingAids = null)
    {
        ArgumentNullException.ThrowIfNull(document);

        var sentences = new List<SyncBookSentence>();
        var globalOffset = 0;

        foreach (var block in document.Blocks)
        {
            var blockText = block.Text ?? string.Empty;
            var epubLocator = block.SourceSegments
                .Select(seg => seg.Locator)
                .OfType<EpubBookTextSourceLocator>()
                .FirstOrDefault();

            if (epubLocator is not null &&
                epubLocator.StartTextOffset is { } blockResourceStart &&
                blockText.Length > 0)
            {
                IReadOnlyList<BookTextRange>? aids = null;
                readingAids?.TryGetValue(block.Order, out aids);

                foreach (var (localStart, localEnd) in SplitBlockSpans(blockText))
                {
                    var slice = blockText.Substring(localStart, localEnd - localStart);
                    var tokens = TokenizeSlice(slice, localStart, aids);
                    if (tokens.Count == 0)
                        continue;

                    sentences.Add(new SyncBookSentence(
                        Index: sentences.Count,
                        SpineIndex: epubLocator.SpineIndex,
                        ResourceHref: epubLocator.ResourceHref,
                        ResourceStartOffset: checked(blockResourceStart + localStart),
                        ResourceEndOffset: checked(blockResourceStart + localEnd),
                        GlobalStartOffset: checked(globalOffset + localStart),
                        GlobalEndOffset: checked(globalOffset + localEnd),
                        Text: slice,
                        Tokens: tokens));
                }
            }
            else if (block.SourceSegments
                .Select(segment => segment.Locator)
                .OfType<PdfBookTextSourceLocator>()
                .FirstOrDefault() is { } pdfLocator &&
                blockText.Length > 0)
            {
                var pdfResourceStart = pdfLocator.StartTextOffset ?? 0;

                foreach (var (localStart, localEnd) in SplitBlockSpans(blockText))
                {
                    var slice = blockText.Substring(localStart, localEnd - localStart);
                    var tokens = AlignmentTokens.Split(slice);
                    if (tokens.Count == 0)
                        continue;

                    sentences.Add(new SyncBookSentence(
                        Index: sentences.Count,
                        SpineIndex: pdfLocator.PageIndex,
                        ResourceHref: PdfSyncFormat.ResourceHref,
                        ResourceStartOffset: checked(pdfResourceStart + localStart),
                        ResourceEndOffset: checked(pdfResourceStart + localEnd),
                        GlobalStartOffset: checked(globalOffset + localStart),
                        GlobalEndOffset: checked(globalOffset + localEnd),
                        Text: slice,
                        Tokens: tokens,
                        AnchorText: PdfAnchorText(slice)));
                }
            }

            // Same global offset progression as PassageMatcher: block text + 1 separator.
            globalOffset = checked(globalOffset + blockText.Length + 1);
        }

        return sentences;
    }

    internal static string PdfAnchorText(string text) =>
        BookTextNormalization.Normalize(text).Replace('\n', ' ').Trim();

    private static List<AlignmentToken> TokenizeSlice(
        string slice,
        int sliceOffsetInBlock,
        IReadOnlyList<BookTextRange>? aids)
    {
        var tokens = AlignmentTokens.Split(slice);
        if (aids is not { Count: > 0 } || tokens.Count == 0)
            return tokens;

        tokens.RemoveAll(token =>
        {
            var blockPos = sliceOffsetInBlock + token.Index;
            foreach (var aid in aids)
            {
                if (blockPos >= aid.Start && blockPos < aid.Start + aid.Length)
                    return true;
            }
            return false;
        });

        return tokens;
    }

    internal static List<(int Start, int End)> SplitBlockSpans(string text)
    {
        var raw = new List<(int Start, int End)>();
        var start = SkipWhitespace(text, 0);
        if (start >= text.Length)
            return raw;

        var i = start;
        while (i < text.Length)
        {
            var ch = text[i];

            if (IsSentenceTerminator(ch))
            {
                // Advance through repeated terminators (e.g., "?!", "...").
                var termEnd = i + 1;
                while (termEnd < text.Length && IsSentenceTerminator(text[termEnd]))
                    termEnd++;

                // Include trailing closing quotes/brackets immediately attached.
                var closeEnd = termEnd;
                while (closeEnd < text.Length && IsClosingDelimiter(text[closeEnd]))
                    closeEnd++;

                var isBoundary = closeEnd >= text.Length
                    || char.IsWhiteSpace(text[closeEnd])
                    || IsCjkTerminator(ch);

                if (isBoundary &&
                    !IsAbbreviationOrDecimal(text, start, i, termEnd) &&
                    !IsDialogueAttribution(text, termEnd, closeEnd))
                {
                    AddTrimmed(raw, text, start, closeEnd);
                    start = SkipWhitespace(text, closeEnd);
                    i = start;
                    continue;
                }

                i = closeEnd;
                continue;
            }

            i++;
        }

        if (start < text.Length)
        {
            AddTrimmed(raw, text, start, text.Length);
        }

        // Split overly long unpunctuated clauses at natural pauses so highlights stay readable.
        var refined = new List<(int Start, int End)>(raw.Count);
        foreach (var span in raw)
        {
            SplitLongSpan(text, span.Start, span.End, refined);
        }

        return refined;
    }

    private static void SplitLongSpan(
        string text,
        int start,
        int end,
        List<(int Start, int End)> output)
    {
        var cursor = start;
        while (end - cursor > MaxClauseLength)
        {
            var limit = Math.Min(end, cursor + MaxClauseLength);
            var minBreak = cursor + MaxClauseLength / 2;

            var breakAt = FindClauseBreak(text, minBreak, limit);
            if (breakAt <= cursor)
                break;

            AddTrimmed(output, text, cursor, breakAt);
            cursor = SkipWhitespace(text, breakAt);
        }

        if (cursor < end)
        {
            AddTrimmed(output, text, cursor, end);
        }
    }

    private static int FindClauseBreak(string text, int minBreak, int limit)
    {
        // Prefer semicolon / colon / em-dash, then comma, then whitespace.
        for (var i = limit - 1; i >= minBreak; i--)
        {
            if (text[i] is ';' or ':' or '—' or '–' or '；' or '：')
                return i + 1;
        }

        for (var i = limit - 1; i >= minBreak; i--)
        {
            if (text[i] is ',' or '，' or '、')
                return i + 1;
        }

        for (var i = limit - 1; i >= minBreak; i--)
        {
            if (char.IsWhiteSpace(text[i]))
                return i;
        }

        return -1;
    }

    private static bool IsSentenceTerminator(char ch) =>
        ch is '.' or '!' or '?' or '…' or '。' or '！' or '？';

    private static bool IsCjkTerminator(char ch) =>
        ch is '。' or '！' or '？';

    private static bool IsClosingDelimiter(char ch) =>
        ch is '"' or '\'' or '”' or '’' or ')' or ']' or '}' or '»' or '」' or '』' or '》' or '】';

    private static bool IsDialogueAttribution(string text, int termEnd, int closeEnd)
    {
        if (closeEnd <= termEnd)
            return false;

        var next = SkipWhitespace(text, closeEnd);
        return next < text.Length && char.IsLower(text[next]);
    }

    private static bool IsAbbreviationOrDecimal(
        string text,
        int sentenceStart,
        int dotIndex,
        int termEnd)
    {
        if (text[dotIndex] != '.')
            return false;

        // Ellipsis ("...") is not an abbreviation; allow splitting if followed by whitespace + uppercase.
        if (termEnd - dotIndex > 1)
            return false;

        // Decimal number like "3.14"
        if (dotIndex > sentenceStart &&
            dotIndex + 1 < text.Length &&
            char.IsDigit(text[dotIndex - 1]) &&
            char.IsDigit(text[dotIndex + 1]))
        {
            return true;
        }

        // Extract word directly preceding '.'
        var wordStart = dotIndex;
        while (wordStart > sentenceStart && char.IsLetter(text[wordStart - 1]))
            wordStart--;

        var wordLen = dotIndex - wordStart;
        if (wordLen == 0)
            return false;

        // Single-letter initial like "J. K. Rowling"
        if (wordLen == 1 && char.IsUpper(text[wordStart]))
            return true;

        var word = text.Substring(wordStart, wordLen);
        return CommonAbbreviations.Contains(word);
    }

    private static int SkipWhitespace(string text, int index)
    {
        while (index < text.Length && char.IsWhiteSpace(text[index]))
            index++;
        return index;
    }

    private static void AddTrimmed(
        List<(int Start, int End)> spans,
        string text,
        int start,
        int end)
    {
        while (start < end && char.IsWhiteSpace(text[start]))
            start++;
        while (end > start && char.IsWhiteSpace(text[end - 1]))
            end--;
        if (end > start)
            spans.Add((start, end));
    }
}
