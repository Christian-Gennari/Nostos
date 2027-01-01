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
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Full-host HTTP coverage for the paired phone sync protocol v1
/// (<c>/mobile/v1</c>): anonymous capabilities and pairing, token scope against
/// the Carrel and Ruelle protocols, revocation, shared annotation sync, book
/// files with ranges, cover thumbnails and unknown-path handling.
/// </summary>
public sealed class MobileSyncEndpointTests : IClassFixture<LibraryEndpointFactory>
{
    private readonly LibraryEndpointFactory _factory;

    public MobileSyncEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    [Fact]
    public async Task Pairing_via_mobile_v1_uses_shared_approval_flow_and_marks_device_as_mobile()
    {
        var unauth = await Client.PostAsJsonAsync("/mobile/v1/topics/sync", new { });
        unauth.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        var startResp = await Client.PostAsJsonAsync("/mobile/v1/pair/start", new
        {
            device_name = "Pixel 10",
            device_pubkey = new string('a', 64),
        });
        startResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await startResp.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;
        var expiresAt = started.GetProperty("expires_at").GetString()!;
        DateTimeOffset.TryParse(expiresAt, out _).Should().BeTrue("expires_at must be ISO-8601 UTC");

        var pending = await Client.GetFromJsonAsync<JsonElement>($"/mobile/v1/pair/{pairId}");
        pending.GetProperty("status").GetString().Should().Be("pending");
        pending.TryGetProperty("token", out _).Should().BeFalse();

        var lookup = await Client.GetFromJsonAsync<JsonElement>($"/api/carrel/pairing/{code}");
        lookup.GetProperty("companion").GetString().Should().Be("mobile");

        var approve = await Client.PostAsync($"/api/carrel/pairing/{code}/approve", null);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);
        var approved = await approve.Content.ReadFromJsonAsync<JsonElement>();
        approved.GetProperty("companion").GetString().Should().Be("mobile");
        var deviceId = approved.GetProperty("deviceId").GetString()!;

        var poll = await Client.GetFromJsonAsync<JsonElement>($"/mobile/v1/pair/{pairId}");
        poll.GetProperty("status").GetString().Should().Be("approved");
        var token = poll.GetProperty("token").GetString()!;
        token.Should().NotBeNullOrWhiteSpace();

