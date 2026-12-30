using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Wire bodies for the additive paired-phone features: audiobook tracks and
/// clips, book creation, resumable uploads and the To read list. Every field
/// uses an explicit snake_case JSON name.
/// </summary>
public sealed record MobileAnnotationsSyncRequest(
    [property: JsonPropertyName("since")] string? Since,
    [property: JsonPropertyName("annotations")] IReadOnlyList<MobileAnnotationDto>? Annotations);

public sealed record MobileAnnotationsSyncResponse(
    [property: JsonPropertyName("annotations")] IReadOnlyList<MobileAnnotationDto> Annotations,
    [property: JsonPropertyName("cursor")] string Cursor);

public sealed record MobileAnnotationDto(
    [property: JsonPropertyName("note_id")] string? NoteId = null,
    [property: JsonPropertyName("book_id")] string? BookId = null,
    [property: JsonPropertyName("kind")] string? Kind = null,
    [property: JsonPropertyName("selected_text")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? SelectedText = null,
    [property: JsonPropertyName("content")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Content = null,
    [property: JsonPropertyName("highlight_colour")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? HighlightColour = null,
    [property: JsonPropertyName("cfi_range")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CfiRange = null,
    [property: JsonPropertyName("source_anchor_kind")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? SourceAnchorKind = null,
    [property: JsonPropertyName("source_anchor_value")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? SourceAnchorValue = null,
    [property: JsonPropertyName("context_before")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? ContextBefore = null,
    [property: JsonPropertyName("context_after")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? ContextAfter = null,
    [property: JsonPropertyName("passage_title")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PassageTitle = null,
    [property: JsonPropertyName("passage_end")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PassageEnd = null,
    [property: JsonPropertyName("topic_ids")] IReadOnlyList<string>? TopicIds = null,
    [property: JsonPropertyName("created_at")] string? CreatedAt = null,
    [property: JsonPropertyName("updated_at")] string? UpdatedAt = null,
    [property: JsonPropertyName("base_updated_at")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? BaseUpdatedAt = null,
    [property: JsonPropertyName("deleted_at")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? DeletedAt = null,
    [property: JsonPropertyName("capture_source")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CaptureSource = null,
    [property: JsonPropertyName("anchor_verified")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    bool? AnchorVerified = null,
    // Audio clips in both the web vocabulary (source_anchor_value/passage_end)
    // and the additive numeric aliases below.
    [property: JsonPropertyName("clip_start_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? ClipStartSeconds = null,
    [property: JsonPropertyName("clip_end_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? ClipEndSeconds = null,
    [property: JsonPropertyName("start_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? StartSeconds = null,
    [property: JsonPropertyName("end_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? EndSeconds = null);

public sealed record MobileProgressSyncRequest(
    [property: JsonPropertyName("since")] string? Since,
    [property: JsonPropertyName("entries")] IReadOnlyList<MobileProgressEntryDto>? Entries);

public sealed record MobileProgressSyncResponse(
    [property: JsonPropertyName("entries")] IReadOnlyList<MobileProgressEntryDto> Entries,
    [property: JsonPropertyName("cursor")] string Cursor);

public sealed record MobileProgressEntryDto(
    [property: JsonPropertyName("book_id")] string BookId = "",
    [property: JsonPropertyName("locator")] string Locator = "",
    [property: JsonPropertyName("percent")] double? Percent = null,
    [property: JsonPropertyName("reading_status")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? ReadingStatus = null,
    [property: JsonPropertyName("updated_at")] string UpdatedAt = "",
    [property: JsonPropertyName("position_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? PositionSeconds = null,
    [property: JsonPropertyName("audio_seconds")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? AudioSeconds = null,
    [property: JsonPropertyName("playback_rate")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    double? PlaybackRate = null,
    // APPENDED. Explicit "Read again": clear FinishedAt and store this position.
    // Omitted on write when null, so responses never carry the key.
    [property: JsonPropertyName("reopen")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    bool? Reopen = null);

public sealed record MobileCreateBookRequest(
    [property: JsonPropertyName("title")] string? Title = null,
    [property: JsonPropertyName("author")] string? Author = null,
    [property: JsonPropertyName("isbn")] string? Isbn = null,
    [property: JsonPropertyName("format")] string? Format = null,
    [property: JsonPropertyName("media_type")] string? MediaType = null,
    [property: JsonPropertyName("type")] string? Type = null,
    [property: JsonPropertyName("subtitle")] string? Subtitle = null,
    [property: JsonPropertyName("description")] string? Description = null,
    [property: JsonPropertyName("publisher")] string? Publisher = null,
    [property: JsonPropertyName("published_date")] string? PublishedDate = null,
    [property: JsonPropertyName("language")] string? Language = null,
    [property: JsonPropertyName("series")] string? Series = null,
    [property: JsonPropertyName("volume")] string? Volume = null,
    [property: JsonPropertyName("narrator")] string? Narrator = null,
    [property: JsonPropertyName("page_count")] int? PageCount = null,
    // A file follows on the upload routes. Null from phones that do not send it.
    [property: JsonPropertyName("file_attached")] bool? FileAttached = null,
    // Another edition of this book, added from its page.
    [property: JsonPropertyName("edition_of")] Guid? EditionOf = null,
    // The phone's own id for this create, so a retry returns the same book.
    [property: JsonPropertyName("client_id")] Guid? ClientId = null);

public sealed record MobileCreateBookResponse(
    [property: JsonPropertyName("matched")] bool Matched,
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("book")] MobileLibraryBookDto Book);

public sealed record MobileUploadCreateRequest(
    [property: JsonPropertyName("file_name")] string? FileName = null,
    [property: JsonPropertyName("total_bytes")] long TotalBytes = 0,
    [property: JsonPropertyName("content_type")] string? ContentType = null,
    [property: JsonPropertyName("sha256")] string? Sha256 = null);

public sealed record MobileUploadStatusResponse(
    [property: JsonPropertyName("upload_id")] string UploadId,
    [property: JsonPropertyName("book_id")] string BookId,
    [property: JsonPropertyName("file_name")] string FileName,
    [property: JsonPropertyName("total_bytes")] long TotalBytes,
    [property: JsonPropertyName("offset")] long Offset,
    [property: JsonPropertyName("complete")] bool Complete,
    [property: JsonPropertyName("sha256")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Sha256 = null);

public sealed record MobileUploadCompleteResponse(
    [property: JsonPropertyName("upload_id")] string UploadId,
    [property: JsonPropertyName("book_id")] string BookId,
    [property: JsonPropertyName("file_name")] string FileName,
    [property: JsonPropertyName("bytes")] long Bytes,
    [property: JsonPropertyName("sha256")] string Sha256,
    [property: JsonPropertyName("completed")] bool Completed);

public sealed record MobileReadingListResponse(
    [property: JsonPropertyName("entries")] IReadOnlyList<MobileReadingListEntryDto> Entries);

public sealed record MobileReadingListEntryDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("author")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Author,
    [property: JsonPropertyName("isbn")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Isbn,
    [property: JsonPropertyName("notes")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Notes,
    [property: JsonPropertyName("why")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Why,
    [property: JsonPropertyName("recommended_by")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? RecommendedBy,
    [property: JsonPropertyName("published_date")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? PublishedDate,
    [property: JsonPropertyName("next_position")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    int? NextPosition,
    [property: JsonPropertyName("is_next_up")] bool IsNextUp,
    [property: JsonPropertyName("created_at")] string CreatedAt,
    [property: JsonPropertyName("book_id")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? BookId,
    [property: JsonPropertyName("linked_book_id")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? LinkedBookId,
    [property: JsonPropertyName("cover_url")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CoverUrl,
    [property: JsonPropertyName("cover_version")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CoverVersion,
    [property: JsonPropertyName("suggested_books")] IReadOnlyList<MobileReadingListSuggestedBookDto> SuggestedBooks);

public sealed record MobileReadingListSuggestedBookDto(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("author")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? Author,
    [property: JsonPropertyName("cover_url")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CoverUrl,
    [property: JsonPropertyName("cover_version")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    string? CoverVersion);

public sealed record MobileSaveReadingListRequest(
    [property: JsonPropertyName("title")] string? Title = null,
    [property: JsonPropertyName("author")] string? Author = null,
    [property: JsonPropertyName("isbn")] string? Isbn = null,
    [property: JsonPropertyName("notes")] string? Notes = null,
    [property: JsonPropertyName("why")] string? Why = null,
    [property: JsonPropertyName("recommended_by")] string? RecommendedBy = null,
    [property: JsonPropertyName("published_date")] string? PublishedDate = null,
    [property: JsonPropertyName("book_id")] Guid? BookId = null,
    [property: JsonPropertyName("is_next_up")] bool? IsNextUp = null,
    [property: JsonPropertyName("read_next")] bool? ReadNext = null);

public sealed record MobileReadingListOrderRequest(
    [property: JsonPropertyName("ids")] IReadOnlyList<Guid>? Ids = null,
    [property: JsonPropertyName("order")] IReadOnlyList<Guid>? Order = null);
