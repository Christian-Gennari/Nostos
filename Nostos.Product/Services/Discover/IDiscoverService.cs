using Nostos.Shared.Dtos;

namespace Nostos.Backend.Services.Discover;

/// <summary>
/// Discover: the books that the reader's own books, notes and authors lead to,
/// each with the reason it is there. No AI service is involved.
/// </summary>
public interface IDiscoverService
{
    /// <param name="seed">Which page of suggestions: 0 is the strongest, 1 the next, and so on.</param>
    Task<DiscoverResponseDto> GetAsync(int seed, CancellationToken ct = default);

    /// <summary>One suggested book, or null without a title and an author to look up.</summary>
    Task<DiscoverBookDto?> GetBookAsync(string? title, string? author, CancellationToken ct = default);

    Task<DiscoverCopiesDto> GetCopiesAsync(string? title, string? author, CancellationToken ct = default);

    /// <summary>The book's cover image, or null when no catalogue has one.</summary>
    Task<DiscoverCover?> GetCoverAsync(string? title, string? author, CancellationToken ct = default);

    Task<DiscoverPreferencesDto> UpdatePreferencesAsync(
        UpdateDiscoverPreferencesDto dto, CancellationToken ct = default);

    Task DismissAsync(string key, CancellationToken ct = default);

    /// <summary>Brings a dismissed book back.</summary>
    Task RestoreAsync(string key, CancellationToken ct = default);

    Task<DiscoverPreferencesDto> ResetAsync(CancellationToken ct = default);
}

public sealed record DiscoverCover(byte[] Bytes, string ContentType);