        var devices = await Client.GetFromJsonAsync<JsonElement>("/api/carrel/devices");
        var listed = devices.GetProperty("devices").EnumerateArray()
            .Single(d => d.GetProperty("id").GetString() == deviceId);
        listed.GetProperty("name").GetString().Should().Be("Pixel 10");
        listed.GetProperty("companion").GetString().Should().Be("mobile");

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var stored = await db.CarrelDevices.AsNoTracking().SingleAsync(d => d.Name == "Pixel 10");
            stored.PublicKey.Should().StartWith("mobile:");
        }

        var authed = AuthedClient(token);
        var sync = await authed.PostAsJsonAsync("/mobile/v1/topics/sync", new
        {
            since = (string?)null,
            kinds_cursor = (string?)null,
            topics_upserted = Array.Empty<object>(),
        });
        sync.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Capabilities_is_anonymous_and_lists_only_protocol_features()
    {
        var response = await Client.GetAsync("/mobile/v1/capabilities");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();

        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("protocol", "server_version", "features");
        body.GetProperty("protocol").GetString().Should().Be("1");
        var version = body.GetProperty("server_version").GetString();
        version.Should().NotBeNullOrWhiteSpace();
        version.Should().NotContain("+");
        body.GetProperty("features").EnumerateArray().Select(f => f.GetString())
            .Should().Equal(
                "pairing", "topics", "annotations", "progress", "files", "thumbnails",
                "library", "collections", "account", "audiobooks", "capture", "reading_list",
                "assistant", "book_edit", "book_delete", "cover_write", "collections_write",
                "editions_write", "topics_write", "topic_kinds_write", "reading_list_link",
                "assistant_voice", "read_aloud", "read_along", "writings", "isbn_lookup",
                "discover", "add_edition", "page_capture");
    }

    [Fact]
    public async Task Mobile_pair_start_refuses_a_colon_in_device_pubkey_while_ruelle_still_accepts_it()
    {
        var mobile = await Client.PostAsJsonAsync("/mobile/v1/pair/start", new
        {
            device_name = "Phone With Colon Key",
            device_pubkey = $"ed25519:{Guid.NewGuid():N}",
        });
        mobile.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var error = await mobile.Content.ReadFromJsonAsync<JsonElement>();
        error.GetProperty("error").GetString().Should().Contain("device_pubkey").And.Contain(":");

        var ruelle = await Client.PostAsJsonAsync("/ruelle/v1/pair/start", new
        {
            device_name = "Reader With Colon Key",
            device_pubkey = $"ed25519:{Guid.NewGuid():N}",
        });
        ruelle.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Token_scope_refuses_mobile_on_carrel_and_ruelle_and_refuses_other_kinds_on_mobile()
    {
        foreach (var path in new[] { "/mobile/v1/library/revision", "/mobile/v1/library", "/mobile/v1/collections" })
            (await Client.GetAsync(path)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, path);

        var mobileToken = await PairMobileDeviceAsync("Scope Phone");
        var carrelToken = await PairCarrelDeviceAsync("Scope Laptop");
        var ruelleToken = await PairRuelleDeviceAsync("Scope Kobo");
        var bookId = Guid.NewGuid();
        var fileId = Guid.NewGuid();

        var mobile = AuthedClient(mobileToken);
        var carrel = AuthedClient(carrelToken);
        var ruelle = AuthedClient(ruelleToken);

        // The mobile token is refused on every authenticated /carrel/v1 and /ruelle/v1 route.
        var mobileRefusals = new List<HttpResponseMessage>
        {
            await mobile.GetAsync("/carrel/v1/files"),
            await mobile.GetAsync($"/carrel/v1/files/{fileId}"),
            await mobile.PutAsJsonAsync($"/carrel/v1/files/{fileId}", new
            {
                path = "a.md",
                content = "x",
                base_rev = (long?)null,
            }),
            await mobile.DeleteAsync($"/carrel/v1/files/{fileId}?base_rev=1"),
            await mobile.GetAsync("/carrel/v1/library"),
            await mobile.GetAsync("/ruelle/v1/library"),
            await mobile.GetAsync($"/ruelle/v1/books/{bookId}/file"),
            await mobile.GetAsync($"/ruelle/v1/books/{bookId}/cover"),
            await mobile.PostAsJsonAsync("/ruelle/v1/topics/sync", new { }),
            await mobile.PostAsJsonAsync("/ruelle/v1/annotations/sync", new { }),
            await mobile.PostAsJsonAsync("/ruelle/v1/progress/sync", new { }),
        };
        foreach (var response in mobileRefusals)
        {
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            body.GetProperty("error").GetString().Should().Be("forbidden");
        }

        // Non-mobile tokens are refused on every authenticated /mobile/v1 route.
        foreach (var client in new[] { carrel, ruelle })
        {
            var refusals = new List<HttpResponseMessage>
            {
                await client.PostAsJsonAsync("/mobile/v1/topics/sync", new { }),
                await client.PostAsJsonAsync("/mobile/v1/annotations/sync", new { }),
                await client.PostAsJsonAsync("/mobile/v1/progress/sync", new { }),
                await client.GetAsync($"/mobile/v1/books/{bookId}/file"),
                await client.GetAsync($"/mobile/v1/books/{bookId}/cover"),
                await client.GetAsync($"/mobile/v1/books/{bookId}/cover?width=200"),
                await client.GetAsync("/mobile/v1/library/revision"),
                await client.GetAsync("/mobile/v1/library"),
                await client.GetAsync("/mobile/v1/collections"),
                await client.GetAsync("/mobile/v1/account"),
            };
            foreach (var response in refusals)
            {
                response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
                response.Headers.CacheControl?.NoStore.Should().BeTrue();
                var body = await response.Content.ReadFromJsonAsync<JsonElement>();
                body.GetProperty("error").GetString().Should().Be("forbidden");
            }
        }

        // Each token still works on its own protocol.
        (await mobile.PostAsJsonAsync("/mobile/v1/topics/sync", new { })).StatusCode
            .Should().Be(HttpStatusCode.OK);
        (await mobile.GetAsync("/mobile/v1/library/revision")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await mobile.GetAsync("/mobile/v1/library")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await mobile.GetAsync("/mobile/v1/collections")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await mobile.GetAsync("/mobile/v1/account")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await carrel.GetAsync("/carrel/v1/files")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ruelle.GetAsync("/ruelle/v1/library")).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Old_unprefixed_devices_keep_their_access_and_are_refused_on_mobile()
    {
        var ruelleToken = SeedUnprefixedDevice("Old Kobo Reader");
        var carrelToken = SeedUnprefixedDevice("Old Writing Laptop");

        var devices = await Client.GetFromJsonAsync<JsonElement>("/api/carrel/devices");
        var list = devices.GetProperty("devices").EnumerateArray().ToList();
        list.Single(d => d.GetProperty("name").GetString() == "Old Kobo Reader")
            .GetProperty("companion").GetString().Should().Be("ruelle");
        list.Single(d => d.GetProperty("name").GetString() == "Old Writing Laptop")
            .GetProperty("companion").GetString().Should().Be("carrel");

        var ruelle = AuthedClient(ruelleToken);
        (await ruelle.GetAsync("/ruelle/v1/library")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ruelle.GetAsync("/carrel/v1/library")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ruelle.PostAsJsonAsync("/mobile/v1/topics/sync", new { })).StatusCode
            .Should().Be(HttpStatusCode.Forbidden);

        var carrel = AuthedClient(carrelToken);
        (await carrel.GetAsync("/carrel/v1/files")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await carrel.GetAsync("/ruelle/v1/library")).StatusCode.Should().Be(HttpStatusCode.OK);
        (await carrel.PostAsJsonAsync("/mobile/v1/topics/sync", new { })).StatusCode
            .Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Revoking_a_mobile_device_refuses_its_token_with_401()
    {
        var token = await PairMobileDeviceAsync("Revoked Phone");
        var authed = AuthedClient(token);
        (await authed.PostAsJsonAsync("/mobile/v1/topics/sync", new { })).StatusCode
            .Should().Be(HttpStatusCode.OK);

        var devices = await Client.GetFromJsonAsync<JsonElement>("/api/carrel/devices");
        var id = devices.GetProperty("devices").EnumerateArray()
            .Single(d => d.GetProperty("name").GetString() == "Revoked Phone")
            .GetProperty("id").GetGuid();

        var revoked = await Client.DeleteAsync($"/api/carrel/devices/{id}");
        revoked.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var refused = await authed.PostAsJsonAsync("/mobile/v1/topics/sync", new { });
        refused.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        var body = await refused.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("error").GetString().Should().Contain("token");
    }

    [Fact]
    public async Task Annotations_synced_through_mobile_and_ruelle_share_the_same_notes()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Annotations Phone"));
        var ruelle = AuthedClient(await PairRuelleDeviceAsync("Annotations Kobo"));
        var book = await CreateBookAsync("Paired Phone Annotations", "Test Author");
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");

        var fromMobile = Guid.NewGuid().ToString("D");
        var mobilePush = await mobile.PostAsJsonAsync("/mobile/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = fromMobile,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Pushed from the phone.",
                    content = "Phone reflection.",
                    highlight_colour = "amber",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = now,
                },
            },
        });
        mobilePush.StatusCode.Should().Be(HttpStatusCode.OK);
        var mobileBody = await mobilePush.Content.ReadFromJsonAsync<JsonElement>();
        mobileBody.GetProperty("annotations").EnumerateArray()
            .Should().Contain(a => a.GetProperty("note_id").GetString() == fromMobile);

        var ruellePull = await ruelle.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = Array.Empty<object>(),
        });
        ruellePull.StatusCode.Should().Be(HttpStatusCode.OK);
        var ruelleBody = await ruellePull.Content.ReadFromJsonAsync<JsonElement>();
        var seenByRuelle = ruelleBody.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == fromMobile);
        seenByRuelle.GetProperty("content").GetString().Should().Be("Phone reflection.");

        var fromRuelle = Guid.NewGuid().ToString("D");
        var ruellePush = await ruelle.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = fromRuelle,
                    book_id = book.Id.ToString("D"),
                    kind = "note",
                    selected_text = "Pushed from the reader.",
                    content = "Reader reflection.",
                    highlight_colour = "sage",
                    source_anchor_kind = "unknown",
                    topic_ids = Array.Empty<string>(),
                    created_at = now,
                    updated_at = now,
                },
            },
        });
        ruellePush.StatusCode.Should().Be(HttpStatusCode.OK);

        var mobilePull = await mobile.PostAsJsonAsync("/mobile/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = Array.Empty<object>(),
        });
        mobilePull.StatusCode.Should().Be(HttpStatusCode.OK);
        var mobilePullBody = await mobilePull.Content.ReadFromJsonAsync<JsonElement>();
        var seenByMobile = mobilePullBody.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == fromRuelle);
        seenByMobile.GetProperty("content").GetString().Should().Be("Reader reflection.");
    }

    [Fact]
    public async Task A_late_uploaded_new_note_reaches_a_second_phone_through_its_old_cursor()
    {
        var authedA = AuthedClient(await PairMobileDeviceAsync("Late Note Phone"));
        var authedB = AuthedClient(await PairMobileDeviceAsync("Old Cursor Phone"));
        var book = await CreateBookAsync("Late Phone Note", "Sync Author");
        var noteId = Guid.NewGuid().ToString("D");
        var createdAt = "2026-11-01T10:00:00Z";
        var editedAt = "2026-11-01T10:05:00Z";

        async Task<JsonElement> SyncAsync(HttpClient client, string? since, params object[] annotations)
        {
            var response = await client.PostAsJsonAsync("/mobile/v1/annotations/sync", new
            {
                since,
                annotations,
            });
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }

        // Phone B syncs before the note exists and keeps its cursor.
        var before = await SyncAsync(authedB, null);
        var oldCursor = before.GetProperty("cursor").GetString()!;
        before.GetProperty("annotations").EnumerateArray()
            .Should().NotContain(a => a.GetProperty("note_id").GetString() == noteId);

        object Payload() => new
        {
            note_id = noteId,
            book_id = book.Id.ToString("D"),
            kind = "note",
            selected_text = "Made offline on the phone.",
            content = "A late phone note.",
            highlight_colour = "sage",
            source_anchor_kind = "unknown",
            topic_ids = Array.Empty<string>(),
            created_at = createdAt,
            updated_at = editedAt,
        };

        var receivedAfter = DateTime.UtcNow.AddSeconds(-1);
        await SyncAsync(authedA, null, Payload());

        var stored = await StoredNoteAsync(Guid.Parse(noteId));
        stored.CreatedAt.Should().Be(new DateTime(2026, 11, 1, 10, 0, 0, DateTimeKind.Utc));
        stored.UpdatedAt.Should().NotBeNull();
        stored.UpdatedAt!.Value.Should().BeOnOrAfter(receivedAfter,
            "a late upload must be versioned at the server receive time");
        stored.UpdatedAt.Value.Should().BeAfter(new DateTime(2026, 11, 1, 10, 5, 0, DateTimeKind.Utc));

        // Phone B, still using its old cursor, receives the note with CreatedAt as sent.
        var pull = await SyncAsync(authedB, oldCursor);
        var seen = pull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        seen.GetProperty("created_at").GetString().Should().Be(createdAt);
        var seenUpdated = seen.GetProperty("updated_at").GetString()!;
        seenUpdated.Should().NotBe(editedAt);
        DateTimeOffset.Parse(seenUpdated).Should()
            .BeOnOrAfter(DateTimeOffset.Parse(oldCursor));

        // A repeated push updates the same note and makes no duplicate.
        await SyncAsync(authedA, null, Payload());
        var repeat = await SyncAsync(authedB, oldCursor);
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
    public async Task A_note_imported_with_an_old_date_reaches_a_phone_through_its_old_cursor_once()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Import Cursor Phone"));
        var book = await CreateBookAsync("Old Imported Phone Note", "Import Author");
        var oldCreatedAt = new DateTime(2020, 5, 1, 12, 0, 0, DateTimeKind.Utc);

        async Task<JsonElement> SyncAsync(string? since)
        {
            var response = await authed.PostAsJsonAsync("/mobile/v1/annotations/sync", new
            {
                since,
                annotations = Array.Empty<object>(),
            });
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            return await response.Content.ReadFromJsonAsync<JsonElement>();
        }

        // Phone syncs before the import and keeps its cursor.
        var before = await SyncAsync(null);
        var oldCursor = before.GetProperty("cursor").GetString()!;

        Guid noteId;
        using (var scope = _factory.Services.CreateScope())
        {
            var notes = scope.ServiceProvider.GetRequiredService<INoteService>();
            var captured = await notes.CaptureAsync(new CaptureNoteRequest(
                BookId: book.Id,
                Content: "Imported with an old date.",
                SelectedText: "An old phone highlight.",
                CaptureSource: "import",
                ProcessingMode: "verbatim",
                SourceAnchorKind: "unknown",
                SourceAnchorValue: "old-phone-import-anchor",
                AnchorVerified: false,
                HighlightColour: NoteHighlightColours.Default,
                ClientId: "test-phone-note-import",
                IdempotencyKey: Guid.NewGuid().ToString("N"),
                CreatedAt: oldCreatedAt));
            captured.Success.Should().BeTrue();
            noteId = captured.Value!.Id;
        }

        var pull = await SyncAsync(oldCursor);
        var seen = pull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId.ToString("D"));
        seen.GetProperty("created_at").GetString().Should().Be("2020-05-01T12:00:00Z");
        DateTimeOffset.Parse(seen.GetProperty("updated_at").GetString()!).Should()
            .BeOnOrAfter(DateTimeOffset.Parse(oldCursor));

        // The next cursor does not deliver the same note again.
        var nextCursor = pull.GetProperty("cursor").GetString()!;
        var next = await SyncAsync(nextCursor);
        next.GetProperty("annotations").EnumerateArray()
            .Should().NotContain(a => a.GetProperty("note_id").GetString() == noteId.ToString("D"));
    }

    private async Task<NoteModel> StoredNoteAsync(Guid id)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        return await db.Notes.AsNoTracking().SingleAsync(n => n.Id == id);
    }

    [Fact]
    public async Task Mobile_file_route_supports_http_ranges_and_single_file_audiobooks()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Files Phone"));
        var book = await CreateBookAsync("Mobile Range Book", "Test Author");
        var payload = Encoding.UTF8.GetBytes("PK\x03\x04mobile-range-payload-0123456789abcdefghijklmnopqrstuvwxyz");
        await StoreBookFileAsync(book.Id, payload, "book.epub");

        using var rangeReq = new HttpRequestMessage(HttpMethod.Get, $"/mobile/v1/books/{book.Id:D}/file");
        rangeReq.Headers.Range = new RangeHeaderValue(16, null);
        var rangeResp = await mobile.SendAsync(rangeReq);
        rangeResp.StatusCode.Should().Be(HttpStatusCode.PartialContent);
        rangeResp.Headers.CacheControl?.NoStore.Should().BeTrue();
        (await rangeResp.Content.ReadAsByteArrayAsync()).Should().Equal(payload[16..]);

        var audiobookResp = await Client.PostAsJsonAsync("/api/books", new
        {
            type = "audiobook",
            title = "Mobile Single File Audiobook",
            author = "Test Author",
            forceCreate = true,
        });
        audiobookResp.StatusCode.Should().Be(HttpStatusCode.Created);
        var audiobook = (await audiobookResp.Content.ReadFromJsonAsync<BookDto>())!;
        var audio = Enumerable.Range(0, 4096).Select(i => (byte)(i * 5)).ToArray();
        await StoreBookFileAsync(audiobook.Id, audio, "book.m4b");
        var cover = TestImages.Create(".png", 300, 300, red: 20, green: 120, blue: 200);
        await StoreBookCoverAsync(audiobook.Id, cover);

        var whole = await mobile.GetAsync($"/mobile/v1/books/{audiobook.Id:D}/file");
        whole.StatusCode.Should().Be(HttpStatusCode.OK);
        (await whole.Content.ReadAsByteArrayAsync()).Should().Equal(audio);

        var audiobookCover = await mobile.GetAsync($"/mobile/v1/books/{audiobook.Id:D}/cover?width=150");
        audiobookCover.StatusCode.Should().Be(HttpStatusCode.OK);
        audiobookCover.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        TestImages.Describe(await audiobookCover.Content.ReadAsByteArrayAsync()).Width.Should().Be(150);
    }

    [Fact]
    public async Task Mobile_cover_route_serves_full_cover_or_clamped_width_thumbnail()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Cover Phone"));
        var book = await CreateBookAsync("Mobile Cover Book", "Test Author");
        var png = TestImages.Create(".png", 400, 600, red: 180, green: 40, blue: 90);
        await StoreBookCoverAsync(book.Id, png);

        var full = await mobile.GetAsync($"/mobile/v1/books/{book.Id:D}/cover");
        full.StatusCode.Should().Be(HttpStatusCode.OK);
        full.Content.Headers.ContentType!.MediaType.Should().Be("image/png");
        (await full.Content.ReadAsByteArrayAsync()).Should().Equal(png);

        var thumbnail = await mobile.GetAsync($"/mobile/v1/books/{book.Id:D}/cover?width=200");
        thumbnail.StatusCode.Should().Be(HttpStatusCode.OK);
        thumbnail.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        var thumbnailBytes = await thumbnail.Content.ReadAsByteArrayAsync();
        var thumbInfo = TestImages.Describe(thumbnailBytes);
        thumbInfo.Width.Should().Be(200);
        thumbInfo.Height.Should().Be(300);

        var clamped = await mobile.GetAsync($"/mobile/v1/books/{book.Id:D}/cover?width=50");
        clamped.StatusCode.Should().Be(HttpStatusCode.OK);
        TestImages.Describe(await clamped.Content.ReadAsByteArrayAsync()).Width.Should().Be(120);

        (await mobile.GetAsync($"/mobile/v1/books/{Guid.NewGuid():D}/cover")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Account_id_is_stable_for_the_same_owner_and_never_shows_the_owner_key()
    {
        var anonymous = await Client.GetAsync("/mobile/v1/account");
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        anonymous.Headers.CacheControl?.NoStore.Should().BeTrue();

        var authed = AuthedClient(await PairMobileDeviceAsync("Account Phone A"));
        var first = await authed.GetAsync("/mobile/v1/account");
        first.StatusCode.Should().Be(HttpStatusCode.OK);
        first.Headers.CacheControl?.NoStore.Should().BeTrue();

        var firstBody = await first.Content.ReadAsStringAsync();
        firstBody.Should().NotContain("selfhosted");
        var firstJson = JsonDocument.Parse(firstBody).RootElement.Clone();
        firstJson.EnumerateObject().Select(p => p.Name).Should().Equal("account");
        var firstId = firstJson.GetProperty("account").GetString()!;
        firstId.Should().Be(ExpectedAccountId("selfhosted"));
        firstId.Should().MatchRegex("^[A-Za-z0-9_-]{43}$");

        var second = await authed.GetFromJsonAsync<JsonElement>("/mobile/v1/account");
        second.GetProperty("account").GetString().Should().Be(firstId);

        var otherDevice = AuthedClient(await PairMobileDeviceAsync("Account Phone B"));
        var pairedAgain = await otherDevice.GetFromJsonAsync<JsonElement>("/mobile/v1/account");
        pairedAgain.GetProperty("account").GetString().Should().Be(firstId);

        var carrel = AuthedClient(await PairCarrelDeviceAsync("Account Laptop"));
        var refused = await carrel.GetAsync("/mobile/v1/account");
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        refused.Headers.CacheControl?.NoStore.Should().BeTrue();
        var refusedBody = await refused.Content.ReadFromJsonAsync<JsonElement>();
        refusedBody.GetProperty("error").GetString().Should().Be("forbidden");
    }

    [Fact]
    public async Task Account_answers_the_profile_parts_a_host_with_accounts_knows()
    {
        var profile = new MobileAccountProfile("Ada Lovelace", "ada@example.test", "Pro");
        await using var host = _factory.WithWebHostBuilder(builder => builder.ConfigureServices(
            services => services.AddScoped<IMobileAccountProfileProvider>(
                _ => new StubAccountProfileProvider(() => profile))));
        var client = host.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", SeedMobileDevice("Profile Phone", "selfhosted", host.Services));

        var full = await client.GetFromJsonAsync<JsonElement>("/mobile/v1/account");
        full.GetProperty("account").GetString().Should().Be(ExpectedAccountId("selfhosted"));
        full.GetProperty("name").GetString().Should().Be("Ada Lovelace");
        full.GetProperty("email").GetString().Should().Be("ada@example.test");
        full.GetProperty("plan").GetString().Should().Be("Pro");

        profile = new MobileAccountProfile(null, null, "Standard");
        var planOnly = await client.GetFromJsonAsync<JsonElement>("/mobile/v1/account");
        planOnly.EnumerateObject().Select(p => p.Name).Should().Equal("account", "plan");
    }

    private sealed class StubAccountProfileProvider(Func<MobileAccountProfile> profile)
        : IMobileAccountProfileProvider
    {
        public Task<MobileAccountProfile> GetAsync(CancellationToken cancellationToken) =>
            Task.FromResult(profile());
    }

    [Fact]
    public async Task Different_owner_keys_give_different_account_ids()
    {
        var ownerA = $"owner-{Guid.NewGuid():N}";
        var ownerB = $"owner-{Guid.NewGuid():N}";
        var clientA = AuthedClient(SeedMobileDevice("Account Owner A", ownerA));
        var clientB = AuthedClient(SeedMobileDevice("Account Owner B", ownerB));

        var responseA = await clientA.GetAsync("/mobile/v1/account");
        responseA.StatusCode.Should().Be(HttpStatusCode.OK);
        var bodyA = await responseA.Content.ReadAsStringAsync();
        bodyA.Should().NotContain(ownerA);
        var idA = JsonDocument.Parse(bodyA).RootElement.GetProperty("account").GetString()!;

        var responseB = await clientB.GetAsync("/mobile/v1/account");
        responseB.StatusCode.Should().Be(HttpStatusCode.OK);
        var bodyB = await responseB.Content.ReadAsStringAsync();
        bodyB.Should().NotContain(ownerB);
        var idB = JsonDocument.Parse(bodyB).RootElement.GetProperty("account").GetString()!;

        idA.Should().Be(ExpectedAccountId(ownerA));
        idB.Should().Be(ExpectedAccountId(ownerB));
        idA.Should().NotBe(idB);
    }

    [Fact]
    public async Task Unknown_mobile_paths_return_404_not_the_spa_shell()
    {
        var token = await PairMobileDeviceAsync("Unknown Path Phone");
        var mobile = AuthedClient(token);

        foreach (var path in new[] { "/mobile/v1/unknown", "/mobile/unknown" })
        {
            var response = await mobile.GetAsync(path);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
            var content = await response.Content.ReadAsStringAsync();
            content.Should().NotContain(LibraryEndpointFactory.SpaShellMarker, path);
        }

        var anonymous = await Client.GetAsync("/mobile/v1/unknown");
        anonymous.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Progress_sync_without_reopen_preserves_finished_at_on_a_finished_book()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Keep Finished Phone"));
        var book = await CreateBookAsync("Mobile Keep Finished", "Author M");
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
            var resp = await mobile.PostAsJsonAsync("/mobile/v1/progress/sync", new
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

        // Only the explicit "Read again" signal clears FinishedAt.
        var reopenBody = await PushAsync("reading", 26, "epubcfi(/6/10!/4/4,/1:26)", 3, reopen: true);
        var reopened = await ProgressAsync();
        reopened.FinishedAt.Should().BeNull("explicit reopen clears the finished state");
        reopened.ProgressPercent.Should().Be(26);
        reopened.LastLocation.Should().Be("epubcfi(/6/10!/4/4,/1:26)");
        var reopenedEntry = reopenBody.GetProperty("entries").EnumerateArray()
            .Single(e => e.GetProperty("book_id").GetString() == id);
        reopenedEntry.GetProperty("reading_status").GetString().Should().Be("reading");
        reopenedEntry.TryGetProperty("reopen", out _).Should().BeFalse(
            "reopen is a write-only signal and must not appear on the wire");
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

    private async Task<string> PairCarrelDeviceAsync(string name)
    {
        var startResp = await Client.PostAsJsonAsync("/carrel/v1/pair/start", new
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

        var poll = await Client.GetFromJsonAsync<JsonElement>($"/carrel/v1/pair/{pairId}");
        poll.GetProperty("status").GetString().Should().Be("approved");
        return poll.GetProperty("token").GetString()!;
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

    private static string ExpectedAccountId(string ownerKey)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes($"nostos:mobile-account:v1:{ownerKey}"));
        return Convert.ToBase64String(hash).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    private string SeedMobileDevice(string name, string ownerKey, IServiceProvider? services = null)
    {
        var token = CarrelTokens.Create();
        using var scope = (services ?? _factory.Services).CreateScope();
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

    private string SeedUnprefixedDevice(string name)
    {
        var token = CarrelTokens.Create();
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        db.CarrelDevices.Add(new CarrelDeviceModel
        {
            Id = Guid.NewGuid(),
            OwnerKey = "selfhosted",
            Name = name,
            PublicKey = $"{Guid.NewGuid():N}{Guid.NewGuid():N}",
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

    private async Task StoreBookFileAsync(Guid bookId, byte[] payload, string fileName)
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

    private async Task StoreBookCoverAsync(Guid bookId, byte[] payload)
    {
        using var scope = _factory.Services.CreateScope();
        var storage = scope.ServiceProvider.GetRequiredService<IBookAssetStorage>();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        await using var ms = new MemoryStream(payload);
        var savedName = await storage.SaveBookCoverAsync(bookId, ms, "cover.png");
        var row = await db.Books.SingleAsync(b => b.Id == bookId);
        row.FileDetails.SetCover(savedName);
        await db.SaveChangesAsync();
    }
}
