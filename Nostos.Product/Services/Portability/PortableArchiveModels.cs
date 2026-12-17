using System.Text.Json;
using System.Text.Json.Serialization;

namespace Nostos.Backend.Services.Portability;

/// <summary>
/// The JSON configurations the portability code uses, defined once so the
/// archive writer, import reader, materializer and staging providers cannot
/// drift apart.
/// </summary>
internal static class PortableArchiveJson
{
    /// <summary>
    /// Archive payloads and the manifest: camelCase keys, compact. This is the
    /// on-disk interchange format and its options must not change without a
    /// format version bump.
    /// </summary>
    internal static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false,
    };

    /// <summary>
    /// Durable staging metadata and inventories: declared property names,
    /// compact. These files outlive a process, so their shape is part of the
    /// staging contract rather than of the archive format.
    /// </summary>
    internal static readonly JsonSerializerOptions StagingOptions = new()
    {
        WriteIndented = false,
    };
}

// The archive's JSON keys (concepts / noteConcepts / concept / conceptId) are an
// on-disk interchange format: they stay as written so archives exported before the
// Concepts -> Topics rename still import. Only the C# names changed.

internal static class PortableArchiveFormat
{
    public const string Name = "nostos-portable";
    public const int Version = 1;
    // Bumped from 1 to 2 with WritingNotes (issue #491), and from 2 to 3
    // with remembered e-reader book mappings (NoteImportBookLink, issue #677).
    // Bumped from 3 to 4 with multi-track audiobooks (issue #835): a book may
    // carry a track list and "track" media. An older build must refuse such
    // an archive rather than import the book without its audio.
    // Bumped from 4 to 5 with the reading list: books the user wants to read
    // and does not have yet. An older build must refuse such an archive rather
    // than import the library without the list.
    // Bumped from 5 to 6 when rating, favourite and review moved from each
    // edition onto its work (the book). An older build must refuse such an
    // archive rather than import the book without them.
    // Archives with DataVersion 1 to 5 remain supported: their per-edition values
    // are rolled up onto the work on import (PortableLegacyBookValues).
    public const int DataVersion = 6;
    public const string ManifestPath = "manifest.json";
    public const string DataPath = "data/library.json";
    public const string BookMediaKind = "book";
    public const string CoverMediaKind = "cover";

    /// <summary>
    /// One track of a multi-track audiobook. Unlike the other kinds a book may
    /// have many, so a track is identified by its canonical file name
    /// (<c>track-0001.mp3</c>) as well as its book.
    /// </summary>
    public const string TrackMediaKind = "track";

    public static bool IsKnownMediaKind(string kind) =>
        kind is BookMediaKind or CoverMediaKind or TrackMediaKind;

    /// <summary>
    /// The archive path of a media item. Every kind lives directly in its
    /// book's folder under its canonical file name.
    /// </summary>
    public static string MediaPath(Guid bookId, string canonicalFileName) =>
        $"media/books/{bookId:N}/{canonicalFileName.ToLowerInvariant()}";

    /// <summary>
    /// What makes a media item unique within an archive: one book file and one
    /// cover per book, and one track per canonical name.
    /// </summary>
    public static (Guid BookId, string Kind, string Discriminator) MediaKey(
        Guid bookId, string kind, string fileName) =>
        (bookId, kind, kind == TrackMediaKind ? fileName.ToLowerInvariant() : string.Empty);

