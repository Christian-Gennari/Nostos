using FluentAssertions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Configuration;
using Xunit;

namespace Nostos.Backend.Tests.Configuration;

public sealed class PersistenceRegistrationTests
{
    [Fact]
    public void ResolveDatabasePath_WhenUnset_PreservesHistoricalContentRootLocation()
    {
        var contentRoot = Path.Combine(Path.GetTempPath(), "nostos-persistence-tests", "app");

        var actual = PersistenceRegistration.ResolveDatabasePath(null, contentRoot);

        actual.Should().Be(Path.GetFullPath(Path.Combine(contentRoot, "nostos.db")));
    }

    [Fact]
    public void ResolveDatabasePath_WhenRelative_ResolvesFromContentRoot()
    {
        var contentRoot = Path.Combine(Path.GetTempPath(), "nostos-persistence-tests", "app");

        var actual = PersistenceRegistration.ResolveDatabasePath(
            Path.Combine("data", "library.db"),
            contentRoot);

        actual.Should().Be(Path.GetFullPath(Path.Combine(contentRoot, "data", "library.db")));
    }

    [Fact]
    public void ResolveDatabasePath_WhenAbsolute_LeavesPersistenceOutsideContentRoot()
    {
        var contentRoot = Path.Combine(Path.GetTempPath(), "nostos-persistence-tests", "app");
        var configured = Path.GetFullPath(
            Path.Combine(Path.GetTempPath(), "nostos-persistence-tests", "volume", "nostos.db"));

        var actual = PersistenceRegistration.ResolveDatabasePath(configured, contentRoot);

        actual.Should().Be(configured);
    }

    [Fact]
    public async Task AddNostosPersistence_OpensConnectionsWithABusyTimeout()
    {
        using var dir = new TempDatabaseDirectory();
        await using var provider = new ServiceCollection()
            .AddNostosPersistence(dir.DatabasePath)
            .BuildServiceProvider();
        await using var db = await provider
            .GetRequiredService<IDbContextFactory<NostosDbContext>>()
            .CreateDbContextAsync();

        await db.Database.OpenConnectionAsync();
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = "PRAGMA busy_timeout;";
        var timeout = Convert.ToInt32(await command.ExecuteScalarAsync());

        timeout.Should().Be(SqliteBusyTimeoutInterceptor.BusyTimeoutMilliseconds);
    }

    private sealed class TempDatabaseDirectory : IDisposable
    {
        private readonly string _path = Path.Combine(
            Path.GetTempPath(), "nostos-persistence-tests", Guid.NewGuid().ToString("N"));

        public TempDatabaseDirectory() => Directory.CreateDirectory(_path);

        public string DatabasePath => Path.Combine(_path, "nostos.db");

        public void Dispose()
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(_path, recursive: true); } catch (IOException) { }
        }
    }
}
