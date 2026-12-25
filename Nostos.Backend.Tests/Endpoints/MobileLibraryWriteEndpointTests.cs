using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for the additive paired-phone library write routes:
/// <c>PATCH/DELETE /mobile/v1/books/{id}</c>,
/// <c>PUT/DELETE /mobile/v1/books/{id}/cover</c>,
/// <c>POST/PUT/DELETE /mobile/v1/collections</c> and
/// <c>/mobile/v1/books/{id}/work/*</c>, plus the new library feed fields.
/// </summary>
public sealed class MobileLibraryWriteEndpointTests
    : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private readonly LibraryEndpointFactory _factory;

    public MobileLibraryWriteEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Patch_book_updates_every_editable_field_and_moves_revision_and_etag()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Edit Phone"));
        var book = await CreateBookAsync("Old Title", "Old Author");

        var createdCollection = await mobile.PostAsJsonAsync("/mobile/v1/collections", new
        {
            name = "Edit Shelf",
        });
        createdCollection.StatusCode.Should().Be(HttpStatusCode.Created);
        var collectionId = (await createdCollection.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString()!;

        var before = await GetLibraryAsync(mobile);
        var beforeBook = FindBook(before.Body, book.Id);
        beforeBook.GetProperty("title").GetString().Should().Be("Old Title");
        beforeBook.GetProperty("edition_rating").GetInt32().Should().Be(0);
        beforeBook.TryGetProperty("personal_review", out _).Should().BeFalse();
        beforeBook.TryGetProperty("publisher", out _).Should().BeFalse();

        var patch = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            title = "New Title",
            subtitle = "New Subtitle",
            author = "New Author",
            editor = "An Editor",
            translator = "A Translator",
            description = "New Description",
            isbn = "9780141183848",
            publisher = "A Publisher",
            place_of_publication = "Stockholm",
            published_date = "2020",
            edition = "Second Edition",
            page_count = 321,
            language = "sv",
            categories = "Fiction, Essays",
            series = "A Series",
            volume = "3",
            first_published = "1950",
            edition_description = "Edition Description",
            edition_subtitle = "Edition Subtitle",
            rating = 4,
            favourite = true,
            personal_review = "My personal review",
            edition_rating = 5,
            edition_review = "My edition review",
            finished_at = "2026-12-03T11:30:00Z",
            collection_ids = new[] { collectionId },
        });
        patch.StatusCode.Should().Be(HttpStatusCode.OK);
        var patched = await patch.Content.ReadFromJsonAsync<JsonElement>();
        patched.GetProperty("id").GetString().Should().Be(book.Id.ToString("D"));
        patched.GetProperty("title").GetString().Should().Be("New Title");
        patched.GetProperty("subtitle").GetString().Should().Be("New Subtitle");
        patched.GetProperty("author").GetString().Should().Be("New Author");
        patched.GetProperty("editor").GetString().Should().Be("An Editor");
        patched.GetProperty("translator").GetString().Should().Be("A Translator");
        patched.GetProperty("description").GetString().Should().Be("New Description");
        patched.GetProperty("isbn").GetString().Should().Be("9780141183848");
        patched.GetProperty("publisher").GetString().Should().Be("A Publisher");
        patched.GetProperty("place_of_publication").GetString().Should().Be("Stockholm");
        patched.GetProperty("published").GetString().Should().Be("2020");
        patched.GetProperty("edition").GetString().Should().Be("Second Edition");
        patched.GetProperty("page_count").GetInt32().Should().Be(321);
        patched.GetProperty("language").GetString().Should().Be("sv");
        patched.GetProperty("categories").GetString().Should().Be("Fiction, Essays");
        patched.GetProperty("series").GetString().Should().Be("A Series");
        patched.GetProperty("volume").GetString().Should().Be("3");
        patched.GetProperty("first_published").GetString().Should().Be("1950");
        patched.GetProperty("edition_description").GetString().Should().Be("Edition Description");
        patched.GetProperty("edition_subtitle").GetString().Should().Be("Edition Subtitle");
        patched.GetProperty("rating").GetInt32().Should().Be(4);
        patched.GetProperty("favourite").GetBoolean().Should().BeTrue();
        patched.GetProperty("personal_review").GetString().Should().Be("My personal review");
        patched.GetProperty("edition_rating").GetInt32().Should().Be(5);
        patched.GetProperty("edition_review").GetString().Should().Be("My edition review");
        patched.GetProperty("finished_at").GetString().Should().Be("2026-12-03T11:30:00Z");
        patched.GetProperty("reading_status").GetString().Should().Be("finished");
        patched.GetProperty("collection_ids").EnumerateArray()
            .Select(id => id.GetString()).Should().Equal(collectionId);

        var after = await GetLibraryAsync(mobile);
        after.Revision.Should().NotBe(before.Revision);
        after.ETag.Should().NotBe(before.ETag);
        var feedBook = FindBook(after.Body, book.Id);
        feedBook.GetProperty("publisher").GetString().Should().Be("A Publisher");
        feedBook.GetProperty("edition_rating").GetInt32().Should().Be(5);
        feedBook.GetProperty("edition_review").GetString().Should().Be("My edition review");
        feedBook.GetProperty("personal_review").GetString().Should().Be("My personal review");
        feedBook.GetProperty("page_count").GetInt32().Should().Be(321);
        feedBook.GetProperty("collection_ids").EnumerateArray()
            .Select(id => id.GetString()).Should().Equal(collectionId);

        // Only the sent field changes; absent/null fields are left alone.
        var ratingOnly = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            rating = 2,
            publisher = (string?)null,
        });
        ratingOnly.StatusCode.Should().Be(HttpStatusCode.OK);
        var ratingBook = await ratingOnly.Content.ReadFromJsonAsync<JsonElement>();
        ratingBook.GetProperty("rating").GetInt32().Should().Be(2);
        ratingBook.GetProperty("publisher").GetString().Should().Be("A Publisher");
        ratingBook.GetProperty("title").GetString().Should().Be("New Title");

        // The web's clearing rules apply: rating 0 and "" clear, [] unlinks.
        var cleared = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            rating = 0,
            personal_review = "",
            edition_review = "",
            isbn = "",
            edition_subtitle = "",
            collection_ids = Array.Empty<string>(),
        });
        cleared.StatusCode.Should().Be(HttpStatusCode.OK);
        var clearedBook = await cleared.Content.ReadFromJsonAsync<JsonElement>();
        clearedBook.GetProperty("rating").GetInt32().Should().Be(0);
        clearedBook.TryGetProperty("personal_review", out _).Should().BeFalse();
        clearedBook.TryGetProperty("edition_review", out _).Should().BeFalse();
        clearedBook.TryGetProperty("isbn", out _).Should().BeFalse();
        clearedBook.TryGetProperty("edition_subtitle", out _).Should().BeFalse();
        clearedBook.GetProperty("collection_ids").GetArrayLength().Should().Be(0);
        clearedBook.GetProperty("publisher").GetString().Should().Be("A Publisher");

        // is_finished false clears the finished moment.
        var unfinish = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            is_finished = false,
        });
        unfinish.StatusCode.Should().Be(HttpStatusCode.OK);
        var unfinishedBook = await unfinish.Content.ReadFromJsonAsync<JsonElement>();
        unfinishedBook.TryGetProperty("finished_at", out _).Should().BeFalse();
        unfinishedBook.GetProperty("reading_status").GetString().Should().NotBe("finished");

        // is_finished true sets a finish moment.
        var finish = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            is_finished = true,
        });
        finish.StatusCode.Should().Be(HttpStatusCode.OK);
        var finishedBook = await finish.Content.ReadFromJsonAsync<JsonElement>();
        finishedBook.GetProperty("finished_at").GetString().Should().NotBeNullOrWhiteSpace();
        finishedBook.GetProperty("reading_status").GetString().Should().Be("finished");

        var nowFinished = await GetLibraryAsync(mobile);
        nowFinished.Revision.Should().NotBe(after.Revision);

        // Audiobooks carry ASIN and narrator; identifiers the model cannot
        // store are refused with a 400.
        var audiobook = await CreateBookAsync("Edit Audiobook", "Audio Author", type: "audiobook");
        var audioPatch = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{audiobook.Id:D}", new
        {
            asin = "B00MOBILE123",
            narrator = "A Narrator",
        });
        audioPatch.StatusCode.Should().Be(HttpStatusCode.OK);
        var audioBook = await audioPatch.Content.ReadFromJsonAsync<JsonElement>();
        audioBook.GetProperty("asin").GetString().Should().Be("B00MOBILE123");
        audioBook.GetProperty("narrator").GetString().Should().Be("A Narrator");

        var wrongIdentifier = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            asin = "B00WRONG0001",
        });
        wrongIdentifier.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Patch_book_validates_input_and_unknown_book_is_404()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Edit Validation Phone"));
        var book = await CreateBookAsync("Validated Book", "Author");

        var blankTitle = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            title = "   ",
        });
        blankTitle.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await blankTitle.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("Title");

        var badDate = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            finished_at = "not-a-date",
        });
        badDate.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await badDate.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("finished_at");

        var unknown = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{Guid.NewGuid():D}", new
        {
            title = "Nothing",
        });
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await unknown.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var badId = await mobile.PatchAsJsonAsync("/mobile/v1/books/not-a-guid", new { title = "x" });
        badId.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await badId.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("invalid book id");
    }

    [Fact]
    public async Task Delete_book_removes_files_and_answers_204_when_already_gone()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Delete Phone"));
        var book = await CreateBookAsync("Deleted Book", "Delete Author");
        var epub = TestEpub.Build(
            [("ch1.xhtml", "<p>Chapter one.</p>")],
            "<li><a href=\"ch1.xhtml\">Chapter one</a></li>");
        using (var form = new MultipartFormDataContent())
        {
            var file = new ByteArrayContent(epub);
            file.Headers.ContentType = new MediaTypeHeaderValue("application/epub+zip");
            form.Add(file, "file", "delete.epub");
            var uploaded = await Client.PostAsync($"/api/books/{book.Id}/file", form);
            uploaded.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var before = await GetLibraryAsync(mobile);
        var delete = await mobile.DeleteAsync($"/mobile/v1/books/{book.Id:D}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await delete.Content.ReadAsByteArrayAsync()).Should().BeEmpty();

        var after = await GetLibraryAsync(mobile);
        after.Revision.Should().NotBe(before.Revision);
        after.ETag.Should().NotBe(before.ETag);
        after.Body.GetProperty("books").EnumerateArray()
            .Select(b => b.GetProperty("id").GetString())
            .Should().NotContain(book.Id.ToString("D"));
        Directory.Exists(Path.Combine(_factory.BooksRootPath, book.Id.ToString())).Should().BeFalse();

        // A retried delete, and a delete of a book that never existed, still answer 204.
        (await mobile.DeleteAsync($"/mobile/v1/books/{book.Id:D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/books/{Guid.NewGuid():D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Cover_put_and_delete_use_raw_image_and_move_revision_and_etag()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Cover Write Phone"));
        var book = await CreateBookAsync("Cover Book", "Author");
        var before = await GetLibraryAsync(mobile);
        FindBook(before.Body, book.Id).TryGetProperty("cover_version", out _).Should().BeFalse();

        var png = TestImages.Create(".png", 120, 160, red: 190, green: 30, blue: 60);
        var uploaded = await PutCoverAsync(mobile, book.Id, png, "image/png");
        uploaded.StatusCode.Should().Be(HttpStatusCode.OK);
        var uploadedBook = await uploaded.Content.ReadFromJsonAsync<JsonElement>();
        var firstVersion = uploadedBook.GetProperty("cover_version").GetString();
        firstVersion.Should().NotBeNullOrWhiteSpace();

        var afterFirst = await GetLibraryAsync(mobile);
        afterFirst.Revision.Should().NotBe(before.Revision);
        afterFirst.ETag.Should().NotBe(before.ETag);
        FindBook(afterFirst.Body, book.Id).GetProperty("cover_version").GetString()
            .Should().Be(firstVersion);

        var served = await mobile.GetAsync($"/mobile/v1/books/{book.Id:D}/cover");
        served.StatusCode.Should().Be(HttpStatusCode.OK);
        served.Content.Headers.ContentType!.MediaType.Should().Be("image/png");
        (await served.Content.ReadAsByteArrayAsync()).Should().Equal(png);

        // A second upload moves the cover version and the library ETag.
        var png2 = TestImages.Create(".png", 120, 160, red: 10, green: 150, blue: 220);
        var replaced = await PutCoverAsync(mobile, book.Id, png2, "image/png");
        replaced.StatusCode.Should().Be(HttpStatusCode.OK);
        var secondVersion = (await replaced.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("cover_version").GetString();
        secondVersion.Should().NotBeNullOrWhiteSpace().And.NotBe(firstVersion);
        var afterReplace = await GetLibraryAsync(mobile);
        afterReplace.Revision.Should().NotBe(afterFirst.Revision);
        afterReplace.ETag.Should().NotBe(afterFirst.ETag);

        // WebP is accepted with the image/webp content type.
        var webp = TestImages.Create(".webp", 120, 160, red: 80, green: 120, blue: 20);
        var webpUpload = await PutCoverAsync(mobile, book.Id, webp, "image/webp");
        webpUpload.StatusCode.Should().Be(HttpStatusCode.OK);
        var webpVersion = (await webpUpload.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("cover_version").GetString();
        webpVersion.Should().NotBeNullOrWhiteSpace().And.NotBe(secondVersion);
        var servedWebp = await mobile.GetAsync($"/mobile/v1/books/{book.Id:D}/cover");
        servedWebp.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        (await servedWebp.Content.ReadAsByteArrayAsync()).Should().Equal(webp);

        // Invalid content type, unknown book and malformed id.
        var invalidType = await PutCoverAsync(mobile, book.Id, png, "image/gif");
        invalidType.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await invalidType.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("Content-Type");
        (await PutCoverAsync(mobile, Guid.NewGuid(), png, "image/png")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);

        var beforeDelete = await GetLibraryAsync(mobile);
        var deleted = await mobile.DeleteAsync($"/mobile/v1/books/{book.Id:D}/cover");
        deleted.StatusCode.Should().Be(HttpStatusCode.OK);
        var deletedBook = await deleted.Content.ReadFromJsonAsync<JsonElement>();
        deletedBook.TryGetProperty("cover_version", out _).Should().BeFalse();
        (await mobile.GetAsync($"/mobile/v1/books/{book.Id:D}/cover")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);

        var afterDelete = await GetLibraryAsync(mobile);
        afterDelete.Revision.Should().NotBe(beforeDelete.Revision);
        afterDelete.ETag.Should().NotBe(beforeDelete.ETag);

        // Deleting an already absent cover still answers with the book.
        var again = await mobile.DeleteAsync($"/mobile/v1/books/{book.Id:D}/cover");
        again.StatusCode.Should().Be(HttpStatusCode.OK);
        (await again.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("id").GetString().Should().Be(book.Id.ToString("D"));

        var unknownDelete = await mobile.DeleteAsync($"/mobile/v1/books/{Guid.NewGuid():D}/cover");
        unknownDelete.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await unknownDelete.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Collections_create_retry_update_cycle_delete_and_keep_books()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Collections Write Phone"));
        var book = await CreateBookAsync("Shelf Book", "Author");
        var beforeCollections = await GetCollectionsAsync(mobile);
        var beforeLibrary = await GetLibraryAsync(mobile);

        var created = await mobile.PostAsJsonAsync("/mobile/v1/collections", new
        {
            name = "  Reading Shelf  ",
        });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var shelf = await created.Content.ReadFromJsonAsync<JsonElement>();
        shelf.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("id", "name", "parent_id");
        var shelfId = shelf.GetProperty("id").GetString()!;
        shelf.GetProperty("name").GetString().Should().Be("Reading Shelf");
        shelf.GetProperty("parent_id").ValueKind.Should().Be(JsonValueKind.Null);

        var afterCreateCollections = await GetCollectionsAsync(mobile);
        afterCreateCollections.Revision.Should().NotBe(beforeCollections.Revision);
        afterCreateCollections.ETag.Should().NotBe(beforeCollections.ETag);
        (await GetLibraryAsync(mobile)).Revision.Should().NotBe(beforeLibrary.Revision);

        var clientMadeId = Guid.NewGuid();
        var child = await mobile.PostAsJsonAsync("/mobile/v1/collections", new
        {
            id = clientMadeId.ToString("D"),
            name = "Child Shelf",
            parent_id = shelfId,
        });
        child.StatusCode.Should().Be(HttpStatusCode.Created);
        var childBody = await child.Content.ReadFromJsonAsync<JsonElement>();
        childBody.GetProperty("id").GetString().Should().Be(clientMadeId.ToString("D"));
        childBody.GetProperty("parent_id").GetString().Should().Be(shelfId);

        // Retry with the same client-made id returns 200 with the same collection.
        var retried = await mobile.PostAsJsonAsync("/mobile/v1/collections", new
        {
            id = clientMadeId.ToString("D"),
            name = "Something Else",
        });
        retried.StatusCode.Should().Be(HttpStatusCode.OK);
        var retriedBody = await retried.Content.ReadFromJsonAsync<JsonElement>();
        retriedBody.GetProperty("id").GetString().Should().Be(clientMadeId.ToString("D"));
        retriedBody.GetProperty("name").GetString().Should().Be("Child Shelf");

        // Update renames and moves to root; both fields are always sent.
        var beforeUpdateCollections = await GetCollectionsAsync(mobile);
        var beforeUpdateLibrary = await GetLibraryAsync(mobile);
        var update = await mobile.PutAsJsonAsync($"/mobile/v1/collections/{shelfId}", new
        {
            name = "Renamed Shelf",
            parent_id = (string?)null,
        });
        update.StatusCode.Should().Be(HttpStatusCode.OK);
        var updated = await update.Content.ReadFromJsonAsync<JsonElement>();
        updated.GetProperty("name").GetString().Should().Be("Renamed Shelf");
        updated.GetProperty("parent_id").ValueKind.Should().Be(JsonValueKind.Null);
        var afterUpdateCollections = await GetCollectionsAsync(mobile);
        afterUpdateCollections.Revision.Should().NotBe(beforeUpdateCollections.Revision);
        afterUpdateCollections.ETag.Should().NotBe(beforeUpdateCollections.ETag);
        (await GetLibraryAsync(mobile)).Revision.Should().NotBe(beforeUpdateLibrary.Revision);

        // Moving a parent under its own descendant is refused like the web.
        var cycle = await mobile.PutAsJsonAsync($"/mobile/v1/collections/{shelfId}", new
        {
            name = "Renamed Shelf",
            parent_id = clientMadeId.ToString("D"),
        });
        cycle.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await cycle.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var blankName = await mobile.PutAsJsonAsync($"/mobile/v1/collections/{shelfId}", new
        {
            name = "   ",
            parent_id = (string?)null,
        });
        blankName.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var unknownUpdate = await mobile.PutAsJsonAsync($"/mobile/v1/collections/{Guid.NewGuid():D}", new
        {
            name = "Gone",
            parent_id = (string?)null,
        });
        unknownUpdate.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var missingLocalParent = await mobile.PostAsJsonAsync("/mobile/v1/collections", new
        {
            name = "Orphan",
            parent_id = Guid.NewGuid().ToString("D"),
        });
        missingLocalParent.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // Put the book in the child, then delete the child: the book survives.
        var linked = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{book.Id:D}", new
        {
            collection_ids = new[] { clientMadeId.ToString("D") },
        });
        linked.StatusCode.Should().Be(HttpStatusCode.OK);

        var beforeDeleteCollections = await GetCollectionsAsync(mobile);
        var beforeDeleteLibrary = await GetLibraryAsync(mobile);
        var deleted = await mobile.DeleteAsync($"/mobile/v1/collections/{clientMadeId:D}");
        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/collections/{clientMadeId:D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/collections/{Guid.NewGuid():D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);

        var afterDeleteCollections = await GetCollectionsAsync(mobile);
        afterDeleteCollections.Revision.Should().NotBe(beforeDeleteCollections.Revision);
        afterDeleteCollections.ETag.Should().NotBe(beforeDeleteCollections.ETag);
        afterDeleteCollections.Body.GetProperty("collections").EnumerateArray()
            .Select(c => c.GetProperty("id").GetString())
            .Should().NotContain(clientMadeId.ToString("D"));

        var afterDeleteLibrary = await GetLibraryAsync(mobile);
        afterDeleteLibrary.Revision.Should().NotBe(beforeDeleteLibrary.Revision);
        var survivingBook = FindBook(afterDeleteLibrary.Body, book.Id);
        survivingBook.GetProperty("collection_ids").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public async Task Collections_delete_with_children_is_refused_like_the_web()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Collection Children Phone"));
        var parent = await mobile.PostAsJsonAsync("/mobile/v1/collections", new { name = "Parent" });
        parent.StatusCode.Should().Be(HttpStatusCode.Created);
        var parentId = (await parent.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
        var child = await mobile.PostAsJsonAsync("/mobile/v1/collections", new
        {
            name = "Child",
            parent_id = parentId,
        });
        child.StatusCode.Should().Be(HttpStatusCode.Created);

        var delete = await mobile.DeleteAsync($"/mobile/v1/collections/{parentId}");
        delete.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await delete.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Work_link_unlink_and_suggestions_round_trip_with_validation()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Editions Phone"));
        var dune = await CreateBookAsync("Dune", "Frank Herbert");
        var messiah = await CreateBookAsync("Dune: Messiah", "Frank Herbert");

        var suggestions = await mobile.GetAsync($"/mobile/v1/books/{messiah.Id:D}/work/suggestions");
        suggestions.StatusCode.Should().Be(HttpStatusCode.OK);
        var suggestionBody = await suggestions.Content.ReadFromJsonAsync<JsonElement>();
        suggestionBody.GetProperty("books").EnumerateArray()
            .Select(b => b.GetProperty("id").GetString())
            .Should().Contain(dune.Id.ToString("D"));
        suggestionBody.GetProperty("books").EnumerateArray()
            .Select(b => b.GetProperty("id").GetString())
            .Should().NotContain(messiah.Id.ToString("D"));

        var beforeLink = await GetLibraryAsync(mobile);
        var linked = await mobile.PostAsJsonAsync($"/mobile/v1/books/{messiah.Id:D}/work/link", new
        {
            target_book_id = dune.Id.ToString("D"),
        });
        linked.StatusCode.Should().Be(HttpStatusCode.OK);
        var linkedBook = await linked.Content.ReadFromJsonAsync<JsonElement>();
        linkedBook.GetProperty("id").GetString().Should().Be(messiah.Id.ToString("D"));
        linkedBook.GetProperty("work_id").GetString().Should().Be(dune.WorkId!.Value.ToString("D"));

        var afterLink = await GetLibraryAsync(mobile);
        afterLink.Revision.Should().NotBe(beforeLink.Revision);
        afterLink.ETag.Should().NotBe(beforeLink.ETag);

        var unlinked = await mobile.PostAsync(
            $"/mobile/v1/books/{messiah.Id:D}/work/unlink",
            content: null);
        unlinked.StatusCode.Should().Be(HttpStatusCode.OK);
        var unlinkedBook = await unlinked.Content.ReadFromJsonAsync<JsonElement>();
        unlinkedBook.GetProperty("id").GetString().Should().Be(messiah.Id.ToString("D"));
        unlinkedBook.GetProperty("work_id").GetString().Should().NotBe(dune.WorkId!.Value.ToString("D"));

        var afterUnlink = await GetLibraryAsync(mobile);
        afterUnlink.Revision.Should().NotBe(afterLink.Revision);
        afterUnlink.ETag.Should().NotBe(afterLink.ETag);

        var selfLink = await mobile.PostAsJsonAsync($"/mobile/v1/books/{dune.Id:D}/work/link", new
        {
            target_book_id = dune.Id.ToString("D"),
        });
        selfLink.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await selfLink.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("itself");

        var missingTarget = await mobile.PostAsJsonAsync($"/mobile/v1/books/{dune.Id:D}/work/link", new { });
        missingTarget.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var unknownLink = await mobile.PostAsJsonAsync($"/mobile/v1/books/{Guid.NewGuid():D}/work/link", new
        {
            target_book_id = dune.Id.ToString("D"),
        });
        unknownLink.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var unknownUnlink = await mobile.PostAsync(
            $"/mobile/v1/books/{Guid.NewGuid():D}/work/unlink",
            content: null);
        unknownUnlink.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Changing_each_new_feed_field_moves_the_library_revision_and_etag()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Feed Field Phone"));
        var book = await CreateBookAsync("Feed Field Book", "Feed Author");
        var audio = await CreateBookAsync("Feed Field Audio", "Feed Author", type: "audiobook");

        var patches = new (Guid BookId, string Field, object Body, Action<JsonElement> Assert)[]
        {
            (book.Id, "page_count", new { page_count = 123 },
                b => b.GetProperty("page_count").GetInt32().Should().Be(123)),
            (book.Id, "personal_review", new { personal_review = "A personal review" },
                b => b.GetProperty("personal_review").GetString().Should().Be("A personal review")),
            (book.Id, "edition_rating", new { edition_rating = 4 },
                b => b.GetProperty("edition_rating").GetInt32().Should().Be(4)),
            (book.Id, "edition_review", new { edition_review = "An edition review" },
                b => b.GetProperty("edition_review").GetString().Should().Be("An edition review")),
            (book.Id, "publisher", new { publisher = "A Publisher" },
                b => b.GetProperty("publisher").GetString().Should().Be("A Publisher")),
            (book.Id, "place_of_publication", new { place_of_publication = "Stockholm" },
                b => b.GetProperty("place_of_publication").GetString().Should().Be("Stockholm")),
            (book.Id, "isbn", new { isbn = "9780141183848" },
                b => b.GetProperty("isbn").GetString().Should().Be("9780141183848")),
            (book.Id, "edition", new { edition = "Second Edition" },
                b => b.GetProperty("edition").GetString().Should().Be("Second Edition")),
            (book.Id, "editor", new { editor = "An Editor" },
                b => b.GetProperty("editor").GetString().Should().Be("An Editor")),
            (book.Id, "translator", new { translator = "A Translator" },
                b => b.GetProperty("translator").GetString().Should().Be("A Translator")),
            (book.Id, "categories", new { categories = "Fiction, Essays" },
                b => b.GetProperty("categories").GetString().Should().Be("Fiction, Essays")),
            (book.Id, "first_published", new { first_published = "1950" },
                b => b.GetProperty("first_published").GetString().Should().Be("1950")),
            (book.Id, "edition_description", new { edition_description = "Edition Description" },
                b => b.GetProperty("edition_description").GetString().Should().Be("Edition Description")),
            (book.Id, "edition_subtitle", new { edition_subtitle = "Edition Subtitle" },
                b => b.GetProperty("edition_subtitle").GetString().Should().Be("Edition Subtitle")),
            (audio.Id, "asin", new { asin = "B00FEEDASIN1" },
                b => b.GetProperty("asin").GetString().Should().Be("B00FEEDASIN1")),
        };

        foreach (var (bookId, field, body, assert) in patches)
        {
            var before = await GetLibraryAsync(mobile);
            var response = await mobile.PatchAsJsonAsync($"/mobile/v1/books/{bookId:D}", body);
            response.StatusCode.Should().Be(HttpStatusCode.OK, field);
            var after = await GetLibraryAsync(mobile);
            after.Revision.Should().NotBe(before.Revision, $"{field} must move the library revision");
            after.ETag.Should().NotBe(before.ETag, $"{field} must move the library ETag");
            assert(FindBook(after.Body, bookId));
        }
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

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

    private async Task<BookDto> CreateBookAsync(string title, string author, string type = "ebook")
    {
        var response = await Client.PostAsJsonAsync("/api/books", new
        {
            type,
            title,
            author,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await response.Content.ReadFromJsonAsync<BookDto>())!;
    }

    private static async Task<(string Revision, string ETag, JsonElement Body)> GetLibraryAsync(
        HttpClient client)
    {
        var response = await client.GetAsync("/mobile/v1/library?limit=200");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var revision = response.Headers.GetValues("X-Nostos-Revision").Single();
        var etag = response.Headers.ETag!.ToString();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return (revision, etag, body);
    }

    private static async Task<(string Revision, string ETag, JsonElement Body)> GetCollectionsAsync(
        HttpClient client)
    {
        var response = await client.GetAsync("/mobile/v1/collections");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var revision = response.Headers.GetValues("X-Nostos-Revision").Single();
        var etag = response.Headers.ETag!.ToString();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return (revision, etag, body);
    }

    private static JsonElement FindBook(JsonElement libraryBody, Guid bookId) =>
        libraryBody.GetProperty("books").EnumerateArray()
            .Single(book => book.GetProperty("id").GetString() == bookId.ToString("D"));

    private static async Task<HttpResponseMessage> PutCoverAsync(
        HttpClient client,
        Guid bookId,
        byte[] bytes,
        string contentType)
    {
        using var request = new HttpRequestMessage(
            HttpMethod.Put,
            $"/mobile/v1/books/{bookId:D}/cover");
        request.Content = new ByteArrayContent(bytes);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue(contentType);
        return await client.SendAsync(request);
    }
}
