using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Nostos.Backend.Integrations.Mcp;

/// <summary>
/// Local scratch space for a book file sent over MCP in base64 pieces
/// (issue #1973). One directory per (owner, book) holds the bytes received so
/// far and the file's name and total size. Opening <c>file.part</c> with
/// <see cref="FileShare.None"/> for the whole call is the lock, so two pieces
/// can never write the same staging at once.
/// </summary>
internal sealed class McpBookFileStaging
{
    /// <summary>Largest decoded piece one MCP call may send.</summary>
    public const int MaxPieceBytes = 4 * 1024 * 1024;

    /// <summary>Largest book file MCP accepts.</summary>
    public const long MaxFileBytes = 512L * 1024 * 1024;

    /// <summary>How many unfinished files one connection may stage at once.</summary>
    public const int MaxStagedUploadsPerOwner = 2;

    /// <summary>How long an untouched staging directory is kept.</summary>
    public static readonly TimeSpan IdleLifetime = TimeSpan.FromHours(24);

    private const string PartFileName = "file.part";
    private const string MetaFileName = "upload.json";

    private readonly string _root;

    public McpBookFileStaging(string? root = null)
    {
        _root = root ?? Path.Combine(Path.GetTempPath(), "nostos-mcp-uploads");
    }

    public string Root => _root;

    /// <summary>The staging directory for one (owner, book); never names a client string.</summary>
    public string UploadDirectory(string ownerKey, Guid bookId) =>
        Path.Combine(OwnerDirectory(ownerKey), Sha256Hex(ownerKey + "\n" + bookId.ToString("N")));

    private string OwnerDirectory(string ownerKey) =>
        Path.Combine(_root, Sha256Hex(ownerKey));

    private static string Sha256Hex(string value) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    /// <summary>Opens an existing staging file with the lock held, or null when there is none.</summary>
    public StagedUpload? TryOpen(string ownerKey, Guid bookId)
    {
        var directory = UploadDirectory(ownerKey, bookId);
        var part = Path.Combine(directory, PartFileName);
        try
        {
            var stream = new FileStream(
                part, FileMode.Open, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.Asynchronous);
            return new StagedUpload(directory, stream);
        }
        catch (FileNotFoundException)
        {
            return null;
        }
        catch (DirectoryNotFoundException)
        {
            return null;
        }
    }

