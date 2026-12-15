using FluentAssertions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Xunit;

namespace Nostos.Backend.Tests.Data;

// AddReadingListBookLink must be purely additive on a real SQLite file: the
// reading list keeps every entry, the new columns start unlinked, an explicit
// link is cleared when its book is deleted, and Down removes only the link.
public sealed class ReadingListBookLinkMigrationTests : IDisposable
{
    private const string PreviousMigration = "20261215193621_AddRuelleTombstones";
    private const string MigrationName = "AddReadingListBookLink";

    private readonly string _directory =
        Path.Combine(Path.GetTempPath(), $"nostos-reading-link-migration-{Guid.NewGuid():N}");

    [Fact]
    public async Task Additive_migration_upgrades_links_and_downgrades_a_real_sqlite_database()
    {
        Directory.CreateDirectory(_directory);
        var path = Path.Combine(_directory, "library.db");
        var options = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite(
                $"Data Source={path};Pooling=False",
                sqlite => sqlite.MigrationsAssembly(typeof(Program).Assembly.FullName))
            .Options;

        Guid entryId;
        Guid bookId;
        string migrationId;

        // 1. A database at the current schema with a complete history, holding
        //    one wish and one library book.
        await using (var db = new NostosDbContext(options))
        {
            (await db.Database.EnsureCreatedAsync()).Should().BeTrue();
            migrationId = db.Database.GetMigrations().Single(id => id.Contains(MigrationName));
            db.Database.GetMigrations().Should().Contain(
                PreviousMigration, "the migration upgrades from this one");

            var history = db.GetService<IHistoryRepository>();
            await db.Database.ExecuteSqlRawAsync(history.GetCreateScript());
            foreach (var id in db.Database.GetMigrations())
                await db.Database.ExecuteSqlRawAsync(history.GetInsertScript(new HistoryRow(id, "10.0.0")));

            var work = new WorkModel
            {
                Id = Guid.NewGuid(),
                Title = "Essays",
                NormalizedTitle = "ESSAYS",
                NormalizedAuthor = "MICHEL DE MONTAIGNE",
            };
            var book = new PhysicalBookModel
            {
                Id = Guid.NewGuid(),
                WorkId = work.Id,
                Work = work,
                Title = "Selected Essays",
                Author = "Michel de Montaigne",
            };
            var entry = new ReadingListEntryModel
            {
                Id = Guid.NewGuid(),
                Title = "Essays",
                Author = "Michel de Montaigne",
                Why = "A little at a time.",
            };
            db.Works.Add(work);
            db.Books.Add(book);
            db.ReadingListEntries.Add(entry);
            await db.SaveChangesAsync();
            entryId = entry.Id;
            bookId = book.Id;
        }

        // 2. Roll back to the schema before this migration.
        await using (var db = new NostosDbContext(options))
        {
            await db.GetService<IMigrator>().MigrateAsync(PreviousMigration);
            (await db.Database.GetPendingMigrationsAsync()).Should().StartWith(migrationId);
        }

        (await ColumnsAsync(path)).Should().NotContain(["LinkedBookId", "AutoLinkSuppressed"]);

        // 3. Up: the entry keeps its values and gains an empty optional link.
        await using (var db = new NostosDbContext(options))
        {
            await db.GetService<IMigrator>().MigrateAsync(migrationId);
            (await db.Database.GetPendingMigrationsAsync()).Should().NotContain(migrationId);
        }

        (await ColumnsAsync(path)).Should().Contain(["LinkedBookId", "AutoLinkSuppressed"]);

        await using (var db = new NostosDbContext(options))
        {
            var entry = await db.ReadingListEntries.AsNoTracking().SingleAsync(e => e.Id == entryId);
            entry.Title.Should().Be("Essays");
            entry.Why.Should().Be("A little at a time.");
            entry.LinkedBookId.Should().BeNull();
            entry.AutoLinkSuppressed.Should().BeFalse();

            // An explicit link points at the book and survives saving its title.
            var tracked = await db.ReadingListEntries.SingleAsync(e => e.Id == entryId);
            tracked.LinkedBookId = bookId;
            await db.SaveChangesAsync();

            // Deleting the book clears the link and leaves the wish on the list.
            await db.Books.Where(b => b.Id == bookId).ExecuteDeleteAsync();
            db.ChangeTracker.Clear();
            var afterDelete = await db.ReadingListEntries.AsNoTracking().SingleAsync(e => e.Id == entryId);
            afterDelete.LinkedBookId.Should().BeNull();
        }

        // 4. Down removes only the link columns.
        await using (var db = new NostosDbContext(options))
        {
            await db.GetService<IMigrator>().MigrateAsync(PreviousMigration);
        }

        (await ColumnsAsync(path)).Should().NotContain(["LinkedBookId", "AutoLinkSuppressed"]);
        await using (var connection = new SqliteConnection($"Data Source={path};Pooling=False"))
        {
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = "SELECT \"Title\", \"Why\" FROM \"ReadingListEntries\"";
            await using var reader = await command.ExecuteReaderAsync();
            (await reader.ReadAsync()).Should().BeTrue();
            reader.GetString(0).Should().Be("Essays");
            reader.GetString(1).Should().Be("A little at a time.");
            (await reader.ReadAsync()).Should().BeFalse();
        }
    }

    private static async Task<List<string>> ColumnsAsync(string path)
    {
        await using var connection = new SqliteConnection($"Data Source={path};Pooling=False");
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "PRAGMA table_info(\"ReadingListEntries\")";
        var columns = new List<string>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            columns.Add(reader.GetString(1));
        return columns;
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(_directory))
                Directory.Delete(_directory, recursive: true);
        }
        catch
        {
            // Test cleanup only.
        }
    }
}
