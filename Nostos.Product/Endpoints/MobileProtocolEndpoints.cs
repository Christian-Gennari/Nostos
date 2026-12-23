using System.Reflection;
using System.Text.Json.Serialization;
using Microsoft.Net.Http.Headers;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Paired phone sync protocol v1 (<c>/mobile/v1</c>): anonymous runtime
/// capabilities and pairing, then authenticated account id, library,
/// collections, topic, annotation, progress, book file and cover routes.
/// </summary>
public static class MobileProtocolEndpoints
{
    public const string Route = "/mobile/v1";

    public const string ProtocolVersion = "1";

    public const string RevisionHeaderName = "X-Nostos-Revision";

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
        "account",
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

        // GET /mobile/v1/account: an opaque id that stays the same for one
        // owner across pairings, so a phone never mixes unsent notes from two
        // accounts. It is derived from the owner key and never returns it.
        authed.MapGet("/account", (HttpContext http) =>
            Results.Ok(new MobileAccountResponse(
                MobileAccountId.ForOwner(CompanionProtocolEndpoints.OwnerOf(http)))));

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
    /// revision, so the phone keeps the books it already had. Library pages and
    /// <c>GET /mobile/v1/collections</c> carry a strong <c>ETag</c> over their
    /// content only, never over the revision, and a matching
    /// <c>If-None-Match</c> answers 304 without a body. Both 200 and 304 carry
    /// <c>X-Nostos-Revision</c> with the current revision and keep
    /// <c>Cache-Control: no-store</c>; the client handles the tags itself.
    /// Each library book carries an optional <c>added_at</c> (ISO 8601 UTC)
    /// from the book's <c>CreatedAt</c>, so a phone can sort by when the book
    /// was added; it is part of the page content and its ETag.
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
            return SnapshotResponse(
                http,
                page,
                page.Revision,
                MobileLibraryEtag.ForLibraryPage(page));
        });

        group.MapGet("/collections", async (
            HttpContext http,
            MobileLibraryService library,
            CancellationToken ct) =>
        {
            var response = await library.ListCollectionsAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            return SnapshotResponse(
                http,
                response,
                response.Revision,
                MobileLibraryEtag.ForCollections(response));
        });
    }

    private static IResult SnapshotResponse<T>(
        HttpContext http,
        T body,
        string revision,
        EntityTagHeaderValue entityTag)
    {
        http.Response.Headers.ETag = entityTag.ToString();
        http.Response.Headers[RevisionHeaderName] = revision;
        return MatchesIfNoneMatch(http.Request, entityTag)
            ? Results.StatusCode(StatusCodes.Status304NotModified)
            : Results.Json(body);
    }

    private static bool MatchesIfNoneMatch(
        HttpRequest request,
        EntityTagHeaderValue entityTag)
    {
        var candidates = request.GetTypedHeaders().IfNoneMatch;
        if (candidates is null || candidates.Count == 0)
            return false;

        foreach (var candidate in candidates)
        {
            if (candidate.Equals(EntityTagHeaderValue.Any)
                || candidate.Compare(entityTag, useStrongComparison: false))
            {
                return true;
            }
        }

        return false;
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

/// <summary>The opaque account id of the token's owner.</summary>
public sealed record MobileAccountResponse(
    [property: JsonPropertyName("account")] string Account);
