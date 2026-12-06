using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Tests.Support;
using Nostos.Product.Alignment;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// A read-along map is stored under the text book's folder, so deleting the
/// audiobook must reach into another book's folder to remove it (#1853).
/// </summary>
public sealed class BookDeleteSyncArtifactEndpointTests : IClassFixture<LibraryEndpointFactory>
{
    private readonly LibraryEndpointFactory _factory;

    public BookDeleteSyncArtifactEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    [Fact]
    public async Task Deleting_an_audiobook_removes_its_sync_maps_and_keeps_other_pairs()
    {
        var text = await CreateAsync("ebook");
        var audio = await CreateAsync("audiobook");
        var otherAudio = await CreateAsync("audiobook");

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var artifacts = scope.ServiceProvider.GetRequiredService<IBookSyncArtifactStorage>();
            await artifacts.WriteAsync(text, audio, Map(text, audio));
            await artifacts.WriteAsync(text, otherAudio, Map(text, otherAudio));
        }

        (await Client.DeleteAsync($"/api/books/{audio}")).StatusCode.Should().Be(HttpStatusCode.NoContent);

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var artifacts = scope.ServiceProvider.GetRequiredService<IBookSyncArtifactStorage>();
            (await artifacts.ReadAsync(text, audio)).Should().BeNull();
            (await artifacts.ReadAsync(text, otherAudio)).Should().NotBeNull();
        }

        Directory.Exists(Path.Combine(_factory.BooksRootPath, text.ToString(), "derived", "sync", audio.ToString()))
            .Should().BeFalse();
    }

    [Fact]
    public async Task Deleting_the_text_book_removes_every_map_stored_under_it()
    {
        var text = await CreateAsync("ebook");
        var audio = await CreateAsync("audiobook");

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var artifacts = scope.ServiceProvider.GetRequiredService<IBookSyncArtifactStorage>();
            await artifacts.WriteAsync(text, audio, Map(text, audio));
        }

        (await Client.DeleteAsync($"/api/books/{text}")).StatusCode.Should().Be(HttpStatusCode.NoContent);

        await using (var scope = _factory.Services.CreateAsyncScope())
        {
            var artifacts = scope.ServiceProvider.GetRequiredService<IBookSyncArtifactStorage>();
            (await artifacts.ReadAsync(text, audio)).Should().BeNull();
        }
    }

    private static SyncMapDocument Map(Guid text, Guid audio) => new(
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

    private async Task<Guid> CreateAsync(string type)
    {
        var response = await Client.PostAsJsonAsync(
            "/api/books",
            new { type, title = $"Sync {Guid.NewGuid():N}", author = "Test Author", forceCreate = true });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await response.Content.ReadFromJsonAsync<BookDto>())!.Id;
    }
}
