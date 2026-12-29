namespace Nostos.Backend.Services.Ai;

/// <summary>The provider surfaces the settings page owns.</summary>
public enum AiProviderKind
{
    Llm,
    Stt,
    Embedding,
    AlignmentTranscription,
    /// <summary>The read-aloud speech server (text to speech).</summary>
    Tts,
}

/// <summary>
/// Supported alignment transcription wire formats.
///
/// <para>
/// <see cref="OpenAiMultipart"/> uses
/// POST {BaseUrl}/v1/audio/transcriptions with multipart/form-data
/// fields file, model, response_format=verbose_json and optional language.
/// The response is JSON containing text and optionally language and duration.
/// </para>
///
/// <para>
/// <see cref="JsonBase64"/> implements one specific JSON transcription
/// protocol, not a generic JSON transcription API. It sends
/// POST {BaseUrl}/v4/ai/transcription-model, unless BaseUrl already ends
/// in that path. Authentication is HTTP Bearer and an API key is required;
/// keyless local servers use <see cref="OpenAiMultipart"/>. Required headers are
/// ai-gateway-protocol-version: 0.0.1,
/// ai-transcription-model-specification-version: 4 and
/// ai-model-id: {Model}.
/// The JSON request body is
/// {"audio":"&lt;base64 WAV bytes&gt;","mediaType":"audio/wav"}.
/// The response is a JSON object containing a required string text,
/// optional string language, and optional numeric durationInSeconds.
/// Only WAV audio is supported by this transport.
/// </para>
///
/// <para>
/// Selecting json-base64 does not make arbitrary providers using JSON
/// compatible. An upstream service must implement this exact protocol.
/// Model discovery is separately supported only where the provider exposes
/// a compatible /models or /v1/models endpoint.
/// </para>
/// </summary>
public static class AlignmentTranscriptionApiStyles
{
    public const string OpenAiMultipart = "openai-multipart";
    public const string JsonBase64 = "json-base64";

    public static bool IsSupported(string? value) =>
        value is OpenAiMultipart or JsonBase64;
}

/// <summary>
/// The effective configuration for one provider surface: the stored override
/// when set, otherwise the host's existing configuration fallback.
/// </summary>
/// <param name="KeyRequired">
/// Whether <see cref="IsAvailable"/> also requires <see cref="HasKey"/>. True
/// by default for hosts whose managed providers always authenticate with a
/// key (Nostos Cloud). SelfHosted sets it false so Ollama, llama.cpp, Speaches
/// and other local servers on the owner's network can run without a login.
/// </param>
public sealed record EffectiveAiProviderConfig(
    bool Enabled,
    string BaseUrl,
    string Model,
    string ApiKeyEnvironmentVariable,
    string? ApiKey,
    bool KeyFromServerEnv,
    bool KeyRequired = true)
{
    /// <summary>
    /// A credential is present (stored or from the environment variable). When
    /// <see cref="KeyRequired"/> is false, a key is optional.
    /// </summary>
    public bool HasKey => !string.IsNullOrWhiteSpace(ApiKey);

    /// <summary>
    /// The single derived answer to "can this surface run": enabled, addressed,
    /// and given a model, with a key when the host requires one. Enabling a
    /// surface without a key must never throw at startup.
    /// </summary>
    public bool IsAvailable =>
        Enabled
        && !string.IsNullOrWhiteSpace(BaseUrl)
        && !string.IsNullOrWhiteSpace(Model)
        && (!KeyRequired || HasKey);
}

/// <summary>
/// Effective alignment settings, including the wire format and whether the
/// ordinary voice transcription configuration was selected.
/// </summary>
public sealed record EffectiveAlignmentSttConfig(
    EffectiveAiProviderConfig Provider,
    string ApiStyle,
    bool UseVoiceTranscription)
{
    public bool Enabled => Provider.Enabled;

    /// <summary>
    /// The JSON/base64 transport is a bearer-authenticated gateway protocol,
    /// so it always requires a key. The OpenAI-compatible multipart transport
    /// accepts a keyless local server when the host allows one.
    /// </summary>
    public bool IsAvailable =>
        Provider.IsAvailable
        && (ApiStyle != AlignmentTranscriptionApiStyles.JsonBase64 || Provider.HasKey);
    public bool HasKey => Provider.HasKey;
    public string BaseUrl => Provider.BaseUrl;
    public string Model => Provider.Model;
    public string? ApiKey => Provider.ApiKey;
    public string ApiKeyEnvironmentVariable => Provider.ApiKeyEnvironmentVariable;
    public bool KeyFromServerEnv => Provider.KeyFromServerEnv;
}

/// <summary>
/// Read-only access to effective provider configurations.
/// </summary>
public interface IAiProviderConfigResolver
{
    Task<EffectiveAiProviderConfig> GetEffectiveLlmAsync(CancellationToken ct = default);

    Task<EffectiveAiProviderConfig> GetEffectiveSttAsync(CancellationToken ct = default);

    /// <summary>
    /// A host that predates embeddings keeps compiling and reports the surface
    /// as unavailable.
    /// </summary>
    Task<EffectiveAiProviderConfig> GetEffectiveEmbeddingAsync(CancellationToken ct = default) =>
        Task.FromResult(new EffectiveAiProviderConfig(
            Enabled: false,
            BaseUrl: string.Empty,
            Model: string.Empty,
            ApiKeyEnvironmentVariable: string.Empty,
            ApiKey: null,
            KeyFromServerEnv: false));

    /// <summary>
    /// The read-aloud speech server. A host that predates the setting keeps
    /// compiling and reports it as off.
    /// </summary>
    Task<EffectiveAiProviderConfig> GetEffectiveTtsAsync(CancellationToken ct = default) =>
        Task.FromResult(new EffectiveAiProviderConfig(
            Enabled: false,
            BaseUrl: string.Empty,
            Model: string.Empty,
            ApiKeyEnvironmentVariable: string.Empty,
            ApiKey: null,
            KeyFromServerEnv: false));

    /// <summary>
    /// Older hosts transparently use the voice transcription configuration.
    /// </summary>
    async Task<EffectiveAlignmentSttConfig> GetEffectiveAlignmentSttAsync(
        CancellationToken ct = default) =>
        new(
            await GetEffectiveSttAsync(ct),
            AlignmentTranscriptionApiStyles.OpenAiMultipart,
            UseVoiceTranscription: true);
}

/// <summary>
/// A request that fails validation (bad URL, empty model, unknown kind).
/// </summary>
public sealed class AiProviderValidationException(string message) : Exception(message);

/// <summary>
/// The upstream provider could not satisfy a models/test call.
/// </summary>
public sealed class AiProviderUpstreamException(string message) : Exception(message);
