using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using FluentAssertions;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;
using Nostos.Backend.Integrations.Mcp;
using Nostos.Backend.Services;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Mcp;

/// <summary>
/// Sending a book's file over MCP without its bytes in a tool call (issue
/// #2043): announce, send over HTTP with the one-time key, then attach.
/// </summary>
public sealed class McpBookFileSendTests : IAsyncLifetime
{
    private readonly McpEndpointFactory _factory = new();
    private HttpClient _http = null!;
    private McpClient _mcp = null!;

    public async Task InitializeAsync()
    {
        // No bearer token: the transfer must work with its own key alone.
        _http = _factory.CreateClient();
        (await _http.GetAsync("/health/live")).EnsureSuccessStatusCode();
        var authed = _factory.CreateClient();
        authed.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", McpEndpointFactory.Token);
        _mcp = await McpClient.CreateAsync(
            new HttpClientTransport(
                new HttpClientTransportOptions
                {
                    Endpoint = new Uri(authed.BaseAddress!, NostosMcp.Path),
                    TransportMode = HttpTransportMode.StreamableHttp,
                },
                authed,
                ownsHttpClient: true),
            new McpClientOptions
            {
                InitializationTimeout = TimeSpan.FromMinutes(3),
                DiscoverProbeTimeout = TimeSpan.FromMinutes(1),
            });
    }

    public async Task DisposeAsync()
    {
        await _mcp.DisposeAsync();
        _http.Dispose();
        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task A_file_is_announced_sent_and_attached_byte_for_byte_and_a_repeat_changes_nothing()
    {
        var bookId = await AddBookAsync("Sent", "ebook");
        var bytes = Epub("Sent chapter");

        var announced = await SendAsync(bookId, "sent.epub", bytes);

        announced.GetProperty("status").GetString().Should().Be("send_file");
        announced.GetProperty("receivedBytes").GetInt64().Should().Be(0);
        announced.GetProperty("command").GetString().Should().StartWith("curl ").And.NotContain("-C ");
        (await BookAsync(bookId)).HasFile.Should().BeFalse("nothing is attached before the second call");

        (await _http.SendAsync(Transfer(announced, bytes))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await BookAsync(bookId)).HasFile.Should().BeFalse("the transfer alone never attaches a file");

        var attached = await SendAsync(bookId, "sent.epub", bytes);
        attached.GetProperty("status").GetString().Should().Be("attached");
        attached.TryGetProperty("command", out _).Should().BeFalse();
        (await _http.GetByteArrayAsync($"/api/books/{bookId}/file")).Should().Equal(bytes);

        // The key ends with the file, and the same call again finds the file there.
        (await _http.SendAsync(Transfer(announced, bytes))).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await SendAsync(bookId, "sent.epub", bytes)).GetProperty("status").GetString().Should().Be("attached");
    }

