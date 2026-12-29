using System.Globalization;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Writings;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1/writings</c> routes for the Writing Studio. Every
/// repository and tree check is resolved inside
/// <see cref="IMobileOwnerScopeRunner"/> for the device token's owner, and the
/// shared <see cref="WritingOperations"/> rules keep the web optimistic
/// concurrency and folder-cycle checks in one place. A stale save answers 409
/// with the current writing in <c>{error, writing}</c>.
/// </summary>
internal static class MobileWritingsEndpoints
{
    internal static void MapMobileWritingsRoutes(this RouteGroupBuilder group)
    {
        group.MapGet("/writings", async (
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                var items = await repo.GetListAsync(token);
                return Results.Ok(new MobileWritingsResponse(
                    items.Select(item => ToMobileWritingDto(item)).ToList()));
            }, ct);
        });

        group.MapGet("/writings/{writingId}", async (
            string writingId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(writingId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                var item = await repo.GetByIdAsync(id, token);
                return item is null
                    ? CompanionProtocolEndpoints.NotFound("writing not found")
                    : Results.Ok(ToMobileWritingContentDto(item));
            }, ct);
        });

        group.MapPost("/writings", async (
            MobileWritingCreateRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");
            if (request.Id == Guid.Empty)
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                if (string.IsNullOrWhiteSpace(request.Name))
                    return CompanionProtocolEndpoints.BadRequest("name is required");

                var repo = sp.GetRequiredService<IWritingRepository>();
                var outcome = await WritingOperations.CreateAsync(
                    repo,
                    request.Id,
                    request.Name,
                    request.Type,
                    request.ParentId,
                    token);
                return outcome.Status switch
                {
                    WritingCreateStatus.Created => Results.Created(
                        $"{MobileProtocolEndpoints.Route}/writings/{outcome.Writing!.Id:D}",
                        ToMobileWritingDto(outcome.Writing)),
                    WritingCreateStatus.AlreadyExists => Results.Ok(
                        ToMobileWritingDto(outcome.Writing!)),
                    _ => CompanionProtocolEndpoints.BadRequest(
                        outcome.ErrorMessage ?? "invalid writing"),
                };
            }, ct);
        });

        group.MapPut("/writings/{writingId}", async (
            string writingId,
            MobileWritingUpdateRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(writingId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            if (!TryParseBaseUpdatedAt(request.BaseUpdatedAt, out var baseUpdatedAt, out var dateError))
                return dateError!;

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                var outcome = await WritingOperations.UpdateAsync(
                    repo,
                    id,
                    changeName: request.Name is not null,
                    name: request.Name,
                    changeContent: request.Content is not null,
                    content: request.Content,
                    baseUpdatedAt: baseUpdatedAt,
                    ct: token);
                return outcome.Status switch
                {
                    WritingUpdateStatus.NotFound => CompanionProtocolEndpoints.NotFound("writing not found"),
                    WritingUpdateStatus.Conflict => Results.Json(
                        new MobileWritingConflictResponse(
                            "Writing was changed on another device.",
                            ToMobileWritingContentDto(outcome.Writing!)),
                        statusCode: StatusCodes.Status409Conflict),
                    _ => Results.Ok(ToMobileWritingContentDto(outcome.Writing!)),
                };
            }, ct);
        });

        group.MapPut("/writings/{writingId}/move", async (
            string writingId,
            MobileWritingMoveRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(writingId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                var tree = sp.GetRequiredService<WritingTreeService>();
                var outcome = await WritingOperations.MoveAsync(
                    repo,
                    tree,
                    id,
                    request.ParentId,
                    token);
                return outcome.Status switch
                {
                    WritingMoveStatus.Moved => Results.Ok(
                        ToMobileWritingDto(outcome.Writing!)),
                    WritingMoveStatus.NotFound => CompanionProtocolEndpoints.NotFound("writing not found"),
                    WritingMoveStatus.UnknownParent =>
                        CompanionProtocolEndpoints.NotFound("parent folder not found"),
                    _ => CompanionProtocolEndpoints.BadRequest(
                        outcome.ErrorMessage ?? "invalid move"),
                };
            }, ct);
        });

        group.MapDelete("/writings/{writingId}", async (
            string writingId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(writingId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                await WritingOperations.DeleteAsync(repo, id, token);
                // A writing that is already gone still answers 204 (the
                // phone retries deletes).
                return Results.NoContent();
            }, ct);
        });

        group.MapGet("/writings/{writingId}/notes", async (
            string writingId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(writingId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                var notes = await repo.GetKeptNotesAsync(id, token);
                return notes is null
                    ? CompanionProtocolEndpoints.NotFound("writing not found")
                    : Results.Ok(notes
                        .Select(note => ToMobileWritingNoteDto(note.ToDto()))
                        .ToList());
            }, ct);
        });

        group.MapPost("/writings/{writingId}/notes", async (
            string writingId,
            MobileAddWritingNoteRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(writingId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");
            if (request?.NoteId is not { } noteId || noteId == Guid.Empty)
                return CompanionProtocolEndpoints.BadRequest("note_id is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                var result = await repo.AddKeptNoteAsync(id, noteId, token);
                return result.Status switch
                {
                    AddKeptNoteStatus.WritingNotFound =>
                        CompanionProtocolEndpoints.NotFound("writing not found"),
                    AddKeptNoteStatus.NoteNotFound =>
                        CompanionProtocolEndpoints.NotFound("note not found"),
                    AddKeptNoteStatus.WritingIsFolder =>
                        CompanionProtocolEndpoints.BadRequest("Cannot keep notes on a folder."),
                    AddKeptNoteStatus.AlreadyExists => Results.Ok(
                        ToMobileWritingNoteDto(result.WritingNote!.ToDto())),
                    AddKeptNoteStatus.Success => Results.Created(
                        $"{MobileProtocolEndpoints.Route}/writings/{id:D}/notes/{noteId:D}",
                        ToMobileWritingNoteDto(result.WritingNote!.ToDto())),
                    _ => MobileWriteResults.Error(
                        StatusCodes.Status500InternalServerError,
                        "note could not be kept"),
                };
            }, ct);
        });

        group.MapDelete("/writings/{writingId}/notes/{noteId}", async (
            string writingId,
            string noteId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(writingId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid writing id");
            if (!Guid.TryParse(noteId, out var parsedNoteId))
                return CompanionProtocolEndpoints.BadRequest("invalid note id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<IWritingRepository>();
                var writingExists = await repo.RemoveKeptNoteAsync(id, parsedNoteId, token);
                return writingExists
                    ? Results.NoContent()
                    : CompanionProtocolEndpoints.NotFound("writing not found");
            }, ct);
        });
    }

    private static bool TryParseBaseUpdatedAt(
        string? raw,
        out DateTime? parsed,
        out IResult? error)
    {
        parsed = null;
        error = null;
        if (raw is null)
            return true;

        if (string.IsNullOrWhiteSpace(raw)
            || !DateTimeOffset.TryParse(
                raw,
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                out var value))
        {
            error = CompanionProtocolEndpoints.BadRequest(
                "base_updated_at must be an ISO-8601 UTC timestamp");
            return false;
        }

        parsed = value.UtcDateTime;
        return true;
    }

    private static MobileWritingDto ToMobileWritingDto(WritingDto writing) =>
        new(
            writing.Id.ToString("D"),
            writing.Name,
            writing.Type,
            writing.ParentId?.ToString("D"),
            FormatTimestamp(writing.UpdatedAt));

    private static MobileWritingDto ToMobileWritingDto(WritingModel model) =>
        ToMobileWritingDto(model.ToDto());

    private static MobileWritingContentDto ToMobileWritingContentDto(WritingModel model) =>
        new(
            model.Id.ToString("D"),
            model.Name,
            model.Type.ToString(),
            model.ParentId?.ToString("D"),
            model.Content ?? string.Empty,
            FormatTimestamp(model.UpdatedAt));

    private static MobileWritingNoteDto ToMobileWritingNoteDto(WritingSourceDto note) =>
        new(
            note.Id.ToString("D"),
            note.BookId.ToString("D"),
            note.BookTitle,
            note.Content,
            note.SelectedText,
            note.CfiRange,
            FormatTimestamp(note.CreatedAt),
            FormatTimestamp(note.AddedAt),
            note.SourceAnchorKind,
            note.SourceAnchorValue,
            note.AnchorVerified,
            note.Kind,
            note.PassageTitle,
            note.PassageEnd,
            note.PassageWordCount,
            note.BookAuthor,
            note.AnchorNeedsRepin);

    private static string FormatTimestamp(DateTime value) =>
        UtcDateTime.Normalize(value).ToString("O", CultureInfo.InvariantCulture);
}
