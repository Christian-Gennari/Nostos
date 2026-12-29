using System.Text;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.BookText;
using Nostos.Backend.Tests.Support;
using Nostos.Product.BookText;
using Xunit;

namespace Nostos.Backend.Tests.BookText;

/// <summary>
/// <see cref="BookTextQuoteFinder"/> when the same words occur more than once:
/// a repeat inside one book is a choice (or is settled by the chapter or page
/// the caller named), the same passage in another edition of the work is not,
/// and two hits on one place are one match.
/// </summary>
public sealed class BookTextQuoteFinderTests : IClassFixture<SqliteTestFixture>
{
    private const string Start = "the hammer falls where the idol";
    private const string End = "the sound is its answer.";

    private const string IntroductionCopy =
        "Nietzsche wrote: The hammer falls where the idol stands hollow, and the sound is its answer. That is the whole argument.";

    private const string ChapterCopy =
        "Here again the hammer falls where the idol stands hollow, and the sound is its answer. A new thought follows.";

    private readonly SqliteTestFixture _fixture;

    public BookTextQuoteFinderTests(SqliteTestFixture fixture) => _fixture = fixture;

    [Fact]
    public async Task A_repeat_inside_one_book_is_offered_as_a_choice_when_no_hint_is_given()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);
        await SeedChunksAsync(h, book, RepeatChunks());

        var result = await h.Finder.FindAsync(new BookTextQuoteFindRequest(book, Start, End));

        result.Status.Should().Be(BookTextQuoteFindStatus.Choose);
        result.TotalMatches.Should().Be(2);
        result.Candidates.Select(candidate => candidate.Chapter)
            .Should().Equal("Introduction", "Maxims and Arrows");
        result.Candidates.Select(candidate => candidate.Number).Should().Equal(1, 2);
        result.Candidates.Select(candidate => candidate.QuoteRef).Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public async Task A_chapter_hint_picks_the_copy_in_that_chapter()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);
        await SeedChunksAsync(h, book, RepeatChunks());

        var result = await h.Finder.FindAsync(
            new BookTextQuoteFindRequest(book, Start, End, ChapterHint: "Maxims and Arrows"));

        result.Status.Should().Be(BookTextQuoteFindStatus.Found);
        result.TotalMatches.Should().Be(1);
        var candidate = result.Candidates.Should().ContainSingle().Subject;
        candidate.Chapter.Should().Be("Maxims and Arrows");
        candidate.Text.Should().Be("the hammer falls where the idol stands hollow, and the sound is its answer.");
        candidate.PositionPercent.Should().Be(85);
    }

    [Fact]
    public async Task A_chapter_hint_for_the_first_copy_picks_that_copy()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);
        await SeedChunksAsync(h, book, RepeatChunks());

        var result = await h.Finder.FindAsync(
            new BookTextQuoteFindRequest(book, Start, End, ChapterHint: "Introduction"));

        result.Status.Should().Be(BookTextQuoteFindStatus.Found);
        result.Candidates.Should().ContainSingle().Which.Chapter.Should().Be("Introduction");
    }

    [Fact]
    public async Task A_page_hint_picks_the_copy_near_that_page()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);
        await SeedChunksAsync(h, book, RepeatChunks());

        var result = await h.Finder.FindAsync(new BookTextQuoteFindRequest(book, Start, End, PageHint: 255));

        result.Status.Should().Be(BookTextQuoteFindStatus.Found);
        result.Candidates.Should().ContainSingle().Which.Chapter.Should().Be("Maxims and Arrows");
    }

    [Fact]
    public async Task A_hint_that_matches_no_copy_still_offers_every_copy()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);
        await SeedChunksAsync(h, book, RepeatChunks());

        var result = await h.Finder.FindAsync(
            new BookTextQuoteFindRequest(book, Start, End, ChapterHint: "The Four Great Errors"));

        result.Status.Should().Be(BookTextQuoteFindStatus.Choose);
        result.TotalMatches.Should().Be(2);
    }

    [Fact]
    public async Task The_number_chosen_from_the_offered_copies_picks_that_copy()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);
        await SeedChunksAsync(h, book, RepeatChunks());

        var result = await h.Finder.FindAsync(new BookTextQuoteFindRequest(book, Start, End, Choice: 2));

        result.Status.Should().Be(BookTextQuoteFindStatus.Found);
        result.TotalMatches.Should().Be(2);
        result.Candidates.Should().ContainSingle().Which.Chapter.Should().Be("Maxims and Arrows");
    }

    [Fact]
    public async Task The_same_passage_in_another_edition_is_not_a_choice()
    {
        var h = CreateHarness();
        var (first, second) = await SeedTwoEditionsAsync(h);
        await SeedChunksAsync(h, first, SingleCopyChunks());
        await SeedChunksAsync(h, second, SingleCopyChunks());

        var result = await h.Finder.FindAsync(new BookTextQuoteFindRequest(first, Start, End));

        result.Status.Should().Be(BookTextQuoteFindStatus.Found);
        result.TotalMatches.Should().Be(1);
        result.Candidates.Should().ContainSingle().Which.SourceBookId.Should().Be(first);
    }

    [Fact]
    public async Task A_repeat_in_each_of_two_editions_is_offered_once_per_place()
    {
        var h = CreateHarness();
        var (first, second) = await SeedTwoEditionsAsync(h);
        await SeedChunksAsync(h, first, RepeatChunks());
        await SeedChunksAsync(h, second, RepeatChunks());

        var result = await h.Finder.FindAsync(new BookTextQuoteFindRequest(first, Start, End));

        result.Status.Should().Be(BookTextQuoteFindStatus.Choose);
        result.TotalMatches.Should().Be(2);
        result.Candidates.Should().OnlyContain(candidate => candidate.SourceBookId == first);
        result.Candidates.Select(candidate => candidate.Chapter).Should().Equal("Introduction", "Maxims and Arrows");
    }

    [Fact]
    public async Task A_passage_only_the_other_edition_has_is_still_found_there()
    {
        var h = CreateHarness();
        var (first, second) = await SeedTwoEditionsAsync(h);
        await SeedChunksAsync(h, first, [("Nothing of the kind is printed here.", ["Preface"])]);
        await SeedChunksAsync(h, second, SingleCopyChunks());

        var result = await h.Finder.FindAsync(new BookTextQuoteFindRequest(first, Start, End));

        result.Status.Should().Be(BookTextQuoteFindStatus.Found);
        result.Candidates.Should().ContainSingle().Which.SourceBookId.Should().Be(second);
    }

    [Fact]
    public async Task Two_hits_on_one_place_through_overlapping_chunks_are_one_match()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);

        // Chunks of 400 characters every 300: chunk 3 is [900,1300) and chunk 4
        // is [1200,1600). The passage sits in the 100 characters both repeat, so
        // the index finds it through both chunks.
        const string passage = "the flame of the lantern burns low and the room grows quiet";
        var filler = new StringBuilder();
        for (var i = 0; filler.Length < 3000; i++)
            filler.Append("word").Append(i).Append(' ');
        var source = filler.ToString(0, 1220) + " " + passage + " " + filler.ToString(1220, filler.Length - 1220);
        var passageAt = source.IndexOf(passage, StringComparison.Ordinal);
        passageAt.Should().BeGreaterThan(1200).And.BeLessThan(1300 - passage.Length);

        await SeedOverlappingChunksAsync(h, book, source, size: 400, step: 300);

        var hits = await h.Index.SearchAsync("the flame of the lantern", [book], 24);
        hits.Select(hit => hit.Chunk.Ordinal).Should().Contain([3, 4], "both chunks hold the passage");

        var result = await h.Finder.FindAsync(
            new BookTextQuoteFindRequest(book, "the flame of the lantern", "the room grows quiet"));

        result.Status.Should().Be(BookTextQuoteFindStatus.Found);
        result.TotalMatches.Should().Be(1);
        result.Candidates.Should().ContainSingle().Which.Text.Should().Be(passage);
    }

    [Fact]
    public async Task A_repeat_inside_overlapping_chunks_is_two_matches_not_four()
    {
        var h = CreateHarness();
        var book = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);

        // The passage is printed twice: once in the overlap of chunks 1 and 2 (offset 616),
        // once in the overlap of chunks 5 and 6 (offset 1822).
        const string passage = "the flame of the lantern burns low and the room grows quiet";
        var filler = new StringBuilder();
        for (var i = 0; filler.Length < 3000; i++)
            filler.Append("word").Append(i).Append(' ');
        var plain = filler.ToString();
        string Splice(string text, int at) => text[..at] + " " + passage + " " + text[at..];
        var source = Splice(Splice(plain, 1760), 615);

        await SeedOverlappingChunksAsync(h, book, source, size: 400, step: 300);

        var result = await h.Finder.FindAsync(
            new BookTextQuoteFindRequest(book, "the flame of the lantern", "the room grows quiet"));

        result.Status.Should().Be(BookTextQuoteFindStatus.Choose);
        result.TotalMatches.Should().Be(2);
        result.Candidates.Select(candidate => candidate.Text).Should().OnlyContain(text => text == passage);
        result.Candidates.Select(candidate => candidate.QuoteRef).Should().OnlyHaveUniqueItems();
    }

    [Fact]
    public async Task The_epub_edition_supplies_a_passage_before_the_pdf_edition()
    {
        var h = CreateHarness();
        var work = new WorkModel { Title = "Twilight", NormalizedTitle = "twilight" };
        var paper = new PhysicalBookModel { Id = Guid.NewGuid(), Title = "Twilight", WorkId = work.Id };
        // The PDF's id sorts first, so only the format can put the EPUB ahead.
        var pdf = Edition(new Guid("00000000-0000-0000-0000-000000000001"), work.Id, "book.pdf");
        var epub = Edition(new Guid("00000000-0000-0000-0000-000000000002"), work.Id, "book.epub");
        await using (var db = await h.Factory.CreateDbContextAsync())
        {
            db.Works.Add(work);
            db.Books.AddRange(paper, pdf, epub);
            await db.SaveChangesAsync();
        }

        await SeedChunksAsync(h, pdf.Id, SingleCopyChunks());
        await SeedChunksAsync(h, epub.Id, SingleCopyChunks());

        var result = await h.Finder.FindAsync(new BookTextQuoteFindRequest(paper.Id, Start, End));

        result.Candidates.Should().ContainSingle().Which.SourceBookId.Should().Be(epub.Id);

        static EBookModel Edition(Guid id, Guid workId, string fileName) => new()
        {
            Id = id,
            Title = "Twilight",
            WorkId = workId,
            FileDetails = new FileInfoDetails { HasFile = true, FileName = fileName },
        };
    }

    private static IReadOnlyList<(string Text, string[] Headings)> RepeatChunks()
    {
        var chunks = new List<(string, string[])> { (IntroductionCopy, ["Introduction"]) };
        for (var i = 1; i < 8; i++)
            chunks.Add(($"Filler paragraph {i} about bread, weather and the price of salt.", [$"Part {i}"]));
        chunks.Add((ChapterCopy, ["Maxims and Arrows"]));
        chunks.Add(("A closing note on something else entirely.", ["Epilogue"]));
        return chunks;
    }

    private static IReadOnlyList<(string Text, string[] Headings)> SingleCopyChunks() =>
    [
        ("A first paragraph about bread.", ["Preface"]),
        (ChapterCopy, ["Maxims and Arrows"]),
        ("A closing note on something else entirely.", ["Epilogue"]),
    ];

    private async Task<Guid> SeedBookAsync(Harness h, string title, int? pageCount = null, Guid? workId = null)
    {
        await using var db = await h.Factory.CreateDbContextAsync();
        if (workId is null)
        {
            var work = new WorkModel { Title = title, NormalizedTitle = title.ToLowerInvariant() };
            db.Works.Add(work);
            workId = work.Id;
        }

        var book = new EBookModel
        {
            Id = Guid.NewGuid(),
            Title = title,
            Author = "Friedrich Nietzsche",
            WorkId = workId.Value,
            PageCount = pageCount,
            FileDetails = new FileInfoDetails { HasFile = true, FileName = "book.epub" },
        };
        db.Books.Add(book);
        await db.SaveChangesAsync();
        return book.Id;
    }

    private async Task<(Guid First, Guid Second)> SeedTwoEditionsAsync(Harness h)
    {
        var first = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 300);
        await using var db = await h.Factory.CreateDbContextAsync();
        var workId = (await db.Books.SingleAsync(book => book.Id == first)).WorkId;
        var second = await SeedBookAsync(h, "Twilight of the Idols", pageCount: 280, workId: workId);
        return (first, second);
    }

    private static Task SeedChunksAsync(
        Harness h, Guid bookId, IReadOnlyList<(string Text, string[] Headings)> chunks) =>
        SeedIndexAsync(h, bookId, chunks.Select((chunk, ordinal) => new BookTextIndexedChunk(
            Guid.Empty, bookId, "", "", BookTextSourceFormat.Epub, ordinal,
            chunk.Text,
            chunk.Headings,
            [new BookTextSourceSegment(
                0,
                chunk.Text.Length,
                new EpubBookTextSourceLocator(ordinal, $"ch{ordinal}.xhtml", null, 0, chunk.Text.Length))])).ToList());

    /// <summary>
    /// One long block split the way the chunker splits it: every chunk repeats
    /// the end of the one before. Each chunk's segment points at where its text
    /// sits in the block, so the repeated part maps to the same source offsets.
    /// </summary>
    private static Task SeedOverlappingChunksAsync(Harness h, Guid bookId, string source, int size, int step)
    {
        var chunks = new List<BookTextIndexedChunk>();
        for (var at = 0; at < source.Length; at += step)
        {
            var text = source.Substring(at, Math.Min(size, source.Length - at));
            chunks.Add(new BookTextIndexedChunk(
                Guid.Empty, bookId, "", "", BookTextSourceFormat.Epub, chunks.Count,
                text,
                ["The Long Chapter"],
                [new BookTextSourceSegment(0, text.Length, new EpubBookTextSourceLocator(0, "long.xhtml", null, at, at + text.Length))]));
            if (at + size >= source.Length)
                break;
        }

        return SeedIndexAsync(h, bookId, chunks);
    }

    private static async Task SeedIndexAsync(Harness h, Guid bookId, IReadOnlyList<BookTextIndexedChunk> chunks)
    {
        await h.Index.EnsureSchemaAsync();
        await h.Index.ScheduleAsync(bookId, "book.epub", BookTextSourceFormat.Epub);
        var work = await h.Index.TryClaimNextAsync(TimeSpan.FromHours(1));
        work.Should().NotBeNull();

        var revision = new BookTextSourceRevision(
            bookId,
            new string('d', 64),
            BookTextArtifactSchema.CurrentExtractorVersion,
            BookTextSourceFormat.Epub);
        var indexed = chunks.Select(chunk => chunk with
        {
            Id = BookTextIdentity.ChunkId(revision, chunk.Ordinal),
            SourceSha256 = revision.SourceSha256,
            ExtractorVersion = revision.ExtractorVersion,
        }).ToList();

        (await h.Index.ReplaceReadyAsync(revision, indexed, indexed.Sum(chunk => (long)chunk.Text.Length), work!.Attempt))
            .Should().BeTrue();
    }

    private Harness CreateHarness()
    {
        var options = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite($"Data Source={_fixture.CreateDatabasePath()}")
            .Options;
        using (var bootstrap = new NostosDbContext(options))
            bootstrap.Database.EnsureCreated();

        var factory = new ContextFactory(options);
        var library = LibraryServiceGraph.Create(
            factory,
            new BookLookupService(new NoHttpClientFactory(), NullLogger<BookLookupService>.Instance));
        var index = new SqliteBookTextIndex(factory);
        return new Harness(factory, index, new BookTextQuoteFinder(index, library));
    }

    private sealed record Harness(
        IDbContextFactory<NostosDbContext> Factory,
        SqliteBookTextIndex Index,
        BookTextQuoteFinder Finder);

    private sealed class ContextFactory(DbContextOptions<NostosDbContext> options) : IDbContextFactory<NostosDbContext>
    {
        public NostosDbContext CreateDbContext() => new(options);

        public Task<NostosDbContext> CreateDbContextAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(CreateDbContext());
    }

    private sealed class NoHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }
}
