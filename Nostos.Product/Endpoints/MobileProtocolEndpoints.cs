using System.Reflection;
using System.Text.Json.Serialization;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Paired phone sync protocol v1 (<c>/mobile/v1</c>): anonymous runtime
/// capabilities and pairing, then authenticated library, collections, topic,
/// annotation, progress, book file and cover routes.
/// </summary>
public static class MobileProtocolEndpoints
{
    public const string Route = "/mobile/v1";

    public const string ProtocolVersion = "1";

    private static readonly string[] Features =
    [
        "pairing",
        "topics",
        "annotations",
        "progress",
        "files",
        "thumbnails",
        "library",
        "collections",
    ];

    public static bool MapMobileProtocolEndpoints(
        this IEndpointRouteBuilder routes,
        string? rateLimitPolicy = null)
    {
        if (routes.ServiceProvider.GetService<RuelleSyncService>() is null
            || routes.ServiceProvider.GetService<MobileLibraryService>() is null)
            return false;

        var anon = routes.MapGroup(Route);
        if (!string.IsNullOrEmpty(rateLimitPolicy))
            anon.RequireRateLimiting(rateLimitPolicy);
        anon.AddNoStoreFilter();

        anon.MapGet("/capabilities", () =>
            Results.Ok(new MobileCapabilitiesResponse(
                ProtocolVersion,
                ResolveServerVersion(),
                Features))).AllowAnonymous();

        anon.MapPairingRoutes(CarrelCompanionKind.Mobile, rejectColonInPublicKey: true);

        var authed = routes
            .MapGroup(Route)
            .RequireAuthorization(CarrelRegistration.Policy);
        if (!string.IsNullOrEmpty(rateLimitPolicy))
            authed.RequireRateLimiting(rateLimitPolicy);
        authed.AddNoStoreOwnerUnavailableFilter();
        authed.AddTokenScopeFilter(
            mobileOnly: true,
            CompanionProtocolEndpoints.RuelleForbidden);

        MapLibraryRoutes(authed);
        authed.MapBookFileRoute();
        authed.MapBookCoverRoute(withThumbnailWidth: true);
        authed.MapSyncRoutes();

        return true;
    }

    /// <summary>
    /// Maps the paired-phone library snapshot routes. A phone reads all pages of
    /// <c>GET /mobile/v1/library</c> in order and removes books that are missing
    /// from its local copy only if the first page and the last page reported the
    /// same <c>revision</c>. A book added or changed between two pages moves the
    /// revision, so the phone keeps the books it already had.
    /// </summary>
    private static void MapLibraryRoutes(RouteGroupBuilder group)
    {
        group.MapGet("/library/revision", async (
            HttpContext http,
            MobileLibraryService library,
            CancellationToken ct) =>
        {
            var response = await library.GetRevisionResponseAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            return Results.Ok(response);
        });

        group.MapGet("/library", async (
            string? after,
            int? limit,
            HttpContext http,
            MobileLibraryService library,
            CancellationToken ct) =>
        {
            var pageLimit = limit ?? MobileLibraryService.DefaultLimit;
            if (pageLimit is < 1 or > MobileLibraryService.MaxLimit)
            {
                return CompanionProtocolEndpoints.BadRequest(
                    $"limit must be 1-{MobileLibraryService.MaxLimit}");
            }

            Guid? afterId = null;
            if (!string.IsNullOrWhiteSpace(after))
            {
                if (!Guid.TryParse(after, out var parsed))
                    return CompanionProtocolEndpoints.BadRequest("invalid after");
                afterId = parsed;
            }

            var page = await library.ListLibraryAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                afterId,
                pageLimit,
                ct);
            return Results.Ok(page);
        });

        group.MapGet("/collections", async (
            HttpContext http,
            MobileLibraryService library,
            CancellationToken ct) =>
        {
            var response = await library.ListCollectionsAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            return Results.Ok(response);
        });
    }

    private static string ResolveServerVersion() =>
        typeof(MobileProtocolEndpoints).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?
            .InformationalVersion?.Split('+')[0]
        ?? "1.0.0";
}

/// <summary>The only anonymous answer of <c>/mobile/v1</c>.</summary>
public sealed record MobileCapabilitiesResponse(
    [property: JsonPropertyName("protocol")] string Protocol,
    [property: JsonPropertyName("server_version")] string ServerVersion,
    [property: JsonPropertyName("features")] IReadOnlyList<string> Features);
