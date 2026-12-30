using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Nostos.Backend.Services.Discover;

/// <summary>One book that a stretch of text cites.</summary>
/// <param name="Key">Identity across books: the first author's surname and the main title, folded.</param>
/// <param name="Author">The author as a reader writes it ("Hannah Arendt"), never inverted.</param>
/// <param name="Title">The title with its subtitle, without edition and translator notes.</param>
/// <param name="Year">The year of the edition the text names.</param>
public sealed record CitedBook(string Key, string Author, string Title, string? Year);

/// <summary>
/// Finds the books a text cites, by the shape of a bibliographic reference.
/// Pure and deterministic: no AI, no IO.
///
/// It is strict on purpose. A reference counts only with a named author, a
/// title and a publication note, so a missed citation is normal and an
/// invented one is rare. Journal articles and chapters are left out: they are
/// not books a reader can go and get.
/// </summary>
public static partial class BookCitationExtractor
{
    /// <summary>Raised when the patterns change, so cached results are read again.</summary>
    public const int Version = 2;

    private const int MaxLead = 260;
    private const int TimeoutMs = 250;

    private const string Upper = @"\p{Lu}";
    private const string Word = Upper + @"[\p{L}\p{M}’'\-]+";
    private const string Initials = @"(?:" + Upper + @"\.[ \-]?){1,3}";
    private const string Particle = @"(?:(?:de|von|van|der|den|la|le|du|di|da|al|ibn|of|ter|zu)\s)";
    private const string OneName =
        @"(?:" + Word + @"\s|" + Initials + @"\s?){1,3}" + Particle + "{0,2}" + Word;
    private const string PlainName = OneName + "(?:,? (?:and|&) " + OneName + ")?";
    private const string InvertedName =
        Particle + "{0,2}" + Word + "(?:[ -]" + Word + ")?, (?:" + Word + "|" + Initials
        + ")(?: ?(?:" + Word + "|" + Initials + "))?";
    private const string TitleText = Upper + @"[^()“”""\[\]\n;]{2,160}?";
    private const string YearText = @"(?:1[4-9]\d\d|20[0-3]\d)";

