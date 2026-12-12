using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Ruelle;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Full-host HTTP integration tests for Ruelle OS Sync Protocol v1 (<c>/ruelle/v1</c>):
/// pairing via Nostos's shared device approval flow, library listing and HTTP Range
/// file downloads, Nostos Topics &amp; TopicKinds sync with Unicode NFC deduplication
/// and UUID remapping, highlights/margin-notes sync into Nostos <see cref="NoteModel"/>
/// and Carrel's <c>@</c> quote palette (including conflict merging and deletion), and
/// automatic two-way reading progress synchronization.
/// </summary>
public sealed class RuelleSyncEndpointTests : IClassFixture<LibraryEndpointFactory>
{
    private readonly LibraryEndpointFactory _factory;

    public RuelleSyncEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    [Fact]
    public async Task Pairing_via_ruelle_v1_uses_shared_approval_flow_and_authenticates_bearer_token()
    {
        var unauth = await Client.GetAsync("/ruelle/v1/library");
        unauth.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        var startResp = await Client.PostAsJsonAsync("/ruelle/v1/pair/start", new
        {
            device_name = "Kobo Libra Colour",
            device_pubkey = "ed25519:ruelle-test-pubkey",
        });
        startResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await startResp.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;
        var expiresAt = started.GetProperty("expires_at").GetString()!;
        DateTimeOffset.TryParse(expiresAt, out _).Should().BeTrue("expires_at must be ISO-8601 UTC");

        var pending = await Client.GetFromJsonAsync<JsonElement>($"/ruelle/v1/pair/{pairId}");
        pending.GetProperty("status").GetString().Should().Be("pending");
        pending.TryGetProperty("token", out _).Should().BeFalse();

        // Approve on the same Settings -> Devices / /pair endpoint used by Carrel
        var approve = await Client.PostAsync($"/api/carrel/pairing/{code}/approve", null);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);

        var poll = await Client.GetFromJsonAsync<JsonElement>($"/ruelle/v1/pair/{pairId}");
        poll.GetProperty("status").GetString().Should().Be("approved");
        var token = poll.GetProperty("token").GetString()!;
        token.Should().NotBeNullOrWhiteSpace();

        // Listed in Settings -> Devices alongside Carrel devices
        var devices = await Client.GetFromJsonAsync<JsonElement>("/api/carrel/devices");
        devices.GetProperty("devices").EnumerateArray()
            .Should().Contain(d => d.GetProperty("name").GetString() == "Kobo Libra Colour");

        // Authenticated request succeeds
        var authed = AuthedClient(token);
        var libResp = await authed.GetAsync("/ruelle/v1/library");
        libResp.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Library_lists_books_with_sha256_and_supports_resumable_http_range_downloads()
    {
        var token = await PairRuelleDeviceAsync("Kobo Clara BW");
        var authed = AuthedClient(token);

        var book = await CreateBookAsync("Meditations (Ruelle Range Test)", "Marcus Aurelius");
        var payload = Encoding.UTF8.GetBytes("PK\x03\x04dummy-epub-content-for-range-download-verification-1234567890");
        var expectedSha = Convert.ToHexStringLower(SHA256.HashData(payload));

        using (var scope = _factory.Services.CreateScope())
        {
            var storage = scope.ServiceProvider.GetRequiredService<IBookAssetStorage>();
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            await using var ms = new MemoryStream(payload);
            var savedName = await storage.SaveBookFileAsync(book.Id, ms, "meditations.epub");
            var row = await db.Books.SingleAsync(b => b.Id == book.Id);
            row.FileDetails.HasFile = true;
            row.FileDetails.FileName = savedName;
            await db.SaveChangesAsync();
        }

        var lib = await authed.GetFromJsonAsync<JsonElement>("/ruelle/v1/library");
        var entry = lib.GetProperty("books").EnumerateArray()
            .Single(b => b.GetProperty("book_id").GetString() == book.Id.ToString("D"));
        entry.GetProperty("title").GetString().Should().Be("Meditations (Ruelle Range Test)");
        entry.GetProperty("format").GetString().Should().Be("epub");
        entry.GetProperty("file_size").GetInt64().Should().Be(payload.Length);
        entry.GetProperty("file_sha256").GetString().Should().Be(expectedSha);

        // Resumable Range request (second half of file)
        using var rangeReq = new HttpRequestMessage(HttpMethod.Get, $"/ruelle/v1/books/{book.Id:D}/file");
        rangeReq.Headers.Range = new RangeHeaderValue(16, null);
        var rangeResp = await authed.SendAsync(rangeReq);
        rangeResp.StatusCode.Should().Be(HttpStatusCode.PartialContent);
        var tailBytes = await rangeResp.Content.ReadAsByteArrayAsync();
        tailBytes.Should().Equal(payload[16..]);
    }

