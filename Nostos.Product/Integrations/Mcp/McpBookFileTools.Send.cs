using System.ComponentModel;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol;
using ModelContextProtocol.Server;
using Nostos.Backend.Services;
using Nostos.Backend.Services.BookUpload;

namespace Nostos.Backend.Integrations.Mcp;

/// <summary>
/// Sending a book's file without the model writing out its bytes (issue #2043).
/// The app announces the file, sends it with an ordinary HTTP request to
/// <see cref="McpBookFileTransferEndpoint"/>, and calls again to attach it. The
/// bytes wait in the same staging as <c>upload_book_file</c>'s pieces and are
/// published by the same code.
/// </summary>
public sealed partial class McpBookFileTools
{
    [McpServerTool(Name = "send_book_file", Title = "Send a book's file", ReadOnly = false, Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("Attaches a book file you can reach from a command line to an existing ebook or audiobook in the library, without writing its bytes into the call. Use it only when the user asks, and prefer it to `upload_book_file`. It takes two calls with the same arguments. The first answers `send_file` with a ready `curl` command: put the file's path in it and run it. Then call again, and Nostos checks the size and SHA-256 and answers `attached`. If the transfer was cut off, call again to get a command that continues it. The address is for this file only and is not something to show the user or save. If you cannot run commands, or the command cannot reach Nostos, tell the user to add the file in Nostos instead. The book must exist (its id comes from `add_book` or `list_books`). The file is an EPUB, PDF, plain text, MOBI, AZW3 or an audiobook file of at most 512 MiB. An existing file is kept unless `replace: true` is passed, which only the user's request to replace it allows; the previous file cannot be restored.")]
    public async Task<McpBookFileSend> SendBookFileAsync(
        [Description("The book's id (from `add_book` or `list_books`). It must be an ebook or audiobook entry.")] Guid bookId,
        [Description("The file's name, including its extension (.epub, .pdf, .txt, .mobi, .azw3, .mp3, .m4a or .m4b).")] string fileName,
        [Description("The file's exact size in bytes.")] long totalBytes,
        [Description("The file's SHA-256 as 64 hexadecimal characters, computed from the file (for example with `sha256sum`).")] string sha256,
        [Description("True to replace a file the book already has. Pass it only when the user asks to replace the file; the previous file cannot be restored.")] bool replace = false,
        CancellationToken cancellationToken = default)
    {
        var (book, name) = await RequireTargetAsync(bookId, fileName, cancellationToken);
        if (totalBytes is < 1 or > McpBookFileStaging.MaxFileBytes)
            throw new McpException($"'totalBytes' must be between 1 and {McpBookFileStaging.MaxFileBytes} bytes (512 MiB).");
        var digest = sha256?.Trim().ToLowerInvariant() ?? string.Empty;
        if (digest.Length != 64 || !digest.All(char.IsAsciiHexDigitLower))
            throw new McpException("'sha256' must be the file's SHA-256 as 64 hexadecimal characters.");

        var hadFile = book.FileDetails.HasFile;
        var storage = Services.GetRequiredService<IBookAssetStorage>();
        if (hadFile && await StoredFileMatchesAsync(storage, bookId, name, totalBytes, digest, cancellationToken))
        {
            return new McpBookFileSend(
                "attached", bookId, book.Title, Citations.BookUrl(bookId), name, totalBytes, totalBytes, false,
                "The file is attached to the book.");
        }

        if (hadFile && !replace)
            throw new McpException(ExistingFileKept);

        var staging = Services.GetRequiredService<McpBookFileStaging>();
        var tickets = Services.GetRequiredService<McpBookFileTickets>();
        var owner = Services.GetRequiredService<IBookUploadOwnerProvider>().GetOwnerKey();
        var file = new McpBookFileStaging.StagedMeta(name, totalBytes, digest);
        staging.SweepIdle();

        using var staged = AcquireStaging(
            staging, owner, bookId, 0, totalBytes,
            "Nostos is still receiving this file, or attaching it. Wait until that ends, then call send_book_file again.");
        if (staged.ReadMeta() != file)
        {
            staged.Stream.SetLength(0);
            await staged.WriteMetaAsync(file, cancellationToken);
        }

        if (staged.Received == totalBytes)
        {
            var actual = await HashAsync(staged.Stream, cancellationToken);
            if (!string.Equals(actual, digest, StringComparison.Ordinal))
            {
                staged.Stream.SetLength(0);
                throw new McpException(
                    $"The file Nostos received is not the one you announced: its SHA-256 is {actual}, not {digest}. Nothing was attached. Check the path and the SHA-256, then call send_book_file again to send the file from the start.");
            }

            var title = await PublishAsync(staged, bookId, book.Title, file, replace, "Call send_book_file again to retry.", "Call send_book_file again to start over.", cancellationToken);
            tickets.Revoke(owner, bookId);
            return new McpBookFileSend(
                "attached", bookId, title, Citations.BookUrl(bookId), name, totalBytes, totalBytes, hadFile,
                AttachedMessage(hadFile));
        }

        var received = staged.Received;
        var (ticket, key) = tickets.Issue(owner, bookId, file);
        var url = $"{Request.Scheme}://{Request.Host}{Request.PathBase}{McpBookFileTransferEndpoint.BasePath}/{ticket.Id}";
        var resume = received > 0 ? $"-C {received} " : string.Empty;
        var command = $"curl -sS --fail-with-body {resume}-T \"PATH_TO_FILE\" -H \"{McpBookFileTransferEndpoint.KeyHeader}: {key}\" \"{url}\"";
        return new McpBookFileSend(
            "send_file", bookId, book.Title, Citations.BookUrl(bookId), name, received, totalBytes, false,
            received > 0
                ? $"Nostos has {received} of {totalBytes} bytes. Run `command` with the file's path to send the rest, then call send_book_file again with the same arguments."
                : "Run `command` with the file's path to send the file, then call send_book_file again with the same arguments. Nothing is attached yet.",
            command,
            ticket.ExpiresAt);
    }

    private static async Task<string> HashAsync(Stream stream, CancellationToken ct)
    {
        stream.Position = 0;
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(stream, ct));
    }
}
