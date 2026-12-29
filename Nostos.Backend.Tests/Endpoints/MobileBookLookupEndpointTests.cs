using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Tests.Support;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for <c>GET /mobile/v1/books/lookup/{isbn}</c>: the web lookup
/// metadata in snake_case, with the web's 400/404/503 classification in the
/// mobile error envelope and the mobile token requirement.
/// </summary>
public sealed class MobileBookLookupEndpointTests
    : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private const string Isbn = "9780141183848";
    private readonly LibraryEndpointFactory _factory;

    public MobileBookLookupEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Lookup_returns_the_web_metadata_in_snake_case()
    {
        var lookupFactory = Factory(request => request.RequestUri?.Host switch
        {
            "openlibrary.org" => request.RequestUri.AbsolutePath switch
            {
                "/api/books" => Json("{}"),
                "/isbn/9780141183848.json" => Json(CanonicalWithWork),
                "/works/OL110971W.json" => Json("""{"first_publish_date":"1944"}"""),
                _ => new HttpResponseMessage(HttpStatusCode.NotFound),
            },
            "www.googleapis.com" => Json("""{"items":[]}"""),
            _ => new HttpResponseMessage(HttpStatusCode.NotFound),
        });

        await using var app = WithLookupFactory(lookupFactory);
        var mobile = AuthedClient(app, SeedMobileDevice("lookup-owner"));

        var response = await mobile.GetAsync($"/mobile/v1/books/lookup/{Isbn}");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        var body = await response.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(body);
        var root = document.RootElement;
        root.GetProperty("title").GetString().Should().Be("Fictions");
        root.GetProperty("author").GetString().Should().Be("Jorge Luis Borges");
        root.GetProperty("publisher").GetString().Should().Be("Penguin");
        root.GetProperty("published_date").GetString().Should().Be("2000");
        root.GetProperty("page_count").GetInt32().Should().Be(176);
        root.GetProperty("isbn").GetString().Should().Be(Isbn);
        root.GetProperty("type").GetString().Should().BeEmpty();
        root.GetProperty("rating").GetInt32().Should().Be(0);
        root.GetProperty("is_favorite").GetBoolean().Should().BeFalse();
        root.GetProperty("first_published").GetString().Should().Be("1944");
        root.GetProperty("place_of_publication").ValueKind.Should().Be(JsonValueKind.Null);
        root.GetProperty("collection_ids").ValueKind.Should().Be(JsonValueKind.Null);

        // The web's camelCase names are gone: every field is snake_case.
        root.TryGetProperty("firstPublished", out _).Should().BeFalse();
        root.TryGetProperty("placeOfPublication", out _).Should().BeFalse();
        root.TryGetProperty("pageCount", out _).Should().BeFalse();
        root.EnumerateObject().Select(property => property.Name)
            .Should().NotContain(name => name.Any(char.IsUpper));
    }

    [Fact]
    public async Task Invalid_isbn_returns_400_without_calling_providers()
    {
        var handler = new StubHttpMessageHandler();
        var lookupFactory = new StubHttpClientFactory(handler);
        await using var app = WithLookupFactory(lookupFactory);
        var mobile = AuthedClient(app, SeedMobileDevice("lookup-invalid-owner"));

        var response = await mobile.GetAsync("/mobile/v1/books/lookup/not-an-isbn");

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var error = await response.Content.ReadFromJsonAsync<JsonElement>();
        error.GetProperty("error").GetString().Should().Contain("ISBN");
        handler.RecordedRequests.Should().BeEmpty();
    }

    [Fact]
    public async Task Working_providers_with_no_match_return_404_and_provider_failures_return_503()
    {
        var notFoundFactory = Factory(request => request.RequestUri?.Host switch
        {
            "openlibrary.org" => Json("{}"),
            "www.googleapis.com" => Json("""{"items":[]}"""),
            _ => new HttpResponseMessage(HttpStatusCode.NotFound),
        });
        await using (var app = WithLookupFactory(notFoundFactory))
        {
            var mobile = AuthedClient(app, SeedMobileDevice("lookup-notfound-owner"));
            var response = await mobile.GetAsync($"/mobile/v1/books/lookup/{Isbn}");
            response.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await response.Content.ReadFromJsonAsync<JsonElement>())
                .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        }

        var failingFactory = Factory(request => request.RequestUri?.Host switch
        {
            "openlibrary.org" => new HttpResponseMessage(HttpStatusCode.TooManyRequests),
            "www.googleapis.com" => new HttpResponseMessage(HttpStatusCode.ServiceUnavailable),
            _ => new HttpResponseMessage(HttpStatusCode.NotFound),
        });
        await using (var app = WithLookupFactory(failingFactory))
        {
            var mobile = AuthedClient(app, SeedMobileDevice("lookup-failing-owner"));
            var response = await mobile.GetAsync($"/mobile/v1/books/lookup/{Isbn}");
            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
            (await response.Content.ReadFromJsonAsync<JsonElement>())
                .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        }
    }

    [Fact]
    public async Task One_provider_can_succeed_while_the_other_fails()
    {
        var lookupFactory = Factory(request => request.RequestUri?.Host switch
        {
            "openlibrary.org" => Json(OpenLibraryMatch),
            "www.googleapis.com" => new HttpResponseMessage(HttpStatusCode.InternalServerError),
            _ => new HttpResponseMessage(HttpStatusCode.NotFound),
        });
        await using var app = WithLookupFactory(lookupFactory);
        var mobile = AuthedClient(app, SeedMobileDevice("lookup-partial-owner"));

        var response = await mobile.GetAsync($"/mobile/v1/books/lookup/{Isbn}");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("title").GetString().Should().Be("Fictions");
    }

    [Fact]
    public async Task Lookup_requires_a_mobile_token()
    {
        await using var app = WithLookupFactory(Factory(request => new HttpResponseMessage(HttpStatusCode.NotFound)));
        using var anonymous = app.CreateClient();
        (await anonymous.GetAsync($"/mobile/v1/books/lookup/{Isbn}"))
            .StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        var ruelle = AuthedClient(app, SeedRuelleDevice("lookup-ruelle-owner"));
        var forbidden = await ruelle.GetAsync($"/mobile/v1/books/lookup/{Isbn}");
        forbidden.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await forbidden.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("forbidden");
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private WebApplicationFactory<Program> WithLookupFactory(
        StubHttpClientFactory lookupFactory) =>
        _factory.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IHttpClientFactory>();
                services.AddSingleton<IHttpClientFactory>(lookupFactory);
            }));

    private static StubHttpClientFactory Factory(
        Func<HttpRequestMessage, HttpResponseMessage> responder) =>
        new(new StubHttpMessageHandler().SetFallback(responder));

    private static HttpResponseMessage Json(string json) =>
        new(HttpStatusCode.OK)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };

    private HttpClient AuthedClient(WebApplicationFactory<Program> app, string token)
    {
        var client = app.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private string SeedMobileDevice(string ownerKey) =>
        SeedDevice(ownerKey, "mobile");

    private string SeedRuelleDevice(string ownerKey) =>
        SeedDevice(ownerKey, "ruelle");

    private string SeedDevice(string ownerKey, string companion)
    {
        var token = CarrelTokens.Create();
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        db.CarrelDevices.Add(new CarrelDeviceModel
        {
            Id = Guid.NewGuid(),
            OwnerKey = ownerKey,
            Name = $"{companion} {Guid.NewGuid():N}",
            PublicKey = $"{companion}:{Guid.NewGuid():N}{Guid.NewGuid():N}",
            TokenHash = CarrelTokens.Hash(token),
            CreatedAtUtc = DateTime.UtcNow,
        });
        db.SaveChanges();
        return token;
    }

    private const string CanonicalWithWork =
        """
        {
          "title": "Fictions",
          "authors": [{ "key": "/authors/OL13640A", "name": "Jorge Luis Borges" }],
          "publishers": ["Penguin"],
          "publish_date": "2000",
          "number_of_pages": 176,
          "works": [{ "key": "/works/OL110971W" }]
        }
        """;

    private const string OpenLibraryMatch =
        """
        {
          "ISBN:9780141183848": {
            "title": "Fictions",
            "authors": [{ "name": "Jorge Luis Borges" }]
          }
        }
        """;
}
