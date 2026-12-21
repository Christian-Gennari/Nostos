using System.Data.Common;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Ruelle;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Enums;
using Xunit;

namespace Nostos.Backend.Tests.Services.Ruelle;

/// <summary>
/// The Ruelle library and progress reads leave <see cref="FileInfoDetails.LocationsJson"/>
/// in the database (#1982). Each scenario runs against the SQL SQLite was really handed.
/// </summary>
public sealed class RuelleSyncReadShapeTests : IClassFixture<SqliteTestFixture>
{
    private readonly SqliteTestFixture _fixture;

    public RuelleSyncReadShapeTests(SqliteTestFixture fixture) => _fixture = fixture;

    [Fact]
    public Task Both_reads_leave_the_locations_behind_on_sqlite() =>
        OnSqliteAsync(BothReadsLeaveLocationsBehindAsync);

    [Fact]
    public Task Library_since_boundary_excludes_older_and_includes_equal_and_newer_on_sqlite() =>
        OnSqliteAsync(LibrarySinceBoundaryAsync);

    [Fact]
    public Task Progress_since_boundary_excludes_older_and_includes_equal_and_newer_on_sqlite() =>
        OnSqliteAsync(ProgressSinceBoundaryAsync);

    [Fact]
    public Task Library_feed_returns_shelf_tags_reading_status_and_skips_audiobooks_on_sqlite() =>
        OnSqliteAsync(LibraryFeedKeepsItsFieldsAsync);

    // ------------------------------------------------------------------
    // Scenarios
    // ------------------------------------------------------------------

    private static async Task BothReadsLeaveLocationsBehindAsync(Store store)
    {
        var locations = new string('L', 300_000);
        Guid bookId;
        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            var book = NewEBook("Locations Cache", new DateTime(2026, 12, 1, 10, 0, 0, DateTimeKind.Utc));
            book.FileDetails.LocationsJson = locations;
            book.Progress.LastReadAt = new DateTime(2026, 12, 2, 10, 0, 0, DateTimeKind.Utc);
            book.Progress.LastLocation = "epubcfi(/6/2!/4/2)";
            book.Progress.ProgressPercent = 42;
            db.Books.Add(book);
            await db.SaveChangesAsync();
            bookId = book.Id;
        }
        store.Commands.Clear();

