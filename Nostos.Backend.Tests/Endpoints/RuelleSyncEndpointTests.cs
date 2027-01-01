using System.IO.Compression;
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
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Tests.BookText;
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
    public async Task Library_links_editions_of_one_work_and_marks_books_without_a_file()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Clara BW"));
        var epub = await CreateBookAsync("Postmodern Ethics (Ruelle Edition Test)", "Zygmunt Bauman");
        var pdf = await CreateBookAsync("Postmodern Ethics, PDF (Ruelle Edition Test)", "Zygmunt Bauman");
        var paper = await CreateBookAsync("Paper Only (Ruelle Edition Test)", "Zygmunt Bauman");

        using (var scope = _factory.Services.CreateScope())
        {
            var storage = scope.ServiceProvider.GetRequiredService<IBookAssetStorage>();
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var epubRow = await db.Books.SingleAsync(b => b.Id == epub.Id);
            foreach (var (id, name) in new[] { (epub.Id, "ethics.epub"), (pdf.Id, "ethics.pdf") })
            {
                await using var ms = new MemoryStream(Encoding.UTF8.GetBytes(name));
                var row = await db.Books.SingleAsync(b => b.Id == id);
                row.FileDetails.FileName = await storage.SaveBookFileAsync(id, ms, name);
                row.FileDetails.HasFile = true;
                row.WorkId = epubRow.WorkId;
            }
            await db.SaveChangesAsync();
        }

        var lib = await authed.GetFromJsonAsync<JsonElement>("/ruelle/v1/library");
        JsonElement Entry(Guid id) => lib.GetProperty("books").EnumerateArray()
            .Single(b => b.GetProperty("book_id").GetString() == id.ToString("D"));

        Entry(epub.Id).GetProperty("has_file").GetBoolean().Should().BeTrue();
        Entry(pdf.Id).GetProperty("has_file").GetBoolean().Should().BeTrue();
        Entry(pdf.Id).GetProperty("format").GetString().Should().Be("pdf");
        Entry(pdf.Id).GetProperty("work_id").GetString()
            .Should().NotBeNullOrEmpty().And.Be(Entry(epub.Id).GetProperty("work_id").GetString());
        Entry(paper.Id).GetProperty("has_file").GetBoolean().Should().BeFalse();
        Entry(paper.Id).GetProperty("work_id").GetString()
            .Should().NotBe(Entry(epub.Id).GetProperty("work_id").GetString());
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

    private async Task StoreBookFileAsync(Guid bookId, byte[] payload, string fileName = "book.epub")
    {
        using var scope = _factory.Services.CreateScope();
        var storage = scope.ServiceProvider.GetRequiredService<IBookAssetStorage>();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        await using var ms = new MemoryStream(payload);
        var savedName = await storage.SaveBookFileAsync(bookId, ms, fileName);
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
    public async Task A_late_uploaded_new_note_reaches_a_second_device_through_its_old_cursor()
    {
        var authedA = AuthedClient(await PairRuelleDeviceAsync("Kobo Late Writer"));
        var authedB = AuthedClient(await PairRuelleDeviceAsync("Kobo Old Cursor"));
        var book = await CreateBookAsync($"Late note {Guid.NewGuid():N}", "Sync Author");
        var noteId = Guid.NewGuid().ToString("D");
        var createdAt = "2026-11-01T10:00:00Z";
        var editedAt = "2026-11-01T10:05:00Z";

        // Device B syncs before the note exists and keeps its cursor.
        var before = await PostAnnotationsSyncAsync(authedB, since: null);
        var oldCursor = before.GetProperty("cursor").GetString()!;
        before.GetProperty("annotations").EnumerateArray()
            .Should().NotContain(a => a.GetProperty("note_id").GetString() == noteId);

        async Task<JsonElement> PushAsync()
        {
            var response = await authedA.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
            {
                since = (string?)null,
                annotations = new object[]
                {
                    new
                    {
                        note_id = noteId,
                        book_id = book.Id.ToString("D"),
                        kind = "note",
                        selected_text = "Made offline on the reader.",
                        content = "A late note.",
                        highlight_colour = "amber",
                        source_anchor_kind = "unknown",
                        topic_ids = Array.Empty<string>(),
                        created_at = createdAt,
                        updated_at = editedAt,
                    },
                },
            });
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }

        var receivedAfter = DateTime.UtcNow.AddSeconds(-1);
        await PushAsync();

        var stored = await StoredNoteAsync(Guid.Parse(noteId));
        stored.CreatedAt.Should().Be(new DateTime(2026, 11, 1, 10, 0, 0, DateTimeKind.Utc));
        stored.UpdatedAt.Should().NotBeNull();
        stored.UpdatedAt!.Value.Should().BeOnOrAfter(receivedAfter,
            "a late upload must be versioned at the server receive time");
        stored.UpdatedAt.Value.Should().BeAfter(new DateTime(2026, 11, 1, 10, 5, 0, DateTimeKind.Utc));

        // Device B, still using its old cursor, receives the note with CreatedAt as sent.
        var pull = await PostAnnotationsSyncAsync(authedB, oldCursor);
        var seen = pull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        seen.GetProperty("created_at").GetString().Should().Be(createdAt);
        var seenUpdated = seen.GetProperty("updated_at").GetString()!;
        seenUpdated.Should().NotBe(editedAt);
        DateTimeOffset.Parse(seenUpdated).Should()
            .BeOnOrAfter(DateTimeOffset.Parse(oldCursor));

        // A repeated push updates the same note and makes no duplicate.
        await PushAsync();
        var repeat = await PostAnnotationsSyncAsync(authedB, oldCursor);
        repeat.GetProperty("annotations").EnumerateArray()
            .Where(a => a.GetProperty("note_id").GetString() == noteId)
            .Should().ContainSingle();
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var notes = await db.Notes.AsNoTracking()
                .Where(n => n.Id == Guid.Parse(noteId))
                .ToListAsync();
            notes.Should().ContainSingle();
            notes[0].CreatedAt.Should().Be(new DateTime(2026, 11, 1, 10, 0, 0, DateTimeKind.Utc));
        }
    }

    [Fact]
    public async Task A_note_imported_with_an_old_date_reaches_a_device_through_its_old_cursor_once()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Import Cursor"));
        var book = await CreateBookAsync($"Imported old note {Guid.NewGuid():N}", "Import Author");
        var oldCreatedAt = new DateTime(2020, 5, 1, 12, 0, 0, DateTimeKind.Utc);

        // Device syncs before the import and keeps its cursor.
        var before = await PostAnnotationsSyncAsync(authed, since: null);
        var oldCursor = before.GetProperty("cursor").GetString()!;

        Guid noteId;
        using (var scope = _factory.Services.CreateScope())
        {
            var notes = scope.ServiceProvider.GetRequiredService<INoteService>();
            var captured = await notes.CaptureAsync(new CaptureNoteRequest(
                BookId: book.Id,
                Content: "Imported with an old date.",
                SelectedText: "An old highlight.",
                CaptureSource: "import",
                ProcessingMode: "verbatim",
                SourceAnchorKind: "unknown",
                SourceAnchorValue: "old-import-anchor",
                AnchorVerified: false,
                HighlightColour: NoteHighlightColours.Default,
                ClientId: "test-note-import",
                IdempotencyKey: Guid.NewGuid().ToString("N"),
                CreatedAt: oldCreatedAt));
            captured.Success.Should().BeTrue();
            noteId = captured.Value!.Id;
        }

        var pull = await PostAnnotationsSyncAsync(authed, oldCursor);
        var seen = pull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId.ToString("D"));
        seen.GetProperty("created_at").GetString().Should().Be("2020-05-01T12:00:00Z");
        DateTimeOffset.Parse(seen.GetProperty("updated_at").GetString()!).Should()
            .BeOnOrAfter(DateTimeOffset.Parse(oldCursor));

        // The next cursor does not deliver the same note again.
        var nextCursor = pull.GetProperty("cursor").GetString()!;
        var next = await PostAnnotationsSyncAsync(authed, nextCursor);
        next.GetProperty("annotations").EnumerateArray()
            .Should().NotContain(a => a.GetProperty("note_id").GetString() == noteId.ToString("D"));
    }

    [Fact]
    public async Task Deleting_a_book_in_nostos_reports_the_book_and_its_notes_as_tombstones()
    {
        var token = await PairRuelleDeviceAsync("Kobo Book Deletion");
        var authed = AuthedClient(token);
        var book = await CreateBookAsync($"Book deletion {Guid.NewGuid():N}", "Deletion Author");
        var noteId = Guid.NewGuid().ToString("D");
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");

        var push = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "A highlighted line.",
                    content = "A note that should be tombstoned with its book.",
                    highlight_colour = "sage",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = now,
                },
            },
        });
        push.StatusCode.Should().Be(HttpStatusCode.OK);

        var libraryBefore = await authed.GetFromJsonAsync<JsonElement>("/ruelle/v1/library");
        var libraryCursor = libraryBefore.GetProperty("cursor").GetString()!;
        var annotationsBefore = await PostAnnotationsSyncAsync(authed, since: null);
        var annotationsCursor = annotationsBefore.GetProperty("cursor").GetString()!;

        var delete = await Client.DeleteAsync($"/api/books/{book.Id:D}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);

        // Incremental and full library syncs both carry the book tombstone.
        var incrementalLibrary = await authed.GetFromJsonAsync<JsonElement>(
            $"/ruelle/v1/library?since={Uri.EscapeDataString(libraryCursor)}");
        AssertBookTombstone(incrementalLibrary, book.Id);
        var fullLibrary = await authed.GetFromJsonAsync<JsonElement>("/ruelle/v1/library");
        AssertBookTombstone(fullLibrary, book.Id);

        // The book's cascade-deleted note is reported as an annotation tombstone too.
        var incrementalAnnotations = await PostAnnotationsSyncAsync(authed, annotationsCursor);
        AssertAnnotationTombstone(incrementalAnnotations, noteId, book.Id);
        var fullAnnotations = await PostAnnotationsSyncAsync(authed, since: null);
        AssertAnnotationTombstone(fullAnnotations, noteId, book.Id);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await db.Notes.AnyAsync(n => n.Id == Guid.Parse(noteId))).Should().BeFalse();
        (await db.RuelleTombstones.CountAsync(t =>
                t.EntityKind == RuelleTombstoneKinds.Book && t.EntityId == book.Id))
            .Should().Be(1);
        (await db.RuelleTombstones.CountAsync(t =>
                t.EntityKind == RuelleTombstoneKinds.Note && t.EntityId == Guid.Parse(noteId)))
            .Should().Be(1);
    }

    [Fact]
    public async Task Deleting_a_note_in_nostos_reports_a_deleted_at_tombstone_in_incremental_and_full_syncs()
    {
        var token = await PairRuelleDeviceAsync("Kobo Note Deletion");
        var authed = AuthedClient(token);
        var book = await CreateBookAsync($"Note deletion {Guid.NewGuid():N}", "Deletion Author");
        var noteId = Guid.NewGuid().ToString("D");
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");

        var push = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Highlight to delete.",
                    content = "Note to delete.",
                    highlight_colour = "amber",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = now,
                },
            },
        });
        push.StatusCode.Should().Be(HttpStatusCode.OK);
        var before = await PostAnnotationsSyncAsync(authed, since: null);
        var cursor = before.GetProperty("cursor").GetString()!;

        var delete = await Client.DeleteAsync($"/api/notes/{noteId}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var incremental = await PostAnnotationsSyncAsync(authed, cursor);
        var tombstone = AssertAnnotationTombstone(incremental, noteId, book.Id);
        tombstone.GetProperty("updated_at").GetString().Should().NotBeNullOrWhiteSpace();

        var full = await PostAnnotationsSyncAsync(authed, since: null);
        AssertAnnotationTombstone(full, noteId, book.Id);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await db.Notes.AnyAsync(n => n.Id == Guid.Parse(noteId))).Should().BeFalse();
    }

    [Fact]
    public async Task Deleting_a_topic_in_nostos_reports_deleted_true_in_incremental_and_full_syncs()
    {
        var token = await PairRuelleDeviceAsync("Kobo Topic Deletion");
        var authed = AuthedClient(token);
        var topicId = Guid.NewGuid().ToString("D");
        var topicName = $"Deleted topic {Guid.NewGuid():N}"[..24];

        var push = await authed.PostAsJsonAsync("/ruelle/v1/topics/sync", new
        {
            since = (string?)null,
            kinds_cursor = (string?)null,
            topics_upserted = new object[]
            {
                new
                {
                    topic_id = topicId,
                    name = topicName,
                    normalized_name = TopicModel.NormalizeName(topicName),
                    updated_at = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
                    deleted = false,
                },
            },
        });
        push.StatusCode.Should().Be(HttpStatusCode.OK);
        var cursor = (await push.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("cursor").GetString()!;

        var delete = await Client.DeleteAsync($"/api/topics/{topicId}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var incremental = await PostTopicsSyncAsync(authed, cursor);
        AssertTopicTombstone(incremental, topicId, topicName);
        var full = await PostTopicsSyncAsync(authed, since: null);
        AssertTopicTombstone(full, topicId, topicName);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await db.Topics.AnyAsync(t => t.Id == Guid.Parse(topicId))).Should().BeFalse();
    }

    [Fact]
    public async Task Deleting_a_topic_on_a_device_persists_a_tombstone_for_repeat_syncs()
    {
        var token = await PairRuelleDeviceAsync("Kobo Topic Deleter");
        var authed = AuthedClient(token);
        var topicId = Guid.NewGuid().ToString("D");
        var topicName = $"Device deleted topic {Guid.NewGuid():N}"[..28];
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");

        var create = await authed.PostAsJsonAsync("/ruelle/v1/topics/sync", new
        {
            since = (string?)null,
            kinds_cursor = (string?)null,
            topics_upserted = new object[]
            {
                new
                {
                    topic_id = topicId,
                    name = topicName,
                    normalized_name = TopicModel.NormalizeName(topicName),
                    updated_at = now,
                    deleted = false,
                },
            },
        });
        create.StatusCode.Should().Be(HttpStatusCode.OK);

        var delete = await authed.PostAsJsonAsync("/ruelle/v1/topics/sync", new
        {
            since = (string?)null,
            kinds_cursor = (string?)null,
            topics_upserted = new object[]
            {
                new
                {
                    topic_id = topicId,
                    name = topicName,
                    normalized_name = TopicModel.NormalizeName(topicName),
                    updated_at = DateTime.UtcNow.AddSeconds(1).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
                    deleted = true,
                },
            },
        });
        delete.StatusCode.Should().Be(HttpStatusCode.OK);
        var deletedBody = await delete.Content.ReadFromJsonAsync<JsonElement>();
        AssertTopicTombstone(deletedBody, topicId, topicName);
        var cursor = deletedBody.GetProperty("cursor").GetString()!;

        var repeat = await PostTopicsSyncAsync(authed, cursor);
        AssertTopicTombstone(repeat, topicId, topicName);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await db.Topics.AnyAsync(t => t.Id == Guid.Parse(topicId))).Should().BeFalse();
    }

    [Fact]
    public async Task Editing_a_nostos_deleted_highlight_on_the_kobo_does_not_recreate_it_and_returns_a_tombstone()
    {
        var token = await PairRuelleDeviceAsync("Kobo Deleted Edit");
        var authed = AuthedClient(token);
        var book = await CreateBookAsync($"Deleted edit {Guid.NewGuid():N}", "Deletion Author");
        var noteId = Guid.NewGuid().ToString("D");
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");

        var push = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Original highlight.",
                    content = "Original reflection.",
                    highlight_colour = "sage",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = now,
                },
            },
        });
        push.StatusCode.Should().Be(HttpStatusCode.OK);
        var pushed = (await push.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        var baseUpdatedAt = pushed.GetProperty("updated_at").GetString()!;

        var delete = await Client.DeleteAsync($"/api/notes/{noteId}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var edit = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Original highlight.",
                    content = "Edited on the Kobo after Nostos deleted it.",
                    highlight_colour = "rose",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = DateTime.UtcNow.AddSeconds(1).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
                    base_updated_at = baseUpdatedAt,
                },
            },
        });
        edit.StatusCode.Should().Be(HttpStatusCode.OK);
        var editBody = await edit.Content.ReadFromJsonAsync<JsonElement>();
        AssertAnnotationTombstone(editBody, noteId, book.Id);

        // A push naming a missing note with base_updated_at but no tombstone
        // row yet is still refused and answered with a tombstone.
        var unseenDeletedId = Guid.NewGuid().ToString("D");
        var unseenPush = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = unseenDeletedId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    content = "Edit for a deleted note.",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = now,
                    base_updated_at = now,
                },
            },
        });
        unseenPush.StatusCode.Should().Be(HttpStatusCode.OK);
        var unseenBody = await unseenPush.Content.ReadFromJsonAsync<JsonElement>();
        AssertAnnotationTombstone(unseenBody, unseenDeletedId, book.Id);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await db.Notes.AnyAsync(n => n.Id == Guid.Parse(noteId))).Should().BeFalse();
        (await db.Notes.AnyAsync(n => n.Id == Guid.Parse(unseenDeletedId))).Should().BeFalse();

        // A repeat edit push is still refused and the tombstone still answers.
        var repeat = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    content = "Repeat edit after delete.",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = DateTime.UtcNow.AddSeconds(2).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
                    base_updated_at = baseUpdatedAt,
                },
            },
        });
        repeat.StatusCode.Should().Be(HttpStatusCode.OK);
        AssertAnnotationTombstone(await repeat.Content.ReadFromJsonAsync<JsonElement>(), noteId, book.Id);
        using var verifyScope = _factory.Services.CreateScope();
        var verifyDb = verifyScope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await verifyDb.Notes.AnyAsync(n => n.Id == Guid.Parse(noteId))).Should().BeFalse();
    }

    [Fact]
    public async Task A_deletion_initiated_by_a_device_persists_as_a_tombstone_for_repeat_and_other_device_syncs()
    {
        var tokenA = await PairRuelleDeviceAsync("Kobo Deleter");
        var tokenB = await PairRuelleDeviceAsync("Kobo Observer");
        var authedA = AuthedClient(tokenA);
        var authedB = AuthedClient(tokenB);
        var book = await CreateBookAsync($"Device deletion {Guid.NewGuid():N}", "Deletion Author");
        var noteId = Guid.NewGuid().ToString("D");
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");

        var create = await authedA.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Device ellipsis.",
                    content = "A note deleted on the Kobo.",
                    highlight_colour = "blue",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = now,
                },
            },
        });
        create.StatusCode.Should().Be(HttpStatusCode.OK);
        var cursor = (await create.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("cursor").GetString()!;

        var delete = await authedA.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = cursor,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    deleted_at = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
                },
            },
        });
        delete.StatusCode.Should().Be(HttpStatusCode.OK);
        var deleteBody = await delete.Content.ReadFromJsonAsync<JsonElement>();
        AssertAnnotationTombstone(deleteBody, noteId, book.Id);
        var nextCursor = deleteBody.GetProperty("cursor").GetString()!;

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            (await db.Notes.AnyAsync(n => n.Id == Guid.Parse(noteId))).Should().BeFalse();
        }

        // Repeat sync from the deleting device and a sync from another paired
        // device both see the tombstone rather than a missing row.
        var repeat = await PostAnnotationsSyncAsync(authedA, nextCursor);
        AssertAnnotationTombstone(repeat, noteId, book.Id);
        var observer = await PostAnnotationsSyncAsync(authedB, since: null);
        AssertAnnotationTombstone(observer, noteId, book.Id);

        // A stale edit after the device deletion must not bring the note back.
        var staleEdit = await authedA.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = nextCursor,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    content = "Edited after deletion.",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = DateTime.UtcNow.AddSeconds(1).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
                    base_updated_at = now,
                },
            },
        });
        staleEdit.StatusCode.Should().Be(HttpStatusCode.OK);
        var staleBody = await staleEdit.Content.ReadFromJsonAsync<JsonElement>();
        AssertAnnotationTombstone(staleBody, noteId, book.Id);

        using var verifyScope = _factory.Services.CreateScope();
        var verifyDb = verifyScope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await verifyDb.Notes.AnyAsync(n => n.Id == Guid.Parse(noteId))).Should().BeFalse();
    }

    private static async Task<JsonElement> PostAnnotationsSyncAsync(HttpClient authed, string? since)
    {
        var response = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since,
            annotations = Array.Empty<object>(),
        });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task<JsonElement> PostTopicsSyncAsync(HttpClient authed, string? since)
    {
        var response = await authed.PostAsJsonAsync("/ruelle/v1/topics/sync", new
        {
            since,
            kinds_cursor = (string?)null,
            topics_upserted = Array.Empty<object>(),
        });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static JsonElement AssertAnnotationTombstone(JsonElement body, string noteId, Guid bookId)
    {
        var tombstone = body.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        tombstone.GetProperty("deleted_at").GetString().Should().NotBeNullOrWhiteSpace();
        tombstone.GetProperty("book_id").GetString().Should().Be(bookId.ToString("D"));
        return tombstone;
    }

    private static void AssertBookTombstone(JsonElement body, Guid bookId)
    {
        var entry = body.GetProperty("books").EnumerateArray()
            .Single(b => b.GetProperty("book_id").GetString() == bookId.ToString("D"));
        entry.GetProperty("deleted").GetBoolean().Should().BeTrue();
        entry.GetProperty("updated_at").GetString().Should().NotBeNullOrWhiteSpace();
    }

    private static void AssertTopicTombstone(JsonElement body, string topicId, string topicName)
    {
        var matches = body.GetProperty("topics").EnumerateArray()
            .Where(t => t.GetProperty("topic_id").GetString() == topicId)
            .ToList();
        matches.Should().ContainSingle();
        matches[0].GetProperty("deleted").GetBoolean().Should().BeTrue();
        matches[0].GetProperty("name").GetString().Should().Be(topicName);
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

        async Task<JsonElement> PushAsync(string status, double percent, string locator, int minutes, bool? reopen = null)
        {
            var entry = new Dictionary<string, object?>
            {
                ["book_id"] = id,
                ["locator"] = locator,
                ["percent"] = percent,
                ["reading_status"] = status,
                ["updated_at"] = DateTime.UtcNow.AddMinutes(minutes).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
            };
            if (reopen is not null)
                entry["reopen"] = reopen;
            var resp = await authed.PostAsJsonAsync("/ruelle/v1/progress/sync", new
            {
                since = (string?)null,
                entries = new[] { entry },
            });
            resp.StatusCode.Should().Be(HttpStatusCode.OK);
            return await resp.Content.ReadFromJsonAsync<JsonElement>();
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
        var originalFinishedAt = finished.FinishedAt;
        originalFinishedAt.Should().NotBeNull();
        finished.ProgressPercent.Should().Be(100);

        // An ordinary reading_status: "reading" entry (including from older
        // clients) never unfinishes a finished book; it only moves the place.
        await PushAsync("reading", 99, "epubcfi(/6/10!/4/4,/1:99)", 2);
        var reading = await ProgressAsync();
        reading.FinishedAt.Should().Be(originalFinishedAt,
            "an ordinary progress sync must preserve FinishedAt");
        reading.ProgressPercent.Should().Be(99);
        reading.LastLocation.Should().Be("epubcfi(/6/10!/4/4,/1:99)");

        // Only the explicit "Read again" signal clears FinishedAt.
        var reopenedBody = await PushAsync("reading", 26, "epubcfi(/6/10!/4/4,/1:26)", 3, reopen: true);
        var reopened = await ProgressAsync();
        reopened.FinishedAt.Should().BeNull("explicit reopen clears the finished state");
        reopened.ProgressPercent.Should().Be(26);
        reopened.LastLocation.Should().Be("epubcfi(/6/10!/4/4,/1:26)");
        var reopenedEntry = reopenedBody.GetProperty("entries").EnumerateArray()
            .Single(e => e.GetProperty("book_id").GetString() == id);
        reopenedEntry.GetProperty("reading_status").GetString().Should().Be("reading");
        reopenedEntry.TryGetProperty("reopen", out _).Should().BeFalse();

        // Finish again so the unread reset also proves it clears FinishedAt.
        await PushAsync("finished", 100, "epubcfi(/6/10!/4/4,/1:0)", 4);
        (await ProgressAsync()).FinishedAt.Should().NotBeNull();

        await PushAsync("unread", 0, "", 5);
        var reset = await ProgressAsync();
        reset.LastLocation.Should().BeNull();
        reset.ProgressPercent.Should().Be(0);
        reset.FinishedAt.Should().BeNull();
        reset.LastReadAt.Should().BeNull();

        var library = await LibraryEntryAsync(authed, book.Id);
        library.GetProperty("reading_status").GetString().Should().Be("unread");
    }

    [Fact]
    public async Task Progress_sync_without_reopen_preserves_finished_at_on_a_finished_book()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Keep Finished"));
        var book = await CreateBookAsync("Keep Finished Book", "Author K");
        var id = book.Id.ToString("D");

        async Task<JsonElement> PushAsync(string status, double percent, string locator, int minutes, bool? reopen = null)
        {
            var entry = new Dictionary<string, object?>
            {
                ["book_id"] = id,
                ["locator"] = locator,
                ["percent"] = percent,
                ["reading_status"] = status,
                ["updated_at"] = DateTime.UtcNow.AddMinutes(minutes).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"),
            };
            if (reopen is not null)
                entry["reopen"] = reopen;
            var resp = await authed.PostAsJsonAsync("/ruelle/v1/progress/sync", new
            {
                since = (string?)null,
                entries = new[] { entry },
            });
            resp.StatusCode.Should().Be(HttpStatusCode.OK);
            return await resp.Content.ReadFromJsonAsync<JsonElement>();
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
        var originalFinishedAt = finished.FinishedAt;
        originalFinishedAt.Should().NotBeNull();

        var body = await PushAsync("reading", 26, "epubcfi(/6/10!/4/4,/1:26)", 2);
        var after = await ProgressAsync();
        after.ProgressPercent.Should().Be(26);
        after.LastLocation.Should().Be("epubcfi(/6/10!/4/4,/1:26)");
        after.FinishedAt.Should().Be(originalFinishedAt,
            "an ordinary progress sync without reopen never clears FinishedAt");

        var returned = body.GetProperty("entries").EnumerateArray()
            .Single(e => e.GetProperty("book_id").GetString() == id);
        returned.GetProperty("reading_status").GetString().Should().Be("finished");
        returned.TryGetProperty("reopen", out _).Should().BeFalse(
            "reopen is a write-only signal and must not appear on the wire");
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

    // The heading and the wrapper put the words at /4/4/4, where a device that
    // counts paragraphs says /4/4.
    private const string AnchorBookBody =
        "<h1>One</h1>\n<div><p>He came home. It was late.</p>\n<p>The wolf strayed in\u00adto an alien world.</p>\n"
        + "<p>She came home. It was early.</p></div>";

    private const string WolfWords = "The wolf strayed into an alien world.";
    private const string WolfRange = "epubcfi(/6/2!/4/4/4,/1:0,/1:38)";

    [Fact]
    public async Task A_new_epub_highlight_gets_its_exact_verified_place_and_a_kobo_edit_keeps_it()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Anchors"));
        var book = await CreateBookAsync("Steppenwolf (Ruelle Anchors)", "Hermann Hesse");
        await StoreBookFileAsync(book.Id, AnchorEpub());
        var noteId = Guid.NewGuid();

        var pushed = await PushHighlightAsync(authed, noteId, book.Id, WolfWords, "amber");
        pushed.GetProperty("cfi_range").GetString().Should().Be(WolfRange);
        var stored = await StoredNoteAsync(noteId);
        stored.AnchorVerified.Should().BeTrue();
        stored.CfiRange.Should().Be(WolfRange);
        stored.SourceAnchorValue.Should().Be("epubcfi(/6/2!/4/4/4/1:0)");

        // The device sends its own approximate place again with a new colour.
        await PushHighlightAsync(authed, noteId, book.Id, WolfWords, "rose");
        stored = await StoredNoteAsync(noteId);
        stored.HighlightColour.Should().Be("rose");
        stored.AnchorVerified.Should().BeTrue();
        stored.CfiRange.Should().Be(WolfRange);

        // Other words are another place.
        await PushHighlightAsync(authed, noteId, book.Id, "The wolf strayed", "rose");
        stored = await StoredNoteAsync(noteId);
        stored.AnchorVerified.Should().BeTrue();
        stored.CfiRange.Should().Be("epubcfi(/6/2!/4/4/4,/1:0,/1:16)");
    }

    [Fact]
    public async Task Repeated_words_are_placed_by_their_context_and_wait_for_a_repin_without_it()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Anchors"));
        var book = await CreateBookAsync("Repeats (Ruelle Anchors)", "Hermann Hesse");
        await StoreBookFileAsync(book.Id, AnchorEpub());
        var (withContext, without, absent) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());

        await PushHighlightAsync(authed, withContext, book.Id, "came home.", "amber", "She ", " It was early.");
        await PushHighlightAsync(authed, without, book.Id, "came home.", "amber");
        await PushHighlightAsync(authed, absent, book.Id, "Not in this book.", "amber");

        var stored = await StoredNoteAsync(withContext);
        stored.AnchorVerified.Should().BeTrue();
        stored.CfiRange.Should().Be("epubcfi(/6/2!/4/4/6,/1:4,/1:14)");
        NoteAnchors.NeedsRepin(await StoredNoteAsync(without)).Should().BeTrue();
        NoteAnchors.NeedsRepin(await StoredNoteAsync(absent)).Should().BeTrue();
    }

    [Fact]
    public async Task Highlights_synced_before_the_check_are_repaired_by_the_next_sync()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Anchors"));
        var epub = await CreateBookAsync("Old highlight (Ruelle Anchors)", "Hermann Hesse");
        var pdf = await CreateBookAsync("Old PDF highlight (Ruelle Anchors)", "Hermann Hesse");
        await StoreBookFileAsync(epub.Id, AnchorEpub());
        await StoreBookFileAsync(pdf.Id, BookTextFixtureFactory.CreatePdf().Bytes, "book.pdf");
        var old = OldNote(epub.Id, WolfWords, "epub_cfi", "epubcfi(/6/2!/4/4,/1:0)");
        var oldPage = OldNote(pdf.Id, "CHAPTER ONE", "pdf_page", "1");
        var wrongPage = OldNote(pdf.Id, "CHAPTER TWO", "pdf_page", "1");
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.Notes.AddRange(old, oldPage, wrongPage);
            await db.SaveChangesAsync();
        }

        await PostAnnotationsSyncAsync(authed, null);

        var stored = await StoredNoteAsync(old.Id);
        stored.AnchorVerified.Should().BeTrue();
        stored.CfiRange.Should().Be(WolfRange);
        (await StoredNoteAsync(oldPage.Id)).AnchorVerified.Should().BeTrue();
        (await StoredNoteAsync(wrongPage.Id)).AnchorVerified.Should().BeFalse();
    }

    [Fact]
    public async Task A_quote_saved_without_a_place_gets_one_on_the_next_sync_and_reaches_a_device_that_had_it()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Phone"));
        var epub = await CreateBookAsync("Quote without a place (Ruelle Anchors)", "Hermann Hesse");
        var since = (await (await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new { }))
            .Content.ReadFromJsonAsync<JsonElement>()).GetProperty("cursor").GetString();
        await StoreBookFileAsync(epub.Id, AnchorEpub());
        NoteModel Quote(string words, string source) => new()
        {
            Id = Guid.NewGuid(),
            BookId = epub.Id,
            SelectedText = words,
            Content = string.Empty,
            SourceAnchorKind = "unknown",
            CaptureSource = source,
            // Older than the device's cursor: only a new version delivers it.
            CreatedAt = DateTime.UtcNow.AddDays(-1),
        };
        var quote = Quote(WolfWords, "mcp");
        var twice = Quote("came home.", "mcp");
        var photo = Quote(WolfWords, "photo");
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.Notes.AddRange(quote, twice, photo);
            await db.SaveChangesAsync();
        }

        var body = await (await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new { since }))
            .Content.ReadFromJsonAsync<JsonElement>();

        body.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == quote.Id.ToString("D"))
            .GetProperty("cfi_range").GetString().Should().Be(WolfRange);
        var stored = await StoredNoteAsync(quote.Id);
        stored.AnchorVerified.Should().BeTrue();
        stored.SourceAnchorKind.Should().Be("epub_cfi");
        stored.SourceAnchorValue.Should().Be("epubcfi(/6/2!/4/4/4/1:0)");
        (await StoredNoteAsync(twice.Id)).SourceAnchorKind.Should().Be("unknown", "the words stand in two places");
        (await StoredNoteAsync(photo.Id)).SourceAnchorKind.Should().Be("unknown", "a photographed page is a paper page");
    }

    [Fact]
    public async Task A_new_pdf_highlight_is_verified_at_the_page_the_device_names()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Anchors"));
        var book = await CreateBookAsync("PDF (Ruelle Anchors)", "Hermann Hesse");
        var noteId = Guid.NewGuid();
        (await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            annotations = new[]
            {
                new
                {
                    note_id = noteId, book_id = book.Id, kind = "note", selected_text = "Words", content = "",
                    source_anchor_kind = "pdf_page", source_anchor_value = "3",
                },
            },
        })).StatusCode.Should().Be(HttpStatusCode.OK);

        var stored = await StoredNoteAsync(noteId);
        stored.AnchorVerified.Should().BeTrue();
        stored.SourceAnchorValue.Should().Be("3");
    }

    [Fact]
    public async Task A_book_file_that_cannot_be_read_never_fails_the_sync()
    {
        var authed = AuthedClient(await PairRuelleDeviceAsync("Kobo Anchors"));
        var book = await CreateBookAsync("Broken (Ruelle Anchors)", "Hermann Hesse");
        await StoreBookFileAsync(book.Id, Encoding.UTF8.GetBytes("not a zip"));
        var noteId = Guid.NewGuid();

        await PushHighlightAsync(authed, noteId, book.Id, WolfWords, "amber");

        var stored = await StoredNoteAsync(noteId);
        stored.SelectedText.Should().Be(WolfWords);
        stored.AnchorVerified.Should().BeFalse();
    }

    private static NoteModel OldNote(Guid bookId, string words, string kind, string value) => new()
    {
        Id = Guid.NewGuid(),
        BookId = bookId,
        SelectedText = words,
        Content = string.Empty,
        SourceAnchorKind = kind,
        SourceAnchorValue = value,
        CaptureSource = "import",
        CreatedAt = DateTime.UtcNow,
    };

    private async Task<NoteModel> StoredNoteAsync(Guid id)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        return await db.Notes.AsNoTracking().SingleAsync(n => n.Id == id);
    }

    /// <summary>Pushes a highlight the way Ruelle does: its CFI counts paragraphs.</summary>
    private static async Task<JsonElement> PushHighlightAsync(
        HttpClient authed, Guid noteId, Guid bookId, string words, string colour,
        string? before = null, string? after = null)
    {
        var response = await authed.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            annotations = new[]
            {
                new
                {
                    note_id = noteId,
                    book_id = bookId,
                    kind = "note",
                    selected_text = words,
                    content = string.Empty,
                    highlight_colour = colour,
                    cfi_range = $"epubcfi(/6/2!/4/4,/1:0,/1:{words.Length})",
                    source_anchor_kind = "epub_cfi",
                    source_anchor_value = "epubcfi(/6/2!/4/4,/1:0)",
                    context_before = before,
                    context_after = after,
                },
            },
        });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return body.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId.ToString("D"));
    }

    private static byte[] AnchorEpub()
    {
        using var output = new MemoryStream();
        using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
        {
            void Add(string path, string text)
            {
                using var writer = new StreamWriter(archive.CreateEntry(path).Open(), new UTF8Encoding(false));
                writer.Write(text);
            }
            Add("mimetype", "application/epub+zip");
            Add("META-INF/container.xml",
                "<container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles>"
                + "<rootfile full-path=\"package.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles></container>");
            Add("package.opf",
                "<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\"><metadata/><manifest>"
                + "<item id=\"c\" href=\"c.xhtml\" media-type=\"application/xhtml+xml\"/></manifest>"
                + "<spine><itemref idref=\"c\"/></spine></package>");
            Add("c.xhtml",
                $"<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>T</title></head><body>{AnchorBookBody}</body></html>");
        }
        return output.ToArray();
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
