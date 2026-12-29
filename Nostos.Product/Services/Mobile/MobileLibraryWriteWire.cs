using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Wire bodies for the additive paired-phone write routes: book edit, edition
/// membership, collection writes and reading-list link/acquire. Every field
/// uses an explicit snake_case JSON name, and a null or absent field means
/// "no change" unless the route documents otherwise.
/// </summary>
public sealed record MobileBookUpdateRequest(
    [property: JsonPropertyName("title")] string? Title = null,
    [property: JsonPropertyName("subtitle")] string? Subtitle = null,
    [property: JsonPropertyName("author")] string? Author = null,
    [property: JsonPropertyName("editor")] string? Editor = null,
    [property: JsonPropertyName("translator")] string? Translator = null,
    [property: JsonPropertyName("narrator")] string? Narrator = null,
    [property: JsonPropertyName("description")] string? Description = null,
    [property: JsonPropertyName("isbn")] string? Isbn = null,
    [property: JsonPropertyName("asin")] string? Asin = null,
    [property: JsonPropertyName("publisher")] string? Publisher = null,
    [property: JsonPropertyName("place_of_publication")] string? PlaceOfPublication = null,
    [property: JsonPropertyName("published_date")] string? PublishedDate = null,
    [property: JsonPropertyName("edition")] string? Edition = null,
    [property: JsonPropertyName("page_count")] int? PageCount = null,
    [property: JsonPropertyName("language")] string? Language = null,
    [property: JsonPropertyName("categories")] string? Categories = null,
    [property: JsonPropertyName("series")] string? Series = null,
    [property: JsonPropertyName("volume")] string? Volume = null,
    [property: JsonPropertyName("first_published")] string? FirstPublished = null,
    [property: JsonPropertyName("edition_description")] string? EditionDescription = null,
    [property: JsonPropertyName("edition_subtitle")] string? EditionSubtitle = null,
    [property: JsonPropertyName("rating")] int? Rating = null,
    [property: JsonPropertyName("favourite")] bool? Favourite = null,
    [property: JsonPropertyName("personal_review")] string? PersonalReview = null,
    [property: JsonPropertyName("edition_rating")] int? EditionRating = null,
    [property: JsonPropertyName("edition_review")] string? EditionReview = null,
    [property: JsonPropertyName("finished_at")] string? FinishedAt = null,
    [property: JsonPropertyName("is_finished")] bool? IsFinished = null,
    [property: JsonPropertyName("collection_ids")] IReadOnlyList<Guid>? CollectionIds = null);

public sealed record MobileWorkLinkRequest(
    [property: JsonPropertyName("target_book_id")] Guid? TargetBookId = null);

public sealed record MobileWorkSuggestionsResponse(
    [property: JsonPropertyName("books")] IReadOnlyList<MobileLibraryBookDto> Books);

public sealed record MobileCollectionCreateRequest(
    [property: JsonPropertyName("id")] Guid? Id = null,
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("parent_id")] Guid? ParentId = null);

public sealed record MobileCollectionUpdateRequest(
    [property: JsonPropertyName("name")] string? Name = null,
    [property: JsonPropertyName("parent_id")] Guid? ParentId = null);

public sealed record MobileReadingListLinkRequest(
    [property: JsonPropertyName("book_id")] Guid? BookId = null);

public sealed record MobileReadingListAcquiredRequest(
    [property: JsonPropertyName("book_id")] Guid? BookId = null);
