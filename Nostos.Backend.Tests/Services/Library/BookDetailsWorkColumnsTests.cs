using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Nostos.Shared.Enums;
using Xunit;

namespace Nostos.Backend.Tests.Services.Library;

/// <summary>
/// Book details live on the work and editions keep their own values (#1922).
/// The update rules keep a whole-DTO round trip from copying fallbacks onto the
/// work or wiping edition exceptions, a rename follows onto editions that share
/// the old title/author, splitting carries the old values where the edition has
/// none of its own, and changeset undo restores the work fields.
/// </summary>
public sealed class BookDetailsWorkColumnsTests : IClassFixture<SqliteTestFixture>
{
    private const string Client = "test-client";

    private readonly SqliteTestFixture _fixture;

    public BookDetailsWorkColumnsTests(SqliteTestFixture fixture) => _fixture = fixture;

    // ------------------------------------------------------------------
    // Update semantics and whole-DTO round trip
    // ------------------------------------------------------------------

    [Fact]
    public async Task Sending_the_resolved_whole_dto_back_does_not_copy_fallbacks_onto_the_work_or_wipe_edition_values()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "The Republic", "Plato",
            subtitle: "Jowett translation",
            description: "Jowett's translation.",
            categories: "Fiction, Classic Literature",
            series: "Republic",
            volumeNumber: "1",
            publishedDate: "1900");
        var audio = await CreateAsync(h, "audiobook", "The Republic", "Plato",
            description: "Audiobook narration blurb.",
            categories: "fiction, Philosophy");
        await SetCreatedAtAsync(h, epub, Base.AddDays(0));
        await SetCreatedAtAsync(h, audio, Base.AddDays(1));

        var loaded = await GetAsync(h, epub);
        loaded.Title.Should().Be("The Republic");
        loaded.Subtitle.Should().Be("Jowett translation");
        loaded.Description.Should().Be("Jowett's translation.");
        loaded.Categories.Should().Be("Fiction, Classic Literature, Philosophy");
        loaded.Series.Should().Be("Republic");
        loaded.VolumeNumber.Should().Be("1");
        loaded.FirstPublished.Should().BeNull("an edition's published date is not the first publication");
        loaded.EditionDescription.Should().BeNull();
        loaded.EditionSubtitle.Should().BeNull();
        loaded.EditionTitle.Should().BeNull();
        loaded.EditionCoverUrl.Should().BeNull();

        // A whole-DTO client sends the resolved values back unchanged.
        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub,
            Title: loaded.Title,
            Subtitle: loaded.Subtitle,
            Author: loaded.Author,
            Description: loaded.Description,
            Categories: loaded.Categories,
            Series: loaded.Series,
            VolumeNumber: loaded.VolumeNumber,
            FirstPublished: loaded.FirstPublished,
            EditionDescription: loaded.EditionDescription,
            EditionSubtitle: loaded.EditionSubtitle)));

        await using (var db = await h.Factory.CreateDbContextAsync())
        {
            var work = await db.Works.AsNoTracking().SingleAsync(w => w.Title == "The Republic");
            (work.Subtitle, work.Description, work.Categories, work.Series, work.VolumeNumber, work.FirstPublished)
                .Should().Be((null, null, null, null, null, null),
                    "fallback values are not copied onto the work by a round trip");
            var storedEpub = await db.Books.AsNoTracking().SingleAsync(b => b.Id == epub);
            storedEpub.Metadata.Subtitle.Should().Be("Jowett translation");
            storedEpub.Metadata.Description.Should().Be("Jowett's translation.");
            storedEpub.Metadata.Categories.Should().Be("Fiction, Classic Literature");
            var storedAudio = await db.Books.AsNoTracking().SingleAsync(b => b.Id == audio);
            storedAudio.Metadata.Description.Should().Be("Audiobook narration blurb.");
        }

        // Editing the book's values writes the work; every edition shows them.
        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub,
            Subtitle: "Book subtitle",
            Description: "Book description",
            Categories: "New genre",
            Series: "New series",
            VolumeNumber: "7",
            FirstPublished: "1888")));

        var audioDto = await GetAsync(h, audio);
        audioDto.Subtitle.Should().Be("Book subtitle");
        audioDto.Description.Should().Be("Book description");
        audioDto.Categories.Should().Be("New genre");
        audioDto.Series.Should().Be("New series");
        audioDto.VolumeNumber.Should().Be("7");
        audioDto.FirstPublished.Should().Be("1888");
        audioDto.EditionDescription.Should().Be("Audiobook narration blurb.",
            "the edition's own blurb stays as its exception");
        audioDto.EditionSubtitle.Should().BeNull();

        var epubDto = await GetAsync(h, epub);
        epubDto.Description.Should().Be("Book description");
        epubDto.EditionDescription.Should().BeNull(
            "the EPUB's copy was the old book value and followed the edit");
        epubDto.EditionSubtitle.Should().BeNull();

        // Appended edition fields write only this edition.
        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub,
            EditionDescription: "Only this EPUB's blurb",
            EditionSubtitle: "Only this EPUB's subtitle")));

        var changedEpub = await GetAsync(h, epub);
        changedEpub.Description.Should().Be("Book description");
        changedEpub.EditionDescription.Should().Be("Only this EPUB's blurb");
        changedEpub.EditionSubtitle.Should().Be("Only this EPUB's subtitle");
        (await GetAsync(h, audio)).Description.Should().Be("Book description");
        (await GetAsync(h, audio)).EditionDescription.Should().Be("Audiobook narration blurb.");

        // An older client that does not send the appended fields (null) updates
        // a book field without wiping the edition's own blurb or subtitle.
        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub,
            Description: "Second book description")));

        var oldClient = await GetAsync(h, epub);
        oldClient.Description.Should().Be("Second book description");
        oldClient.EditionDescription.Should().Be("Only this EPUB's blurb");
        oldClient.EditionSubtitle.Should().Be("Only this EPUB's subtitle");
    }

    [Fact]
    public async Task Single_edition_updates_and_clears_behave_as_before()
    {
        var h = Harness();
        var id = await CreateAsync(h, "ebook", "Clearable", "Author", description: "Original");

        var updated = await UpdateAsync(h, id,
            Subtitle: "Sub", Description: "New", Categories: "Genre", Series: "Saga",
            VolumeNumber: "2", FirstPublished: "1900");
        updated.Subtitle.Should().Be("Sub");
        updated.Description.Should().Be("New");
        updated.Categories.Should().Be("Genre");
        updated.Series.Should().Be("Saga");
        updated.VolumeNumber.Should().Be("2");
        updated.FirstPublished.Should().Be("1900");

        var cleared = await UpdateAsync(h, id,
            Subtitle: "", Description: "", Categories: "", Series: "", VolumeNumber: "", FirstPublished: "");
        cleared.Subtitle.Should().BeNull();
        cleared.Description.Should().BeNull();
        cleared.Categories.Should().BeNull();
        cleared.Series.Should().BeNull();
        cleared.VolumeNumber.Should().BeNull();
        cleared.FirstPublished.Should().BeNull();
        cleared.EditionDescription.Should().BeNull();
        cleared.EditionSubtitle.Should().BeNull();
    }

    // ------------------------------------------------------------------
    // Rename propagation
    // ------------------------------------------------------------------

    [Fact]
    public async Task Renaming_the_book_writes_the_work_and_editions_sharing_the_old_title_but_keeps_an_own_title()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "Old Book", "Old Author");
        var audio = await CreateAsync(h, "audiobook", "Old Book", "Old Author");
        var translation = await CreateAsync(h, "physical", "Der Titel", "Old Author");

        await h.Service.LinkWorkAsync(new LibraryLinkWorkRequest(Client, Key(), translation, epub));

        // An edition title with surrounding spaces still equals the old book
        // title after trim, and follows the rename.
        await using (var db = await h.Factory.CreateDbContextAsync())
        {
            var storedAudio = await db.Books.SingleAsync(b => b.Id == audio);
            storedAudio.Title = " Old Book ";
            var storedTranslation = await db.Books.SingleAsync(b => b.Id == translation);
            storedTranslation.Author = "Der Autor";
            await db.SaveChangesAsync();
        }

        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub, Title: "New Book", Author: "New Author")));

        await using (var db = await h.Factory.CreateDbContextAsync())
        {
            var epubWorkId = (await db.Books.AsNoTracking().SingleAsync(b => b.Id == epub)).WorkId;
            var work = await db.Works.AsNoTracking().SingleAsync(w => w.Id == epubWorkId);
            work.Title.Should().Be("New Book");
            work.Author.Should().Be("New Author");
            (await db.Books.AsNoTracking().SingleAsync(b => b.Id == epub)).Title.Should().Be("New Book");
            (await db.Books.AsNoTracking().SingleAsync(b => b.Id == audio)).Title.Should().Be("New Book");
            var storedTranslation = await db.Books.AsNoTracking().SingleAsync(b => b.Id == translation);
            storedTranslation.Title.Should().Be("Der Titel", "an edition with its own title keeps it");
            storedTranslation.Author.Should().Be("Der Autor", "an edition with its own author keeps it");
            (await db.Books.AsNoTracking().SingleAsync(b => b.Id == epub)).Author.Should().Be("New Author");
            (await db.Books.AsNoTracking().SingleAsync(b => b.Id == audio)).Author.Should().Be("New Author");
        }

        var translationDto = await GetAsync(h, translation);
        translationDto.Title.Should().Be("New Book");
        translationDto.EditionTitle.Should().Be("Der Titel");
        translationDto.Author.Should().Be("New Author");

        // Search reads Book.Title, which followed the rename.
        var found = ((PaginatedResponse<BookDto>)(await h.Service.ListBooksAsync(
            BookFilter.All, BookSort.Title, "New Book", 1, 50, null, groupByWork: false)).Data!).Items.ToList();
        found.Select(b => b.Id).Should().Contain([epub, audio]);
    }

    // ------------------------------------------------------------------
    // Split
    // ------------------------------------------------------------------

    [Fact]
    public async Task Splitting_takes_the_old_books_details_only_where_the_edition_has_none_of_its_own()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "Split Book", "Author");
        var audio = await CreateAsync(h, "audiobook", "Split Book", "Author");

        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub,
            Subtitle: "Shared subtitle",
            Description: "Shared description",
            Categories: "Shared genre",
            Series: "Saga",
            VolumeNumber: "3",
            FirstPublished: "1900")));
        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), audio,
            EditionDescription: "Audio's own blurb",
            EditionSubtitle: "Audio's own subtitle")));

        await h.Service.UnlinkWorkAsync(new LibraryUnlinkWorkRequest(Client, Key(), audio));

        var splitAudio = await GetAsync(h, audio);
        splitAudio.Description.Should().Be("Audio's own blurb");
        splitAudio.Subtitle.Should().Be("Audio's own subtitle");
        splitAudio.Categories.Should().Be("Shared genre");
        splitAudio.Series.Should().Be("Saga");
        splitAudio.VolumeNumber.Should().Be("3");
        splitAudio.FirstPublished.Should().Be("1900");
        splitAudio.EditionTitle.Should().BeNull();

        await using (var db = await h.Factory.CreateDbContextAsync())
        {
            var splitWorkId = (await db.Books.AsNoTracking().SingleAsync(b => b.Id == audio)).WorkId;
            var splitWork = await db.Works.AsNoTracking().SingleAsync(w => w.Id == splitWorkId);
            splitWork.Description.Should().BeNull("the edition has its own description");
            splitWork.Subtitle.Should().BeNull("the edition has its own subtitle");
            splitWork.Categories.Should().Be("Shared genre");
            splitWork.Series.Should().Be("Saga");
            splitWork.VolumeNumber.Should().Be("3");
            splitWork.FirstPublished.Should().Be("1900");
        }

        // The old work is left as it was.
        var oldEpub = await GetAsync(h, epub);
        oldEpub.Description.Should().Be("Shared description");
        oldEpub.Subtitle.Should().Be("Shared subtitle");
        oldEpub.Title.Should().Be("Split Book");
    }

    [Fact]
    public async Task Splitting_an_edition_with_no_own_details_copies_the_resolved_details_to_the_new_work()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "No Own", "Author");
        var audio = await CreateAsync(h, "audiobook", "No Own", "Author");
        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub,
            Subtitle: "Shared subtitle",
            Description: "Shared description",
            Categories: "Shared genre",
            Series: "Saga",
            VolumeNumber: "3",
            FirstPublished: "1900")));

        await h.Service.UnlinkWorkAsync(new LibraryUnlinkWorkRequest(Client, Key(), audio));

        var split = await GetAsync(h, audio);
        (split.Subtitle, split.Description, split.Categories, split.Series, split.VolumeNumber, split.FirstPublished)
            .Should().Be(("Shared subtitle", "Shared description", "Shared genre", "Saga", "3", "1900"));
        split.EditionDescription.Should().BeNull();
        split.EditionSubtitle.Should().BeNull();
    }

    // ------------------------------------------------------------------
    // Changeset diff and undo
    // ------------------------------------------------------------------

    [Fact]
    public async Task Changeset_undo_restores_the_work_fields_and_the_renamed_editions()
    {
        var h = Harness();
        var epub = await CreateAsync(h, "ebook", "Before title", "Author");
        var audio = await CreateAsync(h, "audiobook", "Before title", "Author");
        ShouldSucceed(await h.Service.UpdateBookAsync(new LibraryUpdateBookRequest(
            Client, Key(), epub, Description: "Before description")));

        var applied = await h.Service.ApplyAsync(
            [new UpdateBookOp(epub, Title: "After title", Description: "After description")],
            expectedDiffHash: null);

        applied.Success.Should().BeTrue(applied.ErrorMessage);
        var edit = applied.Diff!.BookEdits.Single();
        edit.Fields.Should().Contain(f => f.Field == "Title" && f.Before == "Before title" && f.After == "After title");
        edit.Fields.Should().Contain(f => f.Field == "Description" && f.Before == "Before description" && f.After == "After description");
        (await GetAsync(h, epub)).Description.Should().Be("After description");
        (await GetAsync(h, audio)).Title.Should().Be("After title");

        var reverted = await h.Service.RevertAsync(applied.Undo!);

        reverted.Success.Should().BeTrue();
        reverted.Conflicts.Should().BeEmpty();
        var restoredEpub = await GetAsync(h, epub);
        restoredEpub.Title.Should().Be("Before title");
        restoredEpub.Description.Should().Be("Before description");
        restoredEpub.EditionTitle.Should().BeNull();
        (await GetAsync(h, audio)).Title.Should().Be("Before title");
        await using var db = await h.Factory.CreateDbContextAsync();
        var work = await db.Works.AsNoTracking().SingleAsync(w => w.Id == restoredEpub.WorkId);
        work.Title.Should().Be("Before title");
        work.Description.Should().Be("Before description");
        (await db.Books.AsNoTracking().SingleAsync(b => b.Id == audio)).Title.Should().Be("Before title");
    }

    [Fact]
    public async Task Changeset_diff_reads_the_resolved_description_and_undo_restores_it_from_the_edition_fallback()
    {
        var h = Harness();
        var id = await CreateAsync(h, "ebook", "Fallback", "Author", description: "Edition description");
        var applied = await h.Service.ApplyAsync(
            [new UpdateBookOp(id, Description: "Changed")], expectedDiffHash: null);

        applied.Success.Should().BeTrue(applied.ErrorMessage);
        applied.Diff!.BookEdits.Single().Fields
            .Should().ContainSingle(f => f.Field == "Description" && f.Before == "Edition description" && f.After == "Changed");

        var reverted = await h.Service.RevertAsync(applied.Undo!);

        reverted.Success.Should().BeTrue();
        reverted.Conflicts.Should().BeEmpty();
        (await GetAsync(h, id)).Description.Should().Be("Edition description");
    }

    // ------------------------------------------------------------------
    // Edition summary cover version
    // ------------------------------------------------------------------

    [Fact]
    public async Task Edition_summary_reports_a_cover_version_only_for_an_edition_with_a_cover()
    {
        var h = Harness();
        var withCover = await CreateAsync(h, "ebook", "Covered", "Author");
        var withoutCover = await CreateAsync(h, "audiobook", "Covered", "Author");

        await using (var db = await h.Factory.CreateDbContextAsync())
        {
            var book = await db.Books.SingleAsync(b => b.Id == withCover);
            book.FileDetails.SetCover("cover.jpg");
            await db.SaveChangesAsync();
        }

        string expectedVersion;
        await using (var db = await h.Factory.CreateDbContextAsync())
            expectedVersion = (await db.Books.AsNoTracking().SingleAsync(b => b.Id == withCover))
                .FileDetails.CoverVersion!;

        expectedVersion.Should().NotBeNullOrEmpty();
        var covered = await GetAsync(h, withCover);
        covered.CoverUrl.Should().Be($"/api/books/{withCover}/cover");
        covered.EditionCoverUrl.Should().Be(covered.CoverUrl);
        covered.CoverVersion.Should().Be(expectedVersion);
        covered.OtherEditions!.Single().CoverVersion.Should().BeNull();

        var uncovered = await GetAsync(h, withoutCover);
        uncovered.CoverUrl.Should().BeNull();
        uncovered.EditionCoverUrl.Should().BeNull();
        uncovered.CoverVersion.Should().BeNull();
        uncovered.OtherEditions!.Single().CoverVersion.Should().Be(expectedVersion);
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static readonly DateTime Base = new(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    private static LibraryUpdateBookRequest Patch(
        Guid bookId,
        string? Title = null,
        string? Subtitle = null,
        string? Author = null,
        string? Description = null,
        string? Categories = null,
        string? Series = null,
        string? VolumeNumber = null,
        string? FirstPublished = null,
        string? EditionDescription = null,
        string? EditionSubtitle = null) =>
        new(Client, Key(), bookId,
            Title: Title, Subtitle: Subtitle, Author: Author, Description: Description,
            Categories: Categories, Series: Series, VolumeNumber: VolumeNumber,
            FirstPublished: FirstPublished, EditionDescription: EditionDescription,
            EditionSubtitle: EditionSubtitle);

    private async Task<BookDto> UpdateAsync(
        TestHarness h,
        Guid bookId,
        string? Title = null,
        string? Subtitle = null,
        string? Author = null,
        string? Description = null,
        string? Categories = null,
        string? Series = null,
        string? VolumeNumber = null,
        string? FirstPublished = null,
        string? EditionDescription = null,
        string? EditionSubtitle = null)
    {
        var result = await h.Service.UpdateBookAsync(Patch(bookId,
            Title, Subtitle, Author, Description, Categories, Series, VolumeNumber,
            FirstPublished, EditionDescription, EditionSubtitle));
        ShouldSucceed(result);
        return (BookDto)result.Data!;
    }

    private static void ShouldSucceed(LibraryCommandResultDto result) =>
        (result.Data is LibraryErrorDto or LibraryConfirmationErrorDto)
            .Should().BeFalse($"the command should have succeeded, but replied: {result.Reply}");

    private async Task<Guid> CreateAsync(
        TestHarness h,
        string type,
        string title,
        string author,
        string? subtitle = null,
        string? description = null,
        string? categories = null,
        string? series = null,
        string? volumeNumber = null,
        string? publishedDate = null)
    {
        var result = await h.Service.CreateOrMatchBookAsync(new LibraryCreateBookRequest(
            Client, Key(), type, title,
            Subtitle: subtitle, Author: author, Description: description,
            Categories: categories, Series: series, VolumeNumber: volumeNumber,
            PublishedDate: publishedDate), strictConfirmation: false);
        ShouldSucceed(result);
        var outcome = (LibraryCreateOrMatchResultDto)result.Data!;
        outcome.Outcome.Should().Be("created");
        return outcome.BookId!.Value;
    }

    private static async Task SetCreatedAtAsync(TestHarness h, Guid bookId, DateTime createdAt)
    {
        await using var db = await h.Factory.CreateDbContextAsync();
        var book = await db.Books.SingleAsync(b => b.Id == bookId);
        book.CreatedAt = createdAt;
        await db.SaveChangesAsync();
    }

    private static async Task<BookDto> GetAsync(TestHarness h, Guid id) =>
        (BookDto)(await h.Service.GetBookAsync(id)).Data!;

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
