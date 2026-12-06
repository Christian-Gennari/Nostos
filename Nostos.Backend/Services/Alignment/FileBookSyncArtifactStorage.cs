using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Nostos.Backend.Configuration;
using Nostos.Backend.Services.BookText;
using Nostos.Product.Alignment;

namespace Nostos.Backend.Services.Alignment;

/// <summary>
/// SelfHosted local-disk storage for gzipped dense sync map artifacts.
/// Stored under <c>&lt;booksRoot&gt;/&lt;textBookId&gt;/derived/sync/&lt;audioBookId&gt;/sync-map-v1.json.gz</c>,
/// which lives inside the regenerable <c>derived/</c> directory already skipped by
/// portable exports and activation recovery snapshots.
/// </summary>
public sealed class FileBookSyncArtifactStorage(
    IWebHostEnvironment environment,
    IOptions<FileStorageOptions> storageOptions) : IBookSyncArtifactStorage
{
    internal const string SyncDirectoryName = "sync";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private readonly string _root = FileStorageOptions.ResolveBooksRoot(
        environment.ContentRootPath,
        storageOptions.Value);

    public async Task<string> WriteAsync(
        Guid textBookId,
        Guid audioBookId,
        SyncMapDocument document,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(document);

        var directory = PairDirectory(textBookId, audioBookId);
        Directory.CreateDirectory(directory);

        var finalPath = Path.Combine(directory, SyncMapSchema.FileName);
        var partial = finalPath + $".partial-{Guid.NewGuid():N}";

        var jsonBytes = JsonSerializer.SerializeToUtf8Bytes(document, JsonOptions);
        var etag = Convert.ToHexString(SHA256.HashData(jsonBytes)).ToLowerInvariant();

        try
        {
            await using (var file = new FileStream(
                partial,
                FileMode.CreateNew,
                FileAccess.Write,
                FileShare.None,
                64 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan))
            await using (var gzip = new GZipStream(file, CompressionLevel.Fastest, leaveOpen: true))
            {
                await gzip.WriteAsync(jsonBytes, ct);
                await gzip.FlushAsync(ct);
            }

            File.Move(partial, finalPath, overwrite: true);
            return etag;
        }
        finally
        {
            try { if (File.Exists(partial)) File.Delete(partial); } catch { }
        }
    }

    public async Task<SyncMapDocument?> ReadAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default)
    {
        var path = Path.Combine(PairDirectory(textBookId, audioBookId), SyncMapSchema.FileName);
        if (!File.Exists(path))
            return null;

        try
        {
            await using var file = new FileStream(
                path,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                64 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan);
            await using var gzip = new GZipStream(file, CompressionMode.Decompress);
            return await JsonSerializer.DeserializeAsync<SyncMapDocument>(gzip, JsonOptions, ct);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException or InvalidDataException or JsonException)
        {
            return null;
        }
    }

    public Task DeleteAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        var directory = PairDirectory(textBookId, audioBookId);
        if (Directory.Exists(directory))
            Directory.Delete(directory, recursive: true);
        return Task.CompletedTask;
    }

    /// <summary>
    /// Deletes every map the book is part of: the maps stored under its own
    /// prefix when it is the text side, and the maps stored under other books'
    /// prefixes when it is the audio side. The layout is fixed and one level
    /// deep, so the audio side is one directory probe per book folder.
    /// </summary>
    public Task DeleteForBookAsync(
        Guid bookId,
        CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        DeleteDirectoryIfExists(Path.Combine(
            _root,
            bookId.ToString(),
            FileBookTextArtifactStorage.DerivedDirectoryName,
            SyncDirectoryName));

        if (!Directory.Exists(_root))
            return Task.CompletedTask;

        var audioName = bookId.ToString();
        foreach (var bookDirectory in Directory.EnumerateDirectories(_root))
        {
            ct.ThrowIfCancellationRequested();
            DeleteDirectoryIfExists(Path.Combine(
                bookDirectory,
                FileBookTextArtifactStorage.DerivedDirectoryName,
                SyncDirectoryName,
                audioName));
        }

        return Task.CompletedTask;
    }

    private static void DeleteDirectoryIfExists(string directory)
    {
        try
        {
            if (Directory.Exists(directory))
                Directory.Delete(directory, recursive: true);
        }
        catch (DirectoryNotFoundException)
        {
            // Removed concurrently; nothing left to delete.
        }
    }

    private string PairDirectory(Guid textBookId, Guid audioBookId) =>
        Path.Combine(
            _root,
            textBookId.ToString(),
            FileBookTextArtifactStorage.DerivedDirectoryName,
            SyncDirectoryName,
            audioBookId.ToString());
}
