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
using Nostos.Backend.Services.Ruelle;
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
            int? seed,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var discover = sp.GetRequiredService<IDiscoverService>();
                var response = await discover.GetAsync(seed ?? 0, token);
                var rewritten = response with
                {
                    Spotlight = Mobile(response.Spotlight),
                    Table = response.Table.Select(pick => Mobile(pick)!).ToList(),
                    Sections = response.Sections?
                        .Select(section => section with { Picks = section.Picks.Select(pick => Mobile(pick)!).ToList() })
                        .ToList(),
                };
                return Results.Json(rewritten, SnakeCaseJson);
            }, ct);
        });

        group.MapGet("/discover/book", async (
            string? title,
            string? author,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            await scopes.RunAsync(CompanionProtocolEndpoints.OwnerOf(http), async (sp, token) =>
                await sp.GetRequiredService<IDiscoverService>().GetBookAsync(title, author, token) is { } book
                    ? Results.Json(book with { Book = Mobile(book.Book)! }, SnakeCaseJson)
                    : CompanionProtocolEndpoints.BadRequest("title and author are required"), ct));

        group.MapGet("/discover/copies", async (
            string? title,
            string? author,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            await scopes.RunAsync(CompanionProtocolEndpoints.OwnerOf(http), async (sp, token) =>
                Results.Json(
                    await sp.GetRequiredService<IDiscoverService>().GetCopiesAsync(title, author, token),
                    SnakeCaseJson), ct));

        // Queues the import and answers at once; the phone gets the book with
        // its next library sync.
        group.MapPost("/discover/copies/import", async (
            MobileDiscoverImportRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            await scopes.RunAsync(CompanionProtocolEndpoints.OwnerOf(http), async (sp, token) =>
            {
                if (string.IsNullOrWhiteSpace(request?.ProviderId) || string.IsNullOrWhiteSpace(request.ExternalId))
                    return CompanionProtocolEndpoints.BadRequest("provider_id and external_id are required");
                var provider = await sp.GetRequiredService<IProviderEnablementService>()
                    .FindEnabledAsync(request.ProviderId, token);
                if (provider is null)
                    return CompanionProtocolEndpoints.NotFound("provider_unknown");
                try
                {
                    sp.GetRequiredService<IAcquisitionJobManager>()
                        .Start(new AcquisitionRequest(request.ProviderId, request.ExternalId.Trim()));
                    return Results.Accepted();
                }
                catch (InvalidOperationException)
                {
                    return Results.Json(new RuelleErrorResponse("import_unavailable"),
                        statusCode: StatusCodes.Status503ServiceUnavailable);
                }
            }, ct));

        group.MapGet("/discover/cover", async (
            string? title,
            string? author,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            await scopes.RunAsync(CompanionProtocolEndpoints.OwnerOf(http), async (sp, token) =>
                await DiscoverEndpoints.CoverAsync(
                    title, author, sp.GetRequiredService<IDiscoverService>(), http, token), ct));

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

        group.MapPost("/discover/restore", async (
            MobileDiscoverDismissRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            await scopes.RunAsync(CompanionProtocolEndpoints.OwnerOf(http), async (sp, token) =>
            {
                if (request is null || string.IsNullOrWhiteSpace(request.Key))
                    return CompanionProtocolEndpoints.BadRequest("key is required");
                await sp.GetRequiredService<IDiscoverService>().RestoreAsync(request.Key, token);
                return Results.NoContent();
            }, ct));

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

    private static DiscoverPickDto? Mobile(DiscoverPickDto? pick) =>
        pick is null ? null : pick with { CoverUrl = RewriteCoverUrl(pick.CoverUrl) };

    private static string? RewriteCoverUrl(string? coverUrl)
    {
        if (string.IsNullOrEmpty(coverUrl))
            return coverUrl;

        const string booksPrefix = "/api/books/";
        if (coverUrl.StartsWith(booksPrefix, StringComparison.Ordinal))
            return "/mobile/v1/books/" + coverUrl[booksPrefix.Length..];

        const string discoverPrefix = "/api/discover/";
        if (coverUrl.StartsWith(discoverPrefix, StringComparison.Ordinal))
            return "/mobile/v1/discover/" + coverUrl[discoverPrefix.Length..];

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

/// <summary>Snake_case request body for <c>POST /mobile/v1/discover/copies/import</c>.</summary>
public sealed record MobileDiscoverImportRequest(
    [property: JsonPropertyName("provider_id")] string? ProviderId = null,
    [property: JsonPropertyName("external_id")] string? ExternalId = null);
