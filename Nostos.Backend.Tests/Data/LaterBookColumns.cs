using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;

namespace Nostos.Backend.Tests.Data;

/// <summary>
/// The upgrade tests for older migrations roll a disposable database back to
/// the schema before their migration and then seed it through the CURRENT
/// model. That model reads and writes every Books column, including ones a
/// later migration adds, so a rolled-back Books table is no longer something
/// the model can use. This puts those later columns back, leaving the test's
/// own migration as the only schema difference it exercises. Each later
/// migration proves its own upgrade in its own test.
/// </summary>
internal static class LaterBookColumns
{
    public static async Task RestoreAsync(DbContextOptions<NostosDbContext> options)
    {
        await using var db = new NostosDbContext(options);
        // AddBookTracks (issue #835).
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Books\" ADD COLUMN \"FileDetails_TracksJson\" TEXT NULL");
        // AddNoteHighlightColour (issue #861). Not a Books column, but the same
        // case: the current model writes it for every note these tests seed.
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Notes\" ADD COLUMN \"HighlightColour\" TEXT NULL");
        await RestorePassageColumnsAsync(db);
        await RestoreNoteUpdatedAtAsync(db);
        await RestoreNoteAddedAtAsync(db);
        await RestoreTopicDescriptionAsync(db);
        await RestoreCoverVersionAsync(db);
        await RestoreTopicNormalizedNameAsync(db);
        await RestoreWritingPageSetupAsync(db);
        await RestoreBookValuesAsync(db);
        await RestorePlaybackRateAsync(db);
        await RestorePreJumpColumnsAsync(db);
        await RestoreTopicKindColumnsAsync(db);
        await DropLegacyFavouriteAsync(db);
    }

    /// <summary>
    /// Rolled back past the migration, the favourite column the current model
    /// no longer writes can exist without a default; drop it so seeding works.
    /// Only where the test does not roll back again afterwards: a table rebuild
    /// in an older Down copies this column.
    /// </summary>
    public static async Task DropLegacyFavouriteAsync(NostosDbContext db)
    {
        await using var connection = new Microsoft.Data.Sqlite.SqliteConnection(db.Database.GetConnectionString()!);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT COUNT(*) FROM pragma_table_info('Books') WHERE name = 'Progress_IsFavorite'";
        if (Convert.ToInt32(await command.ExecuteScalarAsync()) > 0)
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE \"Books\" DROP COLUMN \"Progress_IsFavorite\"");
    }

    /// <summary>
    /// MoveBookValuesToWork: the book's rating, favourite and review live on the
    /// work, and every book read joins its work, so the current model needs the
    /// columns before it can read or write a book. (The favourite column this
    /// migration drops comes back with its Down.)
    /// </summary>
    public static async Task RestoreBookValuesAsync(NostosDbContext db)
    {
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Works\" ADD COLUMN \"Rating\" INTEGER NOT NULL DEFAULT 0");
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Works\" ADD COLUMN \"IsFavorite\" INTEGER NOT NULL DEFAULT 0");
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Works\" ADD COLUMN \"PersonalReview\" TEXT NULL");
        await RestoreWorkDetailsAsync(db);
    }

    /// <summary>
    /// AddWorkDetailsColumns (#1922): the book's own details live on the work,
    /// and every book read joins its work.
    /// </summary>
    public static async Task RestoreWorkDetailsAsync(NostosDbContext db)
    {
        foreach (var column in new[] { "Subtitle", "Description", "Categories", "Series", "VolumeNumber", "FirstPublished" })
            await db.Database.ExecuteSqlRawAsync($"ALTER TABLE \"Works\" ADD COLUMN \"{column}\" TEXT NULL");
    }

    /// <summary>
    /// AddPlaybackRate (issue #1441): the audiobook speed the current model
    /// reads and writes on every book.
    /// </summary>
    public static async Task RestorePlaybackRateAsync(NostosDbContext db)
    {
        // A table rebuild in an older migration (the SQLite way to drop a
        // column) recreates Books from that migration's model, without this column.
        await using var connection = new Microsoft.Data.Sqlite.SqliteConnection(db.Database.GetConnectionString()!);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT COUNT(*) FROM pragma_table_info('Books') WHERE name = 'Progress_PlaybackRate'";
        if (Convert.ToInt32(await command.ExecuteScalarAsync()) == 0)
            await db.Database.ExecuteSqlRawAsync(
                "ALTER TABLE \"Books\" ADD COLUMN \"Progress_PlaybackRate\" REAL NULL");
    }

    /// <summary>
    /// AddProgressPreJumpPlace: the transient pre-jump safety-net columns the
    /// current model reads and writes on every book. Older migration tests that
    /// roll back past it still read and write books through the current model.
    /// </summary>
    public static async Task RestorePreJumpColumnsAsync(NostosDbContext db)
    {
        foreach (var (column, ddl) in new[]
        {
            ("Progress_PreJumpLocation", "ALTER TABLE \"Books\" ADD COLUMN \"Progress_PreJumpLocation\" TEXT NULL"),
            ("Progress_PreJumpPercent", "ALTER TABLE \"Books\" ADD COLUMN \"Progress_PreJumpPercent\" INTEGER NULL"),
            ("Progress_PreJumpRecordedAt", "ALTER TABLE \"Books\" ADD COLUMN \"Progress_PreJumpRecordedAt\" TEXT NULL"),
        })
        {
            await using var connection = new Microsoft.Data.Sqlite.SqliteConnection(db.Database.GetConnectionString()!);
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = $"SELECT COUNT(*) FROM pragma_table_info('Books') WHERE name = '{column}'";
            if (Convert.ToInt32(await command.ExecuteScalarAsync()) == 0)
                await db.Database.ExecuteSqlRawAsync(ddl);
        }
    }

    /// <summary>
    /// AddWritingPageSetup (issue #1164): the export page setup the current
    /// model reads and writes on every writing.
    /// </summary>
    public static async Task RestoreWritingPageSetupAsync(NostosDbContext db) =>
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Writings\" ADD COLUMN \"PageSetup\" TEXT NULL");

    /// <summary>
    /// AddTopicNormalizedName (issue #1116): the key the current model writes
    /// on every topic it saves.
    /// </summary>
    public static async Task RestoreTopicNormalizedNameAsync(NostosDbContext db) =>
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Topics\" ADD COLUMN \"NormalizedName\" TEXT NOT NULL DEFAULT ''");

    /// <summary>
    /// AddTopicKinds (issue #1767): the kind assignment columns the current
    /// model reads and writes on every topic.
    /// </summary>
    public static async Task RestoreTopicKindColumnsAsync(NostosDbContext db)
    {
        await using var connection = new Microsoft.Data.Sqlite.SqliteConnection(db.Database.GetConnectionString()!);
        await connection.OpenAsync();
        foreach (var (column, ddl) in new[]
        {
            ("KindId", "ALTER TABLE \"Topics\" ADD COLUMN \"KindId\" TEXT NULL"),
            ("KindSource", "ALTER TABLE \"Topics\" ADD COLUMN \"KindSource\" TEXT NULL"),
        })
        {
            await using var command = connection.CreateCommand();
            command.CommandText = $"SELECT COUNT(*) FROM pragma_table_info('Topics') WHERE name = '{column}'";
            if (Convert.ToInt32(await command.ExecuteScalarAsync()) == 0)
                await db.Database.ExecuteSqlRawAsync(ddl);
        }
    }

    /// <summary>
    /// AddCoverVersion: the cover cache token the current model reads and
    /// writes on every book.
    /// </summary>
    public static async Task RestoreCoverVersionAsync(NostosDbContext db) =>
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Books\" ADD COLUMN \"FileDetails_CoverVersion\" TEXT NULL");

    /// <summary>
    /// AddNotePassages (issue #1014): the passage columns the current model
    /// reads and writes on every note.
    /// </summary>
    /// <summary>
    /// AddNoteUpdatedAt (issue #1404): the note version the current model reads
    /// and writes on every note.
    /// </summary>
    public static async Task RestoreNoteUpdatedAtAsync(NostosDbContext db) =>
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Notes\" ADD COLUMN \"UpdatedAt\" TEXT NULL");

    /// <summary>
    /// AddNoteAddedAt (issue #2001): the server-receive watermark the current
    /// model writes on every added note.
    /// </summary>
    public static async Task RestoreNoteAddedAtAsync(NostosDbContext db) =>
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Notes\" ADD COLUMN \"AddedAt\" TEXT NULL");

    public static async Task RestorePassageColumnsAsync(NostosDbContext db)
    {
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Notes\" ADD COLUMN \"Kind\" TEXT NOT NULL DEFAULT 'note'");
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Notes\" ADD COLUMN \"PassageTitle\" TEXT NULL");
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Notes\" ADD COLUMN \"PassageEnd\" TEXT NULL");
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Notes\" ADD COLUMN \"PassageHtml\" TEXT NULL");
    }

    /// <summary>
    /// AddTopicDescription: the reader's own words, which the current model
    /// reads and writes on every topic.
    /// </summary>
    public static async Task RestoreTopicDescriptionAsync(NostosDbContext db) =>
        await db.Database.ExecuteSqlRawAsync(
            "ALTER TABLE \"Topics\" ADD COLUMN \"Description\" TEXT NULL");
}
