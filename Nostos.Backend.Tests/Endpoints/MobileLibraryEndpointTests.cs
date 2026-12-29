using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Enums;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Full-host HTTP coverage for the paired-phone library snapshot feed
/// (<c>/mobile/v1/library</c>, <c>/mobile/v1/library/revision</c> and
/// <c>/mobile/v1/collections</c>): keyset pages, revision changes, limits,
/// book fields and collection links.
/// </summary>
public sealed class MobileLibraryEndpointTests : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private readonly LibraryEndpointFactory _factory;

    public MobileLibraryEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Pages_cover_every_ready_book_exactly_once_with_limit_100()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Pagination Phone"));
        var seeded = await SeedBooksAsync(250);

        var pages = new List<JsonElement>();
        string? next = null;
        string? firstRevision = null;
        for (var guard = 0; guard < 10; guard++)
        {
            var url = next is null
                ? "/mobile/v1/library?limit=100"
                : $"/mobile/v1/library?limit=100&after={Uri.EscapeDataString(next)}";
            var response = await authed.GetAsync(url);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();

            var page = await response.Content.ReadFromJsonAsync<JsonElement>();
            var revision = page.GetProperty("revision").GetString();
            revision.Should().NotBeNullOrWhiteSpace();
            firstRevision ??= revision;
            revision.Should().Be(firstRevision, "the library did not change between pages");

            pages.Add(page);
            next = page.GetProperty("next").GetString();
            if (next is null)
                break;
        }

        pages.Should().HaveCount(3);
        pages.Select(p => p.GetProperty("books").GetArrayLength()).Should().Equal(100, 100, 50);

        var ids = pages
            .SelectMany(page => page.GetProperty("books").EnumerateArray()
                .Select(book => book.GetProperty("id").GetString()!))
            .ToList();
        ids.Should().HaveCount(250);
        ids.Should().OnlyHaveUniqueItems();
        ids.Should().BeEquivalentTo(seeded);

        var revisionResponse = await authed.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision");
        revisionResponse.EnumerateObject().Select(p => p.Name).Should().Equal("revision");
        revisionResponse.GetProperty("revision").GetString().Should().Be(firstRevision);
    }

    [Fact]
    public async Task A_book_added_between_pages_changes_the_revision()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Revision Phone"));
        await SeedBooksAsync(3);

        var firstResponse = await authed.GetAsync("/mobile/v1/library?limit=2");
        firstResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var first = await firstResponse.Content.ReadFromJsonAsync<JsonElement>();
        var firstRevision = first.GetProperty("revision").GetString()!;
        var next = first.GetProperty("next").GetString();
        next.Should().NotBeNullOrWhiteSpace();
        first.GetProperty("books").GetArrayLength().Should().Be(2);

        await SeedBooksAsync(1);

        var secondResponse = await authed.GetAsync(
            $"/mobile/v1/library?limit=2&after={Uri.EscapeDataString(next!)}");
        secondResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var second = await secondResponse.Content.ReadFromJsonAsync<JsonElement>();
        second.GetProperty("revision").GetString().Should().NotBe(firstRevision);

        var revision = await authed.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision");
        revision.GetProperty("revision").GetString().Should().Be(second.GetProperty("revision").GetString());
    }

    [Fact]
    public async Task Limit_out_of_range_is_refused_and_unknown_after_is_accepted_as_a_key()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Bounds Phone"));

        foreach (var limit in new[] { "0", "-1", "201", "abc" })
        {
            var refused = await authed.GetAsync($"/mobile/v1/library?limit={limit}");
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest, $"limit={limit}");
        }

        (await authed.GetAsync("/mobile/v1/library?limit=200")).StatusCode
            .Should().Be(HttpStatusCode.OK);
        (await authed.GetAsync("/mobile/v1/library")).StatusCode
            .Should().Be(HttpStatusCode.OK);

        var unknownAfter = await authed.GetAsync(
            $"/mobile/v1/library?after={Guid.NewGuid():D}&limit=10");
        unknownAfter.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await unknownAfter.Content.ReadFromJsonAsync<JsonElement>();
        body.TryGetProperty("revision", out _).Should().BeTrue();
        body.GetProperty("books").ValueKind.Should().Be(JsonValueKind.Array);
        body.TryGetProperty("next", out _).Should().BeTrue();

        (await authed.GetAsync("/mobile/v1/library?after=not-a-guid")).StatusCode
            .Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Library_lists_all_three_types_with_snake_case_fields_and_omits_nulls()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Fields Phone"));
        var readAt = new DateTime(2026, 12, 2, 10, 0, 0, DateTimeKind.Utc);
        var finishedAt = new DateTime(2026, 12, 3, 11, 30, 0, DateTimeKind.Utc);
        var addedAt = new DateTime(2026, 12, 1, 9, 0, 0, DateTimeKind.Utc);

        var work = new WorkModel
        {
            Title = "Three Types",
            Author = "Test Author",
            NormalizedTitle = "THREE TYPES",
            NormalizedAuthor = "TEST AUTHOR",
            Rating = 4,
            IsFavorite = true,
        };
        var collection = new CollectionModel { Name = "Phone Shelf" };
        var ebook = new EBookModel
        {
            Title = "Phone Ebook",
            Author = "Test Author",
            Status = BookStatus.Ready,
            CreatedAt = addedAt,
            Work = work,
            WorkId = work.Id,
            Metadata = new BookMetadata
            {
                Subtitle = "A Subtitle",
                Series = "A Series",
                VolumeNumber = "2",
                Language = "en",
                PublishedDate = "1955",
                Description = "A blurb",
            },
            Progress = new ReadingProgress
            {
                ProgressPercent = 42,
                LastLocation = "epubcfi(/6/2!/4/2)",
                LastReadAt = readAt,
            },
        };
        ebook.BookCollections.Add(new BookCollectionModel { Collection = collection });
        var audio = new AudioBookModel
        {
            Title = "Phone Audio",
            Author = "Test Author",
            Status = BookStatus.Ready,
            Work = work,
            WorkId = work.Id,
            Duration = "13:42:00",
            Narrator = "A Reader",
        };
        var physical = new PhysicalBookModel
        {
            Title = "Phone Physical",
            Author = "Test Author",
            Status = BookStatus.Ready,
            Work = work,
            WorkId = work.Id,
            Progress = new ReadingProgress
            {
                ProgressPercent = 100,
                FinishedAt = finishedAt,
            },
        };
        var notReady = new EBookModel
        {
            Title = "Phone Not Ready",
            Author = "Test Author",
            Status = BookStatus.Downloading,
            Work = work,
            WorkId = work.Id,
        };

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.Works.Add(work);
            db.Collections.Add(collection);
            db.Books.AddRange(ebook, audio, physical, notReady);
            await db.SaveChangesAsync();
        }

        var payload = System.Text.Encoding.UTF8.GetBytes("PK\x03\x04phone-ebook-payload-bytes");
        await StoreBookFileAsync(ebook.Id, payload, "phone.epub");
        var cover = TestImages.Create(".png", 200, 300, red: 30, green: 90, blue: 150);
        await StoreBookCoverAsync(ebook.Id, cover);

        var response = await authed.GetAsync("/mobile/v1/library?limit=100");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        var books = body.GetProperty("books").EnumerateArray().ToList();
        books.Should().NotContain(b => b.GetProperty("title").GetString() == "Phone Not Ready");

        var ebookEntry = books.Single(b => b.GetProperty("id").GetString() == ebook.Id.ToString("D"));
        ebookEntry.GetProperty("type").GetString().Should().Be("ebook");
        ebookEntry.GetProperty("work_id").GetString().Should().Be(work.Id.ToString("D"));
        ebookEntry.GetProperty("title").GetString().Should().Be("Phone Ebook");
        ebookEntry.GetProperty("author").GetString().Should().Be("Test Author");
        ebookEntry.GetProperty("subtitle").GetString().Should().Be("A Subtitle");
        ebookEntry.GetProperty("series").GetString().Should().Be("A Series");
        ebookEntry.GetProperty("volume").GetString().Should().Be("2");
        ebookEntry.GetProperty("language").GetString().Should().Be("en");
        ebookEntry.GetProperty("published").GetString().Should().Be("1955");
        ebookEntry.GetProperty("description").GetString().Should().Be("A blurb");
        ebookEntry.GetProperty("format").GetString().Should().Be("epub");
        ebookEntry.GetProperty("has_file").GetBoolean().Should().BeTrue();
        ebookEntry.TryGetProperty("file_size", out _).Should().BeFalse();
        ebookEntry.TryGetProperty("file_version", out _).Should().BeFalse();
        ebookEntry.GetProperty("cover_version").GetString().Should().NotBeNullOrWhiteSpace();
        ebookEntry.GetProperty("collection_ids").EnumerateArray()
            .Select(id => id.GetString()).Should().Equal(collection.Id.ToString("D"));
        ebookEntry.GetProperty("rating").GetInt32().Should().Be(4);
        ebookEntry.GetProperty("favourite").GetBoolean().Should().BeTrue();
        ebookEntry.GetProperty("reading_status").GetString().Should().Be("reading");
        ebookEntry.GetProperty("progress_percent").GetInt32().Should().Be(42);
        ebookEntry.GetProperty("location").GetString().Should().Be("epubcfi(/6/2!/4/2)");
        ebookEntry.GetProperty("last_read_at").GetString().Should().Be("2026-12-02T10:00:00Z");
        ebookEntry.GetProperty("added_at").GetString().Should().Be("2026-12-01T09:00:00Z");
        ebookEntry.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            "id", "work_id", "type", "title", "author", "subtitle", "series",
            "volume", "language", "published", "description", "format", "has_file",
            "cover_version", "collection_ids", "rating", "favourite",
            "reading_status", "progress_percent", "location", "last_read_at",
            "added_at", "edition_rating", "edition_description", "edition_subtitle");

        var audioEntry = books.Single(b => b.GetProperty("id").GetString() == audio.Id.ToString("D"));
        audioEntry.GetProperty("type").GetString().Should().Be("audiobook");
        audioEntry.GetProperty("has_file").GetBoolean().Should().BeFalse();
        audioEntry.GetProperty("duration").GetString().Should().Be("13:42:00");
        audioEntry.GetProperty("narrator").GetString().Should().Be("A Reader");
        audioEntry.GetProperty("rating").GetInt32().Should().Be(4);
        audioEntry.GetProperty("favourite").GetBoolean().Should().BeTrue();
        audioEntry.GetProperty("reading_status").GetString().Should().Be("unread");
        audioEntry.GetProperty("progress_percent").GetInt32().Should().Be(0);
        audioEntry.GetProperty("added_at").GetString().Should().NotBeNullOrWhiteSpace();
        audioEntry.GetProperty("media_type").GetString().Should().Be("audiobook");
        audioEntry.GetProperty("duration_seconds").GetDouble().Should().Be(49320);
        audioEntry.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            "id", "work_id", "type", "title", "author", "has_file",
            "collection_ids", "rating", "favourite", "reading_status",
            "progress_percent", "duration", "narrator", "added_at",
            "media_type", "duration_seconds", "edition_rating");

        var physicalEntry = books.Single(b => b.GetProperty("id").GetString() == physical.Id.ToString("D"));
        physicalEntry.GetProperty("type").GetString().Should().Be("physical");
        physicalEntry.GetProperty("has_file").GetBoolean().Should().BeFalse();
        physicalEntry.GetProperty("reading_status").GetString().Should().Be("finished");
        physicalEntry.GetProperty("progress_percent").GetInt32().Should().Be(100);
        physicalEntry.GetProperty("finished_at").GetString().Should().Be("2026-12-03T11:30:00Z");
        physicalEntry.TryGetProperty("format", out _).Should().BeFalse();
        physicalEntry.TryGetProperty("file_size", out _).Should().BeFalse();
    }

    [Fact]
    public async Task A_progress_change_in_one_of_250_books_changes_the_etag_of_exactly_one_page()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("ETag Phone"));
        await SeedBooksAsync(250);

        var before = new List<(string? Next, string ETag, string Revision, List<string> Ids)>();
        var next = (string?)null;
        string? firstRevision = null;
        for (var guard = 0; guard < 10; guard++)
        {
            var url = next is null
                ? "/mobile/v1/library?limit=100"
                : $"/mobile/v1/library?limit=100&after={Uri.EscapeDataString(next)}";
            var response = await authed.GetAsync(url);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.ETag.Should().NotBeNull();
            response.Headers.ETag!.IsWeak.Should().BeFalse();
            response.Headers.ETag!.ToString().Trim('"').Should().MatchRegex("^[A-Za-z0-9_-]{43}$");
            var revision = RevisionHeader(response);
            firstRevision ??= revision;
            revision.Should().Be(firstRevision);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();

            var page = await response.Content.ReadFromJsonAsync<JsonElement>();
            page.GetProperty("revision").GetString().Should().Be(revision);
            var ids = page.GetProperty("books").EnumerateArray()
                .Select(book => book.GetProperty("id").GetString()!)
                .ToList();
            next = page.GetProperty("next").GetString();
            before.Add((next, response.Headers.ETag!.ToString(), revision, ids));
            if (next is null)
                break;
        }

        before.Should().HaveCount(3);
        var changedBookId = before[0].Ids[0];

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var row = await db.Books.SingleAsync(book => book.Id == Guid.Parse(changedBookId));
            row.Progress.ProgressPercent = 10;
            row.Progress.LastLocation = "epubcfi(/6/2!/4/2)";
            row.Progress.LastReadAt = new DateTime(2026, 12, 20, 9, 0, 0, DateTimeKind.Utc);
            await db.SaveChangesAsync();
        }

        var after = new List<(string ETag, string Revision)>();
        next = null;
        for (var guard = 0; guard < 10; guard++)
        {
            var url = next is null
                ? "/mobile/v1/library?limit=100"
                : $"/mobile/v1/library?limit=100&after={Uri.EscapeDataString(next)}";
            var response = await authed.GetAsync(url);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var revision = RevisionHeader(response);
            revision.Should().NotBe(firstRevision);
            var page = await response.Content.ReadFromJsonAsync<JsonElement>();
            page.GetProperty("revision").GetString().Should().Be(revision);
            next = page.GetProperty("next").GetString();
            after.Add((response.Headers.ETag!.ToString(), revision));
            if (next is null)
                break;
        }

        after.Should().HaveCount(3);
        after.Select(entry => entry.Revision).Should().OnlyContain(revision => revision == after[0].Revision);
        var changed = before.Zip(after, (oldPage, newPage) => oldPage.ETag != newPage.ETag)
            .Select((isChanged, index) => (isChanged, index))
            .Where(item => item.isChanged)
            .ToList();
        changed.Should().ContainSingle().Which.index.Should().Be(0);
    }

    [Fact]
    public async Task Library_304_has_no_body_and_the_new_revision_and_honours_tag_lists_and_wildcard()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Conditional Phone"));
        var seeded = await SeedBooksAsync(2);

        var firstResponse = await authed.GetAsync("/mobile/v1/library?limit=1");
        firstResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var etag = firstResponse.Headers.ETag!.ToString();
        var firstRevision = RevisionHeader(firstResponse);
        var firstBody = await firstResponse.Content.ReadFromJsonAsync<JsonElement>();
        var firstBookId = firstBody.GetProperty("books")[0].GetProperty("id").GetString()!;
        var otherBookId = seeded.Single(id => id != firstBookId);

        // Move the revision through the other page's book; page 1 itself is unchanged.
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var row = await db.Books.SingleAsync(book => book.Id == Guid.Parse(otherBookId));
            row.Progress.ProgressPercent = 30;
            row.Progress.LastReadAt = new DateTime(2026, 12, 20, 9, 0, 0, DateTimeKind.Utc);
            await db.SaveChangesAsync();
        }

        string newRevision;
        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/library?limit=1"))
        {
            request.Headers.IfNoneMatch.ParseAdd(etag);
            request.Headers.AcceptEncoding.ParseAdd("gzip");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.NotModified);
            response.Headers.ETag!.ToString().Should().Be(etag);
            newRevision = RevisionHeader(response);
            newRevision.Should().NotBe(firstRevision);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
            (await response.Content.ReadAsByteArrayAsync()).Should().BeEmpty();
        }

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/library?limit=1"))
        {
            request.Headers.TryAddWithoutValidation("If-None-Match", $"\"other\", {etag}");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.NotModified);
            RevisionHeader(response).Should().Be(newRevision);
        }

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/library?limit=1"))
        {
            request.Headers.TryAddWithoutValidation("If-None-Match", "*");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.NotModified);
        }

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/library?limit=1"))
        {
            request.Headers.TryAddWithoutValidation("If-None-Match", "\"unknown-tag\"");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.ETag!.ToString().Should().Be(etag);
            RevisionHeader(response).Should().NotBe(firstRevision);
            (await response.Content.ReadFromJsonAsync<JsonElement>())
                .GetProperty("books")[0].GetProperty("id").GetString().Should().Be(firstBookId);
        }
    }

    [Fact]
    public async Task Collections_supports_etag_304_tag_lists_wildcard_and_unknown_tags()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Collections ETag Phone"));
        var parent = new CollectionModel { Name = "Parent Shelf" };
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.Collections.Add(parent);
            await db.SaveChangesAsync();
        }

        var firstResponse = await authed.GetAsync("/mobile/v1/collections");
        firstResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var etag = firstResponse.Headers.ETag!.ToString();
        var firstRevision = RevisionHeader(firstResponse);
        firstResponse.Headers.ETag!.IsWeak.Should().BeFalse();
        firstResponse.Headers.CacheControl?.NoStore.Should().BeTrue();
        var firstBody = await firstResponse.Content.ReadFromJsonAsync<JsonElement>();
        firstBody.GetProperty("revision").GetString().Should().Be(firstRevision);
        firstBody.GetProperty("collections").GetArrayLength().Should().Be(1);

        // A book save moves the revision without changing collections.
        await SeedBooksAsync(1);

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/collections"))
        {
            request.Headers.IfNoneMatch.ParseAdd(etag);
            request.Headers.AcceptEncoding.ParseAdd("gzip");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.NotModified);
            response.Headers.ETag!.ToString().Should().Be(etag);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
            RevisionHeader(response).Should().NotBe(firstRevision);
            (await response.Content.ReadAsByteArrayAsync()).Should().BeEmpty();
        }

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/collections"))
        {
            request.Headers.TryAddWithoutValidation("If-None-Match", $"\"other\", {etag}");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.NotModified);
        }

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/collections"))
        {
            request.Headers.TryAddWithoutValidation("If-None-Match", "*");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.NotModified);
        }

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/collections"))
        {
            request.Headers.TryAddWithoutValidation("If-None-Match", "\"unknown-tag\"");
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.ETag!.ToString().Should().Be(etag);
            RevisionHeader(response).Should().NotBe(firstRevision);
        }

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.Collections.Add(new CollectionModel { Name = "Another Shelf" });
            await db.SaveChangesAsync();
        }

        using (var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/collections"))
        {
            request.Headers.IfNoneMatch.ParseAdd(etag);
            using var response = await authed.SendAsync(request);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            response.Headers.ETag!.ToString().Should().NotBe(etag);
            (await response.Content.ReadFromJsonAsync<JsonElement>())
                .GetProperty("collections").GetArrayLength().Should().Be(2);
        }
    }

    [Fact]
    public async Task Response_compression_keeps_the_etag_revision_and_no_store_headers()
    {
        await using var factory = new CompressedMobileFactory();
        var client = factory.CreateClient();
        var token = await PairMobileDeviceAsync(client, "Compressed Phone");
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var work = new WorkModel
            {
                Title = "Compression Work",
                Author = "Test Author",
                NormalizedTitle = "COMPRESSION WORK",
                NormalizedAuthor = "TEST AUTHOR",
                Description = string.Concat(Enumerable.Repeat("compression ", 80)),
            };
            db.Works.Add(work);
            db.Books.Add(new EBookModel
            {
                Title = "Compression Book",
                Author = "Test Author",
                Status = BookStatus.Ready,
                Work = work,
                WorkId = work.Id,
                Metadata = new BookMetadata { Description = work.Description },
            });
            await db.SaveChangesAsync();
        }

        var authed = factory.CreateClient();
        authed.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/mobile/v1/library");
        request.Headers.AcceptEncoding.ParseAdd("gzip");
        using var response = await authed.SendAsync(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentEncoding.Should().Equal("gzip");
        response.Headers.ETag.Should().NotBeNull();
        RevisionHeader(response).Should().NotBeNullOrWhiteSpace();
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
    }

    [Fact]
    public async Task Library_page_never_calls_storage()
    {
        await using var factory = new UnreachableStorageFactory();
        var client = factory.CreateClient();
        var token = await PairMobileDeviceAsync(client, "No Storage Phone");

        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var work = new WorkModel
            {
                Title = "No Storage Work",
                Author = "Test Author",
                NormalizedTitle = "NO STORAGE WORK",
                NormalizedAuthor = "TEST AUTHOR",
            };
            var book = new EBookModel
            {
                Title = "No Storage Book",
                Author = "Test Author",
                Status = BookStatus.Ready,
                Work = work,
                WorkId = work.Id,
                FileDetails = new FileInfoDetails
                {
                    HasFile = true,
                    FileName = "stored.epub",
                    CoverFileName = "stored-cover.png",
                    CoverVersion = "cover-v1",
                },
            };
            db.Works.Add(work);
            db.Books.Add(book);
            await db.SaveChangesAsync();
        }

        var authed = factory.CreateClient();
        authed.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var response = await authed.GetAsync("/mobile/v1/library");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        var entry = body.GetProperty("books").EnumerateArray().Single();
        entry.GetProperty("format").GetString().Should().Be("epub");
        entry.GetProperty("has_file").GetBoolean().Should().BeTrue();
        entry.TryGetProperty("file_size", out _).Should().BeFalse();
    }

    [Fact]
    public async Task Collections_returns_revision_and_parent_links()
    {
        var authed = AuthedClient(await PairMobileDeviceAsync("Collections Phone"));
        var parent = new CollectionModel { Name = "Parent Shelf" };
        var child = new CollectionModel { Name = "Child Shelf", Parent = parent };

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            db.Collections.AddRange(parent, child);
            await db.SaveChangesAsync();
        }

        var revision = await authed.GetFromJsonAsync<JsonElement>("/mobile/v1/library/revision");
        var response = await authed.GetAsync("/mobile/v1/collections");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("revision").GetString().Should().Be(revision.GetProperty("revision").GetString());

        var collections = body.GetProperty("collections").EnumerateArray().ToList();
        var parentEntry = collections.Single(c => c.GetProperty("id").GetString() == parent.Id.ToString("D"));
        parentEntry.GetProperty("name").GetString().Should().Be("Parent Shelf");
        parentEntry.TryGetProperty("parent_id", out var rootParent).Should().BeTrue();
        rootParent.ValueKind.Should().Be(JsonValueKind.Null);

        var childEntry = collections.Single(c => c.GetProperty("id").GetString() == child.Id.ToString("D"));
        childEntry.GetProperty("name").GetString().Should().Be("Child Shelf");
        childEntry.GetProperty("parent_id").GetString().Should().Be(parent.Id.ToString("D"));
    }

    private static string RevisionHeader(HttpResponseMessage response) =>
        response.Headers.TryGetValues("X-Nostos-Revision", out var values)
            ? values.Single()
            : throw new InvalidOperationException("X-Nostos-Revision header is missing.");

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private Task<string> PairMobileDeviceAsync(string name) =>
        PairMobileDeviceAsync(Client, name);

    private static async Task<string> PairMobileDeviceAsync(HttpClient client, string name)
    {
        var startResp = await client.PostAsJsonAsync("/mobile/v1/pair/start", new
        {
            device_name = name,
            device_pubkey = $"{Guid.NewGuid():N}{Guid.NewGuid():N}",
        });
        startResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await startResp.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;

        var approve = await client.PostAsync($"/api/carrel/pairing/{code}/approve", null);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);

        var poll = await client.GetFromJsonAsync<JsonElement>($"/mobile/v1/pair/{pairId}");
        poll.GetProperty("status").GetString().Should().Be("approved");
        return poll.GetProperty("token").GetString()!;
    }

    private async Task<List<string>> SeedBooksAsync(int count)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var work = new WorkModel
        {
            Title = $"Pagination Work {Guid.NewGuid():N}",
            Author = "Test Author",
            NormalizedTitle = $"PAGINATION WORK {Guid.NewGuid():N}",
            NormalizedAuthor = "TEST AUTHOR",
        };
        var books = new List<BookModel>(count);
        for (var i = 0; i < count; i++)
        {
            books.Add(new EBookModel
            {
                Title = $"Pagination Book {Guid.NewGuid():N}",
                Author = "Test Author",
                Status = BookStatus.Ready,
                Work = work,
                WorkId = work.Id,
            });
        }

        db.Works.Add(work);
        db.Books.AddRange(books);
        await db.SaveChangesAsync();
        return books.Select(book => book.Id.ToString("D")).ToList();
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
        var savedName = await storage.SaveBookCoverAsync(bookId, ms, "phone-cover.png");
        var row = await db.Books.SingleAsync(b => b.Id == bookId);
        row.FileDetails.SetCover(savedName);
        await db.SaveChangesAsync();
    }

    private sealed class UnreachableStorageFactory : LibraryEndpointFactory
    {
        protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            builder.ConfigureServices(services =>
            {
                foreach (var descriptor in services
                    .Where(descriptor => descriptor.ServiceType == typeof(IBookAssetStorage))
                    .ToList())
                {
                    services.Remove(descriptor);
                }
                services.AddSingleton<IBookAssetStorage, ThrowingAssetStorage>();
            });
        }
    }

    private sealed class CompressedMobileFactory : LibraryEndpointFactory
    {
        protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            builder.ConfigureServices(services =>
            {
                foreach (var descriptor in services
                    .Where(descriptor => descriptor.ServiceType == typeof(IResponseCompressionProvider))
                    .ToList())
                {
                    services.Remove(descriptor);
                }
                services.AddSingleton<IResponseCompressionProvider, AllJsonCompressionProvider>();
            });
        }
    }

    private sealed class AllJsonCompressionProvider(
        IServiceProvider services,
        IOptions<ResponseCompressionOptions> options) : IResponseCompressionProvider
    {
        private readonly ResponseCompressionProvider _inner = new(services, options);

        public bool CheckRequestAcceptsCompression(HttpContext context) =>
            _inner.CheckRequestAcceptsCompression(context);

        public ICompressionProvider? GetCompressionProvider(HttpContext context) =>
            _inner.GetCompressionProvider(context);

        public bool ShouldCompressResponse(HttpContext context) =>
            _inner.ShouldCompressResponse(context);
    }

    private sealed class ThrowingAssetStorage : IBookAssetStorage
    {
        public Task<string> SaveBookFileAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<string> AdoptBookFileAsync(Guid bookId, string sourcePath, string fileName, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<StoredAssetInfo?> GetBookFileInfoAsync(Guid bookId, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<bool> DeleteBookFileAsync(Guid bookId, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task DeleteBookFilesAsync(Guid bookId, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<string> SaveBookCoverAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<StoredAssetInfo?> GetBookCoverInfoAsync(Guid bookId, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<StoredAssetRead?> OpenBookCoverAsync(Guid bookId, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<StoredAssetInfo?> GetBookCoverThumbnailInfoAsync(Guid bookId, int width, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<StoredAssetRead?> OpenBookCoverThumbnailAsync(Guid bookId, int width, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
        public Task<bool> DeleteCoverAsync(Guid bookId, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not call storage");
    }
}
