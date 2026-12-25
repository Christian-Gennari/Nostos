using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Tests.Support;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for the paired-phone Writing Studio routes:
/// <c>/mobile/v1/writings</c> CRUD and move, kept source notes, optimistic
/// concurrency and folder cycles, with snake_case wire shapes and library
/// revision movement after every write.
/// </summary>
public sealed class MobileWritingsEndpointTests
    : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private readonly LibraryEndpointFactory _factory;

    public MobileWritingsEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Writings_crud_move_retry_and_delete_use_snake_case_and_move_revision()
    {
        var mobile = AuthedClient(SeedMobileDevice("Writings CRUD Owner"));

        var revision = await GetRevisionAsync(mobile);

        var folderRes = await mobile.PostAsJsonAsync("/mobile/v1/writings", new
        {
            name = "Folder",
            type = "Folder",
        });
        folderRes.StatusCode.Should().Be(HttpStatusCode.Created);
        var folder = await folderRes.Content.ReadFromJsonAsync<JsonElement>();
        folder.EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("id", "name", "type", "parent_id", "updated_at");
        var folderId = folder.GetProperty("id").GetString()!;
        Guid.TryParse(folderId, out _).Should().BeTrue();
        folder.GetProperty("id").GetString().Should().Be(Guid.Parse(folderId).ToString("D"));
        folder.GetProperty("name").GetString().Should().Be("Folder");
        folder.GetProperty("type").GetString().Should().Be("Folder");
        folder.GetProperty("parent_id").ValueKind.Should().Be(JsonValueKind.Null);
        DateTimeOffset.TryParse(folder.GetProperty("updated_at").GetString(), out _).Should().BeTrue();
        var afterFolder = await GetRevisionAsync(mobile);
        afterFolder.Should().NotBe(revision);

        var clientId = Guid.NewGuid();
        var createRes = await mobile.PostAsJsonAsync("/mobile/v1/writings", new
        {
            id = clientId.ToString("D"),
            name = "First Draft",
            type = "Document",
        });
        createRes.StatusCode.Should().Be(HttpStatusCode.Created);
        var created = await createRes.Content.ReadFromJsonAsync<JsonElement>();
        created.GetProperty("id").GetString().Should().Be(clientId.ToString("D"));
        created.GetProperty("name").GetString().Should().Be("First Draft");
        created.GetProperty("type").GetString().Should().Be("Document");
        created.GetProperty("parent_id").ValueKind.Should().Be(JsonValueKind.Null);
        var afterCreate = await GetRevisionAsync(mobile);
        afterCreate.Should().NotBe(afterFolder);

        // Retrying with the same client id answers 200 with the existing writing.
        var retry = await mobile.PostAsJsonAsync("/mobile/v1/writings", new
        {
            id = clientId.ToString("D"),
            name = "Ignored Name",
            type = "Document",
        });
        retry.StatusCode.Should().Be(HttpStatusCode.OK);
        var retried = await retry.Content.ReadFromJsonAsync<JsonElement>();
        retried.GetProperty("id").GetString().Should().Be(clientId.ToString("D"));
        retried.GetProperty("name").GetString().Should().Be("First Draft");
        (await GetRevisionAsync(mobile)).Should().Be(afterCreate);

        var list = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/writings");
        var items = list.GetProperty("writings").EnumerateArray().ToList();
        var listed = items.Single(item => item.GetProperty("id").GetString() == clientId.ToString("D"));
        listed.EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("id", "name", "type", "parent_id", "updated_at");
        listed.GetProperty("type").GetString().Should().Be("Document");
        listed.GetProperty("parent_id").ValueKind.Should().Be(JsonValueKind.Null);

        var detailRes = await mobile.GetAsync($"/mobile/v1/writings/{clientId:D}");
        detailRes.StatusCode.Should().Be(HttpStatusCode.OK);
        var detail = await detailRes.Content.ReadFromJsonAsync<JsonElement>();
        detail.EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("id", "name", "type", "parent_id", "content", "updated_at");
        detail.GetProperty("name").GetString().Should().Be("First Draft");
        detail.GetProperty("content").GetString().Should().BeEmpty();

        var beforeRename = await GetRevisionAsync(mobile);
        var rename = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{clientId:D}", new
        {
            name = "Renamed Draft",
        });
        rename.StatusCode.Should().Be(HttpStatusCode.OK);
        var renamed = await rename.Content.ReadFromJsonAsync<JsonElement>();
        renamed.GetProperty("name").GetString().Should().Be("Renamed Draft");
        renamed.GetProperty("content").GetString().Should().BeEmpty("name-only save keeps content");
        var afterRename = await GetRevisionAsync(mobile);
        afterRename.Should().NotBe(beforeRename);

        var contentSave = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{clientId:D}", new
        {
            content = "<p>Hello</p>",
        });
        contentSave.StatusCode.Should().Be(HttpStatusCode.OK);
        var saved = await contentSave.Content.ReadFromJsonAsync<JsonElement>();
        saved.GetProperty("name").GetString().Should().Be("Renamed Draft");
        saved.GetProperty("content").GetString().Should().Be("<p>Hello</p>");
        var afterContent = await GetRevisionAsync(mobile);
        afterContent.Should().NotBe(afterRename);

        var cleared = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{clientId:D}", new
        {
            content = "",
        });
        cleared.StatusCode.Should().Be(HttpStatusCode.OK);
        (await cleared.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("content").GetString().Should().BeEmpty();
        var afterClear = await GetRevisionAsync(mobile);
        afterClear.Should().NotBe(afterContent);

        // Null/absent fields mean no change and do not write.
        var noChange = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{clientId:D}", new
        {
            name = (string?)null,
            content = (string?)null,
        });
        noChange.StatusCode.Should().Be(HttpStatusCode.OK);
        var unchanged = await noChange.Content.ReadFromJsonAsync<JsonElement>();
        unchanged.GetProperty("name").GetString().Should().Be("Renamed Draft");
        unchanged.GetProperty("content").GetString().Should().BeEmpty();
        (await GetRevisionAsync(mobile)).Should().Be(afterClear);

        var moved = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{clientId:D}/move", new
        {
            parent_id = folderId,
        });
        moved.StatusCode.Should().Be(HttpStatusCode.OK);
        var movedBody = await moved.Content.ReadFromJsonAsync<JsonElement>();
        movedBody.EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("id", "name", "type", "parent_id", "updated_at");
        movedBody.GetProperty("parent_id").GetString().Should().Be(folderId);
        var afterMove = await GetRevisionAsync(mobile);
        afterMove.Should().NotBe(afterClear);

        var toRoot = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{clientId:D}/move", new
        {
            parent_id = (string?)null,
        });
        toRoot.StatusCode.Should().Be(HttpStatusCode.OK);
        (await toRoot.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("parent_id").ValueKind.Should().Be(JsonValueKind.Null);
        var afterRoot = await GetRevisionAsync(mobile);
        afterRoot.Should().NotBe(afterMove);

        var beforeDelete = await GetRevisionAsync(mobile);
        var deleted = await mobile.DeleteAsync($"/mobile/v1/writings/{clientId:D}");
        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await deleted.Content.ReadAsByteArrayAsync()).Should().BeEmpty();
        var afterDelete = await GetRevisionAsync(mobile);
        afterDelete.Should().NotBe(beforeDelete);

        // Repeated delete and an unknown id both answer 204 without writing.
        (await mobile.DeleteAsync($"/mobile/v1/writings/{clientId:D}"))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/writings/{Guid.NewGuid():D}"))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await GetRevisionAsync(mobile)).Should().Be(afterDelete);

        var missing = await mobile.GetAsync($"/mobile/v1/writings/{clientId:D}");
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missing.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Writings_validate_input_refuse_cycles_and_cascade_folder_delete()
    {
        var mobile = AuthedClient(SeedMobileDevice("Writings Validation Owner"));

        var invalidType = await mobile.PostAsJsonAsync("/mobile/v1/writings", new
        {
            name = "Bad",
            type = "Spreadsheet",
        });
        invalidType.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await invalidType.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("Invalid type");

        var missingName = await mobile.PostAsJsonAsync("/mobile/v1/writings", new { type = "Document" });
        missingName.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var blankName = await mobile.PostAsJsonAsync("/mobile/v1/writings", new
        {
            name = "   ",
            type = "Document",
        });
        blankName.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var zeroId = await mobile.PostAsJsonAsync("/mobile/v1/writings", new
        {
            id = Guid.Empty.ToString("D"),
            name = "Zero",
            type = "Document",
        });
        zeroId.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await zeroId.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("invalid writing id");

        var invalidParent = await mobile.PostAsJsonAsync("/mobile/v1/writings", new
        {
            name = "Orphan",
            type = "Document",
            parent_id = Guid.NewGuid().ToString("D"),
        });
        invalidParent.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await invalidParent.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var badGuid = await mobile.GetAsync("/mobile/v1/writings/not-a-guid");
        badGuid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await badGuid.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("invalid writing id");

        var missingId = Guid.NewGuid();
        var missingGet = await mobile.GetAsync($"/mobile/v1/writings/{missingId:D}");
        missingGet.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missingGet.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var badDate = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{missingId:D}", new
        {
            name = "x",
            base_updated_at = "not-a-date",
        });
        badDate.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await badDate.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("base_updated_at");

        var missingUpdate = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{missingId:D}", new
        {
            name = "x",
        });
        missingUpdate.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missingUpdate.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var folderA = await CreateWritingAsync(mobile, "Cycle A", "Folder");
        var folderB = await CreateWritingAsync(mobile, "Cycle B", "Folder", folderA);
        var folderC = await CreateWritingAsync(mobile, "Cycle C", "Folder", folderB);

        var intoItself = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{folderA:D}/move", new
        {
            parent_id = folderA.ToString("D"),
        });
        intoItself.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await intoItself.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("itself");

        var intoDescendant = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{folderA:D}/move", new
        {
            parent_id = folderC.ToString("D"),
        });
        intoDescendant.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await intoDescendant.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("descendant");

        var missingMove = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{missingId:D}/move", new
        {
            parent_id = (string?)null,
        });
        missingMove.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var unknownParent = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{folderA:D}/move", new
        {
            parent_id = Guid.NewGuid().ToString("D"),
        });
        unknownParent.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await unknownParent.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        (await mobile.DeleteAsync($"/mobile/v1/writings/{folderA:D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await mobile.GetAsync($"/mobile/v1/writings/{folderB:D}")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
        (await mobile.GetAsync($"/mobile/v1/writings/{folderC:D}")).StatusCode
            .Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Update_with_stale_base_updated_at_returns_409_with_the_current_writing()
    {
        var mobile = AuthedClient(SeedMobileDevice("Writings Conflict Owner"));
        var writingId = await CreateWritingAsync(mobile, "Draft", "Document");

        var loaded = await mobile.GetFromJsonAsync<JsonElement>($"/mobile/v1/writings/{writingId:D}");
        var versionZero = loaded.GetProperty("updated_at").GetString()!;

        var first = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{writingId:D}", new
        {
            name = "Server Name",
            content = "server v1",
            base_updated_at = versionZero,
        });
        first.StatusCode.Should().Be(HttpStatusCode.OK);
        var firstBody = await first.Content.ReadFromJsonAsync<JsonElement>();
        var versionOne = firstBody.GetProperty("updated_at").GetString()!;
        firstBody.GetProperty("name").GetString().Should().Be("Server Name");
        firstBody.GetProperty("content").GetString().Should().Be("server v1");

        var revisionBeforeConflict = await GetRevisionAsync(mobile);
        var stale = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{writingId:D}", new
        {
            name = "Stale Name",
            content = "stale phone text",
            base_updated_at = versionZero,
        });
        stale.StatusCode.Should().Be(HttpStatusCode.Conflict);
        var conflict = await stale.Content.ReadFromJsonAsync<JsonElement>();
        conflict.EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("error", "writing");
        conflict.GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        var current = conflict.GetProperty("writing");
        current.EnumerateObject().Select(p => p.Name)
            .Should().BeEquivalentTo("id", "name", "type", "parent_id", "content", "updated_at");
        current.GetProperty("id").GetString().Should().Be(writingId.ToString("D"));
        current.GetProperty("name").GetString().Should().Be("Server Name");
        current.GetProperty("content").GetString().Should().Be("server v1");
        current.GetProperty("updated_at").GetString().Should().Be(versionOne);
        (await GetRevisionAsync(mobile)).Should().Be(revisionBeforeConflict,
            "a refused save writes nothing");

        var afterConflict = await mobile.GetFromJsonAsync<JsonElement>($"/mobile/v1/writings/{writingId:D}");
        afterConflict.GetProperty("content").GetString().Should().Be("server v1");

        // Echoing the version the conflict returned is accepted.
        var retry = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{writingId:D}", new
        {
            content = "server v2",
            base_updated_at = versionOne,
        });
        retry.StatusCode.Should().Be(HttpStatusCode.OK);
        (await retry.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("content").GetString().Should().Be("server v2");

        // Without base_updated_at the save is accepted (older clients).
        var noBase = await mobile.PutAsJsonAsync($"/mobile/v1/writings/{writingId:D}", new
        {
            content = "server v3",
        });
        noBase.StatusCode.Should().Be(HttpStatusCode.OK);
        (await noBase.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("content").GetString().Should().Be("server v3");
    }

    [Fact]
    public async Task Writing_notes_list_add_idempotently_remove_and_validate()
    {
        var mobile = AuthedClient(SeedMobileDevice("Writings Notes Owner"));
        var (bookId, noteId) = await SeedBookAndNoteAsync();
        var writingId = await CreateWritingAsync(mobile, "Essay", "Document");

        var emptyRes = await mobile.GetAsync($"/mobile/v1/writings/{writingId:D}/notes");
        emptyRes.StatusCode.Should().Be(HttpStatusCode.OK);
        (await emptyRes.Content.ReadFromJsonAsync<JsonElement>()).GetArrayLength().Should().Be(0);

        var revision = await GetRevisionAsync(mobile);
        var added = await mobile.PostAsJsonAsync($"/mobile/v1/writings/{writingId:D}/notes", new
        {
            note_id = noteId.ToString("D"),
        });
        added.StatusCode.Should().Be(HttpStatusCode.Created);
        var note = await added.Content.ReadFromJsonAsync<JsonElement>();
        note.GetProperty("id").GetString().Should().Be(noteId.ToString("D"));
        note.GetProperty("book_id").GetString().Should().Be(bookId.ToString("D"));
        note.GetProperty("book_title").GetString().Should().Be("Phaedrus");
        note.GetProperty("content").GetString().Should().Contain("The soul is immortal");
        note.GetProperty("selected_text").GetString().Should().Be("ever in motion is immortal");
        note.GetProperty("cfi_range").GetString().Should().Be("epubcfi(/6/12)");
        note.GetProperty("source_anchor_kind").GetString().Should().Be("epub_cfi");
        note.GetProperty("source_anchor_value").GetString().Should().Be("epubcfi(/6/12)");
        note.GetProperty("anchor_verified").GetBoolean().Should().BeTrue();
        note.GetProperty("kind").GetString().Should().Be("note");
        DateTimeOffset.TryParse(note.GetProperty("created_at").GetString(), out _).Should().BeTrue();
        DateTimeOffset.TryParse(note.GetProperty("added_at").GetString(), out _).Should().BeTrue();
        var addedAt = note.GetProperty("added_at").GetString()!;
        var afterAdd = await GetRevisionAsync(mobile);
        afterAdd.Should().NotBe(revision);

        // Adding the same kept note again is idempotent: 200 and no new write.
        var repeat = await mobile.PostAsJsonAsync($"/mobile/v1/writings/{writingId:D}/notes", new
        {
            note_id = noteId.ToString("D"),
        });
        repeat.StatusCode.Should().Be(HttpStatusCode.OK);
        var repeated = await repeat.Content.ReadFromJsonAsync<JsonElement>();
        repeated.GetProperty("id").GetString().Should().Be(noteId.ToString("D"));
        repeated.GetProperty("added_at").GetString().Should().Be(addedAt);
        (await GetRevisionAsync(mobile)).Should().Be(afterAdd);

        var listedRes = await mobile.GetAsync($"/mobile/v1/writings/{writingId:D}/notes");
        listedRes.StatusCode.Should().Be(HttpStatusCode.OK);
        var listed = await listedRes.Content.ReadFromJsonAsync<JsonElement>();
        listed.GetArrayLength().Should().Be(1);
        listed[0].GetProperty("id").GetString().Should().Be(noteId.ToString("D"));
        listed[0].GetProperty("book_id").GetString().Should().Be(bookId.ToString("D"));

        var removed = await mobile.DeleteAsync(
            $"/mobile/v1/writings/{writingId:D}/notes/{noteId:D}");
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        var afterRemove = await GetRevisionAsync(mobile);
        afterRemove.Should().NotBe(afterAdd);
        (await mobile.DeleteAsync($"/mobile/v1/writings/{writingId:D}/notes/{noteId:D}"))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await GetRevisionAsync(mobile)).Should().Be(afterRemove);
        (await mobile.GetFromJsonAsync<JsonElement>($"/mobile/v1/writings/{writingId:D}/notes"))
            .GetArrayLength().Should().Be(0);

        // Validation and 404 behaviour.
        var missingWriting = Guid.NewGuid();
        var missingNotes = await mobile.GetAsync($"/mobile/v1/writings/{missingWriting:D}/notes");
        missingNotes.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await missingNotes.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var addMissingWriting = await mobile.PostAsJsonAsync(
            $"/mobile/v1/writings/{missingWriting:D}/notes",
            new { note_id = noteId.ToString("D") });
        addMissingWriting.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var addMissingNote = await mobile.PostAsJsonAsync(
            $"/mobile/v1/writings/{writingId:D}/notes",
            new { note_id = Guid.NewGuid().ToString("D") });
        addMissingNote.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var noNoteId = await mobile.PostAsJsonAsync(
            $"/mobile/v1/writings/{writingId:D}/notes",
            new { });
        noNoteId.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await noNoteId.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("note_id");

        var folderId = await CreateWritingAsync(mobile, "Notes Folder", "Folder");
        var folderNote = await mobile.PostAsJsonAsync(
            $"/mobile/v1/writings/{folderId:D}/notes",
            new { note_id = noteId.ToString("D") });
        folderNote.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await folderNote.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("folder");

        var removeMissingWriting = await mobile.DeleteAsync(
            $"/mobile/v1/writings/{missingWriting:D}/notes/{noteId:D}");
        removeMissingWriting.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private async Task<Guid> CreateWritingAsync(
        HttpClient client,
        string name,
        string type,
        Guid? parentId = null)
    {
        var response = await client.PostAsJsonAsync("/mobile/v1/writings", new
        {
            name,
            type,
            parent_id = parentId,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        return Guid.Parse(body.GetProperty("id").GetString()!);
    }

    private async Task<(Guid BookId, Guid NoteId)> SeedBookAndNoteAsync()
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var book = new PhysicalBookModel
        {
            Id = Guid.NewGuid(),
            Title = "Phaedrus",
            Author = "Plato",
            CreatedAt = DateTime.UtcNow,
        };
        var note = new NoteModel
        {
            Id = Guid.NewGuid(),
            BookId = book.Id,
            Book = book,
            Content = "The soul is immortal, for that which is ever in motion is immortal.",
            SelectedText = "ever in motion is immortal",
            CfiRange = "epubcfi(/6/12)",
            CreatedAt = DateTime.UtcNow,
            SourceAnchorKind = "epub_cfi",
            SourceAnchorValue = "epubcfi(/6/12)",
            AnchorVerified = true,
        };
        db.Books.Add(book);
        db.Notes.Add(note);
        await db.SaveChangesAsync();
        return (book.Id, note.Id);
    }

    private static async Task<string> GetRevisionAsync(HttpClient client)
    {
        var response = await client.GetAsync("/mobile/v1/library/revision");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await response.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("revision").GetString()!;
    }

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private string SeedMobileDevice(string ownerKey)
    {
        var token = CarrelTokens.Create();
        using var scope = _factory.Services.CreateScope();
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
}
