using Nostos.Shared.Dtos;

namespace Nostos.Backend.Services.Discover;

/// <summary>
/// Discover: a calm, local-first reading suggestion surface. It combines a
/// curated editorial shelf, optional library and notes signals, and enabled
/// live content providers with no AI service required.
/// </summary>
public interface IDiscoverService
{
    Task<DiscoverResponseDto> GetAsync(string? mood, int seed, CancellationToken ct = default);

    Task<DiscoverPreferencesDto> UpdatePreferencesAsync(
        UpdateDiscoverPreferencesDto dto, CancellationToken ct = default);

    Task DismissAsync(string key, CancellationToken ct = default);

    Task<DiscoverPreferencesDto> ResetAsync(CancellationToken ct = default);
}
