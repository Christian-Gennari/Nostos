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
        anon.AddNoStoreFilter();

        anon.MapPairingRoutes(CarrelCompanionKind.Ruelle, rejectColonInPublicKey: false);

        var authed = routes
            .MapGroup(Route)
            .RequireAuthorization(CarrelRegistration.Policy);
        if (!string.IsNullOrEmpty(rateLimitPolicy))
            authed.RequireRateLimiting(rateLimitPolicy);
        authed.AddNoStoreOwnerUnavailableFilter();
        authed.AddTokenScopeFilter(
            mobileOnly: false,
            CompanionProtocolEndpoints.RuelleForbidden);

        authed.MapGet("/library", async (
            string? since,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var page = await sync.ListLibraryAsync(CompanionProtocolEndpoints.OwnerOf(http), since, ct);
            return Results.Ok(page);
        });

        authed.MapBookFileRoute();
        authed.MapBookCoverRoute(withThumbnailWidth: false);
        authed.MapSyncRoutes();

        return true;
    }
}
