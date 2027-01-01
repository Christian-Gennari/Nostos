using System.Globalization;
using System.Reflection;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Net.Http.Headers;
using Nostos.Backend.Integrations.Assistant;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.ReadingList;
using Nostos.Backend.Services.Ruelle;
using Nostos.Product.Alignment;
using Nostos.Product.Services.Ai;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Paired phone sync protocol v1 (<c>/mobile/v1</c>): anonymous runtime
/// capabilities and pairing, then authenticated account id, library,
/// collections, topic, annotation, progress, book file and cover routes.
/// </summary>
public static class MobileProtocolEndpoints
{
    public const string Route = "/mobile/v1";

    public const string ProtocolVersion = "1";

    public const string RevisionHeaderName = "X-Nostos-Revision";

    private static IReadOnlyList<string> BuildFeatures(bool readAlong)
    {
        var features = new List<string>
        {
            "pairing",
            "topics",
            "annotations",
            "progress",
            "files",
            "thumbnails",
            "library",
            "collections",
            "account",
            "audiobooks",
            "capture",
            "reading_list",
            "assistant",
            "book_edit",
            "book_delete",
            "cover_write",
            "collections_write",
            "editions_write",
            "topics_write",
            "topic_kinds_write",
            "reading_list_link",
            "assistant_voice",
            "read_aloud",
        };
        // The read-along routes exist only on a host that registered the
        // dense-sync services, exactly like the web BookSync routes.
        if (readAlong)
            features.Add("read_along");
        features.Add("writings");
        features.Add("isbn_lookup");
        features.Add("discover");
        features.Add("add_edition");
        features.Add("page_capture");
        return features;
    }

    public static bool MapMobileProtocolEndpoints(
        this IEndpointRouteBuilder routes,
        string? rateLimitPolicy = null,
        string? expensiveMutationRateLimitPolicy = null)
    {
        if (routes.ServiceProvider.GetService<RuelleSyncService>() is null
            || routes.ServiceProvider.GetService<MobileLibraryService>() is null)
            return false;

        var hasReadAlong = routes.ServiceProvider.GetService<IBookSyncAvailability>() is not null;
        var features = BuildFeatures(hasReadAlong);

        var anon = routes.MapGroup(Route);
        if (!string.IsNullOrEmpty(rateLimitPolicy))
            anon.RequireRateLimiting(rateLimitPolicy);
        anon.AddNoStoreFilter();

        anon.MapGet("/capabilities", () =>
            Results.Ok(new MobileCapabilitiesResponse(
                ProtocolVersion,
                ResolveServerVersion(),
                features))).AllowAnonymous();

        anon.MapPairingRoutes(CarrelCompanionKind.Mobile, rejectColonInPublicKey: true);

        var authed = routes
            .MapGroup(Route)
            .RequireAuthorization(CarrelRegistration.Policy);
        if (!string.IsNullOrEmpty(rateLimitPolicy))
            authed.RequireRateLimiting(rateLimitPolicy);
        authed.AddNoStoreOwnerUnavailableFilter();
        authed.AddTokenScopeFilter(
            mobileOnly: true,
            CompanionProtocolEndpoints.RuelleForbidden);

        // GET /mobile/v1/account: an opaque id that stays the same for one
        // owner across pairings, so a phone never mixes unsent notes from two
        // accounts. It is derived from the owner key and never returns it.
        // A host with accounts also says whose it is and on which plan.
        authed.MapGet("/account", async (
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var owner = CompanionProtocolEndpoints.OwnerOf(http);
            var profile = await scopes.RunAsync(
                owner,
                async (services, token) =>
                    services.GetService<IMobileAccountProfileProvider>() is { } profiles
                        ? await profiles.GetAsync(token)
                        : null,
                ct);
            return Results.Ok(new MobileAccountResponse(
                MobileAccountId.ForOwner(owner),
                profile?.Name,
                profile?.Email,
                profile?.Plan));
        });

        MapLibraryRoutes(authed);
        authed.MapBookFileRoute();
        MapMobileTrackRoute(authed);
        authed.MapBookCoverRoute(withThumbnailWidth: true);
        MapMobileSyncRoutes(authed);
        MapMobileBookRoutes(authed);
        MapMobileReadingListRoutes(authed);
        MapMobileAssistantRoutes(authed);
        authed.MapMobileLibraryWriteRoutes();
        authed.MapMobileReadingListWriteRoutes();
        authed.MapMobileTopicWriteRoutes();
        authed.MapMobileAssistantVoiceRoutes();
        authed.MapMobileReadAloudRoutes();
        if (hasReadAlong)
            authed.MapMobileReadAlongRoutes(expensiveMutationRateLimitPolicy);
        authed.MapMobileWritingsRoutes();
        authed.MapMobileBookLookupRoute();
        authed.MapMobileDiscoverRoutes();
        authed.MapMobilePageCaptureRoute();

        return true;
    }

