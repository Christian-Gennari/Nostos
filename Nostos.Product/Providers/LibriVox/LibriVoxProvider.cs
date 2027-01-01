using System.Globalization;
using System.Text.Json;
using Nostos.Backend.Providers.Contracts;
using Nostos.Backend.Providers.Discovery;

namespace Nostos.Backend.Providers.LibriVox;

/// <summary>
/// LibriVox as a Nostos content source.
///
/// LibriVox publishes a recording as a numbered list of MP3 sections. This
/// provider declares <see cref="ProviderCapabilities.MultiTrackAudiobook"/>
/// and plans one part per section; the acquisition pipeline stores each
/// section unchanged as a track of one audiobook. Nothing is re-encoded, so an
/// import costs a download and needs no media tool on the server.
///
/// Everything LibriVox-shaped stays inside this namespace.
/// </summary>
public sealed class LibriVoxProvider : IContentProvider,
    IProviderSearch,
    IProviderCatalog,
    IProviderAcquisitionPlanner,
    IProviderDownloadPolicy,
    IProviderSnapshotSource
{
    public const string ProviderIdentifier = "librivox";

    /// <summary>Named client for the catalogue, so timeouts and headers live in DI.</summary>
    public const string HttpClientName = "librivox";

    /// <summary>
    /// Named client for bulk snapshot reads. Paging the whole catalogue makes
    /// dozens of sequential requests, so these get a longer timeout than the
    /// 20 s discovery client rather than being cut off mid-scan.
    /// </summary>
    public const string SnapshotHttpClientName = "librivox-snapshot";

    /// <summary>
    /// The pause between snapshot pages. LibriVox asks clients scanning the
    /// whole catalogue to be considerate, so continuation pages are delayed;
    /// the first page of a read is not.
    /// </summary>
    public static readonly TimeSpan SnapshotPageDelay = TimeSpan.FromSeconds(1);

    /// <summary>
    /// A single LibriVox section is at most a couple of hours of 64 kbps mono
    /// speech (well under 100 MB). The ceiling is set generously so a long
    /// section is not rejected, not because one is expected.
    /// </summary>
    private const long MaxBytesPerSection = 256L * 1024 * 1024;

    /// <summary>
    /// The longest LibriVox recordings run to roughly sixty hours, which is about
    /// 1.7 GB of 64 kbps mono audio. The cap exists to bound a runaway download,
    /// not to turn away a genuinely long book.
    /// </summary>
    private const long MaxTotalBytesForRecording = 3L * 1024 * 1024 * 1024;

    /// <summary>
    /// A recording's section count. LibriVox's longest multi-part works sit well
    /// below this; the limit bounds the number of files one import can fetch.
    /// </summary>
    private const int MaxSectionsPerRecording = 300;

    private const int PageSize = 20;
    private const int MaxPageSize = 100;

    /// <summary>
    /// How many recordings one part of a title-and-author search reads. The
    /// most recorded authors have a few hundred; a full read of those takes
    /// longer than a search may.
    /// </summary>
    private const int CandidateLimit = 100;

    /// <summary>
    /// What both rounds of a search may take together, just inside the 4 s an
    /// aggregate search allows, so a slow part costs only its own results.
    /// </summary>
    private static readonly TimeSpan SearchBudget = TimeSpan.FromSeconds(3.5);

    private static readonly TimeSpan MinimumCandidateTime = TimeSpan.FromSeconds(1);

    private readonly IHttpClientFactory _httpClientFactory;
    private readonly ILogger<LibriVoxProvider> _logger;
    private readonly TimeProvider _clock;

    public LibriVoxProvider(
        IHttpClientFactory httpClientFactory,
        ILogger<LibriVoxProvider> logger,
        TimeProvider? clock = null)
    {
        _httpClientFactory = httpClientFactory;
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
    }

    public string Id => ProviderIdentifier;

    public string DisplayName => "LibriVox";

    /// <summary>
    /// <see cref="ProviderCapabilities.MultiTrackAudiobook"/> is the honest
    /// declaration here: what LibriVox serves is a track set, and nothing
    /// downstream may treat one downloaded section as the book.
    /// </summary>
    public ProviderCapabilities Capabilities =>
        ProviderCapabilities.Search
        | ProviderCapabilities.ItemRetrieval
        | ProviderCapabilities.AudiobookAcquisition
        | ProviderCapabilities.CoverArt
        | ProviderCapabilities.RightsInformation
        | ProviderCapabilities.MultiTrackAudiobook;

    public string? RightsNotice => LibriVoxCatalog.RightsStatement;

    public bool EnabledByDefault => true;

    public string? Description => "Public-domain audiobooks read by volunteers.";

    // --- IProviderDownloadPolicy ----------------------------------------
    // Suffix-matched, so the dn*.ca.archive.org host that archive.org redirects
    // downloads to is covered by the archive.org entry along with any mirror.
    public IReadOnlyList<string> AllowedHosts => ["archive.org", "librivox.org"];

    public long MaxBytesPerPart => MaxBytesPerSection;

    public long MaxTotalBytes => MaxTotalBytesForRecording;

    /// <summary>One part per section: the part order IS the recording.</summary>
    public int MaxParts => MaxSectionsPerRecording;

    // --- IProviderSearch -------------------------------------------------

    /// <summary>
    /// LibriVox's feed has no free-text search: a title query matches only
    /// titles that START WITH the text, and there is no substring matching at
    /// all. So the provider searches titles first and falls back to authors when
    /// that finds nothing, and says so in the notice rather than letting a thin
    /// result set read as a broken catalogue.
    /// </summary>
    public async Task<ProviderSearchPage> SearchAsync(ProviderSearchQuery query, CancellationToken ct)
    {
        var text = query.Query?.Trim() ?? string.Empty;
        if (text.Length < 2)
        {
            // Too short to be a meaningful prefix; asking the catalogue would
            // only return an arbitrary slice of it.
            return new ProviderSearchPage([], HasMore: false,
                Notice: "Type at least two characters to search LibriVox.");
        }

        var limit = Math.Clamp(query.Limit <= 0 ? PageSize : query.Limit, 1, MaxPageSize);
        var offset = Math.Max(0, query.Offset);

        var started = _clock.GetTimestamp();
        var search = ProviderSearchText.Parse(text);

        // LibriVox files "The Time Machine" as "Time Machine".
        var byTitle = await SearchFieldAsync("title", search.Opening, limit, offset, ct);

        if (byTitle.Count > 0)
        {
            var more = byTitle.Count >= limit;
            return new ProviderSearchPage(
                Items: byTitle.Select(book => ToProviderItem(book, includeAssets: false)).ToList(),
                HasMore: more,
                Notice: "LibriVox matches titles that start with your text. Add more words to narrow it down.");
        }

        // Only worth a second request on the first page: the fallback is a
        // different query, so its "next page" would not continue this one.
        if (offset > 0)
            return new ProviderSearchPage([], HasMore: false, Notice: NoMatchesNotice(text));

        if (search.Terms.Count > 1)
        {
            var matched = await SearchTitleAndAuthorAsync(
                search, SearchBudget - _clock.GetElapsedTime(started), ct);
            return matched.Count > 0
                ? new ProviderSearchPage(
                    Items: matched.Take(limit).Select(book => ToProviderItem(book, includeAssets: false)).ToList(),
                    HasMore: matched.Count > limit)
                : new ProviderSearchPage([], HasMore: false, Notice: NoMatchesNotice(text));
        }

        var byAuthor = await SearchFieldAsync("author", text, limit, offset, ct);
        if (byAuthor.Count > 0)
        {
            return new ProviderSearchPage(
                Items: byAuthor.Select(book => ToProviderItem(book, includeAssets: false)).ToList(),
                HasMore: byAuthor.Count >= limit,
                Notice: $"No title matched “{text}”, so these are recordings by a reader or author matching it. LibriVox cannot search inside titles.");
        }

        return new ProviderSearchPage([], HasMore: false, Notice: NoMatchesNotice(text));
    }

    // --- IProviderCatalog ------------------------------------------------

    public async Task<ProviderItem?> GetItemAsync(string externalId, CancellationToken ct)
    {
        var book = await LoadBookAsync(externalId, ct);
        return book is null ? null : ToProviderItem(book, includeAssets: true);
    }

    // --- IProviderSnapshotSource -----------------------------------------

    /// <summary>
    /// Reads one page of the catalogue, oldest recording first.
    ///
    /// A read with no cursor starts a scan: no validators means the whole
    /// catalogue, while an <see cref="ProviderSnapshotRequest.IfModifiedSince"/>
    /// watermark means only the additions catalogued since then (LibriVox's own
    /// <c>since</c> parameter). Every read returns the page's cursor in
    /// <see cref="ProviderSnapshot.NextCursor"/> until the last page, whose
    /// cursor is null; a continuation page is delayed by
    /// <see cref="SnapshotPageDelay"/>, as LibriVox asks bulk clients to be.
    ///
    /// <see cref="ProviderSnapshot.LastModified"/> is when the scan started:
    /// persist it and send it back as
    /// <see cref="ProviderSnapshotRequest.IfModifiedSince"/> for the next
    /// incremental read. LibriVox has no ETag, and a since-read with no
    /// additions is an ordinary <see cref="ProviderSnapshotStatus.Updated"/>
    /// page with no items. The page is materialized before returning, so the
    /// caller's token governs all its I/O and no live enumeration outlives the
    /// call, and the read runs on the dedicated
    /// <see cref="SnapshotHttpClientName"/> client rather than the discovery
    /// client's 20 s timeout.
    /// </summary>
    public async Task<ProviderSnapshot> ReadAsync(ProviderSnapshotRequest request, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();

        var cursor = request.Cursor is { Length: > 0 } encoded
            ? SnapshotCursor.Decode(encoded, Id)
            : SnapshotCursor.Start(_clock.GetUtcNow(), request.IfModifiedSince);

        if (cursor.Offset > 0)
            await Task.Delay(SnapshotPageDelay, _clock, ct);

        var document = await LoadJsonAsync(
            SnapshotHttpClientName,
            LibriVoxCatalog.SnapshotPagePath(cursor.Offset, cursor.Since ? cursor.SinceUnixSeconds : null),
            ct);

        ct.ThrowIfCancellationRequested();

        if (document is null)
        {
            // The API answers 404/410 when a listing query matches nothing.
            // For a since read that is the ordinary "no additions" answer, and
            // for a continuation it is how a scan that ended exactly on a page
            // boundary learns there is no next page. On the first request of a
            // full scan there is no such benign reading: the listing itself is
            // missing, and reporting an empty catalogue would let a host
            // publish an empty generation over a good one.
            if (!cursor.Since && cursor.Offset == 0)
                throw ProviderException.UnavailableFor(Id, "the catalogue listing answered 404");

            return Page(cursor, [], 0);
        }

        using (document)
        {
            var rawCount = 0;
            var books = new List<LibriVoxCatalog.Book>();
            if (document.RootElement.TryGetProperty("books", out var elements) &&
                elements.ValueKind == JsonValueKind.Array)
            {
                rawCount = elements.GetArrayLength();
                foreach (var element in elements.EnumerateArray())
                {
                    var book = LibriVoxCatalog.ParseBook(element);
                    if (book is not null)
                        books.Add(book);
                }
            }

            if (rawCount > books.Count)
            {
                _logger.LogWarning(
                    "LibriVox snapshot page at offset {Offset} skipped {Skipped} records the feed could not parse",
                    cursor.Offset,
                    rawCount - books.Count);
            }

            return Page(cursor, books, rawCount);
        }
    }

    private ProviderSnapshot Page(SnapshotCursor cursor, IReadOnlyList<LibriVoxCatalog.Book> books, int rawCount)
    {
        // The raw page size decides whether another page exists: one
        // unparsable record must not end the scan early.
        var next = rawCount == LibriVoxCatalog.SnapshotPageSize
            ? cursor.Next().Encode()
            : null;

        return new ProviderSnapshot(
            ProviderSnapshotStatus.Updated,
            books.Select(book => ToProviderItem(book, includeAssets: false)).ToAsyncEnumerable(),
            ETag: null,
            LastModified: cursor.StartedAt,
            NextCursor: next);
    }

    /// <summary>
    /// The opaque checkpoint a snapshot consumer round-trips. It carries the
    /// scan mode (full or since), the scan's start time (returned as
    /// <see cref="ProviderSnapshot.LastModified"/>) and the next offset, so a
    /// resumed scan keeps the same since boundary and watermark.
    /// </summary>
    private readonly record struct SnapshotCursor(
        bool Since,
        long SinceUnixSeconds,
        long StartedUnixSeconds,
        int Offset)
    {
        private const string Version = "v1";

        public static SnapshotCursor Start(DateTimeOffset startedAt, DateTimeOffset? sinceAt) => new(
            Since: sinceAt is not null,
            // One second of overlap: a repeated upsert is safe, while a missed
            // recording because of an inclusive/exclusive boundary is not.
            // The watermark is host-clock derived, so this assumes a clock in
            // step with LibriVox; the weekly full reconcile is the backstop for
            // any skew the overlap cannot absorb.
            SinceUnixSeconds: sinceAt is { } watermark ? Math.Max(0, watermark.ToUnixTimeSeconds() - 1) : 0,
            StartedUnixSeconds: startedAt.ToUnixTimeSeconds(),
            Offset: 0);

        public DateTimeOffset StartedAt => DateTimeOffset.FromUnixTimeSeconds(StartedUnixSeconds);

        public SnapshotCursor Next() => this with { Offset = Offset + LibriVoxCatalog.SnapshotPageSize };

        public string Encode() => Since
            ? $"{Version}|s|{SinceUnixSeconds}|{StartedUnixSeconds}|{Offset}"
            : $"{Version}|f|{StartedUnixSeconds}|{Offset}";

        public static SnapshotCursor Decode(string encoded, string providerId)
        {
            var parts = encoded.Split('|');
            var since = parts.Length == 5 && parts[0] == Version && parts[1] == "s";
            var full = parts.Length == 4 && parts[0] == Version && parts[1] == "f";

            if (!since && !full)
                throw InvalidCursor(providerId);

            var index = 2;
            long sinceUnixSeconds = 0;
            if (since && !TryParseUnix(parts[index++], out sinceUnixSeconds))
                throw InvalidCursor(providerId);

            if (!TryParseUnix(parts[index++], out var startedUnixSeconds) ||
                !int.TryParse(parts[index], NumberStyles.Integer, CultureInfo.InvariantCulture, out var offset) ||
                offset < 0 ||
                // The source only emits whole-page offsets, so anything else
                // is a corrupted checkpoint rather than a resumable position.
                offset % LibriVoxCatalog.SnapshotPageSize != 0)
            {
                throw InvalidCursor(providerId);
            }

            return new SnapshotCursor(since, sinceUnixSeconds, startedUnixSeconds, offset);
        }

        private static bool TryParseUnix(string text, out long value) =>
            long.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out value) && value >= 0;

        private static ProviderException InvalidCursor(string providerId) =>
            ProviderException.InvalidResponse(providerId, "the snapshot cursor is not valid");
    }

    // --- IProviderAcquisitionPlanner -------------------------------------

    public async Task<ProviderAcquisitionPlan?> PlanAcquisitionAsync(
        ProviderAcquisitionRequest request,
        CancellationToken ct)
    {
        // Re-read from the source rather than trusting whatever the UI last saw:
        // the plan is what actually gets downloaded, so a section list that has
        // changed is picked up, and an item that has gone is a clean "not found"
        // instead of a set of dead URLs.
        var book = await LoadBookAsync(request.ExternalId, ct);
        if (book is null)
            return null;

        // There is exactly one asset. A caller naming a different one is asking
        // for something this source does not offer, and that fails loudly rather
        // than silently importing the recording anyway.
        var assetId = request.AssetId?.Trim();
        if (!string.IsNullOrEmpty(assetId) &&
            !string.Equals(assetId, LibriVoxCatalog.AudiobookAssetId, StringComparison.OrdinalIgnoreCase))
            throw ProviderException.AssetUnavailableFor(Id, book.Id, assetId);

        if (book.Sections.Count == 0)
            throw ProviderException.InvalidResponse(
                Id, $"recording {book.Id} lists no downloadable sections");

        if (book.Sections.Count > MaxSectionsPerRecording)
            throw ProviderException.UnavailableFor(
                Id, $"recording {book.Id} has {book.Sections.Count} sections, more than the {MaxSectionsPerRecording} this server will import");

        return new ProviderAcquisitionPlan(
            ProviderId: Id,
            ExternalId: book.Id,
            Asset: AudioAsset,
            Metadata: MetadataFor(book),
            // One part per section, in playing order. The part order here is
            // the track order, which is why the catalogue sorts by section
            // number rather than trusting the array.
            Parts: book.Sections
                .Select(section => new ProviderDownloadPart(
                    Url: section.ListenUrl,
                    FileExtension: ".mp3",
                    // The feed publishes no sizes; the downloader streams and
                    // enforces its own cap instead of trusting a declared length.
                    ExpectedBytes: null,
                    Label: section.Title))
                .ToList(),
            Output: new ProviderOutput(".mp3", "audio/mpeg", "MP3 audiobook"),
            Cover: book.Cover,
            Source: new ProviderSourceInfo(
                ItemUrl: book.Url,
                RightsStatement: LibriVoxCatalog.RightsStatement,
                RightsUrl: LibriVoxCatalog.RightsUrl),
            // Chapters are deliberately NOT guessed here: the pipeline measures
            // each downloaded track, which is the only source of chapter
            // boundaries that does not drift.
            Chapters: null);
    }

    // --- internals -------------------------------------------------------

    private static ProviderAsset AudioAsset => new(
        Id: LibriVoxCatalog.AudiobookAssetId,
        Kind: ProviderMediaKind.Audiobook,
        Label: "MP3 audiobook (original tracks)",
        SourceFormat: "librivox-mp3-sections",
        SizeBytes: null,
        IsPreferred: true);

    private static ProviderMetadata MetadataFor(LibriVoxCatalog.Book book) => new(
        Title: book.Title,
        Author: book.Author,
        Description: book.Description,
        Language: book.Language,
        PublishedDate: book.PublishedDate,
        Categories: book.Categories,
        Narrator: book.Narrator,
        Duration: book.Duration);

    private ProviderItem ToProviderItem(LibriVoxCatalog.Book book, bool includeAssets) => new(
        ProviderId: Id,
        ExternalId: book.Id,
        MediaKind: ProviderMediaKind.Audiobook,
        Metadata: MetadataFor(book),
        // Discovery remains thin. Detail exposes the one whole-recording asset;
        // individual sections never become user-selectable formats.
        Assets: includeAssets ? [AudioAsset] : [],
        Cover: book.Cover,
        Source: new ProviderSourceInfo(
            ItemUrl: book.Url,
            RightsStatement: LibriVoxCatalog.RightsStatement,
            RightsUrl: LibriVoxCatalog.RightsUrl),
        PartCount: book.SectionCount ?? (book.Sections.Count == 0 ? null : book.Sections.Count));

    private static string NoMatchesNotice(string text) =>
        $"No LibriVox recording matched “{text}”. Its catalogue only matches the start of a title or an author's surname, so try the opening words of the title, the surname, or both.";

    /// <summary>
    /// Finds recordings for text that names more than a title's opening words,
    /// such as "Short Stories by Fyodor Dostoyevsky". The API cannot match a
    /// title and an author together, so each part is asked for separately and
    /// the answers are held against everything that was typed.
    /// </summary>
    private async Task<IReadOnlyList<LibriVoxCatalog.Book>> SearchTitleAndAuthorAsync(
        ProviderSearchText search,
        TimeSpan remaining,
        CancellationToken ct)
    {
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(remaining > MinimumCandidateTime ? remaining : MinimumCandidateTime);

        // All start together, but the surname reads are the slow ones and only
        // matter when no title opened with the words typed.
        var reads = CandidateQueries(search)
            .Select(query => (query.Field, Answer: ReadCandidatesAsync(query.Field, query.Text, budget.Token, ct)))
            .ToArray();

        var answers = new List<CandidateAnswer>();
        foreach (var round in reads.GroupBy(read => read.Field).OrderByDescending(group => group.Key == "title"))
        {
            answers.AddRange(await Task.WhenAll(round.Select(read => read.Answer)));

            var matched = search.Select(
                answers.SelectMany(answer => answer.Books).DistinctBy(book => book.Id),
                book => book.Title,
                book => book.Author);
            if (matched.Count > 0)
            {
                await budget.CancelAsync();
                return matched;
            }
        }

        // One slow or failed part must not hide what the others found, but an
        // empty answer is only honest when every part was actually asked.
        if (answers.FirstOrDefault(answer => answer.Error is not null)?.Error is { } error)
            throw error;

        return [];
    }

    private async Task<CandidateAnswer> ReadCandidatesAsync(
        string field,
        string text,
        CancellationToken budget,
        CancellationToken ct)
    {
        try
        {
            return new CandidateAnswer(
                await SearchFieldAsync(field, text, CandidateLimit, offset: 0, budget, summaryOnly: true), null);
        }
        catch (ProviderException ex) when (!ct.IsCancellationRequested)
        {
            return new CandidateAnswer([], ex);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new CandidateAnswer([], ProviderException.UnavailableFor(Id, "the catalogue search took too long"));
        }
    }

    /// <summary>
    /// The few prefixes worth asking for. Authors are filed by surname, which
    /// is normally the last word of a name; without "by", the surname may be
    /// the first or the last word typed.
    /// </summary>
    private static IReadOnlyList<(string Field, string Text)> CandidateQueries(ProviderSearchText search)
    {
        var queries = new List<(string Field, string Text)>();

        if (search.Author is { } author)
        {
            queries.Add(("title", search.Title));
            queries.Add(("title", SwapAmpersand(search.Title)));
            queries.Add(("author", ProviderSearchText.Parse(author).Terms[^1]));
        }
        else
        {
            var words = search.Title.Split(' ');
            queries.Add(("title", string.Join(' ', words[..^1])));
            if (words.Length > 2)
                queries.Add(("title", string.Join(' ', words[..^2])));
            if (SwapAmpersand(search.Title) is var swapped && swapped != search.Title)
                queries.Add(("title", swapped));
            queries.Add(("author", search.Terms[^1]));
            queries.Add(("author", search.Terms[0]));
        }

        return queries
            .Where(query => query.Text.Length >= 2)
            .DistinctBy(query => (query.Field, query.Text.ToLowerInvariant()))
            .ToList();
    }

    /// <summary>"White Nights and Other Stories" is filed as "White Nights &amp; Other Stories", and others the other way round.</summary>
    private static string SwapAmpersand(string title) =>
        title.Contains(" & ", StringComparison.Ordinal)
            ? title.Replace(" & ", " and ", StringComparison.Ordinal)
            : title.Replace(" and ", " & ", StringComparison.OrdinalIgnoreCase);

    private sealed record CandidateAnswer(IReadOnlyList<LibriVoxCatalog.Book> Books, ProviderException? Error);

    private async Task<List<LibriVoxCatalog.Book>> SearchFieldAsync(
        string field,
        string text,
        int limit,
        int offset,
        CancellationToken ct,
        bool summaryOnly = false)
    {
        // '^' is the feed's own prefix operator; escaping it is harmless and
        // keeps the whole value uniformly encoded.
        var value = Uri.EscapeDataString($"^{text}");
        var path = $"{LibriVoxCatalog.ApiPath}?{field}={value}&format=json&extended=1&limit={limit}&offset={offset}";
        if (summaryOnly)
            path += LibriVoxCatalog.SummaryFieldsQuery;

        using var document = await LoadJsonAsync(HttpClientName, path, ct);
        if (document is null)
            return [];

        if (!document.RootElement.TryGetProperty("books", out var books) ||
            books.ValueKind != JsonValueKind.Array)
            return [];

        var results = new List<LibriVoxCatalog.Book>();
        foreach (var element in books.EnumerateArray())
        {
            var book = LibriVoxCatalog.ParseBook(element);
            if (book is not null)
                results.Add(book);
        }

        return results;
    }

    private async Task<LibriVoxCatalog.Book?> LoadBookAsync(string externalId, CancellationToken ct)
    {
        var id = externalId?.Trim() ?? string.Empty;

        // A non-numeric id cannot address a recording, and is rejected before it
        // reaches a request rather than after.
        if (!LibriVoxCatalog.IsValidId(id))
            return null;

        using var document = await LoadJsonAsync(HttpClientName, $"{LibriVoxCatalog.ApiPath}?id={id}&format=json&extended=1", ct);
        if (document is null)
            return null;

        if (!document.RootElement.TryGetProperty("books", out var books) ||
            books.ValueKind != JsonValueKind.Array ||
            books.GetArrayLength() == 0)
            return null;

        return LibriVoxCatalog.ParseBook(books[0]);
    }

    /// <summary>
    /// Fetches and parses a feed document from the named client. A 404 is the
    /// catalogue's way of saying "nothing matched" — an ordinary empty result,
    /// not a failure. A body that is not the expected JSON is a source problem
    /// and is reported as one, never passed off as an empty catalogue.
    /// </summary>
    private async Task<JsonDocument?> LoadJsonAsync(
        string clientName,
        string path,
        CancellationToken ct)
    {
        var client = ProviderHttp.Client(_httpClientFactory, clientName);
        using var response = await ProviderHttp.GetHeadersAsync(client, Id, path, ct);

        if (ProviderHttp.IsMissing(response))
            return null;

        ProviderHttp.EnsureSuccess(response, Id, "the catalogue");

        return await ProviderHttp.ReadJsonAsync(response, Id, ct);
    }
}
