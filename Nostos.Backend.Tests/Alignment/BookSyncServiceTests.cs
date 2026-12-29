using System.Net;
using System.Text;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Nostos.Backend.Configuration;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Alignment;
using Nostos.Backend.Services.BookText;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;
using Xunit;

namespace Nostos.Backend.Tests.Alignment;

public sealed class BookSyncServiceTests
{
    [Fact]
    public async Task OpenAiCompatibleSttProvider_sends_timestamp_granularities_only_when_requested_and_parses_words_and_segments()
    {
        var requests = new List<string>();
        var responseJson = """
        {
          "text": " Hello brave world",
          "language": "en",
          "duration": 3.5,
          "segments": [
            { "start": 0.1, "end": 3.2, "text": " Hello brave world" }
          ],
          "words": [
            { "word": "Hello", "start": 0.1, "end": 0.8 },
            { "word": "brave", "start": 0.9, "end": 1.6 },
            { "word": "world", "start": 1.7, "end": 3.2 }
          ]
        }
        """;

        var handler = new CaptureHandler(async req =>
        {
            requests.Add(await req.Content!.ReadAsStringAsync());
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(responseJson, Encoding.UTF8, "application/json"),
            };
        });

        var client = new HttpClient(handler);
        var provider = new OpenAiCompatibleSttProvider(
            new SingleClientFactory(client),
            new SpeechOptions(),
            new StaticResolver(new EffectiveAiProviderConfig(true, "https://stt.local/v1", "whisper-1", "KEY", "test-key", false)),
            NullLogger<OpenAiCompatibleSttProvider>.Instance);

        var plain = await provider.TranscribeAsync(new MemoryStream([1, 2, 3]), "voice.wav", "audio/wav", "en");
        var timed = await provider.TranscribeWithTimestampsAsync(new MemoryStream([1, 2, 3]), "sync.wav", "audio/wav", "en");

        requests[0].Should().NotContain("timestamp_granularities[]");
        requests[1].Should().Contain("timestamp_granularities[]");

