using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Ruelle;
using Nostos.Product.Http;
using Nostos.Product.Services.Ai;
using Nostos.Product.Services.PageCapture;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// <c>POST /api/books/{bookId}/page-captures</c> and the same route on
/// <c>/mobile/v1</c> (issue #2078): the text a device read from a photographed
/// page, plus the reader's words, saved as a highlight with a note. The photo
/// itself is never sent here.
///
/// A capture that could not be placed is a 200 with its outcome and no note:
/// the client still has the words and offers to pick the passage by hand.
/// </summary>
public static class PageCaptureEndpoints
{
    public const int MaxPageTextChars = 20_000;
    public const int MaxWordsChars = 4_000;

    public sealed record PageCaptureBody(
        string? PageText,
        string? Words,
        int? Page = null,
        bool Spoken = false,
        string? ClientId = null,
        string? IdempotencyKey = null);

    public sealed record PageCaptureResponse(string Outcome, NoteDto? Note);

    private sealed record Failure(int StatusCode, string Code, string Message);

    public static IEndpointRouteBuilder MapPageCaptureEndpoints(this IEndpointRouteBuilder routes)
    {
        routes.MapPost("/api/books/{bookId:guid}/page-captures", async (
            Guid bookId,
            PageCaptureBody body,
            IServiceProvider services,
            CancellationToken ct) =>
        {
            var (response, failure) = await CaptureAsync(bookId, body, services, ct);
            return failure is null
                ? Results.Ok(response)
                : ApiErrors.Problem(failure.StatusCode, failure.Code, failure.Message);
        });
        return routes;
    }

    internal static void MapMobilePageCaptureRoute(this RouteGroupBuilder group) =>
        group.MapPost("/books/{bookId:guid}/page-captures", (
            Guid bookId,
            PageCaptureBody body,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
            scopes.RunAsync(CompanionProtocolEndpoints.OwnerOf(http), async (services, token) =>
            {
                var (response, failure) = await CaptureAsync(bookId, body, services, token);
                return failure is null
                    ? Results.Ok(response)
                    : Results.Json(new RuelleErrorResponse(failure.Message), statusCode: failure.StatusCode);
            }, ct));

    private static async Task<(PageCaptureResponse? Response, Failure? Failure)> CaptureAsync(
        Guid bookId,
        PageCaptureBody body,
        IServiceProvider services,
        CancellationToken ct)
    {
        (PageCaptureResponse?, Failure?) Fail(int status, string code, string message) =>
            (null, new Failure(status, code, message));

        if (string.IsNullOrWhiteSpace(body.PageText) || string.IsNullOrWhiteSpace(body.Words))
            return Fail(StatusCodes.Status400BadRequest, "page_capture_invalid", "The page's text and your words are both required.");
        if (body.PageText.Length > MaxPageTextChars || body.Words.Length > MaxWordsChars)
            return Fail(StatusCodes.Status400BadRequest, "page_capture_invalid", "The page or your words are too long for one capture.");
        if (string.IsNullOrWhiteSpace(body.ClientId) != string.IsNullOrWhiteSpace(body.IdempotencyKey)
            || body.ClientId?.Length > 64
            || body.IdempotencyKey?.Length > 128)
        {
            return Fail(
                StatusCodes.Status400BadRequest,
                "page_capture_invalid",
                "ClientId (64 characters) and IdempotencyKey (128) must be supplied together.");
        }

        if (!await services.GetRequiredService<IAiAccessPolicy>().IsAllowedAsync(ct))
            return Fail(StatusCodes.Status403Forbidden, LlmErrorCodes.AccessDenied, "AI is not available for this account.");
        if (!(await services.GetRequiredService<IAiProviderConfigResolver>().GetEffectiveLlmAsync(ct)).IsAvailable)
            return Fail(StatusCodes.Status503ServiceUnavailable, LlmErrorCodes.NotConfigured, "AI is not available on this server.");

        try
        {
            var result = await services.GetRequiredService<IPageCaptureService>().CaptureAsync(
                new PageCaptureRequest(
                    bookId,
                    body.PageText,
                    body.Words,
                    body.Page,
                    body.Spoken ? "voice" : "photo",
                    body.ClientId,
                    body.IdempotencyKey),
                ct);
            return result is null
                ? Fail(StatusCodes.Status404NotFound, "book_not_found", "Book not found.")
                : (new PageCaptureResponse(result.Outcome, result.Note), null);
        }
        catch (LlmException ex)
        {
            // The provider's own detail can name the operator's setup; the
            // code says enough for the client.
            return Fail(
                ex.Code switch
                {
                    LlmErrorCodes.RateLimited => StatusCodes.Status429TooManyRequests,
                    LlmErrorCodes.Timeout => StatusCodes.Status504GatewayTimeout,
                    LlmErrorCodes.Disabled or LlmErrorCodes.NotConfigured => StatusCodes.Status503ServiceUnavailable,
                    _ => StatusCodes.Status502BadGateway,
                },
                ex.Code,
                "The AI service could not read this capture. Try again.");
        }
        catch (AiUsageException ex)
        {
            return Fail(ex.StatusCode, ex.Code, ex.Message);
        }
    }
}
