using Nostos.Backend.Services.Library;

namespace Nostos.Backend.Providers.Discovery;

/// <summary>
/// What a person typed into the free-source search, read as a book rather than
/// as one literal string. "Short Stories by Fyodor Dostoyevsky" is a title and
/// an author joined by a word no catalogue stores, and "The Time Machine" is
/// filed as "Time Machine" by LibriVox.
///
/// Every source and every host reads the text through here, so the same search
/// means the same thing everywhere.
/// </summary>
/// <param name="Phrase">The text as typed, trimmed.</param>
/// <param name="Title">
/// The title part, without a leading article. The whole phrase when no author
/// was named with "by".
/// </param>
/// <param name="Author">The words after the last "by", or null.</param>
/// <param name="Terms">
/// The words a result must contain, in typed order. Connecting words ("by",
/// "the", "and") are left out unless nothing else was typed: catalogues differ
/// on them, so requiring them hides the right book.
/// </param>
public sealed record ProviderSearchText(
    string Phrase,
    string Title,
    string? Author,
    IReadOnlyList<string> Terms)
{
    private static readonly HashSet<string> Articles =
        new(StringComparer.OrdinalIgnoreCase) { "the", "a", "an" };

    private static readonly HashSet<string> ConnectingWords =
        new(Articles, StringComparer.OrdinalIgnoreCase) { "by", "and" };

    /// <summary>Everything typed, without a leading article: how a title index files it.</summary>
    public string Opening => WithoutArticle(Phrase.Split(' '));

    public static ProviderSearchText Parse(string? query)
    {
        var typed = (query ?? string.Empty).Split(
            (char[]?)null,
            StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var phrase = string.Join(' ', typed);

        var words = typed.Select(TrimPunctuation).Where(word => word.Length > 0).ToArray();
        var terms = words.Where(word => !ConnectingWords.Contains(word)).ToArray();
        if (terms.Length == 0)
            terms = words.Length > 0 ? words : typed;

        // The last "by" with words on both sides: "Stand by Me by Judy Blume"
        // names one author, not two.
        var by = Array.FindLastIndex(
            typed,
            word => word.Equals("by", StringComparison.OrdinalIgnoreCase));
        if (by <= 0 || by == typed.Length - 1)
            return new ProviderSearchText(phrase, WithoutArticle(typed), null, terms);

        return new ProviderSearchText(
            phrase,
            WithoutArticle(typed[..by]),
            string.Join(' ', typed[(by + 1)..]),
            terms);
    }

    /// <summary>
    /// The items that match every term, best title match first. Accents never
    /// matter, and a small spelling difference ("Dostoevsky") is accepted only
    /// when nothing matches as typed. <paramref name="alsoSearched"/> adds
    /// fields such as categories that can satisfy a term.
    /// </summary>
    public IReadOnlyList<T> Select<T>(
        IEnumerable<T> items,
        Func<T, string?> title,
        Func<T, string?> author,
        Func<T, string?>? alsoSearched = null)
    {
        var matched = LibrarySearchMatcher.Match(
            string.Join(' ', Terms),
            items,
            title,
            item => $"{author(item)} {alsoSearched?.Invoke(item)}");

        var phrase = Padded(Phrase);
        var wanted = Padded(Title);

        // OrderBy is stable, so the source's own order survives inside a rank.
        return matched.OrderBy(item => Rank(Padded(title(item)), phrase, wanted)).ToList();
    }

    private static int Rank(string title, string phrase, string wanted)
    {
        if (title == phrase || title == wanted)
            return 0;
        if (title.StartsWith(phrase, StringComparison.Ordinal) || title.StartsWith(wanted, StringComparison.Ordinal))
            return 1;
        if (title.Contains(wanted, StringComparison.Ordinal))
            return 2;

        // The title is part of what was typed: "short stories dostoyevsky".
        return title.Length > 2 && phrase.Contains(title, StringComparison.Ordinal) ? 3 : 4;
    }

    /// <summary>Folded, without a leading article, and spaced so only whole words compare.</summary>
    private static string Padded(string? value) =>
        $" {WithoutArticle(LibrarySearchMatcher.Fold(value).Split(' ', StringSplitOptions.RemoveEmptyEntries))} ";

    private static string WithoutArticle(string[] words) =>
        string.Join(' ', words.Length > 1 && Articles.Contains(words[0]) ? words[1..] : words);

    private static string TrimPunctuation(string word)
    {
        var start = 0;
        var end = word.Length;
        while (start < end && IsPunctuation(word[start]))
            start++;
        while (end > start && IsPunctuation(word[end - 1]))
            end--;
        return word[start..end];
    }

    private static bool IsPunctuation(char value) => char.IsPunctuation(value) || char.IsSymbol(value);
}
