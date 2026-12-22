using System.Data.Common;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Enums;
using Xunit;

namespace Nostos.Backend.Tests.Services.Mobile;

/// <summary>
/// The paired-phone library feed reads only the columns it returns: never
/// <see cref="FileInfoDetails.LocationsJson"/>, <c>ChaptersJson</c> or
/// <c>TracksJson</c>. Each scenario runs against the SQL SQLite was really
/// handed, plus a ToQueryString check for Npgsql translation.
/// </summary>
public sealed class MobileLibraryReadShapeTests : IClassFixture<SqliteTestFixture>
{
    private readonly SqliteTestFixture _fixture;

    public MobileLibraryReadShapeTests(SqliteTestFixture fixture) => _fixture = fixture;

    [Fact]
    public Task Library_revision_and_collections_reads_leave_heavy_columns_behind_on_sqlite() =>
        OnSqliteAsync(ReadsLeaveHeavyColumnsBehindAsync);

    [Fact]
    public void Npgsql_translates_the_library_and_collections_queries_without_a_database()
    {
        using var db = new NostosDbContext(new DbContextOptionsBuilder<NostosDbContext>()
            .UseNpgsql("Host=localhost;Database=never-opened")
            .Options);

        var librarySql = MobileLibraryService.BooksQuery(db, null, 101).ToQueryString();
        var afterSql = MobileLibraryService.BooksQuery(db, Guid.NewGuid(), 101).ToQueryString();
        var collectionsSql = MobileLibraryService.CollectionsQuery(db).ToQueryString();

        db.Books.AsNoTracking().ToQueryString().Should().Contain(
            "FileDetails_LocationsJson", "this is the column these shapes exist to leave out");
        librarySql.Should().NotContain("LocationsJson")
            .And.NotContain("ChaptersJson")
            .And.NotContain("TracksJson");
        afterSql.Should().Contain("WHERE")
            .And.NotContain("LocationsJson")
            .And.NotContain("ChaptersJson")
            .And.NotContain("TracksJson");
        collectionsSql.Should().Contain("\"Collections\"");
    }

    private static async Task ReadsLeaveHeavyColumnsBehindAsync(Store store)
    {
        Guid bookId;
        await using (var db = await store.Factory.CreateDbContextAsync())
        {
            var book = new EBookModel
            {
                Title = "Phone Library Shape",
                Author = "Author",
                Status = BookStatus.Ready,
                FileDetails = new FileInfoDetails
                {
                    HasFile = true,
                    FileName = "book.epub",
                    LocationsJson = new string('L', 300_000),
                    ChaptersJson = new string('C', 50_000),
                    TracksJson = "[]",
                },
                Progress = new ReadingProgress
                {
                    ProgressPercent = 42,
                    LastLocation = "epubcfi(/6/2!/4/2)",
                    LastReadAt = new DateTime(2026, 12, 2, 10, 0, 0, DateTimeKind.Utc),
                },
            };
            db.Books.Add(book);
            await db.SaveChangesAsync();
            bookId = book.Id;
        }

        store.Commands.Clear();
        var revision = await store.Service.GetRevisionAsync("owner", CancellationToken.None);
        revision.Should().MatchRegex("^[0-9]+$");
        store.Commands.Sent.Should().ContainSingle()
            .Which.Should().Contain("LibraryStates")
            .And.NotContain("LocationsJson")
            .And.NotContain("ChaptersJson")
            .And.NotContain("TracksJson");

        store.Commands.Clear();
        var page = await store.Service.ListLibraryAsync(
            "owner", null, MobileLibraryService.DefaultLimit, CancellationToken.None);
        page.Books.Should().ContainSingle(book => book.Id == bookId.ToString("D"));
        var entry = page.Books.Single();
        entry.FileSize.Should().Be(4321);
        entry.Format.Should().Be("epub");
        JsonSerializer.Serialize(entry).Should().NotContain("file_version").And.NotContain("LocationsJson");
        store.Commands.Sent.Should().NotBeEmpty();
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("LocationsJson"));
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("ChaptersJson"));
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("TracksJson"));

        store.Commands.Clear();
        var collections = await store.Service.ListCollectionsAsync("owner", CancellationToken.None);
        collections.Revision.Should().Be(revision);
        collections.Collections.Should().BeEmpty();
        store.Commands.Sent.Should().NotBeEmpty();
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("LocationsJson"));
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("ChaptersJson"));
        store.Commands.Sent.Should().NotContain(sql => sql.Contains("TracksJson"));
    }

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
            Service = new MobileLibraryService(
                new SingleDatabaseCarrelDeviceDirectory(Factory),
                new StubAssetStorage());
        }

        public IDbContextFactory<NostosDbContext> Factory { get; }

        public SentCommands Commands { get; }

        public MobileLibraryService Service { get; }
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
            Task.FromResult<StoredAssetInfo?>(new StoredAssetInfo(
                "stored.epub",
                "application/epub+zip",
                4321,
                "etag",
                new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero)));
        public Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default) =>
            throw new InvalidOperationException("the library feed must not hash book files");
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
