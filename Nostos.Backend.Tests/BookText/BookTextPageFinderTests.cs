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
/// <see cref="BookTextPageFinder"/> (issue #2078): rough recognition of a
/// photographed page is enough to find it, another translation is not taken
/// for it, and the words it hands out are always the edition's own.
/// The prose is Constance Garnett's 1918 translation, in the public domain.
/// </summary>
public sealed class BookTextPageFinderTests : IClassFixture<SqliteTestFixture>
{
    internal const string Before =
        "The more conscious I was of goodness and of all that was sublime and beautiful, the more deeply I sank into my mire. "
        + "But the chief point was that all this was, as it were, not accidental in me, but as though it were bound to be so.";

    internal const string Page =
        "But these are all golden dreams. Oh, tell me, who was it first announced, who was it first proclaimed, that man only does "
        + "nasty things because he does not know his own interests; and that if he were enlightened, if his eyes were opened to his "
        + "real normal interests, man would at once cease to do nasty things, would at once become good and noble because, being "
        + "enlightened and understanding his real advantage, he would see his own advantage in the good and nothing else? "
        + "Oh, the babe! Oh, the pure, innocent child! Why, in the first place, when in all these thousands of years has there been "
        + "a time when man has acted only from his own interest?";

    internal const string After =
        "What is to be done with the millions of facts that bear witness that men, consciously, that is fully understanding their "
        + "real interests, have left them in the background and have rushed headlong on another path?";

    // What Tesseract makes of a curved page: a header, broken words, wrong letters.
    internal const string Recognised =
        "NOTES FROM UNDERGR0UND 21 VII But tnese are all go1den dreams. Oh, tell me, who was it flrst announced, who was it first "
        + "proc1aimed, that man on1y does nasty thlngs because he does not know his own interests; and tbat if he were enlightened, "
        + "if his eyes were opened to hls real normal interests, man wou1d at once cease to do nasty things, vvould at once become "
        + "good and nob1e because, being enlightened and understandlng his real advantage, he would see his own advantage in the "
        + "g00d and nothing else? Oh, the babe! 0h, the pure, innocent child! Why, in the flrst place, when in all these thousands "
        + "of years has there been a time wben man has acted on1y from his own interest?";

    // The same page in another translation's words.
    private const string OtherTranslation =
        "But these are all golden dreams. Say, who was the first to state, who was the first to assert that a person does vile "
        + "deeds solely since he is unaware of what truly profits him; and were somebody to educate him, to open his eyes to his "
        + "true and proper profit, he should immediately stop his vileness and turn kind and virtuous, for once educated and aware "
        + "of where his profit lies, he must find that profit precisely in kindness? O infant! O chaste and guileless baby! When "
        + "ever, to begin with, over so many millennia, did people behave purely out of profit?";

    private readonly SqliteTestFixture _fixture;

    public BookTextPageFinderTests(SqliteTestFixture fixture) => _fixture = fixture;

    [Fact]
    public async Task Rough_recognition_finds_the_page_and_the_quote_is_the_editions_own_text()
    {
        var h = CreateHarness();
        var (paper, ebook) = await SeedWorkAsync(h);

        var result = await h.Finder.FindAsync(paper, Recognised);

        result.Status.Should().Be(BookTextPageFindStatus.Found);
        var page = result.Page!;
        page.SourceBookId.Should().Be(ebook);
        page.Confidence.Should().BeInRange(0.3, 0.9);

        var onPage = page.Sentences.Select((sentence, i) => (sentence, i)).Where(item => item.sentence.OnPage).ToList();
        onPage[0].sentence.Text.Should().Be("But these are all golden dreams.");
        onPage[^1].sentence.Text.Should().EndWith("acted only from his own interest?");

        var quote = page.Quote(onPage[1].i, onPage[1].i)!;
        quote.Text.Should().StartWith("Oh, tell me, who was it first announced").And.EndWith("the good and nothing else?");
        Page.Should().Contain(quote.Text);
    }

    [Fact]
    public async Task Text_on_either_side_of_the_page_is_offered_and_marked()
    {
        var h = CreateHarness();
        var (paper, _) = await SeedWorkAsync(h);

        var page = (await h.Finder.FindAsync(paper, Recognised)).Page!;

        page.Sentences[0].OnPage.Should().BeFalse();
        page.Sentences.Should().ContainSingle(sentence => sentence.Text.StartsWith("What is to be done"))
            .Which.OnPage.Should().BeFalse();
    }

    [Fact]
    public async Task Another_translation_is_not_taken_for_the_page()
    {
        var h = CreateHarness();
        var (paper, _) = await SeedWorkAsync(h);

        (await h.Finder.FindAsync(paper, OtherTranslation)).Status.Should().Be(BookTextPageFindStatus.NotFound);
    }

