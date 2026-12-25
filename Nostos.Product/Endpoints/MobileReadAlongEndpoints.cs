using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Mobile;
using Nostos.Product.Alignment;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1/books/{textId}/sync/{audioId}</c> read-along routes.
/// They share the web <see cref="BookSyncEndpoints"/> operations and keep the
/// web status and map payloads unchanged, because the phone follows the web
/// reader's alignment code. Every operation runs inside
/// <see cref="IMobileOwnerScopeRunner"/> and the prepare route carries the same
/// expensive-mutation rate limit as the web route.
/// </summary>
internal static class MobileReadAlongEndpoints
{
    internal static void MapMobileReadAlongRoutes(
        this RouteGroupBuilder group,
        string? expensiveMutationRateLimitPolicy = null)
    {
        group.MapGet("/books/{textBookId}/sync/{audioBookId}/status", async (
            string textBookId,
            string audioBookId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!TryParsePair(textBookId, audioBookId, out var textId, out var audioId))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await BookSyncEndpoints.GetStatusAsync(
                    textId,
                    audioId,
                    sp.GetRequiredService<ILibraryService>(),
                    sp.GetRequiredService<IBookRepository>(),
                    sp.GetRequiredService<IBookSyncService>(),
                    token);
                return outcome.Succeeded
                    ? Results.Ok(outcome.Payload)
                    : MobileWriteResults.Error(outcome.StatusCode, ErrorMessage(outcome));
            }, ct);
        });

        var prepare = group.MapPost("/books/{textBookId}/sync/{audioBookId}/prepare", async (
            string textBookId,
            string audioBookId,
            MobileReadAlongPrepareRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!TryParsePair(textBookId, audioBookId, out var textId, out var audioId))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await BookSyncEndpoints.PrepareAsync(
                    textId,
                    audioId,
                    new PrepareBookSyncRequest(
                        PriorityAudioSeconds: request?.PriorityAudioSeconds,
                        PrioritySpineIndex: request?.PrioritySpineIndex,
                        Force: request?.Force ?? false),
                    sp.GetRequiredService<ILibraryService>(),
                    sp.GetRequiredService<IBookRepository>(),
                    sp.GetRequiredService<IBookSyncService>(),
                    sp.GetRequiredService<IAiAccessPolicy>(),
                    token);
                return outcome.Succeeded
                    ? Results.Json(outcome.Payload, statusCode: outcome.StatusCode)
                    : MobileWriteResults.Error(outcome.StatusCode, ErrorMessage(outcome));
            }, ct);
        });
        if (!string.IsNullOrWhiteSpace(expensiveMutationRateLimitPolicy))
            prepare.RequireRateLimiting(expensiveMutationRateLimitPolicy);

        group.MapGet("/books/{textBookId}/sync/{audioBookId}/map", async (
            string textBookId,
            string audioBookId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!TryParsePair(textBookId, audioBookId, out var textId, out var audioId))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await BookSyncEndpoints.GetMapAsync(
                    textId,
                    audioId,
                    sp.GetRequiredService<ILibraryService>(),
                    sp.GetRequiredService<IBookRepository>(),
                    sp.GetRequiredService<IBookSyncService>(),
                    token);
                return outcome.Succeeded
                    ? BookSyncEndpoints.MapResponse(http, outcome)
                    : MobileWriteResults.Error(outcome.StatusCode, ErrorMessage(outcome));
            }, ct);
        });

        group.MapDelete("/books/{textBookId}/sync/{audioBookId}", async (
            string textBookId,
            string audioBookId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!TryParsePair(textBookId, audioBookId, out var textId, out var audioId))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await BookSyncEndpoints.DeletePairAsync(
                    textId,
                    audioId,
                    sp.GetRequiredService<ILibraryService>(),
                    sp.GetRequiredService<IBookRepository>(),
                    sp.GetRequiredService<IBookSyncService>(),
                    token);
                return outcome.Succeeded
                    ? Results.NoContent()
                    : MobileWriteResults.Error(outcome.StatusCode, ErrorMessage(outcome));
            }, ct);
        });
    }

    private static bool TryParsePair(
        string textBookId,
        string audioBookId,
        out Guid textId,
        out Guid audioId)
    {
        audioId = Guid.Empty;
        if (!Guid.TryParse(textBookId, out textId))
            return false;
        return Guid.TryParse(audioBookId, out audioId);
    }

    private static string ErrorMessage(BookSyncEndpoints.BookSyncEndpointOutcome outcome) =>
        outcome.ErrorMessage ?? outcome.ErrorCode ?? "read-along request failed";
}
