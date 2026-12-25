using System.Collections.Concurrent;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;

namespace Nostos.Backend.Tests.Support;

/// <summary>
/// Wraps the real owner-scope runner and records the owner key every
/// <c>/mobile/v1</c> action ran with, so tests can prove a route scoped its
/// services to the device token's owner.
/// </summary>
public sealed class RecordingMobileOwnerScopeRunner(IMobileOwnerScopeRunner inner)
    : IMobileOwnerScopeRunner
{
    private readonly ConcurrentQueue<string> _ownerKeys = new();

    public bool OwnerUnavailable { get; set; }

    public IReadOnlyList<string> OwnerKeys => _ownerKeys.ToArray();

    public void Clear()
    {
        while (_ownerKeys.TryDequeue(out _))
        {
        }
    }

    public Task<T> RunAsync<T>(
        string ownerKey,
        Func<IServiceProvider, CancellationToken, Task<T>> action,
        CancellationToken ct)
    {
        Record(ownerKey);
        return inner.RunAsync(ownerKey, action, ct);
    }

    public Task RunAsync(
        string ownerKey,
        Func<IServiceProvider, CancellationToken, Task> action,
        CancellationToken ct)
    {
        Record(ownerKey);
        return inner.RunAsync(ownerKey, action, ct);
    }

    private void Record(string ownerKey)
    {
        if (OwnerUnavailable)
            throw new CarrelOwnerUnavailableException();
        _ownerKeys.Enqueue(ownerKey);
    }
}

/// <summary>A full host whose mobile owner-scope runner records owner keys.</summary>
public sealed class RecordingMobileOwnerScopeFactory : LibraryEndpointFactory
{
    public RecordingMobileOwnerScopeRunner Runner =>
        (RecordingMobileOwnerScopeRunner)Services.GetRequiredService<IMobileOwnerScopeRunner>();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureServices(services =>
        {
            services.RemoveAll<IMobileOwnerScopeRunner>();
            services.AddSingleton<IMobileOwnerScopeRunner>(sp =>
                new RecordingMobileOwnerScopeRunner(
                    new DefaultMobileOwnerScopeRunner(
                        sp.GetRequiredService<IServiceScopeFactory>())));
        });
    }
}
