using System.Net;
using System.Text;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Services.Discover;
using Xunit;

namespace Nostos.Backend.Tests.Services.Discover;

public sealed class DiscoverCatalogTests
{
    private const string Search = """
        {"docs":[
          {"key":"/works/OL9W","title":"The Human Condition","author_name":["Someone Else"]},
          {"key":"/works/OL1W","title":"The human condition","author_name":["Hannah Arendt"],"first_publish_year":1958,
           "number_of_pages_median":368,"cover_i":1,
           "editions":{"docs":[{"key":"/books/OL2M","title":"The Human Condition","cover_i":77,"isbn":["0226025985","9780226025988"]}]}}]}
        """;

    [Fact]
    public async Task Takes_the_matching_edition_and_the_article_about_the_book()
    {
        var catalog = Catalog(url => url.Host switch
        {
            "openlibrary.org" => Search,
            _ => """
                {"query":{"pages":{
                  "1":{"index":1,"title":"Human condition","extract":"The human condition can be defined as the characteristics of human existence. No author is named here.","fullurl":"https://en.wikipedia.org/wiki/Human_condition"},
                  "2":{"index":2,"title":"The Human Condition (Arendt book)","extract":"The Human Condition (German: Vita activa) is a 1958 book by Hannah Arendt about how human activities should be understood.","fullurl":"https://en.wikipedia.org/wiki/THC"}}}}
                """,
        });

        var facts = await catalog.FindAsync("The Human Condition", "Hannah Arendt", default);

        facts!.FirstPublished.Should().Be(1958);
        facts.PageCount.Should().Be(368);
        facts.Isbn.Should().Be("9780226025988");
        facts.CoverUrl.Should().Be("https://covers.openlibrary.org/b/id/77-L.jpg", "a work's own cover can be a translation's");
        facts.DescriptionSource.Should().Be("Wikipedia");
        facts.DescriptionUrl.Should().Be("https://en.wikipedia.org/wiki/THC");
        facts.Description.Should().StartWith("The Human Condition is a 1958 book by Hannah Arendt");
    }

    [Fact]
    public async Task Falls_back_to_the_publishers_description()
    {
        var catalog = Catalog(url => url.Host != "openlibrary.org" ? "{}"
            : url.AbsolutePath == "/works/OL1W.json"
                ? """{"description":{"value":"A study of [action][1] in the modern world, and of what it means to begin something new.\n----------\nAlso contained in: Works"}}"""
                : Search);

        var facts = await catalog.FindAsync("The Human Condition", "Hannah Arendt", default);

        facts!.Description.Should().Be("A study of action in the modern world, and of what it means to begin something new.");
        facts.DescriptionSource.Should().Be("Open Library");
    }

    [Fact]
    public async Task The_books_own_page_adds_what_the_article_says_it_argues()
    {
        var catalog = Catalog(url => url switch
        {
            { Host: "openlibrary.org", AbsolutePath: "/works/OL1W.json" } => "{}",
            { Host: "openlibrary.org" } => Search,
            _ when url.Query.Contains("pageids=7", StringComparison.Ordinal) => """
                {"query":{"pages":{"7":{"extract":"The Human Condition is a 1958 book by Hannah Arendt about human activity.\n\n\n== History ==\nPrinted in Chicago.\n\n\n== Summary ==\nArendt tells labour, work and action apart.\n\n\n=== Labour ===\nLabour is never finished.\n\n\n== Reception ==\nCritics liked it."}}}}
                """,
            _ => """
                {"query":{"pages":{"7":{"pageid":7,"index":1,"title":"The Human Condition (Arendt book)","extract":"The Human Condition is a 1958 book by Hannah Arendt about human activity."}}}}
                """,
        });

        var facts = await catalog.FindAsync("The Human Condition", "Hannah Arendt", default);
        var described = await catalog.DescribeAsync(facts!, default);

        facts!.Description.Should().Be("The Human Condition is a 1958 book by Hannah Arendt about human activity.");
        described.Description.Should().Be(
            "The Human Condition is a 1958 book by Hannah Arendt about human activity.\n\nArendt tells labour, work and action apart.\n\nLabour is never finished.");
        described.DescriptionSource.Should().Be("Wikipedia");
    }

    [Theory]
    [InlineData("{}", "The Human Condition is a 1958 novel by Hannah Arendt. It is set in a small town by the sea.", "Wikipedia")]
    [InlineData("""{"description":"In a small town by the sea, two sisters open a shop that nobody asked for. A warm and funny book about the work of the hands, and about what neighbours owe to each other."}""",
        "In a small town by the sea, two sisters open a shop that nobody asked for. A warm and funny book about the work of the hands, and about what neighbours owe to each other.", "Open Library")]
    public async Task A_story_keeps_its_plot_to_itself(string work, string description, string source)
    {
        var catalog = Catalog(url => url switch
        {
            { Host: "openlibrary.org", AbsolutePath: "/works/OL1W.json" } => work,
            { Host: "openlibrary.org" } => Search,
            _ when url.Query.Contains("pageids", StringComparison.Ordinal) => throw new InvalidOperationException("a story's article is not read further"),
            _ => """
                {"query":{"pages":{"7":{"pageid":7,"index":1,"title":"The Human Condition","extract":"The Human Condition is a 1958 novel by Hannah Arendt. It is set in a small town by the sea. The younger sister eventually kills the mayor. She then leaves town."}}}}
                """,
        });

        var facts = await catalog.DescribeAsync((await catalog.FindAsync("The Human Condition", "Hannah Arendt", default))!, default);

        facts.Description.Should().Be(description);
        facts.DescriptionSource.Should().Be(source);
    }

