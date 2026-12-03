using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Net.Http.Headers;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Library;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Composition;
using Nostos.Product.Http;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Endpoints;

public static class BookSyncEndpoints
{
    public sealed record PrepareSyncHttpRequest(
        double? PriorityAudioSeconds = null,
        int? PrioritySpineIndex = null,
        bool Force = false);

    /// <summary>
    /// Maps the dense read-along sync routes only when the host registered
    /// <see cref="IBookSyncAvailability"/>; returns whether routes were mapped.
    /// </summary>
    public static bool MapBookSyncEndpoints(
        this IEndpointRouteBuilder routes,
        NostosProductEndpointPolicies? policies = null)
    {
        if (routes.ServiceProvider.GetService<IBookSyncAvailability>() is null)
            return false;

        policies ??= NostosProductEndpointPolicies.None;

        var readGroup = routes.MapGroup("/api/books");
        readGroup.MapGet("/{textBookId:guid}/sync/{audioBookId:guid}/status", GetStatusAsync);
        readGroup.MapGet("/{textBookId:guid}/sync/{audioBookId:guid}/map", GetMapAsync);
        readGroup.MapDelete("/{textBookId:guid}/sync/{audioBookId:guid}", DeleteAsync);

        var mutateGroup = routes.MapGroup("/api/books");
        if (!string.IsNullOrWhiteSpace(policies.ExpensiveMutationRateLimitPolicy))
        {
            mutateGroup.RequireRateLimiting(policies.ExpensiveMutationRateLimitPolicy);
        }

        mutateGroup.MapPost("/{textBookId:guid}/sync/{audioBookId:guid}/prepare", PrepareAsync);

        return true;
    }

    private static async Task<IResult> GetStatusAsync(
        Guid textBookId,
        Guid audioBookId,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        CancellationToken ct)
    {
        var pair = await LoadPairAsync(textBookId, audioBookId, library, books, ct);
        if (pair.Error is not null)
            return pair.Error;

        var status = await syncService.GetStatusAsync(pair.Text!, pair.Audio!, ct);
        return Results.Ok(ToStatusPayload(status));
    }

    private static async Task<IResult> PrepareAsync(
        Guid textBookId,
        Guid audioBookId,
        PrepareSyncHttpRequest? body,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        IAiAccessPolicy access,
        CancellationToken ct)
    {
        var pair = await LoadPairAsync(textBookId, audioBookId, library, books, ct);
        if (pair.Error is not null)
            return pair.Error;

        if (!await access.IsAllowedAsync(ct))
        {
            return ApiErrors.Problem(
                StatusCodes.Status403Forbidden,
                SttErrorCodes.AccessDenied,
                "The host policy does not permit alignment transcription.");
        }

        try
        {
            var req = new PrepareBookSyncRequest(
                PriorityAudioSeconds: body?.PriorityAudioSeconds,
                PrioritySpineIndex: body?.PrioritySpineIndex,
                Force: body?.Force ?? false);

            var (status, accepted) = await syncService.PrepareAsync(pair.Text!, pair.Audio!, req, ct);
            var payload = ToStatusPayload(status);
            return accepted
                ? Results.Json(payload, statusCode: StatusCodes.Status202Accepted)
                : Results.Ok(payload);
        }
        catch (Exception ex)
        {
            return MapException(ex, ct);
        }
    }

    private static async Task<IResult> GetMapAsync(
        Guid textBookId,
        Guid audioBookId,
        HttpContext httpContext,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        CancellationToken ct)
    {
        var pair = await LoadPairAsync(textBookId, audioBookId, library, books, ct);
        if (pair.Error is not null)
            return pair.Error;

        var map = await syncService.GetMapAsync(pair.Text!, pair.Audio!, ct);
        if (map is null)
        {
            return ApiErrors.Problem(
                StatusCodes.Status404NotFound,
                "sync_map_not_found",
                "No sync map is available for this edition pair.");
        }

        var quotedETag = $"\"{map.ETag}\"";
        httpContext.Response.Headers.ETag = quotedETag;
        httpContext.Response.Headers.CacheControl = "private, no-cache";

        if (httpContext.Request.Headers.TryGetValue(HeaderNames.IfNoneMatch, out var ifNoneMatch))
        {
            foreach (var candidate in ifNoneMatch)
            {
                if (string.IsNullOrWhiteSpace(candidate)) continue;
                var trimmed = candidate.Trim();
                if (trimmed == "*" ||
                    string.Equals(trimmed, quotedETag, StringComparison.Ordinal) ||
                    string.Equals(trimmed, $"W/{quotedETag}", StringComparison.Ordinal))
                {
                    return Results.StatusCode(StatusCodes.Status304NotModified);
                }
            }
        }

        return Results.Ok(map.Document);
    }

