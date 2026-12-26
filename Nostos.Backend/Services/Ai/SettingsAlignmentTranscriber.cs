using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Services.Ai;

/// <summary>
/// SelfHosted alignment transcription: uses the "alignment transcription"
/// section from Settings, which falls back to the voice transcription
/// configuration unless the user gave alignment its own provider.
/// </summary>
/// <remarks>
/// Transient upstream 429 responses are retried with bounded backoff over a
/// buffered snapshot of a seekable audio stream, so one rate-limit burst does
/// not abort an alignment pass or an audiobook sync. Non-rate-limit failures
/// are never retried.
/// </remarks>
public sealed class SettingsAlignmentTranscriber(
    AlignmentSttProvider provider,
    IAiProviderConfigResolver configuration,
    ILogger<SettingsAlignmentTranscriber>? logger = null,
    TimeProvider? clock = null) : IAlignmentTranscriber
{
    internal static readonly TimeSpan[] RateLimitBackoffs =
    [
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(15),
        TimeSpan.FromSeconds(30),
    ];

    private readonly TimeProvider _clock = clock ?? TimeProvider.System;

    public async Task<bool> IsAvailableAsync(CancellationToken ct = default) =>
        (await configuration.GetEffectiveAlignmentSttAsync(ct)).IsAvailable;

    public Task<SttResult> TranscribeAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        CancellationToken ct = default) =>
        TranscribeCoreAsync(audio, fileName, contentType, languageHint, includeTimestamps: false, ct);

    public Task<SttResult> TranscribeWithTimestampsAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        CancellationToken ct = default) =>
        TranscribeCoreAsync(audio, fileName, contentType, languageHint, includeTimestamps: true, ct);

    private async Task<SttResult> TranscribeCoreAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        bool includeTimestamps,
        CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(audio);

        if (!audio.CanSeek)
        {
            return await TranscribeOnceAsync(
                audio, fileName, contentType, languageHint, includeTimestamps, ct);
        }

        // MultipartFormDataContent/StreamContent disposes the stream passed to
        // the provider on every attempt. Snapshot a read-only view so transient
        // upstream 429 retries can replay cleanly without disturbing the caller.
        var payload = await MaterializeSeekableAsync(audio, ct);

        for (var attempt = 0; ; attempt++)
        {
            ct.ThrowIfCancellationRequested();

            try
            {
                using var attemptStream = new MemoryStream(
                    payload.Array!, payload.Offset, payload.Count, writable: false);
                return await TranscribeOnceAsync(
                    attemptStream, fileName, contentType, languageHint, includeTimestamps, ct);
            }
            catch (SttException ex) when (
                string.Equals(ex.Code, SttErrorCodes.RateLimited, StringComparison.Ordinal)
                && attempt < RateLimitBackoffs.Length)
            {
                var delay = RateLimitBackoffs[attempt];
                logger?.LogInformation(
                    "Self-hosted alignment transcription returned rate-limited (attempt {Attempt}/{MaxAttempts}); retrying after {DelaySeconds}s.",
                    attempt + 1,
                    RateLimitBackoffs.Length + 1,
                    delay.TotalSeconds);
                await Task.Delay(delay, _clock, ct);
            }
        }
    }

    private Task<SttResult> TranscribeOnceAsync(
        Stream audio,
        string fileName,
        string? contentType,
        string? languageHint,
        bool includeTimestamps,
        CancellationToken ct) =>
        includeTimestamps
            ? provider.TranscribeWithTimestampsAsync(audio, fileName, contentType, languageHint, ct)
            : provider.TranscribeAsync(audio, fileName, contentType, languageHint, ct);

    private static async Task<ArraySegment<byte>> MaterializeSeekableAsync(
        Stream audio,
        CancellationToken ct)
    {
        var origin = audio.Position;
        if (audio is MemoryStream ms
            && origin == 0
            && ms.TryGetBuffer(out var buffer))
        {
            return buffer;
        }

        using var copy = new MemoryStream();
        await audio.CopyToAsync(copy, ct);
        audio.Position = origin;
        return new ArraySegment<byte>(copy.ToArray());
    }
}
