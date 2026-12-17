using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Nostos.Shared.Enums;
using Xunit;

namespace Nostos.Backend.Tests.Services.Library;

/// <summary>
/// What describes a book (title, author, subtitle, description, genres, series,
/// first published) belongs to the work (#1922); an edition keeps its own
/// blurb and subtitle as "About this edition" exceptions.
/// </summary>
public sealed class BookDetailsAcrossEditionsTests : IClassFixture<SqliteTestFixture>
{
    private const string Client = "test-client";

    private readonly SqliteTestFixture _fixture;

    public BookDetailsAcrossEditionsTests(SqliteTestFixture fixture) => _fixture = fixture;

    [Fact]
    public async Task Every_edition_shows_the_books_description_and_keeps_its_own_blurb_apart()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Jowett's translation.");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato", description: "Narrated in full.");
        var paper = await CreateAsync(h, "physical", "The Republic", "Plato");

        foreach (var id in new[] { epub, audio, paper })
            (await GetAsync(h, id)).Description.Should().Be("Jowett's translation.");
        (await GetAsync(h, audio)).EditionDescription.Should().Be("Narrated in full.");
        (await GetAsync(h, epub)).EditionDescription.Should().BeNull();
        (await GetAsync(h, paper)).EditionDescription.Should().BeNull();
    }

    [Fact]
    public async Task A_single_edition_book_behaves_as_before_and_never_shows_its_old_text_as_its_own()
    {
        var h = Harness();
        var id = await CreateAsync(h, "ebook", "Dune", "Frank Herbert", description: "Old blurb.", subtitle: "Old");

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), id, Description: "New blurb.", Subtitle: "New"));

        var book = await GetAsync(h, id);
        (book.Description, book.Subtitle).Should().Be(("New blurb.", "New"));
        (book.EditionDescription, book.EditionSubtitle).Should().Be((null, null));

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(Client, Key(), id, Description: ""));
        (await GetAsync(h, id)).Description.Should().BeNull("an empty string clears it, and no stale copy comes back");
    }

    [Fact]
    public async Task Sending_the_resolved_values_back_unchanged_writes_nothing_to_the_work()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Jowett's translation.", series: "Dialogues");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato", description: "Narrated in full.");
        var shown = await GetAsync(h, audio);

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), audio, Title: shown.Title, Author: shown.Author, Description: shown.Description,
            Series: shown.Series, Categories: shown.Categories ?? "", Subtitle: shown.Subtitle ?? ""));

        await using var db = await h.Factory.CreateDbContextAsync();
        var work = await db.Works.AsNoTracking().SingleAsync();
        (work.Description, work.Series).Should().Be((null, null), "the values were the source edition's fallbacks");
        (await GetAsync(h, audio)).EditionDescription.Should().Be("Narrated in full.");
        (await GetAsync(h, epub)).Description.Should().Be("Jowett's translation.");
    }

    [Fact]
    public async Task Editing_the_books_description_moves_the_copies_that_carried_it_and_keeps_an_editions_own_blurb()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Jowett's translation.");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato", description: "Narrated in full.");

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), audio, Description: "Plato's dialogue on justice."));

        var a = await GetAsync(h, audio);
        var e = await GetAsync(h, epub);
        (a.Description, e.Description).Should().Be(("Plato's dialogue on justice.", "Plato's dialogue on justice."));
        a.EditionDescription.Should().Be("Narrated in full.");
        e.EditionDescription.Should().BeNull("the EPUB's copy was the book's description, so it followed");

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(Client, Key(), epub, Description: ""));
        await using var db = await h.Factory.CreateDbContextAsync();
        (await db.Books.AsNoTracking().SingleAsync(b => b.Id == audio)).Metadata.Description
            .Should().Be("Narrated in full.", "clearing the book's description never wipes an edition's own blurb");
        (await db.Books.AsNoTracking().SingleAsync(b => b.Id == epub)).Metadata.Description
            .Should().BeNull("the EPUB's copy was the book's description");
    }

    [Fact]
    public async Task An_edition_description_writes_only_that_edition()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Jowett's translation.");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato");

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), audio, EditionDescription: "Read by a full cast.", EditionSubtitle: "Unabridged"));

        var a = await GetAsync(h, audio);
        (a.Description, a.EditionDescription, a.EditionSubtitle)
            .Should().Be(("Jowett's translation.", "Read by a full cast.", "Unabridged"));
        (await GetAsync(h, epub)).EditionDescription.Should().BeNull();

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(Client, Key(), audio, Rating: 4));
        (await GetAsync(h, audio)).EditionDescription.Should().Be("Read by a full cast.", "null leaves it");
    }

    [Fact]
    public async Task Writing_the_source_editions_own_blurb_keeps_the_books_description()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Jowett's translation.");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato");

        // A lookup run from the EPUB fills its "About this edition" text.
        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub, EditionDescription: "Provider blurb for this printing."));

        var e = await GetAsync(h, epub);
        (e.Description, e.EditionDescription).Should().Be(("Jowett's translation.", "Provider blurb for this printing."));
        (await GetAsync(h, audio)).Description.Should().Be("Jowett's translation.",
            "the book keeps the description it showed");
    }

    [Fact]
    public async Task Renaming_the_book_renames_the_editions_that_carried_the_title_and_the_work()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato");

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(Client, Key(), audio, Title: "Republic"));

        (await GetAsync(h, epub)).Title.Should().Be("Republic");
        await using var db = await h.Factory.CreateDbContextAsync();
        (await db.Books.AsNoTracking().Select(b => b.Title).ToListAsync()).Should().AllBe("Republic",
            "search, OPDS and Kobo read the edition's title");
        (await db.Works.AsNoTracking().SingleAsync()).Title.Should().Be("Republic");
    }

    [Fact]
    public async Task First_published_is_written_on_the_book_and_shown_on_every_edition()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato");

        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(Client, Key(), epub, FirstPublished: "c. 375 BC"));

        (await GetAsync(h, audio)).FirstPublished.Should().Be("c. 375 BC");
    }

    [Fact]
    public async Task Splitting_an_edition_off_gives_the_new_book_the_old_books_details_it_has_none_of()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Jowett's translation.", series: "Dialogues");
        var paper = await CreateAsync(h, "physical", "The Republic", "Plato");
        await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(Client, Key(), epub, FirstPublished: "c. 375 BC"));

        await h.Service.UnlinkWorkAsync(new LibraryUnlinkWorkRequest(Client, Key(), paper));

        var split = await GetAsync(h, paper);
        (split.Description, split.Series, split.FirstPublished)
            .Should().Be(("Jowett's translation.", "Dialogues", "c. 375 BC"));
        (await GetAsync(h, epub)).Description.Should().Be("Jowett's translation.", "the old book is unchanged");
    }

    [Fact]
    public async Task Undo_puts_the_books_description_back_on_every_edition()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Before.");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato", description: "Narrated.");

        var applied = await h.Service.ApplyAsync([new UpdateBookOp(epub, Description: "After.")], expectedDiffHash: null);
        applied.Success.Should().BeTrue(applied.ErrorMessage);
        (await GetAsync(h, audio)).Description.Should().Be("After.");

        var reverted = await h.Service.RevertAsync(applied.Undo!);

        reverted.Success.Should().BeTrue();
        reverted.Conflicts.Should().BeEmpty();
        var e = await GetAsync(h, epub);
        var a = await GetAsync(h, audio);
        (e.Description, e.EditionDescription).Should().Be(("Before.", null));
        (a.Description, a.EditionDescription).Should().Be(("Before.", "Narrated."));
    }

    [Fact]
    public async Task The_grouped_library_list_resolves_the_books_details()
    {
        var h = Harness();
        await CreateAsync(h, "audiobook", "The Republic", "Plato");
        await CreateAsync(h, "ebook", "The Republic", "Plato", description: "Jowett's translation.");

        var card = (await GroupedAsync(h, BookFilter.All)).Single();

        card.Description.Should().Be("Jowett's translation.");
        card.OtherEditions.Should().ContainSingle();
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static async Task<List<BookDto>> GroupedAsync(
        TestHarness h, BookFilter filter, BookSort sort = BookSort.Title) =>
        ((PaginatedResponse<BookDto>)(await h.Service.ListBooksAsync(
            filter, sort, null, 1, 50, null, groupByWork: true)).Data!).Items.ToList();

    private static async Task<Guid> CreateAsync(
        TestHarness h, string type, string title, string author,
        string? description = null, string? subtitle = null, string? series = null)
    {
        var result = await h.Service.CreateOrMatchBookAsync(new LibraryCreateBookRequest(
            Client, Key(), type, title, Author: author, Subtitle: subtitle,
            Description: description, Series: series), strictConfirmation: false);
        var outcome = (LibraryCreateOrMatchResultDto)result.Data!;
        outcome.Outcome.Should().Be("created");
        return outcome.BookId!.Value;
    }

    private static async Task<BookDto> GetAsync(TestHarness h, Guid id) =>
        (BookDto)(await h.Service.GetBookAsync(id)).Data!;

    private static async Task<long> VersionAsync(TestHarness h)
    {
        await using var db = await h.Factory.CreateDbContextAsync();
        return long.Parse((await db.LibraryStates.AsNoTracking().SingleOrDefaultAsync())?.StateVersion ?? "0");
    }

    private static string Key() => $"k-{Guid.NewGuid():N}";

    private TestHarness Harness()
    {
        var options = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite($"Data Source={_fixture.CreateDatabasePath()}")
            .Options;
        using (var bootstrap = new NostosDbContext(options))
            bootstrap.Database.EnsureCreated();

        var factory = new TestContextFactory(options);
        var service = LibraryServiceGraph.Create(factory,
            new BookLookupService(new NoopHttpClientFactory(), NullLogger<BookLookupService>.Instance));
        return new TestHarness(factory, service);
    }

    /// <summary>
    /// The service stamps a read with the wall clock, and the card shows the
    /// edition read most recently. The tests only need one read to be older than
    /// the other, so they age it explicitly instead of sleeping until the next
    /// clock tick and hoping the order fell out.
    /// </summary>
    private static async Task AgeLastReadAsync(TestHarness h, Guid bookId, TimeSpan age)
    {
        await using var db = await h.Factory.CreateDbContextAsync();
        var book = await db.Books.SingleAsync(b => b.Id == bookId);
        book.Progress.LastReadAt = DateTime.UtcNow - age;
        await db.SaveChangesAsync();
    }

    private sealed record TestHarness(IDbContextFactory<NostosDbContext> Factory, LibraryService Service);

    private sealed class TestContextFactory(DbContextOptions<NostosDbContext> options) : IDbContextFactory<NostosDbContext>
    {
        public NostosDbContext CreateDbContext() => new(options);
        public Task<NostosDbContext> CreateDbContextAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(CreateDbContext());
    }

    private sealed class NoopHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }
}
