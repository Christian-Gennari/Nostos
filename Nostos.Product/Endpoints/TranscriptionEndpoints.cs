using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Configuration;
using Nostos.Backend.Services.Ai;
using Nostos.Product.Http;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// <c>POST /api/assistant/transcribe</c> — voice capture's server-side seam
/// (issue #262 §3), also exposed as <c>POST /mobile/v1/assistant/transcribe</c>.
///
/// The browser uploads audio and receives text; it never holds the provider
/// credential, so the permanent key cannot leak. Raw audio is streamed straight
/// through to the provider and is never written to disk here — in a worktree
/// <c>Nostos.Backend/Storage</c> is a symlink into the live library, so a stray
/// temp copy would be destructive rather than merely untidy.
///
/// Every failure is returned as data with a stable code, so nothing auto-retries
/// and quietly spends the user's rationed transcription quota. The endpoint is
/// mapped even when the integration is disabled, so a client gets a typed
/// "disabled" answer instead of a 404 or a 500.
/// </summary>
public static class TranscriptionEndpoints
{
    public const string Route = "/api/assistant/transcribe";

    public static IEndpointRouteBuilder MapTranscriptionEndpoints(this IEndpointRouteBuilder routes)
    {
        var group = routes.MapGroup("/api/assistant");
        group.MapPost("/transcribe", async (
            HttpRequest request,
            IServiceProvider services,
            CancellationToken ct) => ToHttpResult(await TranscribeAsync(request, services, ct)));
        return routes;
    }

    /// <summary>The outcome of one transcription attempt, independent of the HTTP envelope.</summary>
    public sealed record TranscriptionOutcome(
        int StatusCode,
        TranscriptionResponse? Response,
        string? ErrorCode,
        string? ErrorMessage)
    {
        public bool Succeeded => Response is not null;

        public static TranscriptionOutcome Ok(TranscriptionResponse response) =>
            new(StatusCodes.Status200OK, response, null, null);

        public static TranscriptionOutcome Failure(int statusCode, string code, string detail) =>
            new(statusCode, null, code, detail);
    }

    /// <summary>The web endpoint's Problem Details answer for a transcription outcome.</summary>
    public static IResult ToHttpResult(TranscriptionOutcome outcome) =>
        outcome.Succeeded
            ? Results.Ok(outcome.Response)
            : ApiErrors.Problem(outcome.StatusCode, outcome.ErrorCode!, outcome.ErrorMessage);

