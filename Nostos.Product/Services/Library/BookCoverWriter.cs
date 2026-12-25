using Nostos.Backend.Data.Interfaces;
using Nostos.Product.Http;

namespace Nostos.Backend.Services.Library;

public enum BookCoverWriteStatus
{
    Saved,
    BookNotFound,
    TooLarge,
    InvalidType,
}

public sealed record BookCoverWriteResult(
    BookCoverWriteStatus Status,
    string? ErrorMessage = null,
    string? CoverVersion = null);

public enum BookCoverDeleteStatus
{
    Deleted,
    CoverNotFound,
    BookNotFound,
}

/// <summary>
/// Saves or removes a book's cover through storage and the book repository.
/// The REST multipart upload and the paired-phone raw-body upload both call
/// these methods so size limits, format checks and the cover version update
/// stay in one place.
/// </summary>
public static class BookCoverWriter
{
    public static async Task<BookCoverWriteResult> SaveAsync(
        Guid bookId,
        IBookRepository repo,
        IBookAssetStorage storage,
        Stream content,
        string? contentType,
        string fileName,
        long? declaredLength,
        CancellationToken ct)
    {
        var book = await repo.GetByIdAsync(bookId, ct);
        if (book is null)
            return new BookCoverWriteResult(BookCoverWriteStatus.BookNotFound, "Book not found.");

        if (declaredLength is > NostosProductRequestLimits.MaxCoverUploadBytes)
            return new BookCoverWriteResult(
                BookCoverWriteStatus.TooLarge,
                $"The cover exceeds the {NostosProductRequestLimits.MaxCoverUploadBytes} byte limit.");

        if (!BookAssetFormats.IsAllowedCoverUpload(contentType ?? string.Empty, fileName))
        {
            return new BookCoverWriteResult(
                BookCoverWriteStatus.InvalidType,
                "Cover file type does not match a supported PNG, JPEG or WebP filename.");
        }

        // Copy once with the ceiling enforced while reading, so a missing or
        // dishonest Content-Length cannot stream an unbounded body into storage.
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        long total = 0;
        int read;
        while ((read = await content.ReadAsync(chunk, ct)) > 0)
        {
            total += read;
            if (total > NostosProductRequestLimits.MaxCoverUploadBytes)
            {
                return new BookCoverWriteResult(
                    BookCoverWriteStatus.TooLarge,
                    $"The cover exceeds the {NostosProductRequestLimits.MaxCoverUploadBytes} byte limit.");
            }
            await buffer.WriteAsync(chunk.AsMemory(0, read), ct);
        }

        buffer.Position = 0;
        await storage.SaveBookCoverAsync(bookId, buffer, fileName, ct);

        var ext = Path.GetExtension(fileName).ToLowerInvariant();
        book.FileDetails.SetCover($"cover{ext}");
        await repo.UpdateAsync(book, ct);

        return new BookCoverWriteResult(
            BookCoverWriteStatus.Saved,
            CoverVersion: book.FileDetails.CoverVersion);
    }

    public static async Task<(BookCoverDeleteStatus Status, string? ErrorMessage)> DeleteAsync(
        Guid bookId,
        IBookRepository repo,
        IBookAssetStorage storage,
        CancellationToken ct)
    {
        var book = await repo.GetByIdAsync(bookId, ct);
        if (book is null)
            return (BookCoverDeleteStatus.BookNotFound, "Book not found.");

        if (!await storage.DeleteCoverAsync(bookId, ct))
            return (BookCoverDeleteStatus.CoverNotFound, "Cover not found.");

        book.FileDetails.SetCover(null);
        await repo.UpdateAsync(book, ct);
        return (BookCoverDeleteStatus.Deleted, null);
    }
}
