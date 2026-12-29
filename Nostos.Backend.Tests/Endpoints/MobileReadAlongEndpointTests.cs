using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Tests.Support;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for the paired-phone read-along routes:
/// <c>/mobile/v1/books/{textId}/sync/{audioId}/status|map|prepare</c> and
/// <c>DELETE</c>. The status and map payloads keep the web casing, the map
/// answers ETag/304, prepare is host-gated and the routes are mapped only when
/// the host registers <see cref="IBookSyncAvailability"/>.
/// </summary>
public sealed class MobileReadAlongEndpointTests
{
    private const string Passage =
        "Call me Ishmael. Some years ago I sailed the quiet sea.";

    [Fact]
    public async Task Read_along_flow_keeps_web_payloads_etag_304_and_repeat_delete()
    {
        using var harness = new Harness();
        var (epubId, audioId) = await harness.SeedPairAsync();
        var mobile = harness.MobileClient(harness.SeedMobileDevice("read-along-owner"));

        var initial = await mobile.GetAsync($"/mobile/v1/books/{epubId}/sync/{audioId}/status");
        initial.StatusCode.Should().Be(HttpStatusCode.OK);
        initial.Headers.CacheControl?.NoStore.Should().BeTrue();
        using (var doc = JsonDocument.Parse(await initial.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            root.EnumerateObject().Select(p => p.Name).Should().Equal(
                "status", "stale", "sttAvailable", "completedChunks", "totalChunks",
                "cueCount", "coverageRatio", "etag", "errorCode", "errorMessage",
                "updatedAtUtc", "completedAtUtc");
            root.GetProperty("status").GetString().Should().Be("NotStarted");
            root.GetProperty("sttAvailable").GetBoolean().Should().BeTrue();
        }

        var missingMap = await mobile.GetAsync($"/mobile/v1/books/{epubId}/sync/{audioId}/map");
        missingMap.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missingMap.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        missingMap.Content.Headers.ContentType?.MediaType.Should().Be("application/json");

        var prepare = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/sync/{audioId}/prepare",
            new { priority_audio_seconds = 12.5, priority_spine_index = 1, force = false });
        prepare.StatusCode.Should().Be(HttpStatusCode.Accepted);
        using (var doc = JsonDocument.Parse(await prepare.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("status").GetString().Should().Be("Queued");
            doc.RootElement.GetProperty("totalChunks").ValueKind.Should().Be(JsonValueKind.Number);
        }

        await harness.ProcessOneQueuedJobAsync();

        string etag;
        var readyRes = await mobile.GetAsync($"/mobile/v1/books/{epubId}/sync/{audioId}/status");
        readyRes.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await readyRes.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            root.GetProperty("status").GetString().Should().Be("Ready");
            root.GetProperty("stale").GetBoolean().Should().BeFalse();
            root.GetProperty("cueCount").GetInt32().Should().Be(2);
            etag = root.GetProperty("etag").GetString()!;
            etag.Should().NotBeNullOrWhiteSpace();
        }

        var mapRes = await mobile.GetAsync($"/mobile/v1/books/{epubId}/sync/{audioId}/map");
        mapRes.StatusCode.Should().Be(HttpStatusCode.OK);
        mapRes.Headers.ETag.Should().NotBeNull();
        mapRes.Headers.CacheControl!.Private.Should().BeTrue();
        mapRes.Headers.CacheControl!.NoCache.Should().BeTrue();
        using (var doc = JsonDocument.Parse(await mapRes.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("cues").GetArrayLength().Should().Be(2);
            doc.RootElement.GetProperty("isPartial").GetBoolean().Should().BeFalse();
        }

        using var conditional = new HttpRequestMessage(
            HttpMethod.Get,
            $"/mobile/v1/books/{epubId}/sync/{audioId}/map");
        conditional.Headers.IfNoneMatch.Add(mapRes.Headers.ETag!);
        var notModified = await mobile.SendAsync(conditional);
        notModified.StatusCode.Should().Be(HttpStatusCode.NotModified);

        // An up-to-date Ready map is not re-queued without force.
        var noopPrepare = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/sync/{audioId}/prepare",
            new { force = false });
        noopPrepare.StatusCode.Should().Be(HttpStatusCode.OK);

        var delete = await mobile.DeleteAsync($"/mobile/v1/books/{epubId}/sync/{audioId}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await delete.Content.ReadAsByteArrayAsync()).Should().BeEmpty();

        var afterDeleteStatus = await mobile.GetFromJsonAsync<JsonElement>(
            $"/mobile/v1/books/{epubId}/sync/{audioId}/status");
        afterDeleteStatus.GetProperty("status").GetString().Should().Be("NotStarted");
        (await mobile.GetAsync($"/mobile/v1/books/{epubId}/sync/{audioId}/map"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);

        // Repeated delete of an existing pair is still 204.
        (await mobile.DeleteAsync($"/mobile/v1/books/{epubId}/sync/{audioId}"))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Read_along_validates_pairs_access_and_stt_with_mobile_errors()
    {
        using var harness = new Harness();
        var mobile = harness.MobileClient(harness.SeedMobileDevice("read-along-errors-owner"));

        var unknownText = Guid.NewGuid();
        var unknownAudio = Guid.NewGuid();
        var missing = await mobile.GetAsync($"/mobile/v1/books/{unknownText}/sync/{unknownAudio}/status");
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missing.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var invalid = await mobile.GetAsync("/mobile/v1/books/not-a-guid/sync/also-not/status");
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await invalid.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("invalid book id");

        var empty = await mobile.GetAsync(
            $"/mobile/v1/books/{Guid.Empty}/sync/{Guid.Empty}/status");
        empty.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await empty.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("Valid text and audiobook ids");

        var (mismatchedText, mismatchedAudio) = await harness.SeedPairAsync(sameWork: false);
        var mismatch = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{mismatchedText}/sync/{mismatchedAudio}/prepare",
            new { });
        mismatch.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await mismatch.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var (epubId, audioId) = await harness.SeedPairAsync();
        harness.Allowed = false;
        var denied = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/sync/{audioId}/prepare",
            new { force = true });
        denied.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await denied.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        harness.Allowed = true;

        harness.Generator.Available = false;
        var unavailable = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/sync/{audioId}/prepare",
            new { });
        unavailable.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await unavailable.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        harness.Generator.Available = true;

        var missingDelete = await mobile.DeleteAsync(
            $"/mobile/v1/books/{unknownText}/sync/{unknownAudio}");
        missingDelete.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missingDelete.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        // Authentication and token scope apply to the read-along routes.
        var anonymous = await harness.Client().GetAsync(
            $"/mobile/v1/books/{epubId}/sync/{audioId}/status");
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        var ruelleToken = await harness.PairRuelleDeviceAsync("Read Along Scope Kobo");
        var ruelle = harness.MobileClient(ruelleToken);
        var forbidden = await ruelle.GetAsync($"/mobile/v1/books/{epubId}/sync/{audioId}/status");
        forbidden.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        forbidden.Headers.CacheControl?.NoStore.Should().BeTrue();
        (await forbidden.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("forbidden");
    }

    [Fact]
    public async Task Read_along_routes_and_feature_are_absent_without_the_book_sync_services()
    {
        using var harness = new Harness(withBookSync: false);

        var caps = await harness.Client().GetFromJsonAsync<JsonElement>("/mobile/v1/capabilities");
        var features = caps.GetProperty("features").EnumerateArray()
            .Select(feature => feature.GetString()).ToList();
        features.Should().ContainInConsecutiveOrder(
            "assistant_voice", "read_aloud", "writings", "isbn_lookup", "discover");
        features.Should().NotContain("read_along");

        var mobile = harness.MobileClient(harness.SeedMobileDevice("no-read-along-owner"));
        var textId = Guid.NewGuid();
        var audioId = Guid.NewGuid();
        (await mobile.GetAsync($"/mobile/v1/books/{textId}/sync/{audioId}/status"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        var unmappedPrepare = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{textId}/sync/{audioId}/prepare",
            new { });
        ((int)unmappedPrepare.StatusCode).Should().BeOneOf(404, 405);
        (await mobile.GetAsync($"/mobile/v1/books/{textId}/sync/{audioId}/map"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        var unmappedDelete = await mobile.DeleteAsync($"/mobile/v1/books/{textId}/sync/{audioId}");
        ((int)unmappedDelete.StatusCode).Should().BeOneOf(404, 405);
        var unmappedLocateAudio = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{textId}/alignment/locate-audio",
            new { target_book_id = audioId.ToString(), excerpt = Passage });
        ((int)unmappedLocateAudio.StatusCode).Should().BeOneOf(404, 405);
        var unmappedLocateText = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{audioId}/alignment/locate-text",
            new { target_book_id = textId.ToString(), position_seconds = 10 });
        ((int)unmappedLocateText.StatusCode).Should().BeOneOf(404, 405);
    }

    [Fact]
    public async Task Mobile_alignment_routes_return_exact_camel_case_payloads()
    {
        using var harness = new Harness();
        var (epubId, audioId) = await harness.SeedPairAsync();
        var mobile = harness.MobileClient(harness.SeedMobileDevice("alignment-owner"));

        harness.Alignment.TextResult = new AlignmentLocateResult(
            Located: true,
            Reason: null,
            Score: 0.93,
            Excerpt: "Excerpt",
            Locator: new AlignmentLocator(2, "ch2.xhtml", "epubcfi(/6/2)", 17),
            AnchorStored: true,
            Pdf: new AlignmentPdfLocator(7, 8, "8", 42),
            SourceText: "source");

        var textResponse = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{audioId}/alignment/locate-text",
            new { target_book_id = epubId.ToString(), position_seconds = 65.5 });
        textResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await textResponse.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            root.EnumerateObject().Select(property => property.Name).Should().Equal(
                "located", "reason", "score", "excerpt", "locator", "pdf",
                "sourceText", "anchorStored");
            root.GetProperty("located").GetBoolean().Should().BeTrue();
            root.GetProperty("reason").ValueKind.Should().Be(JsonValueKind.Null);
            root.GetProperty("score").GetDouble().Should().Be(0.93);
            root.GetProperty("excerpt").GetString().Should().Be("Excerpt");
            root.GetProperty("locator").EnumerateObject().Select(property => property.Name)
                .Should().Equal("spineIndex", "resourceHref", "cfi", "textOffset");
            root.GetProperty("locator").GetProperty("spineIndex").GetInt32().Should().Be(2);
            root.GetProperty("locator").GetProperty("resourceHref").GetString().Should().Be("ch2.xhtml");
            root.GetProperty("locator").GetProperty("cfi").GetString().Should().Be("epubcfi(/6/2)");
            root.GetProperty("locator").GetProperty("textOffset").GetInt32().Should().Be(17);
            root.GetProperty("pdf").EnumerateObject().Select(property => property.Name)
                .Should().Equal("pageIndex", "pageNumber", "pageLabel", "textOffset");
            root.GetProperty("pdf").GetProperty("pageIndex").GetInt32().Should().Be(7);
            root.GetProperty("pdf").GetProperty("pageNumber").GetInt32().Should().Be(8);
            root.GetProperty("pdf").GetProperty("pageLabel").GetString().Should().Be("8");
            root.GetProperty("pdf").GetProperty("textOffset").GetInt32().Should().Be(42);
            root.GetProperty("sourceText").GetString().Should().Be("source");
            root.GetProperty("anchorStored").GetBoolean().Should().BeTrue();
        }
        harness.Alignment.TextCalls.Should().Be(1);
        harness.Alignment.LastPositionSeconds.Should().Be(65.5);

        harness.Alignment.AudioResult = new AlignmentLocateAudioResult(
            Located: true,
            Reason: null,
            PositionSeconds: 123.4,
            ApproximatePositionSeconds: 120.0,
            Probes: 2,
            Score: 0.91,
            AnchorStored: true);

        var audioResponse = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/alignment/locate-audio",
            new { target_book_id = audioId.ToString(), excerpt = Passage });
        audioResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await audioResponse.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            root.EnumerateObject().Select(property => property.Name).Should().Equal(
                "located", "reason", "positionSeconds",
                "approximatePositionSeconds", "probes", "score", "anchorStored");
            root.GetProperty("located").GetBoolean().Should().BeTrue();
            root.GetProperty("reason").ValueKind.Should().Be(JsonValueKind.Null);
            root.GetProperty("positionSeconds").GetDouble().Should().Be(123.4);
            root.GetProperty("approximatePositionSeconds").GetDouble().Should().Be(120.0);
            root.GetProperty("probes").GetInt32().Should().Be(2);
            root.GetProperty("score").GetDouble().Should().Be(0.91);
            root.GetProperty("anchorStored").GetBoolean().Should().BeTrue();
        }
        harness.Alignment.AudioCalls.Should().Be(1);
        harness.Alignment.LastExcerpt.Should().Be(Passage);
    }

    [Fact]
    public async Task Mobile_alignment_routes_return_full_declined_payloads_and_validate_requests()
    {
        using var harness = new Harness();
        var (epubId, audioId) = await harness.SeedPairAsync();
        var mobile = harness.MobileClient(harness.SeedMobileDevice("alignment-errors-owner"));

        harness.Alignment.TextResult = AlignmentLocateResult.Declined("no_match");
        harness.Alignment.AudioResult = AlignmentLocateAudioResult.Declined("no_match", 2, 42.0);

        var declinedText = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{audioId}/alignment/locate-text",
            new { target_book_id = epubId.ToString(), position_seconds = 10 });
        declinedText.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await declinedText.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            root.EnumerateObject().Select(property => property.Name).Should().Equal(
                "located", "reason", "score", "excerpt", "locator", "pdf",
                "sourceText", "anchorStored");
            root.GetProperty("located").GetBoolean().Should().BeFalse();
            root.GetProperty("reason").GetString().Should().Be("no_match");
            root.GetProperty("score").ValueKind.Should().Be(JsonValueKind.Null);
            root.GetProperty("locator").ValueKind.Should().Be(JsonValueKind.Null);
            root.GetProperty("pdf").ValueKind.Should().Be(JsonValueKind.Null);
        }

        var declinedAudio = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/alignment/locate-audio",
            new { target_book_id = audioId.ToString(), excerpt = Passage });
        declinedAudio.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await declinedAudio.Content.ReadAsStringAsync()))
        {
            var root = doc.RootElement;
            root.EnumerateObject().Select(property => property.Name).Should().Equal(
                "located", "reason", "positionSeconds",
                "approximatePositionSeconds", "probes", "score", "anchorStored");
            root.GetProperty("located").GetBoolean().Should().BeFalse();
            root.GetProperty("reason").GetString().Should().Be("no_match");
            root.GetProperty("positionSeconds").ValueKind.Should().Be(JsonValueKind.Null);
            root.GetProperty("approximatePositionSeconds").GetDouble().Should().Be(42.0);
            root.GetProperty("probes").GetInt32().Should().Be(2);
            root.GetProperty("anchorStored").GetBoolean().Should().BeFalse();
        }

        var callsBefore = harness.Alignment.TextCalls + harness.Alignment.AudioCalls;

        var invalidPath = await mobile.PostAsJsonAsync(
            "/mobile/v1/books/not-a-guid/alignment/locate-text",
            new { target_book_id = epubId.ToString(), position_seconds = 10 });
        invalidPath.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await invalidPath.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("invalid book id");

        var missingExcerpt = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/alignment/locate-audio",
            new { target_book_id = audioId.ToString() });
        missingExcerpt.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await missingExcerpt.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var longExcerpt = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/alignment/locate-audio",
            new { target_book_id = audioId.ToString(), excerpt = new string('x', 2001) });
        longExcerpt.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var badTarget = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/alignment/locate-audio",
            new { target_book_id = "not-a-guid", excerpt = Passage });
        badTarget.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var nonPositive = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{audioId}/alignment/locate-text",
            new { target_book_id = epubId.ToString(), position_seconds = 0 });
        nonPositive.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var missingBook = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{Guid.NewGuid()}/alignment/locate-text",
            new { target_book_id = Guid.NewGuid().ToString(), position_seconds = 10 });
        missingBook.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var (otherEpub, otherAudio) = await harness.SeedPairAsync(sameWork: false);
        var mismatch = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{otherEpub}/alignment/locate-audio",
            new { target_book_id = otherAudio.ToString(), excerpt = Passage });
        mismatch.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await mismatch.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        harness.Allowed = false;
        var denied = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{epubId}/alignment/locate-audio",
            new { target_book_id = audioId.ToString(), excerpt = Passage });
        denied.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await denied.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        harness.Allowed = true;

        harness.Alignment.Throw = new AlignmentException(
            "alignment_source_media_missing", 422, "The source media is missing.");
        var mapped = await mobile.PostAsJsonAsync(
            $"/mobile/v1/books/{audioId}/alignment/locate-text",
            new { target_book_id = epubId.ToString(), position_seconds = 10 });
        mapped.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await mapped.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("The source media is missing.");
        harness.Alignment.Throw = null;

        (harness.Alignment.TextCalls + harness.Alignment.AudioCalls)
            .Should().Be(callsBefore + 1);
    }

    private static readonly DateTimeOffset FixedLastModified = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);

    private sealed class Harness : IDisposable
    {
        private readonly LibraryEndpointFactory factory = new();
        private readonly WebApplicationFactory<Program> host;

        public bool Allowed { get; set; } = true;
        public FakeGenerator Generator { get; } = new();
        public FakeDocuments Documents { get; } = new();
        public FakeAudioRevisions AudioRevisions { get; } = new();
        public FakeAlignmentService Alignment { get; } = new();

        public Harness(bool withBookSync = true)
        {
            host = factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    // Prevent the background worker from racing with deterministic assertions.
                    var workerDescriptors = services
                        .Where(d => d.ImplementationType?.Name == "SyncAlignmentWorker")
                        .ToList();
                    foreach (var descriptor in workerDescriptors)
                        services.Remove(descriptor);

                    if (!withBookSync)
                        services.RemoveAll<IBookSyncAvailability>();

                    services.RemoveAll<ISyncMapGenerator>();
                    services.AddSingleton<ISyncMapGenerator>(Generator);

                    services.RemoveAll<IAlignmentDocumentProvider>();
                    services.AddSingleton<IAlignmentDocumentProvider>(Documents);

                    services.RemoveAll<IAlignmentAudioRevisionProvider>();
                    services.AddSingleton<IAlignmentAudioRevisionProvider>(AudioRevisions);

                    services.RemoveAll<IBookAssetStorage>();
                    services.AddSingleton<IBookAssetStorage>(new FakeAssetStorage());

                    services.RemoveAll<IAiAccessPolicy>();
                    services.AddSingleton<IAiAccessPolicy>(new ConfigurablePolicy(() => Allowed));

                    services.RemoveAll<IAlignmentService>();
                    services.AddSingleton<IAlignmentService>(Alignment);
                });
            });
        }

        public HttpClient Client() => host.CreateClient();

        public HttpClient MobileClient(string token)
        {
            var client = host.CreateClient();
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
            return client;
        }

        public string SeedMobileDevice(string ownerKey)
        {
            var token = CarrelTokens.Create();
            using var scope = host.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.CarrelDevices.Add(new CarrelDeviceModel
            {
                Id = Guid.NewGuid(),
                OwnerKey = ownerKey,
                Name = $"Mobile {Guid.NewGuid():N}",
                PublicKey = $"mobile:{Guid.NewGuid():N}{Guid.NewGuid():N}",
                TokenHash = CarrelTokens.Hash(token),
                CreatedAtUtc = DateTime.UtcNow,
            });
            db.SaveChanges();
            return token;
        }

        public async Task<string> PairRuelleDeviceAsync(string name)
        {
            using var client = Client();
            var startResp = await client.PostAsJsonAsync("/ruelle/v1/pair/start", new
            {
                device_name = name,
                device_pubkey = $"ed25519:{Guid.NewGuid():N}",
            });
            startResp.StatusCode.Should().Be(HttpStatusCode.OK);
            var started = await startResp.Content.ReadFromJsonAsync<JsonElement>();
            var pairId = started.GetProperty("pair_id").GetString()!;
            var code = started.GetProperty("code").GetString()!;

            var approve = await client.PostAsync($"/api/carrel/pairing/{code}/approve", null);
            approve.StatusCode.Should().Be(HttpStatusCode.OK);

            var poll = await client.GetFromJsonAsync<JsonElement>($"/ruelle/v1/pair/{pairId}");
            poll.GetProperty("status").GetString().Should().Be("approved");
            return poll.GetProperty("token").GetString()!;
        }

        public async Task<(Guid EpubId, Guid AudioId)> SeedPairAsync(bool sameWork = true)
        {
            using var client = Client();
            var suffix = Guid.NewGuid().ToString("N");
            var epubId = await CreateBookAsync(client, "EBook", $"Sync Test Ebook {suffix}");
            var audioId = await CreateBookAsync(client, "AudioBook", $"Sync Test Audio {suffix}");
            await SeedMediaAsync(epubId, audioId, sameWork);
            return (epubId, audioId);
        }

        private static async Task<Guid> CreateBookAsync(HttpClient client, string type, string title)
        {
            var response = await client.PostAsJsonAsync("/api/books", new
            {
                type,
                title,
                author = "Sync Test Author",
                forceCreate = true,
            });
            response.StatusCode.Should().Be(HttpStatusCode.Created);
            var dto = await response.Content.ReadFromJsonAsync<BookDto>();
            return dto!.Id;
        }

        public async Task ProcessOneQueuedJobAsync()
        {
            using var scope = host.Services.CreateScope();
            var service = scope.ServiceProvider.GetRequiredService<BookSyncService>();
            var processed = await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15));
            processed.Should().BeTrue();
        }

        public async Task SeedMediaAsync(Guid epubId, Guid audioId, bool sameWork)
        {
            var options = new DbContextOptionsBuilder<NostosDbContext>()
                .UseSqlite($"Data Source={factory.DatabasePath}")
                .Options;

            await using var db = new NostosDbContext(options);
            var epub = await db.Books.SingleAsync(x => x.Id == epubId);
            var audio = (AudioBookModel)await db.Books.SingleAsync(x => x.Id == audioId);

            epub.FileDetails.HasFile = true;
            epub.FileDetails.FileName = "book.epub";

            audio.FileDetails.HasFile = true;
            audio.FileDetails.FileName = "book.m4b";
            audio.Duration = "0:03:00";

            if (sameWork)
                epub.WorkId = audio.WorkId;

            await db.SaveChangesAsync();
        }

        public void Dispose()
        {
            host.Dispose();
            factory.Dispose();
        }
    }

    private sealed class ConfigurablePolicy(Func<bool> allowed) : IAiAccessPolicy
    {
        public Task<bool> IsAllowedAsync(CancellationToken ct = default) => Task.FromResult(allowed());
    }

    private sealed class FakeAudioRevisions : IAlignmentAudioRevisionProvider
    {
        public Task<string?> GetAsync(AudioBookModel book, CancellationToken ct = default) =>
            Task.FromResult<string?>("audio-rev-endpoint-test");
    }

    private sealed class FakeAssetStorage : IBookAssetStorage
    {
        public Task<string> SaveBookFileAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<string> AdoptBookFileAsync(Guid bookId, string sourcePath, string fileName, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<StoredAssetInfo?> GetBookFileInfoAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(new StoredAssetInfo("book.epub", "application/epub+zip", 2048, "epub-etag-1", FixedLastModified));
        public Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<bool> DeleteBookFileAsync(Guid bookId, CancellationToken ct = default) => Task.FromResult(false);
        public Task DeleteBookFilesAsync(Guid bookId, CancellationToken ct = default) => Task.CompletedTask;
        public Task<string> SaveBookCoverAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<StoredAssetInfo?> GetBookCoverInfoAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(null);
        public Task<StoredAssetRead?> OpenBookCoverAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetRead?>(null);
        public Task<StoredAssetInfo?> GetBookCoverThumbnailInfoAsync(Guid bookId, int width, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(null);
        public Task<StoredAssetRead?> OpenBookCoverThumbnailAsync(Guid bookId, int width, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetRead?>(null);
        public Task<bool> DeleteCoverAsync(Guid bookId, CancellationToken ct = default) => Task.FromResult(false);
    }

    private sealed class FakeDocuments : IAlignmentDocumentProvider
    {
        public Task<AlignmentDocumentSnapshot> GetAsync(
            Guid bookId,
            IBookAssetStorage storage,
            IBookTextExtractor extractor,
            CancellationToken ct = default)
        {
            var info = new StoredAssetInfo("book.epub", "application/epub+zip", 2048, "epub-etag-1", FixedLastModified);
            var rev = AlignmentRevisions.Text(bookId, info)!;
            var doc = new BookTextExtractedDocument(
                BookTextSourceFormat.Epub,
                [
                    new BookTextArtifactBlock(
                        0,
                        Passage,
                        [],
                        [new BookTextSourceSegment(0, Passage.Length, new EpubBookTextSourceLocator(0, "ch1.xhtml", null, 0, Passage.Length))]),
                ]);
            return Task.FromResult(new AlignmentDocumentSnapshot(doc, rev));
        }
    }

    private sealed class FakeGenerator : ISyncMapGenerator
    {
        public string GeneratorVersion => SyncMapSchema.CurrentGeneratorVersion;
        public bool Available { get; set; } = true;

        public Task<bool> IsAvailableAsync(CancellationToken ct = default) => Task.FromResult(Available);

        public async Task GenerateAsync(
            SyncMapGenerationContext context,
            Func<SyncMapProgressUpdate, CancellationToken, Task> onProgress,
            CancellationToken ct = default)
        {
            var doc = new SyncMapDocument(
                SyncMapSchema.CurrentVersion,
                context.TextBook.Id,
                context.AudioBook.Id,
                context.TextRevision,
                context.AudioRevision,
                GeneratorVersion,
                IsPartial: false,
                TotalAudioSeconds: context.TotalAudioSeconds,
                CoverageRatio: 0.96,
                Cues:
                [
                    new SyncMapCue(1000, 3500, 0, "ch1.xhtml", 0, 16, 0, 16, 0.97),
                    new SyncMapCue(3800, 8200, 0, "ch1.xhtml", 17, Passage.Length, 17, Passage.Length, 0.96),
                ],
                Gaps: []);

            await onProgress(new SyncMapProgressUpdate(1, 1, doc), ct);
        }
    }

    private sealed class FakeAlignmentService : IAlignmentService
    {
        public AlignmentLocateResult? TextResult { get; set; }
        public AlignmentLocateAudioResult? AudioResult { get; set; }
        public Exception? Throw { get; set; }
        public int TextCalls { get; private set; }
        public int AudioCalls { get; private set; }
        public double? LastPositionSeconds { get; private set; }
        public string? LastExcerpt { get; private set; }

        public Task<AlignmentLocateResult> LocateAsync(
            AudioBookModel source,
            EBookModel target,
            double positionSeconds,
            CancellationToken ct = default)
        {
            TextCalls++;
            LastPositionSeconds = positionSeconds;
            if (Throw is not null)
                throw Throw;
            return Task.FromResult(TextResult ?? AlignmentLocateResult.Declined("no_match"));
        }

        public Task<AlignmentLocateAudioResult> LocateAudioAsync(
            EBookModel source,
            AudioBookModel target,
            string excerpt,
            CancellationToken ct = default)
        {
            AudioCalls++;
            LastExcerpt = excerpt;
            if (Throw is not null)
                throw Throw;
            return Task.FromResult(
                AudioResult ?? AlignmentLocateAudioResult.Declined("no_match"));
        }
    }

}
