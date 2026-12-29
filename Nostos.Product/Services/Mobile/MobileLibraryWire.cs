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
    string? AddedAt,
    // Additive audiobook fields. Omitted for ebooks and paper books so their
    // existing JSON stays unchanged.
    [property: JsonPropertyName("media_type")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? MediaType = null,
    [property: JsonPropertyName("duration_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? DurationSeconds = null,
    [property: JsonPropertyName("tracks")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<MobileLibraryTrackDto>? Tracks = null,
    [property: JsonPropertyName("chapters")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    IReadOnlyList<MobileLibraryChapterDto>? Chapters = null,
    // Additive book-edit fields. Optional values follow the feed's existing
    // rule and are omitted when null; edition_rating is always present with
    // 0 meaning none.
    [property: JsonPropertyName("page_count")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    int? PageCount = null,
    [property: JsonPropertyName("personal_review")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PersonalReview = null,
    [property: JsonPropertyName("edition_rating")] int EditionRating = 0,
    [property: JsonPropertyName("edition_review")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? EditionReview = null,
    [property: JsonPropertyName("publisher")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Publisher = null,
    [property: JsonPropertyName("place_of_publication")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PlaceOfPublication = null,
    [property: JsonPropertyName("isbn")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Isbn = null,
    [property: JsonPropertyName("asin")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Asin = null,
    [property: JsonPropertyName("edition")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Edition = null,
    [property: JsonPropertyName("editor")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Editor = null,
    [property: JsonPropertyName("translator")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Translator = null,
    [property: JsonPropertyName("categories")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Categories = null,
    [property: JsonPropertyName("first_published")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? FirstPublished = null,
    [property: JsonPropertyName("edition_description")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? EditionDescription = null,
    [property: JsonPropertyName("edition_subtitle")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? EditionSubtitle = null);

public sealed record MobileLibraryTrackDto(
    [property: JsonPropertyName("index")] int Index,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("duration_seconds")] double DurationSeconds,
    [property: JsonPropertyName("start_offset_seconds")] double StartOffsetSeconds,
    [property: JsonPropertyName("size_bytes")] long SizeBytes,
    [property: JsonPropertyName("mime_type")] string MimeType,
    [property: JsonPropertyName("etag")] string Etag);

public sealed record MobileLibraryChapterDto(
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("start_seconds")] double StartSeconds,
    [property: JsonPropertyName("end_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? EndSeconds);

public sealed record MobileCollectionsResponse(
    [property: JsonPropertyName("revision")] string Revision,
    [property: JsonPropertyName("collections")] IReadOnlyList<MobileCollectionDto> Collections);

public sealed record MobileCollectionDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("name")] string Name,
    [property: JsonPropertyName("parent_id")] string? ParentId);
