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
    // Progress jump safety net (Ruelle / mobile sync share this path)
    // ------------------------------------------------------------------

    [Fact]
    public Task Ruelle_progress_jump_records_pre_jump_and_later_saves_keep_it() =>
        OnSqliteAsync(ProgressJumpSafetyNetAsync);

    [Fact]
    public Task Ruelle_progress_below_threshold_does_not_record_and_unread_clears_it() =>
        OnSqliteAsync(ProgressThresholdAndUnreadAsync);

    [Fact]
    public Task Ruelle_sync_jump_to_finished_with_earlier_device_timestamp_can_be_restored_to_unfinished() =>
        OnSqliteAsync(SyncJumpToFinishedRestoreAsync);

    private static async Task ProgressJumpSafetyNetAsync(Store store)
    {
        var created = new DateTime(2026, 12, 1, 10, 0, 0, DateTimeKind.Utc);
        var book = NewEBook("Jump Book", created);
        book.Progress.LastReadAt = created.AddDays(1);
        book.Progress.LastLocation = "loc-56";
        book.Progress.ProgressPercent = 56;
        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            db.Books.Add(book);
            await db.SaveChangesAsync();
        }

        var now = DateTime.UtcNow;
        await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null,
            [
                new RuelleProgressEntryDto(book.Id.ToString("D"), "loc-12", 12, "reading", now.ToString("O")),
            ]),
            CancellationToken.None);

        var afterJump = await ReadBookProgressAsync(store, book.Id);
        afterJump.LastLocation.Should().Be("loc-12");
        afterJump.ProgressPercent.Should().Be(12);
        afterJump.PreJumpLocation.Should().Be("loc-56");
        afterJump.PreJumpPercent.Should().Be(56);
        afterJump.PreJumpRecordedAt.Should().NotBeNull();

        // Later saves near the new position keep the first pre-jump place.
        await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null,
            [
                new RuelleProgressEntryDto(book.Id.ToString("D"), "loc-13", 13, "reading", now.AddMinutes(1).ToString("O")),
                new RuelleProgressEntryDto(book.Id.ToString("D"), "loc-21", 21, "reading", now.AddMinutes(2).ToString("O")),
            ]),
            CancellationToken.None);

        var drifted = await ReadBookProgressAsync(store, book.Id);
        drifted.ProgressPercent.Should().Be(21);
        drifted.PreJumpLocation.Should().Be("loc-56");
        drifted.PreJumpPercent.Should().Be(56);

        // Returning within 5 points of the remembered place clears the safety net.
        await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null,
            [
                new RuelleProgressEntryDto(book.Id.ToString("D"), "loc-53", 53, "reading", now.AddMinutes(3).ToString("O")),
            ]),
            CancellationToken.None);

        var returned = await ReadBookProgressAsync(store, book.Id);
        returned.ProgressPercent.Should().Be(53);
        returned.PreJumpLocation.Should().BeNull();
        returned.PreJumpPercent.Should().BeNull();
        returned.PreJumpRecordedAt.Should().BeNull();
    }

    private static async Task ProgressThresholdAndUnreadAsync(Store store)
    {
        var created = new DateTime(2026, 12, 1, 10, 0, 0, DateTimeKind.Utc);
        var book = NewEBook("Small Move Book", created);
        book.Progress.LastReadAt = created.AddDays(1);
        book.Progress.LastLocation = "loc-56";
        book.Progress.ProgressPercent = 56;
        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            db.Books.Add(book);
            await db.SaveChangesAsync();
        }

        var now = DateTime.UtcNow;
        await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null,
            [
                new RuelleProgressEntryDto(book.Id.ToString("D"), "loc-52", 52, "reading", now.ToString("O")),
            ]),
            CancellationToken.None);

        var small = await ReadBookProgressAsync(store, book.Id);
        small.ProgressPercent.Should().Be(52);
        small.PreJumpRecordedAt.Should().BeNull("less than 5 points is not a jump");

        // A real jump, then an unread reset clears it just like Start over.
        await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null,
            [
                new RuelleProgressEntryDto(book.Id.ToString("D"), "loc-10", 10, "reading", now.AddMinutes(1).ToString("O")),
            ]),
            CancellationToken.None);
        (await ReadBookProgressAsync(store, book.Id)).PreJumpPercent.Should().Be(52);

        await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null,
            [
                new RuelleProgressEntryDto(book.Id.ToString("D"), "", 0, "unread", now.AddMinutes(2).ToString("O")),
            ]),
            CancellationToken.None);

        var cleared = await ReadBookProgressAsync(store, book.Id);
        cleared.ProgressPercent.Should().Be(0);
        cleared.LastLocation.Should().BeNull();
        cleared.PreJumpLocation.Should().BeNull();
        cleared.PreJumpPercent.Should().BeNull();
        cleared.PreJumpRecordedAt.Should().BeNull();
    }

    private static async Task SyncJumpToFinishedRestoreAsync(Store store)
    {
        var created = new DateTime(2026, 12, 1, 10, 0, 0, DateTimeKind.Utc);
        var book = NewEBook("Accidental Finish Book", created);
        book.Progress.LastReadAt = created.AddDays(1);
        book.Progress.LastLocation = "loc-56";
        book.Progress.ProgressPercent = 56;
        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            db.Books.Add(book);
            await db.SaveChangesAsync();
        }

        // Device clocks and offline syncs routinely send an updated_at earlier than server UtcNow.
        var deviceUpdatedAt = DateTime.UtcNow.AddMinutes(-5);
        await store.Service.SyncProgressAsync(
            "owner",
            new RuelleProgressSyncRequest(null,
            [
                new RuelleProgressEntryDto(book.Id.ToString("D"), "loc-100", 100, "finished", deviceUpdatedAt.ToString("O")),
            ]),
            CancellationToken.None);

        var jumped = await ReadBookProgressAsync(store, book.Id);
        jumped.ProgressPercent.Should().Be(100);
        jumped.PreJumpPercent.Should().Be(56);
        jumped.PreJumpLocation.Should().Be("loc-56");
        jumped.PreJumpRecordedAt.Should().NotBeNull();
        jumped.FinishedAt.Should().NotBeNull();
        jumped.FinishedAt!.Value.Should().BeOnOrAfter(jumped.PreJumpRecordedAt!.Value);

        var library = Nostos.Backend.Tests.Support.LibraryServiceGraph.Create(
            store.Factory,
            new Nostos.Backend.Services.BookLookupService(
                new NoopHttpClientFactory(),
                Microsoft.Extensions.Logging.Abstractions.NullLogger<Nostos.Backend.Services.BookLookupService>.Instance));
        var restored = await library.RestorePreJumpProgressAsync(book.Id);
        restored.Data.Should().BeOfType<Nostos.Shared.Dtos.BookDto>();

        var after = await ReadBookProgressAsync(store, book.Id);
        after.ProgressPercent.Should().Be(56);
        after.LastLocation.Should().Be("loc-56");
        after.FinishedAt.Should().BeNull("restoring an accidental sync jump to 100% must undo the finish");
        after.PreJumpLocation.Should().BeNull();
        after.PreJumpPercent.Should().BeNull();
        after.PreJumpRecordedAt.Should().BeNull();
    }

    private sealed class NoopHttpClientFactory : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new();
    }

    private static async Task<ReadingProgress> ReadBookProgressAsync(Store store, Guid id)
    {
        await using var db = await store.Factory.CreateDbContextAsync();
        return (await db.Books.AsNoTracking().SingleAsync(b => b.Id == id)).Progress;
    }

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
