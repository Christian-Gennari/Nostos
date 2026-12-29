using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Nostos.Backend.Integrations.Mcp;

/// <summary>
/// Local scratch space for a book file sent over MCP, in base64 pieces
/// (issue #1973) or as one HTTP transfer (issue #2043). One directory per (owner, book) holds the bytes received so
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

    /// <summary>
    /// How long an unfinished upload keeps its place when the owner starts
    /// another one: an app cannot cancel a file it gave up on, so after this
    /// the oldest one makes room.
    /// </summary>
    public static readonly TimeSpan AbandonedAfter = TimeSpan.FromMinutes(15);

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
            // The call that held the lock may have finished and removed the file
            // between this open and its lock: that file is gone, not staged.
            if (File.Exists(part))
                return new StagedUpload(directory, stream);
            stream.Dispose();
            return null;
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
                CreatePrivateDirectory(directory);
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

    /// <summary>
    /// Makes a place for one more upload: true when the owner is under the
    /// limit, or when the oldest unfinished one was abandoned and is removed.
    /// </summary>
    public bool TryMakePlace(string ownerKey, string directory)
    {
        if (CountStaged(ownerKey, directory) < MaxStagedUploadsPerOwner)
            return true;

        try
        {
            var oldest = Directory.EnumerateDirectories(OwnerDirectory(ownerKey))
                .Where(other => !string.Equals(Path.GetFullPath(other), Path.GetFullPath(directory), StringComparison.Ordinal))
                .Select(other => (Path: other, Touched: LastTouchedUtc(other)))
                .MinBy(other => other.Touched);
            return oldest.Path is not null
                && oldest.Touched <= DateTime.UtcNow - AbandonedAfter
                && TryDeleteLocked(oldest.Path);
        }
        catch (IOException)
        {
            return false;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static DateTime LastTouchedUtc(string uploadDirectory)
    {
        var part = Path.Combine(uploadDirectory, PartFileName);
        return File.Exists(part) ? File.GetLastWriteTimeUtc(part) : Directory.GetLastWriteTimeUtc(uploadDirectory);
    }

    /// <summary>The temp folder is shared on many systems, and a book is the owner's own: only this process's user may read it.</summary>
    private static void CreatePrivateDirectory(string path)
    {
        if (OperatingSystem.IsWindows())
            Directory.CreateDirectory(path);
        else
            Directory.CreateDirectory(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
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
            // The folder itself, not the path's root: temp is often its own volume.
            CreatePrivateDirectory(_root);
            return new DriveInfo(Path.GetFullPath(_root)).AvailableFreeSpace >= totalBytes;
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
                        if (LastTouchedUtc(uploadDirectory) > cutoff)
                            continue;
                        if (TryDeleteLocked(uploadDirectory))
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

    /// <summary>Removes a staging directory unless an active call holds its lock.</summary>
    private static bool TryDeleteLocked(string uploadDirectory)
    {
        try
        {
            using (var upload = new StagedUpload(uploadDirectory, new FileStream(
                Path.Combine(uploadDirectory, PartFileName),
                FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None, 1, FileOptions.None)))
            {
                upload.Delete();
            }

            return !Directory.Exists(uploadDirectory);
        }
        catch (IOException)
        {
            return false;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
    }

    /// <summary>
    /// What the staged bytes are to become. <see cref="Sha256"/> is set when the
    /// app announced the whole file (<c>send_book_file</c>) and null for base64 pieces.
    /// </summary>
    public sealed record StagedMeta(string FileName, long TotalBytes, string? Sha256 = null);

    /// <summary>An open staging directory; disposing releases the lock on <c>file.part</c>.</summary>
    public sealed class StagedUpload : IDisposable
    {
        private readonly string _directory;
        private readonly string _partPath;
        private readonly string _metaPath;
        private bool _deleted;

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

        public async Task WriteMetaAsync(StagedMeta meta, CancellationToken ct)
        {
            var json = JsonSerializer.Serialize(meta, NostosMcp.Json);
            await File.WriteAllTextAsync(_metaPath, json, ct);
        }

        /// <summary>
        /// Removes the staged bytes and metadata while this call still holds the
        /// lock. Windows cannot delete an open file, so there the rest goes when
        /// the lock is released.
        /// </summary>
        public void Delete()
        {
            _deleted = true;
            DeleteFiles();
        }

        public void Dispose()
        {
            Stream.Dispose();
            if (_deleted && OperatingSystem.IsWindows())
                DeleteFiles();
        }

        private void DeleteFiles()
        {
            try
            {
                File.Delete(_metaPath);
                File.Delete(_partPath);
                Directory.Delete(_directory);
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
