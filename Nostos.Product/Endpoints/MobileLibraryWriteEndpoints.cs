using System.Globalization;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Services;
using Nostos.Backend.Services.BookUpload;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Ruelle;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Http;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1</c> write routes for the library: edit and delete a
/// book, write and remove its cover, create/update/delete collections, and
/// link/unlink editions. Every service is resolved inside
/// <see cref="IMobileOwnerScopeRunner"/> for the device token's owner; each
/// book answer comes back through <see cref="MobileLibraryService"/> so it has
/// the same shape as the library feed.
/// </summary>
internal static class MobileLibraryWriteEndpoints
{
    internal static void MapMobileLibraryWriteRoutes(this RouteGroupBuilder group)
    {
        group.MapPatch("/books/{bookId}", async (
            string bookId,
            MobileBookUpdateRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            DateTime? finishedAt = null;
            if (request.FinishedAt is not null)
            {
                if (string.IsNullOrWhiteSpace(request.FinishedAt)
                    || !DateTimeOffset.TryParse(
                        request.FinishedAt,
                        CultureInfo.InvariantCulture,
                        DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                        out var parsedFinishedAt))
                {
                    return CompanionProtocolEndpoints.BadRequest(
                        "finished_at must be an ISO-8601 UTC timestamp");
                }
                finishedAt = parsedFinishedAt.UtcDateTime;
            }

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var library = sp.GetRequiredService<ILibraryService>();
                var result = await library.UpdateBookAsync(
                    new LibraryUpdateBookRequest(
                        "mobile",
                        $"mobile-book-update-{Guid.NewGuid():N}",
                        id,
                        Title: request.Title,
                        Subtitle: request.Subtitle,
                        Author: request.Author,
                        Editor: request.Editor,
                        Translator: request.Translator,
                        Narrator: request.Narrator,
                        Description: request.Description,
                        Isbn: request.Isbn,
                        Asin: request.Asin,
                        Publisher: request.Publisher,
                        PlaceOfPublication: request.PlaceOfPublication,
                        PublishedDate: request.PublishedDate,
                        Edition: request.Edition,
                        PageCount: request.PageCount,
                        Language: request.Language,
                        Categories: request.Categories,
                        Series: request.Series,
                        VolumeNumber: request.Volume,
                        CollectionIds: request.CollectionIds,
                        Rating: request.Rating,
                        IsFavorite: request.Favourite,
                        PersonalReview: request.PersonalReview,
                        FinishedAt: finishedAt,
                        IsFinished: request.IsFinished,
                        EditionRating: request.EditionRating,
                        EditionReview: request.EditionReview,
                        FirstPublished: request.FirstPublished,
                        EditionDescription: request.EditionDescription,
                        EditionSubtitle: request.EditionSubtitle),
                    token);
                if (MobileWriteResults.LibraryError(result) is { } error)
                    return error;
                return await BookResultAsync(sp, ownerKey, id, token);
            }, ct);
        });

        group.MapDelete("/books/{bookId}", async (
            string bookId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var result = await BookDeletion.DeleteAsync(
                    id,
                    sp.GetRequiredService<ILibraryService>(),
                    sp.GetRequiredService<IBookAssetStorage>(),
                    sp.GetRequiredService<IBookTextLifecycle>(),
                    sp.GetRequiredService<IBookSyncArtifactStorage>(),
                    sp.GetService<BookUploadService>(),
                    token);
                if (MobileWriteResults.LibraryError(result) is { } error)
                    return MobileWriteResults.IsLibraryError(result, "book_not_found")
                        ? Results.NoContent()
                        : error;
                return Results.NoContent();
            }, ct);
        });

        group.MapPut("/books/{bookId}/cover", async (
            string bookId,
            HttpRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            if (request.ContentLength is > NostosProductRequestLimits.MaxCoverRequestBytes)
                return MobileWriteResults.Error(
                    StatusCodes.Status413PayloadTooLarge,
                    "The cover exceeds the request size limit.");

            var bodySize = request.HttpContext.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if (bodySize is { IsReadOnly: false })
                bodySize.MaxRequestBodySize = NostosProductRequestLimits.MaxCoverRequestBytes;

            var contentType = request.ContentType;
            var mediaType = contentType?.Split(';')[0].Trim().ToLowerInvariant();
            var fileName = mediaType switch
            {
                "image/png" => "cover.png",
                "image/jpeg" => "cover.jpg",
                "image/webp" => "cover.webp",
                _ => null,
            };
            if (fileName is null)
            {
                return CompanionProtocolEndpoints.BadRequest(
                    "Content-Type must be image/png, image/jpeg or image/webp");
            }

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await BookCoverWriter.SaveAsync(
                    id,
                    sp.GetRequiredService<IBookRepository>(),
                    sp.GetRequiredService<IBookAssetStorage>(),
                    request.Body,
                    contentType,
                    fileName,
                    request.ContentLength,
                    token);
                if (outcome.Status != BookCoverWriteStatus.Saved)
                {
                    var status = outcome.Status switch
                    {
                        BookCoverWriteStatus.BookNotFound => StatusCodes.Status404NotFound,
                        BookCoverWriteStatus.TooLarge => StatusCodes.Status413PayloadTooLarge,
                        _ => StatusCodes.Status400BadRequest,
                    };
                    return MobileWriteResults.Error(status, outcome.ErrorMessage ?? "cover could not be saved");
                }
                return await BookResultAsync(sp, ownerKey, id, token);
            }, ct);
        });

        group.MapDelete("/books/{bookId}/cover", async (
            string bookId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await BookCoverWriter.DeleteAsync(
                    id,
                    sp.GetRequiredService<IBookRepository>(),
                    sp.GetRequiredService<IBookAssetStorage>(),
                    token);
                if (outcome.Status == BookCoverDeleteStatus.BookNotFound)
                    return CompanionProtocolEndpoints.NotFound("book not found");
                // A cover that is already gone still answers the book, so a
                // phone retrying the delete ends in the same state.
                return await BookResultAsync(sp, ownerKey, id, token);
            }, ct);
        });

        group.MapPost("/collections", async (
            MobileCollectionCreateRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");
            if (request.Id == Guid.Empty)
                return CompanionProtocolEndpoints.BadRequest("invalid collection id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var library = sp.GetRequiredService<ILibraryService>();
                if (request.Id is { } requestedId)
                {
                    var existing = await library.GetCollectionAsync(requestedId, token);
                    if (existing.Data is CollectionDto existingCollection)
                        return Results.Ok(ToMobileCollection(existingCollection));
                }

                var result = await library.CreateCollectionAsync(
                    new LibraryCreateCollectionRequest(
                        "mobile",
                        $"mobile-collection-create-{Guid.NewGuid():N}",
                        request.Name ?? string.Empty,
                        request.ParentId,
                        request.Id),
                    token);
                if (MobileWriteResults.LibraryError(result) is { } error)
                    return error;

                var collection = (CollectionDto)result.Data!;
                return Results.Created(
                    $"{MobileProtocolEndpoints.Route}/collections/{collection.Id:D}",
                    ToMobileCollection(collection));
            }, ct);
        });

        group.MapPut("/collections/{collectionId}", async (
            string collectionId,
            MobileCollectionUpdateRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(collectionId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid collection id");
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var library = sp.GetRequiredService<ILibraryService>();
                var result = await library.UpdateCollectionAsync(
                    "mobile",
                    $"mobile-collection-update-{Guid.NewGuid():N}",
                    id,
                    request.Name ?? string.Empty,
                    request.ParentId,
                    token);
                if (MobileWriteResults.LibraryError(result) is { } error)
                    return error;
                return Results.Ok(ToMobileCollection((CollectionDto)result.Data!));
            }, ct);
        });

        group.MapDelete("/collections/{collectionId}", async (
            string collectionId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(collectionId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid collection id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var library = sp.GetRequiredService<ILibraryService>();
                var result = await library.DeleteCollectionAsync(
                    new LibraryDeleteCollectionRequest(
                        "mobile",
                        $"mobile-collection-delete-{Guid.NewGuid():N}",
                        id,
                        Confirm: true),
                    token);
                if (MobileWriteResults.LibraryError(result) is { } error)
                    return MobileWriteResults.IsLibraryError(result, "collection_not_found")
                        ? Results.NoContent()
                        : error;
                return Results.NoContent();
            }, ct);
        });

        group.MapPost("/books/{bookId}/work/link", async (
            string bookId,
            MobileWorkLinkRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");
            if (request?.TargetBookId is not { } targetBookId || targetBookId == Guid.Empty)
                return CompanionProtocolEndpoints.BadRequest("target_book_id is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var library = sp.GetRequiredService<ILibraryService>();
                var result = await library.LinkWorkAsync(
                    new LibraryLinkWorkRequest(
                        "mobile",
                        $"mobile-work-link-{Guid.NewGuid():N}",
                        id,
                        targetBookId),
                    token);
                if (MobileWriteResults.LibraryError(result) is { } error)
                    return error;
                return await BookResultAsync(sp, ownerKey, id, token);
            }, ct);
        });

        group.MapPost("/books/{bookId}/work/unlink", async (
            string bookId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var library = sp.GetRequiredService<ILibraryService>();
                var result = await library.UnlinkWorkAsync(
                    new LibraryUnlinkWorkRequest(
                        "mobile",
                        $"mobile-work-unlink-{Guid.NewGuid():N}",
                        id),
                    token);
                if (MobileWriteResults.LibraryError(result) is { } error)
                    return error;
                return await BookResultAsync(sp, ownerKey, id, token);
            }, ct);
        });

        group.MapGet("/books/{bookId}/work/suggestions", async (
            string bookId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var library = sp.GetRequiredService<ILibraryService>();
                var suggestions = await library.FindEditionSuggestionsAsync(id, token);
                var feed = sp.GetRequiredService<MobileLibraryService>();
                var books = new List<MobileLibraryBookDto>(suggestions.Count);
                foreach (var suggestion in suggestions)
                {
                    if (await feed.GetBookAsync(ownerKey, suggestion.Id, token) is { } book)
                        books.Add(book);
                }
                return Results.Ok(new MobileWorkSuggestionsResponse(books));
            }, ct);
        });
    }

    private static async Task<IResult> BookResultAsync(
        IServiceProvider services,
        string ownerKey,
        Guid bookId,
        CancellationToken ct)
    {
        var feed = services.GetRequiredService<MobileLibraryService>();
        var book = await feed.GetBookAsync(ownerKey, bookId, ct);
        return book is null
            ? CompanionProtocolEndpoints.NotFound("book not found")
            : Results.Ok(book);
    }

    private static MobileCollectionDto ToMobileCollection(CollectionDto collection) =>
        new(
            collection.Id.ToString("D"),
            collection.Name,
            collection.ParentId?.ToString("D"));
}
