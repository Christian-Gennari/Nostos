using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Tests.Services.Ai;
using Nostos.Backend.Tests.Support;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;
using Nostos.Shared.Dtos;
using Xunit;
using static Nostos.Backend.Endpoints.PageCaptureEndpoints;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// <c>POST /api/books/{id}/page-captures</c> (issue #2078) over the real host,
/// with a scripted model and a page finder that always finds the same page.
/// </summary>
public sealed class PageCaptureEndpointTests : IClassFixture<LibraryEndpointFactory>
{
    private const string Words = "um the bit about the babe, save that, I think he is mocking Chernyshevsky";

    private readonly LibraryEndpointFactory _factory;

    public PageCaptureEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    [Fact]
    public async Task Saves_the_editions_words_with_the_thought_and_keeps_what_was_said()
    {
        var provider = new FakeLlmProvider().CallsTool(
            "keep_passage", """{"found":true,"first":2,"last":3,"thought":"I think he is mocking Chernyshevsky."}""");
        using var host = CreateHost(provider);
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { pageText = "rough text", words = Words, page = 21, spoken = true });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var result = (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())!;
        result.Outcome.Should().Be("saved");
        var note = result.Note!;
        note.SelectedText.Should().Be("Oh, the babe! Oh, the pure, innocent child!");
        note.Content.Should().Be("I think he is mocking Chernyshevsky.");
        note.RawContent.Should().Be(Words);
        note.ProcessingMode.Should().Be("clarify");
        note.CaptureSource.Should().Be("voice");
        note.SourceAnchorKind.Should().Be("physical_page");
        note.SourceAnchorValue.Should().Be("21");

