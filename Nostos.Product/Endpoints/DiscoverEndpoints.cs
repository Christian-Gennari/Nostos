using Nostos.Backend.Services.Discover;
using Nostos.Product.Http;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Discover HTTP surface: local-first reading suggestions, browsing
/// preferences and dismissing a pick.
/// </summary>
public static class DiscoverEndpoints
{
    public static IEndpointRouteBuilder MapDiscoverEndpoints(this IEndpointRouteBuilder routes)
    {
        var group = routes.MapGroup("/api/discover");

        group.MapGet(
            "/",
            async (int? seed, IDiscoverService discover, CancellationToken ct) =>
                Results.Ok(await discover.GetAsync(seed ?? 0, ct)));

        // A suggested book has no row of its own, so its title and author are
        // its address.
        group.MapGet(
            "/book",
            async (string? title, string? author, IDiscoverService discover, CancellationToken ct) =>
                await discover.GetBookAsync(title, author, ct) is { } book
                    ? Results.Ok(book)
                    : ApiErrors.Error("A title and an author are required."));

        group.MapGet(
            "/copies",
            async (string? title, string? author, IDiscoverService discover, CancellationToken ct) =>
                Results.Ok(await discover.GetCopiesAsync(title, author, ct)));

        group.MapGet(
            "/cover",
            async (string? title, string? author, IDiscoverService discover, HttpContext http, CancellationToken ct) =>
                await CoverAsync(title, author, discover, http, ct));

        group.MapPut(
            "/preferences",
            async (UpdateDiscoverPreferencesDto dto, IDiscoverService discover, CancellationToken ct) =>
                Results.Ok(await discover.UpdatePreferencesAsync(dto, ct)));

        group.MapPost(
            "/dismiss",
            async (DiscoverDismissRequestDto dto, IDiscoverService discover, CancellationToken ct) =>
            {
                if (dto is null || string.IsNullOrWhiteSpace(dto.Key))
                    return ApiErrors.Error("A discovery key is required.");
                await discover.DismissAsync(dto.Key, ct);
                return Results.NoContent();
            });

        group.MapPost(
            "/restore",
            async (DiscoverDismissRequestDto dto, IDiscoverService discover, CancellationToken ct) =>
            {
                if (dto is null || string.IsNullOrWhiteSpace(dto.Key))
                    return ApiErrors.Error("A discovery key is required.");
                await discover.RestoreAsync(dto.Key, ct);
                return Results.NoContent();
            });

        group.MapPost(
            "/reset",
            async (IDiscoverService discover, CancellationToken ct) =>
                Results.Ok(await discover.ResetAsync(ct)));

        return routes;
    }

    /// <summary>A catalogue's cover, through this server so the browser asks no third party.</summary>
    internal static async Task<IResult> CoverAsync(
        string? title, string? author, IDiscoverService discover, HttpContext http, CancellationToken ct)
    {
        if (await discover.GetCoverAsync(title, author, ct) is not { } cover)
            return Results.NotFound();
        http.Response.Headers.CacheControl = "private, max-age=604800";
        return Results.File(cover.Bytes, cover.ContentType);
    }
}
