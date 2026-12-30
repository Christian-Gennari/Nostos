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
using Nostos.Backend.Providers;
using Nostos.Backend.Providers.Acquisition;
using Nostos.Backend.Providers.Contracts;
using Nostos.Backend.Providers.Discovery;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Tests.Support;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for the additive <c>/mobile/v1/discover</c> surface: snake_case
/// payloads, mobile cover URL rewriting, preferences, dismiss, reset and the
/// cover proxy, with the mobile token requirement on every route.
/// </summary>
public sealed class MobileDiscoverEndpointTests
    : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private readonly LibraryEndpointFactory _factory;
    private readonly FakeBookTextIndex _index = new();
    private readonly FakeDiscoverCatalog _catalog = new();

    public MobileDiscoverEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Capabilities_includes_discover()
    {
        await using var app = CreateApp();
        var mobile = AuthedClient(app, SeedMobileDevice("discover-caps-owner", "mobile"));

        var response = await mobile.GetAsync("/mobile/v1/capabilities");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var features = (await response.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("features").EnumerateArray()
            .Select(feature => feature.GetString())
            .ToList();
        features.Should().Contain("discover");
        features.Should().ContainInConsecutiveOrder("isbn_lookup", "discover");
    }

    [Fact]
    public async Task Discover_routes_require_a_mobile_token_and_reject_ruelle_tokens()
    {
        await using var app = CreateApp();
        using var anonymous = app.CreateClient();
        var ruelle = AuthedClient(app, SeedMobileDevice("discover-ruelle-owner", "ruelle"));

        foreach (var send in Requests())
        {
            using var anonymousResponse = await send(anonymous);
            anonymousResponse.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

            using var ruelleResponse = await send(ruelle);
            ruelleResponse.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await ruelleResponse.Content.ReadFromJsonAsync<JsonElement>())
                .GetProperty("error").GetString().Should().Be("forbidden");
        }
    }

    [Fact]
    public async Task Get_and_book_return_snake_case_json_with_mobile_cover_urls()
    {
        await SeedCitationsAsync();
        await using var app = CreateApp();
        var mobile = AuthedClient(app, SeedMobileDevice("discover-get-owner", "mobile"));

        var response = await mobile.GetAsync("/mobile/v1/discover?seed=0");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        var body = await response.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(body);
        var root = document.RootElement;
        AssertAllPropertyNamesAreSnakeCase(root);
        const string cover = "/mobile/v1/discover/cover?title=The%20Human%20Condition&author=Hannah%20Arendt";
        root.GetProperty("spotlight").GetProperty("cover_url").GetString().Should().Be(cover);
        root.GetProperty("progress").GetProperty("books_total").GetInt32().Should().Be(1);
        root.GetProperty("sections")[0].GetProperty("picks")[0].GetProperty("title").GetString().Should().Be("After Virtue");
        root.GetProperty("table")[0].GetProperty("title").GetString().Should().Be("After Virtue");
        body.Should().NotContain("/api/");

        var book = await mobile.GetFromJsonAsync<JsonElement>(
            "/mobile/v1/discover/book?title=The%20Human%20Condition&author=Hannah%20Arendt");
        AssertAllPropertyNamesAreSnakeCase(book);
        book.GetProperty("book").GetProperty("cover_url").GetString().Should().Be(cover);
        book.GetProperty("passages")[0].GetProperty("is_reference").GetBoolean().Should().BeTrue();
        (await mobile.GetAsync("/mobile/v1/discover/book?title=Only")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/discover/copies?title=Emma&author=Jane%20Austen"))
            .GetProperty("copies").GetArrayLength().Should().Be(0);
    }

    private async Task SeedCitationsAsync()
    {
        var source = await SeedBookAsync("Sources of the Self", "Charles Taylor", coverFileName: null);
        const string arendt = "Hannah Arendt, The Human Condition (Chicago: University of Chicago Press, 1958), p. 7. ";
        _index.Add(source, arendt);
        _index.Add(source, arendt + "Alasdair MacIntyre, After Virtue (London: Duckworth, 1981), p. 12.");
        _catalog.Add("The Human Condition", "Hannah Arendt", cover: "https://covers.openlibrary.org/b/id/1-L.jpg");
    }

    [Fact]
    public async Task Preferences_update_persists_to_subsequent_get()
    {
        var hiddenId = await SeedCollectionAsync("Hidden");
        await using var app = CreateApp();
        var mobile = AuthedClient(app, SeedMobileDevice("discover-prefs-owner", "mobile"));

        var payload = $$"""
            {
              "use_library": false,
              "use_notes": false,
              "include_shelves": false,
              "instant_only": true,
              "include_audio": false,
              "excluded_collection_ids": ["{{hiddenId:D}}"]
            }
            """;
        var update = await mobile.PutAsync(
            "/mobile/v1/discover/preferences",
            JsonBody(payload));

        update.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var updateDocument = JsonDocument.Parse(await update.Content.ReadAsStringAsync()))
        {
            var root = updateDocument.RootElement;
            AssertAllPropertyNamesAreSnakeCase(root);
            AssertPreferences(root, hiddenId);
        }

        var get = await mobile.GetAsync("/mobile/v1/discover?seed=0");
        get.StatusCode.Should().Be(HttpStatusCode.OK);
        using var getDocument = JsonDocument.Parse(await get.Content.ReadAsStringAsync());
        var responseRoot = getDocument.RootElement;
        AssertAllPropertyNamesAreSnakeCase(responseRoot);
        AssertPreferences(responseRoot.GetProperty("preferences"), hiddenId);
    }

    [Fact]
    public async Task Dismiss_rejects_blank_key_and_hides_the_pick()
    {
        await SeedCitationsAsync();
        await using var app = CreateApp();
        var mobile = AuthedClient(app, SeedMobileDevice("discover-dismiss-owner", "mobile"));

        var before = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/discover?seed=0");
        var dismissedKey = before.GetProperty("spotlight").GetProperty("key").GetString();
        dismissedKey.Should().NotBeNullOrWhiteSpace();

        var blank = await mobile.PostAsync(
            "/mobile/v1/discover/dismiss",
            JsonBody("""{"key":"   "}"""));
        blank.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await blank.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("key is required");

        var missing = await mobile.PostAsync(
            "/mobile/v1/discover/dismiss",
            JsonBody("{}"));
        missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var dismiss = await mobile.PostAsync(
            "/mobile/v1/discover/dismiss",
            JsonBody(JsonSerializer.Serialize(new { key = dismissedKey })));
        dismiss.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await dismiss.Content.ReadAsByteArrayAsync()).Should().BeEmpty();

        var after = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/discover?seed=0");
        var picks = new List<JsonElement>();
        if (after.GetProperty("spotlight").ValueKind == JsonValueKind.Object)
            picks.Add(after.GetProperty("spotlight"));
        picks.AddRange(after.GetProperty("table").EnumerateArray());
        picks.Select(pick => pick.GetProperty("key").GetString())
            .Should().NotContain(dismissedKey);
        after.GetProperty("preferences").GetProperty("dismissed_count")
            .GetInt32().Should().Be(1);

        (await mobile.PostAsync(
            "/mobile/v1/discover/restore",
            JsonBody(JsonSerializer.Serialize(new { key = dismissedKey }))))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/discover?seed=0"))
            .GetProperty("spotlight").GetProperty("key").GetString().Should().Be(dismissedKey);
    }

    [Fact]
    public async Task Reset_restores_defaults_and_clears_dismissed_count()
    {
        await SeedCitationsAsync();
        await using var app = CreateApp();
        var mobile = AuthedClient(app, SeedMobileDevice("discover-reset-owner", "mobile"));

        var initial = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/discover?seed=0");
        var dismissedKey = initial.GetProperty("spotlight").GetProperty("key").GetString()!;

        var update = await mobile.PutAsync(
            "/mobile/v1/discover/preferences",
            JsonBody("""{"use_library":false,"instant_only":true}"""));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var dismiss = await mobile.PostAsync(
            "/mobile/v1/discover/dismiss",
            JsonBody(JsonSerializer.Serialize(new { key = dismissedKey })));
        dismiss.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var reset = await mobile.PostAsync("/mobile/v1/discover/reset", null);

        reset.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var resetDocument = JsonDocument.Parse(await reset.Content.ReadAsStringAsync()))
        {
            var prefs = resetDocument.RootElement;
            AssertAllPropertyNamesAreSnakeCase(prefs);
            prefs.GetProperty("use_library").GetBoolean().Should().BeTrue();
            prefs.GetProperty("use_notes").GetBoolean().Should().BeTrue();
            prefs.GetProperty("include_shelves").GetBoolean().Should().BeTrue();
            prefs.GetProperty("instant_only").GetBoolean().Should().BeFalse();
            prefs.GetProperty("include_audio").GetBoolean().Should().BeTrue();
            prefs.GetProperty("excluded_collection_ids").GetArrayLength().Should().Be(0);
            prefs.GetProperty("dismissed_count").GetInt32().Should().Be(0);
        }

        var after = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/discover?seed=0");
        var persisted = after.GetProperty("preferences");
        persisted.GetProperty("use_library").GetBoolean().Should().BeTrue();
        persisted.GetProperty("use_notes").GetBoolean().Should().BeTrue();
        persisted.GetProperty("include_shelves").GetBoolean().Should().BeTrue();
        persisted.GetProperty("instant_only").GetBoolean().Should().BeFalse();
        persisted.GetProperty("include_audio").GetBoolean().Should().BeTrue();
        persisted.GetProperty("excluded_collection_ids").GetArrayLength().Should().Be(0);
        persisted.GetProperty("dismissed_count").GetInt32().Should().Be(0);
        after.GetProperty("spotlight").GetProperty("key").GetString()
            .Should().Be(dismissedKey);
    }

    [Fact]
    public async Task A_free_copy_is_queued_for_import_only_from_an_enabled_provider()
    {
        var jobs = new RecordingJobManager();
        var stub = new StubProvider("stub", "Stub Source", ProviderCapabilities.EbookAcquisition, []);
        await using var app = CreateApp([stub], services =>
        {
            services.RemoveAll<IAcquisitionJobManager>();
            services.AddSingleton<IAcquisitionJobManager>(jobs);
        });
        var mobile = AuthedClient(app, SeedMobileDevice("discover-import-owner", "mobile"));
        async Task<HttpStatusCode> Import(string body) =>
            (await mobile.PostAsync("/mobile/v1/discover/copies/import", JsonBody(body))).StatusCode;

        (await Import("""{"provider_id":"stub"}""")).Should().Be(HttpStatusCode.BadRequest);
        (await Import("""{"provider_id":"unknown","external_id":"42"}""")).Should().Be(HttpStatusCode.NotFound);
        jobs.Started.Should().BeEmpty();

        (await Import("""{"provider_id":"stub","external_id":"42"}""")).Should().Be(HttpStatusCode.Accepted);
        jobs.Started.Should().ContainSingle().Which.ExternalId.Should().Be("42");

        jobs.Full = true;
        (await Import("""{"provider_id":"stub","external_id":"43"}""")).Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    private sealed class RecordingJobManager : IAcquisitionJobManager
    {
        public List<AcquisitionRequest> Started { get; } = [];
        public bool Full { get; set; }

        public AcquisitionJobStatus Start(AcquisitionRequest request)
        {
            if (Full)
                throw new InvalidOperationException("full");
            Started.Add(request);
            return new AcquisitionJobStatus(
                "job", AcquisitionJobState.Queued, "queued", 0, null, request.ProviderId, request.ExternalId,
                null, null, null, null, DateTime.UtcNow, DateTime.UtcNow);
        }

        public AcquisitionJobStatus? Get(string jobId) => null;
        public IReadOnlyList<AcquisitionJobStatus> List() => [];
        public IReadOnlyList<AcquisitionJobStatus> ListActive() => [];
        public bool Cancel(string jobId) => false;
    }

    [Fact]
    public async Task Cover_proxy_returns_404_for_unknown_or_disabled_providers_and_bytes_when_found()
    {
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.ProviderPreferences.Add(new ProviderPreferenceModel
            {
                ProviderId = "off",
                Enabled = false,
                UpdatedAtUtc = DateTime.UtcNow,
            });
            await db.SaveChangesAsync();
        }

        var coverUri = new Uri("https://covers.example.com/42.png");
        var covers = new StubCoverLookup((providerId, externalId) => providerId switch
        {
            "stub" when externalId == "42" => new ProviderCover(coverUri, "image/png", ".png"),
            "stub" when externalId == "fallback" =>
                new ProviderCover(coverUri, "application/octet-stream", ".bin"),
            _ => null,
        });
        var downloader = new FakeProviderContentDownloader
        {
            DefaultCoverPayload = [1, 2, 3],
        };
        var stub = new StubProvider("stub", "Stub Source", ProviderCapabilities.EbookAcquisition, []);
        var off = new StubProvider("off", "Off Source", ProviderCapabilities.EbookAcquisition, []);

        await using var app = CreateApp([stub, off], services =>
        {
            services.RemoveAll<IProviderCoverLookup>();
            services.AddSingleton<IProviderCoverLookup>(covers);
            services.RemoveAll<IProviderContentDownloader>();
            services.AddSingleton<IProviderContentDownloader>(downloader);
        });
        var mobile = AuthedClient(app, SeedMobileDevice("discover-cover-owner", "mobile"));

        (await mobile.GetAsync("/mobile/v1/discover/providers/unknown/items/42/cover"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await mobile.GetAsync("/mobile/v1/discover/providers/off/items/42/cover"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await mobile.GetAsync("/mobile/v1/discover/providers/stub/items/missing/cover"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        covers.Calls.Should().HaveCount(1, "disabled and unknown providers never reach the lookup");

        var response = await mobile.GetAsync("/mobile/v1/discover/providers/stub/items/42/cover");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType?.MediaType.Should().Be("image/png");
        (await response.Content.ReadAsByteArrayAsync()).Should().Equal(1, 2, 3);
        covers.Calls.Last().Should().Be(("stub", "42"));
        downloader.RequestedUrls.Should().ContainSingle().Which.Should().Be(coverUri);

        var fallback = await mobile.GetAsync(
            "/mobile/v1/discover/providers/stub/items/fallback/cover");
        fallback.StatusCode.Should().Be(HttpStatusCode.OK);
        fallback.Content.Headers.ContentType?.MediaType.Should().Be("image/jpeg");
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private WebApplicationFactory<Program> CreateApp(
        IContentProvider[]? providers = null,
        Action<IServiceCollection>? configureServices = null) =>
        _factory.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IContentProvider>();
                services.RemoveAll<IProviderRegistry>();
                foreach (var provider in providers ?? [])
                    services.AddSingleton<IContentProvider>(provider);
                services.AddSingleton<IProviderRegistry, ProviderRegistry>();
                services.AddDiscoverFakes(_index, _catalog);
                configureServices?.Invoke(services);
            }));

    private static IEnumerable<Func<HttpClient, Task<HttpResponseMessage>>> Requests()
    {
        yield return client => client.GetAsync("/mobile/v1/discover?seed=0");
        yield return client => client.GetAsync("/mobile/v1/discover/book?title=Emma&author=Austen");
        yield return client => client.GetAsync("/mobile/v1/discover/copies?title=Emma&author=Austen");
        yield return client => client.GetAsync("/mobile/v1/discover/cover?title=Emma&author=Austen");
        yield return client => client.PostAsync(
            "/mobile/v1/discover/restore",
            JsonBody("""{"key":"book:austen|emma"}"""));
        yield return client => client.PutAsync(
            "/mobile/v1/discover/preferences",
            JsonBody("""{"use_library":false}"""));
        yield return client => client.PostAsync(
            "/mobile/v1/discover/dismiss",
            JsonBody("""{"key":"book:austen|emma"}"""));
        yield return client => client.PostAsync("/mobile/v1/discover/reset", null);
        yield return client => client.GetAsync(
            "/mobile/v1/discover/providers/unknown/items/missing/cover");
    }

    private static void AssertPreferences(JsonElement preferences, Guid excludedCollectionId)
    {
        preferences.GetProperty("use_library").GetBoolean().Should().BeFalse();
        preferences.GetProperty("use_notes").GetBoolean().Should().BeFalse();
        preferences.GetProperty("include_shelves").GetBoolean().Should().BeFalse();
        preferences.GetProperty("instant_only").GetBoolean().Should().BeTrue();
        preferences.GetProperty("include_audio").GetBoolean().Should().BeFalse();
        preferences.GetProperty("excluded_collection_ids").EnumerateArray()
            .Select(id => id.GetString()).Should().Equal(excludedCollectionId.ToString("D"));
        preferences.GetProperty("dismissed_count").GetInt32().Should().Be(0);
    }

    private static void AssertAllPropertyNamesAreSnakeCase(JsonElement element)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    property.Name.Any(char.IsUpper).Should().BeFalse(
                        $"JSON property '{property.Name}' must be snake_case");
                    AssertAllPropertyNamesAreSnakeCase(property.Value);
                }
                break;
            case JsonValueKind.Array:
                foreach (var item in element.EnumerateArray())
                    AssertAllPropertyNamesAreSnakeCase(item);
                break;
        }
    }

    private static StringContent JsonBody(string json) =>
        new(json, Encoding.UTF8, "application/json");

    private HttpClient AuthedClient(WebApplicationFactory<Program> app, string token)
    {
        var client = app.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private string SeedMobileDevice(string ownerKey, string companion)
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

    private async Task<Guid> SeedCollectionAsync(string name)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var collection = new CollectionModel { Name = name };
        db.Collections.Add(collection);
        await db.SaveChangesAsync();
        return collection.Id;
    }

    private async Task<Guid> SeedBookAsync(
        string title,
        string author,
        string? coverFileName = null)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();

        var work = new WorkModel
        {
            Title = title,
            Author = author,
            NormalizedTitle = BookIdentityNormalizer.NormalizeTitle(title),
            NormalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(author),
            CreatedAt = DateTime.UtcNow,
        };
        var book = new EBookModel
        {
            Title = title,
            Author = author,
            Work = work,
            WorkId = work.Id,
            CreatedAt = DateTime.UtcNow,
        };
        if (coverFileName is not null)
            book.FileDetails.SetCover(coverFileName);

        db.Works.Add(work);
        db.Books.Add(book);
        await db.SaveChangesAsync();
        return book.Id;
    }

    private sealed class StubProvider :
        IContentProvider,
        IProviderSearch,
        IProviderAcquisitionPlanner,
        IProviderDownloadPolicy
    {
        private readonly IReadOnlyList<ProviderItem> _items;

        public StubProvider(
            string id,
            string displayName,
            ProviderCapabilities acquisition,
            IReadOnlyList<ProviderItem> items)
        {
            Id = id;
            DisplayName = displayName;
            Capabilities = ProviderCapabilities.Search | acquisition;
            _items = items;
        }

        public string Id { get; }
        public string DisplayName { get; }
        public ProviderCapabilities Capabilities { get; }
        public string? RightsNotice => null;
        public bool EnabledByDefault => true;
        public IReadOnlyList<string> AllowedHosts => ["covers.example.com"];
        public long MaxBytesPerPart => 1;
        public long MaxTotalBytes => 1;
        public int MaxParts => 1;

        public Task<ProviderSearchPage> SearchAsync(
            ProviderSearchQuery query, CancellationToken ct) =>
            Task.FromResult(new ProviderSearchPage(_items));

        public Task<ProviderAcquisitionPlan?> PlanAcquisitionAsync(
            ProviderAcquisitionRequest request, CancellationToken ct) =>
            Task.FromResult<ProviderAcquisitionPlan?>(null);
    }

    private sealed class StubCoverLookup(Func<string, string, ProviderCover?> lookup)
        : IProviderCoverLookup
    {
        public List<(string ProviderId, string ExternalId)> Calls { get; } = new();

        public Task<ProviderCover?> GetCoverAsync(
            string providerId, string externalId, CancellationToken ct)
        {
            Calls.Add((providerId, externalId));
            return Task.FromResult(lookup(providerId, externalId));
        }
    }
}

