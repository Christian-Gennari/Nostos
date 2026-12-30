using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Providers;
using Nostos.Backend.Providers.Contracts;
using Nostos.Backend.Services.Discover;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

public sealed class DiscoverEndpointTests : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private const string Arendt = "Hannah Arendt, The Human Condition (Chicago: University of Chicago Press, 1958), p. 7. ";
    private const string MacIntyre = "Alasdair MacIntyre, After Virtue (London: Duckworth, 1981), p. 12. ";
    private const string Murdoch = "Iris Murdoch, The Sovereignty of Good (London: Routledge, 1970), p. 3. ";

    private readonly LibraryEndpointFactory _factory;
    private readonly FakeBookTextIndex _index = new();
    private readonly FakeDiscoverCatalog _catalog = new();

    public DiscoverEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task An_empty_library_suggests_nothing_and_says_so()
    {
        await using var app = CreateApp();

        var response = await Get(app);

        response.Spotlight.Should().BeNull();
        response.Sections.Should().BeEmpty();
        response.Table.Should().BeEmpty();
        response.LibraryBookCount.Should().Be(0);
        response.Progress.Should().Be(new DiscoverProgressDto(0, 0, false));
    }

    [Fact]
    public async Task Leads_with_the_book_that_most_of_the_readers_books_cite()
    {
        var sources = await SeedBookAsync("Sources of the Self", "Charles Taylor", finished: true);
        var ethics = await SeedBookAsync("Postmodern Ethics", "Zygmunt Bauman");
        _index.Add(sources, Arendt + MacIntyre);
        _index.Add(ethics, "H. Arendt, The Human Condition (New York: Anchor Books, 1959). " + Murdoch);
        _catalog.Add("The Human Condition", "Hannah Arendt", "What people do when they act together.", "https://covers.openlibrary.org/b/id/1-L.jpg", 1958);
        await using var app = CreateApp();

        var response = await Get(app);

        response.Progress.Should().Be(new DiscoverProgressDto(2, 2, false));
        var lead = response.Spotlight!;
        lead.Title.Should().Be("The Human Condition");
        lead.Author.Should().Be("Hannah Arendt");
        lead.Why.Should().Be("Cited in Sources of the Self and Postmodern Ethics.");
        lead.Signal.Should().Be("Cited in 2 of your books");
        lead.PublishedDate.Should().Be("1958");
        lead.LengthLabel.Should().Be("240 pages");
        lead.Description.Should().Be("What people do when they act together.");
        lead.CoverUrl.Should().Be("/api/discover/cover?title=The%20Human%20Condition&author=Hannah%20Arendt");

        var cited = response.Sections!.Single(section => section.Id == "cited");
        cited.Picks.Select(pick => pick.Title).Should().Equal("After Virtue", "The Sovereignty of Good");
        cited.Picks[0].Why.Should().Be("Cited in Sources of the Self, which you have finished.");
        response.Table.Should().BeEquivalentTo(cited.Picks, "older apps read the table");
    }

    [Fact]
    public async Task Never_suggests_what_the_reader_has_saved_or_dismissed()
    {
        var source = await SeedBookAsync("Sources of the Self", "Charles Taylor");
        await SeedBookAsync("Arendt - The Human Condition", "Unknown");
        await SeedReadingListAsync("After Virtue", "Alasdair MacIntyre");
        _index.Add(source, Arendt + MacIntyre + Murdoch);
        await using var app = CreateApp();
        using var client = app.CreateClient();

        var before = await Get(app);
        before.Spotlight!.Title.Should().Be("The Sovereignty of Good");
        before.Sections.Should().BeEmpty();

        (await client.PostAsJsonAsync("/api/discover/dismiss", new { key = before.Spotlight.Key }))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        var after = await Get(app);
        after.Spotlight.Should().BeNull();
        after.Preferences.DismissedCount.Should().Be(1);

        (await client.PostAsJsonAsync("/api/discover/restore", new { key = before.Spotlight.Key }))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await Get(app)).Spotlight!.Title.Should().Be("The Sovereignty of Good");

        (await client.PostAsJsonAsync("/api/discover/dismiss", new { key = "  " }))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Leaves_out_a_book_only_one_source_names_and_no_catalogue_knows()
    {
        var source = await SeedBookAsync("Sources of the Self", "Charles Taylor");
        _index.Add(source, Arendt + Murdoch);
        _catalog.Strict = true;
        _catalog.Add("The Sovereignty of Good", "Iris Murdoch");
        await using var app = CreateApp();

        var response = await Get(app);

        response.Spotlight!.Title.Should().Be("The Sovereignty of Good");
        response.Sections.Should().BeEmpty();
    }

    [Fact]
    public async Task A_shelf_left_out_no_longer_leads_anywhere_and_reset_brings_it_back()
    {
        var shelf = await SeedCollectionAsync("Course books");
        var source = await SeedBookAsync("Sources of the Self", "Charles Taylor", collectionId: shelf);
        _index.Add(source, Arendt);
        await using var app = CreateApp();
        using var client = app.CreateClient();
        (await Get(app)).Collections.Should().ContainSingle().Which.BookCount.Should().Be(1);

        await client.PutAsJsonAsync("/api/discover/preferences", new { excludedCollectionIds = new[] { shelf } });
        (await Get(app)).Spotlight.Should().BeNull();

        var reset = await (await client.PostAsync("/api/discover/reset", null)).Content.ReadFromJsonAsync<DiscoverPreferencesDto>();
        reset!.ExcludedCollectionIds.Should().BeEmpty();
        (await Get(app)).Spotlight.Should().NotBeNull();
    }

    [Fact]
    public async Task Topics_shelves_notes_and_authors_each_lead_to_their_own_books()
    {
        var shelf = await SeedCollectionAsync("Moral philosophy");
        var source = await SeedBookAsync("Sources of the Self", "Charles Taylor", collectionId: shelf);
        var novel = await SeedBookAsync("Emma", "Jane Austen", finished: true);
        // Enough books that the first section does not take them all.
        for (var i = 0; i < 7; i++)
        {
            var name = "ABCDEFG"[i];
            var filler = $"John Writer{(char)('a' + i)}, Common Book {name}x (London: Routledge, 1970). ";
            _index.Add(source, filler + filler);
            _index.Add(source, filler);
        }
        _index.Add(source, "On friendship, nobody is better than Iris Murdoch, The Sovereignty of Good (London: Routledge, 1970).");
        _index.Add(source, MacIntyre);
        await SeedTopicAsync(source, "friendship", 2);
        await SeedNoteAsync(novel, "Sontag makes a similar point in On Photography (1977).");
        _catalog.Add("On Photography", "Susan Sontag");
        _catalog.AddAuthor("Jane Austen", "Emma", "Persuasion", "Mansfield Park", "Sanditon");
        await using var app = CreateApp();

        var sections = (await Get(app)).Sections!.ToDictionary(section => section.Id);

        var topic = sections["topic:friendship"];
        topic.Title.Should().Be("From your notes on friendship");
        topic.Picks.Should().ContainSingle().Which.Why
            .Should().Be("Sources of the Self cites it where it writes about friendship.");
        sections["notes"].Picks.Should().ContainSingle().Which.Should().Match<DiscoverPickDto>(pick =>
            pick.Author == "Susan Sontag" && pick.Why == "You named it in a note in Emma.");
        sections.Values.Single(section => section.Id.StartsWith("collection:")).Title.Should().Be("From your collection Moral philosophy");
        sections["authors"].Picks.Select(pick => pick.Title).Should().Equal("Persuasion", "Mansfield Park");
        sections["authors"].Picks[0].Why.Should().Be("You finished Emma.");
        sections.Values.SelectMany(section => section.Picks).Select(pick => pick.Key).Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public async Task Says_when_details_are_still_on_their_way()
    {
        var source = await SeedBookAsync("Sources of the Self", "Charles Taylor");
        _index.Add(source, Arendt);
        _catalog.Busy = true;
        await using var app = CreateApp();

        var response = await Get(app);

        response.Progress!.DetailsPending.Should().BeTrue();
        response.Spotlight!.CoverUrl.Should().BeNull();
    }

    [Fact]
    public async Task Reads_each_book_once_and_another_page_shows_other_books()
    {
        var source = await SeedBookAsync("Sources of the Self", "Charles Taylor");
        for (var i = 0; i < 14; i++)
            _index.Add(source, $"John Writer{(char)('a' + i)}, Common Book {(char)('A' + i)}x (London: Routledge, 1970). ");
        await using var app = CreateApp();

        var first = await Get(app);
        var searches = _index.Searches;
        var again = await Get(app);
        _index.Searches.Should().Be(searches, "what a file cites does not change");
        var next = await Get(app, 1);

        Titles(again).Should().Equal(Titles(first));
        Titles(next).Should().NotIntersectWith(Titles(first));
    }

    [Fact]
    public async Task A_book_opens_with_what_the_reader_and_their_books_say_about_it()
    {
        var taylor = await SeedBookAsync("Sources of the Self", "Charles Taylor");
        var han = await SeedBookAsync("Vita Contemplativa", "Byung-Chul Han");
        var other = await SeedBookAsync("Eichmann in Jerusalem", "Hannah Arendt");
        _index.Add(taylor, Arendt, "Notes");
        _index.Add(han, "In The Human Condition, Arendt presents human action first and foremost in its greatness and dignity.");
        var note = await SeedNoteAsync(han, "Compare Arendt in The Human Condition on beginning something new.");
        _catalog.Add("The Human Condition", "Hannah Arendt", "What people do when they act together.", null, 1958);
        await using var app = CreateApp();
        using var client = app.CreateClient();

        var book = (await client.GetFromJsonAsync<DiscoverBookDto>(
            "/api/discover/book?title=The%20Human%20Condition&author=Hannah%20Arendt"))!;

        book.Book.Why.Should().Be("Vita Contemplativa and Sources of the Self name this one.");
        book.Book.OwnedBookId.Should().BeNull();
        book.PageCount.Should().Be(240);
        book.Description.Should().Be("What people do when they act together.");
        book.Notes.Should().ContainSingle().Which.Should().Match<DiscoverNoteDto>(n => n.NoteId == note && n.Kind == "note");
        book.Passages.Select(passage => (passage.BookTitle, passage.IsReference)).Should().Equal(
            ("Vita Contemplativa", false), ("Sources of the Self", true));
        book.Passages[0].Location.Should().Be("p. 12");
        book.Passages[0].ReaderPath.Should().Be($"/read/{han:D}?sourcePage=12&sourcePageLabel=12");
        book.SameAuthor.Should().ContainSingle().Which.BookId.Should().Be(other);

        var saved = await SeedReadingListAsync("The human condition", "Arendt, Hannah", nextPosition: 0);
        var again = (await client.GetFromJsonAsync<DiscoverBookDto>(
            "/api/discover/book?title=The%20Human%20Condition&author=Hannah%20Arendt"))!;
        again.Book.ReadingListEntryId.Should().Be(saved.Id);
        again.Book.ReadingListTier.Should().Be("next");

        (await client.GetAsync("/api/discover/book?title=Only")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await client.GetAsync("/api/discover/cover?title=The%20Human%20Condition&author=Hannah%20Arendt"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Copies_are_only_of_that_book()
    {
        await using var app = CreateApp(new FakeProvider(
            "gutenberg", "Project Gutenberg", ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook("gutenberg", "1", ProviderMediaKind.Ebook, "Emma", "Jane Austen"),
                ProviderBook("gutenberg", "2", ProviderMediaKind.Ebook, "Emma", "Someone Else"),
                ProviderBook("gutenberg", "3", ProviderMediaKind.Ebook, "Persuasion", "Jane Austen"),
            ]));
        using var client = app.CreateClient();

        var copies = (await client.GetFromJsonAsync<DiscoverCopiesDto>("/api/discover/copies?title=Emma&author=Jane%20Austen"))!;

        copies.Copies.Should().ContainSingle().Which.Should().Match<DiscoverCopyDto>(copy =>
            copy.ExternalId == "1" && copy.ProviderName == "Project Gutenberg" && copy.MediaKind == "ebook");
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static IEnumerable<string> Titles(DiscoverResponseDto response) =>
        response.Sections!.SelectMany(section => section.Picks).Append(response.Spotlight!).Select(pick => pick.Title);

    private static async Task<DiscoverResponseDto> Get(WebApplicationFactory<Program> app, int seed = 0)
    {
        using var client = app.CreateClient();
        return (await client.GetFromJsonAsync<DiscoverResponseDto>($"/api/discover?seed={seed}"))!;
    }

    private WebApplicationFactory<Program> CreateApp(params IContentProvider[] providers) =>
        _factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.RemoveAll<IContentProvider>();
            services.RemoveAll<IProviderRegistry>();
            foreach (var provider in providers)
                services.AddSingleton<IContentProvider>(provider);
            services.AddSingleton<IProviderRegistry, ProviderRegistry>();
            services.AddDiscoverFakes(_index, _catalog);
        }));

    private async Task<Guid> SeedNoteAsync(Guid bookId, string content)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var note = new NoteModel { BookId = bookId, Content = content };
        db.Notes.Add(note);
        await db.SaveChangesAsync();
        return note.Id;
    }

    private static ProviderItem ProviderBook(
        string providerId,
        string externalId,
        ProviderMediaKind kind,
        string title,
        string author,
        string? duration = null,
        int? pageCount = null,
        string? publishedDate = null,
        bool withCover = false,
        string? description = null,
        string? categories = null,
        string? subtitle = null) =>
        new(
            ProviderId: providerId,
            ExternalId: externalId,
            MediaKind: kind,
            Metadata: new ProviderMetadata(
                Title: title,
                Author: author,
                Subtitle: subtitle,
                Description: description,
                Categories: categories,
                PublishedDate: publishedDate,
                Duration: duration,
                PageCount: pageCount),
            Assets: [],
            Cover: withCover
                ? new ProviderCover(new Uri($"https://covers.example.com/{externalId}.png"), "image/png", ".png")
                : null);

    private sealed class FakeProvider :
        IContentProvider,
        IProviderSearch,
        IProviderAcquisitionPlanner,
        IProviderDownloadPolicy
    {
        private readonly Func<ProviderSearchQuery, IReadOnlyList<ProviderItem>> _handler;
        private readonly System.Collections.Concurrent.ConcurrentQueue<string> _recordedQueries = new();

        public FakeProvider(
            string id,
            string displayName,
            ProviderCapabilities acquisition,
            IReadOnlyList<ProviderItem> items)
            : this(id, displayName, acquisition, _ => items)
        {
        }

        public FakeProvider(
            string id,
            string displayName,
            ProviderCapabilities acquisition,
            Func<ProviderSearchQuery, IReadOnlyList<ProviderItem>> handler)
        {
            Id = id;
            DisplayName = displayName;
            Capabilities = ProviderCapabilities.Search | acquisition;
            _handler = handler;
        }

        public string Id { get; }
        public string DisplayName { get; }
        public ProviderCapabilities Capabilities { get; }
        public string? RightsNotice => null;
        public bool EnabledByDefault => true;
        public IReadOnlyList<string> AllowedHosts => ["example.com"];
        public long MaxBytesPerPart => 1;
        public long MaxTotalBytes => 1;
        public int MaxParts => 1;
        public IReadOnlyList<string> RecordedQueries => _recordedQueries.ToArray();

        public Task<ProviderSearchPage> SearchAsync(
            ProviderSearchQuery query, CancellationToken ct)
        {
            _recordedQueries.Enqueue(query.Query);
            return Task.FromResult(new ProviderSearchPage(_handler(query)));
        }

        public Task<ProviderAcquisitionPlan?> PlanAcquisitionAsync(
            ProviderAcquisitionRequest request, CancellationToken ct) =>
            Task.FromResult<ProviderAcquisitionPlan?>(null);
    }

   // ------------------------------------------------------------------
    // Seed helpers
    // ------------------------------------------------------------------

    private async Task<Guid> SeedCollectionAsync(string name)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var collection = new CollectionModel { Name = name };
        db.Collections.Add(collection);
        await db.SaveChangesAsync();
        return collection.Id;
    }

    private async Task<Guid> SeedBookAsync(
        string title,
        string author,
        string? isbn = null,
        Guid? collectionId = null,
        bool favorite = false,
        int rating = 0,
        int progressPercent = 0,
        bool finished = false,
        string? categories = null,
        string? description = null,
        DateTime? createdAt = null,
        string? coverFileName = null)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();

        var stamp = createdAt ?? DateTime.UtcNow;
        var work = new WorkModel
        {
            Title = title,
            Author = author,
            NormalizedTitle = BookIdentityNormalizer.NormalizeTitle(title),
            NormalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(author),
            IsFavorite = favorite,
            Rating = rating,
            Categories = categories,
            Description = description,
            CreatedAt = stamp,
        };

        var book = new EBookModel
        {
            Title = title,
            Author = author,
            Isbn = isbn,
            NormalizedIsbn = BookIdentityNormalizer.NormalizeIsbn(isbn),
            Work = work,
            WorkId = work.Id,
            CreatedAt = stamp,
        };
        book.Progress.ProgressPercent = progressPercent;
        if (finished)
            book.Progress.FinishedAt = stamp.AddHours(1);
        if (coverFileName is not null)
            book.FileDetails.SetCover(coverFileName);

        db.Works.Add(work);
        db.Books.Add(book);
        if (collectionId is { } cid)
        {
            db.BookCollections.Add(new BookCollectionModel
            {
                BookId = book.Id,
                CollectionId = cid,
            });
        }

        await db.SaveChangesAsync();
        return book.Id;
    }

    private async Task SeedTopicAsync(Guid bookId, string topicName, int notes)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var topic = new TopicModel { Topic = topicName };
        db.Topics.Add(topic);
        for (var i = 0; i < notes; i++)
        {
            var note = new NoteModel { BookId = bookId, Content = "A note worth keeping." };
            db.Notes.Add(note);
            db.NoteTopics.Add(new NoteTopicModel { NoteId = note.Id, TopicId = topic.Id });
        }

        await db.SaveChangesAsync();
    }

    private async Task<ReadingListEntryModel> SeedReadingListAsync(
        string title,
        string? author = null,
        string? isbn = null,
        string? why = null,
        string? recommendedBy = null,
        int? nextPosition = null,
        DateTime? createdAt = null)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var entry = new ReadingListEntryModel
        {
            Title = title,
            Author = author,
            Isbn = BookIdentityNormalizer.NormalizeIsbn(isbn),
            Why = why,
            RecommendedBy = recommendedBy,
            NextPosition = nextPosition,
            CreatedAt = createdAt ?? DateTime.UtcNow,
        };
        db.ReadingListEntries.Add(entry);
        await db.SaveChangesAsync();
        return entry;
    }
}
