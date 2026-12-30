using System.Text.Json;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Backend.Services;
using Nostos.Backend.Services.BookUpload;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Library.Imports;
using Nostos.Shared.Dtos;
using Nostos.Shared.Enums;
using Nostos.Product.Composition;
using Nostos.Product.Http;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Backend.Providers.Acquisition;

namespace Nostos.Backend.Endpoints;

public static class BooksEndpoints
{
    // Covers are replaceable at a fixed URL, so the browser must revalidate
    // them on every use: a max-age let it keep showing the previous cover
    // for a day after a replace. The ETag is derived from the stored file,
    // so an unchanged cover still costs only a 304.
    private const string CoverCacheControl = "private, no-cache";

    // A URL carrying ?v= (BookDto.CoverVersion) names one version of the
    // cover: a replace moves the book to a new version and so to a new URL,
    // and the old one is never shown again. That URL can be cached for good,
    // which spares a revalidation round trip per cover per view.
    private const string VersionedCoverCacheControl = "private, max-age=31536000, immutable";

    private static string CoverCacheControlFor(HttpContext http) =>
        string.IsNullOrEmpty(http.Request.Query["v"]) ? CoverCacheControl : VersionedCoverCacheControl;

    public static IEndpointRouteBuilder MapBooksEndpoints(
        this IEndpointRouteBuilder routes,
        NostosProductEndpointPolicies? policies = null)
    {
        policies ??= NostosProductEndpointPolicies.None;

        var group = routes.MapGroup("/api/books");
        var uploadGroup = string.IsNullOrWhiteSpace(policies.ExpensiveMutationRateLimitPolicy)
            ? group
            : routes.MapGroup("/api/books")
                .RequireRateLimiting(policies.ExpensiveMutationRateLimitPolicy);
        var metadataGroup = string.IsNullOrWhiteSpace(policies.ProviderFetchRateLimitPolicy)
            ? group
            : routes.MapGroup("/api/books")
                .RequireRateLimiting(policies.ProviderFetchRateLimitPolicy);

        // GET all books
        group.MapGet(
            "/",
            async (
                ILibraryService library,
                string? filter,
                string? sort,
                string? search,
                int? page,
                int? pageSize,
                Guid? collectionId,
                bool? groupByWork,
                string? format,
                HttpResponse httpResponse,
                CancellationToken ct
            ) =>
            {
                // A larger pageSize is clamped, not rejected; the body reports
                // the effective size and this header the ceiling.
                httpResponse.Headers["X-Max-Page-Size"] = LibraryReadService.MaxPageSize.ToString();
                Enum.TryParse<BookFilter>(filter, true, out var filterEnum);
                Enum.TryParse<BookSort>(sort, true, out var sortEnum);

                var result = await library.ListBooksAsync(
                    filterEnum, sortEnum, search, page ?? 1, pageSize ?? 20,
                    collectionId, groupByWork, format, ct);

                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // GET aggregate status counts for the library sidebar
        group.MapGet(
            "/status-counts",
            async (ILibraryService library, CancellationToken ct) =>
            {
                var result = await library.GetStatusCountsAsync(ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // GET one
        group.MapGet(
            "/{id}",
            async (Guid id, ILibraryService library, CancellationToken ct) =>
            {
                var result = await library.GetBookAsync(id, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // CREATE (create-or-match, legacy permissive semantics: ambiguity
        // creates rather than asking; exact matches return the existing book)
        group.MapPost(
            "/",
            async (CreateBookDto dto, ILibraryService library, CancellationToken ct) =>
            {
                var request = new LibraryCreateBookRequest(
                    "rest", $"rest-create-{Guid.NewGuid():N}",
                    dto.Type, dto.Title,
                    Subtitle: dto.Subtitle, Author: dto.Author, Editor: dto.Editor,
                    Translator: dto.Translator, Narrator: dto.Narrator,
                    Description: dto.Description, Isbn: dto.Isbn, Asin: dto.Asin, Duration: dto.Duration,
                    Publisher: dto.Publisher, PlaceOfPublication: dto.PlaceOfPublication,
                    PublishedDate: dto.PublishedDate, Edition: dto.Edition,
                    PageCount: dto.PageCount, Language: dto.Language, Categories: dto.Categories,
                    Series: dto.Series, VolumeNumber: dto.VolumeNumber,
                    // REST keeps accepting the singular collectionId as a single-
                    // element membership set: it is the shape the mobile/OPDS
                    // callers and the endpoint tests already use, and the
                    // service translates it into membership rows.
                    CollectionIds: dto.CollectionIds
                        ?? (dto.CollectionId.HasValue ? [dto.CollectionId.Value] : null),
                    Rating: dto.Rating, IsFavorite: dto.IsFavorite,
                    PersonalReview: dto.PersonalReview, FinishedAt: dto.FinishedAt,
                    FileUploadExpected: dto.FileUploadExpected,
                    FileAttached: dto.FileAttached,
                    EditionOfBookId: dto.EditionOfBookId);

                var result = await library.CreateOrMatchBookAsync(request, strictConfirmation: false, ct);
                if (LibraryHttpMapper.MapError(result) is { } error)
                    return error;

                var outcome = (LibraryCreateOrMatchResultDto)result.Data!;
                return outcome.Outcome == "created"
                    ? Results.Created($"/api/books/{outcome.BookId}", outcome.Book)
                    : Results.Ok(outcome.Book);
            }
        );

        // UPDATE
        group.MapPut(
            "/{id}",
            async (Guid id, UpdateBookDto dto, ILibraryService library, CancellationToken ct) =>
            {
                var request = new LibraryUpdateBookRequest(
                    "rest", $"rest-update-{Guid.NewGuid():N}",
                    id,
                    Title: dto.Title, Subtitle: dto.Subtitle, Author: dto.Author,
                    Editor: dto.Editor, Translator: dto.Translator, Narrator: dto.Narrator,
                    Description: dto.Description, Isbn: dto.Isbn, Asin: dto.Asin, Duration: dto.Duration,
                    Publisher: dto.Publisher, PlaceOfPublication: dto.PlaceOfPublication,
                    PublishedDate: dto.PublishedDate, Edition: dto.Edition,
                    PageCount: dto.PageCount, Language: dto.Language, Categories: dto.Categories,
                    Series: dto.Series, VolumeNumber: dto.VolumeNumber,
                    // Singular collectionId (REST compatibility shape) becomes a
                    // single-element set; ClearCollection stays honoured.
                    CollectionIds: dto.CollectionIds
                        ?? (dto.CollectionId.HasValue ? [dto.CollectionId.Value] : null),
                    ClearCollection: dto.ClearCollection,
                    Rating: dto.Rating, IsFavorite: dto.IsFavorite,
                    PersonalReview: dto.PersonalReview, FinishedAt: dto.FinishedAt,
                    IsFinished: dto.IsFinished,
                    EditionRating: dto.EditionRating, EditionReview: dto.EditionReview,
                    FirstPublished: dto.FirstPublished,
                    EditionDescription: dto.EditionDescription,
                    EditionSubtitle: dto.EditionSubtitle);

                var result = await library.UpdateBookAsync(request, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // SET collection membership (full replacement set). A dedicated route so
        // the client intent is explicit — "this book belongs to exactly these
        // collections" — and it cannot be confused with a metadata save. Set
        // semantics express add, remove and clear-all in one idempotent call.
        group.MapPut(
            "/{id}/collections",
            async (Guid id, UpdateBookCollectionsDto dto, ILibraryService library, CancellationToken ct) =>
            {
                var request = new LibraryUpdateBookRequest(
                    "rest", $"rest-collections-{Guid.NewGuid():N}",
                    id, CollectionIds: dto.CollectionIds);

                var result = await library.UpdateBookAsync(request, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // UPDATE progress (canonical service; validated 0..100, preserves FinishedAt
        // unless dto.Reopen is true, version bump; not receipt-guarded by design)
        group.MapPut(
            "/{id}/progress",
            async (Guid id, UpdateProgressDto dto, ILibraryService library, CancellationToken ct) =>
            {
                var result = await library.UpdateProgressAsync(id, dto.Location, dto.Percentage, dto.PlaybackRate, dto.Reopen == true, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // LINK this book into another book's work (manual multi-edition
        // override). A dedicated route, like /collections: the client intent is
        // explicit, and WorkId is never written directly by a client — the
        // domain service owns the merge, the orphan cleanup and the version.
        group.MapPost(
            "/{id}/work/link",
            async (Guid id, LinkWorkDto dto, ILibraryService library, CancellationToken ct) =>
            {
                var request = new LibraryLinkWorkRequest(
                    "rest", $"rest-work-link-{Guid.NewGuid():N}", id, dto.TargetBookId);

                var result = await library.LinkWorkAsync(request, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // SUGGESTIONS: other works that look like the same book. Read only; the
        // client asks the person before it calls /work/link.
        group.MapGet(
            "/{id}/work/suggestions",
            async (Guid id, ILibraryService library, CancellationToken ct) =>
                Results.Ok(await library.FindEditionSuggestionsAsync(id, ct))
        );

        // UNLINK this book into its own new work (manual split). The book
        // always ends up with a valid work; there is no "no work" state to
        // fall into.
        group.MapPost(
            "/{id}/work/unlink",
            async (Guid id, ILibraryService library, CancellationToken ct) =>
            {
                var request = new LibraryUnlinkWorkRequest(
                    "rest", $"rest-work-unlink-{Guid.NewGuid():N}", id);

                var result = await library.UnlinkWorkAsync(request, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // RESET Progress (explicit reset intent: clears location, percent,
        // finished and recency; deliberately NOT a 0% progress update)
        group.MapPost(
            "/{id}/progress/reset",
            async (Guid id, bool? allEditions, ILibraryService library, CancellationToken ct) =>
            {
                // allEditions=true resets every edition of the book (the work),
                // the book page's "start over" for a book read in several formats.
                var result = await library.ResetProgressAsync(id, allEditions == true, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // RESTORE the place remembered before a large progress jump.
        group.MapPost(
            "/{id}/progress/restore-pre-jump",
            async (Guid id, ILibraryService library, CancellationToken ct) =>
            {
                var result = await library.RestorePreJumpProgressAsync(id, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // DISMISS the remembered pre-jump place without moving progress.
        group.MapPost(
            "/{id}/progress/dismiss-pre-jump",
            async (Guid id, ILibraryService library, CancellationToken ct) =>
            {
                var result = await library.DismissPreJumpProgressAsync(id, ct);
                return LibraryHttpMapper.MapError(result) ?? Results.Ok(result.Data);
            }
        );

        // GET Epub cached locations (Cached)
        group.MapGet(
            "/{id}/locations",
            async (Guid id, IBookRepository repo, CancellationToken ct) =>
            {
                var book = await repo.GetByIdAsync(id, ct);
                if (book is null)
                    return Results.NotFound();

                // Not cached yet is a normal first open, not an error: answer 200
                // with an empty value so the browser console stays clean.
                return Results.Ok(new BookLocationsDto(book.FileDetails.LocationsJson ?? ""));
            }
        );

        // SAVE Locations (Cache them)
        group.MapPost(
            "/{id}/locations",
            async (Guid id, BookLocationsDto dto, IBookRepository repo, CancellationToken ct) =>
            {
                var book = await repo.GetByIdAsync(id, ct);
                if (book is null)
                    return Results.NotFound();

                book.FileDetails.LocationsJson = dto.Locations;
                await repo.UpdateAsync(book, ct);

                return Results.Ok();
            }
        );

        // Book-text indexing state is deliberately separate from the core book
        // import status: a valid book may still be Pending/Failed/Unsupported for
        // Ask Nostos and can be retried without re-uploading the publication.
        group.MapGet(
            "/{id}/text-index",
            async (Guid id, ILibraryService library, IBookTextIndex index, CancellationToken ct) =>
            {
                var book = await library.GetBookAsync(id, ct);
                if (LibraryHttpMapper.MapError(book) is { } error)
                    return error;

                var state = await index.GetStateAsync(id, ct);
                return state is null
                    ? Results.Ok(new
                    {
                        bookId = id,
                        status = "NotIndexed",
                    })
                    : Results.Ok(state);
            }
        );

        group.MapPost(
            "/{id}/text-index/retry",
            async (
                Guid id,
                ILibraryService library,
                IBookTextIngestionScheduler scheduler,
                CancellationToken ct) =>
            {
                var result = await library.GetBookAsync(id, ct);
                if (LibraryHttpMapper.MapError(result) is { } error)
                    return error;
                if (result.Data is not BookDto book || !book.HasFile || string.IsNullOrWhiteSpace(book.FileName))
                    return ApiErrors.Message("This book has no digital source file to index.");

                await scheduler.ScheduleAsync(id, book.FileName, ct);
                return Results.Accepted($"/api/books/{id}/text-index");
            }
        );

        // DELETE (row first through the canonical service; storage files are
        // removed only after the row is gone, so an in-use book keeps its
        // files)
        group.MapDelete(
            "/{id}",
            async (Guid id, ILibraryService library, IBookAssetStorage storage, IBookTextLifecycle bookText, IBookSyncArtifactStorage syncArtifacts, HttpContext http, CancellationToken ct) =>
            {
                var result = await BookDeletion.DeleteAsync(
                    id,
                    library,
                    storage,
                    bookText,
                    syncArtifacts,
                    http.RequestServices.GetService<BookUploadService>(),
                    ct);
                return LibraryHttpMapper.MapError(result) ?? Results.NoContent();
            }
        );

        // What an EPUB or PDF says about itself, so the add-book form can
        // prefill title, author and language before the book exists. Nothing is
        // stored. Files over the cap are not read; the form then keeps the
        // file name.
        uploadGroup.MapPost(
            "/file-metadata",
            async (HttpRequest request, CancellationToken ct) =>
            {
                if (request.ContentLength is > NostosProductRequestLimits.MaxFileMetadataRequestBytes)
                    return Results.StatusCode(StatusCodes.Status413PayloadTooLarge);

                var form = await request.ReadFormAsync(ct);
                var file = form.Files.FirstOrDefault();
                if (file is null)
                    return ApiErrors.Message("Missing file.");
                if (file.Length > NostosProductRequestLimits.MaxFileMetadataRequestBytes)
                    return Results.StatusCode(StatusCodes.Status413PayloadTooLarge);

                await using var content = file.OpenReadStream();
                var found = await BookFileMetadataReader.ReadAsync(content, file.FileName, ct);
                return Results.Ok(new BookFileMetadataDto(
                    found.Title, found.Author, found.Language, found.PageCount));
            }
        );

        // Upload file (legacy whole-request contract; still the Cloud path)
        uploadGroup.MapPost(
            "/{id}/file",
            async (
                Guid id,
                HttpRequest request,
                bool? replace,
                IBookRepository repo,
                BookFileCommit commit,
                BookFileMutationGate fileMutationGate,
                ILogger<BookUploadLog> logger,
                CancellationToken ct
            ) =>
            {
                // Reject rather than queue behind an active acquisition; waiting
                // would turn a stale upload click into an unexpected replacement.
                using var fileLease = fileMutationGate.TryEnter(id);
                if (fileLease is null)
                    return ApiErrors.CodeMessage(
                        "book_import_in_progress",
                        "Wait for this book's current import or upload to finish.",
                        StatusCodes.Status409Conflict);

                var book = await repo.GetByIdAsync(id, ct);
                if (book is null)
                    return Results.NotFound();

                if (book is PhysicalBookModel)
                {
                    return ApiErrors.Message(
                        "Physical books are metadata-only. Add the digital file as a separate edition."
                    );
                }

                if (book.Status is BookStatus.Downloading or BookStatus.Transcoding)
                    return ApiErrors.CodeMessage(
                        "book_import_in_progress",
                        "This book is still importing. Wait until it finishes before uploading a file.",
                        StatusCodes.Status409Conflict);

                // Create-or-match can hand back a book that already holds a
                // file; replacing it must be asked for, never a side effect.
                if (book.FileDetails.HasFile && replace != true)
                    return ApiErrors.CodeMessage(
                        "book_has_file",
                        "This book already has a file. Pass ?replace=true to replace it.",
                        StatusCodes.Status409Conflict);

                // Count what actually arrived so a truncated whole-request
                // upload is diagnosable: the declared Content-Length alone
                // cannot say how far the body got.
                var counting = new CountingRequestBodyStream(request.Body);
                request.Body = counting;

                IFormCollection form;
                try
                {
                    form = await request.ReadFormAsync(ct);
                }
                catch (Exception exception)
                    when (exception is BadHttpRequestException or IOException or InvalidDataException)
                {
                    logger.LogWarning(
                        exception,
                        "Legacy book file upload for {BookId} was interrupted after " +
                        "{BytesReceived} of {DeclaredBytes} bytes.",
                        id,
                        counting.BytesRead,
                        request.ContentLength ?? -1);
                    throw;
                }

                var file = form.Files.FirstOrDefault();
                if (file is null)
                    return ApiErrors.Message("Missing file.");

                var allowed = BookAssetFormats.IsAllowedUpload(file.ContentType, file.FileName);
                if (!allowed)
                    return ApiErrors.Message($"Unsupported file type: {file.ContentType}");

                await using (var probe = file.OpenReadStream())
                {
                    var invalid = BookFileValidator.Validate(probe, file.FileName);
                    if (invalid is not null)
                        return BookUploadHttpErrors.From(BookUploadException.InvalidFileError(invalid));
                }

                await commit.CommitStreamAsync(
                    book,
                    file.OpenReadStream,
                    file.FileName,
                    ct);

                return Results.Ok(new { uploaded = true });
            }
        );

        // Upload several audio files as the tracks of ONE audiobook. Tracks go
        // in natural file-name order; the book's single file, if any, is replaced.
        uploadGroup.MapPost(
            "/{id}/tracks",
            async (
                Guid id,
                HttpRequest request,
                IBookRepository repo,
                BookFileMutationGate fileMutationGate,
                CancellationToken ct
            ) =>
            {
                var upload = request.HttpContext.RequestServices.GetRequiredService<BookTrackUpload>();

                using var fileLease = fileMutationGate.TryEnter(id);
                if (fileLease is null)
                    return ApiErrors.CodeMessage(
                        "book_import_in_progress",
                        "Wait for this book's current import or upload to finish.",
                        StatusCodes.Status409Conflict);

                var book = await repo.GetByIdAsync(id, ct);
                if (book is null)
                    return Results.NotFound();
                if (book.Status is BookStatus.Downloading or BookStatus.Transcoding)
                    return ApiErrors.CodeMessage(
                        "book_import_in_progress",
                        "This book is still importing. Wait until it finishes before uploading files.",
                        StatusCodes.Status409Conflict);

                var form = await request.ReadFormAsync(ct);
                var result = await upload.CommitAsync(book, form.Files, ct);
                return result.Ok
                    ? Results.Ok(new { uploaded = true, tracks = result.Tracks })
                    : ApiErrors.Message(result.Error);
            }
        );

        // Stream file (inline) for media playback; supports HTTP Range requests
        StoredAssetHttpResult.MapGetAndHead(
            group,
            "/{id}/file",
            async (
                Guid id,
                IBookAssetStorage storage,
                HttpContext http,
                CancellationToken ct
            ) =>
                await StoredAssetHttpResult.CreateBookFileAsync(
                    http,
                    storage,
                    id,
                    attachment: false,
                    enableRanges: true,
                    cacheControl: "private, max-age=300",
                    ct)
        );

        // Which bytes the file holds now, read from storage rather than from the
        // row: the stored object is the one thing every way of replacing a file
        // has to change. A client keeps a copy under this, so the answer must
        // never come from a cache. Not under the Cloud /file redirect.
        group.MapGet(
            "/{id}/file/version",
            async (
                Guid id,
                IBookAssetStorage storage,
                HttpContext http,
                CancellationToken ct
            ) =>
            {
                http.Response.Headers.CacheControl = "no-store";
                var info = await storage.GetBookFileInfoAsync(id, ct);
                return info is null
                    ? Results.NotFound()
                    : Results.Ok(new BookFileVersionDto(BookFileVersion.From(info), info.Length));
            }
        );

        // Download file (attachment) — used by the book detail "Download File" button.
        // A multi-track audiobook has no single file to hand over, so it is
        // delivered as one archive computed over its stored tracks.
        group.MapGet(
            "/{id}/file/download",
            async (
                Guid id,
                IBookAssetStorage storage,
                HttpContext http,
                CancellationToken ct
            ) =>
            {
                if (http.RequestServices.GetService<AudiobookPackageService>() is { } packages
                    && await packages.BuildAsync(id, ct) is { } package)
                {
                    return await StoredAssetHttpResult.CreateAsync(
                        http,
                        _ => Task.FromResult<StoredAssetInfo?>(package.Info(".zip", "application/zip")),
                        (range, _) => Task.FromResult<StoredAssetRead?>(
                            package.Open(".zip", "application/zip", range)),
                        attachment: true,
                        enableRanges: true,
                        cacheControl: null,
                        ct);
                }

                return await StoredAssetHttpResult.CreateBookFileAsync(
                    http,
                    storage,
                    id,
                    attachment: true,
                    enableRanges: true,
                    cacheControl: null,
                    ct);
            }
        );

        // Stream one track of a multi-track audiobook (inline) for playback;
        // supports HTTP Range requests like the single-file stream above.
        StoredAssetHttpResult.MapGetAndHead(
            group,
            "/{id}/tracks/{number:int}",
            async (
                Guid id,
                int number,
                HttpContext http,
                CancellationToken ct
            ) =>
                http.RequestServices.GetService<IBookTrackStorage>() is not { } tracks
                    ? Results.NotFound()
                    : await StoredAssetHttpResult.CreateAsync(
                        http,
                        token => tracks.GetTrackInfoAsync(id, number, token),
                        (range, token) => tracks.OpenTrackAsync(id, number, range, token),
                        attachment: false,
                        enableRanges: true,
                        cacheControl: "private, max-age=300",
                        ct)
        );

        // Download one track (attachment), named after its place and title in
        // the book rather than its storage name.
        group.MapGet(
            "/{id}/tracks/{number:int}/download",
            async (
                Guid id,
                int number,
                IBookRepository repo,
                HttpContext http,
                CancellationToken ct
            ) =>
            {
                if (http.RequestServices.GetService<IBookTrackStorage>() is not { } tracks)
                    return Results.NotFound();

                var book = await repo.GetByIdAsync(id, ct);
                var list = BookTrackList.Parse(book?.FileDetails.TracksJson);
                var track = list.FirstOrDefault(candidate => candidate.Number == number);
                if (track is null)
                    return Results.NotFound();

                var downloadName = AudiobookPackageNaming.TrackEntryName(track, list.Count);
                return await StoredAssetHttpResult.CreateAsync(
                    http,
                    async token =>
                        await tracks.GetTrackInfoAsync(id, number, token) is { } info
                            ? info with { FileName = downloadName }
                            : null,
                    async (range, token) =>
                        (await tracks.OpenTrackAsync(id, number, range, token))?.WithFileName(downloadName),
                    attachment: true,
                    enableRanges: true,
                    cacheControl: null,
                    ct);
            }
        );

        // Upload cover
        uploadGroup.MapPost(
            "/{id}/cover",
            async (
                Guid id,
                HttpRequest request,
                IBookRepository repo,
                IBookAssetStorage storage,
                CancellationToken ct
            ) =>
            {
                if (request.ContentLength is > NostosProductRequestLimits.MaxCoverRequestBytes)
                    return Results.StatusCode(StatusCodes.Status413PayloadTooLarge);

                var bodySizeFeature = request.HttpContext.Features
                    .Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>();
                if (bodySizeFeature is { IsReadOnly: false })
                {
                    bodySizeFeature.MaxRequestBodySize =
                        NostosProductRequestLimits.MaxCoverRequestBytes;
                }

                var form = await request.ReadFormAsync(ct);
                var file = form.Files.FirstOrDefault();
                if (file is null)
                    return ApiErrors.Message("Missing cover file.");

                await using var coverStream = file.OpenReadStream();
                var outcome = await BookCoverWriter.SaveAsync(
                    id,
                    repo,
                    storage,
                    coverStream,
                    file.ContentType,
                    file.FileName,
                    file.Length,
                    ct);

                return outcome.Status switch
                {
                    BookCoverWriteStatus.Saved => Results.Ok(new { uploaded = true }),
                    BookCoverWriteStatus.BookNotFound => Results.NotFound(),
                    BookCoverWriteStatus.TooLarge => Results.StatusCode(StatusCodes.Status413PayloadTooLarge),
                    _ => ApiErrors.Message(outcome.ErrorMessage),
                };
            }
        );

        // Download a cached, resized WebP cover for card/list views
        group.MapGet(
            "/{id}/cover/thumbnail",
            async (
                Guid id,
                int? width,
                IBookAssetStorage storage,
                HttpContext http,
                CancellationToken ct
            ) =>
            {
                var safeWidth = width ?? 320;
                return await StoredAssetHttpResult.CreateAsync(
                    http,
                    token => storage.GetBookCoverThumbnailInfoAsync(id, safeWidth, token),
                    (_, token) => storage.OpenBookCoverThumbnailAsync(id, safeWidth, token),
                    attachment: false,
                    enableRanges: false,
                    cacheControl: CoverCacheControlFor(http),
                    ct);
            }
        );

        // Download cover
        group.MapGet(
            "/{id}/cover",
            async (
                Guid id,
                IBookAssetStorage storage,
                HttpContext http,
                CancellationToken ct
            ) =>
                await StoredAssetHttpResult.CreateAsync(
                    http,
                    token => storage.GetBookCoverInfoAsync(id, token),
                    (_, token) => storage.OpenBookCoverAsync(id, token),
                    attachment: false,
                    enableRanges: false,
                    cacheControl: CoverCacheControlFor(http),
                    ct)
        );

        // DELETE cover
        group.MapDelete(
            "/{id}/cover",
            async (Guid id, IBookRepository repo, IBookAssetStorage storage, CancellationToken ct) =>
            {
                var outcome = await BookCoverWriter.DeleteAsync(id, repo, storage, ct);
                return outcome.Status == BookCoverDeleteStatus.Deleted
                    ? Results.NoContent()
                    : Results.NotFound();
            }
        );

        // ISBN metadata lookup (validated before any external call)
        metadataGroup.MapGet(
            "/lookup/{isbn}",
            async (string isbn, BookLookupService service, CancellationToken ct) =>
            {
                var normalizedIsbn = BookIdentityNormalizer.NormalizeIsbn(isbn);
                if (normalizedIsbn is null)
                {
                    return ApiErrors.Problem(
                        StatusCodes.Status400BadRequest,
                        "Invalid ISBN",
                        "Enter a valid ISBN-10 or ISBN-13.",
                        code: "invalid_isbn");
                }

                var outcome = await service.LookupCombinedDetailedAsync(normalizedIsbn, ct);
                if (outcome.Metadata is not null)
                    return Results.Ok(outcome.Metadata);

                if (outcome.Failed)
                {
                    return ApiErrors.Problem(
                        StatusCodes.Status503ServiceUnavailable,
                        "Book metadata services unavailable",
                        "Book metadata services are temporarily unavailable. Please try again.",
                        code: "book_metadata_unavailable");
                }

                return ApiErrors.Problem(
                    StatusCodes.Status404NotFound,
                    "Book metadata not found",
                    "No book metadata found for this ISBN.",
                    code: "book_metadata_not_found");
            }
        );

        // READING-HISTORY IMPORT (issue #1521), in two steps so nothing is
        // written on a guess: `preview` reads a Goodreads or StoryGraph export
        // and proposes a library book and the values it would set per row;
        // `commit` takes the same file again with the owner's decisions. The
        // source is told apart by its header row, never by the file name.
        var historyImport = routes.MapGroup("/api/books/imports");
        historyImport.MapPost(
            "/preview",
            (HttpRequest request, ReadingHistoryImportService importer, CancellationToken ct) =>
                WithReadingHistoryFileAsync(request, (path, _, _) => importer.PreviewAsync(path, ct))
        );

        historyImport.MapPost(
            "/commit",
            (HttpRequest request, ReadingHistoryImportService importer, CancellationToken ct) =>
                WithReadingHistoryFileAsync(request, (path, fileName, form) =>
                {
                    var decisions = JsonSerializer.Deserialize<List<ReadingHistoryImportDecision>>(
                        form["decisions"].ToString() is { Length: > 0 } json ? json : "[]",
                        ImportJson) ?? [];
                    return importer.CommitAsync(path, fileName, decisions, ct);
                })
        );

        historyImport.MapGet(
            "/batches",
            async (ReadingHistoryImportService importer, CancellationToken ct) =>
                Results.Ok(await importer.ListBatchesAsync(5, ct))
        );

        // UNDO one import: restores the values it wrote and removes what it added.
        historyImport.MapDelete(
            "/batches/{id}",
            async (Guid id, ReadingHistoryImportService importer, CancellationToken ct) =>
                await importer.UndoAsync(id, ct) is { } removed
                    ? Results.Ok(new { removed })
                    : Results.NotFound()
        );

        return routes;
    }

    private static readonly JsonSerializerOptions ImportJson = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// One uploaded CSV, kept only for the length of the request. A library
    /// export is a few megabytes; the ceiling is there to refuse a wrong file
    /// early rather than to bound legitimate exports.
    /// </summary>
    private static async Task<IResult> WithReadingHistoryFileAsync<T>(
        HttpRequest request,
        Func<string, string, IFormCollection, Task<T>> run)
    {
        const long maxBytes = 64L * 1024 * 1024;
        try
        {
            using var upload = await MultipartTempUpload.ReceiveAsync(
                request,
                new MultipartUploadOptions(
                    MaxBytes: maxBytes,
                    TempPrefix: "nostos-reading-history-",
                    ExpectedFormMessage: "Expected multipart/form-data with a Goodreads or StoryGraph CSV.",
                    MissingFileMessage: "Choose a Goodreads or StoryGraph export to import.",
                    TooLargeMessage: "The file must be between 1 byte and 64 MB.",
                    FileNameFallback: "export.csv"),
                request.HttpContext.RequestAborted);

            return Results.Ok(await run(upload.Path, upload.Name, upload.Form));
        }
        catch (MultipartUploadRejectedException ex)
        {
            return ApiErrors.Error(ex.Message);
        }
        catch (Exception ex) when (ex is FormatException or JsonException)
        {
            return ApiErrors.Error(ex.Message);
        }
    }
}
