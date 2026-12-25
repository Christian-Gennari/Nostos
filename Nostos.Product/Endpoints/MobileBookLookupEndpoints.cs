using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Serialization;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Mobile;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1/books/lookup/{isbn}</c> route. The ISBN validation
/// and provider lookup are the web <see cref="BookLookupService"/> rules; the
/// response is the web metadata with every field name in snake_case. The
/// lookup runs inside <see cref="IMobileOwnerScopeRunner"/> so every mobile
/// route passes the owner seam and a host may bind its HTTP client per owner.
/// </summary>
internal static class MobileBookLookupEndpoints
{
    private static readonly JsonSerializerOptions SnakeCaseJson = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new UtcDateTimeJsonConverter() },
    };

    internal static void MapMobileBookLookupRoute(this RouteGroupBuilder group)
    {
        group.MapGet("/books/lookup/{isbn}", async (
            string isbn,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var normalizedIsbn = BookIdentityNormalizer.NormalizeIsbn(isbn);
                if (normalizedIsbn is null)
                {
                    return MobileWriteResults.Error(
                        StatusCodes.Status400BadRequest,
                        "Enter a valid ISBN-10 or ISBN-13.");
                }

                var lookup = sp.GetRequiredService<BookLookupService>();
                var outcome = await lookup.LookupCombinedDetailedAsync(normalizedIsbn, token);
                if (outcome.Metadata is not null)
                    return Results.Json(outcome.Metadata, SnakeCaseJson);

                if (outcome.Failed)
                {
                    return MobileWriteResults.Error(
                        StatusCodes.Status503ServiceUnavailable,
                        "Book metadata services are temporarily unavailable. Please try again.");
                }

                return MobileWriteResults.Error(
                    StatusCodes.Status404NotFound,
                    "No book metadata found for this ISBN.");
            }, ct);
        });
    }
}
