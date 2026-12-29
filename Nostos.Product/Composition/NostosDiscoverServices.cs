using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Services.Discover;

namespace Nostos.Product.Composition;

internal static class NostosDiscoverServices
{
    internal static IServiceCollection AddNostosDiscoverServices(
        this IServiceCollection services)
    {
        services.AddScoped<IDiscoverService, DiscoverService>();
        return services;
    }
}
