using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Proves every new <c>/mobile/v1</c> write route runs its services inside
/// <see cref="Nostos.Backend.Services.Mobile.IMobileOwnerScopeRunner"/> with
/// the device token's own owner key, for two different owners.
/// </summary>
public sealed class MobileWriteOwnerScopeTests
    : IClassFixture<RecordingMobileOwnerScopeFactory>, IAsyncLifetime
{
    private readonly RecordingMobileOwnerScopeFactory _factory;

    public MobileWriteOwnerScopeTests(RecordingMobileOwnerScopeFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public async Task InitializeAsync()
    {
        await _factory.ResetStateAsync();
        _factory.Runner.Clear();
    }

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Every_new_write_route_runs_with_the_device_tokens_owner_key()
    {
        var ownerA = $"owner-a-{Guid.NewGuid():N}";
        var ownerB = $"owner-b-{Guid.NewGuid():N}";
        var clientA = AuthedClient(SeedMobileDevice("Owner A Phone", ownerA));
        var clientB = AuthedClient(SeedMobileDevice("Owner B Phone", ownerB));

        var book = await CreateBookAsync("Owner Scope Book", "Author");
        var target = await CreateBookAsync("Owner Scope Target", "Author");

        async Task SendAllAsync(HttpClient client)
        {
            foreach (var request in Requests(book.Id, target.Id))
            {
                using var response = await request(client);
                response.StatusCode.Should().NotBe(HttpStatusCode.Unauthorized);
                response.StatusCode.Should().NotBe(HttpStatusCode.Forbidden);
            }
        }

        await SendAllAsync(clientA);
        _factory.Runner.OwnerKeys.Should().HaveCount(21);
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerA);

        _factory.Runner.Clear();
        await SendAllAsync(clientB);
        _factory.Runner.OwnerKeys.Should().HaveCount(21);
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerB);
    }

    private static IEnumerable<Func<HttpClient, Task<HttpResponseMessage>>> Requests(
        Guid bookId,
        Guid targetBookId)
    {
        var missing = Guid.NewGuid().ToString("D");
        yield return client => client.PatchAsJsonAsync($"/mobile/v1/books/{bookId:D}", new { });
        yield return client => client.DeleteAsync($"/mobile/v1/books/{missing}");
        yield return client => PutCoverAsync(client, bookId);
        yield return client => client.DeleteAsync($"/mobile/v1/books/{bookId:D}/cover");
        yield return client => client.PostAsJsonAsync("/mobile/v1/collections", new
        {
            name = $"Owner Scope Shelf {Guid.NewGuid():N}",
        });
        yield return client => client.PutAsJsonAsync($"/mobile/v1/collections/{missing}", new
        {
            name = "Missing",
            parent_id = (string?)null,
        });
        yield return client => client.DeleteAsync($"/mobile/v1/collections/{missing}");
        yield return client => client.PostAsJsonAsync($"/mobile/v1/books/{missing}/work/link", new
        {
            target_book_id = bookId.ToString("D"),
        });
        yield return client => client.PostAsync($"/mobile/v1/books/{missing}/work/unlink", null);
        yield return client => client.GetAsync($"/mobile/v1/books/{bookId:D}/work/suggestions");
        yield return client => client.PutAsJsonAsync($"/mobile/v1/reading-list/{missing}/link", new
        {
            book_id = (string?)null,
        });
        yield return client => client.PostAsJsonAsync($"/mobile/v1/reading-list/{missing}/acquired", new
        {
            book_id = bookId.ToString("D"),
        });
        yield return client => client.PutAsJsonAsync($"/mobile/v1/topics/{missing}", new
        {
            name = "Valid Topic Name",
        });
        yield return client => client.PostAsJsonAsync($"/mobile/v1/topics/{missing}/merge", new
        {
            target_id = targetBookId.ToString("D"),
        });
        yield return client => client.PutAsJsonAsync($"/mobile/v1/topics/{missing}/description", new
        {
            description = "Words",
        });
        yield return client => client.PutAsJsonAsync("/mobile/v1/topics/kind", new
        {
            topic_ids = new[] { missing },
            kind_id = (string?)null,
        });
        yield return client => client.DeleteAsync($"/mobile/v1/topics/{missing}");
        yield return client => client.PostAsJsonAsync("/mobile/v1/topic-kinds", new
        {
            name = $"OwnerKind {Guid.NewGuid():N}",
            color_key = "kind-8",
        });
        yield return client => client.PutAsJsonAsync($"/mobile/v1/topic-kinds/{missing}", new
        {
            name = "Missing",
        });
        yield return client => client.PutAsJsonAsync("/mobile/v1/topic-kinds/order", new
        {
            ids = Array.Empty<string>(),
        });
        yield return client => client.DeleteAsync($"/mobile/v1/topic-kinds/{missing}");
    }

    private static async Task<HttpResponseMessage> PutCoverAsync(HttpClient client, Guid bookId)
    {
        var png = TestImages.Create(".png", 20, 20);
        using var request = new HttpRequestMessage(
            HttpMethod.Put,
            $"/mobile/v1/books/{bookId:D}/cover");
        request.Content = new ByteArrayContent(png);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        return await client.SendAsync(request);
    }

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private string SeedMobileDevice(string name, string ownerKey)
    {
        var token = CarrelTokens.Create();
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        db.CarrelDevices.Add(new CarrelDeviceModel
        {
            Id = Guid.NewGuid(),
            OwnerKey = ownerKey,
            Name = name,
            PublicKey = $"mobile:{Guid.NewGuid():N}{Guid.NewGuid():N}",
            TokenHash = CarrelTokens.Hash(token),
            CreatedAtUtc = DateTime.UtcNow,
        });
        db.SaveChanges();
        return token;
    }

    private async Task<BookDto> CreateBookAsync(string title, string author)
    {
        var response = await Client.PostAsJsonAsync("/api/books", new
        {
            type = "ebook",
            title,
            author,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await response.Content.ReadFromJsonAsync<BookDto>())!;
    }
}