    // "(Chicago: University of Chicago Press, 1958)": the publication note that
    // tells a book from a mention.
    [GeneratedRegex(
        @"\((?<pub>[^()]{3,110}?[ ,:](?<year>" + YearText + @")[a-z]?(?:\s?[–\-]\s?\d{2,4})?)(?:[;,][^()]{0,60})?\)",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex PublicationNote();

    [GeneratedRegex(@"(?<author>" + PlainName + "), (?<title>" + TitleText + @"),? ?$",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex PlainLead();

    [GeneratedRegex(@"(?<author>" + InvertedName + @")(?: \(eds?\.\))?[,.:] (?<title>" + TitleText + @"),? ?$",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex InvertedLead();

    // "Arendt, Hannah. 1958. The Human Condition. Chicago: University of Chicago Press."
    [GeneratedRegex(
        @"(?<author>" + InvertedName + @")\.? \(?(?<year>" + YearText + @")[a-z]?\)?[.,:]? (?<title>" + TitleText
        + @")[.,] (?<pub>" + Word + @"[^.:;()]{0,40}: [^.;:()]{3,60})[.,]",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex AuthorYear();

    // "Arendt, Hannah. The Human Condition. Chicago: University of Chicago Press, 1958."
    [GeneratedRegex(
        @"(?<author>" + InvertedName + @")[.,] (?<title>" + TitleText + @")\. (?<pub>" + Word
        + @"[^.:;()]{0,40}: [^.;:()]{3,60}), (?<year>" + YearText + ")",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex Bibliography();

    [GeneratedRegex(
        @",? (?:trans(?:l|lated)?\b|ed(?:s|ited|n)?\b|rev(?:ised)?\b|vols?\b|\d+(?:st|nd|rd|th) ed|\d+ vols?|introd?\b|with an? |foreword|repr\b|new edition|second edition|third edition).*$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex TitleTail();

    [GeneratedRegex(
        @"\b(?:Journal|Review of|Proceedings|Quarterly|University|Press|Letter to|Letters? \d|vol\.|pp?\.|in \p{Lu}[\p{L}.]+ \p{Lu}[\p{L}]+,? \(?eds?|Dissertation|Unpublished|Manuscript|Archive|Ibid|Op\. cit|Trans\.)|\d{3,}|\. \d",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex NotABook();

    // A title that is really the rest of a list of names: "James Bohman, and Thomas
    // McCarthy", "D. J. Chalmers", "De Bruin, L., and Gallagher", "Earl of …".
    [GeneratedRegex(
        @"^(?:" + Initials + Word + @"\b|" + Word + "(?: " + Word + @"){1,3},? (?:and|&) " + Word + " " + Word + @"(?: " + Word + @")?$|"
        + Word + "(?: " + Word + @")?, \p{Lu}\.|(?:Earl|Duke|Baron|Bishop) of |[IVX]+, )",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex Names();

    // Scanned pages lose spaces ("Philosophy ofMind") and join running heads to
    // names ("SidgwickSchneewind"). A garbled name is worse than none.
    [GeneratedRegex(@"\b(?:of|in|the|and|to)\p{Lu}|\b(?:of|in|on)the\b|\p{Lu}{3,}\p{Ll}{2,}", RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex GarbledTitle();

    [GeneratedRegex(@"(?<!\b(?:Mc|Mac|De|Di|Le|La|Du|Van|Von|O|D|L))(?<=\p{Ll})\p{Lu}|\p{Lu}{4,}|\p{Ll}\p{Lu}+$", RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex GarbledName();

    // ", H. M. Parshley" after a title is its translator.
    [GeneratedRegex(@", (?:tr\. .*|(?:" + Word + " )?" + Initials + Word + ")$", RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex TrailingName();

    [GeneratedRegex(@"(?<=\p{Ll})- (?=\p{Ll}{2,})(?!and |or |to )", RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex BrokenWord();

    [GeneratedRegex(@"’(?!\p{L})", RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex ClosingQuote();

    [GeneratedRegex(@"^.*\b(?:See|Cf|Compare|Contrast|Quoted)\b\.? (?=\S+ \S)", RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex RunIn();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex Whitespace();

    private static readonly HashSet<string> LeadWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "see", "cf", "also", "in", "ibid", "quoted", "for", "the", "as", "and", "on", "from", "but", "eg",
        "compare", "his", "her", "chapter", "note", "notes", "both", "especially", "introduction", "review",
        "references", "bibliography", "sources", "thus", "by", "like", "press", "books", "further", "reading",
        "following", "after", "similarly", "contrast", "translated",
    };

    public static IReadOnlyList<CitedBook> Extract(string? text)
    {
        if (string.IsNullOrWhiteSpace(text))
            return [];

        // A soft hyphen and a hard line break are the layout's, not the title's.
        var flat = Whitespace().Replace(text.Replace("\u00ad", string.Empty, StringComparison.Ordinal), " ");
        flat = BrokenWord().Replace(flat, string.Empty);
        var found = new List<CitedBook>();
        try
        {
            Notes(flat, found);
            Entries(AuthorYear(), flat, found);
            Entries(Bibliography(), flat, found);
        }
        catch (RegexMatchTimeoutException)
        {
            // One unusual page of text costs its own citations, nothing else.
        }

        return found
            .GroupBy(book => book.Key, StringComparer.Ordinal)
            .Select(group => group.First())
            .ToList();
    }

    /// <summary>The identity of a book by its author and title, or null when either is missing.</summary>
    public static string? KeyFor(string? author, string? title)
    {
        var surname = SurnameOf(author);
        var main = MainTitle(title);
        return surname.Length == 0 || main.Length == 0 ? null : $"{surname}|{main}";
    }

    /// <summary>The first author's surname, folded: "von Mises, Ludwig" and "Ludwig von Mises" agree.</summary>
    public static string SurnameOf(string? author)
    {
        if (string.IsNullOrWhiteSpace(author))
            return string.Empty;
        var first = Regex.Split(author.Trim(), @"\s*(?:;|&|\band\b)\s*", RegexOptions.IgnoreCase)[0];
        var comma = first.IndexOf(',', StringComparison.Ordinal);
        var name = Fold(comma > 0 ? first[..comma] : first);
        while (name.EndsWith(" jr", StringComparison.Ordinal) || name.EndsWith(" sr", StringComparison.Ordinal))
            name = name[..^3];
        return name.Split(' ', StringSplitOptions.RemoveEmptyEntries).LastOrDefault() ?? string.Empty;
    }

    /// <summary>The title before its subtitle, folded and without a leading article.</summary>
    public static string MainTitle(string? title)
    {
        if (string.IsNullOrWhiteSpace(title))
            return string.Empty;
        var cut = title.IndexOfAny([':', '.', ';', '(']);
        var folded = Fold(cut > 2 ? title[..cut] : title);
        foreach (var article in (string[])["the ", "a ", "an "])
        {
            if (folded.StartsWith(article, StringComparison.Ordinal) && folded.Length > article.Length)
                return folded[article.Length..];
        }

        return folded;
    }

    /// <summary>Lower case, no accents, words separated by one space.</summary>
    public static string Fold(string? value)
    {
        if (string.IsNullOrEmpty(value))
            return string.Empty;
        var builder = new StringBuilder(value.Length);
        var gap = false;
        foreach (var c in value.Normalize(NormalizationForm.FormKD))
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark || c is '\'' or '’')
                continue;
            if (!char.IsLetterOrDigit(c))
            {
                gap = true;
                continue;
            }

            if (gap && builder.Length > 0)
                builder.Append(' ');
            gap = false;
            builder.Append(char.ToLowerInvariant(c));
        }

        return builder.ToString();
    }

    // "Sontag makes a similar point in On Photography (1977)": how a reader
    // names a book in a note, with no publisher.
    [GeneratedRegex(
        @"(?<author>" + OneName + "|" + Word + @")(?:['’]s)?(?<gap>[^.()“”""\n]{0,70}?)[ ,:“""‘*_]+(?<title>" + Upper
        + @"[\p{L}’'\-]*(?:[ ,:]+(?:" + Word + @"|of|the|and|in|to|a|an|on|for|as|from|with|is|not))*)[”""’*_]* \((?<year>" + YearText + @")\)",
        RegexOptions.CultureInvariant, TimeoutMs)]
    private static partial Regex Mention();

    /// <summary>
    /// Books a reader names in their own words, on top of full references. It is
    /// looser than <see cref="Extract"/>, so a caller confirms each with a
    /// catalogue before showing it.
    /// </summary>
    public static IReadOnlyList<CitedBook> ExtractMentions(string? note)
    {
        if (string.IsNullOrWhiteSpace(note))
            return [];
        var found = new List<CitedBook>();
        try
        {
            foreach (Match match in Mention().Matches(Whitespace().Replace(note, " ")))
            {
                var author = StripLeadWords(match.Groups["author"].Value);
                var title = match.Groups["title"].Value.Trim(' ', ',', ':', '’', '\'');
                if (author.Length > 2 && KeyFor(author, title) is { } key && title.Length >= 4)
                    found.Add(new CitedBook(key, author, title, match.Groups["year"].Value));
            }
        }
        catch (RegexMatchTimeoutException)
        {
            // Same rule as Extract: the note simply names nothing.
        }

        return found;
    }

    private static readonly HashSet<string> ForeignWords = new(StringComparer.Ordinal)
    {
        "und", "der", "des", "das", "zur", "zum", "über", "ein", "eine", "im", "le", "les", "la", "et", "du", "au",
        "aux", "della", "del", "il", "di", "e", "y", "el", "los", "las", "och", "chez", "une", "sur", "zeit", "von", "dans",
    };

    private static readonly HashSet<string> EnglishWords = new(StringComparer.Ordinal)
    {
        "the", "of", "and", "in", "to", "a", "an", "on", "for", "with", "from", "how", "what", "why", "is",
    };

    /// <summary>
    /// A citation in another language than the book that makes it: often the
    /// original of a book the reader would look for in translation.
    /// </summary>
    public static bool IsForeign(string title)
    {
        var words = Fold(title).Split(' ');
        return words.Any(ForeignWords.Contains) && !words.Any(EnglishWords.Contains);
    }

    private static void Notes(string text, List<CitedBook> found)
    {
        var floor = 0;
        foreach (Match note in PublicationNote().Matches(text))
        {
            var pub = note.Groups["pub"].Value;
            var start = LeadStart(text, note.Index, Math.Max(floor, note.Index - MaxLead));
            floor = note.Index + note.Length;
            // A bare "(Smith, 1999)" names an author, not a publisher.
            if (!pub.Contains(':', StringComparison.Ordinal) && !pub.Contains("Press", StringComparison.Ordinal)
                && !pub.Contains("Books", StringComparison.Ordinal) && !pub.Contains(',', StringComparison.Ordinal))
            {
                continue;
            }

            var lead = text[start..note.Index];
            var plain = PlainLead().Match(lead);
            var inverted = InvertedLead().Match(lead);
            // Both can read the same words ("Robert Nozick, Anarchy, State and
            // Utopia"). The one that starts first saw the whole name.
            var match = plain.Success && (!inverted.Success || plain.Index <= inverted.Index) ? plain : inverted;
            if (match.Success)
                Add(found, match.Groups["author"].Value, match.Groups["title"].Value, note.Groups["year"].Value, match == inverted);
        }
    }

    /// <summary>Where the words before a publication note begin: after the last parenthesis that is not "(ed.)".</summary>
    private static int LeadStart(string text, int end, int floor)
    {
        for (var i = end - 1; i > floor; i--)
        {
            if (text[i] != ')')
                continue;
            var open = text.LastIndexOf('(', i);
            if (open >= floor && i - open <= 6 && text[open..i].StartsWith("(ed", StringComparison.Ordinal))
            {
                i = open;
                continue;
            }

            return i + 1;
        }

        return floor;
    }

    private static void Entries(Regex pattern, string text, List<CitedBook> found)
    {
        foreach (Match match in pattern.Matches(text))
            Add(found, match.Groups["author"].Value, match.Groups["title"].Value, match.Groups["year"].Value, inverted: true);
    }

    private static void Add(List<CitedBook> found, string rawAuthor, string rawTitle, string year, bool inverted)
    {
        var title = TitleTail().Replace(rawTitle, string.Empty).Trim(' ', ',', '.', ':', '\'', '’', '‘', '-', '–');
        title = TrailingName().Replace(title, string.Empty);
        if (title.Count(c => c is '‘') > ClosingQuote().Count(title))
            title += '’';
        var words = title.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (title.Length < 4 || words.Length > 18 || NotABook().IsMatch(title)
            || Names().IsMatch(title) || GarbledTitle().IsMatch(title)
            // A quoted title is an article or a chapter: "‘Two Concepts’, Mind".
            || rawTitle.Contains("’, ", StringComparison.Ordinal) || rawTitle.Contains("', ", StringComparison.Ordinal))
        {
            return;
        }

        var author = CleanAuthor(rawAuthor, inverted);
        if (author is null || GarbledName().IsMatch(author) || KeyFor(author, title) is not { } key)
            return;
        var main = key[(key.IndexOf('|', StringComparison.Ordinal) + 1)..];
        if (main.Length < 4 || main.Length > 110)
            return;
        found.Add(new CitedBook(key, author, title, year));
    }

    private static string? CleanAuthor(string raw, bool inverted)
    {
        var name = raw.Trim();
        if (inverted)
        {
            var comma = name.IndexOf(',', StringComparison.Ordinal);
            var last = StripLeadWords(name[..comma]);
            var first = name[(comma + 1)..].Trim();
            return last.Length < 2 || first.Length == 0 ? null : $"{first} {last}";
        }

        // "… and Antichrist See Walter Kaufmann": the end of the sentence before runs into the name.
        name = StripLeadWords(RunIn().Replace(name, string.Empty));
        // "Philosophy of Religion and R. M. Adams" is a heading run into a name.
        return name.Contains(' ', StringComparison.Ordinal)
            && !(name.Contains(" of ", StringComparison.Ordinal) && name.Contains(" and ", StringComparison.Ordinal)) ? name : null;
    }

    private static string StripLeadWords(string name)
    {
        var words = name.Split(' ', StringSplitOptions.RemoveEmptyEntries).ToList();
        while (words.Count > 0 && LeadWords.Contains(words[0].Trim('.', ',')))
            words.RemoveAt(0);
        return string.Join(' ', words);
    }
}