    [Fact]
    public async Task Library_caches_file_sha256_and_recomputes_it_when_the_stored_file_changes()
    {
        var token = await PairRuelleDeviceAsync("Kobo Hash Cache");
        var authed = AuthedClient(token);
        var book = await CreateBookAsync("Letters (Ruelle Hash Cache Test)", "Seneca");
        var first = Encoding.UTF8.GetBytes("PK\x03\x04first-edition-bytes");
        await StoreBookFileAsync(book.Id, first);

        (await LibraryEntryAsync(authed, book.Id)).GetProperty("file_sha256").GetString()
            .Should().Be(Convert.ToHexStringLower(SHA256.HashData(first)));

        // A cached hash for the same stored file is served without rehashing.
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var row = await db.RuelleBookFileHashes.SingleAsync(h => h.BookId == book.Id);
            row.FileLength.Should().Be(first.Length);
            row.Sha256 = new string('a', 64);
            await db.SaveChangesAsync();
        }

        (await LibraryEntryAsync(authed, book.Id)).GetProperty("file_sha256").GetString()
            .Should().Be(new string('a', 64));

        // Replacing the file changes its storage identity, so the stale row is recomputed.
        var second = Encoding.UTF8.GetBytes("PK\x03\x04second-edition-bytes-longer");
        await StoreBookFileAsync(book.Id, second);

