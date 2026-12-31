using System.Text.RegularExpressions;

namespace Nostos.Backend.Services.Discover;

/// <summary>Finds the sentence in which a text names a book.</summary>
internal static class DiscoverPassages
{
    private const int MaxLength = 420;
    private static readonly TimeSpan Timeout = TimeSpan.FromMilliseconds(250);

    /// <param name="Start">Where the sentence begins in the text it came from.</param>
    /// <param name="IsReference">A footnote or bibliography line, not something said about the book.</param>
    public sealed record Passage(string Text, int Start, bool IsReference);

    public static Passage? Find(string? text, string title, string author)
    {
        if (string.IsNullOrWhiteSpace(text))
            return null;
        var cut = title.IndexOfAny([':', ';', '(']);
        var words = Regex.Matches(cut > 2 ? title[..cut] : title, @"[\p{L}\p{N}]+")
            .Select(word => word.Value).ToList();
        if (words.Count == 0)
            return null;

        var surname = BookCitationExtractor.SurnameOf(author);
        try
        {
            // The words in order, whatever punctuation or line break the page has between them.
            var pattern = @"(?<![\p{L}\p{N}])" + string.Join(@"[^\p{L}\p{N}]{1,4}", words.Select(Regex.Escape)) + @"(?![\p{L}\p{N}])";
            foreach (Match match in Regex.Matches(text, pattern, RegexOptions.CultureInvariant, Timeout))
            {
                var from = Math.Max(0, match.Index - 200);
                var near = BookCitationExtractor.Fold(text[from..Math.Min(text.Length, match.Index + match.Length + 200)]);
                if (!$" {near} ".Contains($" {surname} ", StringComparison.Ordinal))
                    continue;

                var start = SentenceStart(text, match.Index);
                var end = SentenceEnd(text, match.Index + match.Length);
                if (end - start > MaxLength)
                {
                    start = Math.Max(start, match.Index - MaxLength / 2);
                    while (start > 0 && start < match.Index && !char.IsWhiteSpace(text[start - 1]))
                        start++;
                    end = Math.Min(end, start + MaxLength);
                    while (end < text.Length && end > match.Index + match.Length && !char.IsWhiteSpace(text[end]))
                        end--;
                }

                var sentence = Regex.Replace(text[start..end], @"\s+", " ", RegexOptions.None, Timeout).Trim();
                // A line break in the page splits a word: "con- veyed".
                sentence = Regex.Replace(sentence, @"(?<=\p{Ll})- (?=\p{Ll}{2,})(?!and |or |to )", string.Empty, RegexOptions.None, Timeout);
                return new Passage(sentence, start, IsReference(sentence));
            }
        }
        catch (RegexMatchTimeoutException)
        {
            // An unusual page: say nothing rather than hold up the book.
        }

        return null;
    }

    /// <summary>True for the chapters that only list books.</summary>
    public static bool IsListing(IEnumerable<string> headings) =>
        headings.Any(heading => Regex.IsMatch(heading,
            @"\b(?:further reading|bibliograph\w*|references|works cited|notes|endnotes|index|abbreviations)\b",
            RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout));

    private static bool IsReference(string sentence) =>
        BookCitationExtractor.Extract(sentence).Count > 0
        || Regex.IsMatch(sentence,
            @"\b(?:pp?\.|ibid|trans\.|University Press|eds?\.|§)|\([^()]*[,:] ?\d{4}\)|\b(?:1[5-9]|20)\d\d[a-z]?\s?:|: ?\p{Lu}[^.]{2,40}, (?:1[5-9]|20)\d\d|\p{L} ?:\p{Lu}",
            RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)
        // A bibliography line opens with the name turned round: "MacIntyre, A. (1985)."
        || Regex.IsMatch(sentence, @"^\W*\p{Lu}[\p{L}'’-]+, (?:\p{Lu}\.[ -]?)+", RegexOptions.CultureInvariant, Timeout)
        || Regex.Count(sentence, @"\b(?:1[5-9]|20)\d\d\b", RegexOptions.None, Timeout) > 2
        // A back-of-the-book index: "Mackie, John L. 315n., 331 MacKinnon, Catherine 411".
        || Regex.Count(sentence, @"\b\d{1,3}(?:[-–]\d{1,3})?n?\b", RegexOptions.CultureInvariant, Timeout) > 6
        || sentence.Length < 60
        || IsList(sentence);

    /// <summary>
    /// A table of contents or a publisher's list of titles: nearly every longer
    /// word is a name or part of a title, which no sentence of prose is.
    /// </summary>
    private static bool IsList(string sentence)
    {
        var words = Regex.Matches(sentence, @"\p{L}{4,}", RegexOptions.CultureInvariant, Timeout);
        return words.Count >= 10 && words.Count(word => char.IsUpper(word.Value[0])) > words.Count * 0.8;
    }

    private static int SentenceStart(string text, int at)
    {
        for (var i = at - 1; i > 0; i--)
        {
            if (text[i] == '\n' && i > 0 && text[i - 1] is '.' or '!' or '?' or ':' or '\n')
                return i + 1;
            if (EndsSentence(text, i))
                return i + 1;
        }

        return 0;
    }

    private static int SentenceEnd(string text, int at)
    {
        for (var i = at; i < text.Length; i++)
        {
            if (EndsSentence(text, i))
            {
                // Keep a closing quotation mark or a note number with its sentence.
                var end = i + 1;
                while (end < text.Length && text[end] is '”' or '’' or '"' or ')')
                    end++;
                return end;
            }
        }

        return text.Length;
    }

    // A full stop after an initial or a short abbreviation ("J. Rawls", "cf.")
    // does not end a sentence.
    private static bool EndsSentence(string text, int i)
    {
        if (text[i] is not ('.' or '!' or '?') || i + 1 >= text.Length)
            return false;
        var next = i + 1;
        while (next < text.Length && text[next] is '”' or '’' or '"' or ')')
            next++;
        // Scanned pages can lose the space after a full stop.
        if (next < text.Length && !char.IsWhiteSpace(text[next])
            && !(next == i + 1 && char.IsUpper(text[next]) && i > 1 && char.IsLower(text[i - 1]) && char.IsLower(text[i - 2])))
        {
            return false;
        }

        while (next < text.Length && char.IsWhiteSpace(text[next]))
            next++;
        if (next < text.Length && char.IsLower(text[next]))
            return false;
        if (text[i] != '.')
            return true;
        var start = i;
        while (start > 0 && char.IsLetter(text[start - 1]))
            start--;
        var word = text[start..i];
        return word.Length > 1 && word.ToLowerInvariant() is not ("cf" or "eg" or "vol" or "pp" or "ed" or "eds" or "trans" or "dr" or "mr" or "mrs" or "st" or "vs" or "no" or "ch" or "esp");
    }
}