    [Fact]
    public async Task A_translated_book_is_found_under_its_own_script()
    {
        var catalog = Catalog(url => url.Host != "openlibrary.org" ? "{}" : url.AbsolutePath == "/works/OL3W.json"
            ? """{"description":"A family saga of old Russia, in which everyone wants something else than what they have been given."}"""
            : """
                {"docs":[{"key":"/works/OL3W","title":"Анна Каренина","author_name":["Лев Толстой"],"first_publish_year":1876,
                  "editions":{"docs":[{"title":"Anna Karénin"}]}}]}
                """);

        var facts = await catalog.FindAsync("Anna Karenina", "Leo Tolstoy", default);

        facts!.Author.Should().Be("Leo Tolstoy");
        facts.FirstPublished.Should().Be(1876);
        facts.Description.Should().StartWith("A family saga of old Russia");
    }

    [Theory]
    [InlineData("Ce roman raconte une histoire que personne ne veut entendre dans une petite ville au bord de la mer.")]
    [InlineData("From [wikipedia](https://en.wikipedia.org/wiki/X): The book is about a man in a town, and in the end he leaves it.")]
    public async Task A_copied_or_foreign_blurb_is_not_used(string blurb)
    {
        var catalog = Catalog(url => url.Host != "openlibrary.org" ? "{}"
            : url.AbsolutePath == "/works/OL1W.json" ? $$"""{"description":"{{blurb}}"}""" : Search);

        (await catalog.FindAsync("The Human Condition", "Hannah Arendt", default))!.Description.Should().BeNull();
    }

    [Fact]
    public void A_storys_opening_stops_after_its_premise() =>
        DiscoverArticle.Opening(
                "It is a novel by F. Dostoevsky. It follows a poor student who plans to kill a pawnbroker. Afterwards he is wracked with guilt.\nThe novel is often called a masterpiece. It ends in Siberia.",
                isStory: true)
            .Should().Be("It is a novel by F. Dostoevsky. It follows a poor student who plans to kill a pawnbroker.\n\nThe novel is often called a masterpiece.");

    [Fact]
    public void An_article_with_a_plot_section_is_a_story() =>
        DiscoverArticle.About("A book by Someone.\n\n== Plot ==\nThey all leave.\n\n== Summary ==\nEverything is told here.", 2000)
            .Should().BeNull();

    [Fact]
    public async Task An_unreachable_catalogue_means_unknown_and_is_asked_once()
    {
        var calls = 0;
        var catalog = Catalog(_ =>
        {
            Interlocked.Increment(ref calls);
            throw new HttpRequestException("offline");
        });

        (await catalog.FindAsync("The Human Condition", "Hannah Arendt", default)).Should().BeNull();
        (await catalog.FindAsync("The human condition", "Arendt, Hannah", default)).Should().BeNull();

        calls.Should().Be(2, "one request to each catalogue, shared by both questions");
        catalog.IsUnknown("The Human Condition", "Hannah Arendt").Should().BeTrue();
        catalog.IsUnknown("Never asked", "Hannah Arendt").Should().BeFalse();
    }

    [Fact]
    public async Task An_authors_books_have_english_titles_and_no_sets()
    {
        var catalog = Catalog(_ => """
            {"docs":[
              {"title":"Анна Каренина","author_name":["Leo Tolstoy"],"readinglog_count":900,"editions":{"docs":[{"title":"Anna Karenina"}]}},
              {"title":"Tolstoy boxed set","author_name":["Leo Tolstoy"],"readinglog_count":800},
              {"title":"Hadji Murat","author_name":["Leo Tolstoy"],"readinglog_count":3},
              {"title":"Tolstoy Notes","author_name":["Someone Else"],"readinglog_count":500}]}
            """);

        catalog.PeekAuthor("Leo Tolstoy");
        await catalog.SettleAsync(TimeSpan.FromSeconds(10), default);

        catalog.PeekAuthor("Leo Tolstoy")!.Select(book => book.Title).Should().Equal("Anna Karenina");
    }

    [Fact]
    public void A_long_description_ends_at_a_sentence() =>
        DiscoverCatalog.AtSentence("One short sentence here. Another one by J. Smith follows it now.", 50)
            .Should().Be("One short sentence here.");

    private static DiscoverCatalog Catalog(Func<Uri, string> answer) =>
        new(new Factory(answer), NullLogger<DiscoverCatalog>.Instance);

    private sealed class Factory(Func<Uri, string> answer) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(new Handler(answer));
    }

    private sealed class Handler(Func<Uri, string> answer) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(answer(request.RequestUri!), Encoding.UTF8, "application/json"),
            });
    }
}
