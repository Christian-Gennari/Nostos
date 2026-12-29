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
            async (string? mood, int? seed, IDiscoverService discover, CancellationToken ct) =>
                Results.Ok(await discover.GetAsync(mood, seed ?? 0, ct)));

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
            "/reset",
            async (IDiscoverService discover, CancellationToken ct) =>
                Results.Ok(await discover.ResetAsync(ct)));

        return routes;
    }
}
