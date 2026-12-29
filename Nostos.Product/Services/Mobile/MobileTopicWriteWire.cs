using System.Text.Json.Serialization;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Wire bodies for the additive paired-phone topic and topic-kind write
/// routes. Topic and kind payloads reuse the shapes <c>/topics/sync</c>
/// already sends to the phone.
/// </summary>
public sealed record MobileTopicRenameRequest(
    [property: JsonPropertyName("name")] string? Name = null);

public sealed record MobileTopicMergeRequest(
    [property: JsonPropertyName("target_id")] Guid? TargetId = null);

public sealed record MobileTopicDescriptionRequest(
    [property: JsonPropertyName("description")] string? Description = null);

public sealed record MobileSetTopicsKindRequest(
    [property: JsonPropertyName("topic_ids")] IReadOnlyList<Guid>? TopicIds = null,
    [property: JsonPropertyName("kind_id")] Guid? KindId = null);

public sealed record MobileTopicMutationResponse(
    [property: JsonPropertyName("topic")] RuelleTopicDto Topic,
    [property: JsonPropertyName("merged_into")] string? MergedInto);

public sealed record MobileTopicsResponse(
    [property: JsonPropertyName("topics")] IReadOnlyList<RuelleTopicDto> Topics);

public sealed record MobileCreateTopicKindRequest(
    [property: JsonPropertyName("id")] Guid? Id = null,
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("color_key")] string? ColorKey = null);

public sealed record MobileUpdateTopicKindRequest(
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("color_key")] string? ColorKey = null,
    [property: JsonPropertyName("sort_order")] int? SortOrder = null,
    [property: JsonPropertyName("swap_color")] bool SwapColor = false);

public sealed record MobileReorderTopicKindsRequest(
    [property: JsonPropertyName("ids")] IReadOnlyList<Guid>? Ids = null);

public sealed record MobileTopicKindsResponse(
    [property: JsonPropertyName("topic_kinds")] IReadOnlyList<RuelleTopicKindDto> TopicKinds);
