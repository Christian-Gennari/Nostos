using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Serialization;
using Nostos.Backend.Configuration;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Services.Ai;

/// <summary>
/// Speech-to-text against any OpenAI-compatible transcription
/// route (<c>POST {BaseUrl}/v1/audio/transcriptions</c>).
///
/// One provider, one call. The credential and endpoint are read at call time
/// from the EFFECTIVE configuration — the stored override when set, otherwise
/// the appsettings/environment fallback (see <see cref="IAiProviderConfigResolver"/>)
/// — and the key, when present, is attached only to the outbound request: it
/// is never logged, returned, or handed to the client. A blank key omits the
/// Authorization header for a keyless local server on the owner's network.
/// The model id is sent exactly as configured: the <c>groq/</c> prefix is
/// load-bearing, and a bare <c>whisper-1</c> would route to an uncredentialed
/// provider instead.
///
/// Failures are translated into <see cref="SttException"/> with a stable code.
/// There is no retry loop anywhere here; a failed call is a failed call.
/// </summary>
public sealed class OpenAiCompatibleSttProvider(
    IHttpClientFactory httpClientFactory,
    SpeechOptions options,
    IAiProviderConfigResolver config,
    ILogger<OpenAiCompatibleSttProvider> logger) : ISTtProvider
{
    /// <summary>Name of the registered <see cref="IHttpClientFactory"/> client.</summary>
    public const string HttpClientName = "stt-openai-compatible";

    private const string TranscriptionsPath = "v1/audio/transcriptions";

    // verbose_json is what carries language + duration; plain json carries only
    // text. The gateway's text field arrives with a leading space, so it is
    // trimmed before it leaves this class.
    private const string ResponseFormat = "verbose_json";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public async Task<SttResult> TranscribeAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(audio);

        var effective = await config.GetEffectiveSttAsync(ct);
        return await TranscribeWithConfigAsync(
            audio, fileName, contentType, languageHint, effective, includeTimestamps: false, ct);
    }

    public async Task<SttResult> TranscribeWithTimestampsAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(audio);

        var effective = await config.GetEffectiveSttAsync(ct);
        return await TranscribeWithConfigAsync(
            audio, fileName, contentType, languageHint, effective, includeTimestamps: true, ct);
    }

    /// <summary>
    /// Sends one multipart transcription using a previously resolved configuration.
    /// Alignment uses this without changing the voice provider's default settings.
    /// </summary>
    public Task<SttResult> TranscribeWithConfigAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        EffectiveAiProviderConfig effective,
        CancellationToken ct = default) =>
        TranscribeWithConfigAsync(
            audio, fileName, contentType, languageHint, effective, includeTimestamps: false, ct);

    /// <summary>
    /// Sends one multipart transcription using a previously resolved configuration,
    /// optionally requesting word- and segment-level timestamp granularities.
    /// </summary>
    public async Task<SttResult> TranscribeWithConfigAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        EffectiveAiProviderConfig effective,
        bool includeTimestamps,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(audio);
        ArgumentNullException.ThrowIfNull(effective);

        if (!effective.Enabled)
        {
            throw SttException.Disabled();
        }

        if (string.IsNullOrWhiteSpace(effective.BaseUrl) || string.IsNullOrWhiteSpace(effective.Model))
        {
            throw SttException.NotConfigured(
                $"Speech:BaseUrl and Speech:Model must both be set (missing "
                + $"{(string.IsNullOrWhiteSpace(effective.BaseUrl) ? nameof(SpeechOptions.BaseUrl) : nameof(SpeechOptions.Model))}).");
        }

        using var form = new MultipartFormDataContent();
        var fileContent = new StreamContent(audio);
        if (!string.IsNullOrWhiteSpace(contentType))
        {
            // MediaRecorder commonly returns a parameterized browser MIME type,
            // e.g. "audio/webm;codecs=opus". The MediaTypeHeaderValue(string)
            // constructor accepts only a bare media type and throws FormatException
            // for that real browser value. Parse the full header instead so codec
            // parameters survive the proxy hop to the STT provider.
            if (!MediaTypeHeaderValue.TryParse(contentType, out var parsedContentType))
            {
                throw SttException.UnsupportedFormat(contentType);
            }

            fileContent.Headers.ContentType = parsedContentType;
        }

        form.Add(fileContent, "file", string.IsNullOrWhiteSpace(fileName) ? "audio" : fileName);
        // Sent verbatim. Do not "simplify" the groq/ prefix away.
        form.Add(new StringContent(effective.Model), "model");
        form.Add(new StringContent(ResponseFormat), "response_format");
        if (includeTimestamps)
        {
            form.Add(new StringContent("word"), "timestamp_granularities[]");
            form.Add(new StringContent("segment"), "timestamp_granularities[]");
        }
        // Whisper accepts only a bare ISO-639-1 code and answers anything else
        // (book metadata such as "en-GB", "eng" or "English") with HTTP 400.
        // The language is a hint, so an unrecognised value is left out and
        // Whisper detects it instead.
        var language = WhisperLanguageHint.Normalize(languageHint);
        if (language is not null)
        {
            form.Add(new StringContent(language), "language");
        }
        else if (!string.IsNullOrWhiteSpace(languageHint))
        {
            logger.LogDebug(
                "Transcription dropped unrecognised language hint {LanguageHint}; Whisper will detect the language.",
                languageHint);
        }

        using var request = new HttpRequestMessage(HttpMethod.Post, BuildUri(effective.BaseUrl))
        {
            Content = form,
        };
        if (!string.IsNullOrWhiteSpace(effective.ApiKey))
        {
            request.Headers.Authorization =
                new AuthenticationHeaderValue("Bearer", effective.ApiKey.Trim());
        }

        var client = httpClientFactory.CreateClient(HttpClientName);

        HttpResponseMessage response;
        try
        {
            // A single send: no retry handler, no loop. Buffered so the client
            // timeout covers the body as well as the headers, and a connection
            // that drops mid-body is a provider failure rather than an
            // untyped exception from the read below (#1466). A transcript is
            // small, and an error body is cut to a short detail.
            response = await client.SendAsync(request, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Cancellation is not a provider failure. Let it stay a cancellation.
            throw;
        }
        catch (HttpRequestException ex)
        {
            throw SttException.ProviderFailure(
                $"the gateway could not be reached ({ex.Message})");
        }
        catch (TaskCanceledException)
        {
            // The client's own timeout, not the caller's cancellation.
            throw SttException.TimedOut();
        }

        using (response)
        {
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            {
                throw SttException.PermissionDenied();
            }

            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                throw SttException.RateLimited(SttException.ReadRetryAfter(response));
            }

            if (response.StatusCode == HttpStatusCode.RequestEntityTooLarge)
            {
                throw SttException.TooLarge(options.MaxUploadBytes);
            }

            if (response.StatusCode == HttpStatusCode.UnsupportedMediaType)
            {
                throw SttException.UnsupportedFormat(contentType);
            }

            if (!response.IsSuccessStatusCode)
            {
                // Providers explain a rejection in the body ("language ... is
                // not supported", "file is too short"...). Log a bounded reason
                // so the failure is diagnosable; the body carries no transcript
                // or credential.
                var reason = await ReadErrorReasonAsync(response, ct);
                logger.LogWarning(
                    "Transcription failed with HTTP {StatusCode} (model {Model}, language {Language}, timestamps {Timestamps}): {Reason}",
                    (int)response.StatusCode,
                    effective.Model,
                    language ?? "auto",
                    includeTimestamps,
                    reason);

                var detail = await ProviderErrorDetail.ReadAsync(response, ct);
                throw SttException.ProviderFailure(
                    $"HTTP {(int)response.StatusCode}{(detail is null ? string.Empty : $": {detail}")}");
            }

            var body = await response.Content.ReadAsStringAsync(ct);
            var result = ParseResponse(body);

            // Deliberately no audio content and no credential in this line.
            logger.LogDebug(
                "Transcribed audio with model {Model}: language {Language}, duration {Duration}s.",
                effective.Model,
                result.Language,
                result.DurationSeconds);

            return result;
        }
    }

    internal const int MaxErrorReasonLength = 300;

    private static async Task<string> ReadErrorReasonAsync(
        HttpResponseMessage response,
        CancellationToken ct)
    {
        string body;
        try
        {
            body = await response.Content.ReadAsStringAsync(ct);
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException)
        {
            return "(error body unreadable)";
        }

        if (string.IsNullOrWhiteSpace(body))
            return "(empty error body)";

        var reason = body;
        try
        {
            using var document = JsonDocument.Parse(body);
            if (document.RootElement.ValueKind == JsonValueKind.Object
                && document.RootElement.TryGetProperty("error", out var error))
            {
                if (error.ValueKind == JsonValueKind.Object
                    && error.TryGetProperty("message", out var message)
                    && message.ValueKind == JsonValueKind.String)
                {
                    reason = message.GetString() ?? body;
                }
                else if (error.ValueKind == JsonValueKind.String)
                {
                    reason = error.GetString() ?? body;
                }
            }
        }
        catch (JsonException)
        {
            // Not JSON (a proxy page, plain text): log the bounded raw text.
        }

        reason = reason.ReplaceLineEndings(" ").Trim();
        return reason.Length <= MaxErrorReasonLength
            ? reason
            : string.Concat(reason.AsSpan(0, MaxErrorReasonLength), "…");
    }

    private static Uri BuildUri(string baseUrl) => new(TranscriptionUrl(baseUrl));

    /// <summary>
    /// The transcription route for an endpoint written with or without its API
    /// version. Settings asks for the base URL "including /v1", as it does for
    /// the reading assistant, so <c>https://api.openai.com/v1</c> and
    /// <c>https://api.openai.com</c> must both reach
    /// <c>/v1/audio/transcriptions</c> rather than <c>/v1/v1/…</c>.
    /// </summary>
    public static string TranscriptionUrl(string baseUrl)
    {
        var trimmed = baseUrl.Trim().TrimEnd('/');
        var lastSegment = trimmed[(trimmed.LastIndexOf('/') + 1)..];
        var versioned = lastSegment.Length >= 2
            && (lastSegment[0] == 'v' || lastSegment[0] == 'V')
            && lastSegment[1..].All(char.IsAsciiDigit);
        return versioned
            ? $"{trimmed}/audio/transcriptions"
            : $"{trimmed}/{TranscriptionsPath}";
    }

    private static SttResult ParseResponse(string body)
    {
        VerboseTranscript? transcript;
        try
        {
            transcript = JsonSerializer.Deserialize<VerboseTranscript>(body, JsonOptions);
        }
        catch (JsonException ex)
        {
            throw SttException.InvalidResponse($"the body was not JSON ({ex.Message})");
        }

        if (transcript is null)
        {
            throw SttException.InvalidResponse("the body was empty");
        }

        List<SttSegment>? segments = null;
        List<SttWord>? words = null;

        if (transcript.Segments is { Count: > 0 })
        {
            segments = new List<SttSegment>(transcript.Segments.Count);
            foreach (var seg in transcript.Segments)
            {
                if (seg is null ||
                    seg.Start is not { } start ||
                    seg.End is not { } end ||
                    !double.IsFinite(start) ||
                    !double.IsFinite(end) ||
                    start < 0 ||
                    end < start)
                {
                    continue;
                }

                var segText = (seg.Text ?? string.Empty).Trim();
                if (segText.Length > 0)
                {
                    segments.Add(new SttSegment(start, end, segText));
                }

                if (transcript.Words is not { Count: > 0 } && seg.Words is { Count: > 0 })
                {
                    words ??= new List<SttWord>();
                    AppendValidWords(words, seg.Words);
                }
            }

            if (segments.Count == 0)
            {
                segments = null;
            }
        }

        if (transcript.Words is { Count: > 0 })
        {
            words = new List<SttWord>(transcript.Words.Count);
            AppendValidWords(words, transcript.Words);
        }

        if (words is { Count: 0 })
        {
            words = null;
        }

        // The gateway returns a leading space on the text. Trim it here so no
        // caller has to know that quirk.
        return new SttResult(
            (transcript.Text ?? string.Empty).Trim(),
            transcript.Language,
            transcript.Duration,
            segments,
            words);
    }

    private static void AppendValidWords(List<SttWord> destination, IReadOnlyList<VerboseWord?> source)
    {
        foreach (var word in source)
        {
            if (word is null ||
                word.Start is not { } start ||
                word.End is not { } end ||
                !double.IsFinite(start) ||
                !double.IsFinite(end) ||
                start < 0 ||
                end < start)
            {
                continue;
            }

            var text = (word.Word ?? string.Empty).Trim();
            if (text.Length > 0)
            {
                destination.Add(new SttWord(text, start, end));
            }
        }
    }

    /// <summary>The subset of the verbose_json response this provider reads.</summary>
    private sealed record VerboseTranscript(
        [property: JsonPropertyName("text")] string? Text,
        [property: JsonPropertyName("language")] string? Language,
        [property: JsonPropertyName("duration")] double? Duration,
        [property: JsonPropertyName("segments")] IReadOnlyList<VerboseSegment?>? Segments = null,
        [property: JsonPropertyName("words")] IReadOnlyList<VerboseWord?>? Words = null);

    private sealed record VerboseSegment(
        [property: JsonPropertyName("start")] double? Start,
        [property: JsonPropertyName("end")] double? End,
        [property: JsonPropertyName("text")] string? Text,
        [property: JsonPropertyName("words")] IReadOnlyList<VerboseWord?>? Words = null);

    private sealed record VerboseWord(
        [property: JsonPropertyName("word")] string? Word,
        [property: JsonPropertyName("start")] double? Start,
        [property: JsonPropertyName("end")] double? End);
}
