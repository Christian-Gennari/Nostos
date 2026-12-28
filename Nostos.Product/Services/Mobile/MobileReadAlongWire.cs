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

/// <summary>
/// Snake-case body for <c>POST /mobile/v1/books/{textBookId}/alignment/locate-audio</c>.
/// <see cref="TargetBookId"/> is the GUID of the paired audiobook edition.
/// </summary>
public sealed record MobileLocateAudioRequest(
    [property: JsonPropertyName("target_book_id")] string? TargetBookId = null,
    [property: JsonPropertyName("excerpt")] string? Excerpt = null);

/// <summary>
/// Snake-case body for <c>POST /mobile/v1/books/{audioBookId}/alignment/locate-text</c>.
/// <see cref="TargetBookId"/> is the GUID of the paired ebook edition.
/// </summary>
public sealed record MobileLocateTextRequest(
    [property: JsonPropertyName("target_book_id")] string? TargetBookId = null,
    [property: JsonPropertyName("position_seconds")] double PositionSeconds = 0);
