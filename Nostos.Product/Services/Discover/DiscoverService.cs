using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Providers;
using Nostos.Backend.Providers.Contracts;
using Nostos.Backend.Providers.Discovery;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Notes;
using Nostos.Product.BookText;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Services.Discover;

/// <summary>
/// Follows the trails in the reader's library: the books their books cite, the
/// books they name in their notes, and the other books of writers they have
/// read. Every suggestion can say which of those it came from.
/// </summary>
internal sealed class DiscoverService(
    NostosDbContext db,
    DiscoverMentionIndex mentions,
    DiscoverMentionCache cache,
    IDiscoverCatalog catalog,
    BookTextChapters chapters,
    IProviderEnablementService enablement,
    IProviderDiscovery providers,
    IHttpClientFactory http,
    ILogger<DiscoverService> logger) : IDiscoverService
{
    public const int MaxDismissedKeys = 500;

    private const int SectionSize = 5;
    private const int MaxSourcesRead = 150;
    private const int MaxTopics = 2;
    private const int MaxAuthors = 3;
    private const int MaxPassages = 5;
    private const int MaxReferences = 8;
    private const int MaxNotes = 5;
    private const int ListDescriptionLength = 220;
    private static readonly TimeSpan LongerDescriptionWait = TimeSpan.FromSeconds(6);
    private const string KeyPrefix = "book:";

    private static readonly TimeSpan ReadBudget = TimeSpan.FromMilliseconds(2500);
    private static readonly TimeSpan DetailBudget = TimeSpan.FromMilliseconds(1200);
    private static readonly TimeSpan CopiesBudget = TimeSpan.FromSeconds(8);

    // ------------------------------------------------------------------
    // The page
    // ------------------------------------------------------------------

    public async Task<DiscoverResponseDto> GetAsync(int seed, CancellationToken ct = default)
    {
        var page = Math.Clamp(seed, 0, 1000);
        var settings = await db.DiscoverSettings.AsNoTracking()
            .FirstOrDefaultAsync(s => s.Id == DiscoverSettingsModel.SingletonId, ct)
            ?? new DiscoverSettingsModel();
        var excluded = ParseExcludedIds(settings.ExcludedCollectionIdsJson);
        var dismissed = ParseDismissedKeys(settings.DismissedKeysJson);

        var books = await db.Books.AsNoTracking()
            .Include(b => b.Work)
            .Include(b => b.BookCollections)
            .ToListAsync(ct);
        var collections = await db.Collections.AsNoTracking().ToListAsync(ct);
        var saved = await db.ReadingListEntries.AsNoTracking().ToListAsync(ct);
        var notes = await db.Notes.AsNoTracking()
            .Select(n => new NoteText(n.Id, n.BookId, n.Kind, n.Content, n.SelectedText))
            .ToListAsync(ct);

        var sources = Sources(books, notes, excluded.ToHashSet());
        var reading = await mentions.ReadAsync(
            sources.Take(MaxSourcesRead).SelectMany(source => source.BookIds).ToList(), ReadBudget, ct);

        var owned = new DiscoverOwned(books, saved);
        var hidden = dismissed.ToHashSet(StringComparer.Ordinal);
        var candidates = Candidates(sources, reading, owned, hidden);
        var picker = new Picker(candidates.Where(IsRealBook).ToList(), owned, hidden);

        var spotlight = picker.Lead(page);
        var sections = new List<DiscoverSectionDto>();
        var pending = false;
        AddSection(sections, "cited", "Your books point to these", picker.Cited(page));
        // The rest asks more of the index and the catalogues. A first visit is
        // still reading books, so it waits for a later call.
        if (reading.Complete)
        {
            foreach (var topic in await TopicsAsync(page, excluded, picker.Surnames, ct))
            {
                var ids = sources.SelectMany(source => source.BookIds).ToList();
                var hits = await mentions.SearchAsync(topic, ids, 100, ct);
                AddSection(sections, $"topic:{topic}", $"From your notes on {topic}", picker.About(topic, hits, sources, page));
            }

            var (named, waiting) = picker.Named(notes, books, catalog);
            AddSection(sections, "notes", "You named these in your notes", named);
            pending |= waiting;

            if (Shelf(sources, collections, excluded, page) is { } shelf)
                AddSection(sections, $"collection:{shelf.Id}", $"From your collection {shelf.Name}", picker.From(shelf.Id, page));

            var (more, authorsWaiting) = MoreByAuthors(sources, picker, page);
            AddSection(sections, "authors", "More by writers you have read", more);
            pending |= authorsWaiting;
        }

        if (spotlight is null && sections.Count > 0)
        {
            var first = sections[0];
            spotlight = first.Picks[0];
            var rest = first.Picks.Skip(1).ToList();
            if (rest.Count > 0)
                sections[0] = first with { Picks = rest };
            else
                sections.RemoveAt(0);
        }

        if (reading.Complete)
        {
            foreach (var pick in sections.SelectMany(section => section.Picks).Prepend(spotlight).OfType<DiscoverPickDto>())
                catalog.Peek(pick.Title, pick.Author);
            await catalog.SettleAsync(DetailBudget, ct);
            if (spotlight is not null)
            {
                // The lead book opens with the words that led to it.
                var readable = books.Where(book => reading.ByBook.ContainsKey(book.Id)).ToDictionary(book => book.Id);
                if (!cache.TryGetQuote(spotlight.Key, readable.Keys, out var quote))
                {
                    var said = (await PassagesAsync(spotlight.Title, spotlight.Author, readable, ct))
                        .FirstOrDefault(passage => !passage.IsReference);
                    quote = said is null ? null : new LeadQuote(said.Text, Short(said.BookTitle));
                    cache.SetQuote(spotlight.Key, readable.Keys, quote);
                }

                if (quote is not null)
                    spotlight = spotlight with { Quote = quote.Text, QuoteFrom = quote.From };
            }

            (spotlight, pending) = Described(spotlight, pending);
            for (var i = 0; i < sections.Count; i++)
            {
                var described = new List<DiscoverPickDto>(sections[i].Picks.Count);
                foreach (var pick in sections[i].Picks)
                {
                    (var done, pending) = Described(pick, pending);
                    described.Add(done!);
                }

                sections[i] = sections[i] with { Picks = described };
            }
        }

        var counts = books.SelectMany(b => b.BookCollections).GroupBy(m => m.CollectionId)
            .ToDictionary(group => group.Key, group => group.Count());
        return new DiscoverResponseDto(
            Preferences: PreferencesDto(settings, excluded, dismissed.Count),
            Mood: "all",
            LibraryBookCount: sources.Count,
            UsingLibrarySignals: spotlight is not null,
            Spotlight: spotlight,
            Table: sections.SelectMany(section => section.Picks).Take(6).ToList(),
            WaitingOnShelves: [],
            Collections: collections
                .OrderBy(c => c.Name, StringComparer.OrdinalIgnoreCase)
                .Select(c => new DiscoverCollectionOptionDto(c.Id, c.Name, counts.GetValueOrDefault(c.Id)))
                .ToList(),
            Sections: sections,
            Progress: new DiscoverProgressDto(reading.Read, reading.Total, pending));
    }

    private static void AddSection(
        List<DiscoverSectionDto> sections, string id, string title, IReadOnlyList<DiscoverPickDto> picks)
    {
        if (picks.Count > 0)
            sections.Add(new DiscoverSectionDto(id, title, picks));
    }

    private (DiscoverPickDto? Pick, bool Pending) Described(DiscoverPickDto? pick, bool pending)
    {
        if (pick is null)
            return (null, pending);
        if (catalog.Peek(pick.Title, pick.Author) is not { } lookup)
            return (pick, true);
        return (lookup.Facts is { } facts ? WithFacts(pick, facts, ListDescriptionLength) : pick, pending);
    }

    private static DiscoverPickDto WithFacts(DiscoverPickDto pick, DiscoverFacts facts, int descriptionLength) =>
        pick with
        {
            // The page names the book the reader's own books name; the
            // catalogue only completes an author known by initials.
            Author = BookCitationExtractor.SurnameOf(facts.Author) == BookCitationExtractor.SurnameOf(pick.Author)
                && facts.Author.Length > pick.Author.Length ? facts.Author : pick.Author,
            Isbn = facts.Isbn is { } isbn ? BookIdentityNormalizer.NormalizeIsbn(isbn) : pick.Isbn,
            PublishedDate = facts.FirstPublished?.ToString(CultureInfo.InvariantCulture) ?? pick.PublishedDate,
            LengthLabel = facts.PageCount is > 0 ? $"{facts.PageCount} pages" : null,
            CoverUrl = facts.CoverUrl is null ? null : CoverPath(pick.Title, pick.Author),
            Description = facts.Description is { } text
                ? DiscoverCatalog.AtSentence(text.ReplaceLineEndings(" "), descriptionLength)
                : null,
        };

    private static string CoverPath(string title, string author) =>
        $"/api/discover/cover?title={Uri.EscapeDataString(title)}&author={Uri.EscapeDataString(author)}";

    // ------------------------------------------------------------------
    // What the library says
    // ------------------------------------------------------------------

    private static List<DiscoverSource> Sources(
        IReadOnlyList<BookModel> books, IReadOnlyList<NoteText> notes, IReadOnlySet<Guid> excluded)
    {
        var noteCounts = notes.GroupBy(note => note.BookId).ToDictionary(group => group.Key, group => group.Count());
        return books
            .Where(book => !book.BookCollections.Any(member => excluded.Contains(member.CollectionId)))
            .GroupBy(book => book.WorkId)
            .Select(editions =>
            {
                var first = editions.OrderBy(book => book.CreatedAt).ThenBy(book => book.Id).First();
                var finished = editions.Any(IsFinished);
                return new DiscoverSource(
                    editions.Key,
                    first.Work?.Title is { Length: > 0 } title ? title : first.Title,
                    first.Work?.Author ?? first.Author,
                    editions.Select(book => book.Id).ToList(),
                    editions.SelectMany(book => book.BookCollections).Select(member => member.CollectionId).ToHashSet(),
                    editions.Sum(book => noteCounts.GetValueOrDefault(book.Id)),
                    finished,
                    !finished && editions.Any(book => book.Progress.ProgressPercent > 0),
                    first.Work is { } work && (work.IsFavorite || work.Rating >= 4)
                        || editions.Any(book => book.Progress.Rating >= 4));
            })
            .OrderByDescending(source => source.Weight)
            .ThenBy(source => source.Title, StringComparer.Ordinal)
            .ThenBy(source => source.WorkId)
            .ToList();
    }

    private static bool IsFinished(BookModel book) =>
        book.Progress.FinishedAt is not null || book.Progress.ProgressPercent >= 100;

    private static List<DiscoverCandidate> Candidates(
        IReadOnlyList<DiscoverSource> sources, MentionReading reading, DiscoverOwned owned, IReadOnlySet<string> hidden)
    {
        var found = new Dictionary<string, DiscoverCandidate>(StringComparer.Ordinal);
        var cited = sources
            .SelectMany(source => source.BookIds
                .SelectMany(id => reading.ByBook.GetValueOrDefault(id) ?? [])
                .GroupBy(mention => mention.Book.Key, StringComparer.Ordinal)
                // Two editions of one book cite the same things once.
                .Select(group => (Source: source, group.First().Book, Count: group.Max(mention => mention.Count))))
            .ToList();
        var aliases = Aliases(cited.Select(entry => entry.Book.Key).Distinct(StringComparer.Ordinal));
        var perSource = cited.GroupBy(entry => entry.Source.WorkId).ToDictionary(group => group.Key, group => group.Count());

        foreach (var (source, book, count) in cited)
        {
            if (BookCitationExtractor.IsForeign(book.Title) && !BookCitationExtractor.IsForeign(source.Title))
                continue;
            var key = aliases.GetValueOrDefault(book.Key, book.Key);
            if (!found.TryGetValue(key, out var candidate))
            {
                var best = key == book.Key ? book : cited.First(entry => entry.Book.Key == key).Book;
                found[key] = candidate = new DiscoverCandidate(best);
            }

            candidate.Add(source, book, count, perSource[source.WorkId]);
        }

        var kept = found.Values
            .Where(candidate => !hidden.Contains(KeyPrefix + candidate.Book.Key)
                && !owned.Has(candidate.Book.Author, candidate.Book.Title))
            .ToList();
        kept.ForEach(candidate => candidate.Finish());
        return kept
            .OrderByDescending(candidate => candidate.Score)
            .ThenBy(candidate => candidate.Book.Key, StringComparer.Ordinal)
            .ToList();
    }

    /// <summary>
    /// "State and Utopia" is "Anarchy, State and Utopia" cut short by the page:
    /// a title that ends another by the same surname is that other.
    /// </summary>
    private static Dictionary<string, string> Aliases(IEnumerable<string> keys)
    {
        var aliases = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var group in keys.GroupBy(key => key[..key.IndexOf('|', StringComparison.Ordinal)], StringComparer.Ordinal))
        {
            var titles = group.OrderByDescending(key => key.Length).ToList();
            foreach (var key in titles)
            {
                var title = key[(group.Key.Length + 1)..];
                if (!title.Contains(' ', StringComparison.Ordinal))
                    continue;
                if (titles.FirstOrDefault(other => other.Length > key.Length
                        && other.EndsWith(" " + title, StringComparison.Ordinal)) is { } whole)
                {
                    aliases[key] = whole;
                }
            }
        }

        return aliases;
    }

    private async Task<IReadOnlyList<string>> TopicsAsync(
        int page, IReadOnlyList<Guid> excluded, IReadOnlySet<string> surnames, CancellationToken ct)
    {
        var used = await db.NoteTopics.AsNoTracking()
            .Where(link => !link.Note!.Book!.BookCollections.Any(member => excluded.Contains(member.CollectionId)))
            .GroupBy(link => link.Topic!.Topic)
            .Select(group => new { Topic = group.Key, Notes = group.Count() })
            .ToListAsync(ct);
        var topics = used
            .Where(topic => topic.Topic.Trim().Length >= 4 && topic.Notes >= 2
                // A person's name stands beside too many other people's books.
                && !surnames.Contains(BookCitationExtractor.SurnameOf(topic.Topic)))
            .OrderByDescending(topic => topic.Notes)
            .ThenBy(topic => topic.Topic, StringComparer.Ordinal)
            .Select(topic => topic.Topic.Trim())
            .Take(24)
            .ToList();
        return Page(topics, page, MaxTopics);
    }

    private static (Guid Id, string Name)? Shelf(
        IReadOnlyList<DiscoverSource> sources, IReadOnlyList<CollectionModel> collections, IReadOnlyList<Guid> excluded, int page)
    {
        var ranked = collections
            .Where(collection => !excluded.Contains(collection.Id))
            .Select(collection => (collection.Id, collection.Name,
                Weight: sources.Where(source => source.CollectionIds.Contains(collection.Id)).Sum(source => source.Weight)))
            .Where(collection => collection.Weight > 0)
            .OrderByDescending(collection => collection.Weight)
            .ThenBy(collection => collection.Name, StringComparer.Ordinal)
            .ToList();
        if (ranked.Count == 0)
            return null;
        var chosen = ranked[page % ranked.Count];
        return (chosen.Id, chosen.Name);
    }

    private (IReadOnlyList<DiscoverPickDto> Picks, bool Waiting) MoreByAuthors(
        IReadOnlyList<DiscoverSource> sources, Picker picker, int page)
    {
        var read = sources
            .Where(source => (source.Finished || source.Loved || source.Reading) && !string.IsNullOrWhiteSpace(source.Author)
                && !source.Author.Contains(',', StringComparison.Ordinal) && !source.Author.Contains('&', StringComparison.Ordinal)
                && source.Author.Contains(' ', StringComparison.Ordinal))
            .DistinctBy(source => BookCitationExtractor.Fold(source.Author))
            .ToList();
        var picks = new List<DiscoverPickDto>();
        var waiting = false;
        foreach (var source in Page(read, page, MaxAuthors))
        {
            if (catalog.PeekAuthor(source.Author!) is not { } books)
            {
                waiting = true;
                continue;
            }

            var why = $"You {ReadingVerb(source)} {Short(source.Title)}.";
            picks.AddRange(picker.By(books, why, $"Also by {source.Author}", 2, catalog.IsUnknown));
        }

        return (picks, waiting);
    }

    /// <summary>
    /// A book that only one of the reader's books names and no catalogue knows is
    /// more often a misread reference than a rare book.
    /// </summary>
    private bool IsRealBook(DiscoverCandidate candidate) =>
        candidate.Sources.Count > 1 || !catalog.IsUnknown(candidate.Book.Title, candidate.Book.Author);

    private static string ReadingVerb(DiscoverSource source) =>
        source.Finished ? "finished" : source.Reading ? "are reading" : "love";

    private static IReadOnlyList<T> Page<T>(IReadOnlyList<T> items, int page, int size)
    {
        if (items.Count <= size)
            return items;
        var start = page * size % items.Count;
        return Enumerable.Range(0, size).Select(i => items[(start + i) % items.Count]).ToList();
    }

    private static string Short(string title)
    {
        var cut = title.IndexOfAny([':', '(', ';']);
        var main = (cut > 3 ? title[..cut] : title).Trim();
        return main.Length <= 70 ? main : main[..main.LastIndexOf(' ', 69)] + "…";
    }

    /// <summary>Chooses the books of each section, so that no book is on the page twice.</summary>
    private sealed class Picker(
        IReadOnlyList<DiscoverCandidate> candidates, DiscoverOwned owned, IReadOnlySet<string> hidden)
    {
        private readonly HashSet<string> _used = new(StringComparer.Ordinal);

        public IReadOnlySet<string> Surnames { get; } =
            candidates.Select(candidate => BookCitationExtractor.SurnameOf(candidate.Book.Author)).ToHashSet(StringComparer.Ordinal);

        /// <summary>What several of the reader's books agree on, then the rest; a page takes the next few.</summary>
        private readonly List<DiscoverCandidate> _cited =
            candidates.OrderBy(candidate => candidate.Sources.Count > 1 ? 0 : 1).ToList();

        public DiscoverPickDto? Lead(int page) =>
            _cited.Count == 0 ? null : Take(_cited[page * (SectionSize + 1) % _cited.Count]);

        public IReadOnlyList<DiscoverPickDto> Cited(int page)
        {
            var start = page * (SectionSize + 1) + 1;
            return Enumerable.Range(0, Math.Min(SectionSize, _cited.Count))
                .Select(i => _cited[(start + i) % _cited.Count])
                .Where(candidate => !_used.Contains(candidate.Book.Key))
                .ToList()
                .ConvertAll(candidate => Take(candidate));
        }

        public IReadOnlyList<DiscoverPickDto> From(Guid collectionId, int page) =>
            Next(candidates
                .Select(candidate => (candidate, Weight: candidate.Sources.Values
                    .Count(entry => entry.Source.CollectionIds.Contains(collectionId))))
                .Where(entry => entry.Weight > 0)
                .OrderByDescending(entry => entry.Weight)
                .Select(entry => entry.candidate)
                .ToList(), page);

        /// <summary>Books cited where the reader's books discuss a topic, or that have it in their title.</summary>
        public IReadOnlyList<DiscoverPickDto> About(
            string topic, IReadOnlyList<BookTextSearchHit> hits, IReadOnlyList<DiscoverSource> sources, int page)
        {
            var words = $" {BookCitationExtractor.Fold(topic)} ";
            var titles = sources.SelectMany(source => source.BookIds.Select(id => (id, source)))
                .ToDictionary(entry => entry.id, entry => entry.source);
            var discussed = new Dictionary<string, DiscoverSource>(StringComparer.Ordinal);
            foreach (var hit in hits)
            {
                if (!titles.TryGetValue(hit.Chunk.BookId, out var source))
                    continue;
                foreach (var near in Around(hit.Chunk.Text, topic))
                {
                    // Many references at once is a bibliography: nothing there
                    // is about the topic, it only stands near the word.
                    var cited = BookCitationExtractor.Extract(near);
                    if (cited.Count > 3)
                        continue;
                    foreach (var book in cited)
                        discussed.TryAdd(book.Key, source);
                }
            }

            return Next(
                candidates
                    .Select(candidate => (candidate,
                        Named: $" {BookCitationExtractor.Fold(candidate.Book.Title)} ".Contains(words, StringComparison.Ordinal),
                        Source: discussed.GetValueOrDefault(candidate.Book.Key)))
                    .Where(entry => entry.Named || entry.Source is not null)
                    .OrderByDescending(entry => entry.Named)
                    .ThenByDescending(entry => entry.candidate.Score)
                    .Select(entry => entry.candidate)
                    .ToList(),
                page,
                candidate => discussed.TryGetValue(candidate.Book.Key, out var source)
                    ? $"{Short(source.Title)} cites it where it writes about {topic}."
                    : Why(candidate));
        }

        private static IEnumerable<string> Around(string text, string topic)
        {
            const int reach = 500;
            for (var at = text.IndexOf(topic, StringComparison.OrdinalIgnoreCase); at >= 0;
                 at = at + reach < text.Length ? text.IndexOf(topic, at + reach, StringComparison.OrdinalIgnoreCase) : -1)
            {
                var start = Math.Max(0, at - reach);
                yield return text[start..Math.Min(text.Length, at + topic.Length + reach)];
            }
        }

        /// <summary>Books the reader wrote down, confirmed by a catalogue unless their own books cite them too.</summary>
        public (IReadOnlyList<DiscoverPickDto> Picks, bool Waiting) Named(
            IReadOnlyList<NoteText> notes, IReadOnlyList<BookModel> books, IDiscoverCatalog catalog)
        {
            var titles = books.ToDictionary(book => book.Id, book => book.Title);
            var picks = new List<DiscoverPickDto>();
            var waiting = false;
            var checkedBooks = 0;
            foreach (var note in notes.Where(note => note.Kind != NoteKinds.Passage))
            {
                var own = BookCitationExtractor.ExtractMentions(note.Content).Select(book => (book, Wrote: true));
                var kept = BookCitationExtractor.ExtractMentions(note.SelectedText).Select(book => (book, Wrote: false));
                foreach (var (book, wrote) in own.Concat(kept))
                {
                    if (picks.Count >= SectionSize || checkedBooks >= SectionSize * 3)
                        return (picks, waiting);
                    if (!Free(book.Key, book.Author, book.Title))
                        continue;
                    checkedBooks++;
                    if (catalog.Peek(book.Title, book.Author) is not { } lookup)
                    {
                        waiting = true;
                        continue;
                    }

                    if (lookup.Facts is not { CatalogUrl: not null } facts)
                        continue;
                    _used.Add(book.Key);
                    var place = titles.TryGetValue(note.BookId, out var title) ? $" in {Short(title)}" : string.Empty;
                    picks.Add(Pick(
                        book.Key, book.Title, facts.Author,
                        wrote ? $"You named it in a note{place}." : $"It is in a passage you highlighted{place}.",
                        "From your notes", "My notes"));
                }
            }

            return (picks, waiting);
        }

        public IEnumerable<DiscoverPickDto> By(
            IReadOnlyList<DiscoverAuthorBook> books, string why, string signal, int limit, Func<string, string, bool> isUnknown)
        {
            foreach (var book in books)
            {
                if (limit == 0)
                    yield break;
                if (BookCitationExtractor.KeyFor(book.Author, book.Title) is not { } key || !Free(key, book.Author, book.Title)
                    || isUnknown(book.Title, book.Author))
                {
                    continue;
                }

                _used.Add(key);
                limit--;
                yield return Pick(key, book.Title, book.Author, why, signal, signal);
            }
        }

        private bool Free(string key, string author, string title) =>
            !_used.Contains(key) && !hidden.Contains(KeyPrefix + key) && !owned.Has(author, title);

        private IReadOnlyList<DiscoverPickDto> Next(
            IReadOnlyList<DiscoverCandidate> from, int page, Func<DiscoverCandidate, string>? why = null)
        {
            var free = from.Where(candidate => !_used.Contains(candidate.Book.Key)).ToList();
            return Page(free, page, SectionSize).Select(candidate => Take(candidate, why)).ToList();
        }

        private DiscoverPickDto Take(DiscoverCandidate candidate, Func<DiscoverCandidate, string>? why = null)
        {
            _used.Add(candidate.Book.Key);
            var main = candidate.Sources.Values.MaxBy(entry => entry.Source.Weight).Source;
            return Pick(
                candidate.Book.Key,
                candidate.Book.Title,
                candidate.Book.Author,
                (why ?? Why)(candidate),
                candidate.Sources.Count > 1 ? $"Cited in {candidate.Sources.Count} of your books" : "Cited in one of your books",
                Short(main.Title));
        }

        private static string Why(DiscoverCandidate candidate)
        {
            var sources = candidate.Sources.Values.OrderByDescending(entry => entry.Source.Weight)
                .ThenBy(entry => entry.Source.Title, StringComparer.Ordinal).ToList();
            var first = sources[0].Source;
            if (sources.Count > 2)
                return $"Cited in {sources.Count} of your books, among them {Short(first.Title)} and {Short(sources[1].Source.Title)}.";
            if (sources.Count == 2)
                return $"Cited in {Short(first.Title)} and {Short(sources[1].Source.Title)}.";
            var tail = first switch
            {
                { Finished: true } => ", which you have finished",
                { Reading: true } => ", which you are reading",
                { Loved: true } => ", which you love",
                { NoteCount: > 1 } => $", where you have {first.NoteCount} notes",
                _ => string.Empty,
            };
            return candidate.Mentions > 2
                ? $"Cited {candidate.Mentions} times in {Short(first.Title)}{tail}."
                : $"Cited in {Short(first.Title)}{tail}.";
        }

        private static DiscoverPickDto Pick(
            string key, string title, string author, string why, string signal, string recommendedBy) =>
            EmptyPick(KeyPrefix + key, title, author) with { Why = why, Signal = signal, RecommendedBy = recommendedBy };
    }

    private static DiscoverPickDto EmptyPick(string key, string title, string author) =>
        new(
            Key: key,
            Title: title,
            Author: author,
            Isbn: null,
            PublishedDate: null,
            LengthLabel: null,
            FormatLabel: "Book",
            MediaKind: "book",
            SourceLabel: string.Empty,
            Why: string.Empty,
            Signal: string.Empty,
            RecommendedBy: string.Empty,
            IsInstantDownload: false,
            ProviderId: null,
            ExternalId: null,
            CoverUrl: null,
            ReadingListEntryId: null,
            ReadingListTier: null,
            OwnedBookId: null);

    // ------------------------------------------------------------------
    // One book
    // ------------------------------------------------------------------

    public async Task<DiscoverBookDto?> GetBookAsync(string? title, string? author, CancellationToken ct = default)
    {
        title = title?.Trim();
        author = author?.Trim();
        if (string.IsNullOrEmpty(title) || string.IsNullOrEmpty(author) || title.Length > 300 || author.Length > 300
            || BookCitationExtractor.KeyFor(author, title) is not { } key)
        {
            return null;
        }

        var lookup = catalog.FindAsync(title, author, ct);
        var books = await db.Books.AsNoTracking().Include(b => b.Work).ToListAsync(ct);
        var names = books.ToDictionary(book => book.Id);
        var surname = BookCitationExtractor.SurnameOf(author);

        // Two notes: the filter in the database is coarse, the match is not.
        var longest = title.Split([' ', ':', ',', '.', ';', '(', ')', '’', '\''], StringSplitOptions.RemoveEmptyEntries)
            .MaxBy(word => word.Length) ?? title;
        var kept = await db.Notes.AsNoTracking()
            .Where(n => n.Content.Contains(longest) || n.SelectedText != null && n.SelectedText.Contains(longest))
            .OrderByDescending(n => n.CreatedAt)
            .Select(n => new NoteText(n.Id, n.BookId, n.Kind, n.Content, n.SelectedText))
            .Take(400)
            .ToListAsync(ct);
        var notes = new List<DiscoverNoteDto>();
        foreach (var note in kept)
        {
            var wrote = DiscoverPassages.Find(note.Content, title, author);
            var found = wrote ?? DiscoverPassages.Find(note.SelectedText, title, author);
            if (found is null || !names.TryGetValue(note.BookId, out var book))
                continue;
            notes.Add(new DiscoverNoteDto(note.Id, note.BookId, book.Title, wrote is null ? "highlight" : "note", found.Text));
            if (notes.Count == MaxNotes)
                break;
        }

        var passages = await PassagesAsync(title, author, names, ct);
        var sameAuthor = books
            .Where(book => BookCitationExtractor.SurnameOf(book.Author) == surname
                && SameFirstLetter(book.Author, author))
            .DistinctBy(book => book.WorkId)
            .Select(book => new DiscoverOwnedBookDto(book.Id, book.Work?.Title is { Length: > 0 } name ? name : book.Title))
            .Take(6)
            .ToList();

        DiscoverFacts? facts = null;
        try
        {
            facts = await lookup;
            if (facts is not null)
                facts = await catalog.DescribeAsync(facts, ct).WaitAsync(LongerDescriptionWait, ct);
        }
        catch (TimeoutException)
        {
            // The short description is enough for now; the longer one is ready next time.
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            // The catalogues did not answer in time: the reader's own library still did.
        }

        var pick = EmptyPick(KeyPrefix + key, title, author);
        if (facts is not null)
            pick = WithFacts(pick, facts, ListDescriptionLength);
        var entry = await ReadingListEntryAsync(key, pick.Isbn, ct);
        var owned = books.FirstOrDefault(book => BookCitationExtractor.KeyFor(book.Author, book.Title) == key);
        pick = pick with
        {
            Why = ReasonFor(passages, notes, sameAuthor),
            RecommendedBy = passages.FirstOrDefault() is { } first ? Short(first.BookTitle) : "Discover",
            ReadingListEntryId = entry?.Id,
            ReadingListTier = entry is null ? null : entry.NextPosition is null ? "someday" : "next",
            OwnedBookId = owned?.Id,
        };
        return new DiscoverBookDto(
            pick, facts?.PageCount, facts?.Description, facts?.DescriptionSource, facts?.DescriptionUrl, facts?.CatalogUrl,
            notes, passages, sameAuthor);
    }

    private static string ReasonFor(
        IReadOnlyList<DiscoverPassageDto> passages, IReadOnlyList<DiscoverNoteDto> notes, IReadOnlyList<DiscoverOwnedBookDto> sameAuthor)
    {
        var titles = passages.Select(passage => Short(passage.BookTitle)).Distinct(StringComparer.Ordinal).ToList();
        return titles.Count switch
        {
            > 2 => $"{titles.Count} of your books name this one.",
            2 => $"{titles[0]} and {titles[1]} name this one.",
            1 => $"{titles[0]} names this one.",
            _ when notes.Count > 0 => "You named this one in your notes.",
            _ when sameAuthor.Count > 0 => $"You have {Short(sameAuthor[0].Title)} by the same author.",
            _ => string.Empty,
        };
    }

    private static bool SameFirstLetter(string? one, string other) =>
        BookCitationExtractor.Fold(one) is { Length: > 0 } a && BookCitationExtractor.Fold(other) is { Length: > 0 } b
        && (a[0] == b[0] || one!.Contains(',', StringComparison.Ordinal));

    private async Task<IReadOnlyList<DiscoverPassageDto>> PassagesAsync(
        string title, string author, IReadOnlyDictionary<Guid, BookModel> books, CancellationToken ct)
    {
        var cut = title.IndexOfAny([':', ';', '(']);
        var main = cut > 2 ? title[..cut] : title;
        var words = string.Join(' ', BookCitationExtractor.SurnameOf(author), new string(main
            .Select(c => char.IsLetterOrDigit(c) || c is '\'' or '’' ? c : ' ').ToArray()).Replace('’', '\''));
        var hits = await mentions.SearchAsync(words, books.Keys.ToList(), 100, ct);
        var matches = hits
            .Select(hit => (hit.Chunk, Passage: DiscoverPassages.Find(hit.Chunk.Text, title, author)))
            .Where(entry => entry.Passage is not null && books.ContainsKey(entry.Chunk.BookId))
            .Select(entry => (entry.Chunk, Passage: entry.Passage!, Book: books[entry.Chunk.BookId],
                IsReference: entry.Passage!.IsReference || DiscoverPassages.IsListing(entry.Chunk.HeadingPath)))
            .DistinctBy(entry => entry.Passage.Text)
            .ToList();
        // What a book says about it comes first, and no single book fills the
        // page. A book that only lists it is named once.
        var said = matches.Where(entry => !entry.IsReference)
            .GroupBy(entry => entry.Book.WorkId).SelectMany(group => group.Take(2)).Take(MaxPassages).ToList();
        var listed = matches.Where(entry => entry.IsReference && said.All(other => other.Book.WorkId != entry.Book.WorkId))
            .DistinctBy(entry => entry.Book.WorkId).Take(MaxReferences);
        var found = said.Concat(listed).ToList();

        var passages = new List<DiscoverPassageDto>(found.Count);
        foreach (var (chunk, passage, book, isReference) in found)
        {
            var locator = (chunk.SourceSegments.LastOrDefault(segment => segment.TextStart <= passage.Start)
                ?? chunk.SourceSegments.FirstOrDefault())?.Locator;
            var headings = await chapters.HeadingsAsync(chunk.BookId, chunk.HeadingPath, locator, ct);
            var location = locator is PdfBookTextSourceLocator pdf
                ? $"p. {(string.IsNullOrWhiteSpace(pdf.PageLabel) ? (pdf.PageIndex + 1).ToString(CultureInfo.InvariantCulture) : pdf.PageLabel.Trim())}"
                : headings.LastOrDefault(heading => !string.IsNullOrWhiteSpace(heading))?.Trim();
            passages.Add(new DiscoverPassageDto(
                chunk.BookId, book.Title, book.Author, passage.Text, location,
                BookTextReaderLink.Path(chunk.BookId, locator, passage.Text),
                isReference || DiscoverPassages.IsListing(headings)));
        }

        return passages;
    }

    private async Task<ReadingListEntryModel?> ReadingListEntryAsync(string key, string? isbn, CancellationToken ct)
    {
        var saved = await db.ReadingListEntries.AsNoTracking().OrderBy(entry => entry.CreatedAt).ToListAsync(ct);
        return saved.FirstOrDefault(entry => BookCitationExtractor.KeyFor(entry.Author, entry.Title) == key
            || isbn is not null && entry.Isbn == isbn);
    }

    public async Task<DiscoverCopiesDto> GetCopiesAsync(string? title, string? author, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(title) || BookCitationExtractor.SurnameOf(author) is not { Length: > 0 } surname)
            return new DiscoverCopiesDto([]);

        var enabled = await enablement.GetEnabledAsync(ct);
        var ids = enabled.Select(provider => provider.Id).ToHashSet(StringComparer.Ordinal);
        if (ids.Count == 0)
            return new DiscoverCopiesDto([]);

        var cut = title.IndexOfAny([':', ';', '(']);
        var main = (cut > 2 ? title[..cut] : title).Trim();
        var wanted = BookCitationExtractor.MainTitle(main);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(CopiesBudget);
        try
        {
            var result = await providers.SearchAsync(new ProviderDiscoveryRequest(main, null, 40, ids), timeout.Token);
            var names = result.Sources.ToDictionary(source => source.ProviderId, source => source.DisplayName, StringComparer.Ordinal);
            var copies = result.Items
                .Where(item => ids.Contains(item.ProviderId) && !string.IsNullOrWhiteSpace(item.Metadata.Title)
                    && BookCitationExtractor.MainTitle(item.Metadata.Title) is { } found
                    && (found == wanted || found.StartsWith(wanted + " ", StringComparison.Ordinal))
                    && $" {BookCitationExtractor.Fold(item.Metadata.Author)} ".Contains($" {surname} ", StringComparison.Ordinal))
                .Take(6)
                .Select(item => new DiscoverCopyDto(
                    item.ProviderId,
                    names.GetValueOrDefault(item.ProviderId) ?? item.ProviderId,
                    item.ExternalId,
                    item.Metadata.Title.Trim(),
                    item.Metadata.Author,
                    item.MediaKind == ProviderMediaKind.Audiobook ? "audiobook" : "ebook",
                    item.MediaKind == ProviderMediaKind.Audiobook ? item.Metadata.Narrator : item.Metadata.Language))
                .ToList();
            return new DiscoverCopiesDto(copies);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new DiscoverCopiesDto([]);
        }
        catch (Exception ex) when (ex is ProviderException or HttpRequestException)
        {
            logger.LogWarning(ex, "The free sources did not answer a Discover search.");
            return new DiscoverCopiesDto([]);
        }
    }

    public async Task<DiscoverCover?> GetCoverAsync(string? title, string? author, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(title) || string.IsNullOrWhiteSpace(author) || title.Length > 300 || author.Length > 300)
            return null;
        var facts = await catalog.FindAsync(title.Trim(), author.Trim(), ct);
        if (facts?.CoverUrl is not { } url)
            return null;
        var cover = await CoverDownload.TryUserUrlAsync(http, new Uri(url), logger, ct);
        return cover.Bytes is { } bytes
            ? new DiscoverCover(bytes, cover.FileExtension == ".png" ? "image/png" : "image/jpeg")
            : null;
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------

    public async Task<DiscoverPreferencesDto> UpdatePreferencesAsync(
        UpdateDiscoverPreferencesDto dto, CancellationToken ct = default)
    {
        var row = await SettingsRowAsync(ct);
        // The switches are kept for clients that still show them. Only the
        // shelves to leave out still change what Discover suggests.
        row.UseLibrary = dto.UseLibrary ?? row.UseLibrary;
        row.UseNotes = dto.UseNotes ?? row.UseNotes;
        row.IncludeShelves = dto.IncludeShelves ?? row.IncludeShelves;
        row.InstantOnly = dto.InstantOnly ?? row.InstantOnly;
        row.IncludeAudio = dto.IncludeAudio ?? row.IncludeAudio;
        if (dto.ExcludedCollectionIds is not null)
            row.ExcludedCollectionIdsJson = JsonSerializer.Serialize(dto.ExcludedCollectionIds.Distinct().ToList());
        return await SaveAsync(row, ct);
    }

    public async Task DismissAsync(string key, CancellationToken ct = default)
    {
        var trimmed = key?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > 300)
            return;
        var row = await SettingsRowAsync(ct);
        var dismissed = ParseDismissedKeys(row.DismissedKeysJson).ToList();
        if (dismissed.Contains(trimmed, StringComparer.Ordinal))
            return;

        dismissed.Add(trimmed);
        var json = JsonSerializer.Serialize(dismissed);
        // The oldest give way, by number or by the room there is for them.
        while (dismissed.Count > MaxDismissedKeys || json.Length > DiscoverSettingsModel.MaxDismissedKeysJsonLength)
        {
            dismissed.RemoveAt(0);
            json = JsonSerializer.Serialize(dismissed);
        }

        row.DismissedKeysJson = json;
        await SaveAsync(row, ct);
    }

    public async Task RestoreAsync(string key, CancellationToken ct = default)
    {
        var row = await SettingsRowAsync(ct);
        var dismissed = ParseDismissedKeys(row.DismissedKeysJson).ToList();
        if (!dismissed.Remove(key.Trim()))
            return;
        row.DismissedKeysJson = JsonSerializer.Serialize(dismissed);
        await SaveAsync(row, ct);
    }

    public async Task<DiscoverPreferencesDto> ResetAsync(CancellationToken ct = default)
    {
        var row = await SettingsRowAsync(ct);
        row.UseLibrary = true;
        row.UseNotes = true;
        row.IncludeShelves = true;
        row.InstantOnly = false;
        row.IncludeAudio = true;
        row.ExcludedCollectionIdsJson = "[]";
        row.DismissedKeysJson = "[]";
        return await SaveAsync(row, ct);
    }

    private async Task<DiscoverSettingsModel> SettingsRowAsync(CancellationToken ct)
    {
        var row = await db.DiscoverSettings.FirstOrDefaultAsync(s => s.Id == DiscoverSettingsModel.SingletonId, ct);
        if (row is null)
        {
            row = new DiscoverSettingsModel();
            db.DiscoverSettings.Add(row);
        }

        return row;
    }

    private async Task<DiscoverPreferencesDto> SaveAsync(DiscoverSettingsModel row, CancellationToken ct)
    {
        row.UpdatedAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return PreferencesDto(row, ParseExcludedIds(row.ExcludedCollectionIdsJson), ParseDismissedKeys(row.DismissedKeysJson).Count);
    }

    private static DiscoverPreferencesDto PreferencesDto(
        DiscoverSettingsModel row, IReadOnlyList<Guid> excluded, int dismissedCount) =>
        new(row.UseLibrary, row.UseNotes, row.IncludeShelves, row.InstantOnly, row.IncludeAudio, excluded, dismissedCount);

    private static IReadOnlyList<Guid> ParseExcludedIds(string? json) =>
        ParseList<Guid>(json).Distinct().ToList();

    private static IReadOnlyList<string> ParseDismissedKeys(string? json) =>
        ParseList<string>(json)
            .Where(key => !string.IsNullOrWhiteSpace(key))
            .Select(key => key.Trim())
            .Distinct(StringComparer.Ordinal)
            .TakeLast(MaxDismissedKeys)
            .ToList();

    private static List<T> ParseList<T>(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return [];
        try
        {
            return JsonSerializer.Deserialize<List<T>>(json) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    private sealed record NoteText(Guid Id, Guid BookId, string Kind, string Content, string? SelectedText);
}