    /// <summary>Creates the staging directory when needed and opens its file with the lock held.</summary>
    public StagedUpload OpenOrCreate(string ownerKey, Guid bookId)
    {
        var directory = UploadDirectory(ownerKey, bookId);
        var part = Path.Combine(directory, PartFileName);
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                Directory.CreateDirectory(directory);
                var stream = new FileStream(
                    part, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.Asynchronous);
                return new StagedUpload(directory, stream);
            }
            catch (DirectoryNotFoundException)
            {
                // Another call removed the staging between the create and the open.
            }
            catch (FileNotFoundException)
            {
                // Same race on a platform that reports the missing directory differently.
            }
        }

        throw new IOException("Could not open the upload staging directory.");
    }

    /// <summary>How many staging directories this owner has, other than <paramref name="exceptDirectory"/>.</summary>
    public int CountStaged(string ownerKey, string? exceptDirectory = null)
    {
        var ownerDirectory = OwnerDirectory(ownerKey);
        if (!Directory.Exists(ownerDirectory))
            return 0;

        var count = 0;
        var except = exceptDirectory is null ? null : Path.GetFullPath(exceptDirectory);
        try
        {
            foreach (var directory in Directory.EnumerateDirectories(ownerDirectory))
            {
                if (except is not null && string.Equals(Path.GetFullPath(directory), except, StringComparison.Ordinal))
                    continue;
                count++;
            }
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }

        return count;
    }

    /// <summary>Whether the volume holding the staging root has room for another file.</summary>
    public bool HasRoomFor(long totalBytes)
    {
        try
        {
            var pathRoot = Path.GetPathRoot(Path.GetFullPath(_root));
            if (string.IsNullOrEmpty(pathRoot))
                return true;
            return new DriveInfo(pathRoot).AvailableFreeSpace >= totalBytes;
        }
        catch (IOException)
        {
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return true;
        }
        catch (ArgumentException)
        {
            return true;
        }
    }

    /// <summary>
    /// Removes staging directories idle for longer than <see cref="IdleLifetime"/>.
    /// Best effort: a directory an active call holds the lock on is left alone,
    /// and nothing here ever fails the caller.
    /// </summary>
    public int SweepIdle()
    {
        var swept = 0;
        try
        {
            if (!Directory.Exists(_root))
                return 0;

            var cutoff = DateTime.UtcNow - IdleLifetime;
            foreach (var ownerDirectory in Directory.EnumerateDirectories(_root))
            {
                foreach (var uploadDirectory in Directory.EnumerateDirectories(ownerDirectory))
                {
                    try
                    {
                        var part = Path.Combine(uploadDirectory, PartFileName);
                        var meta = Path.Combine(uploadDirectory, MetaFileName);
                        var stamp = File.Exists(part) ? File.GetLastWriteTimeUtc(part)
                            : File.Exists(meta) ? File.GetLastWriteTimeUtc(meta)
                            : Directory.GetLastWriteTimeUtc(uploadDirectory);
                        if (stamp > cutoff)
                            continue;
                        if (TryDeleteLocked(uploadDirectory, part, meta))
                            swept++;
                    }
                    catch (IOException)
                    {
                    }
                    catch (UnauthorizedAccessException)
                    {
                    }
                }
            }
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }

        return swept;
    }

    private static bool TryDeleteLocked(string uploadDirectory, string part, string meta)
    {
        FileStream? lease = null;
        try
        {
            if (File.Exists(part))
                lease = new FileStream(part, FileMode.Open, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.None);
            else if (!File.Exists(meta))
            {
                try { Directory.Delete(uploadDirectory); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                return !Directory.Exists(uploadDirectory);
            }

            try { File.Delete(meta); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            try { File.Delete(part); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            try { Directory.Delete(uploadDirectory); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return !Directory.Exists(uploadDirectory);
        }
        catch (IOException)
        {
            // An active call holds the lock.
            return false;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
        finally
        {
            lease?.Dispose();
        }
    }

    public sealed record StagedMeta(string FileName, long TotalBytes);

    /// <summary>An open staging directory; disposing releases the lock on <c>file.part</c>.</summary>
    public sealed class StagedUpload : IDisposable
    {
        private readonly string _directory;
        private readonly string _partPath;
        private readonly string _metaPath;

        internal StagedUpload(string directory, FileStream stream)
        {
            _directory = directory;
            _partPath = Path.Combine(directory, PartFileName);
            _metaPath = Path.Combine(directory, MetaFileName);
            Stream = stream;
        }

        public FileStream Stream { get; }

        public long Received => Stream.Length;

        public StagedMeta? ReadMeta()
        {
            try
            {
                if (!File.Exists(_metaPath))
                    return null;
                var meta = JsonSerializer.Deserialize<StagedMeta>(File.ReadAllText(_metaPath), NostosMcp.Json);
                return meta is { TotalBytes: > 0 } && !string.IsNullOrEmpty(meta.FileName) ? meta : null;
            }
            catch (IOException)
            {
                return null;
            }
            catch (JsonException)
            {
                return null;
            }
            catch (UnauthorizedAccessException)
            {
                return null;
            }
        }

        public async Task WriteMetaAsync(string fileName, long totalBytes, CancellationToken ct)
        {
            var json = JsonSerializer.Serialize(new StagedMeta(fileName, totalBytes), NostosMcp.Json);
            await File.WriteAllTextAsync(_metaPath, json, ct);
        }

        /// <summary>Removes the staged bytes and metadata while this call still holds the lock.</summary>
        public void Delete()
        {
            try { File.Delete(_metaPath); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            try { File.Delete(_partPath); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            try { Directory.Delete(_directory); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        public void Dispose() => Stream.Dispose();
    }
}
