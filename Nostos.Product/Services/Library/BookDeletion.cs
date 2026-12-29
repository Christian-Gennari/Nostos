using Nostos.Backend.Services.BookUpload;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Services.Library;

/// <summary>
/// Deletes a book through the canonical library service and then removes the
/// files, derived text and sync artifacts that belonged to it. The REST delete
/// and the paired-phone delete both call this one method so their clean-up
/// cannot drift apart.
/// </summary>
public static class BookDeletion
{
    public static async Task<LibraryCommandResultDto> DeleteAsync(
        Guid bookId,
        ILibraryService library,
        IBookAssetStorage storage,
        IBookTextLifecycle bookText,
        IBookSyncArtifactStorage syncArtifacts,
        BookUploadService? uploads,
        CancellationToken ct)
    {
        // An unfinished resumable upload would otherwise keep staging bytes
        // for a row that no longer exists.
        if (uploads is not null)
            await uploads.DiscardForBookAsync(bookId, ct);

        var result = await library.DeleteBookAsync(bookId, ct);
        if (result.Data is LibraryErrorDto or LibraryConfirmationErrorDto)
            return result;

        await bookText.DeleteAsync(bookId, ct);
        // Read-along maps live under the text book's prefix, so an
        // audiobook's maps are outside its own folder and would outlive it
        // without this.
        await syncArtifacts.DeleteForBookAsync(bookId, ct);
        await storage.DeleteBookFilesAsync(bookId, ct);
        return result;
    }
}
