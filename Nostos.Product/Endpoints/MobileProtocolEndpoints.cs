using System.Reflection;
using System.Text.Json.Serialization;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Paired phone sync protocol v1 (<c>/mobile/v1</c>): anonymous runtime
/// capabilities and pairing, then authenticated topic, annotation, progress,
/// book file and cover routes. The library route comes later.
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
    ];

    public static bool MapMobileProtocolEndpoints(
        this IEndpointRouteBuilder routes,
        string? rateLimitPolicy = null)
    {
        if (routes.ServiceProvider.GetService<RuelleSyncService>() is null)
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

        authed.MapBookFileRoute();
        authed.MapBookCoverRoute(withThumbnailWidth: true);
        authed.MapSyncRoutes();

        return true;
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
