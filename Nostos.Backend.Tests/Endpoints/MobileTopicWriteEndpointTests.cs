using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for the additive paired-phone topic and topic-kind write routes,
/// including the server-side note text rewrite reaching
/// <c>/annotations/sync</c> and deleted topics reaching <c>/topics/sync</c>.
/// </summary>
public sealed class MobileTopicWriteEndpointTests
    : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private readonly LibraryEndpointFactory _factory;

    public MobileTopicWriteEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Rename_topic_rewrites_notes_and_reaches_annotations_and_topics_sync()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Topic Rename Phone"));
        var book = await CreateBookWithNotesAsync("Keep [[Old Name]] here");
        var topic = (await GetTopicsAsync()).Single(t => t.Name == "Old Name");

        var firstPull = await PullAnnotationsAsync(mobile, since: null);
        var cursor = firstPull.GetProperty("cursor").GetString()!;
        var note = firstPull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("book_id").GetString() == book.Id.ToString("D"));
        var noteId = note.GetProperty("note_id").GetString()!;
        note.GetProperty("content").GetString().Should().Be("Keep [[Old Name]] here");

        var rename = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{topic.Id:D}", new
        {
            name = "  New Name  ",
        });
        rename.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await rename.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("topic").GetProperty("topic_id").GetString().Should().Be(topic.Id.ToString("D"));
        body.GetProperty("topic").GetProperty("name").GetString().Should().Be("New Name");
        body.GetProperty("topic").GetProperty("deleted").GetBoolean().Should().BeFalse();
        body.GetProperty("merged_into").ValueKind.Should().Be(JsonValueKind.Null);

        var topicsSync = await SyncTopicsAsync(mobile);
        var syncedTopic = topicsSync.GetProperty("topics").EnumerateArray()
            .Single(t => t.GetProperty("topic_id").GetString() == topic.Id.ToString("D"));
        syncedTopic.GetProperty("name").GetString().Should().Be("New Name");
        syncedTopic.GetProperty("deleted").GetBoolean().Should().BeFalse();

        var pull = await PullAnnotationsAsync(mobile, cursor);
        var rewritten = pull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        rewritten.GetProperty("content").GetString().Should().Be("Keep [[New Name]] here");

        var blank = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{topic.Id:D}", new { name = "   " });
        blank.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await blank.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("empty");

        var invalid = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{topic.Id:D}", new { name = "Bad|Name" });
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await invalid.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var unknown = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{Guid.NewGuid():D}", new { name = "Anything" });
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Rename_to_existing_name_merges_and_reports_source_deleted_to_other_phones()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Topic Merge Rename Phone"));
        var book = await CreateBookWithNotesAsync(
            "[[Source Name]] first note",
            "[[Source Name]] and [[Target Name]] second note");
        var topics = await GetTopicsAsync();
        var source = topics.Single(t => t.Name == "Source Name");
        var target = topics.Single(t => t.Name == "Target Name");
        var notesBefore = await Client.GetFromJsonAsync<NoteDto[]>($"/api/books/{book.Id}/notes");

        var firstPull = await PullAnnotationsAsync(mobile, since: null);
        var cursor = firstPull.GetProperty("cursor").GetString()!;

        var rename = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{source.Id:D}", new
        {
            name = target.Name,
        });
        rename.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await rename.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("topic").GetProperty("topic_id").GetString().Should().Be(target.Id.ToString("D"));
        body.GetProperty("topic").GetProperty("name").GetString().Should().Be(target.Name);
        body.GetProperty("merged_into").GetString().Should().Be(target.Id.ToString("D"));

        var topicsSync = await SyncTopicsAsync(mobile);
        var allTopics = topicsSync.GetProperty("topics").EnumerateArray().ToList();
        allTopics.Should().Contain(t =>
            t.GetProperty("topic_id").GetString() == source.Id.ToString("D")
            && t.GetProperty("deleted").GetBoolean());
        allTopics.Where(t => t.GetProperty("topic_id").GetString() == source.Id.ToString("D"))
            .Should().ContainSingle();

        var pull = await PullAnnotationsAsync(mobile, cursor);
        var changed = pull.GetProperty("annotations").EnumerateArray()
            .ToDictionary(a => a.GetProperty("note_id").GetString()!, a => a.GetProperty("content").GetString()!);
        var firstNote = notesBefore!.Single(n => n.Content.Contains("first note", StringComparison.Ordinal));
        changed.Should().ContainKey(firstNote.Id.ToString("D"));
        changed[firstNote.Id.ToString("D")].Should().Contain("[[Target Name]]")
            .And.NotContain("[[Source Name]]");
    }

    [Fact]
    public async Task Merge_topic_moves_links_tombstones_source_and_reaches_annotations_and_topics_sync()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Topic Merge Phone"));
        var book = await CreateBookWithNotesAsync(
            "[[Merge Source]] prose note",
            "[[Merge Source]] [[Merge Target]] other note");
        var topics = await GetTopicsAsync();
        var source = topics.Single(t => t.Name == "Merge Source");
        var target = topics.Single(t => t.Name == "Merge Target");
        var notesBefore = await Client.GetFromJsonAsync<NoteDto[]>($"/api/books/{book.Id}/notes");
        var firstNote = notesBefore!.Single(n => n.Content == "[[Merge Source]] prose note");

        var firstPull = await PullAnnotationsAsync(mobile, since: null);
        var cursor = firstPull.GetProperty("cursor").GetString()!;

        var merge = await mobile.PostAsJsonAsync($"/mobile/v1/topics/{source.Id:D}/merge", new
        {
            target_id = target.Id.ToString("D"),
        });
        merge.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await merge.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("topic").GetProperty("topic_id").GetString().Should().Be(target.Id.ToString("D"));
        body.GetProperty("merged_into").GetString().Should().Be(target.Id.ToString("D"));

        var topicsSync = await SyncTopicsAsync(mobile);
        topicsSync.GetProperty("topics").EnumerateArray()
            .Should().Contain(t =>
                t.GetProperty("topic_id").GetString() == source.Id.ToString("D")
                && t.GetProperty("deleted").GetBoolean());

        var pull = await PullAnnotationsAsync(mobile, cursor);
        var rewritten = pull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == firstNote.Id.ToString("D"));
        rewritten.GetProperty("content").GetString().Should().Be("[[Merge Target]] prose note");

        var self = await mobile.PostAsJsonAsync($"/mobile/v1/topics/{source.Id:D}/merge", new
        {
            target_id = source.Id.ToString("D"),
        });
        self.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await self.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("itself");

        var missingTarget = await mobile.PostAsJsonAsync($"/mobile/v1/topics/{target.Id:D}/merge", new { });
        missingTarget.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var unknownSource = await mobile.PostAsJsonAsync($"/mobile/v1/topics/{Guid.NewGuid():D}/merge", new
        {
            target_id = target.Id.ToString("D"),
        });
        unknownSource.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var unknownTarget = await mobile.PostAsJsonAsync($"/mobile/v1/topics/{target.Id:D}/merge", new
        {
            target_id = Guid.NewGuid().ToString("D"),
        });
        unknownTarget.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Description_sets_clears_and_validates_through_topics_sync()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Topic Description Phone"));
        await CreateBookWithNotesAsync("[[Description Topic]]");
        var topic = (await GetTopicsAsync()).Single(t => t.Name == "Description Topic");

        var set = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{topic.Id:D}/description", new
        {
            description = "  My own words about this topic.  ",
        });
        set.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await set.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("topic").GetProperty("topic_id").GetString().Should().Be(topic.Id.ToString("D"));
        body.GetProperty("topic").GetProperty("description").GetString().Should().Be("My own words about this topic.");
        body.GetProperty("merged_into").ValueKind.Should().Be(JsonValueKind.Null);

        var topicsSync = await SyncTopicsAsync(mobile);
        topicsSync.GetProperty("topics").EnumerateArray()
            .Single(t => t.GetProperty("topic_id").GetString() == topic.Id.ToString("D"))
            .GetProperty("description").GetString().Should().Be("My own words about this topic.");

        var clear = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{topic.Id:D}/description", new
        {
            description = "",
        });
        clear.StatusCode.Should().Be(HttpStatusCode.OK);
        var cleared = await clear.Content.ReadFromJsonAsync<JsonElement>();
        cleared.TryGetProperty("topic", out var clearedTopic).Should().BeTrue();
        clearedTopic.TryGetProperty("description", out _).Should().BeFalse();
        cleared.GetProperty("merged_into").ValueKind.Should().Be(JsonValueKind.Null);

        var tooLong = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{topic.Id:D}/description", new
        {
            description = new string('x', TopicModel.MaxDescriptionLength + 1),
        });
        tooLong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await tooLong.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("at most");

        var unknown = await mobile.PutAsJsonAsync($"/mobile/v1/topics/{Guid.NewGuid():D}/description", new
        {
            description = "Words",
        });
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Set_topic_kind_bulk_and_clear_returns_updated_topics()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Topic Kind Write Phone"));
        await CreateBookWithNotesAsync("[[Kind Alpha]] and [[Kind Beta]]");
        var topics = await GetTopicsAsync();
        var alpha = topics.Single(t => t.Name == "Kind Alpha");
        var beta = topics.Single(t => t.Name == "Kind Beta");
        var ideaId = TopicKindModel.IdeaId.ToString("D");

        var set = await mobile.PutAsJsonAsync("/mobile/v1/topics/kind", new
        {
            topic_ids = new[] { alpha.Id.ToString("D"), beta.Id.ToString("D"), alpha.Id.ToString("D") },
            kind_id = ideaId,
        });
        set.StatusCode.Should().Be(HttpStatusCode.OK);
        var setBody = await set.Content.ReadFromJsonAsync<JsonElement>();
        var setTopics = setBody.GetProperty("topics").EnumerateArray().ToList();
        setTopics.Should().HaveCount(2);
        setTopics.Should().OnlyContain(t =>
            t.GetProperty("kind_id").GetString() == ideaId
            && t.GetProperty("kind_source").GetString() == TopicKindSources.Reader);

        var topicsSync = await SyncTopicsAsync(mobile);
        topicsSync.GetProperty("topics").EnumerateArray()
            .Single(t => t.GetProperty("topic_id").GetString() == alpha.Id.ToString("D"))
            .GetProperty("kind_id").GetString().Should().Be(ideaId);

        var clear = await mobile.PutAsJsonAsync("/mobile/v1/topics/kind", new
        {
            topic_ids = new[] { alpha.Id.ToString("D") },
            kind_id = (string?)null,
        });
        clear.StatusCode.Should().Be(HttpStatusCode.OK);
        var clearTopic = (await clear.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("topics").EnumerateArray().Single();
        clearTopic.GetProperty("topic_id").GetString().Should().Be(alpha.Id.ToString("D"));
        clearTopic.TryGetProperty("kind_id", out _).Should().BeFalse();
        clearTopic.TryGetProperty("kind_source", out _).Should().BeFalse();

        var empty = await mobile.PutAsJsonAsync("/mobile/v1/topics/kind", new
        {
            topic_ids = Array.Empty<string>(),
            kind_id = ideaId,
        });
        empty.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var unknownKind = await mobile.PutAsJsonAsync("/mobile/v1/topics/kind", new
        {
            topic_ids = new[] { alpha.Id.ToString("D") },
            kind_id = Guid.NewGuid().ToString("D"),
        });
        unknownKind.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var unknownTopic = await mobile.PutAsJsonAsync("/mobile/v1/topics/kind", new
        {
            topic_ids = new[] { Guid.NewGuid().ToString("D") },
            kind_id = ideaId,
        });
        unknownTopic.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Delete_topic_rewrites_note_text_tombstones_and_is_idempotent()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Topic Delete Phone"));
        var book = await CreateBookWithNotesAsync("Keep [[Gone Topic]] words");
        var topic = (await GetTopicsAsync()).Single(t => t.Name == "Gone Topic");
        var notesBefore = await Client.GetFromJsonAsync<NoteDto[]>($"/api/books/{book.Id}/notes");
        var noteId = notesBefore!.Single().Id.ToString("D");

        var firstPull = await PullAnnotationsAsync(mobile, since: null);
        var cursor = firstPull.GetProperty("cursor").GetString()!;

        var delete = await mobile.DeleteAsync($"/mobile/v1/topics/{topic.Id:D}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await delete.Content.ReadAsByteArrayAsync()).Should().BeEmpty();

        // Repeated and unknown deletes still answer 204.
        (await mobile.DeleteAsync($"/mobile/v1/topics/{topic.Id:D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/topics/{Guid.NewGuid():D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);

        var topicsSync = await SyncTopicsAsync(mobile);
        topicsSync.GetProperty("topics").EnumerateArray()
            .Should().Contain(t =>
                t.GetProperty("topic_id").GetString() == topic.Id.ToString("D")
                && t.GetProperty("deleted").GetBoolean());

        var pull = await PullAnnotationsAsync(mobile, cursor);
        var rewritten = pull.GetProperty("annotations").EnumerateArray()
            .Single(a => a.GetProperty("note_id").GetString() == noteId);
        rewritten.GetProperty("content").GetString().Should().Be("Keep Gone Topic words");

        var notesAfter = await Client.GetFromJsonAsync<NoteDto[]>($"/api/books/{book.Id}/notes");
        notesAfter.Should().ContainSingle();
    }

    [Fact]
    public async Task Topic_kinds_create_update_swap_reorder_delete_and_validate()
    {
        var mobile = AuthedClient(await PairMobileDeviceAsync("Kinds Write Phone"));
        var initialSync = await SyncTopicsAsync(mobile);
        initialSync.GetProperty("topic_kinds").GetArrayLength().Should().Be(6);

        var create = await mobile.PostAsJsonAsync("/mobile/v1/topic-kinds", new
        {
            name = "  Quote  ",
            color_key = "kind-7",
        });
        create.StatusCode.Should().Be(HttpStatusCode.Created);
        var createdKind = await create.Content.ReadFromJsonAsync<JsonElement>();
        createdKind.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            "kind_id", "name", "normalized_name", "color_key", "sort_order");
        var quoteId = createdKind.GetProperty("kind_id").GetString()!;
        createdKind.GetProperty("name").GetString().Should().Be("Quote");
        createdKind.GetProperty("normalized_name").GetString().Should().Be("QUOTE");
        createdKind.GetProperty("color_key").GetString().Should().Be("kind-7");
        createdKind.GetProperty("sort_order").GetInt32().Should().Be(7);

        var afterCreateSync = await SyncTopicsAsync(mobile);
        afterCreateSync.GetProperty("topic_kinds").EnumerateArray()
            .Should().Contain(k => k.GetProperty("kind_id").GetString() == quoteId);

        (await mobile.PostAsJsonAsync("/mobile/v1/topic-kinds", new { name = "quote", color_key = "kind-8" }))
            .StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await mobile.PostAsJsonAsync("/mobile/v1/topic-kinds", new { name = "Unique", color_key = "kind-7" }))
            .StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await mobile.PostAsJsonAsync("/mobile/v1/topic-kinds", new { name = "   ", color_key = "kind-8" }))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await mobile.PostAsJsonAsync("/mobile/v1/topic-kinds", new { name = "Unique", color_key = "kind-99" }))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var update = await mobile.PutAsJsonAsync($"/mobile/v1/topic-kinds/{TopicKindModel.PersonId:D}", new
        {
            name = "  Thinker  ",
            color_key = "kind-12",
            sort_order = 10,
        });
        update.StatusCode.Should().Be(HttpStatusCode.OK);
        var updatedKinds = (await update.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("topic_kinds").EnumerateArray().ToList();
        updatedKinds.Should().HaveCount(7);
        var thinker = updatedKinds.Single(k => k.GetProperty("kind_id").GetString() == TopicKindModel.PersonId.ToString("D"));
        thinker.GetProperty("name").GetString().Should().Be("Thinker");
        thinker.GetProperty("color_key").GetString().Should().Be("kind-12");
        thinker.GetProperty("sort_order").GetInt32().Should().Be(10);

        (await mobile.PutAsJsonAsync($"/mobile/v1/topic-kinds/{Guid.NewGuid():D}", new { name = "Missing" }))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await mobile.PutAsJsonAsync($"/mobile/v1/topic-kinds/{TopicKindModel.IdeaId:D}", new { name = "  " }))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await mobile.PutAsJsonAsync($"/mobile/v1/topic-kinds/{TopicKindModel.IdeaId:D}", new { color_key = "blue" }))
            .StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await mobile.PutAsJsonAsync($"/mobile/v1/topic-kinds/{TopicKindModel.IdeaId:D}", new { color_key = "kind-12" }))
            .StatusCode.Should().Be(HttpStatusCode.Conflict);

        var swap = await mobile.PutAsJsonAsync($"/mobile/v1/topic-kinds/{TopicKindModel.IdeaId:D}", new
        {
            color_key = "kind-12",
            swap_color = true,
        });
        swap.StatusCode.Should().Be(HttpStatusCode.OK);
        var swappedKinds = (await swap.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("topic_kinds").EnumerateArray().ToList();
        swappedKinds.Single(k => k.GetProperty("kind_id").GetString() == TopicKindModel.IdeaId.ToString("D"))
            .GetProperty("color_key").GetString().Should().Be("kind-12");
        swappedKinds.Single(k => k.GetProperty("kind_id").GetString() == TopicKindModel.PersonId.ToString("D"))
            .GetProperty("color_key").GetString().Should().Be("kind-2");

        var allKinds = (await Client.GetFromJsonAsync<TopicKindDto[]>("/api/topic-kinds"))!;
        var reversed = allKinds.Select(k => k.Id.ToString("D")).Reverse().ToList();
        var reorder = await mobile.PutAsJsonAsync("/mobile/v1/topic-kinds/order", new { ids = reversed });
        reorder.StatusCode.Should().Be(HttpStatusCode.OK);
        var reordered = (await reorder.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("topic_kinds").EnumerateArray().ToList();
        reordered.Select(k => k.GetProperty("kind_id").GetString()).Should().Equal(reversed);
        reordered.Select(k => k.GetProperty("sort_order").GetInt32())
            .Should().Equal(Enumerable.Range(1, reversed.Count));

        var invalidOrder = await mobile.PutAsJsonAsync("/mobile/v1/topic-kinds/order", new
        {
            ids = reversed.Take(reversed.Count - 1).ToList(),
        });
        invalidOrder.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await invalidOrder.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        var delete = await mobile.DeleteAsync($"/mobile/v1/topic-kinds/{TopicKindModel.PersonId:D}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/topic-kinds/{TopicKindModel.PersonId:D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);
        (await mobile.DeleteAsync($"/mobile/v1/topic-kinds/{Guid.NewGuid():D}")).StatusCode
            .Should().Be(HttpStatusCode.NoContent);

        var finalSync = await SyncTopicsAsync(mobile);
        finalSync.GetProperty("topic_kinds").EnumerateArray()
            .Select(k => k.GetProperty("kind_id").GetString())
            .Should().NotContain(TopicKindModel.PersonId.ToString("D"));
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

    private async Task<BookDto> CreateBookWithNotesAsync(params string[] noteContents)
    {
        var bookResponse = await Client.PostAsJsonAsync("/api/books", new
        {
            type = "physical",
            title = $"Mobile topic write test {Guid.NewGuid():N}",
        });
        bookResponse.StatusCode.Should().Be(HttpStatusCode.Created);
        var book = (await bookResponse.Content.ReadFromJsonAsync<BookDto>())!;

        foreach (var content in noteContents)
        {
            var noteResponse = await Client.PostAsJsonAsync(
                $"/api/books/{book.Id}/notes",
                new { content });
            noteResponse.StatusCode.Should().Be(HttpStatusCode.Created);
        }

        return book;
    }

    private async Task<TopicDto[]> GetTopicsAsync() =>
        (await Client.GetFromJsonAsync<TopicDto[]>("/api/topics"))!;

    private static async Task<JsonElement> PullAnnotationsAsync(HttpClient client, string? since)
    {
        var response = await client.PostAsJsonAsync("/mobile/v1/annotations/sync", new
        {
            since,
            annotations = Array.Empty<object>(),
        });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static async Task<JsonElement> SyncTopicsAsync(HttpClient client)
    {
        var response = await client.PostAsJsonAsync("/mobile/v1/topics/sync", new
        {
            since = (string?)null,
            kinds_cursor = (string?)null,
            topics_upserted = Array.Empty<object>(),
        });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }
}