    /// <summary>
    /// Runs one transcription against the services in <paramref name="services"/>.
    /// Both the web route and the paired-phone route call this one method; the
    /// phone route supplies the owner-scoped provider container.
    /// </summary>
    public static async Task<TranscriptionOutcome> TranscribeAsync(
        HttpRequest request,
        IServiceProvider services,
        CancellationToken ct)
    {
        var provider = services.GetRequiredService<ISTtProvider>();
        var options = services.GetRequiredService<SpeechOptions>();
        var config = services.GetRequiredService<IAiProviderConfigResolver>();
        var access = services.GetRequiredService<IAiAccessPolicy>();
        var usage = services.GetRequiredService<IAiUsageAccountingService>();

        if (!await access.IsAllowedAsync(ct))
        {
            return TranscriptionOutcome.Failure(
                StatusCodes.Status403Forbidden,
                SttErrorCodes.AccessDenied,
                "The host policy does not allow voice transcription for this request.");
        }

        // Availability is derived (enabled && baseUrl && model; a key is
        // optional for a local server), exactly like the assistant's gate: an
        // enabled-but-unconfigured surface is a typed 503, never a startup
        // failure or a 500. A credential is only tested for presence when the
        // host requires one.
        var effective = await config.GetEffectiveSttAsync(ct);
        if (!effective.Enabled)
        {
            return TranscriptionOutcome.Failure(
                StatusCodes.Status503ServiceUnavailable,
                SttErrorCodes.Disabled,
                "Speech-to-text is disabled on this server.");
        }

        if (!effective.IsAvailable)
        {
            return TranscriptionOutcome.Failure(
                StatusCodes.Status503ServiceUnavailable,
                SttErrorCodes.NotConfigured,
                SttException.NotConfigured(effective.ApiKeyEnvironmentVariable).Message);
        }

        if (!request.HasFormContentType)
        {
            return TranscriptionOutcome.Failure(
                StatusCodes.Status400BadRequest,
                SttErrorCodes.InvalidRequest,
                "Expected a multipart/form-data request with a 'file' part.");
        }

        IFormCollection form;
        try
        {
            form = await request.ReadFormAsync(ct);
        }
        catch (InvalidDataException)
        {
            return TranscriptionOutcome.Failure(
                StatusCodes.Status400BadRequest,
                SttErrorCodes.InvalidRequest,
                "The multipart form could not be read.");
        }

        var file = form.Files.GetFile("file");
        if (file is null || file.Length == 0)
        {
            return TranscriptionOutcome.Failure(
                StatusCodes.Status400BadRequest,
                SttErrorCodes.InvalidRequest,
                "A non-empty 'file' part is required.");
        }

        if (options.MaxUploadBytes > 0 && file.Length > options.MaxUploadBytes)
        {
            return TranscriptionOutcome.Failure(
                StatusCodes.Status413PayloadTooLarge,
                SttErrorCodes.TooLarge,
                $"The audio upload exceeds the {options.MaxUploadBytes} byte limit.");
        }

        var language = form["language"].ToString();
        var languageHint = string.IsNullOrWhiteSpace(language) ? null : language.Trim();

        AiUsageLease? usageLease;
        try
        {
            usageLease = await usage.BeginSttAsync(ct);
        }
        catch (AiUsageException ex)
        {
            return TranscriptionOutcome.Failure(ex.StatusCode, ex.Code, ex.Message);
        }

        SttResult result;
        try
        {
            // Streamed, not copied: the form file's stream is handed to the
            // provider and released when this scope ends. Nothing is written to
            // Storage or to a temp file of our own.
            await using var audio = file.OpenReadStream();
            result = await provider.TranscribeAsync(
                audio,
                file.FileName,
                file.ContentType,
                languageHint,
                ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            await usage.CompleteSttAsync(
                usageLease,
                new TranscriptionUsage(1, null, "Cancelled"),
                CancellationToken.None);
            throw;
        }
        catch (SttException ex)
        {
            await usage.CompleteSttAsync(
                usageLease,
                new TranscriptionUsage(1, null, "ProviderError"),
                CancellationToken.None);
            return TranscriptionOutcome.Failure(StatusFor(ex.Code), ex.Code, ex.Message);
        }
        catch
        {
            await usage.CompleteSttAsync(
                usageLease,
                new TranscriptionUsage(1, null, "ProviderError"),
                CancellationToken.None);
            throw;
        }

        // The duration cap is a policy on what was returned, not a pre-flight
        // check: the gateway has no length probe, so this is the only place it
        // can be applied.
        if (options.MaxDurationSeconds > 0
            && result.DurationSeconds is > 0
            && result.DurationSeconds > options.MaxDurationSeconds)
        {
            await usage.CompleteSttAsync(
                usageLease,
                new TranscriptionUsage(1, result.DurationSeconds, "TooLong"),
                CancellationToken.None);
            return TranscriptionOutcome.Failure(
                StatusCodes.Status422UnprocessableEntity,
                SttErrorCodes.TooLong,
                $"The audio is {result.DurationSeconds:0.#}s, above the {options.MaxDurationSeconds:0.#}s limit.");
        }

        await usage.CompleteSttAsync(
            usageLease,
            new TranscriptionUsage(1, result.DurationSeconds, "Completed"),
            CancellationToken.None);

        return TranscriptionOutcome.Ok(new TranscriptionResponse(
            result.Text,
            result.Language,
            result.DurationSeconds));
    }

    /// <summary>
    /// Code → HTTP status. Kept as data: a permission problem is a bad gateway
    /// (our credential, not the caller's), never a 401 the browser would read as
    /// "the user is not signed in".
    /// </summary>
    private static int StatusFor(string code) => code switch
    {
        SttErrorCodes.AccessDenied => StatusCodes.Status403Forbidden,
        SttErrorCodes.Disabled or SttErrorCodes.NotConfigured => StatusCodes.Status503ServiceUnavailable,
        SttErrorCodes.RateLimited => StatusCodes.Status429TooManyRequests,
        SttErrorCodes.Timeout => StatusCodes.Status504GatewayTimeout,
        SttErrorCodes.TooLarge => StatusCodes.Status413PayloadTooLarge,
        SttErrorCodes.TooLong => StatusCodes.Status422UnprocessableEntity,
        SttErrorCodes.UnsupportedFormat => StatusCodes.Status415UnsupportedMediaType,
        SttErrorCodes.InvalidRequest => StatusCodes.Status400BadRequest,
        _ => StatusCodes.Status502BadGateway,
    };

    /// <summary>The JSON body returned on success.</summary>
    public sealed record TranscriptionResponse(
        string Text,
        string? Language,
        double? DurationSeconds);
}
