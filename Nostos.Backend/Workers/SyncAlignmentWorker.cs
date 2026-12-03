using Nostos.Backend.Services;
using Nostos.Product.Alignment;

namespace Nostos.Backend.Workers;

/// <summary>
/// Background worker that drains queued dense audiobook-to-EPUB sync map jobs.
/// Wakes immediately when <see cref="BookSyncWorkSignal"/> is signalled and
/// performs a slow fallback scan to recover jobs interrupted by a restart.
/// Respects <see cref="ILibraryMaintenanceCoordinator"/> so backup/restore
/// maintenance windows pause alignment cleanly.
/// </summary>
public sealed class SyncAlignmentWorker(
    IServiceScopeFactory scopes,
    BookSyncWorkSignal workSignal,
    ILogger<SyncAlignmentWorker> logger,
    ILibraryMaintenanceCoordinator? maintenance = null) : BackgroundService
{
    private static readonly TimeSpan ErrorBackoff = TimeSpan.FromSeconds(5);
    internal static readonly TimeSpan IdleScanInterval = TimeSpan.FromSeconds(60);
    internal static readonly TimeSpan StaleProcessingAge = TimeSpan.FromMinutes(15);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("Sync alignment worker started.");

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var didWork = await ProcessOneAsync(stoppingToken);
                if (!didWork)
                {
                    await workSignal.WaitAsync(IdleScanInterval, stoppingToken);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception exception)
            {
                logger.LogError(
                    "Sync alignment worker cycle failed with {ExceptionType}.",
                    exception.GetType().Name);
                await Task.Delay(ErrorBackoff, stoppingToken);
            }
        }
    }

    public async Task<bool> ProcessOneAsync(CancellationToken ct = default)
    {
        await using var operation = maintenance is null
            ? null
            : await maintenance.EnterOperationAsync(ct);

        await using var scope = scopes.CreateAsyncScope();
        var syncService = scope.ServiceProvider.GetRequiredService<BookSyncService>();
        return await syncService.ProcessNextQueuedAsync(StaleProcessingAge, ct);
    }
}
