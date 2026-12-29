using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Tests.Support;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Proves every part-2 <c>/mobile/v1</c> route (read aloud, read along,
/// Writing Studio and ISBN lookup) runs inside
/// <see cref="Nostos.Backend.Services.Mobile.IMobileOwnerScopeRunner"/> with
/// the device token's own owner key, for two different owners, following the
/// write-route pattern of <see cref="MobileWriteOwnerScopeTests"/>.
/// </summary>
public sealed class MobileReadAloudReadAlongWritingsScopeTests
    : IClassFixture<RecordingMobileOwnerScopeFactory>, IAsyncLifetime
{
    private readonly RecordingMobileOwnerScopeFactory _factory;

    public MobileReadAloudReadAlongWritingsScopeTests(RecordingMobileOwnerScopeFactory factory) =>
        _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public async Task InitializeAsync()
    {
        await _factory.ResetStateAsync();
        _factory.Runner.Clear();
    }

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Every_new_route_runs_with_the_device_tokens_owner_key()
    {
        var ownerA = $"owner-a-{Guid.NewGuid():N}";
        var ownerB = $"owner-b-{Guid.NewGuid():N}";
        var clientA = AuthedClient(SeedMobileDevice("Owner A Phone", ownerA));
        var clientB = AuthedClient(SeedMobileDevice("Owner B Phone", ownerB));

        var missing = Guid.NewGuid().ToString("D");

        async Task SendAllAsync(HttpClient client)
        {
            foreach (var request in Requests(missing))
            {
                using var response = await request(client);
                response.StatusCode.Should().NotBe(HttpStatusCode.Unauthorized);
                response.StatusCode.Should().NotBe(HttpStatusCode.Forbidden);
            }
        }

        await SendAllAsync(clientA);
        _factory.Runner.OwnerKeys.Should().HaveCount(16);
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerA);

        _factory.Runner.Clear();
        await SendAllAsync(clientB);
        _factory.Runner.OwnerKeys.Should().HaveCount(16);
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerB);
    }

    private static IEnumerable<Func<HttpClient, Task<HttpResponseMessage>>> Requests(string missing)
    {
        // read aloud
        yield return client => client.GetAsync("/mobile/v1/read-aloud/status?language=en");
        yield return client => client.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new
        {
            text = "Owner scope sentence.",
            language = "en",
        });

        // read along
        yield return client => client.GetAsync($"/mobile/v1/books/{missing}/sync/{missing}/status");
        yield return client => client.PostAsJsonAsync(
            $"/mobile/v1/books/{missing}/sync/{missing}/prepare",
            new { });
        yield return client => client.GetAsync($"/mobile/v1/books/{missing}/sync/{missing}/map");
        yield return client => client.DeleteAsync($"/mobile/v1/books/{missing}/sync/{missing}");

        // writings
        yield return client => client.GetAsync("/mobile/v1/writings");
        yield return client => client.GetAsync($"/mobile/v1/writings/{missing}");
        yield return client => client.PostAsJsonAsync("/mobile/v1/writings", new
        {
            name = $"Owner Scope Document {Guid.NewGuid():N}",
            type = "Document",
        });
        yield return client => client.PutAsJsonAsync($"/mobile/v1/writings/{missing}", new
        {
            name = "Missing",
        });
        yield return client => client.PutAsJsonAsync($"/mobile/v1/writings/{missing}/move", new
        {
            parent_id = (string?)null,
        });
        yield return client => client.DeleteAsync($"/mobile/v1/writings/{missing}");
        yield return client => client.GetAsync($"/mobile/v1/writings/{missing}/notes");
        yield return client => client.PostAsJsonAsync($"/mobile/v1/writings/{missing}/notes", new
        {
            note_id = missing,
        });
        yield return client => client.DeleteAsync($"/mobile/v1/writings/{missing}/notes/{missing}");

        // isbn lookup (invalid is refused before any provider call, inside the scope)
        yield return client => client.GetAsync("/mobile/v1/books/lookup/not-an-isbn");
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
}
