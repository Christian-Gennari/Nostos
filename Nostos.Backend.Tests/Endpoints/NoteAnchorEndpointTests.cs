using System.Net;
using System.Net.Http.Json;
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
/// The re-pin route (issue #1887): a stale/unverified reader anchor is given
/// a new selection, page or timestamp and becomes verified again.
/// </summary>
public sealed class NoteAnchorEndpointTests : IClassFixture<LibraryEndpointFactory>
{
    private readonly LibraryEndpointFactory _factory;
    private readonly HttpClient _client;

    public NoteAnchorEndpointTests(LibraryEndpointFactory factory)
    {
        _factory = factory;
        _client = factory.CreateClient();
    }

    [Fact]
    public async Task Repin_updates_a_stale_epub_anchor_and_marks_it_verified()
    {
        var note = await SeedUnverifiedAsync("epub_cfi", "epubcfi(/6/2!/4/2/1:0)", "A passage to re-pin.", NoteKinds.Note);
        var range = "epubcfi(/6/4!/4/4,/1:0,/1:24)";

        var response = await _client.PutAsJsonAsync($"/api/notes/{note.Id}/anchor", new RepinNoteDto(
            SourceAnchorKind: "epub_cfi",
            SourceAnchorValue: "epubcfi(/6/4!/4/4/1:0)",
            CfiRange: range));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var updated = (await response.Content.ReadFromJsonAsync<NoteDto>())!;
        updated.CfiRange.Should().Be(range);
        updated.SourceAnchorKind.Should().Be("epub_cfi");
        updated.SourceAnchorValue.Should().Be("epubcfi(/6/4!/4/4/1:0)");
        updated.AnchorVerified.Should().BeTrue();
        updated.AnchorNeedsRepin.Should().BeFalse();

        var listed = await _client.GetFromJsonAsync<List<NoteDto>>($"/api/books/{note.BookId}/notes");
        listed!.Single(n => n.Id == note.Id).AnchorVerified.Should().BeTrue();
        listed.Single(n => n.Id == note.Id).AnchorNeedsRepin.Should().BeFalse();
    }

    [Fact]
    public async Task Repin_refuses_a_malformed_anchor_and_a_missing_note()
    {
        var note = await SeedUnverifiedAsync("pdf_page", "2", "Words on a page.", NoteKinds.Note);

        var badPage = await _client.PutAsJsonAsync($"/api/notes/{note.Id}/anchor", new RepinNoteDto(
            SourceAnchorKind: "pdf_page",
            SourceAnchorValue: "0"));
        badPage.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var mismatched = await _client.PutAsJsonAsync($"/api/notes/{note.Id}/anchor", new RepinNoteDto(
            SourceAnchorKind: "pdf_page",
            SourceAnchorValue: "5",
            CfiRange: """{"pageNumber":4,"rects":[]}"""));
        mismatched.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var missing = await _client.PutAsJsonAsync($"/api/notes/{Guid.NewGuid()}/anchor", new RepinNoteDto(
            SourceAnchorKind: "pdf_page",
            SourceAnchorValue: "5"));
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var stored = await LoadNoteAsync(note.Id);
        stored.AnchorVerified.Should().BeFalse("a refused re-pin changes nothing");
    }

    [Fact]
    public async Task Repin_accepts_pdf_rects_and_audio_timestamp_with_limit_checks()
    {
        var pdf = await SeedUnverifiedAsync("pdf_page", "2", "Words on a page.", NoteKinds.Note);
        const string location = """{"pageNumber":5,"rects":[{"left":0.1,"top":0.2,"width":0.4,"height":0.02}]}""";
        var pdfResponse = await _client.PutAsJsonAsync($"/api/notes/{pdf.Id}/anchor", new RepinNoteDto(
            SourceAnchorKind: "pdf_page",
            SourceAnchorValue: "5",
            CfiRange: location));
        pdfResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var updatedPdf = (await pdfResponse.Content.ReadFromJsonAsync<NoteDto>())!;
        updatedPdf.CfiRange.Should().Be(location);
        updatedPdf.AnchorVerified.Should().BeTrue();

        var audio = await SeedUnverifiedAsync("audio_timestamp", "10", null, NoteKinds.Note, "audiobook", "00:01:00");
        var audioResponse = await _client.PutAsJsonAsync($"/api/notes/{audio.Id}/anchor", new RepinNoteDto(
            SourceAnchorKind: "audio_timestamp",
            SourceAnchorValue: "42.5"));
        audioResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var updatedAudio = (await audioResponse.Content.ReadFromJsonAsync<NoteDto>())!;
        updatedAudio.AnchorVerified.Should().BeTrue();
        updatedAudio.SourceAnchorValue.Should().Be("42.5");
        updatedAudio.CfiRange.Should().Be("42.5");

        var tooLate = await _client.PutAsJsonAsync($"/api/notes/{audio.Id}/anchor", new RepinNoteDto(
            SourceAnchorKind: "audio_timestamp",
            SourceAnchorValue: "61"));
        tooLate.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    private async Task<NoteDto> SeedUnverifiedAsync(
        string kind,
        string value,
        string? selectedText,
        string noteKind,
        string contentType = "ebook",
        string? duration = null)
    {
        var bookResponse = await _client.PostAsJsonAsync("/api/books", new
        {
            type = contentType,
            title = $"Re-pin book {Guid.NewGuid():N}",
            author = "A Writer",
            duration,
            forceCreate = true,
        });
        bookResponse.StatusCode.Should().Be(HttpStatusCode.Created);
        var book = (await bookResponse.Content.ReadFromJsonAsync<BookDto>())!;

        var noteResponse = await _client.PostAsJsonAsync($"/api/books/{book.Id}/notes", new
        {
            content = "A thought to keep.",
            selectedText,
            kind = noteKind,
            sourceAnchorKind = kind,
            sourceAnchorValue = value,
            anchorVerified = false,
        });
        noteResponse.StatusCode.Should().Be(HttpStatusCode.Created);
        var note = (await noteResponse.Content.ReadFromJsonAsync<NoteDto>())!;
        note.AnchorVerified.Should().BeFalse();
        note.AnchorNeedsRepin.Should().BeTrue();
        return note;
    }

    private async Task<NoteModel> LoadNoteAsync(Guid id)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        return await db.Notes.AsNoTracking().SingleAsync(n => n.Id == id);
    }
}
