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
    /// The outcome of one read-along operation, independent of the HTTP
    /// envelope. The web routes turn failures into Problem Details and the
    /// paired-phone routes into their <c>{error}</c> body, while both return
    /// the same status and map payload the web reader already consumes.
    /// </summary>
    public sealed record BookSyncEndpointOutcome(
        int StatusCode,
        object? Payload = null,
        string? ErrorCode = null,
        string? ErrorMessage = null,
        string? ETag = null)
    {
        public bool Succeeded => ErrorCode is null;

        public static BookSyncEndpointOutcome Success(
            int statusCode,
            object? payload = null,
            string? etag = null) =>
            new(statusCode, payload, ETag: etag);

        public static BookSyncEndpointOutcome Failure(
            string code,
            int statusCode,
            string message) =>
            new(statusCode, ErrorCode: code, ErrorMessage: message);
    }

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
        readGroup.MapGet("/{textBookId:guid}/sync/{audioBookId:guid}/status", StatusEndpointAsync);
        readGroup.MapGet("/{textBookId:guid}/sync/{audioBookId:guid}/map", MapEndpointAsync);
        readGroup.MapDelete("/{textBookId:guid}/sync/{audioBookId:guid}", DeleteEndpointAsync);

        var mutateGroup = routes.MapGroup("/api/books");
        if (!string.IsNullOrWhiteSpace(policies.ExpensiveMutationRateLimitPolicy))
        {
            mutateGroup.RequireRateLimiting(policies.ExpensiveMutationRateLimitPolicy);
        }

        mutateGroup.MapPost("/{textBookId:guid}/sync/{audioBookId:guid}/prepare", PrepareEndpointAsync);

        return true;
    }

    private static async Task<IResult> StatusEndpointAsync(
        Guid textBookId,
        Guid audioBookId,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        CancellationToken ct)
    {
        var outcome = await GetStatusAsync(
            textBookId,
            audioBookId,
            library,
            books,
            syncService,
            ct);
        return outcome.Succeeded ? Results.Ok(outcome.Payload) : ToProblem(outcome);
    }

    private static async Task<IResult> PrepareEndpointAsync(
        Guid textBookId,
        Guid audioBookId,
        PrepareSyncHttpRequest? body,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        IAiAccessPolicy access,
        CancellationToken ct)
    {
        var request = new PrepareBookSyncRequest(
            PriorityAudioSeconds: body?.PriorityAudioSeconds,
            PrioritySpineIndex: body?.PrioritySpineIndex,
            Force: body?.Force ?? false);
        var outcome = await PrepareAsync(
            textBookId,
            audioBookId,
            request,
            library,
            books,
            syncService,
            access,
            ct);
        return outcome.Succeeded
            ? Results.Json(outcome.Payload, statusCode: outcome.StatusCode)
            : ToProblem(outcome);
    }

    private static async Task<IResult> MapEndpointAsync(
        Guid textBookId,
        Guid audioBookId,
        HttpContext httpContext,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        CancellationToken ct)
    {
        var outcome = await GetMapAsync(
            textBookId,
            audioBookId,
            library,
            books,
            syncService,
            ct);
        return outcome.Succeeded ? MapResponse(httpContext, outcome) : ToProblem(outcome);
    }

    private static async Task<IResult> DeleteEndpointAsync(
        Guid textBookId,
        Guid audioBookId,
        ILibraryService library,
        IBookRepository books,
        IBookSyncService syncService,
        CancellationToken ct)
    {
        var outcome = await DeletePairAsync(
            textBookId,
            audioBookId,
            library,
            books,
            syncService,
            ct);
        return outcome.Succeeded ? Results.NoContent() : ToProblem(outcome);
    }

    public static async Task<BookSyncEndpointOutcome> GetStatusAsync(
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
        return BookSyncEndpointOutcome.Success(StatusCodes.Status200OK, ToStatusPayload(status));
    }

    public static async Task<BookSyncEndpointOutcome> PrepareAsync(
        Guid textBookId,
        Guid audioBookId,
        PrepareBookSyncRequest? request,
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
            return BookSyncEndpointOutcome.Failure(
                SttErrorCodes.AccessDenied,
                StatusCodes.Status403Forbidden,
                "The host policy does not permit alignment transcription.");
        }

        try
        {
            var req = request ?? new PrepareBookSyncRequest();
            var (status, accepted) = await syncService.PrepareAsync(pair.Text!, pair.Audio!, req, ct);
            return BookSyncEndpointOutcome.Success(
                accepted ? StatusCodes.Status202Accepted : StatusCodes.Status200OK,
                ToStatusPayload(status));
        }
        catch (Exception ex)
        {
            return MapException(ex, ct);
        }
    }

    public static async Task<BookSyncEndpointOutcome> GetMapAsync(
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

        var map = await syncService.GetMapAsync(pair.Text!, pair.Audio!, ct);
        if (map is null)
        {
            return BookSyncEndpointOutcome.Failure(
                "sync_map_not_found",
                StatusCodes.Status404NotFound,
                "No sync map is available for this edition pair.");
        }

        return BookSyncEndpointOutcome.Success(
            StatusCodes.Status200OK,
            map.Document,
            etag: map.ETag);
    }

    public static async Task<BookSyncEndpointOutcome> DeletePairAsync(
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
        return BookSyncEndpointOutcome.Success(StatusCodes.Status204NoContent);
    }

    /// <summary>
    /// Writes the map response with the ETag and private cache headers the web
    /// reader relies on, answering 304 when <c>If-None-Match</c> matches.
    /// </summary>
    public static IResult MapResponse(HttpContext httpContext, BookSyncEndpointOutcome outcome)
    {
        var quotedETag = $"\"{outcome.ETag}\"";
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

        return Results.Ok(outcome.Payload);
    }

    private static IResult ToProblem(BookSyncEndpointOutcome outcome) =>
        ApiErrors.Problem(
            outcome.StatusCode,
            outcome.ErrorCode ?? "sync_error",
            outcome.ErrorMessage);

    private static async Task<(EBookModel? Text, AudioBookModel? Audio, BookSyncEndpointOutcome? Error)> LoadPairAsync(
        Guid textBookId,
        Guid audioBookId,
        ILibraryService library,
        IBookRepository books,
        CancellationToken ct)
    {
        if (textBookId == Guid.Empty || audioBookId == Guid.Empty)
        {
            return (null, null, BookSyncEndpointOutcome.Failure(
                "sync_invalid_request",
                StatusCodes.Status400BadRequest,
                "Valid text and audiobook ids are required."));
        }

        var textRead = await library.GetBookAsync(textBookId, ct);
        if (LibraryHttpMapper.MapError(textRead) is not null)
        {
            return (null, null, BookSyncEndpointOutcome.Failure(
                "alignment_book_not_found",
                StatusCodes.Status404NotFound,
                "The text edition was not found or is not accessible."));
        }

        var audioRead = await library.GetBookAsync(audioBookId, ct);
        if (LibraryHttpMapper.MapError(audioRead) is not null)
        {
            return (null, null, BookSyncEndpointOutcome.Failure(
                "alignment_book_not_found",
                StatusCodes.Status404NotFound,
                "The audiobook edition was not found or is not accessible."));
        }

        var textEntity = await books.GetByIdAsync(textBookId, ct);
        var audioEntity = await books.GetByIdAsync(audioBookId, ct);

        if (textEntity is null || audioEntity is null)
        {
            return (null, null, BookSyncEndpointOutcome.Failure(
                "alignment_book_not_found",
                StatusCodes.Status404NotFound,
                "One of the requested books was not found."));
        }

        if (textEntity is not EBookModel text)
        {
            return (null, null, BookSyncEndpointOutcome.Failure(
                "alignment_target_not_epub",
                StatusCodes.Status422UnprocessableEntity,
                "The text edition must be an ebook."));
        }

        if (audioEntity is not AudioBookModel audio)
        {
            return (null, null, BookSyncEndpointOutcome.Failure(
                "alignment_source_not_audio",
                StatusCodes.Status422UnprocessableEntity,
                "The companion edition must be an audiobook."));
        }

        if (text.WorkId == Guid.Empty || text.WorkId != audio.WorkId)
        {
            return (null, null, BookSyncEndpointOutcome.Failure(
                "alignment_work_mismatch",
                StatusCodes.Status422UnprocessableEntity,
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

    private static BookSyncEndpointOutcome MapException(Exception ex, CancellationToken ct) =>
        ex switch
        {
            AlignmentException a => BookSyncEndpointOutcome.Failure(a.Code, a.StatusCode, a.Message),
            AiUsageException u => BookSyncEndpointOutcome.Failure(u.Code, u.StatusCode, u.Message),
            OperationCanceledException when ct.IsCancellationRequested => throw ex,
            _ => BookSyncEndpointOutcome.Failure(
                "sync_internal_error",
                StatusCodes.Status500InternalServerError,
                "Sync map preparation failed unexpectedly."),
        };
}