    /// <summary>
    /// Ask Nostos on the paired phone. Every handler runs inside
    /// <see cref="IMobileOwnerScopeRunner"/> so a multi-tenant host resolves the
    /// assistant's owner-bound services for the device token's owner.
    /// </summary>
    private static void MapMobileAssistantRoutes(RouteGroupBuilder group)
    {
        group.MapGet("/assistant/status", (
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, token) => AssistantEndpoints.StatusAsync(
                    sp.GetRequiredService<IAiProviderConfigResolver>(),
                    sp.GetRequiredService<IAiAccessPolicy>(),
                    token),
                ct));

        group.MapPost("/assistant/turn", (
            AssistantTurnRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, token) => AssistantEndpoints.TurnAsync(
                    http,
                    request,
                    sp.GetRequiredService<AssistantOrchestrator>(),
                    sp.GetRequiredService<IAiProviderConfigResolver>(),
                    sp.GetRequiredService<IAiAccessPolicy>(),
                    token),
                ct));

        group.MapPost("/assistant/turn/stream", (
            AssistantTurnRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, _) => AssistantEndpoints.StreamTurnAsync(
                    http,
                    request,
                    sp.GetRequiredService<AssistantOrchestrator>(),
                    sp.GetRequiredService<AssistantTurnExecutionRegistry>(),
                    sp.GetRequiredService<IAssistantOwner>(),
                    sp.GetRequiredService<IAiProviderConfigResolver>(),
                    sp.GetRequiredService<IAiAccessPolicy>()),
                http.RequestAborted));

        group.MapPost("/assistant/turn/cancel", (
            AssistantTurnCancelRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, _) => Task.FromResult(AssistantEndpoints.CancelTurn(
                    request,
                    sp.GetRequiredService<AssistantTurnExecutionRegistry>(),
                    sp.GetRequiredService<IAssistantOwner>())),
                ct));

        // Changeset actions touch only the library, never the model, so they
        // stay available when the AI provider is not (same as /api/assistant).
        var changesets = group.MapGroup("/assistant/changesets/{changesetId}");
        changesets.MapPost("/preview", (
            string changesetId,
            AssistantChangesetPreviewRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, token) => AssistantEndpoints.PreviewChangesetAsync(
                    changesetId,
                    request,
                    sp.GetRequiredService<AssistantChangesetCoordinator>(),
                    token),
                ct));
        changesets.MapPost("/apply", (
            string changesetId,
            AssistantChangesetApplyRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, token) => AssistantEndpoints.ApplyChangesetAsync(
                    changesetId,
                    request,
                    sp.GetRequiredService<AssistantChangesetCoordinator>(),
                    token),
                ct));
        changesets.MapPost("/discard", (
            string changesetId,
            AssistantChangesetTokenRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, _) => Task.FromResult(AssistantEndpoints.DiscardChangeset(
                    changesetId,
                    request,
                    sp.GetRequiredService<AssistantChangesetCoordinator>())),
                ct));
        changesets.MapPost("/undo", (
            string changesetId,
            AssistantChangesetTokenRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                (sp, token) => AssistantEndpoints.UndoChangesetAsync(
                    changesetId,
                    request,
                    sp.GetRequiredService<AssistantChangesetCoordinator>(),
                    token),
                ct));
    }

    private static void MapMobileTrackRoute(RouteGroupBuilder group)
    {
        StoredAssetHttpResult.MapGetAndHead(
            group,
            "/books/{bookId}/tracks/{trackIndex:int}",
            async (
                string bookId,
                int trackIndex,
                HttpContext http,
                RuelleSyncService sync,
                CancellationToken ct) =>
            {
                if (!Guid.TryParse(bookId, out var id))
                    return CompanionProtocolEndpoints.BadRequest("invalid book id");

                if (!await sync.OwnerHasBookAsync(CompanionProtocolEndpoints.OwnerOf(http), id, ct))
                    return CompanionProtocolEndpoints.NotFound("book not found");

                if (http.RequestServices.GetService<IBookTrackStorage>() is not { } tracks)
                    return CompanionProtocolEndpoints.NotFound("track not found");

                return await StoredAssetHttpResult.CreateAsync(
                    http,
                    token => tracks.GetTrackInfoAsync(id, trackIndex, token),
                    (range, token) => tracks.OpenTrackAsync(id, trackIndex, range, token),
                    attachment: false,
                    enableRanges: true,
                    cacheControl: "no-store",
                    ct);
            });
    }

    private static void MapMobileSyncRoutes(RouteGroupBuilder group)
    {
        group.MapPost("/topics/sync", async (
            RuelleTopicsSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = request ?? new RuelleTopicsSyncRequest(null, null, null);
            var response = await sync.SyncTopicsAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                payload,
                ct);
            return Results.Ok(response);
        });

        group.MapPost("/annotations/sync", async (
            MobileAnnotationsSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = MobileSyncMapping.ToRuelleRequest(request, out var error);
            if (error is not null)
                return CompanionProtocolEndpoints.BadRequest(error);

            var response = await sync.SyncAnnotationsAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                payload,
                ct,
                verifyAudioAnchors: true);
            return Results.Ok(MobileSyncMapping.ToMobileResponse(response));
        });

        group.MapPost("/progress/sync", async (
            MobileProgressSyncRequest? request,
            HttpContext http,
            RuelleSyncService sync,
            CancellationToken ct) =>
        {
            var payload = MobileSyncMapping.ToRuelleRequest(request, out var error);
            if (error is not null)
                return CompanionProtocolEndpoints.BadRequest(error);

            var response = await sync.SyncProgressAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                payload,
                ct);
            return Results.Ok(MobileSyncMapping.ToMobileResponse(response));
        });
    }

    private static void MapMobileBookRoutes(RouteGroupBuilder group)
    {
        group.MapPost("/books", async (
            MobileCreateBookRequest? request,
            HttpContext http,
            MobileBookService books,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var outcome = await books.CreateOrMatchAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                request,
                ct);
            if (outcome.Error is { } error)
            {
                return Results.Json(
                    new RuelleErrorResponse(error.Message),
                    statusCode: error.StatusCode);
            }

            var response = outcome.Response!;
            return response.Matched
                ? Results.Ok(response)
                : Results.Created($"{Route}/books/{response.Id}", response);
        });

        group.MapPost("/books/{bookId}/file/uploads", async (
            string bookId,
            bool? replace,
            MobileUploadCreateRequest? body,
            HttpContext http,
            MobileBookUploadService uploads,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            try
            {
                var session = await uploads.CreateAsync(
                    CompanionProtocolEndpoints.OwnerOf(http),
                    id,
                    body,
                    replace == true,
                    ct);
                http.Response.Headers["Upload-Offset"] = session.Offset.ToString(CultureInfo.InvariantCulture);
                var response = ToStatus(session);
                return Results.Created(
                    $"{Route}/books/{id:D}/file/uploads/{session.UploadId:D}",
                    response);
            }
            catch (MobileUploadException exception)
            {
                return UploadError(http, exception);
            }
        });

        group.MapGet("/books/{bookId}/file/uploads/{uploadId:guid}", async (
            string bookId,
            Guid uploadId,
            HttpContext http,
            MobileBookUploadService uploads,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");
            try
            {
                var session = await uploads.GetAsync(
                    CompanionProtocolEndpoints.OwnerOf(http),
                    id,
                    uploadId,
                    ct);
                http.Response.Headers["Upload-Offset"] = session.Offset.ToString(CultureInfo.InvariantCulture);
                return Results.Ok(ToStatus(session));
            }
            catch (MobileUploadException exception)
            {
                return UploadError(http, exception);
            }
        });

        group.MapPatch("/books/{bookId}/file/uploads/{uploadId:guid}", async (
            string bookId,
            Guid uploadId,
            HttpRequest request,
            HttpContext http,
            MobileBookUploadService uploads,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            var rawOffset = request.Headers["Upload-Offset"].ToString();
            if (string.IsNullOrWhiteSpace(rawOffset))
                rawOffset = request.Query["offset"].ToString();
            if (!long.TryParse(
                    rawOffset,
                    NumberStyles.None,
                    CultureInfo.InvariantCulture,
                    out var offset))
            {
                return CompanionProtocolEndpoints.BadRequest("Upload-Offset header is required");
            }

            try
            {
                var session = await uploads.AppendAsync(
                    CompanionProtocolEndpoints.OwnerOf(http),
                    id,
                    uploadId,
                    offset,
                    request.ContentLength,
                    request.Body,
                    ct);
                http.Response.Headers["Upload-Offset"] = session.Offset.ToString(CultureInfo.InvariantCulture);
                return Results.Ok(ToStatus(session));
            }
            catch (MobileUploadException exception)
            {
                return UploadError(http, exception);
            }
        });

        group.MapPost("/books/{bookId}/file/uploads/{uploadId:guid}/complete", async (
            string bookId,
            Guid uploadId,
            HttpContext http,
            MobileBookUploadService uploads,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");
            try
            {
                var response = await uploads.CompleteAsync(
                    CompanionProtocolEndpoints.OwnerOf(http),
                    id,
                    uploadId,
                    ct);
                return Results.Ok(response);
            }
            catch (MobileUploadException exception)
            {
                return UploadError(http, exception);
            }
        });

        group.MapDelete("/books/{bookId}/file/uploads/{uploadId:guid}", (
            string bookId,
            Guid uploadId,
            HttpContext http,
            MobileBookUploadService uploads) =>
        {
            if (!Guid.TryParse(bookId, out _))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");
            uploads.Delete(CompanionProtocolEndpoints.OwnerOf(http), uploadId);
            return Results.NoContent();
        });

        group.MapPut("/books/{bookId}/file", async (
            string bookId,
            bool? replace,
            HttpRequest request,
            HttpContext http,
            MobileBookUploadService uploads,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(bookId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid book id");

            try
            {
                if (request.HasFormContentType)
                {
                    var form = await request.ReadFormAsync(ct);
                    var file = form.Files.FirstOrDefault();
                    if (file is null)
                        return CompanionProtocolEndpoints.BadRequest("Missing file.");
                    await using var stream = file.OpenReadStream();
                    var response = await uploads.PutSingleAsync(
                        CompanionProtocolEndpoints.OwnerOf(http),
                        id,
                        file.FileName,
                        file.ContentType,
                        stream,
                        replace == true,
                        ct);
                    return Results.Ok(response);
                }

                var fileName = request.Headers["X-File-Name"].ToString();
                if (string.IsNullOrWhiteSpace(fileName))
                    fileName = request.Query["file_name"].ToString();
                if (string.IsNullOrWhiteSpace(fileName))
                {
                    var disposition = request.GetTypedHeaders().ContentDisposition;
                    fileName = disposition?.FileNameStar.Value
                        ?? disposition?.FileName.Value
                        ?? string.Empty;
                }
                if (string.IsNullOrWhiteSpace(fileName))
                    return CompanionProtocolEndpoints.BadRequest("X-File-Name header or file_name query is required");

                var uploaded = await uploads.PutSingleAsync(
                    CompanionProtocolEndpoints.OwnerOf(http),
                    id,
                    fileName.Trim('"'),
                    request.ContentType,
                    request.Body,
                    replace == true,
                    ct);
                return Results.Ok(uploaded);
            }
            catch (MobileUploadException exception)
            {
                return UploadError(http, exception);
            }
        });
    }

    private static MobileUploadStatusResponse ToStatus(MobileUploadSession session) =>
        new(
            session.UploadId.ToString("D"),
            session.BookId.ToString("D"),
            session.FileName,
            session.TotalBytes,
            session.Offset,
            session.Offset >= session.TotalBytes,
            session.Sha256);

    private static IResult UploadError(HttpContext http, MobileUploadException exception)
    {
        if (exception.CurrentOffset is { } offset)
            http.Response.Headers["Upload-Offset"] = offset.ToString(CultureInfo.InvariantCulture);
        return Results.Json(
            new RuelleErrorResponse(exception.Message),
            statusCode: exception.StatusCode);
    }

    private static void MapMobileReadingListRoutes(RouteGroupBuilder group)
    {
        group.MapGet("/reading-list", async (
            HttpContext http,
            ICarrelDeviceDirectory directory,
            CancellationToken ct) =>
        {
            await using var db = await directory.OpenOwnerAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            var list = new ReadingListService(db);
            var entries = await list.ListAsync(ct);
            var response = new MobileReadingListResponse(
                entries.Select(ToMobileReadingListEntry).ToList());
            var etag = MobileLibraryEtag.ForReadingList(response);
            http.Response.Headers.ETag = etag.ToString();
            return MatchesIfNoneMatch(http.Request, etag)
                ? Results.StatusCode(StatusCodes.Status304NotModified)
                : Results.Json(response);
        });

        group.MapPost("/reading-list", async (
            MobileSaveReadingListRequest? request,
            HttpContext http,
            ICarrelDeviceDirectory directory,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            await using var db = await directory.OpenOwnerAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            var list = new ReadingListService(db);
            var result = await list.CreateAsync(
                new SaveReadingListEntryDto(
                    request.Title,
                    request.Author,
                    request.Isbn,
                    request.PublishedDate,
                    request.Notes ?? request.Why,
                    request.RecommendedBy,
                    request.IsNextUp ?? request.ReadNext ?? false,
                    BookId: request.BookId),
                ct);
            if (!result.Success)
                return ReadingListError(result);

            var entry = result.Value!;
            return Results.Created(
                $"{Route}/reading-list/{entry.Id:D}",
                ToMobileReadingListEntry(entry));
        });

        // The literal order segment is registered before /{id:guid}.
        group.MapPut("/reading-list/order", async (
            MobileReadingListOrderRequest? request,
            HttpContext http,
            ICarrelDeviceDirectory directory,
            CancellationToken ct) =>
        {
            var ids = request?.Ids ?? request?.Order;
            if (ids is null)
                return CompanionProtocolEndpoints.BadRequest("ids is required");

            await using var db = await directory.OpenOwnerAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            var list = new ReadingListService(db);
            var result = await list.SetNextAsync(ids, ct);
            if (!result.Success)
                return ReadingListError(result);

            return Results.Ok(new MobileReadingListResponse(
                result.Value!.Select(ToMobileReadingListEntry).ToList()));
        });

        group.MapPatch("/reading-list/{id:guid}", async (
            Guid id,
            MobileSaveReadingListRequest? request,
            HttpContext http,
            ICarrelDeviceDirectory directory,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            await using var db = await directory.OpenOwnerAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            var list = new ReadingListService(db);
            var current = (await list.ListAsync(ct)).SingleOrDefault(entry => entry.Id == id);
            if (current is null)
            {
                return Results.Json(
                    new RuelleErrorResponse($"Reading list entry {id} not found."),
                    statusCode: StatusCodes.Status404NotFound);
            }

            if (request.BookId is { } bookId
                && !await db.Books.AnyAsync(book => book.Id == bookId, ct))
            {
                return Results.Json(
                    new RuelleErrorResponse("Book not found."),
                    statusCode: StatusCodes.Status404NotFound);
            }

            var updated = await list.UpdateAsync(
                id,
                new SaveReadingListEntryDto(
                    request.Title ?? current.Title,
                    request.Author ?? current.Author,
                    request.Isbn ?? current.Isbn,
                    request.PublishedDate ?? current.PublishedDate,
                    request.Notes ?? request.Why ?? current.Why,
                    request.RecommendedBy ?? current.RecommendedBy,
                    ReadNext: false),
                ct);
            if (!updated.Success)
                return ReadingListError(updated);

            ReadingListEntryDto entry = updated.Value!;
            if (request.BookId is { } linkBookId)
            {
                var linked = await list.LinkAsync(id, linkBookId, ct);
                if (!linked.Success)
                    return ReadingListError(linked);
                entry = linked.Value!;
            }

            if (request.IsNextUp is { } desired)
            {
                var all = await list.ListAsync(ct);
                var ids = all
                    .Where(item => item.NextPosition is not null)
                    .OrderBy(item => item.NextPosition)
                    .Select(item => item.Id)
                    .ToList();
                var isOnShelf = ids.Contains(id);
                if (desired && !isOnShelf)
                    ids.Add(id);
                else if (!desired && isOnShelf)
                    ids.Remove(id);

                var reordered = await list.SetNextAsync(ids, ct);
                if (!reordered.Success)
                    return ReadingListError(reordered);
                entry = reordered.Value!.Single(item => item.Id == id);
            }

            return Results.Ok(ToMobileReadingListEntry(entry));
        });

        group.MapDelete("/reading-list/{id:guid}", async (
            Guid id,
            HttpContext http,
            ICarrelDeviceDirectory directory,
            CancellationToken ct) =>
        {
            await using var db = await directory.OpenOwnerAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            var list = new ReadingListService(db);
            var result = await list.DeleteAsync(id, ct);
            return result.Success ? Results.NoContent() : ReadingListError(result);
        });
    }

    internal static MobileReadingListEntryDto ToMobileReadingListEntry(ReadingListEntryDto entry) =>
        new(
            Id: entry.Id.ToString("D"),
            Title: entry.Title,
            Author: entry.Author,
            Isbn: entry.Isbn,
            Notes: entry.Why,
            Why: entry.Why,
            RecommendedBy: entry.RecommendedBy,
            PublishedDate: entry.PublishedDate,
            NextPosition: entry.NextPosition,
            IsNextUp: entry.NextPosition is not null,
            CreatedAt: DateTime.SpecifyKind(entry.CreatedAt, DateTimeKind.Utc)
                .ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture),
            BookId: entry.OwnedBookId?.ToString("D") ?? entry.LinkedBookId?.ToString("D"),
            LinkedBookId: entry.LinkedBookId?.ToString("D"),
            CoverUrl: entry.OwnedCoverUrl,
            CoverVersion: entry.OwnedCoverVersion,
            SuggestedBooks: (entry.SuggestedBooks ?? [])
                .Select(suggestion => new MobileReadingListSuggestedBookDto(
                    suggestion.Id.ToString("D"),
                    suggestion.Title,
                    suggestion.Author,
                    suggestion.CoverUrl,
                    suggestion.CoverVersion))
                .ToList());

    internal static IResult ReadingListError<T>(ReadingListResult<T> result)
    {
        var status = result.ErrorCode switch
        {
            ReadingListErrorCodes.EntryNotFound or ReadingListErrorCodes.BookNotFound
                => StatusCodes.Status404NotFound,
            ReadingListErrorCodes.ListFull => StatusCodes.Status409Conflict,
            _ => StatusCodes.Status400BadRequest,
        };
        return Results.Json(
            new RuelleErrorResponse(result.ErrorMessage ?? result.ErrorCode ?? "invalid reading list entry"),
            statusCode: status);
    }

    /// <summary>
    /// Maps the paired-phone library snapshot routes. A phone reads all pages of
    /// <c>GET /mobile/v1/library</c> in order and removes books that are missing
    /// from its local copy only if the first page and the last page reported the
    /// same <c>revision</c>. A book added or changed between two pages moves the
    /// revision, so the phone keeps the books it already had. Library pages and
    /// <c>GET /mobile/v1/collections</c> carry a strong <c>ETag</c> over their
    /// content only, never over the revision, and a matching
    /// <c>If-None-Match</c> answers 304 without a body. Both 200 and 304 carry
    /// <c>X-Nostos-Revision</c> with the current revision and keep
    /// <c>Cache-Control: no-store</c>; the client handles the tags itself.
    /// Each library book carries an optional <c>added_at</c> (ISO 8601 UTC)
    /// from the book's <c>CreatedAt</c>, so a phone can sort by when the book
    /// was added; it is part of the page content and its ETag.
    /// </summary>
    private static void MapLibraryRoutes(RouteGroupBuilder group)
    {
        group.MapGet("/library/revision", async (
            HttpContext http,
            MobileLibraryService library,
            CancellationToken ct) =>
        {
            var response = await library.GetRevisionResponseAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            return Results.Ok(response);
        });

        group.MapGet("/library", async (
            string? after,
            int? limit,
            HttpContext http,
            MobileLibraryService library,
            CancellationToken ct) =>
        {
            var pageLimit = limit ?? MobileLibraryService.DefaultLimit;
            if (pageLimit is < 1 or > MobileLibraryService.MaxLimit)
            {
                return CompanionProtocolEndpoints.BadRequest(
                    $"limit must be 1-{MobileLibraryService.MaxLimit}");
            }

            Guid? afterId = null;
            if (!string.IsNullOrWhiteSpace(after))
            {
                if (!Guid.TryParse(after, out var parsed))
                    return CompanionProtocolEndpoints.BadRequest("invalid after");
                afterId = parsed;
            }

            var page = await library.ListLibraryAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                afterId,
                pageLimit,
                ct);
            return SnapshotResponse(
                http,
                page,
                page.Revision,
                MobileLibraryEtag.ForLibraryPage(page));
        });

        group.MapGet("/collections", async (
            HttpContext http,
            MobileLibraryService library,
            CancellationToken ct) =>
        {
            var response = await library.ListCollectionsAsync(
                CompanionProtocolEndpoints.OwnerOf(http),
                ct);
            return SnapshotResponse(
                http,
                response,
                response.Revision,
                MobileLibraryEtag.ForCollections(response));
        });
    }

    private static IResult SnapshotResponse<T>(
        HttpContext http,
        T body,
        string revision,
        EntityTagHeaderValue entityTag)
    {
        http.Response.Headers.ETag = entityTag.ToString();
        http.Response.Headers[RevisionHeaderName] = revision;
        return MatchesIfNoneMatch(http.Request, entityTag)
            ? Results.StatusCode(StatusCodes.Status304NotModified)
            : Results.Json(body);
    }

    private static bool MatchesIfNoneMatch(
        HttpRequest request,
        EntityTagHeaderValue entityTag)
    {
        var candidates = request.GetTypedHeaders().IfNoneMatch;
        if (candidates is null || candidates.Count == 0)
            return false;

        foreach (var candidate in candidates)
        {
            if (candidate.Equals(EntityTagHeaderValue.Any)
                || candidate.Compare(entityTag, useStrongComparison: false))
            {
                return true;
            }
        }

        return false;
    }

    private static string ResolveServerVersion() =>
        typeof(MobileProtocolEndpoints).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?
            .InformationalVersion?.Split('+')[0]
        ?? "1.0.0";
}

/// <summary>The only anonymous answer of <c>/mobile/v1</c>.</summary>
public sealed record MobileCapabilitiesResponse(
    [property: JsonPropertyName("protocol")] string Protocol,
    [property: JsonPropertyName("server_version")] string ServerVersion,
    [property: JsonPropertyName("features")] IReadOnlyList<string> Features);

/// <summary>
/// The opaque account id of the token's owner, and the profile a host with
/// accounts knows. A part that is not known is left out of the answer.
/// </summary>
public sealed record MobileAccountResponse(
    [property: JsonPropertyName("account")] string Account,
    [property: JsonPropertyName("name")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Name = null,
    [property: JsonPropertyName("email")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Email = null,
    [property: JsonPropertyName("plan")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Plan = null);