        plain.Text.Should().Be("Hello brave world");
        timed.Segments.Should().HaveCount(1);
        timed.Words.Should().HaveCount(3);
        timed.Words![1].Should().Be(new SttWord("brave", 0.9, 1.6));
    }

    [Fact]
    public async Task OpenAiCompatibleSttProvider_extracts_nested_segment_words_when_top_level_words_absent()
    {
        var responseJson = """
        {
          "text": "Good morning",
          "language": "en",
          "duration": 2.0,
          "segments": [
            {
              "start": 0.0,
              "end": 2.0,
              "text": "Good morning",
              "words": [
                { "word": "Good", "start": 0.0, "end": 0.7 },
                { "word": "morning", "start": 0.8, "end": 1.9 }
              ]
            }
          ]
        }
        """;

        var handler = new CaptureHandler(_ => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(responseJson, Encoding.UTF8, "application/json"),
        }));

        var provider = new OpenAiCompatibleSttProvider(
            new SingleClientFactory(new HttpClient(handler)),
            new SpeechOptions(),
            new StaticResolver(new EffectiveAiProviderConfig(true, "https://stt.local/v1", "whisper-1", "KEY", "test-key", false)),
            NullLogger<OpenAiCompatibleSttProvider>.Instance);

        var timed = await provider.TranscribeWithTimestampsAsync(new MemoryStream([1, 2, 3]), "sync.wav", "audio/wav", null);

        timed.Words.Should().HaveCount(2);
        timed.Words![0].Word.Should().Be("Good");
        timed.Words[1].EndSeconds.Should().Be(1.9);
    }

    [Fact]
    public async Task FileBookSyncArtifactStorage_round_trips_and_survives_book_text_artifact_pruning()
    {
        var root = Path.Combine(Path.GetTempPath(), $"nostos-sync-storage-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            var env = new StubWebHostEnvironment(root);
            var opts = Options.Create(new FileStorageOptions { BooksRoot = root });

            var syncStorage = new FileBookSyncArtifactStorage(env, opts);
            var textStorage = new FileBookTextArtifactStorage(env, opts);

            var textId = Guid.NewGuid();
            var audioId = Guid.NewGuid();

            var map = new SyncMapDocument(
                SyncMapSchema.CurrentVersion,
                textId,
                audioId,
                "text-rev-1",
                "audio-rev-1",
                SyncMapSchema.CurrentGeneratorVersion,
                IsPartial: false,
                TotalAudioSeconds: 120,
                CoverageRatio: 0.95,
                Cues: [new SyncMapCue(1000, 4000, 0, "ch1.xhtml", 0, 25, 0, 25, 0.98)],
                Gaps: []);

            var etag = await syncStorage.WriteAsync(textId, audioId, map);
            etag.Should().NotBeNullOrWhiteSpace();

            var rev = new BookTextSourceRevision(textId, new string('a', 64), "nostos-book-text-v3", BookTextSourceFormat.Epub);
            await textStorage.WriteAsync(rev, async (s, ct) => await s.WriteAsync(Encoding.UTF8.GetBytes("ok"), ct));
            await textStorage.PruneBookArtifactsAsync(textId, rev);

            var readBack = await syncStorage.ReadAsync(textId, audioId);
            readBack.Should().NotBeNull();
            readBack!.Cues.Should().HaveCount(1);
            readBack.Cues[0].ResourceHref.Should().Be("ch1.xhtml");

            await syncStorage.DeleteAsync(textId, audioId);
            (await syncStorage.ReadAsync(textId, audioId)).Should().BeNull();
        }
        finally
        {
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task BookSyncService_full_lifecycle_prepare_process_serve_stale_and_fast_path_alignment()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var dbOptions = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite(connection)
            .Options;

        await using var db = new NostosDbContext(dbOptions);
        await db.Database.EnsureCreatedAsync();

        var work = new WorkModel { Title = "Moby-Dick", NormalizedTitle = "moby-dick", NormalizedAuthor = "melville" };
        var epub = new EBookModel
        {
            WorkId = work.Id,
            Title = "Moby-Dick",
            Author = "Herman Melville",
        };
        epub.FileDetails.FileName = "moby.epub";
        epub.FileDetails.HasFile = true;

        var audio = new AudioBookModel
        {
            WorkId = work.Id,
            Title = "Moby-Dick",
            Author = "Herman Melville",
            Duration = "0:02:00",
        };
        audio.FileDetails.FileName = "moby.m4b";
        audio.FileDetails.HasFile = true;

        db.Works.Add(work);
        db.Books.AddRange(epub, audio);
        await db.SaveChangesAsync();

        var textInfo = new StoredAssetInfo("moby.epub", "application/epub+zip", 1024, "etag-epub-v1", DateTimeOffset.UtcNow);
        var assets = new FakeAssetStorage(textInfo);
        var audioRev = new FakeAudioRevisionProvider("audio-rev-v1");
        var artifactStorage = new InMemorySyncArtifactStorage();
        var signal = new BookSyncWorkSignal();

        var blockText = "Call me Ishmael. The patient traveller carried a golden lantern through the quiet orchard before sunrise.";
        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [
                new BookTextArtifactBlock(
                    0,
                    blockText,
                    [],
                    [new BookTextSourceSegment(0, blockText.Length, new EpubBookTextSourceLocator(0, "ch1.xhtml", null, 0, blockText.Length))]),
            ]);

        var textRevision = AlignmentRevisions.Text(epub.Id, textInfo)!;
        var docProvider = new FakeDocProvider(new AlignmentDocumentSnapshot(doc, textRevision));
        var generator = new FakeSyncMapGenerator();

        var service = new BookSyncService(
            db,
            assets,
            [new EpubBookTextExtractor()],
            docProvider,
            audioRev,
            generator,
            artifactStorage,
            signal,
            NullLogger<BookSyncService>.Instance);

        // 1. NotStarted initially
        var initial = await service.GetStatusAsync(epub, audio);
        initial.Status.Should().Be("NotStarted");
        initial.SttAvailable.Should().BeTrue();

        // 2. Prepare queues once (single-flight)
        var (queued, accepted1) = await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest(PriorityAudioSeconds: 15));
        accepted1.Should().BeTrue();
        queued.Status.Should().Be("Queued");

        var (queuedAgain, accepted2) = await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest());
        accepted2.Should().BeTrue();
        queuedAgain.Status.Should().Be("Queued");
        (await db.BookSyncAlignments.CountAsync()).Should().Be(1);

        // 3. Worker processes queued job -> Partial -> Ready
        var worked = await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15));
        worked.Should().BeTrue();

        var ready = await service.GetStatusAsync(epub, audio);
        ready.Status.Should().Be("Ready");
        ready.Stale.Should().BeFalse();
        ready.CueCount.Should().Be(2);
        ready.ETag.Should().NotBeNullOrWhiteSpace();

        // 4. Prepare when Ready without Force returns 200 (Accepted=false) without re-queuing
        var (stillReady, accepted3) = await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest());
        accepted3.Should().BeFalse();
        stillReady.Status.Should().Be("Ready");

        // 5. GetMap returns the dense map
        var mapResult = await service.GetMapAsync(epub, audio);
        mapResult.Should().NotBeNull();
        mapResult!.Document.Cues.Should().HaveCount(2);

        // 6. Fast-path AlignmentService.LocateAsync & LocateAudioAsync answer with ZERO STT calls even if STT is unavailable!
        var unavailableTranscriber = new UnavailableTranscriber();
        var alignmentService = new AlignmentService(
            new ThrowingClipCutter(),
            unavailableTranscriber,
            assets,
            [new EpubBookTextExtractor()],
            docProvider,
            new AlignmentOptions(),
            NoOpAiUsageAccountingService.Instance,
            new EfAlignmentAnchorStore(db),
            audioRev,
            NullLogger<AlignmentService>.Instance,
            syncLookup: service);

        var locatedText = await alignmentService.LocateAsync(audio, epub, 2.0);
        locatedText.Located.Should().BeTrue();
        locatedText.Locator!.ResourceHref.Should().Be("ch1.xhtml");
        unavailableTranscriber.Calls.Should().Be(0);

        var locatedAudio = await alignmentService.LocateAudioAsync(
            epub,
            audio,
            "The patient traveller carried a golden lantern through the quiet orchard before sunrise.");
        locatedAudio.Located.Should().BeTrue();
        locatedAudio.Probes.Should().Be(0);
        locatedAudio.PositionSeconds.Should().BeApproximately(5.0, 0.01);
        unavailableTranscriber.Calls.Should().Be(0);

        // 7. Changing audio revision marks sync map stale and GetMap returns null
        audioRev.Revision = "audio-rev-v2";
        var stale = await service.GetStatusAsync(epub, audio);
        stale.Stale.Should().BeTrue();
        (await service.GetMapAsync(epub, audio)).Should().BeNull();

        // 8. Delete removes both row and artifact
        await service.DeleteAsync(epub.Id, audio.Id);
        (await service.GetStatusAsync(epub, audio)).Status.Should().Be("NotStarted");
    }

    [Fact]
    public async Task FileBookSyncArtifactStorage_DeleteForBookAsync_removes_maps_on_the_text_and_the_audio_side()
    {
        var root = Path.Combine(Path.GetTempPath(), $"nostos-sync-delete-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            var storage = new FileBookSyncArtifactStorage(
                new StubWebHostEnvironment(root),
                Options.Create(new FileStorageOptions { BooksRoot = root }));

            var text1 = Guid.NewGuid();
            var text2 = Guid.NewGuid();
            var text3 = Guid.NewGuid();
            var audio1 = Guid.NewGuid();
            var audio2 = Guid.NewGuid();
            var audio3 = Guid.NewGuid();
            foreach (var (text, audio) in new[] { (text1, audio1), (text2, audio1), (text1, audio2), (text3, audio3) })
                await storage.WriteAsync(text, audio, SmallMap(text, audio));

            // The audio side: its maps live under other books' folders.
            await storage.DeleteForBookAsync(audio1);
            (await storage.ReadAsync(text1, audio1)).Should().BeNull();
            (await storage.ReadAsync(text2, audio1)).Should().BeNull();
            (await storage.ReadAsync(text1, audio2)).Should().NotBeNull();
            (await storage.ReadAsync(text3, audio3)).Should().NotBeNull();

            // The text side: every map under its own folder.
            await storage.DeleteForBookAsync(text1);
            (await storage.ReadAsync(text1, audio2)).Should().BeNull();
            (await storage.ReadAsync(text3, audio3)).Should().NotBeNull();
        }
        finally
        {
            if (Directory.Exists(root))
                Directory.Delete(root, recursive: true);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task BookSyncService_job_that_loses_its_row_mid_run_deletes_the_artifact_it_wrote_but_a_superseded_job_keeps_it(bool deleteRow)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var dbOptions = new DbContextOptionsBuilder<NostosDbContext>().UseSqlite(connection).Options;
        await using var db = new NostosDbContext(dbOptions);
        await db.Database.EnsureCreatedAsync();

        var work = new WorkModel { Title = "Emma", NormalizedTitle = "emma", NormalizedAuthor = "austen" };
        var epub = new EBookModel { WorkId = work.Id, Title = "Emma", Author = "Jane Austen" };
        epub.FileDetails.FileName = "emma.epub";
        epub.FileDetails.HasFile = true;
        var audio = new AudioBookModel { WorkId = work.Id, Title = "Emma", Author = "Jane Austen", Duration = "0:02:00" };
        audio.FileDetails.FileName = "emma.m4b";
        audio.FileDetails.HasFile = true;
        db.Works.Add(work);
        db.Books.AddRange(epub, audio);
        await db.SaveChangesAsync();

        var textInfo = new StoredAssetInfo("emma.epub", "application/epub+zip", 1024, "etag-emma", DateTimeOffset.UtcNow);
        var blockText = "Emma Woodhouse, handsome, clever, and rich.";
        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [
                new BookTextArtifactBlock(
                    0,
                    blockText,
                    [],
                    [new BookTextSourceSegment(0, blockText.Length, new EpubBookTextSourceLocator(0, "ch1.xhtml", null, 0, blockText.Length))]),
            ]);
        var artifactStorage = new InMemorySyncArtifactStorage();

        // Runs while the job is working, before its first write: the book (and
        // with it the row) is deleted, or a newer run takes over the row.
        var generator = new FakeSyncMapGenerator(async () =>
        {
            if (deleteRow)
                await db.BookSyncAlignments.ExecuteDeleteAsync();
            else
                await db.BookSyncAlignments.ExecuteUpdateAsync(s => s.SetProperty(r => r.Attempts, r => r.Attempts + 1));
        });

        var service = new BookSyncService(
            db,
            new FakeAssetStorage(textInfo),
            [new EpubBookTextExtractor()],
            new FakeDocProvider(new AlignmentDocumentSnapshot(doc, AlignmentRevisions.Text(epub.Id, textInfo)!)),
            new FakeAudioRevisionProvider("audio-rev"),
            generator,
            artifactStorage,
            new BookSyncWorkSignal(),
            NullLogger<BookSyncService>.Instance);

        await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest());
        await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15));

        var artifact = await artifactStorage.ReadAsync(epub.Id, audio.Id);
        if (deleteRow)
            artifact.Should().BeNull("nothing could ever find or delete a map whose row is gone");
        else
            artifact.Should().NotBeNull("the pair's newer run owns the same path");
    }

    [Fact]
    public async Task BookSyncService_accepts_SMIL_epub_without_stt_provider_and_generates_map_locally()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var dbOptions = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite(connection)
            .Options;

        await using var db = new NostosDbContext(dbOptions);
        await db.Database.EnsureCreatedAsync();

        var work = new WorkModel { Title = "SMIL", NormalizedTitle = "smil", NormalizedAuthor = "tester" };
        var epub = new EBookModel { WorkId = work.Id, Title = "SMIL", Author = "Tester" };
        epub.FileDetails.FileName = "smil.epub";
        epub.FileDetails.HasFile = true;
        var audio = new AudioBookModel { WorkId = work.Id, Title = "SMIL", Author = "Tester", Duration = "0:01:10" };
        audio.FileDetails.FileName = "smil.m4b";
        audio.FileDetails.HasFile = true;
        db.Works.Add(work);
        db.Books.AddRange(epub, audio);
        await db.SaveChangesAsync();

        var document = await new EpubBookTextExtractor()
            .ExtractAsync(new MemoryStream(SmilTestEpub.Create()));
        document.MediaOverlays.Should().NotBeNull();

        var textInfo = new StoredAssetInfo("smil.epub", "application/epub+zip", 2048, "etag-smil", DateTimeOffset.UtcNow);
        var snapshot = new AlignmentDocumentSnapshot(
            document,
            AlignmentRevisions.Text(epub.Id, textInfo)!,
            MediaOverlays: document.MediaOverlays);
        var transcriber = new UnavailableTranscriber();
        var chunkCutter = new ThrowingSyncChunkCutter();
        var generator = new SttSyncMapGenerator(
            chunkCutter,
            transcriber,
            NoOpAiUsageAccountingService.Instance,
            NullLogger<SttSyncMapGenerator>.Instance);
        var artifactStorage = new InMemorySyncArtifactStorage();
        var service = new BookSyncService(
            db,
            new FakeAssetStorage(textInfo),
            [new EpubBookTextExtractor()],
            new FakeDocProvider(snapshot),
            new FakeAudioRevisionProvider("audio-rev-smil"),
            generator,
            artifactStorage,
            new BookSyncWorkSignal(),
            NullLogger<BookSyncService>.Instance);

        // No STT provider is configured and no sync row exists yet. The SMIL
        // EPUB embeds exact Media Overlays, so the first status open builds and
        // persists the Ready map on the spot without any manual prepare.
        var status = await service.GetStatusAsync(epub, audio);
        status.Status.Should().Be("Ready");
        status.SttAvailable.Should().BeTrue();
        status.CompletedChunks.Should().Be(1);
        status.TotalChunks.Should().Be(1);
        status.CueCount.Should().Be(3);
        status.ETag.Should().NotBeNullOrWhiteSpace();
        transcriber.Calls.Should().Be(0);
        chunkCutter.Calls.Should().Be(0);

        var row = await db.BookSyncAlignments.AsNoTracking().SingleAsync();
        row.Status.Should().Be(BookSyncStatus.Ready);
        row.CompletedChunks.Should().Be(1);
        row.CueCount.Should().Be(3);
        row.CompletedAtUtc.Should().NotBeNull();
        row.ArtifactETag.Should().Be(status.ETag);

        var map = await service.GetMapAsync(epub, audio);
        map.Should().NotBeNull();
        map!.Document.Cues.Should().HaveCount(3);
        map.Document.Cues[0].StartMs.Should().Be(1_000);
        map.Document.Cues[2].EndMs.Should().Be(70_000);
        map.Document.IsPartial.Should().BeFalse();

        // A second status read reuses the persisted row and stays Ready.
        var again = await service.GetStatusAsync(epub, audio);
        again.Status.Should().Be("Ready");
        (await db.BookSyncAlignments.CountAsync()).Should().Be(1);

        // Prepare without force sees the Ready map and does not re-queue.
        var (existing, accepted) = await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest());
        accepted.Should().BeFalse();
        existing.Status.Should().Be("Ready");
        (await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15))).Should().BeFalse();
        transcriber.Calls.Should().Be(0);
    }

    [Theory]
    [InlineData(BookSyncStatus.Processing)]
    [InlineData(BookSyncStatus.Partial)]
    public async Task BookSyncService_Prepare_updates_priority_on_in_progress_row_and_persists(BookSyncStatus status)
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var dbOptions = new DbContextOptionsBuilder<NostosDbContext>().UseSqlite(connection).Options;
        await using var db = new NostosDbContext(dbOptions);
        await db.Database.EnsureCreatedAsync();

        var work = new WorkModel { Title = "Emma", NormalizedTitle = "emma", NormalizedAuthor = "austen" };
        var epub = new EBookModel { WorkId = work.Id, Title = "Emma", Author = "Jane Austen" };
        epub.FileDetails.FileName = "emma.epub";
        epub.FileDetails.HasFile = true;
        var audio = new AudioBookModel { WorkId = work.Id, Title = "Emma", Author = "Jane Austen", Duration = "0:10:00" };
        audio.FileDetails.FileName = "emma.m4b";
        audio.FileDetails.HasFile = true;
        db.Works.Add(work);
        db.Books.AddRange(epub, audio);
        await db.SaveChangesAsync();

        var textInfo = new StoredAssetInfo("emma.epub", "application/epub+zip", 1024, "etag-emma", DateTimeOffset.UtcNow);
        var blockText = "Emma Woodhouse, handsome, clever, and rich.";
        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [
                new BookTextArtifactBlock(
                    0,
                    blockText,
                    [],
                    [new BookTextSourceSegment(0, blockText.Length, new EpubBookTextSourceLocator(0, "ch1.xhtml", null, 0, blockText.Length))]),
            ]);
        var textRevision = AlignmentRevisions.Text(epub.Id, textInfo)!;
        var service = new BookSyncService(
            db,
            new FakeAssetStorage(textInfo),
            [new EpubBookTextExtractor()],
            new FakeDocProvider(new AlignmentDocumentSnapshot(doc, textRevision)),
            new FakeAudioRevisionProvider("audio-rev-v1"),
            new FakeSyncMapGenerator(),
            new InMemorySyncArtifactStorage(),
            new BookSyncWorkSignal(),
            NullLogger<BookSyncService>.Instance);

        var originalUpdated = DateTime.UtcNow.AddMinutes(-5);
        db.BookSyncAlignments.Add(new BookSyncAlignmentModel
        {
            TextBookId = epub.Id,
            AudioBookId = audio.Id,
            TextRevision = textRevision,
            AudioRevision = "audio-rev-v1",
            GeneratorVersion = SyncMapSchema.CurrentGeneratorVersion,
            Status = status,
            PriorityAudioSeconds = 15,
            PrioritySpineIndex = 0,
            UpdatedAtUtc = originalUpdated,
        });
        await db.SaveChangesAsync();

        var (result, accepted) = await service.PrepareAsync(
            epub,
            audio,
            new PrepareBookSyncRequest(PriorityAudioSeconds: 75, PrioritySpineIndex: 2));

        accepted.Should().BeTrue();
        result.Status.Should().Be(status.ToString());
        var stored = await db.BookSyncAlignments.AsNoTracking().SingleAsync();
        stored.PriorityAudioSeconds.Should().Be(75);
        stored.PrioritySpineIndex.Should().Be(2);
        stored.UpdatedAtUtc.Should().BeAfter(originalUpdated);

        var (result2, accepted2) = await service.PrepareAsync(
            epub,
            audio,
            new PrepareBookSyncRequest(PrioritySpineIndex: 4));
        accepted2.Should().BeTrue();
        result2.Status.Should().Be(status.ToString());
        stored = await db.BookSyncAlignments.AsNoTracking().SingleAsync();
        stored.PriorityAudioSeconds.Should().BeNull();
        stored.PrioritySpineIndex.Should().Be(4);
        stored.UpdatedAtUtc.Should().BeAfter(originalUpdated);
    }

    [Fact]
    public async Task BookSyncService_wires_dynamic_priority_callback_to_latest_row_values()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var dbOptions = new DbContextOptionsBuilder<NostosDbContext>().UseSqlite(connection).Options;
        await using var db = new NostosDbContext(dbOptions);
        await db.Database.EnsureCreatedAsync();

        var work = new WorkModel { Title = "Two Chapters", NormalizedTitle = "two chapters", NormalizedAuthor = "tester" };
        var epub = new EBookModel { WorkId = work.Id, Title = "Two Chapters", Author = "Tester" };
        epub.FileDetails.FileName = "two.epub";
        epub.FileDetails.HasFile = true;
        var audio = new AudioBookModel { WorkId = work.Id, Title = "Two Chapters", Author = "Tester", Duration = "0:02:00" };
        audio.FileDetails.FileName = "two.m4b";
        audio.FileDetails.HasFile = true;
        db.Works.Add(work);
        db.Books.AddRange(epub, audio);
        await db.SaveChangesAsync();

        var textInfo = new StoredAssetInfo("two.epub", "application/epub+zip", 1024, "etag-two", DateTimeOffset.UtcNow);
        var firstText = new string('a', 100);
        var secondText = new string('b', 100);
        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [
                new BookTextArtifactBlock(
                    0,
                    firstText,
                    [],
                    [new BookTextSourceSegment(0, firstText.Length, new EpubBookTextSourceLocator(0, "ch1.xhtml", null, 0, firstText.Length))]),
                new BookTextArtifactBlock(
                    1,
                    secondText,
                    [],
                    [new BookTextSourceSegment(0, secondText.Length, new EpubBookTextSourceLocator(1, "ch2.xhtml", null, 0, secondText.Length))]),
            ]);
        var textRevision = AlignmentRevisions.Text(epub.Id, textInfo)!;

        double? fromAudio = null;
        double? fromSpine = null;
        var generator = new FakeSyncMapGenerator(
            onContext: async context =>
            {
                context.GetCurrentPriorityAudioSeconds.Should().NotBeNull();

                await db.BookSyncAlignments.ExecuteUpdateAsync(s => s
                    .SetProperty(r => r.PriorityAudioSeconds, 321.0)
                    .SetProperty(r => r.PrioritySpineIndex, (int?)null));
                fromAudio = await context.GetCurrentPriorityAudioSeconds!(default);

                await db.BookSyncAlignments.ExecuteUpdateAsync(s => s
                    .SetProperty(r => r.PriorityAudioSeconds, (double?)null)
                    .SetProperty(r => r.PrioritySpineIndex, 1));
                fromSpine = await context.GetCurrentPriorityAudioSeconds!(default);
            });

        var service = new BookSyncService(
            db,
            new FakeAssetStorage(textInfo),
            [new EpubBookTextExtractor()],
            new FakeDocProvider(new AlignmentDocumentSnapshot(doc, textRevision)),
            new FakeAudioRevisionProvider("audio-rev"),
            generator,
            new InMemorySyncArtifactStorage(),
            new BookSyncWorkSignal(),
            NullLogger<BookSyncService>.Instance);

        await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest(PriorityAudioSeconds: 15));
        (await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15))).Should().BeTrue();

        fromAudio.Should().Be(321.0);
        fromSpine.Should().BeApproximately(60.0, 0.01);
    }

    private sealed class ThrowingSyncChunkCutter : ISyncAudioChunkCutter
    {
        public int Calls { get; private set; }

        public Task<AudioClip> CutRangeAsync(
            AudioBookModel book,
            double startSeconds,
            double durationSeconds,
            CancellationToken ct = default)
        {
            Calls++;
            throw new InvalidOperationException("Sync chunk cutter must not be called for SMIL maps.");
        }
    }

    private static SyncMapDocument SmallMap(Guid text, Guid audio) => new(
        SyncMapSchema.CurrentVersion,
        text,
        audio,
        "text-rev",
        "audio-rev",
        SyncMapSchema.CurrentGeneratorVersion,
        IsPartial: false,
        TotalAudioSeconds: 60,
        CoverageRatio: 1,
        Cues: [new SyncMapCue(0, 1000, 0, "ch1.xhtml", 0, 10, 0, 10, 0.99)],
        Gaps: []);

    [Fact]
    public async Task AddBookSyncAlignments_migration_applies_cleanly_to_sqlite_file_and_cascades_on_book_delete()
    {
        var dbPath = Path.Combine(Path.GetTempPath(), $"nostos-sync-mig-{Guid.NewGuid():N}.db");
        try
        {
            var options = new DbContextOptionsBuilder<NostosDbContext>()
                .UseSqlite(
                    $"Data Source={dbPath}",
                    sqlite => sqlite.MigrationsAssembly(typeof(Nostos.Backend.Migrations.AddBookSyncAlignments).Assembly.FullName))
                .Options;

            // Prepare a real SQLite DB at the schema immediately preceding AddBookSyncAlignments.
            await using (var setup = new NostosDbContext(options))
            {
                await setup.Database.EnsureCreatedAsync();
                await setup.Database.ExecuteSqlRawAsync("DROP TABLE \"BookSyncAlignments\"");
                var history = setup.GetService<IHistoryRepository>();
                await setup.Database.ExecuteSqlRawAsync(history.GetCreateScript());
                foreach (var id in setup.Database.GetMigrations().Where(id => !id.EndsWith("AddBookSyncAlignments", StringComparison.Ordinal)))
                {
                    await setup.Database.ExecuteSqlRawAsync(history.GetInsertScript(new HistoryRow(id, "10.0.0")));
                }
            }

            SqliteConnection.ClearAllPools();

            await using (var db = new NostosDbContext(options))
            {
                await db.Database.MigrateAsync();

                // Verify table and cascade delete behavior on a real migrated SQLite file.
                var work = new WorkModel { Title = "Dune", NormalizedTitle = "dune", NormalizedAuthor = "herbert" };
                var epub = new EBookModel { WorkId = work.Id, Title = "Dune", Author = "Frank Herbert" };
                var audio = new AudioBookModel { WorkId = work.Id, Title = "Dune", Author = "Frank Herbert" };
                db.Works.Add(work);
                db.Books.AddRange(epub, audio);
                await db.SaveChangesAsync();

                db.BookSyncAlignments.Add(new BookSyncAlignmentModel
                {
                    TextBookId = epub.Id,
                    AudioBookId = audio.Id,
                    TextRevision = "rev-t",
                    AudioRevision = "rev-a",
                    GeneratorVersion = SyncMapSchema.CurrentGeneratorVersion,
                    Status = BookSyncStatus.Ready,
                });
                await db.SaveChangesAsync();

                (await db.BookSyncAlignments.CountAsync()).Should().Be(1);

                // Deleting the audiobook cascades and removes the sync alignment row.
                db.Books.Remove(audio);
                await db.SaveChangesAsync();
                (await db.BookSyncAlignments.CountAsync()).Should().Be(0);

                // Verify clean Down() migration back to previous revision.
                var migrator = db.GetService<IMigrator>();
                await migrator.MigrateAsync("20261122090732_AddTopicKinds");
            }
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (File.Exists(dbPath))
                File.Delete(dbPath);
        }
    }

    [Fact]
    public async Task BookSyncService_probes_and_backfills_missing_audiobook_duration()
    {
        await using var conn = new SqliteConnection("DataSource=:memory:");
        await conn.OpenAsync();
        var dbOptions = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite(conn)
            .Options;
        await using var db = new NostosDbContext(dbOptions);
        await db.Database.EnsureCreatedAsync();

        var work = new WorkModel { Title = "Dialogues and Essays", NormalizedTitle = "dialogues and essays", NormalizedAuthor = "seneca" };
        var epub = new EBookModel { WorkId = work.Id, Title = "Dialogues and Essays", Author = "Seneca" };
        epub.FileDetails.FileName = "seneca.epub";
        epub.FileDetails.HasFile = true;

        var audio = new AudioBookModel { WorkId = work.Id, Title = "Dialogues and Essays", Author = "Seneca", Duration = null };
        audio.FileDetails.FileName = "seneca.m4b";
        audio.FileDetails.HasFile = true;

        db.Works.Add(work);
        db.Books.AddRange(epub, audio);
        await db.SaveChangesAsync();

        var textInfo = new StoredAssetInfo("seneca.epub", "application/epub+zip", 1024, "etag-epub-v1", DateTimeOffset.UtcNow);
        var assets = new FakeAssetStorage(textInfo);
        var audioRev = new FakeAudioRevisionProvider("audio-rev-v1");
        var artifactStorage = new InMemorySyncArtifactStorage();
        var signal = new BookSyncWorkSignal();

        var blockText = "One thing alone can bring us peace, an agreement to treat one another with kindness.";
        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [
                new BookTextArtifactBlock(
                    0,
                    blockText,
                    [],
                    [new BookTextSourceSegment(0, blockText.Length, new EpubBookTextSourceLocator(0, "ch1.xhtml", null, 0, blockText.Length))]),
            ]);

        var textRevision = AlignmentRevisions.Text(epub.Id, textInfo)!;
        var docProvider = new FakeDocProvider(new AlignmentDocumentSnapshot(doc, textRevision));
        var generator = new FakeSyncMapGenerator();
        var probeCount = 0;
        var resolver = new StubDurationResolver(_ =>
        {
            probeCount++;
            return 3723.0;
        });

        var service = new BookSyncService(
            db,
            assets,
            [new EpubBookTextExtractor()],
            docProvider,
            audioRev,
            generator,
            artifactStorage,
            signal,
            NullLogger<BookSyncService>.Instance,
            resolver);

        var (queued, accepted) = await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest(PriorityAudioSeconds: 120));
        accepted.Should().BeTrue();
        queued.Status.Should().Be("Queued");
        probeCount.Should().Be(1);

        // Duration was backfilled in memory and in the DB so the worker won't have to re-probe.
        audio.Duration.Should().Be("01:02:03");
        var persisted = await db.Books.AsNoTracking().OfType<AudioBookModel>().SingleAsync(b => b.Id == audio.Id);
        persisted.Duration.Should().Be("01:02:03");

        var worked = await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15));
        worked.Should().BeTrue();
        probeCount.Should().Be(1);

        var ready = await service.GetStatusAsync(epub, audio);
        ready.Status.Should().Be("Ready");
    }

    private sealed class StubDurationResolver(Func<AudioBookModel, double?> resolve) : IAlignmentAudioDurationResolver
    {
        public Task<double?> ResolveSecondsAsync(AudioBookModel book, CancellationToken ct = default) =>
            Task.FromResult(resolve(book));
    }

    private sealed class CaptureHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            respond(request);
    }

    private sealed class SingleClientFactory(HttpClient client) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => client;
    }

    private sealed class StaticResolver(EffectiveAiProviderConfig stt) : IAiProviderConfigResolver
    {
        public Task<EffectiveAiProviderConfig> GetEffectiveLlmAsync(CancellationToken ct = default) => throw new NotImplementedException();
        public Task<EffectiveAiProviderConfig> GetEffectiveSttAsync(CancellationToken ct = default) => Task.FromResult(stt);
    }

    private sealed class StubWebHostEnvironment(string root) : IWebHostEnvironment
    {
        public string ApplicationName { get; set; } = "Test";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = root;
        public string EnvironmentName { get; set; } = "Testing";
        public string ContentRootPath { get; set; } = root;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private sealed class FakeAssetStorage(StoredAssetInfo info) : IBookAssetStorage
    {
        public Task<string> SaveBookFileAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<string> AdoptBookFileAsync(Guid bookId, string sourcePath, string fileName, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<StoredAssetInfo?> GetBookFileInfoAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(info);
        public Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<bool> DeleteBookFileAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult(false);
        public Task DeleteBookFilesAsync(Guid bookId, CancellationToken ct = default) =>
            Task.CompletedTask;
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
        public Task<bool> DeleteCoverAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult(false);
    }

    private sealed class FakeAudioRevisionProvider(string rev) : IAlignmentAudioRevisionProvider
    {
        public string Revision { get; set; } = rev;
        public Task<string?> GetAsync(AudioBookModel book, CancellationToken ct = default) =>
            Task.FromResult<string?>(Revision);
    }

    private sealed class FakeDocProvider(AlignmentDocumentSnapshot snapshot) : IAlignmentDocumentProvider
    {
        public Task<AlignmentDocumentSnapshot> GetAsync(Guid bookId, IBookAssetStorage storage, IBookTextExtractor extractor, CancellationToken ct = default) =>
            Task.FromResult(snapshot);
    }

    [Fact]
    public async Task BookSyncService_failed_run_keeps_serving_its_partial_map_and_the_next_run_resumes_it()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        await using var db = new NostosDbContext(
            new DbContextOptionsBuilder<NostosDbContext>().UseSqlite(connection).Options);
        await db.Database.EnsureCreatedAsync();

        var work = new WorkModel { Title = "Emma", NormalizedTitle = "emma", NormalizedAuthor = "austen" };
        var epub = new EBookModel { WorkId = work.Id, Title = "Emma", Author = "Jane Austen" };
        epub.FileDetails.FileName = "emma.epub";
        epub.FileDetails.HasFile = true;
        var audio = new AudioBookModel { WorkId = work.Id, Title = "Emma", Author = "Jane Austen", Duration = "0:20:00" };
        audio.FileDetails.FileName = "emma.m4b";
        audio.FileDetails.HasFile = true;
        db.Works.Add(work);
        db.Books.AddRange(epub, audio);
        await db.SaveChangesAsync();

        var textInfo = new StoredAssetInfo("emma.epub", "application/epub+zip", 1024, "etag-emma", DateTimeOffset.UtcNow);
        var doc = new BookTextExtractedDocument(BookTextSourceFormat.Epub, []);
        var resume = new SyncMapResumeState(300, [0], "emma 0 500");
        var generator = new InterruptedSyncMapGenerator(resume);
        var service = new BookSyncService(
            db,
            new FakeAssetStorage(textInfo),
            [new EpubBookTextExtractor()],
            new FakeDocProvider(new AlignmentDocumentSnapshot(doc, AlignmentRevisions.Text(epub.Id, textInfo)!)),
            new FakeAudioRevisionProvider("audio-rev"),
            generator,
            new InMemorySyncArtifactStorage(),
            new BookSyncWorkSignal(),
            NullLogger<BookSyncService>.Instance);

        generator.AfterHeartbeat = async () =>
        {
            (await service.GetStatusAsync(epub, audio)).Status
                .Should().Be("Partial", "progress without a new map must not hide the published one");
        };

        await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest());
        await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15));

        var failed = await service.GetStatusAsync(epub, audio);
        failed.Status.Should().Be("Failed");
        failed.ErrorCode.Should().Be(SttErrorCodes.RateLimited);
        var map = await service.GetMapAsync(epub, audio);
        map!.Document.Cues.Should().HaveCount(1);
        map.Document.Resume.Should().BeNull("the transcript stays on the server");

        await service.PrepareAsync(epub, audio, new PrepareBookSyncRequest(Force: true));
        await service.ProcessNextQueuedAsync(TimeSpan.FromMinutes(15));
        generator.Resumes.Should().HaveCount(2);
        generator.Resumes[0].Should().BeNull();
        generator.Resumes[1].Should().BeEquivalentTo(resume);
    }

    /// <summary>Publishes one partial map, reports without a map, then hits the rate limit.</summary>
    private sealed class InterruptedSyncMapGenerator(SyncMapResumeState resume) : ISyncMapGenerator
    {
        public List<SyncMapResumeState?> Resumes { get; } = [];
        public Func<Task>? AfterHeartbeat { get; set; }
        public string GeneratorVersion => SyncMapSchema.CurrentGeneratorVersion;
        public Task<bool> IsAvailableAsync(CancellationToken ct = default) => Task.FromResult(true);

        public async Task GenerateAsync(
            SyncMapGenerationContext context,
            Func<SyncMapProgressUpdate, CancellationToken, Task> onProgress,
            CancellationToken ct = default)
        {
            Resumes.Add(context.Resume);
            await onProgress(new SyncMapProgressUpdate(1, 4, new SyncMapDocument(
                SyncMapSchema.CurrentVersion, context.TextBook.Id, context.AudioBook.Id,
                context.TextRevision, context.AudioRevision, GeneratorVersion,
                IsPartial: true, context.TotalAudioSeconds, 0.9,
                Cues: [new SyncMapCue(1000, 4000, 0, "ch1.xhtml", 0, 16, 0, 16, 0.95)],
                Gaps: [], Resume: resume)), ct);
            await onProgress(new SyncMapProgressUpdate(1, 4, null), ct);
            if (AfterHeartbeat is not null) await AfterHeartbeat();
            throw SttException.RateLimited();
        }
    }

    private sealed class InMemorySyncArtifactStorage : IBookSyncArtifactStorage
    {
        private readonly Dictionary<(Guid, Guid), SyncMapDocument> _store = [];

        public Task<string> WriteAsync(Guid textBookId, Guid audioBookId, SyncMapDocument document, CancellationToken ct = default)
        {
            _store[(textBookId, audioBookId)] = document;
            return Task.FromResult($"etag-{document.Cues.Count}-{(document.IsPartial ? "p" : "r")}");
        }

        public Task<SyncMapDocument?> ReadAsync(Guid textBookId, Guid audioBookId, CancellationToken ct = default) =>
            Task.FromResult(_store.TryGetValue((textBookId, audioBookId), out var doc) ? doc : null);

        public Task DeleteAsync(Guid textBookId, Guid audioBookId, CancellationToken ct = default)
        {
            _store.Remove((textBookId, audioBookId));
            return Task.CompletedTask;
        }

        public Task DeleteForBookAsync(Guid bookId, CancellationToken ct = default) => Task.CompletedTask;
    }

    private sealed class FakeSyncMapGenerator(
        Func<Task>? beforeFirstProgress = null,
        Func<SyncMapGenerationContext, Task>? onContext = null) : ISyncMapGenerator
    {
        public string GeneratorVersion => SyncMapSchema.CurrentGeneratorVersion;
        public Task<bool> IsAvailableAsync(CancellationToken ct = default) => Task.FromResult(true);

        public async Task GenerateAsync(
            SyncMapGenerationContext context,
            Func<SyncMapProgressUpdate, CancellationToken, Task> onProgress,
            CancellationToken ct = default)
        {
            var partialDoc = new SyncMapDocument(
                SyncMapSchema.CurrentVersion,
                context.TextBook.Id,
                context.AudioBook.Id,
                context.TextRevision,
                context.AudioRevision,
                GeneratorVersion,
                IsPartial: true,
                TotalAudioSeconds: context.TotalAudioSeconds,
                CoverageRatio: 0.5,
                Cues: [new SyncMapCue(1000, 4000, 0, "ch1.xhtml", 0, 16, 0, 16, 0.95)],
                Gaps: []);

            if (beforeFirstProgress is not null)
                await beforeFirstProgress();

            if (onContext is not null)
                await onContext(context);

            await onProgress(new SyncMapProgressUpdate(1, 2, partialDoc), ct);

            var readyDoc = partialDoc with
            {
                IsPartial = false,
                CoverageRatio = 0.95,
                Cues =
                [
                    new SyncMapCue(1000, 4000, 0, "ch1.xhtml", 0, 16, 0, 16, 0.95),
                    new SyncMapCue(5000, 9000, 0, "ch1.xhtml", 17, 105, 17, 105, 0.96),
                ],
            };

            await onProgress(new SyncMapProgressUpdate(2, 2, readyDoc), ct);
        }
    }

    private sealed class UnavailableTranscriber : IAlignmentTranscriber
    {
        public int Calls { get; private set; }
        public Task<bool> IsAvailableAsync(CancellationToken ct = default) => Task.FromResult(false);

        public Task<SttResult> TranscribeWithTimestampsAsync(Stream audio, string fileName, string? contentType, string? languageHint, CancellationToken ct = default)
        {
            Calls++;
            throw new InvalidOperationException("STT must not be called for SMIL maps.");
        }

        public Task<SttResult> TranscribeAsync(Stream audio, string fileName, string? contentType, string? languageHint, CancellationToken ct = default)
        {
            Calls++;
            throw new InvalidOperationException("STT must not be called when sync map fast-path matches.");
        }
    }

    private sealed class ThrowingClipCutter : IAudioClipCutter
    {
        public Task<AudioClip> CutAsync(AudioBookModel book, double positionSeconds, double clipSeconds, CancellationToken ct = default) =>
            throw new InvalidOperationException("Clip cutter must not be called when sync map fast-path matches.");
    }
}
