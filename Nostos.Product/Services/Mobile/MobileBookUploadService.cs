using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Data.Repositories;
using Nostos.Backend.Providers.Acquisition;
using Nostos.Backend.Services.BookUpload;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Notes;
using Nostos.Product.BookText;
using Nostos.Product.Storage;
using Nostos.Shared.Enums;

namespace Nostos.Backend.Services.Mobile;

public sealed class MobileUploadException(
    string code,
    string message,
    int statusCode,
    long? currentOffset = null) : Exception(message)
{
    public string Code { get; } = code;

    public int StatusCode { get; } = statusCode;

    public long? CurrentOffset { get; } = currentOffset;
}

public sealed record MobileUploadSession(
    Guid UploadId,
    Guid BookId,
    string FileName,
    long TotalBytes,
    long Offset,
    string? Sha256);

/// <summary>
/// Owner-scoped resumable book-file uploads for paired phones. Bytes are staged
/// under a directory derived from the owner key; each PATCH verifies the
/// Upload-Offset before appending, and completion validates the finished file
/// and publishes it through the server's book-file commit service.
/// </summary>
public sealed class MobileBookUploadService(
    ICarrelDeviceDirectory directory,
    IBookAssetStorage storage,
    IProductScratchStorage scratch,
    MediaMetadataService metadataService,
    IBookTextIngestionScheduler textScheduler,
    IBookTrackStorage? trackStorage = null,
    BookAnchorMaintenanceService? anchorMaintenance = null,
    BookFileMutationGate? mutationGate = null)
{
    private const string MetaFileName = "meta.json";
    private const string DataFileName = "data";
    private const string ResultsDirectoryName = "mobile-upload-results";
    private static readonly TimeSpan ResultLifetime = TimeSpan.FromDays(2);
    private static readonly ConcurrentDictionary<Guid, SemaphoreSlim> Locks = new();
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public async Task<MobileUploadSession> CreateAsync(
        string ownerKey,
        Guid bookId,
        MobileUploadCreateRequest? request,
        bool replace,
        CancellationToken ct)
    {
        if (request is null)
            throw Invalid("The upload request is missing.");

        var fileName = ValidateFileName(request.FileName);
        if (request.TotalBytes <= 0)
            throw Invalid("This file is empty.", "book_upload_invalid_file");
        if (request.TotalBytes > BookUploadLimits.MaxBookBytes)
            throw new MobileUploadException(
                "book_upload_invalid_request",
                "This file is larger than the server accepts.",
                StatusCodes.Status413PayloadTooLarge);
        if (!BookAssetFormats.IsAllowedUpload(request.ContentType ?? "application/octet-stream", fileName))
            throw Unsupported();
        var sha = NormalizeSha(request.Sha256);
        if (request.Sha256 is not null && sha is null)
            throw Invalid("sha256 must be 64 hexadecimal characters.");

        await EnsureBookAcceptsAsync(ownerKey, bookId, replace, ct);

        var uploadId = Guid.NewGuid();
        var dir = SessionDirectory(ownerKey, uploadId);
        Directory.CreateDirectory(dir);
        var meta = new UploadMeta(bookId, fileName, request.ContentType, request.TotalBytes, sha, replace);
        await File.WriteAllTextAsync(
            Path.Combine(dir, MetaFileName),
            JsonSerializer.Serialize(meta, JsonOptions),
            ct);
        await File.WriteAllBytesAsync(Path.Combine(dir, DataFileName), [], ct);
        return new MobileUploadSession(uploadId, bookId, fileName, meta.TotalBytes, 0, meta.Sha256);
    }

    public async Task<MobileUploadSession> GetAsync(
        string ownerKey,
        Guid bookId,
        Guid uploadId,
        CancellationToken ct)
    {
        if (ReadResult(ownerKey, bookId, uploadId) is { } finished)
            return new MobileUploadSession(
                uploadId, bookId, finished.FileName, finished.Bytes, finished.Bytes, finished.Sha256);

        var (meta, dataPath) = ReadSession(ownerKey, uploadId);
        if (meta.BookId != bookId)
            throw NotFound();
        var offset = File.Exists(dataPath) ? new FileInfo(dataPath).Length : 0;
        await Task.CompletedTask;
        return new MobileUploadSession(uploadId, bookId, meta.FileName, meta.TotalBytes, offset, meta.Sha256);
    }

    public async Task<MobileUploadSession> AppendAsync(
        string ownerKey,
        Guid bookId,
        Guid uploadId,
        long offset,
        long? contentLength,
        Stream body,
        CancellationToken ct)
    {
        var gate = Locks.GetOrAdd(uploadId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            var (meta, dataPath) = ReadSession(ownerKey, uploadId);
            if (meta.BookId != bookId)
                throw NotFound();

            var current = File.Exists(dataPath) ? new FileInfo(dataPath).Length : 0;
            if (offset < 0 || offset != current)
            {
                throw new MobileUploadException(
                    "upload_offset_mismatch",
                    $"Upload-Offset must equal the current offset ({current}).",
                    StatusCodes.Status409Conflict,
                    current);
            }

            var remaining = meta.TotalBytes - current;
            if (contentLength is { } declared && declared > remaining)
            {
                throw new MobileUploadException(
                    "book_upload_invalid_request",
                    "The chunk is larger than the upload's remaining bytes.",
                    StatusCodes.Status413PayloadTooLarge,
                    current);
            }

            long written = 0;
            await using (var target = new FileStream(
                dataPath, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read,
                81920, FileOptions.Asynchronous))
            {
                target.SetLength(current);
                target.Position = current;
                var buffer = new byte[81920];
                int read;
                try
                {
                    while ((read = await body.ReadAsync(buffer, ct)) != 0)
                    {
                        if (written + read > remaining)
                        {
                            throw new MobileUploadException(
                                "book_upload_invalid_request",
                                "The chunk is larger than the upload's remaining bytes.",
                                StatusCodes.Status413PayloadTooLarge,
                                current);
                        }
                        await target.WriteAsync(buffer.AsMemory(0, read), ct);
                        written += read;
                    }
                }
                catch
                {
                    target.SetLength(current);
                    throw;
                }
                await target.FlushAsync(ct);
            }

            var next = current + written;
            return new MobileUploadSession(uploadId, bookId, meta.FileName, meta.TotalBytes, next, meta.Sha256);
        }
        finally
        {
            gate.Release();
        }
    }

    /// <summary>
    /// Publishes the finished file. Hashing and storing a long audiobook can
    /// outlast the phone's request or a proxy in front of the server, so once
    /// every byte is here the work no longer stops when the caller goes away,
    /// and its answer is kept: a repeated call waits for the first one and gets
    /// the same result instead of a missing session and a second upload.
    /// </summary>
    public async Task<MobileUploadCompleteResponse> CompleteAsync(
        string ownerKey,
        Guid bookId,
        Guid uploadId,
        CancellationToken ct)
    {
        var gate = Locks.GetOrAdd(uploadId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (ReadResult(ownerKey, bookId, uploadId) is { } finished)
                return finished;
            var (meta, dataPath) = ReadSession(ownerKey, uploadId);
            if (meta.BookId != bookId)
                throw NotFound();

            var length = File.Exists(dataPath) ? new FileInfo(dataPath).Length : 0;
            if (length != meta.TotalBytes)
            {
                throw new MobileUploadException(
                    "upload_incomplete",
                    $"The upload has {length} of {meta.TotalBytes} bytes.",
                    StatusCodes.Status409Conflict,
                    length);
            }

            var work = CancellationToken.None;
            var sha = await ComputeSha256Async(dataPath, work);
            if (meta.Sha256 is not null
                && !string.Equals(meta.Sha256, sha, StringComparison.OrdinalIgnoreCase))
            {
                DeleteSession(ownerKey, uploadId);
                throw new MobileUploadException(
                    "book_upload_file_hash_mismatch",
                    "The finished file did not match its checksum.",
                    StatusCodes.Status422UnprocessableEntity);
            }

            string? invalid;
            await using (var stream = new FileStream(
                dataPath, FileMode.Open, FileAccess.Read, FileShare.Read,
                81920, FileOptions.Asynchronous | FileOptions.SequentialScan))
            {
                invalid = BookFileValidator.Validate(stream, meta.FileName);
            }
            if (invalid is not null)
            {
                DeleteSession(ownerKey, uploadId);
                throw new MobileUploadException(
                    "book_upload_invalid_file",
                    invalid,
                    StatusCodes.Status400BadRequest);
            }

            var response = await CommitAsync(ownerKey, bookId, uploadId, meta, dataPath, sha, work);
            await KeepResultAsync(ownerKey, uploadId, response);
            DeleteSession(ownerKey, uploadId);
            return response;
        }
        finally
        {
            gate.Release();
            Locks.TryRemove(uploadId, out _);
        }
    }

    public async Task<MobileUploadCompleteResponse> PutSingleAsync(
        string ownerKey,
        Guid bookId,
        string? rawFileName,
        string? contentType,
        Stream body,
        bool replace,
        CancellationToken ct)
    {
        var fileName = ValidateFileName(rawFileName);
        if (!BookAssetFormats.IsAllowedUpload(contentType ?? "application/octet-stream", fileName))
            throw Unsupported();
        await EnsureBookAcceptsAsync(ownerKey, bookId, replace, ct);

        var uploadId = Guid.NewGuid();
        var dir = SessionDirectory(ownerKey, uploadId);
        Directory.CreateDirectory(dir);
        var dataPath = Path.Combine(dir, DataFileName);
        try
        {
            long written = 0;
            await using (var target = new FileStream(
                dataPath, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                81920, FileOptions.Asynchronous))
            {
                var buffer = new byte[81920];
                int read;
                while ((read = await body.ReadAsync(buffer, ct)) != 0)
                {
                    written += read;
                    if (written > BookUploadLimits.MaxBookBytes)
                    {
                        throw new MobileUploadException(
                            "book_upload_invalid_request",
                            "This file is larger than the server accepts.",
                            StatusCodes.Status413PayloadTooLarge);
                    }
                    await target.WriteAsync(buffer.AsMemory(0, read), ct);
                }
                await target.FlushAsync(ct);
            }

            if (written == 0)
                throw Invalid("This file is empty.", "book_upload_invalid_file");

            string? invalid;
            await using (var probe = new FileStream(
                dataPath, FileMode.Open, FileAccess.Read, FileShare.Read,
                81920, FileOptions.Asynchronous | FileOptions.SequentialScan))
            {
                invalid = BookFileValidator.Validate(probe, fileName);
            }
            if (invalid is not null)
                throw Invalid(invalid, "book_upload_invalid_file");

            var sha = await ComputeSha256Async(dataPath, ct);
            var meta = new UploadMeta(bookId, fileName, contentType, written, sha, replace);
            return await CommitAsync(ownerKey, bookId, uploadId, meta, dataPath, sha, ct);
        }
        finally
        {
            DeleteDirectory(dir);
        }
    }

    public void Delete(string ownerKey, Guid uploadId)
    {
        var dir = SessionDirectory(ownerKey, uploadId);
        DeleteDirectory(dir);
    }

    private async Task<MobileUploadCompleteResponse> CommitAsync(
        string ownerKey,
        Guid bookId,
        Guid uploadId,
        UploadMeta meta,
        string dataPath,
        string sha,
        CancellationToken ct)
    {
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var book = await db.Books.SingleOrDefaultAsync(candidate => candidate.Id == bookId, ct)
            ?? throw new MobileUploadException(
                "book_upload_book_not_found",
                "The book was not found.",
                StatusCodes.Status404NotFound);
        EnsureBookAccepts(book, meta.Replace);

        IDisposable? lease = null;
        if (mutationGate is not null)
        {
            lease = mutationGate.TryEnter(bookId)
                ?? throw new MobileUploadException(
                    "book_upload_in_progress",
                    "This book's current import or upload must finish first.",
                    StatusCodes.Status409Conflict);
        }

        try
        {
            var commit = new BookFileCommit(
                new BookRepository(db),
                storage,
                metadataService,
                textScheduler,
                trackStorage,
                anchorMaintenance);
            await commit.CommitStreamAsync(
                book,
                () => new FileStream(
                    dataPath, FileMode.Open, FileAccess.Read, FileShare.Read,
                    81920, FileOptions.Asynchronous | FileOptions.SequentialScan),
                meta.FileName,
                ct);
        }
        finally
        {
            lease?.Dispose();
        }

        var storedName = $"book{Path.GetExtension(meta.FileName).ToLowerInvariant()}";
        return new MobileUploadCompleteResponse(
            uploadId.ToString("D"),
            bookId.ToString("D"),
            storedName,
            meta.TotalBytes,
            sha,
            true);
    }

    private async Task EnsureBookAcceptsAsync(
        string ownerKey,
        Guid bookId,
        bool replace,
        CancellationToken ct)
    {
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var book = await db.Books.AsNoTracking()
            .Where(candidate => candidate.Id == bookId)
            .Select(candidate => new
            {
                IsPhysical = candidate is PhysicalBookModel,
                candidate.Status,
                candidate.FileDetails.HasFile,
            })
            .SingleOrDefaultAsync(ct);
        if (book is null)
        {
            throw new MobileUploadException(
                "book_upload_book_not_found",
                "The book was not found.",
                StatusCodes.Status404NotFound);
        }
        if (book.IsPhysical)
            throw Invalid("Physical books are metadata-only. Add the digital file as a separate edition.");
        if (book.Status is BookStatus.Downloading or BookStatus.Transcoding)
            throw new MobileUploadException(
                "book_upload_in_progress",
                "This book is still importing. Wait until it finishes before uploading a file.",
                StatusCodes.Status409Conflict);
        if (book.HasFile && !replace)
            throw new MobileUploadException(
                "book_has_file",
                "This book already has a file. Ask to replace it to upload a new one.",
                StatusCodes.Status409Conflict);
    }

    private static void EnsureBookAccepts(BookModel book, bool replace)
    {
        if (book is PhysicalBookModel)
            throw Invalid("Physical books are metadata-only. Add the digital file as a separate edition.");
        if (book.Status is BookStatus.Downloading or BookStatus.Transcoding)
            throw new MobileUploadException(
                "book_upload_in_progress",
                "This book is still importing. Wait until it finishes before uploading a file.",
                StatusCodes.Status409Conflict);
        if (book.FileDetails.HasFile && !replace)
            throw new MobileUploadException(
                "book_has_file",
                "This book already has a file. Ask to replace it to upload a new one.",
                StatusCodes.Status409Conflict);
    }

    private (UploadMeta Meta, string DataPath) ReadSession(string ownerKey, Guid uploadId)
    {
        var dir = SessionDirectory(ownerKey, uploadId);
        var metaPath = Path.Combine(dir, MetaFileName);
        if (!File.Exists(metaPath))
            throw NotFound();
        UploadMeta? meta;
        try
        {
            meta = JsonSerializer.Deserialize<UploadMeta>(
                File.ReadAllText(metaPath),
                JsonOptions);
        }
        catch (JsonException)
        {
            throw NotFound();
        }
        if (meta is null)
            throw NotFound();
        return (meta, Path.Combine(dir, DataFileName));
    }

    private MobileUploadCompleteResponse? ReadResult(string ownerKey, Guid bookId, Guid uploadId)
    {
        var path = ResultPath(ownerKey, uploadId);
        if (!File.Exists(path))
            return null;
        try
        {
            var result = JsonSerializer.Deserialize<MobileUploadCompleteResponse>(
                File.ReadAllText(path),
                JsonOptions);
            return Guid.TryParse(result?.BookId, out var id) && id == bookId ? result : null;
        }
        catch (Exception exception) when (exception is JsonException or IOException)
        {
            return null;
        }
    }

    /// <summary>
    /// Keeps the small answer outside the session folders: a host may count
    /// those as open uploads, and a finished one must free its place. Clears
    /// answers nobody needs any more. The file is already published here, so a
    /// failure to write the answer must not fail the upload.
    /// </summary>
    private async Task KeepResultAsync(
        string ownerKey,
        Guid uploadId,
        MobileUploadCompleteResponse response)
    {
        try
        {
            var path = ResultPath(ownerKey, uploadId);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var temp = path + ".tmp";
            await File.WriteAllTextAsync(temp, JsonSerializer.Serialize(response, JsonOptions));
            File.Move(temp, path, overwrite: true);

            var keepUntil = DateTime.UtcNow - ResultLifetime;
            foreach (var old in Directory.EnumerateFiles(
                Path.Combine(scratch.Root, ResultsDirectoryName), "*", SearchOption.AllDirectories))
            {
                if (File.GetLastWriteTimeUtc(old) < keepUntil)
                    File.Delete(old);
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
        }
    }

    private string ResultPath(string ownerKey, Guid uploadId) =>
        Path.Combine(
            scratch.Root,
            ResultsDirectoryName,
            OwnerToken(ownerKey),
            uploadId.ToString("N") + ".json");

    private void DeleteSession(string ownerKey, Guid uploadId) =>
        DeleteDirectory(SessionDirectory(ownerKey, uploadId));

    private static void DeleteDirectory(string path)
    {
        try
        {
            if (Directory.Exists(path))
                Directory.Delete(path, recursive: true);
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }

    private string SessionDirectory(string ownerKey, Guid uploadId) =>
        Path.Combine(
            scratch.Root,
            "mobile-uploads",
            OwnerToken(ownerKey),
            uploadId.ToString("N"));

    private static string OwnerToken(string ownerKey) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(ownerKey)))[..32];

    private static string ValidateFileName(string? raw)
    {
        var fileName = raw?.Trim() ?? string.Empty;
        if (fileName.Length is 0 or > 255
            || !string.Equals(fileName, Path.GetFileName(fileName), StringComparison.Ordinal)
            || fileName.Contains('\\', StringComparison.Ordinal))
        {
            throw Invalid("file_name must be a bare file name.");
        }
        return fileName;
    }

    private static string? NormalizeSha(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        var trimmed = value.Trim().ToLowerInvariant();
        return trimmed.Length == 64 && trimmed.All(Uri.IsHexDigit) ? trimmed : null;
    }

    private static async Task<string> ComputeSha256Async(string path, CancellationToken ct)
    {
        await using var stream = new FileStream(
            path, FileMode.Open, FileAccess.Read, FileShare.Read,
            81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
        var hash = await SHA256.HashDataAsync(stream, ct);
        return Convert.ToHexStringLower(hash);
    }

    private static MobileUploadException Invalid(string message, string code = "book_upload_invalid_request") =>
        new(code, message, StatusCodes.Status400BadRequest);

    private static MobileUploadException Unsupported() =>
        new(
            "book_upload_unsupported_type",
            "This file type cannot be uploaded as a book.",
            StatusCodes.Status400BadRequest);

    private static MobileUploadException NotFound() =>
        new(
            "book_upload_not_found",
            "The upload session was not found.",
            StatusCodes.Status404NotFound);

    private sealed record UploadMeta(
        Guid BookId,
        string FileName,
        string? ContentType,
        long TotalBytes,
        string? Sha256,
        bool Replace);
}
