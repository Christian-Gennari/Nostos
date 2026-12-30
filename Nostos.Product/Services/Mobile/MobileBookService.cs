using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Library;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Services.Mobile;

/// <summary>A typed failure from a mobile book command.</summary>
public sealed record MobileBookError(string Code, string Message, int StatusCode);

/// <summary>Outcome of creating or matching a book for a paired phone.</summary>
public sealed record MobileBookCreateOutcome(
    MobileCreateBookResponse? Response,
    MobileBookError? Error);

/// <summary>
/// Mobile book creation and exact matching. Identity matching reuses the
/// library's normalizer and the book itself is created by
/// <see cref="ILibraryService"/>, so the revision bump, work roll-up and
/// receipts stay in one place.
/// </summary>
public sealed class MobileBookService(
    ICarrelDeviceDirectory directory,
    ILibraryService library,
    MobileLibraryService libraryFeed)
{
    public async Task<MobileBookCreateOutcome> CreateOrMatchAsync(
        string ownerKey,
        MobileCreateBookRequest request,
        CancellationToken ct)
    {
        var title = request.Title?.Trim();
        if (string.IsNullOrWhiteSpace(title))
            return Fail("invalid_book_identity", "Title is required.", StatusCodes.Status400BadRequest);

        string? isbn = null;
        if (!string.IsNullOrWhiteSpace(request.Isbn))
        {
            isbn = BookIdentityNormalizer.NormalizeIsbn(request.Isbn);
            if (isbn is null)
            {
                return Fail(
                    "invalid_isbn",
                    "Enter a valid ISBN-10 or ISBN-13.",
                    StatusCodes.Status400BadRequest);
            }
        }

        var author = Clean(request.Author);
        var type = ResolveBookType(request);
        var fileAttached = type != "physical" && HasFile(request);

        // Audiobooks are identified by ASIN. The phone's one ISBN field on an
        // audio file must not refuse the whole book.
        if (type == "audiobook")
            isbn = null;

        // Match by normalized ISBN or exact (title, author) before creating,
        // across all edition types, so a phone never makes a duplicate copy.
        // A file is not a duplicate: an audiobook of an ebook, or a second
        // translation, is another edition of the same book. The library's own
        // matcher decides that, as it does for the web.
        if (!fileAttached && request.EditionOf is null)
        {
            await using (var db = await directory.OpenOwnerAsync(ownerKey, ct))
            {
                Guid? matchedId = null;
                if (isbn is not null)
                {
                    matchedId = await db.Books.AsNoTracking()
                        .Where(book => book.NormalizedIsbn == isbn)
                        .OrderBy(book => book.CreatedAt)
                        .Select(book => (Guid?)book.Id)
                        .FirstOrDefaultAsync(ct);
                }

                if (matchedId is null && author is not null)
                {
                    var normalizedTitle = BookIdentityNormalizer.NormalizeTitle(title);
                    var normalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(author);
                    if (normalizedTitle.Length > 0 && normalizedAuthor.Length > 0)
                    {
                        var candidates = await db.Books.AsNoTracking()
                            .OrderBy(book => book.CreatedAt)
                            .Select(book => new { book.Id, book.Title, book.Author })
                            .ToListAsync(ct);
                        matchedId = candidates
                            .FirstOrDefault(book =>
                                BookIdentityNormalizer.NormalizeTitle(book.Title) == normalizedTitle
                                && BookIdentityNormalizer.NormalizeAuthor(book.Author) == normalizedAuthor)
                            ?.Id;
                    }
                }

                if (matchedId is { } found)
                    return await ResultForAsync(ownerKey, found, matched: true, ct);
            }
        }

        var result = await library.CreateOrMatchBookAsync(
            new LibraryCreateBookRequest(
                "mobile",
                $"mobile-book-{request.ClientId ?? Guid.NewGuid():N}",
                type,
                title,
                Subtitle: Clean(request.Subtitle),
                Author: author,
                Narrator: Clean(request.Narrator),
                Description: Clean(request.Description),
                Isbn: isbn,
                Publisher: Clean(request.Publisher),
                PublishedDate: Clean(request.PublishedDate),
                PageCount: request.PageCount is > 0 ? request.PageCount : null,
                Language: Clean(request.Language),
                Series: Clean(request.Series),
                VolumeNumber: Clean(request.Volume),
                FileAttached: fileAttached,
                EditionOfBookId: request.EditionOf),
            strictConfirmation: false,
            ct);

        var errorCode = result.Data switch
        {
            LibraryErrorDto error => error.Code,
            LibraryConfirmationErrorDto confirmation => confirmation.Code,
            _ => null,
        };
        if (errorCode is not null)
        {
            var status = errorCode is "duplicate_identifier" or "identity_conflict"
                ? StatusCodes.Status409Conflict
                : errorCode == "book_not_found"
                    ? StatusCodes.Status404NotFound
                    : errorCode.StartsWith("invalid_", StringComparison.Ordinal)
                        ? StatusCodes.Status400BadRequest
                        : StatusCodes.Status422UnprocessableEntity;
            return Fail(errorCode, result.Reply, status);
        }

        if (result.Data is not LibraryCreateOrMatchResultDto outcome || outcome.BookId is not { } bookId)
            return Fail("book_create_failed", "Could not create the book.", StatusCodes.Status500InternalServerError);

        return await ResultForAsync(ownerKey, bookId, matched: outcome.Outcome == "matched", ct);
    }

    private async Task<MobileBookCreateOutcome> ResultForAsync(
        string ownerKey,
        Guid bookId,
        bool matched,
        CancellationToken ct)
    {
        var book = await libraryFeed.GetBookAsync(ownerKey, bookId, ct);
        if (book is null)
            return Fail("book_not_found", "Book not found.", StatusCodes.Status404NotFound);
        return new MobileBookCreateOutcome(
            new MobileCreateBookResponse(matched, book.Id, book),
            null);
    }

    private static MobileBookCreateOutcome Fail(string code, string message, int status) =>
        new(null, new MobileBookError(code, message, status));

    private static string ResolveBookType(MobileCreateBookRequest request)
    {
        foreach (var value in new[] { request.MediaType, request.Format, request.Type })
        {
            var token = value?.Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(token))
                continue;
            if (token is "audiobook" or "audio" or "m4b" or "m4a" or "mp3")
                return "audiobook";
            if (token is "physical" or "paper" or "paperback" or "hardcover" or "print")
                return "physical";
            if (token is "ebook" or "epub" or "pdf" or "digital")
                return "ebook";
        }

        return "ebook";
    }

    /// <summary>
    /// Whether an upload follows. Phones from before <c>file_attached</c> name
    /// the file's format and its media type together; a paper book has neither.
    /// </summary>
    private static bool HasFile(MobileCreateBookRequest request) =>
        request.FileAttached
        ?? (!string.IsNullOrWhiteSpace(request.MediaType)
            && request.Format?.Trim().ToLowerInvariant() is "epub" or "pdf" or "m4b" or "m4a" or "mp3");

    private static string? Clean(string? value)
    {
        var trimmed = value?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed;
    }
}