/// <summary>
/// Proves every <c>/mobile/v1/discover</c> route runs inside
/// <see cref="Nostos.Backend.Services.Mobile.IMobileOwnerScopeRunner"/> with
/// the device token's own owner key, for two different owners, following the
/// pattern of <see cref="MobileReadAloudReadAlongWritingsScopeTests"/>.
/// </summary>
public sealed class MobileDiscoverOwnerScopeTests
    : IClassFixture<RecordingMobileOwnerScopeFactory>, IAsyncLifetime
{
    private readonly RecordingMobileOwnerScopeFactory _factory;

    public MobileDiscoverOwnerScopeTests(RecordingMobileOwnerScopeFactory factory) =>
        _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public async Task InitializeAsync()
    {
        await _factory.ResetStateAsync();
        _factory.Runner.Clear();
        await DisableRegisteredProvidersAsync();
    }

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Every_discover_route_runs_with_the_device_tokens_owner_key()
    {
        var ownerA = $"owner-a-{Guid.NewGuid():N}";
        var ownerB = $"owner-b-{Guid.NewGuid():N}";
        var clientA = AuthedClient(SeedMobileDevice("Owner A Phone", ownerA));
        var clientB = AuthedClient(SeedMobileDevice("Owner B Phone", ownerB));

        async Task SendAllAsync(HttpClient client)
        {
            foreach (var request in Requests())
            {
                using var response = await request(client);
                response.StatusCode.Should().NotBe(HttpStatusCode.Unauthorized);
                response.StatusCode.Should().NotBe(HttpStatusCode.Forbidden);
            }
        }

        await SendAllAsync(clientA);
        _factory.Runner.OwnerKeys.Should().HaveCount(5);
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerA);

        _factory.Runner.Clear();
        await SendAllAsync(clientB);
        _factory.Runner.OwnerKeys.Should().HaveCount(5);
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerB);
    }

    private static IEnumerable<Func<HttpClient, Task<HttpResponseMessage>>> Requests()
    {
        yield return client => client.GetAsync("/mobile/v1/discover?seed=0");
        yield return client => client.PutAsync(
            "/mobile/v1/discover/preferences",
            JsonBody("""{"use_library":true}"""));
        yield return client => client.PostAsync(
            "/mobile/v1/discover/dismiss",
            JsonBody("""{"key":"owner-scope:pick"}"""));
        yield return client => client.PostAsync("/mobile/v1/discover/reset", null);
        yield return client => client.GetAsync(
            "/mobile/v1/discover/providers/missing/items/missing/cover");
    }

    private async Task DisableRegisteredProvidersAsync()
    {
        using var scope = _factory.Services.CreateScope();
        var registry = scope.ServiceProvider.GetRequiredService<IProviderRegistry>();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        foreach (var registration in registry.All)
        {
            db.ProviderPreferences.Add(new ProviderPreferenceModel
            {
                ProviderId = registration.Id,
                Enabled = false,
                UpdatedAtUtc = DateTime.UtcNow,
            });
        }
        await db.SaveChangesAsync();
    }

    private static StringContent JsonBody(string json) =>
        new(json, Encoding.UTF8, "application/json");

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
