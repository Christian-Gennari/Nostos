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
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Tests.Support;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

public sealed class BookSyncEndpointsTests
{
    private const string Passage =
        "Call me Ishmael. Some years ago I sailed the quiet sea.";

    [Fact]
    public async Task Status_prepare_map_etag_304_and_delete_round_trip_cleanly()
    {
        using var harness = new Harness();
        using var client = harness.Client();

        var capsRes = await client.GetAsync("/api/runtime/capabilities");
        capsRes.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await capsRes.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("supportsBookSync").GetBoolean().Should().BeTrue();
        }

        var (epubId, audioId) = await SeedPairAsync(client, harness);

        // 1. Initial status is NotStarted
        var initialRes = await client.GetAsync($"/api/books/{epubId}/sync/{audioId}/status");
        initialRes.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await initialRes.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("status").GetString().Should().Be("NotStarted");
            doc.RootElement.GetProperty("sttAvailable").GetBoolean().Should().BeTrue();
        }

        // Map before generation returns 404
        var missingMap = await client.GetAsync($"/api/books/{epubId}/sync/{audioId}/map");
        missingMap.StatusCode.Should().Be(HttpStatusCode.NotFound);

        // 2. Prepare queues the pair (202 Accepted)
        var prepareRes = await client.PostAsJsonAsync(
            $"/api/books/{epubId}/sync/{audioId}/prepare",
            new { priorityAudioSeconds = 12.5 });
        prepareRes.StatusCode.Should().Be(HttpStatusCode.Accepted);
        using (var doc = JsonDocument.Parse(await prepareRes.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("status").GetString().Should().Be("Queued");
        }

        // 3. Process queued job via DI-scoped BookSyncService
        await harness.ProcessOneQueuedJobAsync();

        // 4. Status is now Ready
        var readyRes = await client.GetAsync($"/api/books/{epubId}/sync/{audioId}/status");
        readyRes.StatusCode.Should().Be(HttpStatusCode.OK);
        string etag;
        using (var doc = JsonDocument.Parse(await readyRes.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("status").GetString().Should().Be("Ready");
            doc.RootElement.GetProperty("stale").GetBoolean().Should().BeFalse();
            doc.RootElement.GetProperty("cueCount").GetInt32().Should().Be(2);
            etag = doc.RootElement.GetProperty("etag").GetString()!;
            etag.Should().NotBeNullOrWhiteSpace();
        }

        // 5. Re-calling prepare without force returns 200 OK (not 202)
        var noopPrepare = await client.PostAsJsonAsync(
            $"/api/books/{epubId}/sync/{audioId}/prepare",
            new { force = false });
        noopPrepare.StatusCode.Should().Be(HttpStatusCode.OK);

        // 6. GET map returns 200 with ETag header and cues
        var mapRes = await client.GetAsync($"/api/books/{epubId}/sync/{audioId}/map");
        mapRes.StatusCode.Should().Be(HttpStatusCode.OK);
        mapRes.Headers.ETag.Should().NotBeNull();
        using (var doc = JsonDocument.Parse(await mapRes.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("cues").GetArrayLength().Should().Be(2);
            doc.RootElement.GetProperty("isPartial").GetBoolean().Should().BeFalse();
        }

        // 7. Conditional GET with matching If-None-Match returns 304 NotModified
        using var conditionalReq = new HttpRequestMessage(
            HttpMethod.Get,
            $"/api/books/{epubId}/sync/{audioId}/map");
        conditionalReq.Headers.IfNoneMatch.Add(mapRes.Headers.ETag!);
        var notModifiedRes = await client.SendAsync(conditionalReq);
        notModifiedRes.StatusCode.Should().Be(HttpStatusCode.NotModified);

        // 8. DELETE removes alignment and resets status
        var deleteRes = await client.DeleteAsync($"/api/books/{epubId}/sync/{audioId}");
        deleteRes.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var afterDeleteStatus = await client.GetAsync($"/api/books/{epubId}/sync/{audioId}/status");
        afterDeleteStatus.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var doc = JsonDocument.Parse(await afterDeleteStatus.Content.ReadAsStringAsync()))
        {
            doc.RootElement.GetProperty("status").GetString().Should().Be("NotStarted");
        }

        var afterDeleteMap = await client.GetAsync($"/api/books/{epubId}/sync/{audioId}/map");
        afterDeleteMap.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Prepare_handles_access_denied_unavailable_stt_pdf_and_unsupported_formats_cleanly()
    {
        using var harness = new Harness();
        using var client = harness.Client();

        var (epubId, audioId) = await SeedPairAsync(client, harness);

        // Access denied -> 403
        harness.Allowed = false;
        var denied = await client.PostAsJsonAsync($"/api/books/{epubId}/sync/{audioId}/prepare", new { });
        denied.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        harness.Allowed = true;

        // Unavailable STT -> 503
        harness.Generator.Available = false;
        var unavailable = await client.PostAsJsonAsync($"/api/books/{epubId}/sync/{audioId}/prepare", new { });
        unavailable.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await ProblemCodeAsync(unavailable)).Should().Be("sync_transcription_unavailable");
        harness.Generator.Available = true;

        // Non-scanned PDF editions are supported and can be queued.
        await harness.SetFileNameAsync(epubId, "book.pdf");
        var pdfRes = await client.PostAsJsonAsync($"/api/books/{epubId}/sync/{audioId}/prepare", new { });
        pdfRes.StatusCode.Should().Be(HttpStatusCode.Accepted);

        // Unknown extension -> 422 sync_unsupported_format
        await harness.SetFileNameAsync(epubId, "book.mobi");
        var mobiRes = await client.PostAsJsonAsync($"/api/books/{epubId}/sync/{audioId}/prepare", new { });
        mobiRes.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await ProblemCodeAsync(mobiRes)).Should().Be("sync_unsupported_format");
    }

    [Fact]
    public async Task Different_works_and_missing_books_return_typed_errors()
    {
        using var harness = new Harness();
        using var client = harness.Client();

        var missing = await client.GetAsync($"/api/books/{Guid.NewGuid()}/sync/{Guid.NewGuid()}/status");
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var (epubId, audioId) = await SeedPairAsync(client, harness, sameWork: false);
        var mismatch = await client.PostAsJsonAsync($"/api/books/{epubId}/sync/{audioId}/prepare", new { });
        mismatch.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await ProblemCodeAsync(mismatch)).Should().Be("alignment_work_mismatch");
    }

    private static async Task<(Guid EpubId, Guid AudioId)> SeedPairAsync(
        HttpClient client,
        Harness harness,
        bool sameWork = true)
    {
        var epubId = await CreateBookAsync(client, "EBook", "Sync Test Ebook");
        var audioId = await CreateBookAsync(client, "AudioBook", "Sync Test Audio");
        await harness.SeedMediaAsync(epubId, audioId, sameWork);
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

    private static async Task<string?> ProblemCodeAsync(HttpResponseMessage response)
    {
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return doc.RootElement.TryGetProperty("title", out var prop) ? prop.GetString() : null;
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

        public Harness()
        {
            host = factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    // Prevent the background worker from racing with deterministic assertions
                    var workerDescriptors = services
                        .Where(d => d.ImplementationType?.Name == "SyncAlignmentWorker")
                        .ToList();
                    foreach (var descriptor in workerDescriptors)
                        services.Remove(descriptor);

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
                });
            });
        }

        public HttpClient Client() => host.CreateClient();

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

        public async Task SetFileNameAsync(Guid bookId, string fileName)
        {
            var options = new DbContextOptionsBuilder<NostosDbContext>()
                .UseSqlite($"Data Source={factory.DatabasePath}")
                .Options;

            await using var db = new NostosDbContext(options);
            var book = await db.Books.SingleAsync(x => x.Id == bookId);
            book.FileDetails.FileName = fileName;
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
}
