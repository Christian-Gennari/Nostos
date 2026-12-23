using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Net.Http.Headers;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Strong entity tags for the paired-phone library snapshot responses. The tag
/// covers only the page content (<c>books</c> and <c>next</c>, or
/// <c>collections</c>) and never the revision, so a revision advance that leaves
/// the page unchanged still answers 304.
/// </summary>
internal static class MobileLibraryEtag
{
    private static readonly JsonSerializerOptions HashJsonOptions = new(JsonSerializerDefaults.Web);

    public static EntityTagHeaderValue ForLibraryPage(MobileLibraryPageResponse page) =>
        Tag(new MobileLibraryPageContent(page.Books, page.Next));

    public static EntityTagHeaderValue ForCollections(MobileCollectionsResponse response) =>
        Tag(new MobileCollectionsContent(response.Collections));

    public static EntityTagHeaderValue ForReadingList(MobileReadingListResponse response) =>
        Tag(new MobileReadingListContent(response.Entries));

    private static EntityTagHeaderValue Tag<T>(T content)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(content, HashJsonOptions);
        var hash = SHA256.HashData(bytes);
        return new EntityTagHeaderValue($"\"{Base64Url.EncodeToString(hash)}\"");
    }
}

internal sealed record MobileLibraryPageContent(
    [property: JsonPropertyName("books")] IReadOnlyList<MobileLibraryBookDto> Books,
    [property: JsonPropertyName("next")] string? Next);

internal sealed record MobileCollectionsContent(
    [property: JsonPropertyName("collections")] IReadOnlyList<MobileCollectionDto> Collections);

internal sealed record MobileReadingListContent(
    [property: JsonPropertyName("entries")] IReadOnlyList<MobileReadingListEntryDto> Entries);
