using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Services.Carrel;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Runs a <c>/mobile/v1</c> action inside a DI scope whose owner-bound services
/// (<see cref="Nostos.Backend.Integrations.Assistant.IAssistantOwner"/>,
/// <see cref="Nostos.Backend.Services.Ai.IAiProviderConfigResolver"/>,
/// <see cref="Nostos.Product.Services.Ai.IAiAccessPolicy"/> and the database
/// context) resolve for the device token's owner.
///
/// <para>The paired-device routes authenticate through
/// <see cref="CarrelRegistration.Policy"/> and never establish a web cookie
/// session, so a host that keeps each owner's data apart binds its tenant
/// context inside this seam before the action runs. A host whose owner data is
/// unavailable throws <see cref="CarrelOwnerUnavailableException"/>; the
/// endpoint filter answers 401.</para>
/// </summary>
public interface IMobileOwnerScopeRunner
{
    Task<T> RunAsync<T>(
        string ownerKey,
        Func<IServiceProvider, CancellationToken, Task<T>> action,
        CancellationToken ct);

    Task RunAsync(
        string ownerKey,
        Func<IServiceProvider, CancellationToken, Task> action,
        CancellationToken ct);
}

/// <summary>
/// SelfHosted implementation: one library per process, so a fresh scope is
/// enough and the owner key needs no extra binding.
/// </summary>
public sealed class DefaultMobileOwnerScopeRunner(IServiceScopeFactory scopes)
    : IMobileOwnerScopeRunner
{
    public async Task<T> RunAsync<T>(
        string ownerKey,
        Func<IServiceProvider, CancellationToken, Task<T>> action,
        CancellationToken ct)
    {
        RequireOwner(ownerKey);
        await using var scope = scopes.CreateAsyncScope();
        return await action(scope.ServiceProvider, ct);
    }

    public async Task RunAsync(
        string ownerKey,
        Func<IServiceProvider, CancellationToken, Task> action,
        CancellationToken ct)
    {
        RequireOwner(ownerKey);
        await using var scope = scopes.CreateAsyncScope();
        await action(scope.ServiceProvider, ct);
    }

    private static void RequireOwner(string ownerKey)
    {
        if (string.IsNullOrWhiteSpace(ownerKey))
            throw new CarrelOwnerUnavailableException();
    }
}
