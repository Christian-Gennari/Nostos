using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for the additive paired-phone reading-list link/unlink and
/// acquired routes: <c>PUT /mobile/v1/reading-list/{id}/link</c> and
/// <c>POST /mobile/v1/reading-list/{id}/acquired</c>.
/// </summary>
public sealed class MobileReadingListWriteEndpointTests
    : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private readonly LibraryEndpointFactory _factory;

    public MobileReadingListWriteEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Link_links_and_unlinks_a_book_and_changes_the_reading_list_etag()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Reading Link Phone"));
        var book = await CreateMobileBookAsync(mobile, "Linked Library Book", "Author One");
        var created = await mobile.PostAsJsonAsync("/mobile/v1/reading-list", new
        {
            title = "Want To Read",
            author = "Author Two",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var entry = await created.Content.ReadFromJsonAsync<JsonElement>();
        var entryId = entry.GetProperty("id").GetString()!;
        entry.TryGetProperty("book_id", out _).Should().BeFalse();

        var etagBefore = (await ReadListAsync(mobile)).ETag;

        var linked = await mobile.PutAsJsonAsync($"/mobile/v1/reading-list/{entryId}/link", new
        {
            book_id = book.ToString("D"),
        });
        linked.StatusCode.Should().Be(HttpStatusCode.OK);
        var linkedEntry = await linked.Content.ReadFromJsonAsync<JsonElement>();
        linkedEntry.GetProperty("id").GetString().Should().Be(entryId);
        linkedEntry.GetProperty("book_id").GetString().Should().Be(book.ToString("D"));
        linkedEntry.GetProperty("linked_book_id").GetString().Should().Be(book.ToString("D"));

        var etagLinked = (await ReadListAsync(mobile)).ETag;
        etagLinked.Should().NotBe(etagBefore);
        var listed = await ReadListAsync(mobile);
        listed.Body.GetProperty("entries").EnumerateArray()
            .Single(e => e.GetProperty("id").GetString() == entryId)
            .GetProperty("linked_book_id").GetString().Should().Be(book.ToString("D"));

        var unlinked = await mobile.PutAsJsonAsync($"/mobile/v1/reading-list/{entryId}/link", new
        {
            book_id = (string?)null,
        });
        unlinked.StatusCode.Should().Be(HttpStatusCode.OK);
        var unlinkedEntry = await unlinked.Content.ReadFromJsonAsync<JsonElement>();
        unlinkedEntry.TryGetProperty("book_id", out _).Should().BeFalse();
        unlinkedEntry.TryGetProperty("linked_book_id", out _).Should().BeFalse();
        (await ReadListAsync(mobile)).ETag.Should().NotBe(etagLinked);

        var unknownEntry = await mobile.PutAsJsonAsync(
            $"/mobile/v1/reading-list/{Guid.NewGuid():D}/link",
            new { book_id = book.ToString("D") });
        unknownEntry.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await unknownEntry.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var unknownBook = await mobile.PutAsJsonAsync(
            $"/mobile/v1/reading-list/{entryId}/link",
            new { book_id = Guid.NewGuid().ToString("D") });
        unknownBook.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await unknownBook.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Create_with_book_id_fills_fields_links_the_book_and_refuses_unknown_books()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Reading Create Phone"));
        var book = await CreateMobileBookAsync(mobile, "Library Book To Read", "Author One");

        var created = await mobile.PostAsJsonAsync("/mobile/v1/reading-list", new
        {
            book_id = book.ToString("D"),
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var entry = await created.Content.ReadFromJsonAsync<JsonElement>();
        entry.GetProperty("title").GetString().Should().Be("Library Book To Read");
        entry.GetProperty("author").GetString().Should().Be("Author One");
        entry.GetProperty("book_id").GetString().Should().Be(book.ToString("D"));
        entry.GetProperty("linked_book_id").GetString().Should().Be(book.ToString("D"));
        entry.GetProperty("is_next_up").GetBoolean().Should().BeFalse();

        var unknown = await mobile.PostAsJsonAsync("/mobile/v1/reading-list", new
        {
            book_id = Guid.NewGuid().ToString("D"),
        });
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await unknown.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Acquired_writes_the_reason_note_removes_the_entry_and_is_idempotent()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Reading Acquired Phone"));
        var book = await CreateMobileBookAsync(mobile, "Acquired Library Book", "Author One");
        var created = await mobile.PostAsJsonAsync("/mobile/v1/reading-list", new
        {
            title = "I Got This Book",
            author = "Author Two",
            why = "The premise sounded excellent.",
            recommended_by = "Anna",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var entryId = (await created.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString()!;
        var etagBefore = (await ReadListAsync(mobile)).ETag;

        var acquired = await mobile.PostAsJsonAsync($"/mobile/v1/reading-list/{entryId}/acquired", new
        {
            book_id = book.ToString("D"),
        });
        acquired.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await acquired.Content.ReadAsByteArrayAsync()).Should().BeEmpty();

        var after = await ReadListAsync(mobile);
        after.ETag.Should().NotBe(etagBefore);
        after.Body.GetProperty("entries").EnumerateArray()
            .Select(e => e.GetProperty("id").GetString())
            .Should().NotContain(entryId);

        var notes = await Client.GetFromJsonAsync<NoteDto[]>($"/api/books/{book:D}/notes");
        notes.Should().ContainSingle();
        notes![0].Content.Should().Contain("The premise sounded excellent.");
        notes[0].Content.Should().Contain("Anna");

        // The entry is already gone: retries and unknown entries still answer 204.
        (await mobile.PostAsJsonAsync($"/mobile/v1/reading-list/{entryId}/acquired", new
        {
            book_id = book.ToString("D"),
        })).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await mobile.PostAsJsonAsync($"/mobile/v1/reading-list/{Guid.NewGuid():D}/acquired", new
        {
            book_id = book.ToString("D"),
        })).StatusCode.Should().Be(HttpStatusCode.NoContent);

        var second = await mobile.PostAsJsonAsync("/mobile/v1/reading-list", new
        {
            title = "Still On The List",
        });
        second.StatusCode.Should().Be(HttpStatusCode.Created);
        var secondId = (await second.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString()!;

        var unknownBook = await mobile.PostAsJsonAsync($"/mobile/v1/reading-list/{secondId}/acquired", new
        {
            book_id = Guid.NewGuid().ToString("D"),
        });
        unknownBook.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await unknownBook.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var missingBook = await mobile.PostAsJsonAsync($"/mobile/v1/reading-list/{secondId}/acquired", new { });
        missingBook.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await missingBook.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("book_id");

        // The failed attempts kept the entry on the list.
        (await ReadListAsync(mobile)).Body.GetProperty("entries").EnumerateArray()
            .Select(e => e.GetProperty("id").GetString())
            .Should().Contain(secondId);
    }

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private async Task<string> PairMobileDeviceAsync(string name)
    {
        var startResp = await Client.PostAsJsonAsync("/mobile/v1/pair/start", new
        {
            device_name = name,
            device_pubkey = $"{Guid.NewGuid():N}{Guid.NewGuid():N}",
        });
        startResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await startResp.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;

        var approve = await Client.PostAsync($"/api/carrel/pairing/{code}/approve", null);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);

        var poll = await Client.GetFromJsonAsync<JsonElement>($"/mobile/v1/pair/{pairId}");
        poll.GetProperty("status").GetString().Should().Be("approved");
        return poll.GetProperty("token").GetString()!;
    }

    private async Task<Guid> CreateMobileBookAsync(HttpClient client, string title, string author)
    {
        var response = await client.PostAsJsonAsync("/mobile/v1/books", new
        {
            title,
            author,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return Guid.Parse(body.GetProperty("id").GetString()!);
    }

    private static async Task<(string ETag, JsonElement Body)> ReadListAsync(HttpClient client)
    {
        var response = await client.GetAsync("/mobile/v1/reading-list");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return (response.Headers.ETag!.ToString(), body);
    }
}
