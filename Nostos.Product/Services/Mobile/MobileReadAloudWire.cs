using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Wire bodies for the paired-phone read-aloud routes. Field names are the web
/// read-aloud fields in snake_case; the speech request carries the same body
/// fields as the web route.
/// </summary>
public sealed record MobileReadAloudStatusResponse(
    [property: JsonPropertyName("available")] bool Available,
    [property: JsonPropertyName("managed")] bool Managed,
    [property: JsonPropertyName("default_voice")] string? DefaultVoice,
    [property: JsonPropertyName("voices")] IReadOnlyList<MobileReadAloudVoiceDto> Voices,
    [property: JsonPropertyName("max_characters")] int MaxCharacters,
    [property: JsonPropertyName("reason")] string? Reason);

public sealed record MobileReadAloudVoiceDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("language")] string Language);

public sealed record MobileReadAloudSpeechRequest(
    [property: JsonPropertyName("text")] string? Text = null,
    [property: JsonPropertyName("voice")] string? Voice = null,
    [property: JsonPropertyName("language")] string? Language = null);

public sealed record MobileReadAloudErrorResponse(
    [property: JsonPropertyName("error")] string Error,
    [property: JsonPropertyName("code")] string Code);
