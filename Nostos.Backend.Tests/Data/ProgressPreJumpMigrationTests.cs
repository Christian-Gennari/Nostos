using FluentAssertions;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Xunit;

namespace Nostos.Backend.Tests.Data;

/// <summary>
/// AddProgressPreJumpPlace must be a purely additive real SQLite migration:
/// existing books and their progress survive intact, the three nullable
/// columns arrive empty, and the current model can write and read them.
/// </summary>
public sealed class ProgressPreJumpMigrationTests : IDisposable
{
    private const string PreviousMigration = "20261227094428_AddDiscoverSettings";

    private static readonly string[] NewColumns =
    [
        "Progress_PreJumpLocation",
        "Progress_PreJumpPercent",
        "Progress_PreJumpRecordedAt",
    ];

    private readonly string _directory =
        Path.Combine(Path.GetTempPath(), $"nostos-prejump-migration-{Guid.NewGuid():N}");

    [Fact]
    public async Task Additive_migration_upgrades_and_downgrades_a_real_sqlite_database()
    {
        Directory.CreateDirectory(_directory);
        var path = Path.Combine(_directory, "library.db");
        var options = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite(
                $"Data Source={path};Pooling=False",
                sqlite => sqlite.MigrationsAssembly(typeof(Program).Assembly.FullName))
            .Options;

        string migrationId;

        // 1. A database with a complete migration history holding existing
        //    books and progress, as they exist before this migration.
        await using (var db = new NostosDbContext(options))
        {
            (await db.Database.EnsureCreatedAsync()).Should().BeTrue();
            migrationId = db.Database.GetMigrations().Single(id => id.Contains("AddProgressPreJumpPlace"));
            db.Database.GetMigrations().Should().Contain(PreviousMigration, "the migration upgrades from this one");

            var history = db.GetService<IHistoryRepository>();
            await db.Database.ExecuteSqlRawAsync(history.GetCreateScript());
            foreach (var id in db.Database.GetMigrations())
                await db.Database.ExecuteSqlRawAsync(history.GetInsertScript(new HistoryRow(id, "10.0.0")));

            var work = new WorkModel
            {
                Id = Guid.NewGuid(),
                Title = "Kept Work",
                NormalizedTitle = "KEPT WORK",
                NormalizedAuthor = string.Empty,
            };
            db.Works.Add(work);
            db.Books.Add(new EBookModel
            {
                Id = Guid.NewGuid(),
                WorkId = work.Id,
                Work = work,
                Title = "Reading at 56",
                Progress = new ReadingProgress
                {
                    LastLocation = "epubcfi(/6/4)",
                    ProgressPercent = 56,
                    LastReadAt = new DateTime(2026, 12, 1, 8, 0, 0, DateTimeKind.Utc),
                },
                FileDetails = new FileInfoDetails { HasFile = true, FileName = "book.epub" },
            });
            db.Books.Add(new PhysicalBookModel
            {
                Id = Guid.NewGuid(),
                WorkId = work.Id,
                Work = work,
                Title = "Unread Paper",
                PageCount = 200,
            });
            await db.SaveChangesAsync();
        }

        // 2. Roll back to the schema users have before this migration: the
        //    three columns are gone and everything else is unchanged.
        await using (var db = new NostosDbContext(options))
        {
            await db.GetService<IMigrator>().MigrateAsync(PreviousMigration);
            (await db.Database.GetPendingMigrationsAsync()).Should().StartWith(migrationId);
        }

        var columnsAfterDown = await ColumnsAsync(path);
        foreach (var column in NewColumns)
            columnsAfterDown.Should().NotContain(column);
        var before = await SnapshotAsync(path);
        before.Should().HaveCount(2);

        // 3. Apply the migration: columns appear, existing rows keep every value.
        await using (var db = new NostosDbContext(options))
        {
            await db.GetService<IMigrator>().MigrateAsync(migrationId);
            (await db.Database.GetPendingMigrationsAsync()).Should().NotContain(migrationId);
        }

        var columnsAfterUp = await ColumnsAsync(path);
        foreach (var column in NewColumns)
            columnsAfterUp.Should().Contain(column);
        (await SnapshotAsync(path)).Should().Equal(before, "every existing book keeps every value");

        // 4. The new columns work through the current model.
        Guid readingId;
        await using (var db = new NostosDbContext(options))
        {
            var books = await db.Books.AsNoTracking().OrderBy(b => b.Title).ToListAsync();
            books.Should().HaveCount(2);
            var reading = books.Single(b => b.Title == "Reading at 56");
            reading.Progress.ProgressPercent.Should().Be(56);
            reading.Progress.LastLocation.Should().Be("epubcfi(/6/4)");
            reading.Progress.PreJumpLocation.Should().BeNull();
            reading.Progress.PreJumpPercent.Should().BeNull();
            reading.Progress.PreJumpRecordedAt.Should().BeNull();
            readingId = reading.Id;

            var tracked = await db.Books.SingleAsync(b => b.Id == readingId);
            tracked.Progress.PreJumpLocation = "epubcfi(/6/4)";
            tracked.Progress.PreJumpPercent = 56;
            tracked.Progress.PreJumpRecordedAt = new DateTime(2026, 12, 2, 8, 0, 0, DateTimeKind.Utc);
            await db.SaveChangesAsync();
        }

        await using (var db = new NostosDbContext(options))
        {
            var stored = (await db.Books.AsNoTracking().SingleAsync(b => b.Id == readingId)).Progress;
            stored.PreJumpLocation.Should().Be("epubcfi(/6/4)");
            stored.PreJumpPercent.Should().Be(56);
            stored.PreJumpRecordedAt.Should().Be(new DateTime(2026, 12, 2, 8, 0, 0, DateTimeKind.Utc));
        }

        // 5. Downgrade removes only the new columns and leaves the rest intact.
        await using (var db = new NostosDbContext(options))
        {
            await db.GetService<IMigrator>().MigrateAsync(PreviousMigration);
        }

        var columnsAfterFinalDown = await ColumnsAsync(path);
        foreach (var column in NewColumns)
            columnsAfterFinalDown.Should().NotContain(column);
        (await SnapshotAsync(path)).Should().Equal(before);
    }

    private static async Task<List<string>> ColumnsAsync(string path)
    {
        await using var connection = new SqliteConnection($"Data Source={path};Pooling=False");
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "PRAGMA table_info(\"Books\")";
        var columns = new List<string>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            columns.Add(reader.GetString(1));
        return columns;
    }

    /// <summary>Every book column except the three this migration owns, read without the model.</summary>
    private static async Task<List<string>> SnapshotAsync(string path)
    {
        var columns = (await ColumnsAsync(path))
            .Where(name => !NewColumns.Contains(name))
            .Order(StringComparer.Ordinal)
            .ToList();
        await using var connection = new SqliteConnection($"Data Source={path};Pooling=False");
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText =
            $"SELECT {string.Join(", ", columns.Select(c => $"\"{c}\""))} FROM \"Books\" ORDER BY \"Id\"";
        var rows = new List<string>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            rows.Add(string.Join(
                "|",
                Enumerable.Range(0, reader.FieldCount)
                    .Select(i => $"{columns[i]}={(reader.IsDBNull(i) ? "<null>" : reader.GetValue(i))}")));
        }

        return rows;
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