        var library = await store.Service.ListLibraryAsync("owner", null, CancellationToken.None);
        library.Books.Should().ContainSingle(b => b.BookId == bookId.ToString("D"));
        store.Commands.Sent.Should().NotBeEmpty();
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("LocationsJson"));

        // No entries: the tracked write path is not used, only the read.
        store.Commands.Clear();
        var progress = await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null, Array.Empty<RuelleProgressEntryDto>()),
            CancellationToken.None);
        progress.Entries.Should().ContainSingle(e => e.BookId == bookId.ToString("D"));
        store.Commands.Sent.Should().NotBeEmpty();
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("LocationsJson"));
    }

    private static async Task LibrarySinceBoundaryAsync(Store store)
    {
        var boundary = new DateTime(2026, 12, 10, 12, 0, 0, DateTimeKind.Utc);
        var older = NewEBook("Older", boundary.AddMinutes(-1));
        var equalByCreatedAt = NewEBook("Equal Created", boundary);
        var equalByReadAt = NewEBook("Equal Read", boundary.AddDays(-1));
        equalByReadAt.Progress.LastReadAt = boundary;
        var newer = NewEBook("Newer", boundary.AddMinutes(1));

        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            db.Books.AddRange(older, equalByCreatedAt, equalByReadAt, newer);
            await db.SaveChangesAsync();
        }

        var library = await store.Service.ListLibraryAsync(
            "owner", "2026-12-10T12:00:00Z", CancellationToken.None);

        library.Books.Select(b => b.BookId).Should().BeEquivalentTo(
        [
            equalByCreatedAt.Id.ToString("D"),
            equalByReadAt.Id.ToString("D"),
            newer.Id.ToString("D"),
        ]);
        library.Books.Should().NotContain(b => b.BookId == older.Id.ToString("D"));
    }

    private static async Task ProgressSinceBoundaryAsync(Store store)
    {
        var boundary = new DateTime(2026, 12, 10, 12, 0, 0, DateTimeKind.Utc);
        var older = NewEBook("Older", boundary.AddDays(-1));
        older.Progress.LastReadAt = boundary.AddMinutes(-1);
        var equal = NewEBook("Equal", boundary.AddDays(-1));
        equal.Progress.LastReadAt = boundary;
        var newer = NewEBook("Newer", boundary.AddDays(-1));
        newer.Progress.LastReadAt = boundary.AddMinutes(1);
        var neverRead = NewEBook("Never Read", boundary.AddDays(1));

        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            db.Books.AddRange(older, equal, newer, neverRead);
            await db.SaveChangesAsync();
        }

        var progress = await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest("2026-12-10T12:00:00Z", Array.Empty<RuelleProgressEntryDto>()),
            CancellationToken.None);

        progress.Entries.Select(e => e.BookId).Should().Equal(
            newer.Id.ToString("D"),
            equal.Id.ToString("D"));
    }

    private static async Task LibraryFeedKeepsItsFieldsAsync(Store store)
    {
        var created = new DateTime(2026, 12, 1, 10, 0, 0, DateTimeKind.Utc);
        var reading = NewEBook("Reading Book", created);
        reading.Progress.ProgressPercent = 42;
        reading.Progress.LastLocation = "epubcfi(/6/2!/4/2)";
        var finished = NewEBook("Finished Book", created);
        finished.Progress.ProgressPercent = 100;
        var unread = new PhysicalBookModel
        {
            Title = "Unread Book",
            Author = "Author",
            Status = BookStatus.Ready,
            CreatedAt = created,
        };
        var audio = new AudioBookModel
        {
            Title = "Audio Book",
            Author = "Author",
            Status = BookStatus.Ready,
            CreatedAt = created,
        };
        var philosophy = new CollectionModel { Name = "Philosophy" };
        var fiction = new CollectionModel { Name = "Fiction" };
        reading.BookCollections.Add(new BookCollectionModel { Collection = philosophy });
        reading.BookCollections.Add(new BookCollectionModel { Collection = fiction });

        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            db.Books.AddRange(reading, finished, unread, audio);
            await db.SaveChangesAsync();
        }

        var library = await store.Service.ListLibraryAsync("owner", null, CancellationToken.None);

        library.Books.Select(b => b.Title).Should().NotContain("Audio Book");
        var readingEntry = library.Books.Single(b => b.Title == "Reading Book");
        readingEntry.ShelfTags.Should().Equal("Fiction", "Philosophy");
        readingEntry.ReadingStatus.Should().Be("reading");
        library.Books.Single(b => b.Title == "Finished Book").ReadingStatus.Should().Be("finished");
        library.Books.Single(b => b.Title == "Unread Book").ReadingStatus.Should().Be("unread");
    }

    private static EBookModel NewEBook(string title, DateTime createdAt) => new()
    {
        Title = title,
        Author = "Author",
        Status = BookStatus.Ready,
        CreatedAt = createdAt,
    };

    // ------------------------------------------------------------------
    // Support
    // ------------------------------------------------------------------

    private async Task OnSqliteAsync(Func<Store, Task> scenario)
    {
        var commands = new SentCommands();
        var options = new DbContextOptionsBuilder<NostosDbContext>()
            .UseSqlite($"Data Source={_fixture.CreateDatabasePath()}")
            .AddInterceptors(commands)
            .Options;
        await using (var bootstrap = new NostosDbContext(options))
        {
            await bootstrap.Database.EnsureCreatedAsync();
        }

        await scenario(new Store(options, commands));
    }

    private sealed class Store
    {
        public Store(DbContextOptions<NostosDbContext> options, SentCommands commands)
        {
            Factory = new ContextFactory(options);
            Commands = commands;
            Service = new RuelleSyncService(
                new SingleDatabaseCarrelDeviceDirectory(Factory),
                new StubAssetStorage());
        }

        public IDbContextFactory<NostosDbContext> Factory { get; }

        public SentCommands Commands { get; }

        public RuelleSyncService Service { get; }
    }

    private sealed class ContextFactory(DbContextOptions<NostosDbContext> options) : IDbContextFactory<NostosDbContext>
    {
        public NostosDbContext CreateDbContext() => new(options);

        public Task<NostosDbContext> CreateDbContextAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult(CreateDbContext());
    }

    private sealed class StubAssetStorage : IBookAssetStorage
    {
        public Task<string> SaveBookFileAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default) =>
            throw new NotSupportedException();
        public Task<string> AdoptBookFileAsync(Guid bookId, string sourcePath, string fileName, CancellationToken ct = default) =>
            throw new NotSupportedException();
        public Task<StoredAssetInfo?> GetBookFileInfoAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(null);
        public Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetRead?>(null);
        public Task<bool> DeleteBookFileAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult(false);
        public Task DeleteBookFilesAsync(Guid bookId, CancellationToken ct = default) =>
            Task.CompletedTask;
        public Task<string> SaveBookCoverAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default) =>
            throw new NotSupportedException();
        public Task<StoredAssetInfo?> GetBookCoverInfoAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(null);
        public Task<StoredAssetRead?> OpenBookCoverAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetRead?>(null);
        public Task<StoredAssetInfo?> GetBookCoverThumbnailInfoAsync(Guid bookId, int width, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(null);
        public Task<StoredAssetRead?> OpenBookCoverThumbnailAsync(Guid bookId, int width, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetRead?>(null);
        public Task<bool> DeleteCoverAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult(false);
    }

    private sealed class SentCommands : DbCommandInterceptor
    {
        private readonly List<string> _sent = [];

        public IReadOnlyList<string> Sent
        {
            get
            {
                lock (_sent)
                {
                    return _sent.ToList();
                }
            }
        }

        public void Clear()
        {
            lock (_sent)
            {
                _sent.Clear();
            }
        }

        private void Record(DbCommand command)
        {
            lock (_sent)
            {
                _sent.Add(command.CommandText);
            }
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command,
            CommandEventData eventData,
            InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            Record(command);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command,
            CommandEventData eventData,
            InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            Record(command);
            return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
        }
    }
}