        var entry = await LibraryEntryAsync(authed, book.Id);
        entry.GetProperty("file_size").GetInt64().Should().Be(second.Length);
        entry.GetProperty("file_sha256").GetString()
            .Should().Be(Convert.ToHexStringLower(SHA256.HashData(second)));
    }

    [Fact]
    public async Task Library_lists_uncached_books_without_sha256_once_the_hash_budget_is_spent()
    {
        var token = await PairRuelleDeviceAsync("Kobo Hash Budget");
        var authed = AuthedClient(token);
        var book = await CreateBookAsync("Discourses (Ruelle Hash Budget Test)", "Epictetus");
        var payload = Encoding.UTF8.GetBytes("PK\x03\x04budget-bytes");
        await StoreBookFileAsync(book.Id, payload);

        var budget = RuelleSyncService.FileHashBudget;
        RuelleSyncService.FileHashBudget = TimeSpan.Zero;
        try
        {
            var entry = await LibraryEntryAsync(authed, book.Id);
            entry.GetProperty("file_size").GetInt64().Should().Be(payload.Length);
            entry.GetProperty("file_sha256").GetString().Should().BeEmpty();
        }
        finally
        {
            RuelleSyncService.FileHashBudget = budget;
        }

        // The next request, with budget, hashes and caches it.
        (await LibraryEntryAsync(authed, book.Id)).GetProperty("file_sha256").GetString()
            .Should().Be(Convert.ToHexStringLower(SHA256.HashData(payload)));
    }

    private async Task StoreBookFileAsync(Guid bookId, byte[] payload)
    {
        using var scope = _factory.Services.CreateScope();
        var storage = scope.ServiceProvider.GetRequiredService<IBookAssetStorage>();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        await using var ms = new MemoryStream(payload);
        var savedName = await storage.SaveBookFileAsync(bookId, ms, "book.epub");
        var row = await db.Books.SingleAsync(b => b.Id == bookId);
        row.FileDetails.HasFile = true;
        row.FileDetails.FileName = savedName;
        await db.SaveChangesAsync();
    }

    private static async Task<JsonElement> LibraryEntryAsync(HttpClient authed, Guid bookId)
    {
        var lib = await authed.GetFromJsonAsync<JsonElement>("/ruelle/v1/library");
        return lib.GetProperty("books").EnumerateArray()
            .Single(b => b.GetProperty("book_id").GetString() == bookId.ToString("D"));
    }

    [Fact]
    public async Task Topics_sync_returns_kinds_creates_new_topics_and_remaps_case_duplicates()
    {
        var token = await PairRuelleDeviceAsync("Kobo Topics Reader");
        var authed = AuthedClient(token);

        // Seed an existing Nostos topic to test canonical UUID remapping
        Guid canonicalStoicismId;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var existing = await db.Topics.FirstOrDefaultAsync(t => t.NormalizedName == "STOICISM");
            if (existing is null)
            {
                existing = new TopicModel
                {
                    Id = Guid.NewGuid(),
                    Topic = "Stoicism",
                    KindId = TopicKindModel.IdeaId,
                    KindSource = TopicKindSources.Reader,
                };
                db.Topics.Add(existing);
                await db.SaveChangesAsync();
            }
            canonicalStoicismId = existing.Id;
        }

        var localDupId = Guid.NewGuid().ToString("D");
        var freshTopicId = Guid.NewGuid().ToString("D");
        var uniqueName = $"Inner Citadel {Guid.NewGuid():N}"[..24];

        var resp = await authed.PostAsJsonAsync("/ruelle/v1/topics/sync", new
        {
            since = (string?)null,
            kinds_cursor = (string?)null,
            topics_upserted = new object[]
            {
                new
                {
                    topic_id = localDupId,
                    name = "  stoicism ",
                    normalized_name = "STOICISM",
                    description = "Hellenistic philosophy of virtue",
                    kind_id = TopicKindModel.IdeaId.ToString("D"),
                    kind_source = "reader",
                    updated_at = "2026-12-07T05:00:00Z",
                    deleted = false,
                },
                new
                {
                    topic_id = freshTopicId,
                    name = uniqueName,
                    normalized_name = TopicModel.NormalizeName(uniqueName),
                    description = "Created offline on Kobo",
                    kind_id = TopicKindModel.IdeaId.ToString("D"),
                    kind_source = "reader",
                    updated_at = "2026-12-07T05:01:00Z",
                    deleted = false,
                },
            },
        });

        resp.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await resp.Content.ReadFromJsonAsync<JsonElement>();

        body.GetProperty("topic_kinds").GetArrayLength().Should().BeGreaterThanOrEqualTo(6);
        body.GetProperty("remapped_ids").GetProperty(localDupId).GetString()
            .Should().Be(canonicalStoicismId.ToString("D"));

        var topics = body.GetProperty("topics").EnumerateArray().ToList();
        topics.Should().Contain(t => t.GetProperty("topic_id").GetString() == freshTopicId
            && t.GetProperty("name").GetString() == uniqueName
            && t.GetProperty("kind_id").GetString() == TopicKindModel.IdeaId.ToString("D"));
    }

    [Fact]
    public async Task Annotations_flow_into_nostos_notes_topics_carrel_quote_palette_and_merge_conflicts_losslessly()
    {
        var token = await PairRuelleDeviceAsync("Kobo Annotations Reader");
        var authed = AuthedClient(token);

        var book = await CreateBookAsync("Enchiridion (Ruelle Sync)", "Epictetus");
        var noteId = Guid.NewGuid().ToString("D");
        var topicName = $"Ataraxia {Guid.NewGuid():N}"[..16];

        // 1. Push highlight + margin note with [[Topic]] wikilink from Ruelle
        var pushResp = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Some things are in our control and others not.",
                    content = $"Core dichotomy of control in [[{topicName}]].",
                    highlight_colour = "sage",
                    cfi_range = "epubcfi(/6/2!/4/2,/1:0,/1:46)",
                    source_anchor_kind = "epub_cfi",
                    source_anchor_value = "epubcfi(/6/2!/4/2,/1:0)",
                    topic_ids = Array.Empty<string>(),
                    created_at = "2026-12-07T05:10:00Z",
                    updated_at = "2026-12-07T05:10:00Z",
                },
            },
        });
        pushResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var pushBody = await pushResp.Content.ReadFromJsonAsync<JsonElement>();
        var synced = pushBody.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        synced.GetProperty("highlight_colour").GetString().Should().Be("sage");
        synced.GetProperty("topic_ids").GetArrayLength().Should().Be(1);

        // 2. Verify it landed natively in Nostos Notes + NoteTopics
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var dbNote = await db.Notes.Include(n => n.NoteTopics).ThenInclude(nt => nt.Topic)
                .SingleAsync(n => n.Id == Guid.Parse(noteId));
            dbNote.SelectedText.Should().Be("Some things are in our control and others not.");
            dbNote.HighlightColour.Should().Be("sage");
            dbNote.CfiRange.Should().Be("epubcfi(/6/2!/4/2,/1:0,/1:46)");
            dbNote.NoteTopics.Select(nt => nt.Topic.Topic).Should().Contain(topicName);
        }

        // 3. Verify the Ruelle highlight is immediately available in Carrel's @ quote palette feed!
        var carrelLibrary = await authed.GetFromJsonAsync<JsonElement>("/carrel/v1/library?since=0");
        carrelLibrary.GetProperty("items").EnumerateArray()
            .Should().Contain(item => item.GetProperty("id").GetString() == noteId);

        // 4. Simulate concurrent edit in Nostos web UI + offline edit on Ruelle -> lossless merge
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var dbNote = await db.Notes.SingleAsync(n => n.Id == Guid.Parse(noteId));
            dbNote.Content = $"Web edit referencing [[{topicName}]].";
            dbNote.UpdatedAt = DateTime.UtcNow.AddMinutes(5);
            await db.SaveChangesAsync();
        }

        var conflictResp = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Some things are in our control and others not.",
                    content = $"Offline Kobo reflection on [[{topicName}]].",
                    highlight_colour = "blue",
                    cfi_range = "epubcfi(/6/2!/4/2,/1:0,/1:46)",
                    source_anchor_kind = "epub_cfi",
                    topic_ids = Array.Empty<string>(),
                    created_at = "2026-12-07T05:10:00Z",
                    updated_at = "2026-12-07T05:12:00Z",
                    base_updated_at = "2026-12-07T05:10:00Z",
                },
            },
        });
        conflictResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var mergedBody = await conflictResp.Content.ReadFromJsonAsync<JsonElement>();
        var merged = mergedBody.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        var mergedContent = merged.GetProperty("content").GetString()!;
        mergedContent.Should().Contain("Web edit referencing");
        mergedContent.Should().Contain("Offline Kobo reflection");
        mergedContent.Should().Contain("--- Merged from Ruelle (");

        // 5. Soft-delete on Ruelle removes the note cleanly
        var delResp = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    deleted_at = "2026-12-07T06:00:00Z",
                },
            },
        });
        delResp.StatusCode.Should().Be(HttpStatusCode.OK);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            (await db.Notes.AnyAsync(n => n.Id == Guid.Parse(noteId))).Should().BeFalse();
        }
    }

    [Fact]
    public async Task Progress_sync_updates_nostos_reading_position_and_pulls_newer_web_progress()
    {
        var token = await PairRuelleDeviceAsync("Kobo Progress Reader");
        var authed = AuthedClient(token);

        var bookA = await CreateBookAsync("Book A (Ruelle Leads)", "Author A");
        var bookB = await CreateBookAsync("Book B (Nostos Web Leads)", "Author B");

        var webTime = DateTime.UtcNow.AddMinutes(10);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var rowB = await db.Books.SingleAsync(b => b.Id == bookB.Id);
            rowB.Progress.LastLocation = "epubcfi(/6/18!/4/10,/1:0)";
            rowB.Progress.ProgressPercent = 72;
            rowB.Progress.LastReadAt = webTime;
            await db.SaveChangesAsync();
        }

        var ruelleTime = DateTime.UtcNow.AddMinutes(2).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
        var resp = await authed.PostAsJsonAsync("/ruelle/v1/progress/sync", new
        {
            since = (string?)null,
            entries = new object[]
            {
                new
                {
                    book_id = bookA.Id.ToString("D"),
                    locator = "epubcfi(/6/10!/4/4,/1:0)",
                    percent = 41.0,
                    reading_status = "reading",
                    updated_at = ruelleTime,
                },
                new
                {
                    book_id = bookB.Id.ToString("D"),
                    locator = "epubcfi(/6/4!/4/2,/1:0)",
                    percent = 15.0,
                    reading_status = "reading",
                    updated_at = "2026-01-01T00:00:00Z", // Older than Nostos web progress
                },
            },
        });
        resp.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await resp.Content.ReadFromJsonAsync<JsonElement>();
        var entries = body.GetProperty("entries").EnumerateArray().ToList();

        // Book A updated in Nostos from Ruelle
        var outA = entries.Single(e => e.GetProperty("book_id").GetString() == bookA.Id.ToString("D"));
        outA.GetProperty("locator").GetString().Should().Be("epubcfi(/6/10!/4/4,/1:0)");
        outA.GetProperty("percent").GetDouble().Should().Be(41);
        outA.GetProperty("reading_status").GetString().Should().Be("reading");

        // Book B preserved newer Nostos web reader progress and returned it to Ruelle
        var outB = entries.Single(e => e.GetProperty("book_id").GetString() == bookB.Id.ToString("D"));
        outB.GetProperty("locator").GetString().Should().Be("epubcfi(/6/18!/4/10,/1:0)");
        outB.GetProperty("percent").GetDouble().Should().Be(72);

        // Verify persisted in Nostos DB
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var rowA = await db.Books.AsNoTracking().SingleAsync(b => b.Id == bookA.Id);
            rowA.Progress.LastLocation.Should().Be("epubcfi(/6/10!/4/4,/1:0)");
            rowA.Progress.ProgressPercent.Should().Be(41);
        }
    }

    [Fact]
    public async Task Progress_sync_applies_reading_status_set_on_the_kobo()
    {
        var token = await PairRuelleDeviceAsync("Kobo Status Reader");
        var authed = AuthedClient(token);
        var book = await CreateBookAsync("Status Book", "Author S");
        var id = book.Id.ToString("D");

        async Task PushAsync(string status, double percent, string locator, int minutes)
        {
            var resp = await authed.PostAsJsonAsync("/ruelle/v1/progress/sync", new
            {
                since = (string?)null,
                entries = new object[]
                {
                    new
                    {
                        book_id = id,
                        locator,
                        percent,
                        reading_status = status,
                        updated_at = DateTime.UtcNow.AddMinutes(minutes).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
                    },
                },
            });
            resp.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        async Task<ReadingProgress> ProgressAsync()
        {
            using var scope = _factory.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var row = await db.Books.AsNoTracking().SingleAsync(b => b.Id == book.Id);
            return row.Progress;
        }

        await PushAsync("finished", 100, "epubcfi(/6/10!/4/4,/1:0)", 1);
        var finished = await ProgressAsync();
        finished.FinishedAt.Should().NotBeNull();
        finished.ProgressPercent.Should().Be(100);

        await PushAsync("reading", 99, "epubcfi(/6/10!/4/4,/1:0)", 2);
        var reading = await ProgressAsync();
        reading.FinishedAt.Should().BeNull();
        reading.ProgressPercent.Should().Be(99);

        await PushAsync("unread", 0, "", 3);
        var reset = await ProgressAsync();
        reset.LastLocation.Should().BeNull();
        reset.ProgressPercent.Should().Be(0);
        reset.FinishedAt.Should().BeNull();
        reset.LastReadAt.Should().BeNull();

        var library = await LibraryEntryAsync(authed, book.Id);
        library.GetProperty("reading_status").GetString().Should().Be("unread");
    }

    [Fact]
    public async Task PairingAndDeviceList_DistinguishRuelleAndCarrelCompanions()
    {
        // Ruelle pairing tags companion = "ruelle" even with a generic device name
        var ruelleStart = await Client.PostAsJsonAsync("/ruelle/v1/pair/start", new
        {
            device_name = "Bedside Reader",
            device_pubkey = $"ed25519:{Guid.NewGuid():N}",
        });
        ruelleStart.StatusCode.Should().Be(HttpStatusCode.OK);
        var ruelleCode = (await ruelleStart.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("code").GetString()!;

        var ruelleLookup = await Client.GetFromJsonAsync<JsonElement>($"/api/carrel/pairing/{ruelleCode}");
        ruelleLookup.GetProperty("companion").GetString().Should().Be("ruelle");

        var ruelleApprove = await Client.PostAsync($"/api/carrel/pairing/{ruelleCode}/approve", null);
        ruelleApprove.StatusCode.Should().Be(HttpStatusCode.OK);
        var ruelleApproved = await ruelleApprove.Content.ReadFromJsonAsync<JsonElement>();
        ruelleApproved.GetProperty("companion").GetString().Should().Be("ruelle");
        var ruelleId = ruelleApproved.GetProperty("deviceId").GetString()!;

        // Carrel pairing tags companion = "carrel" even if the name mentions Kobo
        var carrelStart = await Client.PostAsJsonAsync("/carrel/v1/pair/start", new
        {
            device_name = "Kobo Desk Laptop",
            device_pubkey = $"{Guid.NewGuid():N}{Guid.NewGuid():N}",
        });
        carrelStart.StatusCode.Should().Be(HttpStatusCode.OK);
        var carrelCode = (await carrelStart.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("code").GetString()!;

        var carrelLookup = await Client.GetFromJsonAsync<JsonElement>($"/api/carrel/pairing/{carrelCode}");
        carrelLookup.GetProperty("companion").GetString().Should().Be("carrel");

        var carrelApprove = await Client.PostAsync($"/api/carrel/pairing/{carrelCode}/approve", null);
        carrelApprove.StatusCode.Should().Be(HttpStatusCode.OK);
        var carrelApproved = await carrelApprove.Content.ReadFromJsonAsync<JsonElement>();
        carrelApproved.GetProperty("companion").GetString().Should().Be("carrel");
        var carrelId = carrelApproved.GetProperty("deviceId").GetString()!;

        var list = await Client.GetFromJsonAsync<JsonElement>("/api/carrel/devices");
        var devices = list.GetProperty("devices").EnumerateArray().ToList();
        devices.Single(d => d.GetProperty("id").GetString() == ruelleId)
            .GetProperty("companion").GetString().Should().Be("ruelle");
        devices.Single(d => d.GetProperty("id").GetString() == carrelId)
            .GetProperty("companion").GetString().Should().Be("carrel");
    }

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private async Task<string> PairRuelleDeviceAsync(string name)
    {
        var startResp = await Client.PostAsJsonAsync("/ruelle/v1/pair/start", new
        {
            device_name = name,
            device_pubkey = $"ed25519:{Guid.NewGuid():N}",
        });
        startResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await startResp.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;

        var approve = await Client.PostAsync($"/api/carrel/pairing/{code}/approve", null);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);

        var poll = await Client.GetFromJsonAsync<JsonElement>($"/ruelle/v1/pair/{pairId}");
        poll.GetProperty("status").GetString().Should().Be("approved");
        return poll.GetProperty("token").GetString()!;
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
