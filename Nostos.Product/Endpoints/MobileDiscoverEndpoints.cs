using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Providers;
using Nostos.Backend.Providers.Acquisition;
using Nostos.Backend.Providers.Contracts;
using Nostos.Backend.Providers.Discovery;
using Nostos.Backend.Serialization;
using Nostos.Backend.Services.Discover;
using Nostos.Backend.Services.Mobile;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1/discover</c> routes. The discover engine, preferences,
/// dismiss and reset rules are the web <see cref="DiscoverEndpoints"/> rules;
/// responses use snake_case field names and cover URLs redirected through the
/// mobile cover surfaces. Every route runs inside
/// <see cref="IMobileOwnerScopeRunner"/> so a host may bind its services per
/// owner.
/// </summary>
internal static class MobileDiscoverEndpoints
{
    private static readonly JsonSerializerOptions SnakeCaseJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new UtcDateTimeJsonConverter() },
    };

    internal static void MapMobileDiscoverRoutes(this RouteGroupBuilder group)
    {
        group.MapGet("/discover", async (
            string? mood,
            int? seed,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var discover = sp.GetRequiredService<IDiscoverService>();
                var response = await discover.GetAsync(mood, seed ?? 0, token);
                var rewritten = response with
                {
                    Spotlight = response.Spotlight is null
                        ? null
                        : response.Spotlight with
                        {
                            CoverUrl = RewriteCoverUrl(response.Spotlight.CoverUrl),
                        },
                    Table = response.Table
                        .Select(pick => pick with { CoverUrl = RewriteCoverUrl(pick.CoverUrl) })
                        .ToList(),
                    WaitingOnShelves = response.WaitingOnShelves
                        .Select(shelf => shelf with { CoverUrl = RewriteCoverUrl(shelf.CoverUrl) })
                        .ToList(),
                };
                return Results.Json(rewritten, SnakeCaseJson);
            }, ct);
        });

        group.MapPut("/discover/preferences", async (
            MobileUpdateDiscoverPreferencesRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                if (request is null)
                    return CompanionProtocolEndpoints.BadRequest("request body is required");

                var dto = new UpdateDiscoverPreferencesDto(
                    request.UseLibrary,
                    request.UseNotes,
                    request.IncludeShelves,
                    request.InstantOnly,
                    request.IncludeAudio,
                    request.ExcludedCollectionIds);
                var discover = sp.GetRequiredService<IDiscoverService>();
                var updated = await discover.UpdatePreferencesAsync(dto, token);
                return Results.Json(updated, SnakeCaseJson);
            }, ct);
        });

        group.MapPost("/discover/dismiss", async (
            MobileDiscoverDismissRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                if (request is null || string.IsNullOrWhiteSpace(request.Key))
                    return CompanionProtocolEndpoints.BadRequest("key is required");

                var discover = sp.GetRequiredService<IDiscoverService>();
                await discover.DismissAsync(request.Key, token);
                return Results.NoContent();
            }, ct);
        });

        group.MapPost("/discover/reset", async (
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var discover = sp.GetRequiredService<IDiscoverService>();
                var reset = await discover.ResetAsync(token);
                return Results.Json(reset, SnakeCaseJson);
            }, ct);
        });

        group.MapGet("/discover/providers/{providerId}/items/{externalId}/cover", async (
            string providerId,
            string externalId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var enablement = sp.GetRequiredService<IProviderEnablementService>();
                var provider = await enablement.FindEnabledAsync(providerId, token);
                if (provider is null || provider.DownloadPolicy is null)
                    return Results.NotFound();

                try
                {
                    var covers = sp.GetRequiredService<IProviderCoverLookup>();
                    var cover = await covers.GetCoverAsync(providerId, externalId, token);
                    if (cover is null)
                        return Results.NotFound();

                    var downloader = sp.GetRequiredService<IProviderContentDownloader>();
                    var bytes = await downloader.DownloadBytesAsync(
                        cover.Url, provider.DownloadPolicy, 12L * 1024 * 1024, token);

                    var contentType = !string.IsNullOrWhiteSpace(cover.ContentType)
                        && cover.ContentType.StartsWith("image/", StringComparison.OrdinalIgnoreCase)
                        ? cover.ContentType
                        : "image/jpeg";

                    return Results.File(bytes, contentType);
                }
                catch (ProviderException)
                {
                    return Results.NotFound();
                }
                catch (ProviderDownloadException)
                {
                    return Results.NotFound();
                }
            }, ct);
        });
    }

    private static string? RewriteCoverUrl(string? coverUrl)
    {
        if (string.IsNullOrEmpty(coverUrl))
            return coverUrl;

        const string booksPrefix = "/api/books/";
        if (coverUrl.StartsWith(booksPrefix, StringComparison.Ordinal))
            return "/mobile/v1/books/" + coverUrl[booksPrefix.Length..];

        const string providersPrefix = "/api/providers/";
        if (coverUrl.StartsWith(providersPrefix, StringComparison.Ordinal))
            return "/mobile/v1/discover/providers/" + coverUrl[providersPrefix.Length..];

        return coverUrl;
    }
}

/// <summary>Snake_case request body for <c>PUT /mobile/v1/discover/preferences</c>.</summary>
public sealed record MobileUpdateDiscoverPreferencesRequest(
    [property: JsonPropertyName("use_library")] bool? UseLibrary = null,
    [property: JsonPropertyName("use_notes")] bool? UseNotes = null,
    [property: JsonPropertyName("include_shelves")] bool? IncludeShelves = null,
    [property: JsonPropertyName("instant_only")] bool? InstantOnly = null,
    [property: JsonPropertyName("include_audio")] bool? IncludeAudio = null,
    [property: JsonPropertyName("excluded_collection_ids")] IReadOnlyList<Guid>? ExcludedCollectionIds = null);

/// <summary>Snake_case request body for <c>POST /mobile/v1/discover/dismiss</c>.</summary>
public sealed record MobileDiscoverDismissRequest(
    [property: JsonPropertyName("key")] string? Key = null);
