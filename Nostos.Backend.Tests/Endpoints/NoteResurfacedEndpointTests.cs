using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// The daily highlight for the Home page: one earlier quoted note chosen by the
/// client's local day, the same for that whole day.
/// </summary>
public sealed class NoteResurfacedEndpointTests
    : IClassFixture<LibraryEndpointFactory>, IAsyncLifetime
{
    private static readonly DateTime Before = new(2026, 3, 1, 0, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime Earlier = new(2026, 2, 10, 12, 0, 0, DateTimeKind.Utc);
    private static readonly string BeforeParam = Uri.EscapeDataString("2026-03-01T00:00:00Z");

    private readonly LibraryEndpointFactory _factory;

    public NoteResurfacedEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync() => _factory.ResetStateAsync();

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Same_day_gives_the_same_note_twice()
    {
        var bookId = await SeedBookAsync("A Book", "An Author");
        var noteId = await SeedNoteAsync(bookId, "quoted words", Earlier);

        var first = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));
        var second = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));

        first.StatusCode.Should().Be(HttpStatusCode.OK);
        second.StatusCode.Should().Be(HttpStatusCode.OK);
        var firstNote = (await first.Content.ReadFromJsonAsync<NoteDto>())!;
        var secondNote = (await second.Content.ReadFromJsonAsync<NoteDto>())!;
        firstNote.Id.Should().Be(noteId);
        secondNote.Id.Should().Be(firstNote.Id);
    }

    [Fact]
    public async Task Different_days_can_give_different_notes()
    {
        var bookId = await SeedBookAsync("A Book", "An Author");
        var noteIds = new List<Guid>();
        for (var i = 0; i < 5; i++)
            noteIds.Add(await SeedNoteAsync(bookId, $"quote {i}", Earlier));

        var picked = new HashSet<Guid>();
        for (var day = 1; day <= 31 && picked.Count < 2; day++)
        {
            var response = await Client.GetAsync(ResurfacedUrl(day: $"2026-03-{day:00}"));
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var note = (await response.Content.ReadFromJsonAsync<NoteDto>())!;
            noteIds.Should().Contain(note.Id);
            picked.Add(note.Id);
        }

        picked.Should().HaveCountGreaterThan(1, "the day seed should vary the highlight");
    }

    [Fact]
    public async Task Notes_on_or_after_before_are_never_returned()
    {
        var bookId = await SeedBookAsync("A Book", "An Author");
        await SeedNoteAsync(bookId, "at the boundary", Before);
        await SeedNoteAsync(bookId, "after the boundary", Before.AddSeconds(1));

        var none = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));
        none.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var earlierId = await SeedNoteAsync(bookId, "before the boundary", Earlier.AddSeconds(-1));
        var earlier = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));
        earlier.StatusCode.Should().Be(HttpStatusCode.OK);
        (await earlier.Content.ReadFromJsonAsync<NoteDto>())!.Id.Should().Be(earlierId);
    }

    [Fact]
    public async Task Notes_without_a_quote_and_passages_are_never_returned()
    {
        var bookId = await SeedBookAsync("A Book", "An Author");
        await SeedNoteAsync(bookId, null, Earlier);
        await SeedNoteAsync(bookId, "   ", Earlier);
        await SeedNoteAsync(bookId, "a quoted passage", Earlier, NoteKinds.Passage);

        var none = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));
        none.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var quotedId = await SeedNoteAsync(bookId, "the only quote", Earlier);
        var picked = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));
        picked.StatusCode.Should().Be(HttpStatusCode.OK);
        (await picked.Content.ReadFromJsonAsync<NoteDto>())!.Id.Should().Be(quotedId);
    }

    [Fact]
    public async Task Empty_library_returns_204()
    {
        var response = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await response.Content.ReadAsStringAsync()).Should().BeEmpty();
    }

    [Fact]
    public async Task Missing_and_malformed_parameters_return_400_with_the_error_body()
    {
        var missingBefore = await Client.GetAsync("/api/notes/resurfaced?day=2026-03-15");
        var missingDay = await Client.GetAsync($"/api/notes/resurfaced?before={BeforeParam}");
        var malformedBefore = await Client.GetAsync(
            "/api/notes/resurfaced?before=not-a-date&day=2026-03-15");
        var malformedDay = await Client.GetAsync(
            $"/api/notes/resurfaced?before={BeforeParam}&day=2026-13-40");
        var looseDay = await Client.GetAsync(
            $"/api/notes/resurfaced?before={BeforeParam}&day=2026-3-5");

        foreach (var response in new[]
                 { missingBefore, missingDay, malformedBefore, malformedDay, looseDay })
        {
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await ErrorAsync(response)).Should().NotBeNullOrWhiteSpace();
        }
    }

    [Fact]
    public async Task Before_accepts_an_offset_and_converts_it_to_utc()
    {
        var bookId = await SeedBookAsync("A Book", "An Author");
        var earlierId = await SeedNoteAsync(bookId, "earlier", Before.AddSeconds(-1));
        await SeedNoteAsync(bookId, "at the utc boundary", Before);

        var beforeWithOffset = Uri.EscapeDataString("2026-03-01T02:00:00+02:00");
        var response = await Client.GetAsync(
            $"/api/notes/resurfaced?before={beforeWithOffset}&day=2026-03-15");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.Content.ReadFromJsonAsync<NoteDto>())!.Id.Should().Be(earlierId);
    }

    [Fact]
    public async Task Title_and_author_are_filled_on_the_returned_note()
    {
        var bookId = await SeedBookAsync("The Dispossessed", "Ursula K. Le Guin");
        await SeedNoteAsync(bookId, "quoted words", Earlier);

        var response = await Client.GetAsync(ResurfacedUrl(day: "2026-03-15"));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var note = (await response.Content.ReadFromJsonAsync<NoteDto>())!;
        note.BookTitle.Should().Be("The Dispossessed");
        note.BookAuthor.Should().Be("Ursula K. Le Guin");
    }

    private static string ResurfacedUrl(string day) =>
        $"/api/notes/resurfaced?before={BeforeParam}&day={day}";

    private async Task<Guid> SeedBookAsync(string title, string? author)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var book = new PhysicalBookModel
        {
            Id = Guid.NewGuid(),
            Title = title,
            Author = author,
            CreatedAt = DateTime.UtcNow,
        };
        db.Books.Add(book);
        await db.SaveChangesAsync();
        return book.Id;
    }

    private async Task<Guid> SeedNoteAsync(
        Guid bookId,
        string? selectedText,
        DateTime createdAt,
        string kind = NoteKinds.Note)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var note = new NoteModel
        {
            Id = Guid.NewGuid(),
            BookId = bookId,
            Content = "note body",
            SelectedText = selectedText,
            CreatedAt = createdAt,
            Kind = kind,
        };
        db.Notes.Add(note);
        await db.SaveChangesAsync();
        return note.Id;
    }

    private static async Task<string?> ErrorAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.GetProperty("error").GetString();
    }
}
