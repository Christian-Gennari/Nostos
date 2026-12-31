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
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Tests.Support;
using Nostos.Product.Storage;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Contract coverage for the additive paired-phone features: audiobooks in the
/// library feed, audio track streaming, listening positions and clips, mobile
/// book creation, paper-page quotes, resumable uploads and the To read list.
/// </summary>
public sealed class MobileAudiobookCaptureEndpointTests : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private readonly LibraryEndpointFactory _factory;

    public MobileAudiobookCaptureEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Capabilities_lists_the_new_audiobook_capture_and_reading_list_features()
    {
        var response = await Client.GetAsync("/mobile/v1/capabilities");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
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
    public async Task Mobile_library_lists_audio_metadata_and_ruelle_still_leaves_audiobooks_out()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Audio Library Phone"));
        var ruelle = AuthedClient(await PairRuelleDeviceAsync("Audio Library Kobo"));
        var ebookId = await CreateBookAsync("Mobile Ebook Companion", "Test Author");
        var singleId = await CreateBookAsync("Single M4B Audio", "Test Author", type: "audiobook");
        var multiId = await CreateBookAsync("Multi Track Audio", "Test Author", type: "audiobook");

        var audioBytes = Enumerable.Range(0, 2048).Select(i => (byte)(i * 3)).ToArray();
        using (var scope = _factory.Services.CreateScope())
        {
            var storage = scope.ServiceProvider.GetRequiredService<IBookAssetStorage>();
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            await using (var ms = new MemoryStream(audioBytes))
            {
                var saved = await storage.SaveBookFileAsync(singleId, ms, "single.m4b");
                var row = await db.Books.SingleAsync(b => b.Id == singleId);
                row.FileDetails.HasFile = true;
                row.FileDetails.FileName = saved;
                ((AudioBookModel)row).Duration = "01:02:03";
                row.FileDetails.ChaptersJson = JsonSerializer.Serialize(new[]
                {
                    new { Title = "Start", StartTime = 0.0 },
                    new { Title = "Middle", StartTime = 1000.0 },
                });
            }
            await db.SaveChangesAsync();
        }

        await SeedMultiTrackAsync(multiId);

        var response = await mobile.GetAsync("/mobile/v1/library?limit=100");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var books = (await response.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("books").EnumerateArray().ToList();

        var single = books.Single(b => b.GetProperty("id").GetString() == singleId.ToString("D"));
        single.GetProperty("type").GetString().Should().Be("audiobook");
        single.GetProperty("media_type").GetString().Should().Be("audiobook");
        single.GetProperty("format").GetString().Should().Be("m4b");
        single.GetProperty("duration_seconds").GetDouble().Should().Be(3723);
        single.TryGetProperty("tracks", out _).Should().BeFalse("a single-file book has no track list");
        var singleChapters = single.GetProperty("chapters").EnumerateArray().ToList();
        singleChapters.Should().HaveCount(2);
        singleChapters[0].GetProperty("title").GetString().Should().Be("Start");
        singleChapters[0].GetProperty("start_seconds").GetDouble().Should().Be(0);
        singleChapters[0].GetProperty("end_seconds").GetDouble().Should().Be(1000);
        singleChapters[1].GetProperty("title").GetString().Should().Be("Middle");
        singleChapters[1].GetProperty("start_seconds").GetDouble().Should().Be(1000);
        singleChapters[1].GetProperty("end_seconds").GetDouble().Should().Be(3723);

        var multi = books.Single(b => b.GetProperty("id").GetString() == multiId.ToString("D"));
        multi.GetProperty("media_type").GetString().Should().Be("audiobook");
        multi.GetProperty("format").GetString().Should().Be("mp3");
        multi.GetProperty("duration_seconds").GetDouble().Should().Be(661.5);
        var tracks = multi.GetProperty("tracks").EnumerateArray().ToList();
        tracks.Should().HaveCount(2);
        tracks[0].GetProperty("index").GetInt32().Should().Be(1);
        tracks[0].GetProperty("title").GetString().Should().Be("Opening");
        tracks[0].GetProperty("duration_seconds").GetDouble().Should().Be(600);
        tracks[0].GetProperty("start_offset_seconds").GetDouble().Should().Be(0);
        tracks[0].GetProperty("size_bytes").GetInt64().Should().Be(40_000);
        tracks[0].GetProperty("mime_type").GetString().Should().Be("audio/mpeg");
        tracks[0].GetProperty("etag").GetString().Should().NotBeNullOrWhiteSpace();
        tracks[1].GetProperty("index").GetInt32().Should().Be(2);
        tracks[1].GetProperty("title").GetString().Should().Be("Track 2");
        tracks[1].GetProperty("duration_seconds").GetDouble().Should().Be(61.5);
        tracks[1].GetProperty("start_offset_seconds").GetDouble().Should().Be(600);
        tracks[1].GetProperty("size_bytes").GetInt64().Should().Be(1_234);
        var chapters = multi.GetProperty("chapters").EnumerateArray().ToList();
        chapters.Should().HaveCount(2);
        chapters[0].GetProperty("end_seconds").GetDouble().Should().Be(600);
        chapters[1].GetProperty("start_seconds").GetDouble().Should().Be(600);
        chapters[1].GetProperty("end_seconds").GetDouble().Should().Be(661.5);

        var ebook = books.Single(b => b.GetProperty("id").GetString() == ebookId.ToString("D"));
        ebook.TryGetProperty("media_type", out _).Should().BeFalse();
        ebook.TryGetProperty("duration_seconds", out _).Should().BeFalse();
        ebook.TryGetProperty("tracks", out _).Should().BeFalse();
        ebook.TryGetProperty("chapters", out _).Should().BeFalse();

        var ruelleLibrary = await ruelle.GetFromJsonAsync<JsonElement>("/ruelle/v1/library");
        var ruelleIds = ruelleLibrary.GetProperty("books").EnumerateArray()
            .Select(b => b.GetProperty("book_id").GetString())
            .ToList();
        ruelleIds.Should().Contain(ebookId.ToString("D"));
        ruelleIds.Should().NotContain(singleId.ToString("D"));
        ruelleIds.Should().NotContain(multiId.ToString("D"));
    }

    [Fact]
    public async Task Track_route_streams_with_ranges_is_inline_and_checks_availability()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Track Phone"));
        var bookId = await CreateBookAsync("Track Range Book", "Test Author", type: "audiobook");
        await SeedMultiTrackAsync(bookId);

        var whole = await mobile.GetAsync($"/mobile/v1/books/{bookId:D}/tracks/1");
        whole.StatusCode.Should().Be(HttpStatusCode.OK);
        whole.Content.Headers.ContentType!.MediaType.Should().Be("audio/mpeg");
        whole.Headers.AcceptRanges.Should().Contain("bytes");
        whole.Headers.ETag.Should().NotBeNull();
        whole.Content.Headers.ContentDisposition.Should().BeNull();
        (await whole.Content.ReadAsByteArrayAsync()).Should().Equal(TrackOneBytes());

        using var rangeRequest = new HttpRequestMessage(HttpMethod.Get, $"/mobile/v1/books/{bookId:D}/tracks/1");
        rangeRequest.Headers.Range = new RangeHeaderValue(1000, 1999);
        var partial = await mobile.SendAsync(rangeRequest);
        partial.StatusCode.Should().Be(HttpStatusCode.PartialContent);
        partial.Content.Headers.ContentRange!.ToString().Should().Be("bytes 1000-1999/40000");
        (await partial.Content.ReadAsByteArrayAsync()).Should().Equal(TrackOneBytes()[1000..2000]);

        (await mobile.GetAsync($"/mobile/v1/books/{bookId:D}/tracks/3")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
        (await mobile.GetAsync($"/mobile/v1/books/{Guid.NewGuid():D}/tracks/1")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Listening_position_in_seconds_syncs_with_the_web_progress_and_album_duration()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Audio Progress Phone"));
        var bookId = await CreateBookAsync("Listening Position Book", "Test Author", type: "audiobook");
        await SeedMultiTrackAsync(bookId);

        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
        var push = await mobile.PostAsJsonAsync("/mobile/v1/progress/sync", new
        {
            since = (string?)null,
            entries = new object[]
            {
                new
                {
                    book_id = bookId.ToString("D"),
                    position_seconds = 300.5,
                    reading_status = "reading",
                    updated_at = now,
                    playback_rate = 1.25,
                },
            },
        });
        push.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await push.Content.ReadFromJsonAsync<JsonElement>();
        var entry = body.GetProperty("entries").EnumerateArray()
            .Single(e => e.GetProperty("book_id").GetString() == bookId.ToString("D"));
        entry.GetProperty("locator").GetString().Should().Be("300.5");
        entry.GetProperty("position_seconds").GetDouble().Should().Be(300.5);
        entry.GetProperty("audio_seconds").GetDouble().Should().Be(300.5);
        entry.GetProperty("percent").GetDouble().Should().Be(45);
        entry.GetProperty("reading_status").GetString().Should().Be("reading");

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var row = await db.Books.AsNoTracking().SingleAsync(b => b.Id == bookId);
            row.Progress.LastLocation.Should().Be("300.5");
            row.Progress.ProgressPercent.Should().Be(45);
            row.Progress.PlaybackRate.Should().Be(1.25);
            row.Progress.LastReadAt.Should().NotBeNull();
        }

        // A newer position saved by the web player is pulled back with the
        // seconds fields derived from the stored locator.
        var webTime = DateTime.UtcNow.AddMinutes(5);
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var row = await db.Books.SingleAsync(b => b.Id == bookId);
            row.Progress.LastLocation = "450";
            row.Progress.ProgressPercent = 68;
            row.Progress.LastReadAt = webTime;
            await db.SaveChangesAsync();
        }

        var pull = await mobile.PostAsJsonAsync("/mobile/v1/progress/sync", new
        {
            since = (string?)null,
            entries = Array.Empty<object>(),
        });
        pull.StatusCode.Should().Be(HttpStatusCode.OK);
        var pulled = (await pull.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("entries").EnumerateArray()
            .Single(e => e.GetProperty("book_id").GetString() == bookId.ToString("D"));
        pulled.GetProperty("locator").GetString().Should().Be("450");
        pulled.GetProperty("position_seconds").GetDouble().Should().Be(450);
        pulled.GetProperty("audio_seconds").GetDouble().Should().Be(450);
        pulled.GetProperty("percent").GetDouble().Should().Be(68);
    }

    [Fact]
    public async Task Audio_clips_round_trip_between_mobile_and_the_web_note_schema()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Clip Phone"));
        var ruelle = AuthedClient(await PairRuelleDeviceAsync("Clip Kobo"));
        var bookId = await CreateBookAsync("Clip Book", "Test Author", type: "audiobook");

        var noteId = Guid.NewGuid().ToString("D");
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
        var push = await mobile.PostAsJsonAsync("/mobile/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = bookId.ToString("D"),
                    kind = "passage",
                    content = "Clip note with [[Memory]].",
                    passage_title = "Opening clip",
                    source_anchor_kind = "audio_clip",
                    clip_start_seconds = 10.5,
                    clip_end_seconds = 42.0,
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
        pushed.GetProperty("kind").GetString().Should().Be("passage");
        pushed.GetProperty("source_anchor_kind").GetString().Should().Be("audio_timestamp");
        pushed.GetProperty("source_anchor_value").GetString().Should().Be("10.5");
        pushed.GetProperty("passage_end").GetString().Should().Be("42");
        pushed.GetProperty("clip_start_seconds").GetDouble().Should().Be(10.5);
        pushed.GetProperty("clip_end_seconds").GetDouble().Should().Be(42);
        pushed.GetProperty("anchor_verified").GetBoolean().Should().BeTrue();

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var note = await db.Notes.AsNoTracking()
                .Include(n => n.NoteTopics).ThenInclude(nt => nt.Topic)
                .SingleAsync(n => n.Id == Guid.Parse(noteId));
            note.Kind.Should().Be(NoteKinds.Passage);
            note.SourceAnchorKind.Should().Be(NoteAnchors.AudioTimestamp);
            note.SourceAnchorValue.Should().Be("10.5");
            note.PassageEnd.Should().Be("42");
            note.PassageTitle.Should().Be("Opening clip");
            note.AnchorVerified.Should().BeTrue();
            note.CfiRange.Should().BeNull();
            note.NoteTopics.Select(link => link.Topic.Topic).Should().Contain("Memory");
        }

        // The web clip created through the canonical note service is visible on
        // the phone with the same seconds fields and the web anchor schema.
        Guid webNoteId;
        using (var scope = _factory.Services.CreateScope())
        {
            var notes = scope.ServiceProvider.GetRequiredService<INoteService>();
            var created = await notes.CreateAsync(bookId, new CreateNoteDto(
                Content: "Made in the web player.",
                Kind: NoteKinds.Passage,
                PassageTitle: "Web clip",
                SourceAnchorKind: NoteAnchors.AudioTimestamp,
                SourceAnchorValue: "120",
                PassageEnd: "150",
                AnchorVerified: true));
            created.Success.Should().BeTrue();
            webNoteId = created.Value!.Id;
        }

        var pull = await mobile.PostAsJsonAsync("/mobile/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = Array.Empty<object>(),
        });
        pull.StatusCode.Should().Be(HttpStatusCode.OK);
        var seen = (await pull.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == webNoteId.ToString("D"));
        seen.GetProperty("kind").GetString().Should().Be("passage");
        seen.GetProperty("source_anchor_kind").GetString().Should().Be("audio_timestamp");
        seen.GetProperty("source_anchor_value").GetString().Should().Be("120");
        seen.GetProperty("passage_end").GetString().Should().Be("150");
        seen.GetProperty("clip_start_seconds").GetDouble().Should().Be(120);
        seen.GetProperty("clip_end_seconds").GetDouble().Should().Be(150);
        seen.GetProperty("anchor_verified").GetBoolean().Should().BeTrue();

        // And the shared merge service still carries the mobile clip to Ruelle.
        var ruellePull = await ruelle.PostAsJsonAsync("/ruelle/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = Array.Empty<object>(),
        });
        ruellePull.StatusCode.Should().Be(HttpStatusCode.OK);
        var ruelleSeen = (await ruellePull.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        ruelleSeen.GetProperty("kind").GetString().Should().Be("passage");
        ruelleSeen.GetProperty("source_anchor_kind").GetString().Should().Be("audio_timestamp");
        ruelleSeen.GetProperty("passage_end").GetString().Should().Be("42");
    }

    [Fact]
    public async Task Mobile_creates_or_matches_books_by_isbn_or_exact_title_and_author()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Capture Book Phone"));
        var revisionBefore = (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision"))
            .GetProperty("revision").GetString();

        var created = await mobile.PostAsJsonAsync("/mobile/v1/books", new
        {
            title = "  Stoner  ",
            author = "John Williams",
            isbn = "978-1-59017-199-8",
            media_type = "physical",
            format = "paper",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var createdBody = await created.Content.ReadFromJsonAsync<JsonElement>();
        createdBody.GetProperty("matched").GetBoolean().Should().BeFalse();
        var bookId = createdBody.GetProperty("id").GetString()!;
        createdBody.GetProperty("book").GetProperty("type").GetString().Should().Be("physical");
        createdBody.GetProperty("book").GetProperty("title").GetString().Should().Be("Stoner");

        var revisionAfterCreate = (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision"))
            .GetProperty("revision").GetString();
        revisionAfterCreate.Should().NotBe(revisionBefore);

        // Exact title and author match, different type and case: still the same book.
        var byTitle = await mobile.PostAsJsonAsync("/mobile/v1/books", new
        {
            title = "stoner",
            author = "john williams",
            format = "epub",
        });
        byTitle.StatusCode.Should().Be(HttpStatusCode.OK);
        var byTitleBody = await byTitle.Content.ReadFromJsonAsync<JsonElement>();
        byTitleBody.GetProperty("matched").GetBoolean().Should().BeTrue();
        byTitleBody.GetProperty("id").GetString().Should().Be(bookId);

        // ISBN match with different punctuation.
        var byIsbn = await mobile.PostAsJsonAsync("/mobile/v1/books", new
        {
            title = "Some Other Title",
            author = "Other Author",
            isbn = "9781590171998",
        });
        byIsbn.StatusCode.Should().Be(HttpStatusCode.OK);
        var byIsbnBody = await byIsbn.Content.ReadFromJsonAsync<JsonElement>();
        byIsbnBody.GetProperty("matched").GetBoolean().Should().BeTrue();
        byIsbnBody.GetProperty("id").GetString().Should().Be(bookId);

        var revisionAfterMatches = (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision"))
            .GetProperty("revision").GetString();
        revisionAfterMatches.Should().Be(revisionAfterCreate);

        (await mobile.PostAsJsonAsync("/mobile/v1/books", new { title = "   " })).StatusCode
            .Should().Be(HttpStatusCode.BadRequest);
        (await mobile.PostAsJsonAsync("/mobile/v1/books", new { title = "Bad ISBN", isbn = "12345" })).StatusCode
            .Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Mobile_adds_an_audio_file_beside_the_ebook_with_the_same_title()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Edition File Phone"));
        var ebook = await CreateMobileBookAsync(mobile, "Notes from Underground", "Fyodor Dostoevsky");

        // What the released phone sends for a file: a format and a media type.
        var response = await mobile.PostAsJsonAsync("/mobile/v1/books", new
        {
            title = "Notes from Underground",
            author = "Fyodor Dostoevsky",
            format = "m4b",
            media_type = "audiobook",
            isbn = "9780679734529",
        });

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        var audio = Guid.Parse(body.GetProperty("id").GetString()!);
        audio.Should().NotBe(ebook);
        body.GetProperty("book").GetProperty("type").GetString().Should().Be("audiobook");
        (await WorkIdOfAsync(audio)).Should().Be(await WorkIdOfAsync(ebook));
    }

    [Fact]
    public async Task Mobile_adds_an_edition_to_the_named_book_once_whatever_its_title()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Add Edition Phone"));
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/capabilities"))
            .GetProperty("features").EnumerateArray().Select(f => f.GetString())
            .Should().Contain("add_edition");
        var book = await CreateMobileBookAsync(mobile, "The Idiot, Penguin", "Dostoevsky", mediaType: "physical");
        var request = new
        {
            title = "Idioten",
            author = "Fjodor Dostojevskij",
            type = "physical",
            edition_of = book,
            client_id = Guid.NewGuid(),
        };

        var first = await mobile.PostAsJsonAsync("/mobile/v1/books", request);
        first.StatusCode.Should().Be(HttpStatusCode.Created);
        var edition = Guid.Parse((await first.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString()!);
        edition.Should().NotBe(book);
        (await WorkIdOfAsync(edition)).Should().Be(await WorkIdOfAsync(book));

        // The answer was lost on the way: the same create again is the same book.
        var retry = await mobile.PostAsJsonAsync("/mobile/v1/books", request);
        retry.IsSuccessStatusCode.Should().BeTrue();
        (await retry.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()
            .Should().Be(edition.ToString());

        var unknown = await mobile.PostAsJsonAsync("/mobile/v1/books", new
        {
            title = "Nowhere",
            type = "physical",
            edition_of = Guid.NewGuid(),
        });
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    private async Task<Guid> WorkIdOfAsync(Guid bookId)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        return await db.Books.AsNoTracking().Where(b => b.Id == bookId).Select(b => b.WorkId).SingleAsync();
    }

    [Fact]
    public async Task Paper_book_quote_with_page_number_uses_the_web_anchor_schema()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Paper Quote Phone"));
        var bookResponse = await mobile.PostAsJsonAsync("/mobile/v1/books", new
        {
            title = "Paper Book For Quotes",
            author = "Paper Author",
            media_type = "paper",
        });
        bookResponse.StatusCode.Should().Be(HttpStatusCode.Created);
        var bookId = Guid.Parse((await bookResponse.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString()!);

        var noteId = Guid.NewGuid().ToString("D");
        var now = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'");
        var push = await mobile.PostAsJsonAsync("/mobile/v1/annotations/sync", new
        {
            since = (string?)null,
            annotations = new object[]
            {
                new
                {
                    note_id = noteId,
                    book_id = bookId.ToString("D"),
                    kind = "note",
                    selected_text = "A line read from a photographed page.",
                    content = "My note on [[Reading]].",
                    capture_source = "photo",
                    source_anchor_kind = "paper_page",
                    source_anchor_value = "143",
                    anchor_verified = false,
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
        pushed.GetProperty("source_anchor_kind").GetString().Should().Be("physical_page");
        pushed.GetProperty("source_anchor_value").GetString().Should().Be("143");

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var note = await db.Notes.AsNoTracking().SingleAsync(n => n.Id == Guid.Parse(noteId));
            note.BookId.Should().Be(bookId);
            note.SelectedText.Should().Be("A line read from a photographed page.");
            note.Content.Should().Contain("[[Reading]]");
            note.SourceAnchorKind.Should().Be("physical_page");
            note.SourceAnchorValue.Should().Be("143");
            note.AnchorVerified.Should().BeFalse();
            note.CaptureSource.Should().Be("photo");
        }
    }

    [Fact]
    public async Task Resumable_upload_resumes_after_offset_validates_and_publishes_the_file()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Upload Phone"));
        var book = await CreateMobileBookAsync(mobile, "Upload Target", "Test Author");
        var epub = TestEpub.Build(
            [("ch1.xhtml", "<p>Chapter one.</p>")],
            "<li><a href=\"ch1.xhtml\">Chapter one</a></li>");
        var sha = Convert.ToHexStringLower(SHA256.HashData(epub));
        var revisionBefore = (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision"))
            .GetProperty("revision").GetString();

        // Disallowed extension is refused at creation.
        var badType = await mobile.PostAsJsonAsync($"/mobile/v1/books/{book}/file/uploads", new
        {
            file_name = "book.exe",
            total_bytes = 10,
            content_type = "application/octet-stream",
            sha256 = sha,
        });
        badType.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var create = await mobile.PostAsJsonAsync($"/mobile/v1/books/{book}/file/uploads", new
        {
            file_name = "upload.epub",
            total_bytes = epub.Length,
            content_type = "application/epub+zip",
            sha256 = sha,
        });
        create.StatusCode.Should().Be(HttpStatusCode.Created);
        create.Headers.GetValues("Upload-Offset").Should().Equal("0");
        var created = await create.Content.ReadFromJsonAsync<JsonElement>();
        var uploadId = created.GetProperty("upload_id").GetString()!;
        created.GetProperty("offset").GetInt64().Should().Be(0);

        var split = epub.Length / 2;
        var first = await PatchUploadAsync(mobile, book, uploadId, 0, epub[..split]);
        first.StatusCode.Should().Be(HttpStatusCode.OK);
        first.Headers.GetValues("Upload-Offset").Should().Equal(split.ToString());
        (await first.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("offset").GetInt64().Should().Be(split);

        // A bad offset is refused and the recorded offset stays unchanged.
        var badOffset = await PatchUploadAsync(mobile, book, uploadId, 0, epub[..1]);
        badOffset.StatusCode.Should().Be(HttpStatusCode.Conflict);
        badOffset.Headers.GetValues("Upload-Offset").Should().Equal(split.ToString());

        var second = await PatchUploadAsync(mobile, book, uploadId, split, epub[split..]);
        second.StatusCode.Should().Be(HttpStatusCode.OK);
        second.Headers.GetValues("Upload-Offset").Should().Equal(epub.Length.ToString());

        // Another owner cannot see this upload.
        var otherOwner = AuthedClient(SeedMobileDevice("Upload Other Owner", $"owner-{Guid.NewGuid():N}"));
        var foreign = await PatchUploadAsync(otherOwner, book, uploadId, epub.Length, []);
        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await otherOwner.PostAsync(
                $"/mobile/v1/books/{book}/file/uploads/{uploadId}/complete", null))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);

        var complete = await mobile.PostAsync(
            $"/mobile/v1/books/{book}/file/uploads/{uploadId}/complete", null);
        complete.StatusCode.Should().Be(HttpStatusCode.OK);
        var completed = await complete.Content.ReadFromJsonAsync<JsonElement>();
        completed.GetProperty("completed").GetBoolean().Should().BeTrue();
        completed.GetProperty("bytes").GetInt64().Should().Be(epub.Length);
        completed.GetProperty("sha256").GetString().Should().Be(sha);
        completed.GetProperty("file_name").GetString().Should().Be("book.epub");

        // The phone may never have seen that answer. Asking again gives the same
        // one, and the session still reads as complete.
        var again = await mobile.PostAsync(
            $"/mobile/v1/books/{book}/file/uploads/{uploadId}/complete", null);
        again.StatusCode.Should().Be(HttpStatusCode.OK);
        (await again.Content.ReadAsStringAsync()).Should().Be(await complete.Content.ReadAsStringAsync());
        var finishedStatus = await mobile.GetFromJsonAsync<JsonElement>(
            $"/mobile/v1/books/{book}/file/uploads/{uploadId}");
        finishedStatus.GetProperty("complete").GetBoolean().Should().BeTrue();
        finishedStatus.GetProperty("offset").GetInt64().Should().Be(epub.Length);
        // A host may count session folders as open uploads, so a finished one goes.
        Directory.EnumerateDirectories(
                Path.Combine(_factory.Services.GetRequiredService<IProductScratchStorage>().Root, "mobile-uploads"),
                Guid.Parse(uploadId).ToString("N"),
                SearchOption.AllDirectories)
            .Should().BeEmpty("a finished upload frees its place");

        var revisionAfter = (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision"))
            .GetProperty("revision").GetString();
        revisionAfter.Should().NotBe(revisionBefore);

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var row = await db.Books.AsNoTracking().SingleAsync(b => b.Id == book);
            row.FileDetails.HasFile.Should().BeTrue();
            row.FileDetails.FileName.Should().Be("book.epub");
        }

        var downloaded = await mobile.GetAsync($"/mobile/v1/books/{book:D}/file");
        downloaded.StatusCode.Should().Be(HttpStatusCode.OK);
        (await downloaded.Content.ReadAsByteArrayAsync()).Should().Equal(epub);

        // A file whose bytes are not an EPUB is refused at completion.
        var invalidCreate = await mobile.PostAsJsonAsync($"/mobile/v1/books/{book}/file/uploads?replace=true", new
        {
            file_name = "broken.epub",
            total_bytes = 5,
            content_type = "application/epub+zip",
        });
        invalidCreate.StatusCode.Should().Be(HttpStatusCode.Created);
        var invalidId = (await invalidCreate.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("upload_id").GetString()!;
        (await PatchUploadAsync(
            mobile, book, invalidId, 0, Encoding.UTF8.GetBytes("hello"))).StatusCode
            .Should().Be(HttpStatusCode.OK);
        var invalidComplete = await mobile.PostAsync(
            $"/mobile/v1/books/{book}/file/uploads/{invalidId}/complete", null);
        invalidComplete.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Single_shot_put_upload_publishes_a_small_audio_file()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Put Upload Phone"));
        var book = await CreateMobileBookAsync(mobile, "Single Shot Audio", "Test Author", mediaType: "audiobook");

        // Real MPEG-1 Layer III frames: uploads check the bytes are playable audio.
        var mp3 = new byte[40 * 417];
        for (var offset = 0; offset < mp3.Length; offset += 417)
        {
            mp3[offset] = 0xFF;
            mp3[offset + 1] = 0xFB;
            mp3[offset + 2] = 0x90;
        }
        using var request = new HttpRequestMessage(HttpMethod.Put, $"/mobile/v1/books/{book:D}/file");
        request.Headers.TryAddWithoutValidation("X-File-Name", "short.mp3");
        request.Content = new ByteArrayContent(mp3);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("audio/mpeg");
        var response = await mobile.SendAsync(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("completed").GetBoolean().Should().BeTrue();
        body.GetProperty("file_name").GetString().Should().Be("book.mp3");

        var downloaded = await mobile.GetAsync($"/mobile/v1/books/{book:D}/file");
        downloaded.StatusCode.Should().Be(HttpStatusCode.OK);
        (await downloaded.Content.ReadAsByteArrayAsync()).Should().Equal(mp3);
    }

    [Fact]
    public async Task Reading_list_crud_reorder_next_up_etag_304_and_token_scope()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Reading List Phone"));
        var ruelle = AuthedClient(await PairRuelleDeviceAsync("Reading List Kobo"));

        var emptyResponse = await mobile.GetAsync("/mobile/v1/reading-list");
        emptyResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        emptyResponse.Headers.CacheControl?.NoStore.Should().BeTrue();
        var emptyEtag = emptyResponse.Headers.ETag!.ToString();
        emptyResponse.Headers.ETag!.IsWeak.Should().BeFalse();
        (await emptyResponse.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("entries").GetArrayLength().Should().Be(0);

        // Conditional read answers 304 without a body.
        using (var conditional = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/reading-list"))
        {
            conditional.Headers.IfNoneMatch.ParseAdd(emptyEtag);
            using var notModified = await mobile.SendAsync(conditional);
            notModified.StatusCode.Should().Be(HttpStatusCode.NotModified);
            notModified.Headers.ETag!.ToString().Should().Be(emptyEtag);
            (await notModified.Content.ReadAsByteArrayAsync()).Should().BeEmpty();
        }

        var linkedBook = await CreateMobileBookAsync(mobile, "Owned For Reading List", "List Author");
        var createA = await mobile.PostAsJsonAsync("/mobile/v1/reading-list", new
        {
            title = "Stoner",
            author = "John Williams",
            isbn = "978-1-59017-199-8",
            notes = "Winter book.",
            book_id = linkedBook,
            is_next_up = true,
        });
        createA.StatusCode.Should().Be(HttpStatusCode.Created);
        var entryA = await createA.Content.ReadFromJsonAsync<JsonElement>();
        var idA = entryA.GetProperty("id").GetString()!;
        entryA.GetProperty("title").GetString().Should().Be("Stoner");
        entryA.GetProperty("notes").GetString().Should().Be("Winter book.");
        entryA.GetProperty("isbn").GetString().Should().Be("9781590171998");
        entryA.GetProperty("is_next_up").GetBoolean().Should().BeTrue();
        entryA.GetProperty("next_position").GetInt32().Should().Be(0);
        entryA.GetProperty("book_id").GetString().Should().Be(linkedBook.ToString("D"));

        var createB = await mobile.PostAsJsonAsync("/mobile/v1/reading-list", new
        {
            title = "Middlemarch",
            author = "George Eliot",
        });
        createB.StatusCode.Should().Be(HttpStatusCode.Created);
        var idB = (await createB.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString()!;

        var listResponse = await mobile.GetAsync("/mobile/v1/reading-list");
        listResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var listEtag = listResponse.Headers.ETag!.ToString();
        listEtag.Should().NotBe(emptyEtag);
        var listBody = await listResponse.Content.ReadFromJsonAsync<JsonElement>();
        listBody.GetProperty("entries").EnumerateArray()
            .Select(e => e.GetProperty("id").GetString())
            .Should().Equal(idA, idB);

        // The old tag is stale now, so the list is answered in full.
        using (var stale = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/reading-list"))
        {
            stale.Headers.IfNoneMatch.ParseAdd(emptyEtag);
            using var response = await mobile.SendAsync(stale);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var updateB = await mobile.PatchAsJsonAsync($"/mobile/v1/reading-list/{idB}", new
        {
            title = "Middlemarch (edited)",
            notes = "Later.",
            is_next_up = true,
        });
        updateB.StatusCode.Should().Be(HttpStatusCode.OK);
        var updatedB = await updateB.Content.ReadFromJsonAsync<JsonElement>();
        updatedB.GetProperty("title").GetString().Should().Be("Middlemarch (edited)");
        updatedB.GetProperty("notes").GetString().Should().Be("Later.");
        updatedB.GetProperty("is_next_up").GetBoolean().Should().BeTrue();
        updatedB.GetProperty("next_position").GetInt32().Should().Be(1);

        var reorder = await mobile.PutAsJsonAsync("/mobile/v1/reading-list/order", new
        {
            ids = new[] { idB, idA },
        });
        reorder.StatusCode.Should().Be(HttpStatusCode.OK);
        var reordered = await reorder.Content.ReadFromJsonAsync<JsonElement>();
        reordered.GetProperty("entries").EnumerateArray()
            .Select(e => e.GetProperty("id").GetString())
            .Should().Equal(idB, idA);

        var demote = await mobile.PatchAsJsonAsync($"/mobile/v1/reading-list/{idB}", new
        {
            is_next_up = false,
        });
        demote.StatusCode.Should().Be(HttpStatusCode.OK);
        var demoted = await demote.Content.ReadFromJsonAsync<JsonElement>();
        demoted.GetProperty("is_next_up").GetBoolean().Should().BeFalse();
        demoted.TryGetProperty("next_position", out _).Should().BeFalse();

        (await mobile.DeleteAsync($"/mobile/v1/reading-list/{idA}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/reading-list/{idA}")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);

        // Only phone tokens can use the additive mobile routes.
        foreach (var response in new[]
        {
            await ruelle.GetAsync("/mobile/v1/reading-list"),
            await ruelle.PostAsJsonAsync("/mobile/v1/reading-list", new { title = "No" }),
            await ruelle.PutAsJsonAsync("/mobile/v1/reading-list/order", new { ids = Array.Empty<string>() }),
            await ruelle.PostAsJsonAsync("/mobile/v1/books", new { title = "No" }),
            await ruelle.PostAsJsonAsync($"/mobile/v1/books/{linkedBook}/file/uploads", new { file_name = "a.epub", total_bytes = 1 }),
            await ruelle.PutAsJsonAsync($"/mobile/v1/books/{linkedBook}/file", new { }),
            await ruelle.GetAsync($"/mobile/v1/books/{linkedBook}/tracks/1"),
        })
        {
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
        }
    }

    private static readonly byte[] TrackOne =
        Enumerable.Range(0, 40_000).Select(i => (byte)(i * 7)).ToArray();

    private static readonly byte[] TrackTwo =
        Enumerable.Range(0, 1_234).Select(i => (byte)(i * 13)).ToArray();

    private static byte[] TrackOneBytes() => TrackOne;

    private async Task SeedMultiTrackAsync(Guid bookId)
    {
        var folder = Path.Combine(_factory.BooksRootPath, bookId.ToString());
        Directory.CreateDirectory(folder);
        var tracks = new List<BookTrack>
        {
            new(1, BookTrackFormats.CanonicalFileName(1, ".mp3"), "audio/mpeg", 600_000, TrackOne.Length, Crc32.Compute(TrackOne), "Opening"),
            new(2, BookTrackFormats.CanonicalFileName(2, ".mp3"), "audio/mpeg", 61_500, TrackTwo.Length, Crc32.Compute(TrackTwo), null),
        };
        await File.WriteAllBytesAsync(Path.Combine(folder, tracks[0].FileName), TrackOne);
        await File.WriteAllBytesAsync(Path.Combine(folder, tracks[1].FileName), TrackTwo);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var stored = await db.Books.SingleAsync(b => b.Id == bookId);
        stored.FileDetails.HasFile = true;
        stored.FileDetails.FileName = null;
        stored.FileDetails.TracksJson = BookTrackList.Serialize(tracks);
        stored.FileDetails.ChaptersJson = JsonSerializer.Serialize(new[]
        {
            new { Title = "Opening", StartTime = 0.0 },
            new { Title = "Second", StartTime = 600.0 },
        });
        ((AudioBookModel)stored).Duration = "00:10:00";
        await db.SaveChangesAsync();
    }

    private async Task<Guid> CreateBookAsync(string title, string author, string type = "ebook")
    {
        var response = await Client.PostAsJsonAsync("/api/books", new
        {
            type,
            title,
            author,
            forceCreate = true,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await response.Content.ReadFromJsonAsync<BookDto>())!.Id;
    }

    private async Task<Guid> CreateMobileBookAsync(
        HttpClient mobile,
        string title,
        string author,
        string? mediaType = "ebook")
    {
        var response = await mobile.PostAsJsonAsync("/mobile/v1/books", new
        {
            title,
            author,
            media_type = mediaType,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return Guid.Parse((await response.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString()!);
    }

    private static async Task<HttpResponseMessage> PatchUploadAsync(
        HttpClient client,
        Guid bookId,
        string uploadId,
        long offset,
        byte[] bytes)
    {
        var request = new HttpRequestMessage(
            HttpMethod.Patch,
            $"/mobile/v1/books/{bookId:D}/file/uploads/{uploadId}");
        request.Headers.TryAddWithoutValidation("Upload-Offset", offset.ToString());
        request.Content = new ByteArrayContent(bytes);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        return await client.SendAsync(request);
    }

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private async Task<string> PairMobileDeviceAsync(string name)
    {
        var start = await Client.PostAsJsonAsync("/mobile/v1/pair/start", new
        {
            device_name = name,
            device_pubkey = $"{Guid.NewGuid():N}{Guid.NewGuid():N}",
        });
        start.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await start.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;
        (await Client.PostAsync($"/api/carrel/pairing/{code}/approve", null)).StatusCode
            .Should().Be(HttpStatusCode.OK);
        var poll = await Client.GetFromJsonAsync<JsonElement>($"/mobile/v1/pair/{pairId}");
        return poll.GetProperty("token").GetString()!;
    }

    private async Task<string> PairRuelleDeviceAsync(string name)
    {
        var start = await Client.PostAsJsonAsync("/ruelle/v1/pair/start", new
        {
            device_name = name,
            device_pubkey = $"ed25519:{Guid.NewGuid():N}",
        });
        start.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await start.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;
        (await Client.PostAsync($"/api/carrel/pairing/{code}/approve", null)).StatusCode
            .Should().Be(HttpStatusCode.OK);
        var poll = await Client.GetFromJsonAsync<JsonElement>($"/ruelle/v1/pair/{pairId}");
        return poll.GetProperty("token").GetString()!;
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
