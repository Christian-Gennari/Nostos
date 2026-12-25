using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Wire body for the paired-phone read-along prepare route. Status and map
/// payloads stay the web reader's camelCase payloads unchanged.
/// </summary>
public sealed record MobileReadAlongPrepareRequest(
    [property: JsonPropertyName("priority_audio_seconds")] double? PriorityAudioSeconds = null,
    [property: JsonPropertyName("priority_spine_index")] int? PrioritySpineIndex = null,
    [property: JsonPropertyName("force")] bool? Force = null);
