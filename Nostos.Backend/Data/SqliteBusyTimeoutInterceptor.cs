using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Nostos.Backend.Data;

/// <summary>
/// Makes every SelfHosted SQLite connection wait for a lock instead of failing
/// at once. Microsoft.Data.Sqlite opens connections without a busy timeout, and
/// its own retry does not cover every write: a book upload's completion lost the
/// write lock to the book-text ingestion it had just scheduled and answered 500
/// with "database is locked" (#1831). SQLite's busy handler waits up to
/// <see cref="BusyTimeoutMilliseconds"/> for the other writer to commit.
/// </summary>
public sealed class SqliteBusyTimeoutInterceptor : DbConnectionInterceptor
{
    public const int BusyTimeoutMilliseconds = 10_000;

    public static SqliteBusyTimeoutInterceptor Instance { get; } = new();

    public override void ConnectionOpened(DbConnection connection, ConnectionEndEventData eventData)
    {
        using var command = connection.CreateCommand();
        command.CommandText = $"PRAGMA busy_timeout = {BusyTimeoutMilliseconds};";
        command.ExecuteNonQuery();
    }

    public override async Task ConnectionOpenedAsync(
        DbConnection connection,
        ConnectionEndEventData eventData,
        CancellationToken cancellationToken = default)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = $"PRAGMA busy_timeout = {BusyTimeoutMilliseconds};";
        await command.ExecuteNonQueryAsync(cancellationToken);
    }
}
