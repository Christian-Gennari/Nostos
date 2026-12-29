using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.ReadingList;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1</c> reading-list link and acquired routes. The
/// reading-list service is resolved inside <see cref="IMobileOwnerScopeRunner"/>
/// for the device token's owner, so its book checks and its note creation run
/// in that owner's database.
/// </summary>
internal static class MobileReadingListWriteEndpoints
{
    internal static void MapMobileReadingListWriteRoutes(this RouteGroupBuilder group)
    {
        group.MapPut("/reading-list/{id:guid}/link", async (
            Guid id,
            MobileReadingListLinkRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var list = sp.GetRequiredService<IReadingListService>();
                var result = await list.LinkAsync(id, request.BookId, token);
                if (!result.Success)
                    return MobileProtocolEndpoints.ReadingListError(result);
                return Results.Ok(MobileProtocolEndpoints.ToMobileReadingListEntry(result.Value!));
            }, ct);
        });

        group.MapPost("/reading-list/{id:guid}/acquired", async (
            Guid id,
            MobileReadingListAcquiredRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (request?.BookId is not { } bookId || bookId == Guid.Empty)
                return CompanionProtocolEndpoints.BadRequest("book_id is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var list = sp.GetRequiredService<IReadingListService>();
                var result = await list.MarkAcquiredAsync(id, bookId, token);
                if (result.Success)
                    return Results.NoContent();
                // The entry is already gone: the phone got its answer on an
                // earlier try, so a retry still ends in the same state.
                if (string.Equals(
                        result.ErrorCode,
                        ReadingListErrorCodes.EntryNotFound,
                        StringComparison.Ordinal))
                {
                    return Results.NoContent();
                }
                return MobileProtocolEndpoints.ReadingListError(result);
            }, ct);
        });
    }
}