    [Theory]
    [InlineData("")]
    [InlineData("a few words only")]
    public async Task Too_little_text_finds_nothing(string text)
    {
        var h = CreateHarness();
        var (paper, _) = await SeedWorkAsync(h);

        (await h.Finder.FindAsync(paper, text)).Status.Should().Be(BookTextPageFindStatus.NotFound);
    }

    [Fact]
    public async Task A_paper_book_alone_has_no_digital_edition()
    {
        var h = CreateHarness();
        var (paper, _) = await SeedWorkAsync(h, withEbook: false);

        (await h.Finder.FindAsync(paper, Recognised)).Status.Should().Be(BookTextPageFindStatus.NoDigitalEdition);
        (await h.Finder.FindAsync(Guid.NewGuid(), Recognised)).Status.Should().Be(BookTextPageFindStatus.BookNotFound);
    }

    [Fact]
    public async Task Sentences_out_of_range_give_no_quote()
    {
        var h = CreateHarness();
        var (paper, _) = await SeedWorkAsync(h);
        var page = (await h.Finder.FindAsync(paper, Recognised)).Page!;

        page.Quote(-1, 0).Should().BeNull();
        page.Quote(2, 1).Should().BeNull();
        page.Quote(0, page.Sentences.Count).Should().BeNull();
    }

    [Theory]
    [InlineData("He met Mr. Smith. They spoke.", 2)]
    [InlineData("\"No!\" he said. \"Never.\" She left…", 3)]
    [InlineData("One thought\n\nAnother thought", 2)]
    [InlineData("Pi is 3.14 today. Yes.", 2)]
    public void Splits_sentences(string text, int count) =>
        SentenceSplitter.Split(text).Should().HaveCount(count);

    private static async Task<(Guid Paper, Guid Ebook)> SeedWorkAsync(Harness h, bool withEbook = true)
    {
        var work = new WorkModel { Title = "Notes from Underground", NormalizedTitle = "notes from underground" };
        var paper = new PhysicalBookModel { Id = Guid.NewGuid(), Title = work.Title, WorkId = work.Id };
        var ebook = new EBookModel
        {
            Id = Guid.NewGuid(),
            Title = work.Title,
            WorkId = work.Id,
            FileDetails = new FileInfoDetails { HasFile = true, FileName = "book.epub" },
        };
        await using (var db = await h.Factory.CreateDbContextAsync())
        {
            db.Works.Add(work);
            db.Books.Add(paper);
            if (withEbook)
                db.Books.Add(ebook);
            await db.SaveChangesAsync();
        }

        if (withEbook)
            await SeedTextAsync(h.Index, ebook.Id);
        return (paper.Id, ebook.Id);
    }

    internal static async Task SeedTextAsync(IBookTextIndex index, Guid bookId)
    {
        var texts = new List<string>();
        for (var i = 0; i < 6; i++)
            texts.Add($"Filler paragraph {i} about bread, weather, advantage and the price of salt in the good city.");
        texts.InsertRange(3, [Before, Page, After]);

        await index.EnsureSchemaAsync();
        await index.ScheduleAsync(bookId, "book.epub", BookTextSourceFormat.Epub);
        var work = await index.TryClaimNextAsync(TimeSpan.FromHours(1));
        var revision = new BookTextSourceRevision(
            bookId, new string('d', 64), BookTextArtifactSchema.CurrentExtractorVersion, BookTextSourceFormat.Epub);
        var chunks = texts.Select((text, ordinal) => new BookTextIndexedChunk(
            BookTextIdentity.ChunkId(revision, ordinal), bookId, revision.SourceSha256, revision.ExtractorVersion,
            BookTextSourceFormat.Epub, ordinal, text, ["VII"],
            [new BookTextSourceSegment(0, text.Length, new EpubBookTextSourceLocator(ordinal, $"ch{ordinal}.xhtml", null, 0, text.Length))])).ToList();
        (await index.ReplaceReadyAsync(revision, chunks, chunks.Sum(chunk => (long)chunk.Text.Length), work!.Attempt)).Should().BeTrue();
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
            factory, new BookLookupService(new NoHttpClientFactory(), NullLogger<BookLookupService>.Instance));
        var index = new SqliteBookTextIndex(factory);
        return new Harness(factory, index, new BookTextPageFinder(index, library));
    }

    private sealed record Harness(
        IDbContextFactory<NostosDbContext> Factory, SqliteBookTextIndex Index, BookTextPageFinder Finder);

    private sealed class ContextFactory(DbContextOptions<NostosDbContext> options) : IDbContextFactory<NostosDbContext>
    {
        public NostosDbContext CreateDbContext() => new(options);
    }

    private sealed class NoHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }
}
