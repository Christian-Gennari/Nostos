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
