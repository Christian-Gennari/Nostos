using System.Text.RegularExpressions;

namespace Nostos.Backend.Services.Discover;

/// <summary>
/// Takes what a book is about out of its encyclopedia article: the opening and
/// the summary of an argument, but never the plot of a story.
/// </summary>
internal static partial class DiscoverArticle
{
    private const int Timeout = 250;

    /// <summary>
    /// The opening and the sections that say what the book argues. Null when the
    /// article turns out to be about a story, or has no such section.
    /// </summary>
    public static string? About(string article, int max)
    {
        var parts = SectionHeading().Split(article);
        if (parts.Where((_, i) => i % 2 == 1).Any(name => PlotSection().IsMatch(name)))
            return null;

        var paragraphs = Paragraphs(parts[0]).ToList();
        for (var i = 1; i + 1 < parts.Length; i += 2)
        {
            if (AboutSection().IsMatch(parts[i]))
                paragraphs.AddRange(Paragraphs(parts[i + 1]));
        }

        return DiscoverCatalog.CleanDescription(string.Join("\n\n", paragraphs), max);
    }

    /// <summary>True for fiction and drama. When in doubt it is a story, which only makes the description shorter.</summary>
    public static bool IsStory(string opening) => StoryWord().IsMatch(NonFiction().Replace(opening, string.Empty));

    /// <summary>
    /// The opening of an article. In that of a story, a paragraph stops after the
    /// premise, and before anything that tells how things turn out: every
    /// sentence after that gives away more.
    /// </summary>
    public static string Opening(string opening, bool isStory) =>
        string.Join("\n\n", Paragraphs(opening)
            .Select(paragraph => isStory
                ? string.Join(' ', UntilThePlot(Sentence().Split(paragraph)))
                : paragraph)
            .Where(paragraph => paragraph.Length > 0));

    private static IEnumerable<string> UntilThePlot(IEnumerable<string> sentences)
    {
        foreach (var sentence in sentences.TakeWhile(sentence => !Twist().IsMatch(sentence)))
        {
            yield return sentence;
            if (Premise().IsMatch(sentence))
                yield break;
        }
    }

    public static bool IsEnglish(string text) => EnglishWord().Count(text) * 12 >= text.Count(char.IsWhiteSpace);

    // Smaller headings only name what the text under them already says.
    private static IEnumerable<string> Paragraphs(string text) =>
        text.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(line => !line.StartsWith("==", StringComparison.Ordinal));

    [GeneratedRegex(@"^==\s*([^=\n]+?)\s*==\s*$", RegexOptions.CultureInvariant | RegexOptions.Multiline, Timeout)]
    private static partial Regex SectionHeading();

    [GeneratedRegex(@"\b(?:plot|characters?|synopsis of the story|story)\b", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)]
    private static partial Regex PlotSection();

    [GeneratedRegex(@"^(?:(?:book |general |brief )?(?:summary|synopsis|overview|contents?|outline)|(?:main |central |key )?(?:arguments?|thesis|theses|ideas|themes|concepts)|objectives?|structure|subject(?: matter)?|premise|summary of .*|overview of .*)$", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)]
    private static partial Regex AboutSection();

    [GeneratedRegex(@"\bnon-?\s?fiction\w*", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)]
    private static partial Regex NonFiction();

    [GeneratedRegex(@"\b(?:novels?|novellas?|novelettes?|fiction\w*|short stor(?:y|ies)|thriller|fairy ?tales?|plays?|playwright|tragedy|comedy|dramas?|epic|poems?|saga|protagonist|narrator|memoirs?|graphic novel|manga|comics?)\b", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)]
    private static partial Regex StoryWord();

    [GeneratedRegex(@"\b(?:(?<!plans to )(?:kill|murder)|kill(?:s|ed|ing)|murder(?:s|ed|er)|dies|died|death|dead|suicide|execut(?:ed|ion)|ending|ends (?:with|in|up)|eventually|finally|ultimately|in the end|turns out|reveal(?:s|ed)?|discovers?|learns that|unravels?|flees?|betray(?:s|ed)|marries|until (?:he|she|they)|only to)\b", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)]
    private static partial Regex Twist();

    [GeneratedRegex(@"\b(?:follows|tells (?:the story|of)|cent(?:re|er)s (?:on|around)|plot|story (?:is|of|concerns|begins)|is about)\b", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)]
    private static partial Regex Premise();

    // Not after an initial ("J. L. Mackie") or a title ("Mrs. Dalloway").
    [GeneratedRegex(@"(?<=[.!?][”""’)]?)(?<!\b(?:\p{Lu}|Mrs?|Dr|St|vs|cf|lit)\.)\s+(?=[\p{Lu}“""‘(])", RegexOptions.CultureInvariant, Timeout)]
    private static partial Regex Sentence();

    [GeneratedRegex(@"\b(?:the|and|of|to|is|in|that|with)\b", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, Timeout)]
    private static partial Regex EnglishWord();
}
