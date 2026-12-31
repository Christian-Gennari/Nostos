using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Nostos.Backend.Services.Discover;

/// <summary>What public catalogues say about one book.</summary>
/// <param name="ArticleId">
/// The encyclopedia article that can say more about the book. Null for a story:
/// the rest of its article gives the plot away.
/// </param>
public sealed record DiscoverFacts(
    string Title,
    string Author,
    int? FirstPublished,
    int? PageCount,
    string? Isbn,
    string? CoverUrl,
    string? CatalogUrl,
    string? Description,
    string? DescriptionSource,
    string? DescriptionUrl,
    int? ArticleId = null);

/// <summary>A lookup that has finished: the facts, or null when no catalogue has the book.</summary>
public sealed record DiscoverLookup(DiscoverFacts? Facts);

public sealed record DiscoverAuthorBook(string Title, string Author, int? FirstPublished);

/// <summary>
/// Looks books up in public catalogues. Only a title and an author ever leave
/// this server: nothing about the reader or their library.
/// </summary>
public interface IDiscoverCatalog
{
    /// <summary>The finished lookup, or null when it is still running. Starts one when there is none.</summary>
    DiscoverLookup? Peek(string title, string author);

    /// <summary>True when a finished lookup found nothing. Never starts one.</summary>
    bool IsUnknown(string title, string author);

    Task<DiscoverFacts?> FindAsync(string title, string author, CancellationToken ct);

    /// <summary>The same facts with the longest description there is, for the book's own page.</summary>
    Task<DiscoverFacts> DescribeAsync(DiscoverFacts facts, CancellationToken ct);

    /// <summary>An author's most-read books, or null when the lookup is still running.</summary>
    IReadOnlyList<DiscoverAuthorBook>? PeekAuthor(string author);

    /// <summary>Waits for lookups already started, up to a limit.</summary>
    Task SettleAsync(TimeSpan limit, CancellationToken ct);
}

