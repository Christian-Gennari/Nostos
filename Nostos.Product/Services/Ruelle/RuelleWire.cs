using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Ruelle;

/// <summary>
/// Wire bodies of the Ruelle OS Sync Protocol v1 (<c>/ruelle/v1</c>), taken
/// field for field from the <c>ruelle-protocol</c> crate (<c>protocol/src/lib.rs</c>).
/// Every field carries an explicit <see cref="JsonPropertyNameAttribute"/> so
/// snake_case JSON contracts remain pinned regardless of host serializer defaults.
/// </summary>
public static class RuelleWire
{
    public const string ProtocolVersion = "1";
}

public sealed record RuelleErrorResponse(
    [property: JsonPropertyName("error")] string Error);

public sealed record RuellePairStartRequest(
    [property: JsonPropertyName("device_name")] string DeviceName,
    [property: JsonPropertyName("device_pubkey")] string DevicePublicKey);

public sealed record RuellePairStartResponse(
    [property: JsonPropertyName("pair_id")] string PairId,
    [property: JsonPropertyName("code")] string Code,
    [property: JsonPropertyName("expires_at")] string ExpiresAt);

public sealed record RuellePairPollResponse(
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("token")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Token,
    [property: JsonPropertyName("server_cert_sha256")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? ServerCertSha256);

public sealed record RuelleLibraryBookDto(
    [property: JsonPropertyName("book_id")] string BookId,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("author")] string Author,
    [property: JsonPropertyName("format")] string Format,
    [property: JsonPropertyName("file_sha256")] string FileSha256,
    [property: JsonPropertyName("file_size")] long FileSize,
    [property: JsonPropertyName("cover_sha256")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CoverSha256,
    [property: JsonPropertyName("shelf_tags")] IReadOnlyList<string> ShelfTags,
    [property: JsonPropertyName("reading_status")] string ReadingStatus,
    [property: JsonPropertyName("updated_at")] string UpdatedAt,
    [property: JsonPropertyName("deleted")] bool Deleted,
    // Editions of one work share this id, so Ruelle can show one entry.
    [property: JsonPropertyName("work_id")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? WorkId,
    // False for a book Ruelle cannot open, such as a paper book. It is still
    // listed because its notes refer to it.
    [property: JsonPropertyName("has_file")] bool HasFile);

public sealed record RuelleLibrarySyncResponse(
    [property: JsonPropertyName("books")] IReadOnlyList<RuelleLibraryBookDto> Books,
    [property: JsonPropertyName("cursor")] string Cursor);

public sealed record RuelleTopicKindDto(
    [property: JsonPropertyName("kind_id")] string KindId,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("normalized_name")] string NormalizedName,
    [property: JsonPropertyName("color_key")] string ColorKey,
    [property: JsonPropertyName("sort_order")] int SortOrder);

public sealed record RuelleTopicDto(
    [property: JsonPropertyName("topic_id")] string TopicId,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("normalized_name")] string NormalizedName,
    [property: JsonPropertyName("description")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Description,
    [property: JsonPropertyName("kind_id")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? KindId,
    [property: JsonPropertyName("kind_source")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? KindSource,
    [property: JsonPropertyName("updated_at")] string UpdatedAt,
    [property: JsonPropertyName("deleted")] bool Deleted);

public sealed record RuelleTopicsSyncRequest(
    [property: JsonPropertyName("since")] string? Since,
    [property: JsonPropertyName("kinds_cursor")] string? KindsCursor,
    [property: JsonPropertyName("topics_upserted")] IReadOnlyList<RuelleTopicDto>? TopicsUpserted);

public sealed record RuelleTopicsSyncResponse(
    [property: JsonPropertyName("topic_kinds")] IReadOnlyList<RuelleTopicKindDto> TopicKinds,
    [property: JsonPropertyName("topics")] IReadOnlyList<RuelleTopicDto> Topics,
    [property: JsonPropertyName("remapped_ids")] Dictionary<string, string> RemappedIds,
    [property: JsonPropertyName("cursor")] string Cursor,
    [property: JsonPropertyName("kinds_cursor")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? KindsCursor);

public sealed record RuelleAnnotationDto(
    [property: JsonPropertyName("note_id")] string NoteId,
    [property: JsonPropertyName("book_id")] string BookId,
    [property: JsonPropertyName("kind")] string? Kind,
    [property: JsonPropertyName("selected_text")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? SelectedText,
    [property: JsonPropertyName("content")] string? Content,
    [property: JsonPropertyName("highlight_colour")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? HighlightColour,
    [property: JsonPropertyName("cfi_range")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CfiRange,
    [property: JsonPropertyName("source_anchor_kind")] string? SourceAnchorKind,
    [property: JsonPropertyName("source_anchor_value")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? SourceAnchorValue,
    [property: JsonPropertyName("context_before")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? ContextBefore,
    [property: JsonPropertyName("context_after")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? ContextAfter,
    [property: JsonPropertyName("passage_title")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PassageTitle,
    [property: JsonPropertyName("passage_end")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PassageEnd,
    [property: JsonPropertyName("topic_ids")] IReadOnlyList<string>? TopicIds,
    [property: JsonPropertyName("created_at")] string? CreatedAt,
    [property: JsonPropertyName("updated_at")] string? UpdatedAt,
    [property: JsonPropertyName("base_updated_at")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? BaseUpdatedAt,
    [property: JsonPropertyName("deleted_at")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? DeletedAt,
    // Internal transport fields for the mobile shaper. JsonIgnore keeps them
    // out of the Ruelle wire shape, which this DTO pins.
    [property: JsonIgnore] string? CaptureSource = null,
    [property: JsonIgnore] bool AnchorVerified = false);

public sealed record RuelleAnnotationsSyncRequest(
    [property: JsonPropertyName("since")] string? Since,
    [property: JsonPropertyName("annotations")] IReadOnlyList<RuelleAnnotationDto>? Annotations);

public sealed record RuelleAnnotationsSyncResponse(
    [property: JsonPropertyName("annotations")] IReadOnlyList<RuelleAnnotationDto> Annotations,
    [property: JsonPropertyName("cursor")] string Cursor);

public sealed record RuelleProgressEntryDto(
    [property: JsonPropertyName("book_id")] string BookId,
    [property: JsonPropertyName("locator")] string Locator,
    [property: JsonPropertyName("percent")] double? Percent,
    [property: JsonPropertyName("reading_status")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? ReadingStatus,
    [property: JsonPropertyName("updated_at")] string UpdatedAt,
    [property: JsonIgnore] double? PlaybackRate = null,
    [property: JsonIgnore] bool DeriveAudioPercent = false,
    // APPENDED. Explicit "Read again": clear FinishedAt and store this position.
    // Omitted on write when null, so responses never carry the key.
    [property: JsonPropertyName("reopen")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    bool? Reopen = null);

public sealed record RuelleProgressSyncRequest(
    [property: JsonPropertyName("since")] string? Since,
    [property: JsonPropertyName("entries")] IReadOnlyList<RuelleProgressEntryDto>? Entries);

public sealed record RuelleProgressSyncResponse(
    [property: JsonPropertyName("entries")] IReadOnlyList<RuelleProgressEntryDto> Entries,
    [property: JsonPropertyName("cursor")] string Cursor);