    private static async Task<IResult> DeleteAsync(
        Guid textBookId,
        Guid audioBookId,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        CancellationToken ct)
    {
        var pair = await LoadPairAsync(textBookId, audioBookId, library, books, ct);
        if (pair.Error is not null)
            return pair.Error;

        await syncService.DeleteAsync(textBookId, audioBookId, ct);
        return Results.NoContent();
    }

    private static async Task<(EBookModel? Text, AudioBookModel? Audio, IResult? Error)> LoadPairAsync(
        Guid textBookId,
        Guid audioBookId,
        ILibraryService library,
        IBookRepository books,
        CancellationToken ct)
    {
        if (textBookId == Guid.Empty || audioBookId == Guid.Empty)
        {
            return (null, null, ApiErrors.Problem(
                StatusCodes.Status400BadRequest,
                "sync_invalid_request",
                "Valid text and audiobook ids are required."));
        }

        var textRead = await library.GetBookAsync(textBookId, ct);
        if (LibraryHttpMapper.MapError(textRead) is not null)
        {
            return (null, null, ApiErrors.Problem(
                StatusCodes.Status404NotFound,
                "alignment_book_not_found",
                "The text edition was not found or is not accessible."));
        }

        var audioRead = await library.GetBookAsync(audioBookId, ct);
        if (LibraryHttpMapper.MapError(audioRead) is not null)
        {
            return (null, null, ApiErrors.Problem(
                StatusCodes.Status404NotFound,
                "alignment_book_not_found",
                "The audiobook edition was not found or is not accessible."));
        }

        var textEntity = await books.GetByIdAsync(textBookId, ct);
        var audioEntity = await books.GetByIdAsync(audioBookId, ct);

        if (textEntity is null || audioEntity is null)
        {
            return (null, null, ApiErrors.Problem(
                StatusCodes.Status404NotFound,
                "alignment_book_not_found",
                "One of the requested books was not found."));
        }

        if (textEntity is not EBookModel text)
        {
            return (null, null, ApiErrors.Problem(
                StatusCodes.Status422UnprocessableEntity,
                "alignment_target_not_epub",
                "The text edition must be an ebook."));
        }

        if (audioEntity is not AudioBookModel audio)
        {
            return (null, null, ApiErrors.Problem(
                StatusCodes.Status422UnprocessableEntity,
                "alignment_source_not_audio",
                "The companion edition must be an audiobook."));
        }

        if (text.WorkId == Guid.Empty || text.WorkId != audio.WorkId)
        {
            return (null, null, ApiErrors.Problem(
                StatusCodes.Status422UnprocessableEntity,
                "alignment_work_mismatch",
                "The editions must belong to the same work."));
        }

        return (text, audio, null);
    }

    private static object ToStatusPayload(BookSyncStatusResult status) => new
    {
        status = status.Status,
        stale = status.Stale,
        sttAvailable = status.SttAvailable,
        completedChunks = status.CompletedChunks,
        totalChunks = status.TotalChunks,
        cueCount = status.CueCount,
        coverageRatio = status.CoverageRatio,
        etag = status.ETag,
        errorCode = status.ErrorCode,
        errorMessage = status.ErrorMessage,
        updatedAtUtc = status.UpdatedAtUtc,
        completedAtUtc = status.CompletedAtUtc,
    };

    private static IResult MapException(Exception ex, CancellationToken ct) =>
        ex switch
        {
            AlignmentException a => ApiErrors.Problem(a.StatusCode, a.Code, a.Message),
            AiUsageException u => ApiErrors.Problem(u.StatusCode, u.Code, u.Message),
            OperationCanceledException when ct.IsCancellationRequested => throw ex,
            _ => ApiErrors.Problem(
                StatusCodes.Status500InternalServerError,
                "sync_internal_error",
                "Sync map preparation failed unexpectedly."),
        };
}
