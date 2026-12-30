using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Services.Discover;

/// <summary>
/// One book of the reader's, all its editions together, and how much it means
/// to them: what they finished, love and wrote about speaks louder.
/// </summary>
internal sealed record DiscoverSource(
    Guid WorkId,
    string Title,
    string? Author,
    IReadOnlyList<Guid> BookIds,
    IReadOnlySet<Guid> CollectionIds,
    int NoteCount,
    bool Finished,
    bool Reading,
    bool Loved)
{
    public double Weight =>
        1 + Math.Log2(1 + NoteCount) + (Finished ? 2 : 0) + (Reading ? 2 : 0) + (Loved ? 2 : 0);
}

/// <summary>A book the reader does not have, and which of their books cite it.</summary>
internal sealed class DiscoverCandidate(CitedBook book)
{
    public CitedBook Book { get; private set; } = book;

    public Dictionary<Guid, (DiscoverSource Source, int Count)> Sources { get; } = [];

    public double Score { get; private set; }

    public int Mentions => Sources.Values.Sum(source => source.Count);

    public void Add(DiscoverSource source, CitedBook cited, int count, int citedByThatBook)
    {
        // The fullest name reads best: "Alasdair MacIntyre" over "A. MacIntyre".
        if (cited.Author.Length > Book.Author.Length && !cited.Author.Contains(" and ", StringComparison.Ordinal)
            || Book.Author.Contains(" and ", StringComparison.Ordinal) && !cited.Author.Contains(" and ", StringComparison.Ordinal))
        {
            Book = Book with { Author = cited.Author };
        }

        var before = Sources.TryGetValue(source.WorkId, out var known) ? known.Count : 0;
        Sources[source.WorkId] = (source, before + count);
        // A reference companion cites thousands of books, so one of its
        // citations says less than one from a book that cites thirty.
        Score += source.Weight * (1 + 0.5 * Math.Log2(count)) / (1 + Math.Log(1 + citedByThatBook / 30.0));
    }

    public void Finish() => Score *= 1 + 0.9 * (Sources.Count - 1);
}

/// <summary>What the reader has, so nothing of it is suggested to them.</summary>
internal sealed class DiscoverOwned
{
    private readonly List<(string Title, string Main, string Everything)> _books = [];

    public DiscoverOwned(IEnumerable<BookModel> books, IEnumerable<ReadingListEntryModel> saved)
    {
        foreach (var book in books)
            Add(book.Title, book.Metadata.Subtitle, book.Author, book.Metadata.Editor);
        foreach (var entry in saved)
            Add(entry.Title, null, entry.Author, null);
    }

    public bool Has(string author, string title)
    {
        var surname = BookCitationExtractor.SurnameOf(author);
        var main = BookCitationExtractor.MainTitle(title);
        // A file's title often holds the author too ("Rawls - A Theory of
        // Justice"), so the words are looked for anywhere in what is known.
        return _books.Any(book =>
            (book.Main == main
                || main.Contains(' ', StringComparison.Ordinal) && Within(book.Title, main)
                || book.Main.Contains(' ', StringComparison.Ordinal) && Within(main, book.Main))
            && Within(book.Everything, surname));
    }

    private void Add(string title, string? subtitle, string? author, string? editor) =>
        _books.Add((
            BookCitationExtractor.Fold(title),
            BookCitationExtractor.MainTitle(title),
            BookCitationExtractor.Fold($"{title} {subtitle} {author} {editor}")));

    private static bool Within(string text, string words) =>
        $" {text} ".Contains($" {words} ", StringComparison.Ordinal);
}