    [Fact]
    public async Task A_transfer_that_was_cut_off_continues_where_it_stopped()
    {
        var bookId = await AddBookAsync("Resumed", "ebook");
        var bytes = Epub("Resumed chapter");
        await SendAsync(bookId, "resumed.epub", bytes);
        var cut = bytes.Length / 3;
        using (var staged = Staging().TryOpen(SelfHostedBookUploadOwnerProvider.OwnerKey, bookId)!)
            await staged.Stream.WriteAsync(bytes.AsMemory(0, cut));

        var rest = await SendAsync(bookId, "resumed.epub", bytes);

        rest.GetProperty("receivedBytes").GetInt64().Should().Be(cut);
        rest.GetProperty("command").GetString().Should().Contain($"-C {cut} ");
        (await _http.SendAsync(Transfer(rest, bytes, from: cut + 1))).StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await _http.SendAsync(Transfer(rest, bytes, from: cut))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await SendAsync(bookId, "resumed.epub", bytes)).GetProperty("status").GetString().Should().Be("attached");
        (await _http.GetByteArrayAsync($"/api/books/{bookId}/file")).Should().Equal(bytes);
    }

    [Fact]
    public async Task Bytes_that_are_not_the_announced_file_are_refused_and_can_be_sent_again()
    {
        var bookId = await AddBookAsync("Mismatch", "ebook");
        var bytes = Epub("Right chapter");
        var damaged = (byte[])bytes.Clone();
        damaged[damaged.Length / 2] ^= 1;
        var announced = await SendAsync(bookId, "mismatch.epub", bytes);

        (await _http.SendAsync(Transfer(announced, bytes[..^1]))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await _http.SendAsync(Transfer(announced, [.. bytes, 0]))).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var oversized = Transfer(announced, [.. bytes, 0]);
        oversized.Headers.TransferEncodingChunked = true;
        oversized.Content!.Headers.ContentLength = null;
        (await _http.SendAsync(oversized)).StatusCode.Should().Be(HttpStatusCode.BadRequest);

        (await _http.SendAsync(Transfer(announced, damaged))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await SendErrorAsync(bookId, "mismatch.epub", bytes)).Should().Contain("not the one you announced");
        (await BookAsync(bookId)).HasFile.Should().BeFalse();

        var again = await SendAsync(bookId, "mismatch.epub", bytes);
        again.GetProperty("receivedBytes").GetInt64().Should().Be(0);
        (await _http.SendAsync(Transfer(again, bytes))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await SendAsync(bookId, "mismatch.epub", bytes)).GetProperty("status").GetString().Should().Be("attached");
    }

    [Fact]
    public async Task The_address_needs_its_own_key_and_a_new_call_replaces_it()
    {
        var bookId = await AddBookAsync("Keyed", "ebook");
        var bytes = Epub("Keyed chapter");
        var first = await SendAsync(bookId, "keyed.epub", bytes);

        var noKey = Transfer(first, bytes);
        noKey.Headers.Remove(McpBookFileTransferEndpoint.KeyHeader);
        (await _http.SendAsync(noKey)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        var wrongKey = Transfer(first, bytes);
        wrongKey.Headers.Remove(McpBookFileTransferEndpoint.KeyHeader);
        wrongKey.Headers.Add(McpBookFileTransferEndpoint.KeyHeader, new string('0', 48));
        (await _http.SendAsync(wrongKey)).StatusCode.Should().Be(HttpStatusCode.NotFound);

        var second = await SendAsync(bookId, "keyed.epub", bytes);
        (await _http.SendAsync(Transfer(first, bytes))).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await _http.SendAsync(Transfer(second, bytes))).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public void A_key_stops_working_after_its_lifetime_and_never_opens_another_book()
    {
        var clock = new ManualClock();
        var tickets = new McpBookFileTickets(clock);
        var file = new McpBookFileStaging.StagedMeta("a.epub", 10, new string('a', 64));
        var (one, oneKey) = tickets.Issue("owner", Guid.NewGuid(), file);
        var (two, twoKey) = tickets.Issue("owner", Guid.NewGuid(), file);

        tickets.Find(one.Id, oneKey).Should().Be(one);
        tickets.Find(one.Id, twoKey).Should().BeNull();
        tickets.Find(two.Id, oneKey).Should().BeNull();

        clock.Now += McpBookFileTickets.Lifetime;
        tickets.Find(one.Id, oneKey).Should().BeNull();
    }

    [Fact]
    public async Task A_second_transfer_of_the_same_file_waits_for_the_first()
    {
        var bookId = await AddBookAsync("Busy", "ebook");
        var bytes = Epub("Busy chapter");
        var announced = await SendAsync(bookId, "busy.epub", bytes);

        using (Staging().TryOpen(SelfHostedBookUploadOwnerProvider.OwnerKey, bookId))
        {
            (await _http.SendAsync(Transfer(announced, bytes))).StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await SendErrorAsync(bookId, "busy.epub", bytes)).Should().Contain("still receiving");
        }

        (await _http.SendAsync(Transfer(announced, bytes))).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task An_existing_file_is_kept_without_replace_and_paper_books_and_bad_arguments_are_refused()
    {
        var bookId = await AddBookAsync("Kept", "ebook");
        var old = Epub("Old chapter");
        await _http.SendAsync(Transfer(await SendAsync(bookId, "old.epub", old), old));
        await SendAsync(bookId, "old.epub", old);
        var fresh = Epub("A new and longer chapter");

        (await SendErrorAsync(bookId, "new.epub", fresh)).Should().Contain("existing file was kept");
        await _http.SendAsync(Transfer(await SendAsync(bookId, "new.epub", fresh, replace: true), fresh));
        (await _http.GetByteArrayAsync($"/api/books/{bookId}/file")).Should().Equal(old);
        var replaced = await SendAsync(bookId, "new.epub", fresh, replace: true);
        replaced.GetProperty("replacedFile").GetBoolean().Should().BeTrue();
        (await _http.GetByteArrayAsync($"/api/books/{bookId}/file")).Should().Equal(fresh);

        var paper = await AddBookAsync("Paper", "physical");
        (await SendErrorAsync(paper, "paper.epub", old)).Should().Contain("paper book");
        (await SendErrorAsync(bookId, "book.exe", old, replace: true)).Should().Contain("file type");
        Text(await CallAsync(bookId, "a.epub", 10, "not-a-hash", true)).Should().Contain("'sha256'");
        Text(await CallAsync(bookId, "a.epub", McpBookFileStaging.MaxFileBytes + 1, new string('a', 64), true))
            .Should().Contain("'totalBytes'");
    }

    [Fact]
    public async Task A_file_that_is_not_a_book_is_refused_when_it_is_attached()
    {
        var bookId = await AddBookAsync("Not a book", "ebook");
        var bytes = new byte[2048];
        await _http.SendAsync(Transfer(await SendAsync(bookId, "fake.epub", bytes), bytes));

        await SendErrorAsync(bookId, "fake.epub", bytes);

        (await BookAsync(bookId)).HasFile.Should().BeFalse();
        Directory.Exists(Staging().UploadDirectory(SelfHostedBookUploadOwnerProvider.OwnerKey, bookId)).Should().BeFalse();
    }

    // ------------------------------------------------------------------

    /// <summary>The request the returned <c>curl</c> command makes.</summary>
    internal static HttpRequestMessage Transfer(JsonElement announced, byte[] file, int from = 0)
    {
        var match = Regex.Match(
            announced.GetProperty("command").GetString()!,
            "-H \"(?<name>[^:]+): (?<key>[0-9a-f]+)\" \"(?<url>[^\"]+)\"$");
        match.Success.Should().BeTrue();
        var request = new HttpRequestMessage(HttpMethod.Put, match.Groups["url"].Value)
        {
            Content = new ByteArrayContent(file, from, file.Length - from),
        };
        request.Headers.Add(match.Groups["name"].Value, match.Groups["key"].Value);
        if (from > 0)
            request.Content.Headers.ContentRange = new ContentRangeHeaderValue(from, file.Length - 1, file.Length);
        return request;
    }

    private async Task<Guid> AddBookAsync(string title, string type)
    {
        var result = await _mcp.CallToolAsync("add_book", new Dictionary<string, object?>
        {
            ["title"] = title,
            ["author"] = "Test Author",
            ["type"] = type,
        });
        return JsonDocument.Parse(Text(result)).RootElement.GetProperty("book").GetProperty("id").GetGuid();
    }

    private async Task<BookDto> BookAsync(Guid id) => (await _http.GetFromJsonAsync<BookDto>($"/api/books/{id}"))!;

    private Task<CallToolResult> CallAsync(Guid bookId, string fileName, long totalBytes, string sha256, bool replace) =>
        _mcp.CallToolAsync("send_book_file", new Dictionary<string, object?>
        {
            ["bookId"] = bookId,
            ["fileName"] = fileName,
            ["totalBytes"] = totalBytes,
            ["sha256"] = sha256,
            ["replace"] = replace,
        }).AsTask();

    private Task<CallToolResult> CallAsync(Guid bookId, string fileName, byte[] file, bool replace) =>
        CallAsync(bookId, fileName, file.Length, Convert.ToHexStringLower(SHA256.HashData(file)), replace);

    private async Task<JsonElement> SendAsync(Guid bookId, string fileName, byte[] file, bool replace = false)
    {
        var result = await CallAsync(bookId, fileName, file, replace);
        result.IsError.Should().NotBe(true, Text(result));
        return JsonDocument.Parse(Text(result)).RootElement.Clone();
    }

    private async Task<string> SendErrorAsync(Guid bookId, string fileName, byte[] file, bool replace = false)
    {
        var result = await CallAsync(bookId, fileName, file, replace);
        result.IsError.Should().BeTrue(Text(result));
        return Text(result);
    }

    private McpBookFileStaging Staging() => new(_factory.StagingRoot);

    private static string Text(CallToolResult result) =>
        string.Concat(result.Content.OfType<TextContentBlock>().Select(c => c.Text));

    private static byte[] Epub(string words) =>
        TestEpub.Build(
            [("chapter.xhtml", $"<h1>Chapter</h1><p>{words}</p>")],
            "<li><a href=\"chapter.xhtml\">Chapter</a></li>");

    private sealed class ManualClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2026, 12, 30, 0, 0, 0, TimeSpan.Zero);

        public override DateTimeOffset GetUtcNow() => Now;
    }
}
