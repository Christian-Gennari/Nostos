using System.Globalization;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Routes shared by paired-device protocols that speak the Ruelle wire shapes
/// (<c>/ruelle/v1</c> and <c>/mobile/v1</c>): pairing, sync, stored files and
/// covers, plus the device-token scope filter.
/// </summary>
internal static class CompanionProtocolEndpoints
{
    internal static void AddNoStoreFilter(this RouteGroupBuilder group)
    {
        group.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            return await next(context);
        });
    }

    internal static void AddNoStoreOwnerUnavailableFilter(this RouteGroupBuilder group)
    {
        group.AddEndpointFilter(async (context, next) =>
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
    }

    /// <summary>
    /// Allows only tokens whose stored companion kind is <c>mobile</c> when
    /// <paramref name="mobileOnly"/> is true, or only non-mobile tokens when
    /// it is false. Old unprefixed devices resolve as Carrel or Ruelle, so
    /// they keep the access they had.
    /// </summary>
    internal static void AddTokenScopeFilter(
        this RouteGroupBuilder group,
        bool mobileOnly,
        Func<IResult> forbidden)
    {
        group.AddEndpointFilter(async (context, next) =>
        {
            var companion = context.HttpContext.User
                .FindFirst(CarrelDeviceAuthenticationHandler.CompanionClaimType)?.Value;
            var isMobile = string.Equals(companion, CarrelCompanionKind.Mobile, StringComparison.Ordinal);
            if (isMobile != mobileOnly)
                return forbidden();
            return await next(context);
        });
    }

    internal static void MapPairingRoutes(
        this RouteGroupBuilder anonymousGroup,
        string companion,
        bool rejectColonInPublicKey)
    {
        anonymousGroup.MapPost("/pair/start", async (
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

            if (rejectColonInPublicKey && publicKey.Contains(':', StringComparison.Ordinal))
                return BadRequest("device_pubkey must not contain ':'");

            var started = await pairing.StartAsync(deviceName, publicKey, companion, ct);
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

        anonymousGroup.MapGet("/pair/{pairId}", async (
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
    }

    internal static void MapBookFileRoute(this RouteGroupBuilder group)
    {
        group.MapGet("/books/{bookId}/file", async (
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
    }

    internal static void MapBookCoverRoute(this RouteGroupBuilder group, bool withThumbnailWidth)
    {
        if (!withThumbnailWidth)
        {
            group.MapGet("/books/{bookId}/cover", async (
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
            return;
        }

        group.MapGet("/books/{bookId}/cover", async (
            string bookId,
            int? width,
            HttpContext http,
            RuelleSyncService sync,
            IBookAssetStorage storage,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return BadRequest("invalid book id");

            if (!await sync.OwnerHasBookAsync(OwnerOf(http), id, ct))
                return NotFound("book not found");

            if (width is null)
            {
                return await StoredAssetHttpResult.CreateAsync(
                    http,
                    token => storage.GetBookCoverInfoAsync(id, token),
                    (_, token) => storage.OpenBookCoverAsync(id, token),
                    attachment: false,
                    enableRanges: false,
                    cacheControl: "no-store",
                    ct);
            }

            var safeWidth = width.Value;
            return await StoredAssetHttpResult.CreateAsync(
                http,
                token => storage.GetBookCoverThumbnailInfoAsync(id, safeWidth, token),
                (_, token) => storage.OpenBookCoverThumbnailAsync(id, safeWidth, token),
                attachment: false,
                enableRanges: false,
                cacheControl: "no-store",
                ct);
        });
    }

    internal static void MapSyncRoutes(this RouteGroupBuilder group)
    {
        group.MapPost("/topics/sync", async (
            RuelleTopicsSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = request ?? new RuelleTopicsSyncRequest(null, null, null);
            var response = await sync.SyncTopicsAsync(OwnerOf(http), payload, ct);
            return Results.Ok(response);
        });

        group.MapPost("/annotations/sync", async (
            RuelleAnnotationsSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = request ?? new RuelleAnnotationsSyncRequest(null, null);
            var response = await sync.SyncAnnotationsAsync(OwnerOf(http), payload, ct);
            return Results.Ok(response);
        });

        group.MapPost("/progress/sync", async (
            RuelleProgressSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = request ?? new RuelleProgressSyncRequest(null, null);
            var response = await sync.SyncProgressAsync(OwnerOf(http), payload, ct);
            return Results.Ok(response);
        });
    }

    internal static string OwnerOf(HttpContext http) =>
        http.User.FindFirst(CarrelDeviceAuthenticationHandler.OwnerClaimType)?.Value
        ?? throw new InvalidOperationException("A device token without an owner reached a companion route.");

    internal static IResult RuelleForbidden() =>
        Results.Json(new RuelleErrorResponse("forbidden"), statusCode: StatusCodes.Status403Forbidden);

    internal static IResult BadRequest(string error) =>
        Results.Json(new RuelleErrorResponse(error), statusCode: StatusCodes.Status400BadRequest);

    internal static IResult NotFound(string error) =>
        Results.Json(new RuelleErrorResponse(error), statusCode: StatusCodes.Status404NotFound);
}
