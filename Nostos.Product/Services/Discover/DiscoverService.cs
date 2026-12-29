using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Providers;
using Nostos.Backend.Providers.Contracts;
using Nostos.Backend.Providers.Discovery;
using Nostos.Backend.Services.Library;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Services.Discover;

/// <summary>
/// Local-first Discover engine: a curated editorial shelf scored against the
/// reader's library and notes, enriched opportunistically by enabled providers
/// within a short bounded budget. No AI service is required, and a slow or
/// offline provider never fails the response.
/// </summary>
public sealed class DiscoverService(
    NostosDbContext db,
    IProviderEnablementService enablement,
    IProviderDiscovery discovery,
    ILogger<DiscoverService> logger) : IDiscoverService
{
    public const int MaxDismissedKeys = 500;

    private const int MaxPickCount = 7;
    private const int ShelfLimit = 4;
    private const int ProviderQueryLimit = 8;
    private const string EditorialRecommendedBy = "Discover · Around your library";
    private const string FreshRecommendedBy = "Discover · Fresh start";
    private const string EditorialFallbackSignal = "A quiet pick to broaden your shelf";
    private const string SomedaySavedWhy = "Saved to your Someday list.";
    private const string UnreadFallbackWhy = "Waiting on your shelf whenever you want a fresh start.";
    private const int MaxPicksPerSource = 2;
    private const int MaxPicksPerMood = 2;
    private const int MaxProviderTableSlots = 3;
    private const int MaxProviderTitleLength = 90;
    private const int MaxProviderDescriptionLength = 160;
    private const int PreferredSentenceMinLength = 35;
    private const int PreferredSentenceMaxLength = 135;
    private const int ProviderDescriptionExcerptLength = 125;
    private const int MaxShortPageCount = 250;

    private static readonly TimeSpan MaxShortAudioDuration = TimeSpan.FromHours(5);

    private static readonly string[] CanonicalMoods = ["short", "atmospheric", "essays", "audio"];

    private static readonly string[] ShortCategoryPhrases =
    [
        "shorts", "short stories", "short story", "short fiction", "novella", "novellas",
        "novelette", "novelettes", "poetry", "poems", "poem", "verse", "fables",
        "fairy tales", "folk tales", "ghost stories", "tales", "one act",
        "plays", "drama", "aphorisms", "sketches",
    ];

    private static readonly string[] ShortTitlePhrases =
    [
        "short stories", "short fiction", "novella", "novellas", "poems", "poetry",
        "fables", "fairy tales", "tales",
    ];

    private static readonly string[] LongFormRejectPhrases =
    [
        "omnibus", "trilogy", "saga", "chronicles", "collected novels", "complete novels",
    ];

    private static readonly string[] EssayCategoryPhrases =
    [
        "essay", "essays", "nonfiction", "non fiction", "philosophy", "philosophical",
        "letters", "correspondence", "criticism", "literary criticism", "memoir", "memoirs",
        "autobiography", "biography", "diaries", "diary", "journal", "journals",
        "natural history", "nature writing", "reflections", "meditations", "aphorisms",
        "lectures", "treatise", "treatises", "speeches", "discourses", "ethics",
        "political science", "sociology", "psychology", "economics", "history", "science",
        "travel",
    ];

    private static readonly string[] EssayTitlePhrases =
    [
        "essay", "essays", "letters", "correspondence", "meditations", "reflections",
        "treatise", "treatises", "lectures", "discourses", "memoir", "memoirs",
        "autobiography", "diary", "diaries", "aphorisms", "criticism",
    ];

    private static readonly string[] AtmosphericPhrases =
    [
        "gothic", "gothic fiction", "ghost", "ghosts", "ghost stories", "supernatural",
        "horror", "horror tales", "mystery", "mysteries", "detective", "uncanny", "eerie",
        "haunted", "weird", "sea stories", "maritime", "nature", "wilderness", "forest",
        "winter", "night", "nocturnal", "solitude", "melancholy", "dream", "surreal",
        "mythology", "folklore", "fairy tales", "poetry", "pastoral", "atmospheric",
        "labyrinth", "moors", "island", "voyages", "vampires", "occult", "macabre",
        "psychological fiction", "suspense",
    ];

    private static readonly HashSet<string> DanglingExcerptWords = new(StringComparer.OrdinalIgnoreCase)
    {
        "and", "or", "of", "the", "a", "an", "to", "in", "for", "with", "by",
    };

    private static readonly HashSet<string> SentenceAbbreviations = new(StringComparer.OrdinalIgnoreCase)
    {
        "mr", "mrs", "ms", "dr", "st", "prof", "jr", "sr", "no", "vol", "vs", "rev", "gen", "lt", "capt", "etc",
    };

    private static readonly TimeSpan DefaultProviderBudget = TimeSpan.FromMilliseconds(1200);
    private static readonly TimeSpan InstantOnlyProviderBudget = TimeSpan.FromMilliseconds(2500);

    private static readonly Regex NoisyProviderTitlePattern = new(
        @"\b(?:" +
        @"vol\.?\s*(?:\d+|[ivxlcdm]*[ivx][ivxlcdm]*)\b|" +
        @"volume\s+(?:\d+|[ivxlcdm]*[ivx][ivxlcdm]*)\b|" +
        @"part\s+(?:\d+|[ivxlcdm]*[ivx][ivxlcdm]*)\b|" +
        @"book\s+(?:\d+|[ivxlcdm]*[ivx][ivxlcdm]*)\s+of\b|" +
        @"complete\s+works\b|" +
        @"index\s+to\b|" +
        @"catalog(?:ue)?\b|" +
        @"dictionary\s+of\b|" +
        @"encyclopa?edia\b|" +
        @"works\s+of\b" +
        @")",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly string[] Moods = ["all", "short", "atmospheric", "essays", "audio"];

    private static readonly string[] AllFreshQueries =
        ["short stories", "essays", "gothic", "nature", "poetry", "classic fiction"];

    private static readonly string[] ShortFreshQueries =
        ["short stories", "novella", "fairy tales", "poetry"];

    private static readonly string[] AtmosphericFreshQueries =
        ["gothic", "ghost stories", "nature writing", "sea stories"];

    private static readonly string[] EssaysFreshQueries =
        ["essays", "letters", "nature writing", "criticism"];

    private static readonly string[] AudioFreshQueries =
        ["classic fiction", "short stories", "poetry", "essays"];

    private static readonly HashSet<string> GenericTags = new(StringComparer.Ordinal)
    {
        "fiction", "general", "novel", "novels", "literature", "classic", "classics",
        "book", "books", "adult", "unknown", "other", "misc", "miscellaneous",
    };

    private static readonly HashSet<string> StopWords = new(StringComparer.Ordinal)
    {
        "a", "about", "above", "after", "again", "against", "all", "also", "an", "and",
        "any", "are", "as", "at", "be", "because", "been", "before", "being", "below",
        "between", "both", "but", "by", "can", "could", "did", "do", "does", "down",
        "during", "each", "every", "few", "for", "from", "further", "had", "has", "have",
        "having", "he", "her", "here", "hers", "herself", "him", "himself", "his", "how",
        "however", "i", "if", "in", "into", "is", "it", "its", "itself", "just", "less",
        "like", "made", "make", "many", "may", "me", "might", "more", "most", "much",
        "must", "my", "myself", "no", "nor", "not", "now", "of", "off", "on", "once",
        "one", "only", "or", "other", "others", "our", "ours", "ourselves", "out", "over",
        "own", "per", "same", "she", "should", "so", "some", "such", "than", "that",
        "the", "their", "theirs", "them", "themselves", "then", "there", "these", "they",
        "this", "those", "through", "to", "too", "under", "until", "up", "upon", "us",
        "very", "was", "we", "were", "what", "when", "where", "which", "while", "who",
        "whom", "why", "will", "with", "within", "without", "would", "you", "your",
        "yours", "yourself", "yourselves", "story", "stories", "written", "author",
    };

    public async Task<DiscoverResponseDto> GetAsync(
        string? mood, int seed, CancellationToken ct = default)
    {
        var normalizedMood = NormalizeMood(mood);
        var normalizedSeed = Math.Max(0, seed);

        var settings = await db.DiscoverSettings.AsNoTracking()
            .FirstOrDefaultAsync(s => s.Id == DiscoverSettingsModel.SingletonId, ct)
            ?? new DiscoverSettingsModel();

        var excludedIds = ParseExcludedIds(settings.ExcludedCollectionIdsJson);
        var dismissed = ParseDismissedKeys(settings.DismissedKeysJson).ToHashSet(StringComparer.Ordinal);
        var preferences = BuildPreferencesDto(settings, excludedIds, dismissed.Count);

        var collections = await db.Collections.AsNoTracking().ToListAsync(ct);
        var memberships = await db.BookCollections.AsNoTracking().ToListAsync(ct);
        var collectionCounts = memberships
            .GroupBy(m => m.CollectionId)
            .ToDictionary(
                group => group.Key,
                group => group.Select(m => m.BookId).Distinct().Count());

        var collectionOptions = collections
            .OrderBy(c => c.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(c => c.Name, StringComparer.Ordinal)
            .Select(c => new DiscoverCollectionOptionDto(
                c.Id, c.Name, collectionCounts.GetValueOrDefault(c.Id)))
            .ToList();

        var allBooks = await db.Books.AsNoTracking()
            .Include(b => b.Work)
            .Include(b => b.BookCollections)
            .OrderBy(b => b.CreatedAt)
            .ThenBy(b => b.Id)
            .ToListAsync(ct);

        var excludedSet = excludedIds.ToHashSet();
        var eligibleBooks = allBooks
            .Where(b => !b.BookCollections.Any(bc => excludedSet.Contains(bc.CollectionId)))
            .ToList();

        var readingList = await db.ReadingListEntries.AsNoTracking()
            .OrderBy(e => e.CreatedAt)
            .ThenBy(e => e.Id)
            .ToListAsync(ct);

        var usingLibrarySignals = settings.UseLibrary && eligibleBooks.Count > 0;
        var signals = usingLibrarySignals
            ? await BuildTasteSignalsAsync(eligibleBooks, settings.UseNotes, ct)
            : TasteSignals.Empty;

        var ownedBooks = BuildOwnedBooks(allBooks);
        var collectionNames = collections.ToDictionary(c => c.Id, c => c.Name);
        var shelves = settings.IncludeShelves
            ? BuildWaitingOnShelves(
                allBooks,
                eligibleBooks,
                readingList,
                collectionNames,
                ownedBooks,
                settings.IncludeAudio)
            : [];

        var candidates = await BuildCandidatesAsync(
            normalizedMood,
            normalizedSeed,
            settings,
            usingLibrarySignals,
            signals,
            ownedBooks,
            dismissed,
            ct);

        if (shelves.Count > 0)
        {
            candidates = candidates
                .Where(candidate => !IsOnWaitingShelf(candidate, shelves, readingList))
                .ToList();
        }

        var ordered = OrderCandidates(
            candidates, normalizedSeed, usingLibrarySignals, normalizedMood, settings.InstantOnly);
        var spotlight = ordered.Count > 0 ? ToPickDto(ordered[0], readingList) : null;
        var table = ordered
            .Skip(1)
            .Take(MaxPickCount - 1)
            .Select(candidate => ToPickDto(candidate, readingList))
            .ToList();

        return new DiscoverResponseDto(
            Preferences: preferences,
            Mood: normalizedMood,
            LibraryBookCount: eligibleBooks.Count,
            UsingLibrarySignals: usingLibrarySignals,
            Spotlight: spotlight,
            Table: table,
            WaitingOnShelves: shelves,
            Collections: collectionOptions);
    }

    public async Task<DiscoverPreferencesDto> UpdatePreferencesAsync(
        UpdateDiscoverPreferencesDto dto, CancellationToken ct = default)
    {
        var row = await db.DiscoverSettings
            .FirstOrDefaultAsync(s => s.Id == DiscoverSettingsModel.SingletonId, ct);
        if (row is null)
        {
            row = new DiscoverSettingsModel();
            db.DiscoverSettings.Add(row);
        }

        if (dto.UseLibrary is { } useLibrary)
            row.UseLibrary = useLibrary;
        if (dto.UseNotes is { } useNotes)
            row.UseNotes = useNotes;
        if (dto.IncludeShelves is { } includeShelves)
            row.IncludeShelves = includeShelves;
        if (dto.InstantOnly is { } instantOnly)
            row.InstantOnly = instantOnly;
        if (dto.IncludeAudio is { } includeAudio)
            row.IncludeAudio = includeAudio;
        if (dto.ExcludedCollectionIds is not null)
        {
            var excluded = dto.ExcludedCollectionIds.Distinct().ToList();
            row.ExcludedCollectionIdsJson = JsonSerializer.Serialize(excluded);
        }

        row.UpdatedAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);

        return BuildPreferencesDto(
            row,
            ParseExcludedIds(row.ExcludedCollectionIdsJson),
            ParseDismissedKeys(row.DismissedKeysJson).Count);
    }

    public async Task DismissAsync(string key, CancellationToken ct = default)
    {
        var trimmed = key?.Trim();
        if (string.IsNullOrEmpty(trimmed))
            return;

        var row = await db.DiscoverSettings
            .FirstOrDefaultAsync(s => s.Id == DiscoverSettingsModel.SingletonId, ct);
        if (row is null)
        {
            row = new DiscoverSettingsModel();
            db.DiscoverSettings.Add(row);
        }

        var dismissed = ParseDismissedKeys(row.DismissedKeysJson).ToList();
        if (dismissed.Contains(trimmed, StringComparer.Ordinal))
            return;

        dismissed.Add(trimmed);
        while (dismissed.Count > MaxDismissedKeys)
            dismissed.RemoveAt(0);

        row.DismissedKeysJson = JsonSerializer.Serialize(dismissed);
        row.UpdatedAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
    }

    public async Task<DiscoverPreferencesDto> ResetAsync(CancellationToken ct = default)
    {
        var row = await db.DiscoverSettings
            .FirstOrDefaultAsync(s => s.Id == DiscoverSettingsModel.SingletonId, ct);
        if (row is null)
        {
            var defaults = new DiscoverSettingsModel();
            return BuildPreferencesDto(defaults, [], 0);
        }

        row.UseLibrary = true;
        row.UseNotes = true;
        row.IncludeShelves = true;
        row.InstantOnly = false;
        row.IncludeAudio = true;
        row.ExcludedCollectionIdsJson = "[]";
        row.DismissedKeysJson = "[]";
        row.UpdatedAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);

        return BuildPreferencesDto(row, [], 0);
    }

    // ------------------------------------------------------------------
    // Library signals
    // ------------------------------------------------------------------

    private async Task<TasteSignals> BuildTasteSignalsAsync(
        IReadOnlyList<BookModel> books, bool includeNotes, CancellationToken ct)
    {
        var signals = new TasteSignals();

        foreach (var book in books)
        {
            var work = book.Work;
            var favorite = work?.IsFavorite == true;
            var rating = work?.Rating ?? 0;
            var editionRating = book.Progress.Rating;
            var finished = book.Progress.FinishedAt is not null
                || book.Progress.ProgressPercent >= 100;
            var reading = !finished
                && (book.Progress.ProgressPercent > 0 || book.Progress.LastReadAt is not null);
            var loved = favorite || rating >= 4 || editionRating >= 4;
            var weight = (favorite ? 4.0 : 0)
                + (rating >= 4 ? rating : 0)
                + (editionRating >= 4 ? editionRating : 0)
                + (finished ? 2.0 : 0)
                + (reading ? 1.5 : 0);
            var signalPhrase = SignalPhraseFor(book.Title, loved, finished, reading);
            var sourceKey = BookSourceKey(book.Title);

            if (weight > 0 && !string.IsNullOrWhiteSpace(book.Author))
            {
                var normalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(book.Author);
                if (normalizedAuthor.Length > 0)
                {
                    Accumulate(
                        signals.Authors,
                        normalizedAuthor,
                        book.Author.Trim(),
                        book.Title,
                        signalPhrase,
                        sourceKey,
                        weight);
                }
            }

            var categories = string.IsNullOrWhiteSpace(work?.Categories)
                ? book.Metadata.Categories
                : work!.Categories;
            foreach (var category in SplitTags(categories))
            {
                var normalized = NormalizeText(category);
                if (normalized.Length == 0 || IsGenericTag(normalized))
                    continue;
                Accumulate(
                    signals.Categories,
                    normalized,
                    category,
                    book.Title,
                    signalPhrase,
                    sourceKey,
                    1.0 + weight * 0.5);
            }

            var description = string.IsNullOrWhiteSpace(work?.Description)
                ? book.Metadata.Description
                : work!.Description;
            if (!string.IsNullOrWhiteSpace(description))
            {
                foreach (var keyword in ExtractKeywords(description))
                {
                    Accumulate(
                        signals.Keywords,
                        keyword,
                        keyword,
                        book.Title,
                        signalPhrase,
                        sourceKey,
                        1.0);
                }
            }
        }

        if (!includeNotes || books.Count == 0)
            return signals;

        var bookIds = books.Select(b => b.Id).ToList();
        var topicRows = await (
            from noteTopic in db.NoteTopics.AsNoTracking()
            join note in db.Notes.AsNoTracking() on noteTopic.NoteId equals note.Id
            join topic in db.Topics.AsNoTracking() on noteTopic.TopicId equals topic.Id
            where bookIds.Contains(note.BookId)
            select topic.Topic).ToListAsync(ct);

        foreach (var rawTopic in topicRows)
        {
            var display = rawTopic.Trim();
            if (display.Length == 0)
                continue;
            var key = NormalizeText(display);
            if (key.Length == 0)
                continue;
            signals.Topics[key] = signals.Topics.TryGetValue(key, out var existing)
                ? existing with { Count = existing.Count + 1 }
                : new TopicMatch(display, 1);
        }

        return signals;
    }

    private static void Accumulate(
        Dictionary<string, MatchInfo> map,
        string key,
        string label,
        string bookTitle,
        string signalPhrase,
        string sourceKey,
        double weight)
    {
        map[key] = map.TryGetValue(key, out var existing)
            ? existing with { Weight = existing.Weight + weight }
            : new MatchInfo(label, bookTitle, signalPhrase, sourceKey, weight);
    }

    private static string SignalPhraseFor(string title, bool loved, bool finished, bool reading)
    {
        if (loved)
            return $"Because you loved {title}";
        if (finished)
            return $"Because you finished {title}";
        if (reading)
            return $"While you read {title}";
        return $"Beside {title} on your shelf";
    }

    private static string BookSourceKey(string title) =>
        $"book:{BookIdentityNormalizer.NormalizeTitle(title)}";

    private static string TopicSourceKey(string topic) =>
        $"topic:{NormalizeText(topic)}";

    private static IReadOnlyList<OwnedBook> BuildOwnedBooks(IReadOnlyList<BookModel> allBooks)
    {
        var owned = new List<OwnedBook>(allBooks.Count);
        foreach (var book in allBooks)
        {
            var isbns = new HashSet<string>(StringComparer.Ordinal);
            AddStoredIsbn(isbns, book.NormalizedIsbn);
            if (book is PhysicalBookModel physical)
                AddStoredIsbn(isbns, physical.Isbn);
            else if (book is EBookModel ebook)
                AddStoredIsbn(isbns, ebook.Isbn);

            owned.Add(new OwnedBook(
                BookIdentityNormalizer.NormalizeTitle(book.Title),
                BookIdentityNormalizer.NormalizeAuthor(book.Author),
                isbns));
        }
        return owned;
    }

    private static void AddStoredIsbn(HashSet<string> isbns, string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return;
        isbns.Add(value.Trim());
        if (BookIdentityNormalizer.NormalizeIsbn(value) is { } normalized)
            isbns.Add(normalized);
    }

    private static bool IsOwned(
        string title,
        string? author,
        string? isbn,
        IReadOnlyList<OwnedBook> ownedBooks)
    {
        var normalizedIsbn = BookIdentityNormalizer.NormalizeIsbn(isbn);
        var normalizedTitle = BookIdentityNormalizer.NormalizeTitle(title);
        var normalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(author);

        foreach (var book in ownedBooks)
        {
            if (normalizedIsbn is not null && book.Isbns.Contains(normalizedIsbn))
                return true;

            if (normalizedTitle.Length == 0 || book.NormalizedTitle != normalizedTitle)
                continue;

            if (normalizedAuthor.Length == 0
                || book.NormalizedAuthor.Length == 0
                || book.NormalizedAuthor == normalizedAuthor)
            {
                return true;
            }
        }

        return false;
    }

    // ------------------------------------------------------------------
    // Candidate construction
    // ------------------------------------------------------------------

    private async Task<List<CandidateSeed>> BuildCandidatesAsync(
        string mood,
        int seed,
        DiscoverSettingsModel settings,
        bool usingLibrarySignals,
        TasteSignals signals,
        IReadOnlyList<OwnedBook> ownedBooks,
        IReadOnlySet<string> dismissed,
        CancellationToken ct)
    {
        var recommendedBy = usingLibrarySignals ? EditorialRecommendedBy : FreshRecommendedBy;

        var providerSeeds = new List<CandidateSeed>();
        var enabledProviders = await enablement.GetEnabledAsync(ct);
        if (enabledProviders.Count > 0)
        {
            var providerIds = enabledProviders.Select(p => p.Id).ToHashSet(StringComparer.Ordinal);
            var displayNames = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var registration in enabledProviders)
                displayNames[registration.Id] = registration.Provider.DisplayName;

            var queries = BuildProviderQueries(signals, mood, seed, usingLibrarySignals);
            var fetched = await FetchProviderCandidatesAsync(
                queries,
                mood,
                settings.IncludeAudio,
                settings.InstantOnly,
                providerIds,
                displayNames,
                recommendedBy,
                ct);

            foreach (var candidate in fetched)
            {
                if (dismissed.Contains(candidate.Key))
                    continue;
                if (IsOwned(candidate.Title, candidate.Author, candidate.Isbn, ownedBooks))
                    continue;
                if (providerSeeds.Any(existing => IsSameBook(existing, candidate.Title, candidate.Author)))
                    continue;
                providerSeeds.Add(candidate);
            }
        }

        var editorialSeeds = new List<CandidateSeed>();
        if (!settings.InstantOnly)
        {
            foreach (var book in DiscoverEditorialCatalog.Books)
            {
                if (mood != "all" && !book.Moods.Contains(mood, StringComparer.Ordinal))
                    continue;
                if (!settings.IncludeAudio
                    && string.Equals(book.MediaKind, "audiobook", StringComparison.Ordinal))
                {
                    continue;
                }
                if (dismissed.Contains(book.Key))
                    continue;
                if (IsOwned(book.Title, book.Author, book.Isbn, ownedBooks))
                    continue;
                if (providerSeeds.Any(existing => IsSameBook(existing, book.Title, book.Author)))
                    continue;
                if (editorialSeeds.Any(existing => IsSameBook(existing, book.Title, book.Author)))
                    continue;

                var scoring = ScoreEditorial(book, signals, mood, usingLibrarySignals);
                editorialSeeds.Add(new CandidateSeed(
                    Key: book.Key,
                    Title: book.Title,
                    Author: book.Author,
                    Isbn: book.Isbn,
                    PublishedDate: book.PublishedDate,
                    LengthLabel: book.LengthLabel,
                    FormatLabel: book.FormatLabel,
                    MediaKind: book.MediaKind,
                    SourceLabel: book.SourceLabel,
                    Why: book.Why,
                    Signal: scoring.Signal,
                    RecommendedBy: recommendedBy,
                    IsInstantDownload: false,
                    ProviderId: null,
                    ExternalId: null,
                    CoverUrl: null,
                    Score: scoring.Score,
                    Themes: book.Themes,
                    SourceKey: scoring.SourceKey,
                    Moods: book.Moods));
            }
        }

        var candidates = new List<CandidateSeed>(editorialSeeds.Count + providerSeeds.Count);
        candidates.AddRange(editorialSeeds);
        candidates.AddRange(providerSeeds);
        return candidates;
    }

    private static EditorialScore ScoreEditorial(
        EditorialBook book,
        TasteSignals signals,
        string mood,
        bool usingLibrarySignals)
    {
        if (!usingLibrarySignals)
        {
            return new EditorialScore(
                mood == "all" ? 1 : 3,
                FreshEditorialSignal(mood),
                null);
        }

        var themes = NormalizeThemes(book.Themes);
        var themeTokens = ThemeTokens(themes);
        var bestScore = 0.0;
        string? bestSignal = null;
        string? bestSourceKey = null;

        void Consider(double score, string signal, string? sourceKey)
        {
            if (bestSignal is null || score > bestScore)
            {
                bestScore = score;
                bestSignal = signal;
                bestSourceKey = sourceKey;
            }
        }

        var normalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(book.Author);
        if (normalizedAuthor.Length > 0
            && signals.Authors.TryGetValue(normalizedAuthor, out var authorMatch))
        {
            Consider(
                10 + authorMatch.Weight,
                authorMatch.SignalPhrase,
                authorMatch.SourceKey);
        }

        foreach (var topic in signals.Topics.Values)
        {
            var topicText = NormalizeText(topic.Topic);
            if (topicText.Length > 0 && ThemesMatchPhrase(themes, topicText))
            {
                Consider(
                    8 + topic.Count * 1.5,
                    $"From your notes on {topic.Topic}",
                    TopicSourceKey(topic.Topic));
            }
        }

        foreach (var category in signals.Categories.Values)
        {
            var categoryText = NormalizeText(category.Label);
            if (categoryText.Length > 0 && ThemesMatchPhrase(themes, categoryText))
            {
                Consider(
                    6 + category.Weight,
                    category.SignalPhrase,
                    category.SourceKey);
            }
        }

        foreach (var keyword in signals.Keywords.Values)
        {
            if (themeTokens.Contains(keyword.Label))
            {
                Consider(
                    2 + keyword.Weight,
                    keyword.SignalPhrase,
                    keyword.SourceKey);
            }
        }

        if (mood != "all")
            Consider(3, $"Matches your {MoodLabel(mood)} mood", null);

        return bestSignal is null
            ? new EditorialScore(0, EditorialFallbackSignal, null)
            : new EditorialScore(bestScore, bestSignal, bestSourceKey);
    }

    // ------------------------------------------------------------------
    // Provider enrichment
    // ------------------------------------------------------------------

    private static IReadOnlyList<ProviderQuery> BuildProviderQueries(
        TasteSignals signals, string mood, int seed, bool usingLibrarySignals)
    {
        var queries = new List<ProviderQuery>(2);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        // When a specific mood is selected, keep at most one slot for library
        // signals and reserve the second slot for a mood-curated query so strict
        // mood filtering still surfaces instant-download matches.
        var libraryLimit = mood == "all" ? 2 : 1;

        void AddLibraryQuery(string? query, double score, string? signal, string? sourceKey)
        {
            if (queries.Count >= libraryLimit || string.IsNullOrWhiteSpace(query))
                return;
            var trimmed = query.Trim();
            if (trimmed.Length < 2 || !seen.Add(trimmed))
                return;
            queries.Add(new ProviderQuery(trimmed, score, signal, sourceKey));
        }

        if (usingLibrarySignals)
        {
            var topAuthor = signals.Authors.Values
                .OrderByDescending(a => a.Weight)
                .ThenBy(a => a.Label, StringComparer.OrdinalIgnoreCase)
                .FirstOrDefault();
            if (topAuthor is not null)
            {
                AddLibraryQuery(
                    topAuthor.Label,
                    10 + topAuthor.Weight,
                    topAuthor.SignalPhrase,
                    topAuthor.SourceKey);
            }

            var topTopic = signals.Topics.Values
                .OrderByDescending(t => t.Count)
                .ThenBy(t => t.Topic, StringComparer.OrdinalIgnoreCase)
                .FirstOrDefault();
            if (topTopic is not null)
            {
                AddLibraryQuery(
                    topTopic.Topic,
                    8 + topTopic.Count * 1.5,
                    $"From your notes on {topTopic.Topic}",
                    TopicSourceKey(topTopic.Topic));
            }

            var topCategory = signals.Categories.Values
                .OrderByDescending(c => c.Weight)
                .ThenBy(c => c.Label, StringComparer.OrdinalIgnoreCase)
                .FirstOrDefault();
            if (topCategory is not null)
            {
                AddLibraryQuery(
                    topCategory.Label,
                    6 + topCategory.Weight,
                    topCategory.SignalPhrase,
                    topCategory.SourceKey);
            }
        }

        if (queries.Count < 2)
        {
            var curated = CuratedQueries(mood);
            var start = curated.Length == 0 ? 0 : seed % curated.Length;
            for (var i = 0; i < curated.Length && queries.Count < 2; i++)
            {
                var query = curated[(start + i) % curated.Length];
                if (seen.Add(query))
                    queries.Add(new ProviderQuery(query, mood == "all" ? 1 : 3, null, null));
            }
        }

        return queries;
    }

    private static string[] CuratedQueries(string mood) => mood switch
    {
        "short" => ShortFreshQueries,
        "atmospheric" => AtmosphericFreshQueries,
        "essays" => EssaysFreshQueries,
        "audio" => AudioFreshQueries,
        _ => AllFreshQueries,
    };

    private async Task<IReadOnlyList<CandidateSeed>> FetchProviderCandidatesAsync(
        IReadOnlyList<ProviderQuery> queries,
        string mood,
        bool includeAudio,
        bool instantOnly,
        IReadOnlySet<string> providerIds,
        IReadOnlyDictionary<string, string> displayNames,
        string recommendedBy,
        CancellationToken ct)
    {
        if (queries.Count == 0 || providerIds.Count == 0 || (mood == "audio" && !includeAudio))
            return [];

        ProviderMediaKind? kind = mood == "audio"
            ? ProviderMediaKind.Audiobook
            : !includeAudio
                ? ProviderMediaKind.Ebook
                : null;

        var budget = instantOnly ? InstantOnlyProviderBudget : DefaultProviderBudget;
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(budget);

        try
        {
            var tasks = queries
                .Select(query => SearchProviderQueryAsync(
                    query,
                    mood,
                    includeAudio,
                    kind,
                    providerIds,
                    displayNames,
                    recommendedBy,
                    ct,
                    timeoutCts.Token))
                .ToArray();

            // WaitAsync is a hard outer bound: even a provider that ignores the
            // token cannot hold the response past the budget.
            var all = Task.WhenAll(tasks);
            var results = await all.WaitAsync(timeoutCts.Token);
            return results.SelectMany(result => result).ToList();
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            logger.LogDebug(
                "Discover provider enrichment timed out after {Budget}ms.",
                budget.TotalMilliseconds);
            return [];
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "Discover provider enrichment failed; continuing with local picks.");
            return [];
        }
    }

    private async Task<IReadOnlyList<CandidateSeed>> SearchProviderQueryAsync(
        ProviderQuery query,
        string mood,
        bool includeAudio,
        ProviderMediaKind? kind,
        IReadOnlySet<string> providerIds,
        IReadOnlyDictionary<string, string> displayNames,
        string recommendedBy,
        CancellationToken callerToken,
        CancellationToken providerToken)
    {
        try
        {
            var result = await discovery.SearchAsync(
                new ProviderDiscoveryRequest(query.Query, kind, ProviderQueryLimit, providerIds),
                providerToken);

            var names = new Dictionary<string, string>(displayNames, StringComparer.Ordinal);
            foreach (var source in result.Sources)
            {
                if (!string.IsNullOrWhiteSpace(source.DisplayName))
                    names[source.ProviderId] = source.DisplayName;
            }

            var candidates = new List<CandidateSeed>();
            foreach (var item in result.Items)
            {
                if (!providerIds.Contains(item.ProviderId))
                    continue;
                if (item.MediaKind == ProviderMediaKind.Audiobook && !includeAudio)
                    continue;

                var title = item.Metadata.Title?.Trim();
                var externalId = item.ExternalId;
                if (string.IsNullOrWhiteSpace(title) || string.IsNullOrWhiteSpace(externalId))
                    continue;
                if (IsNoisyProviderTitle(title, item.Metadata.Subtitle))
                    continue;
                if (!MatchesProviderMood(item, mood))
                    continue;

                var sourceLabel = names.TryGetValue(item.ProviderId, out var displayName)
                    && !string.IsNullOrWhiteSpace(displayName)
                    ? displayName
                    : item.ProviderId;
                var isAudiobook = item.MediaKind == ProviderMediaKind.Audiobook;
                var coverUrl = item.Cover is null
                    ? null
                    : $"/api/providers/{Uri.EscapeDataString(item.ProviderId)}/items/{Uri.EscapeDataString(item.ExternalId)}/cover";
                var signal = query.LibrarySignal ?? FreshProviderSignal(mood, sourceLabel);
                var description = CleanProviderDescription(item.Metadata.Description);
                var why = description ?? string.Empty;

                candidates.Add(new CandidateSeed(
                    Key: $"provider:{item.ProviderId}:{item.ExternalId}",
                    Title: title,
                    Author: item.Metadata.Author?.Trim() ?? string.Empty,
                    Isbn: null,
                    PublishedDate: item.Metadata.PublishedDate,
                    LengthLabel: ProviderLengthLabel(item),
                    FormatLabel: isAudiobook ? "Audiobook" : "Ebook",
                    MediaKind: isAudiobook ? "audiobook" : "ebook",
                    SourceLabel: sourceLabel,
                    Why: why,
                    Signal: signal,
                    RecommendedBy: recommendedBy,
                    IsInstantDownload: true,
                    ProviderId: item.ProviderId,
                    ExternalId: item.ExternalId,
                    CoverUrl: coverUrl,
                    Score: query.Score,
                    Themes: [],
                    SourceKey: query.SourceKey,
                    Moods: mood == "all" ? [] : [mood],
                    HasRealDescription: description is not null));
            }

            return candidates;
        }
        catch (OperationCanceledException)
        {
            // A provider deadline is not a request failure. Only the caller's
            // own cancellation is allowed to surface.
            callerToken.ThrowIfCancellationRequested();
            return [];
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "Discover provider query {Query} failed.", query.Query);
            return [];
        }
    }

    private static bool MatchesProviderMood(ProviderItem item, string mood) => mood switch
    {
        "all" => true,
        "audio" => item.MediaKind == ProviderMediaKind.Audiobook,
        "short" => MatchesShortMood(item),
        "essays" => MatchesEssaysMood(item),
        "atmospheric" => MatchesAtmosphericMood(item),
        _ => true,
    };

    private static bool MatchesShortMood(ProviderItem item)
    {
        var metadata = item.Metadata;
        if (metadata.PageCount is > 0)
            return metadata.PageCount <= MaxShortPageCount;

        if (TryParseDuration(metadata.Duration, out var duration))
            return duration <= MaxShortAudioDuration;

        var titleText = NormalizeText(
            string.IsNullOrWhiteSpace(metadata.Subtitle)
                ? metadata.Title
                : $"{metadata.Title} {metadata.Subtitle}");
        if (MatchesAnyPhrase(titleText, LongFormRejectPhrases))
            return false;

        foreach (var category in SplitTags(metadata.Categories))
        {
            var normalizedCategory = NormalizeText(category);
            if (MatchesAnyPhrase(normalizedCategory, ShortCategoryPhrases))
                return true;
        }

        return MatchesAnyPhrase(titleText, ShortTitlePhrases);
    }

    private static bool MatchesEssaysMood(ProviderItem item)
    {
        var metadata = item.Metadata;
        foreach (var category in SplitTags(metadata.Categories))
        {
            var normalizedCategory = NormalizeText(category);
            if (normalizedCategory.Length == 0)
                continue;
            // LCSH tags like "Philosophy--Fiction" or "Domestic fiction" belong
            // to novels, not essays/nonfiction, unless explicitly nonfiction.
            if (MatchesPhrase(normalizedCategory, "fiction")
                && !MatchesPhrase(normalizedCategory, "nonfiction")
                && !MatchesPhrase(normalizedCategory, "non fiction"))
            {
                continue;
            }

            if (MatchesAnyPhrase(normalizedCategory, EssayCategoryPhrases))
                return true;
        }

        var titleText = NormalizeText(
            string.IsNullOrWhiteSpace(metadata.Subtitle)
                ? metadata.Title
                : $"{metadata.Title} {metadata.Subtitle}");
        return MatchesAnyPhrase(titleText, EssayTitlePhrases);
    }

    private static bool MatchesAtmosphericMood(ProviderItem item)
    {
        var metadata = item.Metadata;
        foreach (var category in SplitTags(metadata.Categories))
        {
            var normalizedCategory = NormalizeText(category);
            if (MatchesAnyPhrase(normalizedCategory, AtmosphericPhrases))
                return true;
        }

        var titleText = NormalizeText(
            string.IsNullOrWhiteSpace(metadata.Subtitle)
                ? metadata.Title
                : $"{metadata.Title} {metadata.Subtitle}");
        return MatchesAnyPhrase(titleText, AtmosphericPhrases);
    }

    private static bool MatchesAnyPhrase(string text, IReadOnlyList<string> phrases)
    {
        if (text.Length == 0)
            return false;
        foreach (var phrase in phrases)
        {
            if (MatchesPhrase(text, phrase))
                return true;
        }
        return false;
    }

    private static bool IsNoisyProviderTitle(string title, string? subtitle)
    {
        var displayTitle = string.IsNullOrWhiteSpace(subtitle)
            ? title
            : $"{title}: {subtitle.Trim()}";
        if (displayTitle.Length > MaxProviderTitleLength)
            return true;
        return NoisyProviderTitlePattern.IsMatch(displayTitle);
    }

    private static string? CleanProviderDescription(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;

        var withoutTags = Regex.Replace(raw, "<[^>]*>", " ");
        var decoded = WebUtility.HtmlDecode(withoutTags);
        var collapsed = string.Join(
            ' ',
            decoded.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (collapsed.Length == 0)
            return null;

        collapsed = Regex.Replace(collapsed, @"\s+([,.;:!?])", "$1");

        if (collapsed.Length <= MaxProviderDescriptionLength)
            return collapsed;

        var sentenceScanLimit = Math.Min(collapsed.Length, PreferredSentenceMaxLength);
        for (var i = 0; i < sentenceScanLimit; i++)
        {
            if (collapsed[i] is not ('.' or '!' or '?'))
                continue;
            if (collapsed[i] == '.' && IsSentenceAbbreviation(collapsed, i))
                continue;

            var end = i + 1;
            while (end < collapsed.Length && collapsed[end] is '"' or '\'' or '”' or '’' or ')')
                end++;
            if (end > PreferredSentenceMaxLength)
                break;
            if (end < collapsed.Length && !char.IsWhiteSpace(collapsed[end]))
                continue;

            if (end >= PreferredSentenceMinLength)
                return collapsed[..end].Trim();
        }

        var window = collapsed[..ProviderDescriptionExcerptLength];
        var cut = window.LastIndexOf(' ');
        if (cut <= 20)
            cut = window.Length;
        var excerpt = TrimDanglingExcerptTail(window[..cut]);
        return excerpt.Length == 0 ? null : $"{excerpt}…";
    }

    private static bool IsSentenceAbbreviation(string text, int periodIndex)
    {
        if (periodIndex <= 0)
            return false;

        var start = periodIndex - 1;
        while (start >= 0 && char.IsLetter(text[start]))
            start--;
        var wordStart = start + 1;
        var wordLength = periodIndex - wordStart;
        if (wordLength == 0)
            return false;

        // Single-letter initials like "W. G. Sebald" or "U.S."
        if (wordLength == 1 && char.IsUpper(text[wordStart]))
            return true;

        var token = text[wordStart..periodIndex];
        return SentenceAbbreviations.Contains(token);
    }

    private static string TrimDanglingExcerptTail(string value)
    {
        while (true)
        {
            var trimmed = value.TrimEnd(' ', ',', ';', ':', '-', '—', '…');
            if (trimmed.Length == 0)
                return string.Empty;

            var lastSpace = trimmed.LastIndexOf(' ');
            var lastWord = lastSpace < 0 ? trimmed : trimmed[(lastSpace + 1)..];
            if (!DanglingExcerptWords.Contains(lastWord))
                return trimmed;

            value = lastSpace < 0 ? string.Empty : trimmed[..lastSpace];
        }
    }

    private static bool TryParseDuration(string? raw, out TimeSpan duration)
    {
        duration = TimeSpan.Zero;
        if (string.IsNullOrWhiteSpace(raw))
            return false;

        var trimmed = raw.Trim();
        var parts = trimmed.Split(':');
        if (parts.Length == 3
            && int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var hours)
            && int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var minutes)
            && int.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out var seconds)
            && minutes < 60
            && seconds < 60)
        {
            var parsed = TimeSpan.FromHours(hours)
                + TimeSpan.FromMinutes(minutes)
                + TimeSpan.FromSeconds(seconds);
            if (parsed > TimeSpan.Zero)
            {
                duration = parsed;
                return true;
            }
            return false;
        }

        if (parts.Length == 2
            && int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var mins)
            && int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var secs)
            && secs < 60)
        {
            var parsed = TimeSpan.FromMinutes(mins) + TimeSpan.FromSeconds(secs);
            if (parsed > TimeSpan.Zero)
            {
                duration = parsed;
                return true;
            }
            return false;
        }

        if (TimeSpan.TryParse(trimmed, CultureInfo.InvariantCulture, out var fallback)
            && fallback > TimeSpan.Zero)
        {
            duration = fallback;
            return true;
        }

        return false;
    }

    private static string? ProviderLengthLabel(ProviderItem item)
    {
        var metadata = item.Metadata;
        if (!string.IsNullOrWhiteSpace(metadata.Duration))
        {
            var raw = metadata.Duration.Trim();
            if (TryParseDuration(raw, out var duration))
            {
                if (duration.TotalHours >= 1)
                    return $"{(int)duration.TotalHours}h {duration.Minutes}m audio";
                return $"{Math.Max(1, (int)Math.Round(duration.TotalMinutes))}m audio";
            }
            return raw;
        }

        if (metadata.PageCount is > 0)
            return $"~{metadata.PageCount} pages";

        return null;
    }

    // ------------------------------------------------------------------
    // Ordering, dedupe and DTOs
    // ------------------------------------------------------------------

    private static List<CandidateSeed> OrderCandidates(
        List<CandidateSeed> candidates,
        int seed,
        bool usingLibrarySignals,
        string mood,
        bool instantOnly)
    {
        if (candidates.Count == 0)
            return [];

        List<CandidateSeed> editorialPool;
        List<CandidateSeed> providerPool;

        if (usingLibrarySignals)
        {
            var sortedEditorial = candidates
                .Where(c => !c.IsInstantDownload)
                .OrderByDescending(c => c.Score)
                .ThenBy(c => c.Key, StringComparer.Ordinal)
                .ToList();
            var rotatedEditorial = Rotate(sortedEditorial, seed);
            editorialPool = SelectDiverse(rotatedEditorial, MaxPickCount, spreadMoods: mood == "all");

            var sortedProvider = candidates
                .Where(c => c.IsInstantDownload)
                .OrderByDescending(c => c.Score)
                .ThenBy(c => c.Key, StringComparer.Ordinal)
                .ToList();
            var rotatedProvider = Rotate(sortedProvider, seed);
            providerPool = SelectDiverse(rotatedProvider, MaxPickCount, spreadMoods: false);
        }
        else
        {
            editorialPool = Rotate(candidates.Where(c => !c.IsInstantDownload).ToList(), seed);
            providerPool = Rotate(candidates.Where(c => c.IsInstantDownload).ToList(), seed);
        }

        CandidateSeed? spotlight = null;
        if (!instantOnly && editorialPool.Count > 0)
        {
            spotlight = editorialPool[0];
            editorialPool.RemoveAt(0);
        }
        else if (providerPool.Count > 0)
        {
            var bestIndex = BestProviderIndex(providerPool);
            spotlight = providerPool[bestIndex];
            providerPool.RemoveAt(bestIndex);
        }
        else if (editorialPool.Count > 0)
        {
            spotlight = editorialPool[0];
            editorialPool.RemoveAt(0);
        }

        if (spotlight is null)
            return [];

        var result = new List<CandidateSeed>(MaxPickCount) { spotlight };
        if (instantOnly)
        {
            result.AddRange(providerPool.Take(MaxPickCount - 1));
            if (result.Count < MaxPickCount)
                result.AddRange(editorialPool.Take(MaxPickCount - result.Count));
            return result;
        }

        var editorialTable = editorialPool.Take(MaxPickCount - 1).ToList();
        var rankedProviders = providerPool
            .OrderByDescending(ProviderCraftTier)
            .ToList();
        var providerTable = rankedProviders.Take(MaxProviderTableSlots).ToList();

        var editorialIndex = 0;
        var providerIndex = 0;
        while (result.Count < MaxPickCount)
        {
            var added = false;
            if (editorialIndex < editorialTable.Count)
            {
                result.Add(editorialTable[editorialIndex++]);
                added = true;
            }
            if (result.Count < MaxPickCount && providerIndex < providerTable.Count)
            {
                result.Add(providerTable[providerIndex++]);
                added = true;
            }
            if (!added)
                break;
        }

        foreach (var provider in rankedProviders.Skip(MaxProviderTableSlots))
        {
            if (result.Count >= MaxPickCount)
                break;
            result.Add(provider);
        }

        return result;
    }

    private static int BestProviderIndex(IReadOnlyList<CandidateSeed> providers)
    {
        var bestIndex = 0;
        var bestTier = ProviderCraftTier(providers[0]);
        for (var i = 1; i < providers.Count; i++)
        {
            var tier = ProviderCraftTier(providers[i]);
            if (tier > bestTier)
            {
                bestIndex = i;
                bestTier = tier;
            }
        }
        return bestIndex;
    }

    private static int ProviderCraftTier(CandidateSeed candidate)
    {
        if (string.Equals(candidate.ProviderId, "standard-ebooks", StringComparison.OrdinalIgnoreCase))
            return 2;
        return candidate.HasRealDescription ? 1 : 0;
    }

    /// <summary>
    /// Soft diversity for the reading table: keep the seed-rotated order as the
    /// spine, preferring one pick per source book first, then at most two per
    /// source book, and spreading picks across distinct moods when unrestricted.
    /// A final pass fills any remaining slots when the pool is narrow.
    /// </summary>
    private static List<CandidateSeed> SelectDiverse(
        IReadOnlyList<CandidateSeed> rotated, int limit, bool spreadMoods)
    {
        var target = Math.Min(limit, rotated.Count);
        if (target <= 1)
            return rotated.Take(target).ToList();

        var selected = new List<CandidateSeed>(target);
        var used = new bool[rotated.Count];
        var sourceCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        var moodCounts = new Dictionary<string, int>(StringComparer.Ordinal);

        for (var pass = 0; pass < 3 && selected.Count < target; pass++)
        {
            var maxForSource = pass == 0 ? 1 : MaxPicksPerSource;
            for (var i = 0; i < rotated.Count && selected.Count < target; i++)
            {
                if (used[i])
                    continue;

                var candidate = rotated[i];
                if (pass < 2
                    && candidate.SourceKey is { Length: > 0 } sourceKey
                    && sourceCounts.GetValueOrDefault(sourceKey) >= maxForSource)
                {
                    continue;
                }

                var moods = candidate.Moods
                    .Where(m => CanonicalMoods.Contains(m, StringComparer.Ordinal))
                    .Distinct(StringComparer.Ordinal)
                    .ToList();
                if (spreadMoods
                    && pass < 2
                    && moods.Count > 0
                    && moods.All(m => moodCounts.GetValueOrDefault(m) >= MaxPicksPerMood))
                {
                    continue;
                }

                used[i] = true;
                selected.Add(candidate);
                if (candidate.SourceKey is { Length: > 0 } countedSource)
                    sourceCounts[countedSource] = sourceCounts.GetValueOrDefault(countedSource) + 1;
                foreach (var moodTag in moods)
                    moodCounts[moodTag] = moodCounts.GetValueOrDefault(moodTag) + 1;
            }
        }

        return selected;
    }

    private static bool IsOnWaitingShelf(
        CandidateSeed candidate,
        IReadOnlyList<DiscoverShelfPickDto> shelves,
        IReadOnlyList<ReadingListEntryModel> readingList)
    {
        if (shelves.Count == 0)
            return false;

        var normalizedTitle = BookIdentityNormalizer.NormalizeTitle(candidate.Title);
        var normalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(candidate.Author);
        var match = FindReadingListMatch(readingList, candidate.Title, candidate.Author, candidate.Isbn);

        foreach (var shelf in shelves)
        {
            if (match is { } readingListMatch
                && shelf.ReadingListEntryId == readingListMatch.EntryId)
            {
                return true;
            }

            if (normalizedTitle.Length == 0
                || BookIdentityNormalizer.NormalizeTitle(shelf.Title) != normalizedTitle)
            {
                continue;
            }

            var shelfAuthor = BookIdentityNormalizer.NormalizeAuthor(shelf.Author);
            if (normalizedAuthor.Length == 0
                || shelfAuthor.Length == 0
                || shelfAuthor == normalizedAuthor)
            {
                return true;
            }
        }

        return false;
    }

    private static List<CandidateSeed> Rotate(List<CandidateSeed> items, int seed)
    {
        if (items.Count <= 1)
            return items;
        var offset = seed % items.Count;
        if (offset == 0)
            return items;
        return items.Skip(offset).Concat(items.Take(offset)).ToList();
    }

    private static bool IsSameBook(CandidateSeed existing, string title, string? author)
    {
        var leftTitle = BookIdentityNormalizer.NormalizeTitle(existing.Title);
        var rightTitle = BookIdentityNormalizer.NormalizeTitle(title);
        if (leftTitle.Length == 0 || leftTitle != rightTitle)
            return false;

        var leftAuthor = BookIdentityNormalizer.NormalizeAuthor(existing.Author);
        var rightAuthor = BookIdentityNormalizer.NormalizeAuthor(author);
        return leftAuthor.Length == 0 || rightAuthor.Length == 0 || leftAuthor == rightAuthor;
    }

    private static DiscoverPickDto ToPickDto(
        CandidateSeed candidate, IReadOnlyList<ReadingListEntryModel> readingList)
    {
        var match = FindReadingListMatch(readingList, candidate.Title, candidate.Author, candidate.Isbn);
        return new DiscoverPickDto(
            Key: candidate.Key,
            Title: candidate.Title,
            Author: candidate.Author,
            Isbn: candidate.Isbn,
            PublishedDate: candidate.PublishedDate,
            LengthLabel: candidate.LengthLabel,
            FormatLabel: candidate.FormatLabel,
            MediaKind: candidate.MediaKind,
            SourceLabel: candidate.SourceLabel,
            Why: candidate.Why,
            Signal: candidate.Signal,
            RecommendedBy: candidate.RecommendedBy,
            IsInstantDownload: candidate.IsInstantDownload,
            ProviderId: candidate.ProviderId,
            ExternalId: candidate.ExternalId,
            CoverUrl: candidate.CoverUrl,
            ReadingListEntryId: match?.EntryId,
            ReadingListTier: match?.Tier,
            OwnedBookId: null);
    }

    private static ReadingListMatch? FindReadingListMatch(
        IReadOnlyList<ReadingListEntryModel> readingList,
        string title,
        string? author,
        string? isbn)
    {
        if (readingList.Count == 0)
            return null;

        var normalizedIsbn = BookIdentityNormalizer.NormalizeIsbn(isbn);
        var normalizedTitle = BookIdentityNormalizer.NormalizeTitle(title);
        var normalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(author);

        foreach (var entry in readingList
                     .OrderBy(e => e.NextPosition is null)
                     .ThenBy(e => e.NextPosition ?? int.MaxValue)
                     .ThenBy(e => e.CreatedAt)
                     .ThenBy(e => e.Id))
        {
            var entryIsbn = BookIdentityNormalizer.NormalizeIsbn(entry.Isbn) ?? entry.Isbn;
            if (normalizedIsbn is not null
                && !string.IsNullOrWhiteSpace(entryIsbn)
                && string.Equals(entryIsbn, normalizedIsbn, StringComparison.Ordinal))
            {
                return new ReadingListMatch(
                    entry.Id, entry.NextPosition is not null ? "next" : "someday");
            }

            if (normalizedTitle.Length == 0
                || BookIdentityNormalizer.NormalizeTitle(entry.Title) != normalizedTitle)
            {
                continue;
            }

            var entryAuthor = BookIdentityNormalizer.NormalizeAuthor(entry.Author);
            if (normalizedAuthor.Length != 0
                && entryAuthor.Length != 0
                && entryAuthor != normalizedAuthor)
            {
                continue;
            }

            return new ReadingListMatch(
                entry.Id, entry.NextPosition is not null ? "next" : "someday");
        }

        return null;
    }

    private static List<DiscoverShelfPickDto> BuildWaitingOnShelves(
        IReadOnlyList<BookModel> allBooks,
        IReadOnlyList<BookModel> eligibleBooks,
        IReadOnlyList<ReadingListEntryModel> readingList,
        IReadOnlyDictionary<Guid, string> collectionNames,
        IReadOnlyList<OwnedBook> ownedBooks,
        bool includeAudio)
    {
        var someday = new List<DiscoverShelfPickDto>();
        foreach (var entry in readingList
                     .Where(e => e.NextPosition is null)
                     .OrderBy(e => e.CreatedAt)
                     .ThenBy(e => e.Id))
        {
            if (entry.LinkedBookId is not null)
                continue;
            if (IsReadingListEntryOwned(entry, ownedBooks))
                continue;

            var why = !string.IsNullOrWhiteSpace(entry.Why)
                ? entry.Why.Trim()
                : !string.IsNullOrWhiteSpace(entry.RecommendedBy)
                    ? $"Recommended by {entry.RecommendedBy.Trim()} · saved for someday."
                    : SomedaySavedWhy;
            someday.Add(new DiscoverShelfPickDto(
                Kind: "reading-list",
                Title: entry.Title,
                Author: entry.Author,
                Why: why,
                OriginLabel: "Someday in To read",
                ReadingListEntryId: entry.Id,
                BookId: null,
                CoverUrl: null,
                CoverVersion: null,
                Format: null));
        }

        // An edition without a cover shows a sibling's, by the web app's rule
        // (borrowedCoverUrl in cover-url.ts).
        var coverLenders = allBooks
            .Where(b => b.FileDetails.CoverFileName is not null)
            .GroupBy(b => b.WorkId)
            .ToDictionary(
                g => g.Key,
                g => g.OrderBy(b => b is AudioBookModel)
                    .ThenBy(b => b.Id.ToString(), StringComparer.Ordinal)
                    .First());

        var unread = new List<DiscoverShelfPickDto>();
        foreach (var book in eligibleBooks
                     .Where(b => b.Progress.ProgressPercent == 0 && b.Progress.FinishedAt is null)
                     .OrderBy(b => b.CreatedAt)
                     .ThenBy(b => b.Id))
        {
            if (!includeAudio && book is AudioBookModel)
                continue;

            var cover = book.FileDetails.CoverFileName is null
                ? coverLenders.GetValueOrDefault(book.WorkId)
                : book;
            unread.Add(new DiscoverShelfPickDto(
                Kind: "library",
                Title: book.Title,
                Author: book.Author,
                Why: UnreadShelfWhy(book, collectionNames),
                OriginLabel: "Not started in library",
                ReadingListEntryId: null,
                BookId: book.Id,
                CoverUrl: cover is null ? null : $"/api/books/{cover.Id}/cover",
                CoverVersion: cover?.FileDetails.CoverVersion,
                Format: BookFormatLabel(book)));
        }

        var blended = new List<DiscoverShelfPickDto>(ShelfLimit);
        var somedayIndex = 0;
        var unreadIndex = 0;
        while (blended.Count < ShelfLimit && (somedayIndex < someday.Count || unreadIndex < unread.Count))
        {
            if (somedayIndex < someday.Count)
                blended.Add(someday[somedayIndex++]);
            if (blended.Count >= ShelfLimit)
                break;
            if (unreadIndex < unread.Count)
                blended.Add(unread[unreadIndex++]);
        }

        return blended;
    }

    private static string UnreadShelfWhy(
        BookModel book, IReadOnlyDictionary<Guid, string> collectionNames)
    {
        var collectionName = book.BookCollections
            .Select(bc => collectionNames.GetValueOrDefault(bc.CollectionId))
            .Where(name => !string.IsNullOrWhiteSpace(name))
            .OrderBy(name => name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(name => name, StringComparer.Ordinal)
            .FirstOrDefault();
        if (!string.IsNullOrWhiteSpace(collectionName))
            return $"Waiting in {collectionName} — ready whenever you are.";

        var categories = string.IsNullOrWhiteSpace(book.Work?.Categories)
            ? book.Metadata.Categories
            : book.Work!.Categories;
        var firstCategory = SplitTags(categories).FirstOrDefault();
        if (!string.IsNullOrWhiteSpace(firstCategory))
            return $"A {firstCategory.ToLowerInvariant()} pick waiting on your shelf.";

        return UnreadFallbackWhy;
    }

    private static bool IsReadingListEntryOwned(
        ReadingListEntryModel entry, IReadOnlyList<OwnedBook> ownedBooks)
    {
        if (entry.LinkedBookId is not null)
            return true;
        if (entry.AutoLinkSuppressed)
            return false;
        return IsOwned(entry.Title, entry.Author, entry.Isbn, ownedBooks);
    }

    private static string BookFormatLabel(BookModel book) => book switch
    {
        AudioBookModel => "Audiobook",
        EBookModel => "Ebook",
        _ => "Physical",
    };

    // ------------------------------------------------------------------
    // Preferences helpers
    // ------------------------------------------------------------------

    private static DiscoverPreferencesDto BuildPreferencesDto(
        DiscoverSettingsModel row,
        IReadOnlyList<Guid> excludedIds,
        int dismissedCount) =>
        new(
            row.UseLibrary,
            row.UseNotes,
            row.IncludeShelves,
            row.InstantOnly,
            row.IncludeAudio,
            excludedIds,
            dismissedCount);

    private static IReadOnlyList<Guid> ParseExcludedIds(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return [];
        try
        {
            var parsed = JsonSerializer.Deserialize<List<Guid>>(json);
            return parsed is null ? [] : parsed.Distinct().ToList();
        }
        catch (JsonException)
        {
            return [];
        }
    }

    private static IReadOnlyList<string> ParseDismissedKeys(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
            return [];
        try
        {
            var parsed = JsonSerializer.Deserialize<List<string>>(json);
            if (parsed is null)
                return [];
            return parsed
                .Where(key => !string.IsNullOrWhiteSpace(key))
                .Select(key => key.Trim())
                .Distinct(StringComparer.Ordinal)
                .TakeLast(MaxDismissedKeys)
                .ToList();
        }
        catch (JsonException)
        {
            return [];
        }
    }

    // ------------------------------------------------------------------
    // Text and mood helpers
    // ------------------------------------------------------------------

    private static string NormalizeMood(string? mood)
    {
        var normalized = mood?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(normalized))
            return "all";
        return Moods.Contains(normalized, StringComparer.Ordinal) ? normalized : "all";
    }

    private static string MoodLabel(string mood) => mood switch
    {
        "short" => "Short reads",
        "atmospheric" => "Atmospheric",
        "essays" => "Essays",
        "audio" => "Audio",
        _ => "Reading",
    };

    private static string FreshEditorialSignal(string mood) =>
        mood == "all" ? "A fresh start pick" : $"Matches your {MoodLabel(mood)} mood";

    private static string FreshProviderSignal(string mood, string sourceLabel) =>
        mood == "all"
            ? $"A fresh pick from {sourceLabel}"
            : $"Matches your {MoodLabel(mood)} mood";

    private static IEnumerable<string> SplitTags(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            yield break;
        foreach (var part in raw.Split(
                     [',', ';', '/', '|'],
                     StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (part.Length > 0)
                yield return part;
        }
    }

    private static bool IsGenericTag(string normalized)
    {
        var words = normalized.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return words.Length > 0 && words.All(GenericTags.Contains);
    }

    private static IEnumerable<string> ExtractKeywords(string text)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var word in NormalizeText(text).Split(' ', StringSplitOptions.RemoveEmptyEntries))
        {
            if (word.Length < 4 || StopWords.Contains(word) || GenericTags.Contains(word))
                continue;
            if (seen.Add(word))
                yield return word;
        }
    }

    private static IReadOnlyList<string> NormalizeThemes(IEnumerable<string> themes)
    {
        var normalized = new List<string>();
        foreach (var theme in themes)
        {
            var text = NormalizeText(theme);
            if (text.Length > 0)
                normalized.Add(text);
        }
        return normalized;
    }

    private static HashSet<string> ThemeTokens(IReadOnlyList<string> normalizedThemes)
    {
        var tokens = new HashSet<string>(StringComparer.Ordinal);
        foreach (var theme in normalizedThemes)
        {
            foreach (var token in theme.Split(' ', StringSplitOptions.RemoveEmptyEntries))
                tokens.Add(token);
        }
        return tokens;
    }

    private static bool ThemesMatchPhrase(IReadOnlyList<string> normalizedThemes, string phrase)
    {
        foreach (var theme in normalizedThemes)
        {
            if (MatchesPhrase(phrase, theme) || MatchesPhrase(theme, phrase))
                return true;
        }
        return false;
    }

    private static bool MatchesPhrase(string text, string phrase)
    {
        if (text.Length == 0 || phrase.Length == 0)
            return false;
        if (text == phrase)
            return true;
        return $" {text} ".Contains($" {phrase} ", StringComparison.Ordinal);
    }

    private static string NormalizeText(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return string.Empty;

        var normalized = value.Normalize(NormalizationForm.FormC).ToLowerInvariant();
        var builder = new StringBuilder(normalized.Length);
        foreach (var ch in normalized)
        {
            if (char.IsLetterOrDigit(ch))
            {
                builder.Append(ch);
            }
            else if (builder.Length > 0 && builder[^1] != ' ')
            {
                builder.Append(' ');
            }
        }
        return builder.ToString().Trim();
    }

    private sealed record MatchInfo(
        string Label,
        string BookTitle,
        string SignalPhrase,
        string SourceKey,
        double Weight);

    private sealed record TopicMatch(string Topic, int Count);

    private sealed class TasteSignals
    {
        public static TasteSignals Empty { get; } = new();

        public Dictionary<string, MatchInfo> Authors { get; } = new(StringComparer.Ordinal);

        public Dictionary<string, MatchInfo> Categories { get; } = new(StringComparer.Ordinal);

        public Dictionary<string, MatchInfo> Keywords { get; } = new(StringComparer.Ordinal);

        public Dictionary<string, TopicMatch> Topics { get; } = new(StringComparer.Ordinal);
    }

    private sealed record OwnedBook(
        string NormalizedTitle,
        string NormalizedAuthor,
        IReadOnlySet<string> Isbns);

    private sealed record ProviderQuery(
        string Query,
        double Score,
        string? LibrarySignal,
        string? SourceKey);

    private readonly record struct EditorialScore(double Score, string Signal, string? SourceKey);

    private readonly record struct ReadingListMatch(Guid EntryId, string Tier);

    private sealed record CandidateSeed(
        string Key,
        string Title,
        string Author,
        string? Isbn,
        string? PublishedDate,
        string? LengthLabel,
        string FormatLabel,
        string MediaKind,
        string SourceLabel,
        string Why,
        string Signal,
        string RecommendedBy,
        bool IsInstantDownload,
        string? ProviderId,
        string? ExternalId,
        string? CoverUrl,
        double Score,
        IReadOnlyList<string> Themes,
        string? SourceKey,
        IReadOnlyList<string> Moods,
        bool HasRealDescription = false);
}
