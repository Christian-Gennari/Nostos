using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Wire bodies for the paired-phone Writing Studio routes. Every field uses an
/// explicit snake_case JSON name.
/// </summary>
public sealed record MobileWritingsResponse(
    [property: JsonPropertyName("writings")] IReadOnlyList<MobileWritingDto> Writings);

public sealed record MobileWritingDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("parent_id")] string? ParentId,
    [property: JsonPropertyName("updated_at")] string UpdatedAt);

public sealed record MobileWritingContentDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("parent_id")] string? ParentId,
    [property: JsonPropertyName("content")] string Content,
    [property: JsonPropertyName("updated_at")] string UpdatedAt);

public sealed record MobileWritingCreateRequest(
    [property: JsonPropertyName("id")] Guid? Id = null,
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("type")] string? Type = null,
    [property: JsonPropertyName("parent_id")] Guid? ParentId = null);

public sealed record MobileWritingUpdateRequest(
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("content")] string? Content = null,
    [property: JsonPropertyName("base_updated_at")] string? BaseUpdatedAt = null);

public sealed record MobileWritingMoveRequest(
    [property: JsonPropertyName("parent_id")] Guid? ParentId = null);

public sealed record MobileWritingConflictResponse(
    [property: JsonPropertyName("error")] string Error,
    [property: JsonPropertyName("writing")] MobileWritingContentDto Writing);

public sealed record MobileAddWritingNoteRequest(
    [property: JsonPropertyName("note_id")] Guid? NoteId = null);

public sealed record MobileWritingNoteDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("book_id")] string BookId,
    [property: JsonPropertyName("book_title")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? BookTitle,
    [property: JsonPropertyName("content")] string Content,
    [property: JsonPropertyName("selected_text")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? SelectedText,
    [property: JsonPropertyName("cfi_range")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CfiRange,
    [property: JsonPropertyName("created_at")] string CreatedAt,
    [property: JsonPropertyName("added_at")] string AddedAt,
    [property: JsonPropertyName("source_anchor_kind")] string SourceAnchorKind,
    [property: JsonPropertyName("source_anchor_value")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? SourceAnchorValue,
    [property: JsonPropertyName("anchor_verified")] bool AnchorVerified,
    [property: JsonPropertyName("kind")] string Kind,
    [property: JsonPropertyName("passage_title")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PassageTitle,
    [property: JsonPropertyName("passage_end")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PassageEnd,
    [property: JsonPropertyName("passage_word_count")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    int? PassageWordCount,
    [property: JsonPropertyName("book_author")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? BookAuthor,
    [property: JsonPropertyName("anchor_needs_repin")] bool AnchorNeedsRepin);
