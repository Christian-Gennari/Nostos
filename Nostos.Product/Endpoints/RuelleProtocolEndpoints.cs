using System.Globalization;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Ruelle OS Sync Protocol v1 (<c>/ruelle/v1</c>): device pairing (sharing
/// Nostos's <see cref="CarrelPairingService"/> and <c>/pair</c> web approval
/// flow), book library + resumable file/cover downloads, Nostos Topics &amp;
/// TopicKinds sync, highlights/margin-notes sync into <see cref="NoteModel"/>,
/// and automatic two-way reading progress sync.
/// </summary>
public static class RuelleProtocolEndpoints
{
    public const string Route = "/ruelle/v1";

    public static bool MapRuelleProtocolEndpoints(
        this IEndpointRouteBuilder routes,
        string? rateLimitPolicy = null)
    {
        if (routes.ServiceProvider.GetService<RuelleSyncService>() is null)
            return false;

        var anon = routes.MapGroup(Route);
        if (!string.IsNullOrEmpty(rateLimitPolicy))
            anon.RequireRateLimiting(rateLimitPolicy);
        anon.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            return await next(context);
        });

        anon.MapPost("/pair/start", async (
            RuellePairStartRequest? request,
            CarrelPairingService pairing,
            CancellationToken ct) =>
        {
            var deviceName = request?.DeviceName?.Trim() ?? string.Empty;
            if (deviceName.Length is 0 or > CarrelDeviceModel.MaxNameLength)
            {
                return BadRequest($"device_name must be 1-{CarrelDeviceModel.MaxNameLength} characters");
            }

            var publicKey = request?.DevicePublicKey?.Trim() ?? string.Empty;
            if (publicKey.Length is 0 or > CarrelPairingModel.MaxPublicKeyLength)
            {
                return BadRequest($"device_pubkey must be 1-{CarrelPairingModel.MaxPublicKeyLength} characters");
            }

            var started = await pairing.StartAsync(deviceName, publicKey, CarrelCompanionKind.Ruelle, ct);
            if (started is null)
            {
                return Results.Json(
                    new RuelleErrorResponse("could not allocate a pairing code"),
                    statusCode: StatusCodes.Status500InternalServerError);
            }

            var expiresIso = DateTimeOffset.FromUnixTimeSeconds(started.ExpiresAt)
                .UtcDateTime
                .ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

            return Results.Ok(new RuellePairStartResponse(started.PairId, started.Code, expiresIso));
        }).AllowAnonymous();

        anon.MapGet("/pair/{pairId}", async (
            string pairId,
            CarrelPairingService pairing,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(pairId, out var id))
                return NotFound("unknown pairing");

            var status = await pairing.StatusAsync(id, ct);
            return status is null
                ? NotFound("unknown pairing")
                : Results.Ok(new RuellePairPollResponse(
                    status.Status,
                    status.Token,
                    status.ServerCertSha256));
        }).AllowAnonymous();

        var authed = routes
            .MapGroup(Route)
            .RequireAuthorization(CarrelRegistration.Policy);
        if (!string.IsNullOrEmpty(rateLimitPolicy))
            authed.RequireRateLimiting(rateLimitPolicy);
        authed.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            try
            {
                return await next(context);
            }
            catch (CarrelOwnerUnavailableException)
            {
                context.HttpContext.Response.Headers.WWWAuthenticate = "Bearer";
                return Results.Json(
                    new RuelleErrorResponse("missing or invalid token"),
                    statusCode: StatusCodes.Status401Unauthorized);
            }
        });

        authed.MapGet("/library", async (
            string? since,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var page = await sync.ListLibraryAsync(OwnerOf(http), since, ct);
            return Results.Ok(page);
        });

        authed.MapGet("/books/{bookId}/file", async (
            string bookId,
            HttpContext http,
            RuelleSyncService sync,
            IBookAssetStorage storage,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return BadRequest("invalid book id");

            if (!await sync.OwnerHasBookAsync(OwnerOf(http), id, ct))
                return NotFound("book not found");

            return await StoredAssetHttpResult.CreateBookFileAsync(
                http,
                storage,
                id,
                attachment: true,
                enableRanges: true,
                cacheControl: "no-store",
                ct);
        });

        authed.MapGet("/books/{bookId}/cover", async (
            string bookId,
            HttpContext http,
            RuelleSyncService sync,
            IBookAssetStorage storage,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return BadRequest("invalid book id");

            if (!await sync.OwnerHasBookAsync(OwnerOf(http), id, ct))
                return NotFound("book not found");

            return await StoredAssetHttpResult.CreateAsync(
                http,
                token => storage.GetBookCoverInfoAsync(id, token),
                (_, token) => storage.OpenBookCoverAsync(id, token),
                attachment: false,
                enableRanges: false,
                cacheControl: "no-store",
                ct);
        });

        authed.MapPost("/topics/sync", async (
            RuelleTopicsSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = request ?? new RuelleTopicsSyncRequest(null, null, null);
            var response = await sync.SyncTopicsAsync(OwnerOf(http), payload, ct);
            return Results.Ok(response);
        });

        authed.MapPost("/annotations/sync", async (
            RuelleAnnotationsSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = request ?? new RuelleAnnotationsSyncRequest(null, null);
            var response = await sync.SyncAnnotationsAsync(OwnerOf(http), payload, ct);
            return Results.Ok(response);
        });

        authed.MapPost("/progress/sync", async (
            RuelleProgressSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = request ?? new RuelleProgressSyncRequest(null, null);
            var response = await sync.SyncProgressAsync(OwnerOf(http), payload, ct);
            return Results.Ok(response);
        });

        return true;
    }

    private static string OwnerOf(HttpContext http) =>
        http.User.FindFirst(CarrelDeviceAuthenticationHandler.OwnerClaimType)?.Value
        ?? throw new InvalidOperationException("A device token without an owner reached a Ruelle route.");

    private static IResult NotFound(string error) =>
        Results.Json(new RuelleErrorResponse(error), statusCode: StatusCodes.Status404NotFound);

    private static IResult BadRequest(string error) =>
        Results.Json(new RuelleErrorResponse(error), statusCode: StatusCodes.Status400BadRequest);
}
