using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Services.Discover;

namespace Nostos.Product.Composition;

internal static class NostosDiscoverServices
{
    internal static IServiceCollection AddNostosDiscoverServices(
        this IServiceCollection services)
    {
        // Which books an imported file cites and what a public catalogue says of a
        // book are the same for every request, so both are remembered.
        services.TryAddSingleton<DiscoverMentionCache>();
        services.TryAddSingleton<IDiscoverCatalog, DiscoverCatalog>();
        services.AddScoped<DiscoverMentionIndex>();
        services.AddScoped<IDiscoverService, DiscoverService>();
        return services;
    }
}