    /// <summary>
    /// The canonical stored name for a media item, or null when the name is not
    /// valid for its kind (unknown kind, unsupported extension, malformed track
    /// name).
    /// </summary>
    public static string? CanonicalMediaFileName(string kind, string fileName)
    {
        try
        {
            switch (kind)
            {
                case BookMediaKind:
                    return BookMediaKind + BookAssetFormats.RequireBookExtension(fileName);
                case CoverMediaKind:
                    return CoverMediaKind + BookAssetFormats.RequireCoverExtension(fileName);
                case TrackMediaKind:
                    return BookTrackFormats.TryParseCanonicalFileName(fileName.ToLowerInvariant(), out var number)
                        ? BookTrackFormats.CanonicalFileName(number, Path.GetExtension(fileName))
                        : null;
                default:
                    return null;
            }
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }
}

internal sealed record PortableLibraryData(
    int Version,
    List<PortableWork> Works,
    List<PortableBook> Books,
    List<PortableCollection> Collections,
    List<PortableBookCollection> BookCollections,
    List<PortableNote> Notes,
    [property: JsonPropertyName("concepts")] List<PortableTopic> Topics,
    [property: JsonPropertyName("noteConcepts")] List<PortableNoteTopic> NoteTopics,
    List<PortableWriting> Writings,
    List<PortableBookAcquisition> BookAcquisitions,
    PortableAssistantSettings? AssistantSettings,
    List<PortableWritingNote>? WritingNotes = null,
    List<PortableNoteImportBookLink>? NoteImportBookLinks = null,
    List<PortableReadingListEntry>? ReadingListEntries = null,
    List<PortableTopicKind>? TopicKinds = null);

internal sealed record PortableWork(
    Guid Id,
    string Title,
    string? Author,
    DateTime CreatedAt,
    // What the reader says about the book (data version 6+). Appended and
    // optional: an archive written before it carried these per edition, and is
    // rolled up on import instead (PortableLegacyBookValues).
    int Rating = 0,
    bool IsFavorite = false,
    string? PersonalReview = null,
    // What describes the book (#1922), the work's own columns. Appended and
    // optional, no data version bump: an archive written before them imports
    // with them unset and WorkDetails resolves the book's values from its
    // editions. Edition metadata keeps travelling on PortableBookMetadata.
    string? Subtitle = null,
    string? Description = null,
    string? Categories = null,
    string? Series = null,
    string? VolumeNumber = null,
    string? FirstPublished = null);

internal sealed record PortableBook(
    Guid Id,
    Guid WorkId,
    string Type,
    string Status,
    string? StatusMessage,
    string Title,
    string? Author,
    PortableBookMetadata Metadata,
    PortableReadingProgress Progress,
    DateTime CreatedAt,
    string? Isbn,
    int? PageCount,
    string? Asin,
    string? Duration,
    string? Narrator,
    string? ChaptersJson,
    // True only for a single primary file. A multi-track audiobook has none:
    // its media is TracksJson plus one "track" media item per track.
    bool HasBookFile,
    bool HasCover,
    // The track list of a multi-track audiobook (data version 4+). Appended
    // and optional so archives written before it existed still read.
    string? TracksJson = null);

internal sealed record PortableBookMetadata(
    string? Subtitle,
    string? Description,
    string? Editor,
    string? Translator,
    string? Publisher,
    string? PlaceOfPublication,
    string? PublishedDate,
    string? Language,
    string? Categories,
    string? Edition,
    string? Series,
    string? VolumeNumber);

internal sealed record PortableReadingProgress(
    string? LastLocation,
    int ProgressPercent,
    // From data version 6 these are this edition's own rating and review, an
    // exception to the book's (PortableWork). Before that they were the book's.
    int Rating,
    // Data version 5 and older only: the favourite is the book's now and lives on
    // PortableWork. Always false in a current archive.
    bool IsFavorite,
    string? PersonalReview,
    DateTime? LastReadAt,
    DateTime? FinishedAt);

internal sealed record PortableCollection(
    Guid Id,
    string Name,
    Guid? ParentId);

internal sealed record PortableBookCollection(
    Guid BookId,
    Guid CollectionId,
    DateTime AddedAt);

internal sealed record PortableNote(
    Guid Id,
    string Content,
    string? CfiRange,
    string? SelectedText,
    DateTime CreatedAt,
    Guid BookId,
    string? RawContent,
    string CaptureSource,
    string ProcessingMode,
    string SourceAnchorKind,
    string? SourceAnchorValue,
    bool AnchorVerified,
    // The highlighter pen (issue #861). Appended and optional, with no data
    // version bump: an archive written before it reads as "no pen recorded",
    // which is drawn in the default pen exactly as it was before export.
    string? HighlightColour = null,
    // A passage (issue #1014). Appended and optional, with no data version
    // bump: an archive written before passages reads every note as a note.
    string? Kind = null,
    string? PassageTitle = null,
    string? PassageEnd = null,
    string? PassageHtml = null);

internal sealed record PortableTopic(
    Guid Id,
    [property: JsonPropertyName("concept")] string Topic,
    // The reader's own words about the topic. Appended and optional, with no
    // data version bump: an archive written before it imports every topic
    // without a description.
    [property: JsonPropertyName("description")] string? Description = null,
    // Topic kind assignment (issue #1767). Appended and optional, with no
    // data version bump: older readers ignore these keys and older archives
    // import every topic untyped.
    Guid? KindId = null,
    string? KindSource = null);

internal sealed record PortableTopicKind(
    Guid Id,
    string Name,
    string ColorKey,
    int SortOrder,
    DateTime CreatedAt);

internal sealed record PortableNoteTopic(
    Guid NoteId,
    [property: JsonPropertyName("conceptId")] Guid TopicId);

internal sealed record PortableWriting(
    Guid Id,
    string Name,
    string Type,
    string? Content,
    Guid? ParentId,
    DateTime CreatedAt,
    DateTime UpdatedAt,
    // The writing's export page setup (issue #1164), as stored. Appended and
    // optional, with no data version bump: an archive written before it
    // imports every writing without one.
    [property: JsonPropertyName("pageSetup")] string? PageSetup = null);

internal sealed record PortableWritingNote(
    Guid WritingId,
    Guid NoteId,
    DateTime AddedAt);

internal sealed record PortableNoteImportBookLink(
    Guid Id,
    string Source,
    string SourceKey,
    Guid BookId,
    DateTime CreatedAtUtc);

internal sealed record PortableReadingListEntry(
    Guid Id,
    string Title,
    string? Author,
    string? Isbn,
    string? PublishedDate,
    string? Why,
    string? RecommendedBy,
    int? NextPosition,
    DateTime CreatedAt,
    // Appended and optional, with no data version bump (issue #1894): an
    // archive written before them imports the entry unlinked.
    Guid? LinkedBookId = null,
    bool AutoLinkSuppressed = false);

internal sealed record PortableBookAcquisition(
    Guid Id,
    Guid BookId,
    string ProviderId,
    string ProviderDisplayName,
    string ExternalId,
    string AssetId,
    string? AssetFormat,
    string? ImportedExtension,
    string? SourceUrl,
    string? RightsStatement,
    DateTime AcquiredAt);

internal sealed record PortableAssistantSettings(
    string? CaptureProcessingMode,
    DateTime UpdatedAtUtc);
