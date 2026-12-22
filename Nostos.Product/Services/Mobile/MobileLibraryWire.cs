using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Wire bodies for the paired-phone library feed. Every field carries an
/// explicit <see cref="JsonPropertyNameAttribute"/> so the snake_case JSON
/// contract stays pinned regardless of host serializer defaults.
/// </summary>
public sealed record MobileLibraryRevisionResponse(
    [property: JsonPropertyName("revision")] string Revision);

public sealed record MobileLibraryPageResponse(
    [property: JsonPropertyName("revision")] string Revision,
    [property: JsonPropertyName("books")] IReadOnlyList<MobileLibraryBookDto> Books,
    [property: JsonPropertyName("next")] string? Next);

public sealed record MobileLibraryBookDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("work_id")] string WorkId,
    [property: JsonPropertyName("type")] string Type,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("author")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Author,
    [property: JsonPropertyName("subtitle")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Subtitle,
    [property: JsonPropertyName("series")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Series,
    [property: JsonPropertyName("volume")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Volume,
    [property: JsonPropertyName("language")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Language,
    [property: JsonPropertyName("published")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Published,
    [property: JsonPropertyName("description")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Description,
    [property: JsonPropertyName("format")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Format,
    [property: JsonPropertyName("has_file")] bool HasFile,
    [property: JsonPropertyName("cover_version")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CoverVersion,
    [property: JsonPropertyName("collection_ids")] IReadOnlyList<string> CollectionIds,
    [property: JsonPropertyName("rating")] int Rating,
    [property: JsonPropertyName("favourite")] bool Favourite,
    [property: JsonPropertyName("reading_status")] string ReadingStatus,
    [property: JsonPropertyName("progress_percent")] int ProgressPercent,
    [property: JsonPropertyName("location")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Location,
    [property: JsonPropertyName("last_read_at")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? LastReadAt,
    [property: JsonPropertyName("finished_at")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? FinishedAt,
    [property: JsonPropertyName("duration")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Duration,
    [property: JsonPropertyName("narrator")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Narrator,
    // When the book was added to this library (its CreatedAt), ISO-8601 UTC.
    [property: JsonPropertyName("added_at")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? AddedAt);

public sealed record MobileCollectionsResponse(
    [property: JsonPropertyName("revision")] string Revision,
    [property: JsonPropertyName("collections")] IReadOnlyList<MobileCollectionDto> Collections);

public sealed record MobileCollectionDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("parent_id")] string? ParentId);