        // One call: the thought is not rewritten a second time on save.
        provider.CallCount.Should().Be(1);
        var prompt = provider.LastRequest.Messages[1].Content!;
        prompt.Should().Contain("[1, before] Before the page.").And.Contain("[2] Oh, the babe!").And.Contain(Words);
        prompt.Should().NotContain("rough text");
    }

    [Fact]
    public async Task Words_that_only_point_save_a_quote_without_a_note()
    {
        var provider = new FakeLlmProvider().CallsTool(
            "keep_passage", """{"found":true,"first":2,"last":2,"thought":""}""");
        using var host = CreateHost(provider);
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { pageText = "rough text", words = "keep the babe line" });

        var note = (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())!.Note!;
        note.Content.Should().BeEmpty();
        note.SelectedText.Should().Be("Oh, the babe!");
        note.RawContent.Should().BeNull();
    }

    [Theory]
    [InlineData("""{"found":false,"first":0,"last":0,"thought":""}""")]
    [InlineData("""{"found":true,"first":3,"last":2,"thought":"x"}""")]
    [InlineData("""{"found":true,"first":2,"last":99,"thought":"x"}""")]
    [InlineData("not json")]
    public async Task An_answer_that_points_nowhere_saves_nothing(string arguments)
    {
        using var host = CreateHost(new FakeLlmProvider().CallsTool("keep_passage", arguments));
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { pageText = "rough text", words = Words });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())
            .Should().BeEquivalentTo(new PageCaptureResponse("passage_unclear", null));
        (await client.GetFromJsonAsync<NoteSearchPageDto>($"/api/notes?bookId={book}"))!.Items.Should().BeEmpty();
    }

    [Theory]
    [InlineData(BookTextPageFindStatus.NotFound, "page_not_found")]
    [InlineData(BookTextPageFindStatus.NoDigitalEdition, "no_digital_edition")]
    [InlineData(BookTextPageFindStatus.TextNotReady, "text_not_ready")]
    public async Task A_page_that_cannot_be_placed_costs_no_ai_call(BookTextPageFindStatus status, string outcome)
    {
        var provider = new FakeLlmProvider();
        using var host = CreateHost(provider, new BookTextPageFindResult(status));
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { pageText = "rough text", words = Words });

        (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())!.Outcome.Should().Be(outcome);
        provider.CallCount.Should().Be(0);
    }

    private static readonly string Photo = Convert.ToBase64String([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]);

    [Theory]
    [InlineData(BookTextPageFindStatus.NotFound)]
    [InlineData(BookTextPageFindStatus.NoDigitalEdition)]
    [InlineData(BookTextPageFindStatus.TextNotReady)]
    public async Task With_the_photo_a_page_in_no_edition_is_read_from_it(BookTextPageFindStatus status)
    {
        var provider = new FakeLlmProvider().CallsTool(
            "keep_quote", """{"found":true,"quote":"Oh, the babe!","page":21,"thought":"Mockery."}""");
        using var host = CreateHost(provider, new BookTextPageFindResult(status));
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { pageText = "", words = Words, photo = Photo });

        var result = (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())!;
        result.Outcome.Should().Be("saved");
        result.ReadFromPhoto.Should().BeTrue();
        result.Note!.SelectedText.Should().Be("Oh, the babe!");
        result.Note.Content.Should().Be("Mockery.");
        result.Note.SourceAnchorValue.Should().Be("21");
        result.Note.AnchorVerified.Should().BeFalse();
        provider.LastRequest.Messages[1].Image.Should().Be(new LlmImage("image/jpeg", Photo));
    }

    [Fact]
    public async Task A_page_found_in_an_edition_never_sends_the_photo_on()
    {
        var provider = new FakeLlmProvider().CallsTool(
            "keep_passage", """{"found":true,"first":2,"last":2,"thought":""}""");
        using var host = CreateHost(provider);
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { pageText = "rough text", words = Words, photo = Photo });

        (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())!.ReadFromPhoto.Should().BeFalse();
        provider.LastRequest.Messages.Should().OnlyContain(message => message.Image == null);
    }

    [Fact]
    public async Task A_quote_read_from_the_photo_that_an_edition_holds_becomes_the_editions_text()
    {
        const string read = "Oh, the babe, oh the pure and innocent child";
        const string exact = "Oh, the babe! Oh, the pure and innocent child!";
        var provider = new FakeLlmProvider().CallsTool(
            "keep_quote", $$"""{"found":true,"quote":"{{read}}","page":0,"thought":""}""");
        using var host = CreateHost(
            provider, new BookTextPageFindResult(BookTextPageFindStatus.NotFound), new FixedQuote(exact));
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { words = Words, photo = Photo });

        var result = (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())!;
        result.ReadFromPhoto.Should().BeFalse();
        result.Note!.SelectedText.Should().Be(exact);
    }

    [Theory]
    [InlineData("""{"found":false,"quote":"","page":0,"thought":""}""")]
    [InlineData("""{"found":true,"quote":" ","page":0,"thought":"x"}""")]
    public async Task A_photo_that_shows_no_such_passage_saves_nothing(string arguments)
    {
        using var host = CreateHost(
            new FakeLlmProvider().CallsTool("keep_quote", arguments),
            new BookTextPageFindResult(BookTextPageFindStatus.NoDigitalEdition));
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        var response = await PostAsync(client, book, new { words = Words, photo = Photo });

        (await response.Content.ReadFromJsonAsync<PageCaptureResponse>())!.Outcome.Should().Be("passage_unclear");
    }

    [Fact]
    public async Task Only_a_jpeg_is_a_photo()
    {
        using var host = CreateHost(new FakeLlmProvider());
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        foreach (var photo in new[] { "", "not base64!", Convert.ToBase64String("<svg/>"u8) })
        {
            (await PostAsync(client, book, new { pageText = "x", words = Words, photo }))
                .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }
    }

    [Fact]
    public async Task The_same_key_saves_one_note()
    {
        const string answer = """{"found":true,"first":2,"last":2,"thought":"Mockery."}""";
        using var host = CreateHost(new FakeLlmProvider().CallsTool("keep_passage", answer).CallsTool("keep_passage", answer));
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);
        var body = new { pageText = "rough text", words = Words, clientId = "web", idempotencyKey = Guid.NewGuid().ToString("N") };

        var first = (await (await PostAsync(client, book, body)).Content.ReadFromJsonAsync<PageCaptureResponse>())!;
        var second = (await (await PostAsync(client, book, body)).Content.ReadFromJsonAsync<PageCaptureResponse>())!;

        second.Note!.Id.Should().Be(first.Note!.Id);
        (await client.GetFromJsonAsync<NoteSearchPageDto>($"/api/notes?bookId={book}"))!.Items.Should().ContainSingle();
    }

    [Fact]
    public async Task Failures_are_typed()
    {
        var provider = new FakeLlmProvider { Failure = LlmException.ProviderFailure("secret detail") };
        using var host = CreateHost(provider);
        using var client = host.CreateClient();
        var book = await CreateBookAsync(client);

        (await PostAsync(client, book, new { pageText = "", words = Words })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PostAsync(client, book, new { pageText = "x", words = " " })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PostAsync(client, book, new { pageText = "x", words = Words, clientId = "only-one" }))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var failed = await PostAsync(client, book, new { pageText = "x", words = Words });
        failed.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await failed.Content.ReadAsStringAsync()).Should().Contain("assistant_provider_error").And.NotContain("secret detail");
    }

    [Fact]
    public async Task Without_ai_the_route_says_so()
    {
        using var client = _factory.CreateClient();
        var book = await CreateBookAsync(client);

        (await PostAsync(client, book, new { pageText = "x", words = Words }))
            .StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    private static Task<HttpResponseMessage> PostAsync(HttpClient client, Guid book, object body) =>
        client.PostAsJsonAsync($"/api/books/{book}/page-captures", body);

    private static async Task<Guid> CreateBookAsync(HttpClient client)
    {
        var response = await client.PostAsJsonAsync(
            "/api/books", new { type = "physical", title = $"Capture {Guid.NewGuid():N}", author = "An Author" });
        return (await response.Content.ReadFromJsonAsync<BookDto>())!.Id;
    }

    private WebApplicationFactory<Program> CreateHost(
        FakeLlmProvider provider,
        BookTextPageFindResult? found = null,
        IBookTextQuoteFinder? quotes = null) =>
        _factory.WithWebHostBuilder(builder =>
        {
            builder.UseSetting("Assistant:Enabled", "true");
            builder.UseSetting("Assistant:BaseUrl", "http://assistant.invalid/v1");
            builder.UseSetting("Assistant:Model", "test-llm-model");
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<ILlmProvider>();
                services.AddSingleton<ILlmProvider>(provider);
                services.RemoveAll<IBookTextPageFinder>();
                services.AddSingleton<IBookTextPageFinder>(new FixedPage(found ?? Found()));
                if (quotes is not null)
                    services.Replace(ServiceDescriptor.Singleton(quotes));
            });
        });

    private static BookTextPageFindResult Found()
    {
        const string text = "Before the page. Oh, the babe! Oh, the pure, innocent child!";
        var chunk = new BookTextIndexedChunk(
            Guid.NewGuid(), Guid.NewGuid(), new string('a', 64), "v", BookTextSourceFormat.Epub, 0, text, [], []);
        return new(BookTextPageFindStatus.Found, new BookTextPage(
            chunk.BookId, 0.8, QuoteWindow.Join([chunk]), [chunk], SentenceSplitter.Split(text), 17, text.Length));
    }

    private sealed class FixedPage(BookTextPageFindResult result) : IBookTextPageFinder
    {
        public Task<BookTextPageFindResult> FindAsync(Guid bookId, string recognisedText, CancellationToken ct = default) =>
            Task.FromResult(result);
    }

    private sealed class FixedQuote(string text) : IBookTextQuoteFinder
    {
        public Task<BookTextQuoteFindResult> FindAsync(BookTextQuoteFindRequest request, CancellationToken ct = default) =>
            Task.FromResult(new BookTextQuoteFindResult(
                BookTextQuoteFindStatus.Found,
                [new BookTextQuoteCandidate(1, "ref", request.BookId, "Title", "epub", text, 9, null, 10)],
                1));

        public Task<BookTextResolvedQuote?> ResolveAsync(string quoteRef, CancellationToken ct = default) =>
            Task.FromResult<BookTextResolvedQuote?>(new BookTextResolvedQuote(Guid.NewGuid(), text));
    }
}
