using System.Buffers;
using System.ComponentModel;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using ModelContextProtocol;
using ModelContextProtocol.Server;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.BookUpload;
using Nostos.Shared.Enums;

namespace Nostos.Backend.Integrations.Mcp;

/// <summary>
/// Attaching a book's file over MCP (issue #1973). The bytes cross the tool as
/// base64 pieces and are staged locally until the file is complete; publishing
/// then runs the app's own <see cref="BookUploadService"/>, so validation,
/// enrichment, storage, indexing and quota are unchanged.
/// </summary>
[McpServerToolType]
public sealed partial class McpBookFileTools(IHttpContextAccessor http) : NostosMcpTool(http)
{
    private const string ExistingFileKept =
        "This book already has a file, so the existing file was kept. Pass `replace: true` only when the user asks to replace it; the previous file cannot be restored.";

    private const int MaxBase64Chars = ((McpBookFileStaging.MaxPieceBytes + 2) / 3) * 4;

    [McpServerTool(Name = "upload_book_file", Title = "Upload a book's file", ReadOnly = false, Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("Uploads a book's file as base64 and attaches it to an existing ebook or audiobook in the library. It is for programs that encode the file themselves: do not write out a file's base64 yourself, because it is slow and one wrong character damages the book. Use `send_book_file` instead, or tell the user to add the file in Nostos. Use it only when the user asks. The book must exist (its id comes from `add_book` or `list_books`) and be an ebook or audiobook entry. The file is an EPUB, PDF, plain text, MOBI, AZW3 or an audiobook file. A small file goes in one call with `data` holding the whole base64 file; a larger file goes in pieces: pass `offset` and `totalBytes`, and continue each time at the `nextOffset` from the previous result. An existing file is kept unless `replace: true` is passed, which only the user's request to replace it allows; the previous file cannot be restored.")]
    public async Task<McpBookFileUpload> UploadBookFileAsync(
        [Description("The book's id (from `add_book` or `list_books`). It must be an ebook or audiobook entry.")] Guid bookId,
        [Description("The file's name, including its extension (.epub, .pdf, .txt, .mobi, .azw3, .mp3, .m4a or .m4b). Keep the same name for every piece.")] string fileName,
        [Description("The base64 bytes of the file, or of this piece when sending in parts. At most 4 MiB decoded per call.")] string data,
        [Description("Byte offset where this piece starts. Omit or pass 0 for the first piece; otherwise pass the `nextOffset` from the previous result.")] long offset = 0,
        [Description("The whole file's size in bytes. Leave out when the whole file fits in one call. Required with `offset` greater than 0; keep it the same for every piece.")] long? totalBytes = null,
        [Description("True to replace a file the book already has. Pass it only when the user asks to replace the file; the previous file cannot be restored.")] bool replace = false,
        CancellationToken cancellationToken = default)
    {
        var (book, name) = await RequireTargetAsync(bookId, fileName, cancellationToken);

        if (offset < 0)
            throw new McpException("'offset' must be 0 or more.");
        if (offset > 0 && totalBytes is null)
            throw new McpException("'totalBytes' is required when 'offset' is greater than 0. Send the same totalBytes you sent from offset 0.");
        if (totalBytes is < 1 or > McpBookFileStaging.MaxFileBytes)
            throw new McpException($"'totalBytes' must be between 1 and {McpBookFileStaging.MaxFileBytes} bytes (512 MiB).");

        var piece = DecodePiece(data, out var pieceLength);
        try
        {
            var pieceBytes = (long)pieceLength;
            var effectiveTotal = offset == 0 && totalBytes is null ? pieceBytes : totalBytes!.Value;
            if (effectiveTotal < 1 || effectiveTotal > McpBookFileStaging.MaxFileBytes)
                throw new McpException($"The file must be between 1 and {McpBookFileStaging.MaxFileBytes} bytes (512 MiB).");
            if (offset + pieceBytes > effectiveTotal)
                throw new McpException($"This piece runs past the end of the file: offset {offset} plus {pieceBytes} bytes is more than totalBytes {effectiveTotal}. Nothing was saved from it.");

            // A one-call upload resent after it succeeded finds the staging gone
            // and the book holding these exact bytes: answer attached again.
            var storage = Services.GetRequiredService<IBookAssetStorage>();
            if (book.FileDetails.HasFile
                && offset == 0
                && (totalBytes is null || totalBytes == pieceBytes)
                && await StoredFileMatchesAsync(
                    storage, bookId, name, pieceBytes,
                    Convert.ToHexStringLower(SHA256.HashData(piece.AsSpan(0, pieceLength))), cancellationToken))
            {
                return new McpBookFileUpload(
                    "attached",
                    bookId,
                    book.Title,
                    Citations.BookUrl(bookId),
                    name,
                    effectiveTotal,
                    effectiveTotal,
                    null,
                    false,
                    "The file is already attached to the book; nothing was uploaded again.");
            }

            if (book.FileDetails.HasFile && !replace)
                throw new McpException(ExistingFileKept);

            var staging = Services.GetRequiredService<McpBookFileStaging>();
            var owner = Services.GetRequiredService<IBookUploadOwnerProvider>().GetOwnerKey();
            if (offset == 0)
                staging.SweepIdle();

            var staged = AcquireStaging(
                staging, owner, bookId, offset, effectiveTotal,
                "Another piece of this file is being received. Send this piece again in a moment.");
            using var lease = staged;

            var hadFile = book.FileDetails.HasFile;
            return await StageAndMaybePublishAsync(
                staged,
                bookId,
                book.Title,
                name,
                piece,
                pieceLength,
                offset,
                effectiveTotal,
                replace,
                hadFile,
                cancellationToken);
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(piece);
        }
    }

    /// <summary>The book and the clean file name, once both may take an upload.</summary>
    private async Task<(BookModel Book, string FileName)> RequireTargetAsync(Guid bookId, string? fileName, CancellationToken cancellationToken)
    {
        if (Services.GetService<BookUploadService>() is null
            || Services.GetService<IBookUploadOwnerProvider>() is null)
        {
            throw new McpException("This Nostos server cannot accept book file uploads.");
        }

        var repo = Services.GetRequiredService<IBookRepository>();
        var book = await repo.GetByIdAsync(bookId, cancellationToken)
            ?? throw new McpException("No book in the library has that id.");
        if (book is PhysicalBookModel)
            throw new McpException("This is a paper book, so it cannot hold a file. Add an ebook or audiobook entry for it.");
        if (book.Status is BookStatus.Downloading or BookStatus.Transcoding)
            throw new McpException("This book is still importing. Wait until it finishes before uploading a file.");

        var name = fileName?.Trim() ?? string.Empty;
        if (name.Length == 0)
            throw new McpException("'fileName' is required.");
        if (name.Length > 255 || name.IndexOfAny(['/', '\\', '\0']) >= 0)
            throw new McpException("The file name is not valid: it must be one name of at most 255 characters, with no path separators.");
        if (!BookAssetFormats.IsAllowedUpload("application/octet-stream", name))
            throw new McpException("This file type cannot be uploaded as a book. Use EPUB, PDF, TXT, MOBI, AZW3, MP3, M4A or M4B.");

        return (book, name);
    }

    private McpBookFileStaging.StagedUpload AcquireStaging(
        McpBookFileStaging staging,
        string owner,
        Guid bookId,
        long offset,
        long totalBytes,
        string busy)
    {
        if (offset == 0)
        {
            if (!staging.HasRoomFor(totalBytes))
                throw new McpException("There is not enough free storage on the Nostos server for this file. Nothing was staged.");
        }

        McpBookFileStaging.StagedUpload? existing;
        try
        {
            existing = staging.TryOpen(owner, bookId);
        }
        catch (IOException)
        {
            throw new McpException(busy);
        }

        if (existing is not null)
            return existing;

        if (offset > 0)
            throw new McpException("Nostos has 0 bytes of this file. Send from offset 0.");

        var directory = staging.UploadDirectory(owner, bookId);
        if (!staging.TryMakePlace(owner, directory))
        {
            throw new McpException(
                $"This connection already has {McpBookFileStaging.MaxStagedUploadsPerOwner} unfinished book file uploads. Finish one of them first, or try again in 15 minutes.");
        }

        try
        {
            return staging.OpenOrCreate(owner, bookId);
        }
        catch (IOException)
        {
            throw new McpException(busy);
        }
    }

    private async Task<McpBookFileUpload> StageAndMaybePublishAsync(
        McpBookFileStaging.StagedUpload staged,
        Guid bookId,
        string title,
        string fileName,
        byte[] piece,
        int pieceLength,
        long offset,
        long totalBytes,
        bool replace,
        bool hadFile,
        CancellationToken ct)
    {
        var file = new McpBookFileStaging.StagedMeta(fileName, totalBytes);
        var received = staged.Received;
        var meta = staged.ReadMeta();

        if (offset == 0 && received > 0)
        {
            if (meta == file
                && pieceLength <= received
                && await RangeEqualsAsync(staged.Stream, 0, piece, pieceLength, ct))
            {
                if (received == totalBytes)
                    return await PublishPiecesAsync();
                return Receiving(bookId, title, fileName, received, totalBytes);
            }

            await staged.WriteMetaAsync(file, ct);
            await WritePieceAsync(staged.Stream, 0, startOver: true, piece, pieceLength, ct);
            if (pieceLength == totalBytes)
                return await PublishPiecesAsync();
            return Receiving(bookId, title, fileName, pieceLength, totalBytes);
        }

        if (offset == 0)
        {
            await staged.WriteMetaAsync(file, ct);
            await WritePieceAsync(staged.Stream, 0, startOver: received > 0, piece, pieceLength, ct);
            if (pieceLength == totalBytes)
                return await PublishPiecesAsync();
            return Receiving(bookId, title, fileName, pieceLength, totalBytes);
        }

        if (meta is null || received == 0)
            throw new McpException("Nostos has 0 bytes of this file. Send from offset 0.");
        if (meta != file)
        {
            throw new McpException(
                "The fileName or totalBytes differs from the upload already in progress. Start again from offset 0.");
        }

        if (offset == received)
        {
            await WritePieceAsync(staged.Stream, received, startOver: false, piece, pieceLength, ct);
            received += pieceLength;
        }
        else if (offset < received)
        {
            if (offset + pieceLength > received
                || !await RangeEqualsAsync(staged.Stream, offset, piece, pieceLength, ct))
            {
                throw new McpException(
                    $"This piece does not match the bytes Nostos has. Nostos has {received} of {totalBytes} bytes; send from offset {received}, or from 0 to start over.");
            }
        }
        else
        {
            throw new McpException($"Nostos has {received} of {totalBytes} bytes of this file. Send from offset {received}.");
        }

        if (received == totalBytes)
            return await PublishPiecesAsync();
        return Receiving(bookId, title, fileName, received, totalBytes);

        async Task<McpBookFileUpload> PublishPiecesAsync()
        {
            var currentTitle = await PublishAsync(
                staged, bookId, title, file, replace, "Send the last piece again.", "Start again from offset 0.", ct);
            return new McpBookFileUpload(
                "attached", bookId, currentTitle, Citations.BookUrl(bookId), fileName, totalBytes, totalBytes, null, hadFile,
                AttachedMessage(hadFile));
        }
    }

    private static string AttachedMessage(bool hadFile) => hadFile
        ? "The file is attached to the book and replaced the previous file, which cannot be restored."
        : "The file is attached to the book.";

    /// <summary>
    /// Publishes the complete staged file through the app's own upload and
    /// removes the staging; returns the book's title. <paramref name="retry"/>
    /// and <paramref name="restart"/> are how this caller tries again.
    /// </summary>
    private async Task<string> PublishAsync(
        McpBookFileStaging.StagedUpload staged,
        Guid bookId,
        string title,
        McpBookFileStaging.StagedMeta file,
        bool replace,
        string retry,
        string restart,
        CancellationToken ct)
    {
        var uploads = Services.GetRequiredService<BookUploadService>();
        var logger = Services.GetRequiredService<ILogger<McpBookFileTools>>();
        try
        {
            var sha256 = file.Sha256 ?? await HashAsync(staged.Stream, ct);

            // Another file already being published by the app must not be
            // discarded by CreateOrResumeAsync: ask the user to finish it there.
            var current = await uploads.GetCurrentAsync(bookId, ct);
            if (current is not null
                && current.ExpiresAtUtc > DateTimeOffset.UtcNow
                && !string.Equals(current.FileSha256, sha256, StringComparison.OrdinalIgnoreCase))
            {
                throw new McpException("An upload for this book is already in progress in Nostos. Finish or cancel it there first.");
            }

            var (status, _) = await uploads.CreateOrResumeAsync(
                bookId,
                new BookUploadCreateRequest(
                    file.TotalBytes,
                    file.FileName,
                    "application/octet-stream",
                    sha256,
                    "nostos-mcp"),
                ct,
                replace);

            var alreadyReceived = status.ReceivedParts.ToHashSet();
            for (var partIndex = 0; partIndex < status.TotalChunks; partIndex++)
            {
                ct.ThrowIfCancellationRequested();
                if (alreadyReceived.Contains(partIndex))
                    continue;

                var start = (long)partIndex * status.ChunkSize;
                var length = (int)Math.Min(status.ChunkSize, status.TotalBytes - start);
                if (length <= 0)
                    throw new IOException("The upload reported a part outside the file.");

                var buffer = ArrayPool<byte>.Shared.Rent(length);
                try
                {
                    staged.Stream.Position = start;
                    await ReadExactlyAsync(staged.Stream, buffer.AsMemory(0, length), ct);
                    var partSha = Convert.ToHexStringLower(SHA256.HashData(buffer.AsSpan(0, length)));
                    using var body = new MemoryStream(buffer, 0, length, writable: false);
                    await uploads.UploadPartAsync(
                        bookId,
                        status.SessionId,
                        partIndex,
                        start,
                        start + length - 1,
                        status.TotalBytes,
                        partSha,
                        body,
                        ct);
                }
                finally
                {
                    ArrayPool<byte>.Shared.Return(buffer);
                }
            }

            await uploads.CompleteAsync(bookId, status.SessionId, ct);
        }
        catch (BookUploadException exception)
        {
            if (exception.Code is BookUploadException.InvalidFile
                or BookUploadException.UnsupportedType
                or BookUploadException.FileHashMismatch)
            {
                staged.Delete();
            }

            throw new McpException(MessageFor(exception, retry, restart));
        }
        catch (McpException)
        {
            throw;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception exception)
        {
            logger.LogWarning(
                "Saving the MCP book file upload for book {BookId} failed. Exception type {ExceptionType}; details suppressed.",
                bookId,
                exception.GetType().Name);
            throw new McpException("Nostos could not save the file, and there may be no storage left. Nothing was attached. " + retry);
        }

        staged.Delete();
        var repo = Services.GetRequiredService<IBookRepository>();
        return (await repo.GetByIdAsync(bookId, ct))?.Title ?? title;
    }

    private McpBookFileUpload Receiving(Guid bookId, string title, string fileName, long received, long totalBytes) =>
        new(
            "receiving",
            bookId,
            title,
            Citations.BookUrl(bookId),
            fileName,
            received,
            totalBytes,
            received,
            false,
            $"Received {received} of {totalBytes} bytes. Send the next piece with offset {received}, the same fileName and totalBytes.");

    private static string MessageFor(BookUploadException exception, string retry, string restart) => exception.Code switch
    {
        BookUploadException.InvalidFile => exception.Message,
        BookUploadException.UnsupportedType => "This file type cannot be uploaded as a book.",
        BookUploadException.FileHashMismatch => "The finished file did not match its checksum. " + restart,
        BookUploadException.BookNotFound => "No book in the library has that id.",
        BookUploadException.BookHasFile => ExistingFileKept,
        BookUploadException.StorageExhausted => "There is not enough free storage on the Nostos server for this file.",
        BookUploadException.InProgress => "This book is still importing or another upload is in progress. Wait until it finishes. " + retry,
        BookUploadException.Expired => "The upload session expired. " + restart,
        BookUploadException.PartConflict => "A different part of this file was already received. " + restart,
        BookUploadException.PartHashMismatch => "A piece of the file did not match its checksum. " + retry,
        BookUploadException.PartRangeInvalid => "A piece did not match the file's range. " + retry,
        BookUploadException.InvalidRequest => "The upload request was not valid.",
        BookUploadException.InvalidState => "The upload could not continue in its current state. " + retry,
        BookUploadException.NotFound => "The upload session was not found. " + retry,
        _ => "Nostos could not save the file. " + retry,
    };

    private static byte[] DecodePiece(string? data, out int length)
    {
        if (data is null)
            throw new McpException("'data' is required: the base64 bytes of the file or piece.");

        var nonWhitespace = 0;
        foreach (var ch in data)
        {
            if (!char.IsWhiteSpace(ch))
                nonWhitespace++;
        }

        if (nonWhitespace > MaxBase64Chars)
            throw new McpException("This piece is larger than 4 MiB. Send the file in smaller pieces.");

        var buffer = ArrayPool<byte>.Shared.Rent(MaxBase64Chars / 4 * 3);
        if (!Convert.TryFromBase64String(data, buffer, out length))
        {
            ArrayPool<byte>.Shared.Return(buffer);
            throw new McpException("'data' is not valid base64.");
        }

        if (length > McpBookFileStaging.MaxPieceBytes)
        {
            ArrayPool<byte>.Shared.Return(buffer);
            throw new McpException("This piece is larger than 4 MiB. Send the file in smaller pieces.");
        }

        if (length == 0)
        {
            ArrayPool<byte>.Shared.Return(buffer);
            throw new McpException("This piece is empty. A book file must have at least one byte.");
        }

        return buffer;
    }

    private static async Task<bool> StoredFileMatchesAsync(
        IBookAssetStorage storage,
        Guid bookId,
        string fileName,
        long length,
        string sha256,
        CancellationToken ct)
    {
        var info = await storage.GetBookFileInfoAsync(bookId, ct);
        if (info is null
            || info.Length != length
            || !string.Equals(Path.GetExtension(info.FileName), Path.GetExtension(fileName), StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        await using var stored = await storage.OpenBookFileAsync(bookId, ct: ct);
        if (stored is null)
            return false;

        var storedHash = Convert.ToHexStringLower(await SHA256.HashDataAsync(stored.Content, ct));
        return string.Equals(sha256, storedHash, StringComparison.Ordinal);
    }

    private static async Task<bool> RangeEqualsAsync(
        FileStream stream,
        long position,
        byte[] piece,
        int length,
        CancellationToken ct)
    {
        if (position < 0 || position + length > stream.Length)
            return false;

        stream.Position = position;
        var buffer = ArrayPool<byte>.Shared.Rent(81920);
        try
        {
            var compared = 0;
            while (compared < length)
            {
                var take = Math.Min(buffer.Length, length - compared);
                var read = await stream.ReadAsync(buffer.AsMemory(0, take), ct);
                if (read != take)
                    return false;
                if (!buffer.AsSpan(0, read).SequenceEqual(piece.AsSpan(compared, read)))
                    return false;
                compared += read;
            }

            return true;
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    private static async Task WritePieceAsync(
        FileStream stream,
        long position,
        bool startOver,
        byte[] piece,
        int length,
        CancellationToken ct)
    {
        var oldLength = stream.Length;
        try
        {
            if (startOver)
                stream.SetLength(0);
            stream.Position = position;
            await stream.WriteAsync(piece.AsMemory(0, length), ct);
            await stream.FlushAsync(ct);
        }
        catch (Exception exception)
        {
            try
            {
                // A start over already dropped the old bytes: growing the file
                // back would count zeros as received.
                stream.SetLength(startOver ? 0 : oldLength);
                await stream.FlushAsync(CancellationToken.None);
            }
            catch (IOException)
            {
            }
            catch (UnauthorizedAccessException)
            {
            }

            if (exception is OperationCanceledException)
                throw;
            throw new McpException("Nostos could not keep this piece, and there may be no space left on the server. Nothing was saved from it. Send it again to retry.");
        }
    }

    private static async Task ReadExactlyAsync(FileStream stream, Memory<byte> destination, CancellationToken ct)
    {
        var total = 0;
        while (total < destination.Length)
        {
            var read = await stream.ReadAsync(destination[total..], ct);
            if (read == 0)
                throw new IOException("The staged file is shorter than expected.");
            total += read;
        }
    }
}