/// <summary>
/// Open Library for the book itself, and its description or its Wikipedia
/// article for what it is about, without the plot of a story. Results are kept
/// in memory: they are public facts, the same for every reader of this server.
/// </summary>
public sealed partial class DiscoverCatalog(
    IHttpClientFactory http, ILogger<DiscoverCatalog> logger) : IDiscoverCatalog
{
    private const int MaxEntries = 4000;
    private const int MaxDescription = 1600;
    private const int MaxArticle = 2600;
    private const int ShortArticle = 600;
    private const int UsefulBlurb = 150;
    private static readonly TimeSpan LookupTimeout = TimeSpan.FromMinutes(3);
    private static readonly TimeSpan RetryAfter = TimeSpan.FromMinutes(10);

    private readonly ConcurrentDictionary<string, Lookup<DiscoverFacts?>> _books = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, Lookup<DiscoverFacts?>> _described = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, Lookup<IReadOnlyList<DiscoverAuthorBook>>> _authors = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _openLibrary = new(4);
    private readonly SemaphoreSlim _wikipedia = new(2);

    public DiscoverLookup? Peek(string title, string author)
    {
        var task = Book(title, author).Task;
        return task.IsCompletedSuccessfully ? new DiscoverLookup(task.Result) : null;
    }

    public bool IsUnknown(string title, string author) =>
        _books.TryGetValue(BookKey(title, author), out var known) && known.Task is { IsCompletedSuccessfully: true, Result: null };

    public Task<DiscoverFacts?> FindAsync(string title, string author, CancellationToken ct) =>
        Book(title, author).Task.WaitAsync(ct);

    public async Task<DiscoverFacts> DescribeAsync(DiscoverFacts facts, CancellationToken ct)
    {
        if (facts.ArticleId is not { } article)
            return facts;
        var longer = Entry(_described, BookKey(facts.Title, facts.Author),
            () => FetchLongerAsync(facts, article), null, found => found is null);
        return await longer.Task.WaitAsync(ct) ?? facts;
    }

    public IReadOnlyList<DiscoverAuthorBook>? PeekAuthor(string author)
    {
        var task = Entry(_authors, BookCitationExtractor.Fold(author), () => FetchAuthorAsync(author), [],
            books => books.Count == 0).Task;
        return task.IsCompletedSuccessfully ? task.Result : null;
    }

    public async Task SettleAsync(TimeSpan limit, CancellationToken ct)
    {
        var running = _books.Values.Select(entry => (Task)entry.Task)
            .Concat(_authors.Values.Select(entry => (Task)entry.Task))
            .Where(task => !task.IsCompleted)
            .ToArray();
        if (running.Length > 0)
            await Task.WhenAny(Task.WhenAll(running), Task.Delay(limit, ct));
        ct.ThrowIfCancellationRequested();
    }

    private Lookup<DiscoverFacts?> Book(string title, string author) =>
        Entry(_books, BookKey(title, author),
            () => FetchBookAsync(title, author), null, facts => facts is null);

    private static string BookKey(string title, string author) =>
        BookCitationExtractor.KeyFor(author, title) ?? BookCitationExtractor.Fold(title);

    // A lookup belongs to no one request: the page that asked may close while
    // the next one still wants the answer. "Nothing found" is asked again after
    // a while, because it can also mean that the catalogue did not answer.
    private Lookup<T> Entry<T>(
        ConcurrentDictionary<string, Lookup<T>> entries, string key, Func<Task<T>> fetch, T none, Func<T, bool> isEmpty)
    {
        if (entries.TryGetValue(key, out var known)
            && !(known.Task.IsCompleted && known.StartedAt + RetryAfter < DateTime.UtcNow && isEmpty(known.Task.Result)))
        {
            return known;
        }

        if (entries.Count >= MaxEntries)
        {
            foreach (var old in entries.Where(entry => entry.Value.Task.IsCompleted).Take(MaxEntries / 4).ToList())
                entries.TryRemove(old.Key, out _);
        }

        var fresh = new Lookup<T>(DateTime.UtcNow, new Lazy<Task<T>>(() => Task.Run(async () =>
        {
            try
            {
                return await fetch();
            }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or JsonException
                or InvalidOperationException or KeyNotFoundException or RegexMatchTimeoutException)
            {
                logger.LogInformation(ex, "A Discover catalogue lookup failed.");
                return none;
            }
        })));
        return known is null
            ? entries.GetOrAdd(key, fresh)
            : entries.TryUpdate(key, fresh, known) ? fresh : entries.GetOrAdd(key, fresh);
    }

    private async Task<DiscoverFacts?> FetchBookAsync(string title, string author)
    {
        using var timeout = new CancellationTokenSource(LookupTimeout);
        var ct = timeout.Token;
        var surname = BookCitationExtractor.SurnameOf(author);
        var catalogue = TryAsync(() => OpenLibraryAsync(title, author, surname, ct), ct);
        var article = await TryAsync(() => WikipediaAsync(SearchTitle(title), surname, ct), ct);
        var facts = await catalogue;
        if (article is { IsStory: true } && await BlurbAsync(facts, ct) is { Length: >= UsefulBlurb } blurb)
            return facts! with { Description = blurb, DescriptionSource = "Open Library", DescriptionUrl = facts.CatalogUrl };
        if (article is not null)
        {
            return (facts ?? new DiscoverFacts(title, author, null, null, null, null, null, null, null, null)) with
            {
                Description = article.Text,
                DescriptionSource = "Wikipedia",
                DescriptionUrl = article.Url,
                ArticleId = article.IsStory ? null : article.PageId,
            };
        }

        // The publisher's words, when the book has no article of its own.
        return await BlurbAsync(facts, ct) is { } words
            ? facts! with { Description = words, DescriptionSource = "Open Library", DescriptionUrl = facts.CatalogUrl }
            : facts;
    }

    private async Task<string?> BlurbAsync(DiscoverFacts? facts, CancellationToken ct) =>
        facts?.CatalogUrl is { } page
            ? await TryAsync(() => DescriptionAsync(new Uri(page).AbsolutePath, ct), ct)
            : null;

    /// <summary>The article's own summary of the book, or the publisher's words when those say more.</summary>
    private async Task<DiscoverFacts?> FetchLongerAsync(DiscoverFacts facts, int article)
    {
        using var timeout = new CancellationTokenSource(LookupTimeout);
        var ct = timeout.Token;
        var blurb = BlurbAsync(facts, ct);
        var text = await TryAsync(() => ArticleTextAsync(article, ct), ct);
        var about = text is null ? null : DiscoverArticle.About(text, MaxArticle);
        var words = await blurb;
        if (words is not null && words.Length > (about ?? facts.Description)?.Length
            && (about ?? facts.Description)!.Length < ShortArticle)
        {
            return facts with { Description = words, DescriptionSource = "Open Library", DescriptionUrl = facts.CatalogUrl };
        }

        return about is null ? null : facts with { Description = about };
    }

    private async Task<string?> ArticleTextAsync(int article, CancellationToken ct)
    {
        using var result = await JsonAsync(
            _wikipedia,
            $"https://en.wikipedia.org/w/api.php?action=query&format=json&prop=extracts&explaintext=1&pageids={article}", ct);
        var pages = Property(Property(result?.RootElement, "query"), "pages");
        return Text(Property(pages, article.ToString(System.Globalization.CultureInfo.InvariantCulture)), "extract");
    }

    private async Task<T?> TryAsync<T>(Func<Task<T?>> fetch, CancellationToken ct) where T : class
    {
        try
        {
            return await fetch();
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException
            && !ct.IsCancellationRequested)
        {
            logger.LogInformation(ex, "One Discover catalogue did not answer.");
            return null;
        }
    }

    private async Task<DiscoverFacts?> OpenLibraryAsync(string title, string author, string surname, CancellationToken ct)
    {
        using var search = await OpenLibraryJsonAsync(
            $"/search.json?title={Uri.EscapeDataString(MainWords(title))}&author={Uri.EscapeDataString(surname)}&limit=5&lang=en"
            + "&fields=key,title,author_name,first_publish_year,number_of_pages_median,cover_i,editions,editions.key,editions.title,editions.isbn,editions.cover_i,editions.language",
            ct);
        var wanted = BookCitationExtractor.MainTitle(title);
        foreach (var doc in Array(search?.RootElement, "docs"))
        {
            var workTitle = Text(doc, "title");
            var edition = Array(Property(doc, "editions"), "docs").FirstOrDefault();
            var editionTitle = Text(edition, "title");
            var names = Array(doc, "author_name").Select(name => name.GetString() ?? string.Empty).ToList();
            // The main entry of a translated book has its author and title in
            // their own script. The catalogue already matched the author.
            var writer = names.FirstOrDefault(name => BookCitationExtractor.SurnameOf(name) == surname)
                ?? (names.Count > 0 && !IsLatin(names[0]) ? author : null);
            if (writer is null || !(SameTitle(workTitle, wanted) || SameTitle(editionTitle, wanted)
                || workTitle is not null && !IsLatin(workTitle) && AlmostSameTitle(editionTitle, wanted)))
                continue;

            // The edition's own cover: a work's cover can be any translation's.
            var editionMatches = SameTitle(editionTitle, wanted);
            var cover = (editionMatches ? Number(edition, "cover_i") : null) ?? Number(doc, "cover_i");
            var isbn = editionMatches
                ? Array(edition, "isbn").Select(value => value.GetString()).OrderByDescending(value => value?.Length).FirstOrDefault()
                : null;
            var key = Text(doc, "key");
            return new DiscoverFacts(
                (editionMatches ? editionTitle : workTitle) ?? title,
                names.Count > 1 && author.Contains(" and ", StringComparison.Ordinal) ? author : InOrder(writer),
                Number(doc, "first_publish_year"),
                Number(doc, "number_of_pages_median"),
                isbn,
                cover is > 0 ? $"https://covers.openlibrary.org/b/id/{cover}-L.jpg" : null,
                key is null ? null : $"https://openlibrary.org{key}",
                null,
                null,
                null);
        }

        return null;
    }

    private async Task<string?> DescriptionAsync(string workKey, CancellationToken ct)
    {
        if (!workKey.StartsWith("/works/", StringComparison.Ordinal))
            return null;
        using var work = await OpenLibraryJsonAsync($"{workKey}.json", ct);
        var description = Property(work?.RootElement, "description");
        var text = description?.ValueKind switch
        {
            JsonValueKind.String => description.Value.GetString(),
            JsonValueKind.Object => Text(description, "value"),
            _ => null,
        };
        // Some are copied from the encyclopedia, plot and all, and some are in
        // another language.
        if (text?.Contains("wikipedia", StringComparison.OrdinalIgnoreCase) == true)
            return null;
        return CleanDescription(text) is { } clean && DiscoverArticle.IsEnglish(clean) ? clean : null;
    }

    private async Task<IReadOnlyList<DiscoverAuthorBook>> FetchAuthorAsync(string author)
    {
        using var timeout = new CancellationTokenSource(LookupTimeout);
        using var search = await OpenLibraryJsonAsync(
            $"/search.json?author={Uri.EscapeDataString(author)}&language=eng&lang=en&sort=readinglog&limit=30"
            + "&fields=key,title,author_name,first_publish_year,readinglog_count,editions,editions.key,editions.title,editions.language",
            timeout.Token);
        var wanted = BookCitationExtractor.Fold(author);
        var books = new List<DiscoverAuthorBook>();
        foreach (var doc in Array(search?.RootElement, "docs"))
        {
            var writers = Array(doc, "author_name").Select(name => name.GetString() ?? string.Empty).ToList();
            // A work keeps its first language's title ("Анна Каренина"). Its
            // English edition has the one to look for in a shop.
            var title = Text(doc, "title");
            if (title is null || !IsLatin(title) || BookCitationExtractor.IsForeign(title) || title.Contains('/', StringComparison.Ordinal))
                title = Text(Array(Property(doc, "editions"), "docs").FirstOrDefault(), "title");
            // The author's own books only, and only ones that people read: the
            // tail of a catalogue is study guides, boxed sets and duplicates.
            if (title is null || !IsLatin(title) || BookCitationExtractor.IsForeign(title) || writers.Count is 0 or > 2 || BookCitationExtractor.Fold(writers[0]) != wanted
                || (Number(doc, "readinglog_count") ?? 0) < 40 || Bundle().IsMatch(title))
            {
                continue;
            }

            books.Add(new DiscoverAuthorBook(title.Trim(), writers[0], Number(doc, "first_publish_year")));
        }

        return books;
    }

    private sealed record Article(string Text, string Url, int? PageId, bool IsStory);

    private async Task<Article?> WikipediaAsync(string title, string surname, CancellationToken ct)
    {
        var query = $"intitle:\"{title.Replace("\"", string.Empty, StringComparison.Ordinal)}\" {surname} book";
        using var result = await JsonAsync(
            _wikipedia,
            "https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=4&prop=extracts%7Cinfo"
            + $"&inprop=url&exintro=1&explaintext=1&exlimit=4&gsrsearch={Uri.EscapeDataString(query)}", ct);
        var pages = Property(Property(result?.RootElement, "query"), "pages");
        if (pages is not { ValueKind: JsonValueKind.Object } found)
            return null;

        var wanted = BookCitationExtractor.MainTitle(title);
        foreach (var page in found.EnumerateObject().Select(entry => entry.Value)
                     .OrderBy(page => Number(page, "index") ?? int.MaxValue))
        {
            var name = Text(page, "title");
            var text = Text(page, "extract");
            // The article must be about this book: its name, and its author in
            // the opening. A person or a concept of the same name is neither.
            if (name is null || text is null
                || title.Contains(':', StringComparison.Ordinal) && !name.Contains(':', StringComparison.Ordinal)
                || !SameTitle(Parenthesis().Replace(name, string.Empty), wanted))
                continue;
            var folded = BookCitationExtractor.Fold(text.Length > 700 ? text[..700] : text);
            if (!$" {folded} ".Contains($" {surname} ", StringComparison.Ordinal) || !BookWord().IsMatch(folded))
                continue;
            var story = DiscoverArticle.IsStory(text);
            if (CleanDescription(DiscoverArticle.Opening(text, story)) is { } clean)
                return new Article(clean, Text(page, "fullurl") ?? "https://en.wikipedia.org/", Number(page, "pageid"), story);
        }

        return null;
    }

    private Task<JsonDocument?> OpenLibraryJsonAsync(string path, CancellationToken ct) =>
        JsonAsync(_openLibrary, "https://openlibrary.org" + path, ct);

    /// <summary>One answer from a public catalogue, a few at a time, and patient once when it is busy.</summary>
    private async Task<JsonDocument?> JsonAsync(SemaphoreSlim turn, string url, CancellationToken ct)
    {
        await turn.WaitAsync(ct);
        try
        {
            for (var attempt = 0; ; attempt++)
            {
                using var response = await http.CreateClient(BookLookupService.HttpClientName)
                    .GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
                if (response.StatusCode == HttpStatusCode.NotFound)
                    return null;
                if (attempt == 0 && response.StatusCode is (HttpStatusCode.TooManyRequests or HttpStatusCode.ServiceUnavailable))
                {
                    await Task.Delay(TimeSpan.FromSeconds(2), ct);
                    continue;
                }

                response.EnsureSuccessStatusCode();
                await using var body = await response.Content.ReadAsStreamAsync(ct);
                return await JsonDocument.ParseAsync(body, cancellationToken: ct);
            }
        }
        finally
        {
            turn.Release();
        }
    }

    private static bool IsLatin(string title) =>
        title.All(c => !char.IsLetter(c) || c <= '\u024F' || c is >= '\u1E00' and <= '\u1EFF');

    /// <summary>
    /// The words to search for: the title without its subtitle, unless that
    /// leaves one common word ("Ethics: Inventing Right and Wrong").
    /// </summary>
    private static string SearchTitle(string title)
    {
        var main = MainWords(title);
        return main.Contains(' ', StringComparison.Ordinal) || title.Contains('(', StringComparison.Ordinal) ? main : title.Trim();
    }

    private static string MainWords(string title)
    {
        var cut = title.IndexOfAny([':', ';', '(']);
        return (cut > 2 ? title[..cut] : title).Trim();
    }

    /// <summary>"Dunn, John" as a reader writes it.</summary>
    private static string InOrder(string name) =>
        name.Split(',') is [{ Length: > 0 } last, { Length: > 1 } first] ? $"{first.Trim()} {last.Trim()}" : name;

    private static bool SameTitle(string? title, string wanted)
    {
        var main = BookCitationExtractor.MainTitle(title);
        return main.Length > 0 && (main == wanted
            || main.StartsWith(wanted + " ", StringComparison.Ordinal) && wanted.Contains(' ', StringComparison.Ordinal)
            || wanted.StartsWith(main + " ", StringComparison.Ordinal) && main.Contains(' ', StringComparison.Ordinal));
    }

    /// <summary>One name in two spellings: "Anna Karenin" and "Anna Karenina".</summary>
    private static bool AlmostSameTitle(string? title, string wanted)
    {
        var main = BookCitationExtractor.MainTitle(title);
        return main.Length >= 8 && wanted.Length - main.Length is > 0 and <= 2 && wanted.StartsWith(main, StringComparison.Ordinal);
    }

    internal static string? CleanDescription(string? raw, int max = MaxDescription)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        var text = raw.Replace("\r\n", "\n", StringComparison.Ordinal);
        // Open Library keeps "also contained in" lists and sources under a rule.
        var rule = text.IndexOf("\n---", StringComparison.Ordinal);
        if (rule > 0)
            text = text[..rule];
        text = MarkdownLink().Replace(text, "$1$2");
        text = SourceNote().Replace(text, string.Empty);
        text = Tag().Replace(text, string.Empty).Replace("**", string.Empty, StringComparison.Ordinal);
        text = WebUtility.HtmlDecode(text);
        text = Pronunciation().Replace(text, string.Empty);
        text = LostSpace().Replace(text, " ");
        text = Spaces().Replace(text, " ");
        text = BlankLines().Replace(text, "\n\n").Trim();
        if (text.Length < 60)
            return null;
        return text.Length <= max ? text : AtSentence(text, max);
    }

    /// <summary>The text up to the last whole sentence that fits.</summary>
    internal static string AtSentence(string text, int max)
    {
        if (text.Length <= max)
            return text;
        var end = -1;
        for (var i = max - 1; i > max / 3; i--)
        {
            if (text[i] is '.' or '!' or '?' && (i + 1 >= text.Length || char.IsWhiteSpace(text[i + 1]))
                && i > 2 && !(char.IsUpper(text[i - 1]) && !char.IsLetter(text[i - 2])))
            {
                end = i + 1;
                break;
            }
        }

        if (end > 0)
            return text[..end].Trim();
        var space = text.LastIndexOf(' ', max - 1);
        return text[..(space > 0 ? space : max)].TrimEnd(' ', ',', ';', ':') + "…";
    }

    private static JsonElement? Property(JsonElement? element, string name) =>
        element is { ValueKind: JsonValueKind.Object } value && value.TryGetProperty(name, out var found) ? found : null;

    private static IEnumerable<JsonElement> Array(JsonElement? element, string name) =>
        Property(element, name) is { ValueKind: JsonValueKind.Array } found ? found.EnumerateArray() : [];

    private static string? Text(JsonElement? element, string name) =>
        Property(element, name) is { ValueKind: JsonValueKind.String } found ? found.GetString() : null;

    private static int? Number(JsonElement? element, string name) =>
        Property(element, name) is { ValueKind: JsonValueKind.Number } found && found.TryGetInt32(out var number) ? number : null;

    private sealed class Lookup<T>(DateTime startedAt, Lazy<Task<T>> work)
    {
        public DateTime StartedAt => startedAt;

        public Task<T> Task => work.Value;
    }

    [GeneratedRegex(@"\[([^\]]+)\]\((?:[^)]+)\)|\[([^\]]+)\]\[\d+\]", RegexOptions.CultureInvariant, 250)]
    private static partial Regex MarkdownLink();

    [GeneratedRegex(@"\(?\[?(?:source|Source):?[^\n]{0,80}$|^\s*\[\d+\]:.*$", RegexOptions.CultureInvariant | RegexOptions.Multiline, 250)]
    private static partial Regex SourceNote();

    [GeneratedRegex(@"<[^<>]{1,200}>", RegexOptions.CultureInvariant, 250)]
    private static partial Regex Tag();

    // "(Russian: Анна Каренина, IPA: […])" opens an encyclopedia, not a page about a book.
    [GeneratedRegex(@"(?<=^[^\n(]{1,160}) \([^()]*(?:IPA|pronounced|\p{Lu}\p{Ll}+: )[^()]*\)", RegexOptions.CultureInvariant, 250)]
    private static partial Regex Pronunciation();

    // "frustrated.The Craftsman": two paragraphs that a catalogue ran together.
    [GeneratedRegex(@"(?<=\p{Ll}{2}[.!?])(?=\p{Lu}\p{Ll}+ )", RegexOptions.CultureInvariant, 250)]
    private static partial Regex LostSpace();

    [GeneratedRegex(@"[ \t\u00a0]{2,}", RegexOptions.CultureInvariant, 250)]
    private static partial Regex Spaces();

    [GeneratedRegex(@"\n\s*\n\s*", RegexOptions.CultureInvariant, 250)]
    private static partial Regex BlankLines();

    [GeneratedRegex(@"\s*\([^)]*\)", RegexOptions.CultureInvariant, 250)]
    private static partial Regex Parenthesis();

    [GeneratedRegex(@"\b(?:book|novel|novella|essay|essays|treatise|work|poem|poems|play|memoir|collection|dialogue|autobiography|text)\b", RegexOptions.CultureInvariant, 250)]
    private static partial Regex BookWord();

    [GeneratedRegex(@"\b(?:set|box(?:ed)?|collection|collected|complete|works|omnibus|novels|bundle|selected|study guide|sparknotes|notes|reader|anthology|library)\b|[/\[\]]|\b\d+ books", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, 250)]
    private static partial Regex Bundle();
}
