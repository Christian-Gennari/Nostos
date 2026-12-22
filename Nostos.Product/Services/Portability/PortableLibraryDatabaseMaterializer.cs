using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Writings;
using Nostos.Shared.Enums;

namespace Nostos.Backend.Services.Portability;

/// <summary>
/// Shared relational restore for the portable payload. The immediate
/// compatibility import and the activation candidate database builder both use
/// these methods so a candidate database is materialized by exactly the same
/// code path as a normal import; behaviour is unchanged for the compatibility
/// endpoint.
/// </summary>
/// <remarks>
/// <see cref="ApplyRelationalDataAsync"/> only adds the validated portable
/// entities to the supplied context. The caller owns the transaction, the
/// <c>SaveChangesAsync</c> call and every post-apply verification.
/// </remarks>
internal static class PortableLibraryDatabaseMaterializer
{
    // The staged relational payload was already validated by the reader; this
    // deserializes the same verified bytes for the relational restore.
    internal static async Task<PortableLibraryData> ReadRelationalDataAsync(
        IPortableImportStaging staging,
        PortableStagingId stagingId,
        IReadOnlyList<PortablePreparedMedia> stagedMedia,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(staging);
        await using var staged = await staging
            .OpenDataReadAsync(stagingId, cancellationToken);
        return await ReadRelationalDataAsync(staged, stagedMedia, cancellationToken);
    }

    /// <summary>
    /// Deserializes a relational payload stream; the candidate builder calls this
    /// for the exact bytes it just hash-verified.
    /// </summary>
    internal static async Task<PortableLibraryData> ReadRelationalDataAsync(
        Stream source,
        IReadOnlyList<PortablePreparedMedia> stagedMedia,
        CancellationToken cancellationToken)
    {
        try
        {
            var data = await JsonSerializer
                .DeserializeAsync<PortableLibraryData>(source, PortableArchiveJson.Options, cancellationToken)
                ?? throw new PortableArchiveException(
                    "malformed_data",
                    "Portable archive relational payload is malformed.");

            // An archive from before rating, favourite and review moved onto the
            // work is rolled up here, once, so every later step (restore,
            // verification) sees the same book-level values.
            var current = PortableLegacyBookValues.ToCurrent(data);

            // And one from before #332 may hold a physical book that carries a
            // file: it is read as the digital book its file makes it, once,
            // here, so the restore and its verification agree.
            return PortableLegacyPhysicalFileBooks.ToCurrent(current, stagedMedia);
        }
        catch (JsonException exception)
        {
            throw new PortableArchiveException(
                "malformed_data",
                "Portable archive relational payload is malformed.",
                exception);
        }
    }

    internal sealed record TopicKindImportResult(
        IReadOnlyList<string> SkippedTopicKinds,
        PortableLibraryData EffectiveData);

    /// <summary>
    /// Adds the validated portable user-owned entities to <paramref name="db"/>.
    /// Reconstructible cache columns (for example epub.js locations) are left
    /// empty because they are regenerated after activation.
    /// </summary>
    internal static async Task<TopicKindImportResult> ApplyRelationalDataAsync(
        NostosDbContext db,
        PortableLibraryData data,
        IReadOnlyList<PortablePreparedMedia> stagedMedia,
        CancellationToken ct,
        DateTime? importedAt = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(data);
        ArgumentNullException.ThrowIfNull(stagedMedia);
        var addedAt = importedAt ?? DateTime.UtcNow;

        // Tracks are not looked up here: a book's track list travels in the
        // relational payload, and a book may have many of them.
        var mediaByKey = stagedMedia
            .Where(x => x.Descriptor.Kind != PortableArchiveFormat.TrackMediaKind)
            .ToDictionary(x => (x.Descriptor.BookId, x.Descriptor.Kind));

        var works = data.Works.ToDictionary(
            x => x.Id,
            x => new WorkModel
            {
                Id = x.Id,
                Title = x.Title,
                Author = x.Author,
                NormalizedTitle = BookIdentityNormalizer.NormalizeTitle(x.Title),
                NormalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(x.Author),
                CreatedAt = x.CreatedAt,
                Rating = x.Rating,
                IsFavorite = x.IsFavorite,
                PersonalReview = x.PersonalReview,
                Subtitle = x.Subtitle,
                Description = x.Description,
                Categories = x.Categories,
                Series = x.Series,
                VolumeNumber = x.VolumeNumber,
                FirstPublished = x.FirstPublished,
            });
        db.Works.AddRange(works.Values);

        var collections = data.Collections.ToDictionary(
            x => x.Id,
            x => new CollectionModel
            {
                Id = x.Id,
                Name = x.Name,
                ParentId = x.ParentId,
            });
        foreach (var source in data.Collections)
        {
            if (source.ParentId is { } parentId)
                collections[source.Id].Parent = collections[parentId];
        }
        db.Collections.AddRange(collections.Values);

        var writings = data.Writings.ToDictionary(
            x => x.Id,
            x => new WritingModel
            {
                Id = x.Id,
                Name = x.Name,
                Type = Enum.Parse<WritingType>(x.Type, ignoreCase: true),
                Content = x.Content,
                PageSetup = x.PageSetup,
                ParentId = x.ParentId,
                CreatedAt = x.CreatedAt,
                UpdatedAt = x.UpdatedAt,
            });
        foreach (var source in data.Writings)
        {
            if (source.ParentId is { } parentId)
                writings[source.Id].Parent = writings[parentId];
        }
        db.Writings.AddRange(writings.Values);

        var books = new Dictionary<Guid, BookModel>();
        foreach (var source in data.Books)
        {
            var bookMedia = mediaByKey.GetValueOrDefault((
                source.Id,
                PortableArchiveFormat.BookMediaKind));
            var coverMedia = mediaByKey.GetValueOrDefault((
                source.Id,
                PortableArchiveFormat.CoverMediaKind));

            BookModel book = source.Type switch
            {
                "physical" => new PhysicalBookModel
                {
                    Isbn = source.Isbn,
                    PageCount = source.PageCount,
                },
                "ebook" => new EBookModel
                {
                    Isbn = source.Isbn,
                    PageCount = source.PageCount,
                },
                "audiobook" => new AudioBookModel
                {
                    Asin = source.Asin,
                    Duration = source.Duration,
                    Narrator = source.Narrator,
                },
                _ => throw new PortableArchiveException(
                    "unsupported_book_type",
                    $"Book {source.Id} has unsupported type '{source.Type}'."),
            };

            book.Id = source.Id;
            book.WorkId = source.WorkId;
            book.Work = works[source.WorkId];
            book.Status = Enum.Parse<BookStatus>(source.Status, ignoreCase: true);
            book.StatusMessage = source.StatusMessage;
            book.Title = source.Title;
            book.Author = source.Author;
            book.Metadata = new BookMetadata
            {
                Subtitle = source.Metadata.Subtitle,
                Description = source.Metadata.Description,
                Editor = source.Metadata.Editor,
                Translator = source.Metadata.Translator,
                Publisher = source.Metadata.Publisher,
                PlaceOfPublication = source.Metadata.PlaceOfPublication,
                PublishedDate = source.Metadata.PublishedDate,
                Language = source.Metadata.Language,
                Categories = source.Metadata.Categories,
                Edition = source.Metadata.Edition,
                Series = source.Metadata.Series,
                VolumeNumber = source.Metadata.VolumeNumber,
            };
            book.Progress = new ReadingProgress
            {
                LastLocation = source.Progress.LastLocation,
                ProgressPercent = source.Progress.ProgressPercent,
                Rating = source.Progress.Rating,
                PersonalReview = source.Progress.PersonalReview,
                LastReadAt = source.Progress.LastReadAt,
                FinishedAt = source.Progress.FinishedAt,
            };
            book.FileDetails = new FileInfoDetails
            {
                // A multi-track audiobook has a file to play but no primary
                // file: its track list is its media.
                HasFile = bookMedia is not null || !string.IsNullOrWhiteSpace(source.TracksJson),
                FileName = bookMedia?.Descriptor.FileName,
                TracksJson = string.IsNullOrWhiteSpace(source.TracksJson) ? null : source.TracksJson,
                CoverFileName = coverMedia?.Descriptor.FileName,
                // Not carried by the archive: derived from the cover's own
                // digest, so the token moves exactly when the bytes do and a
                // rebuild of the same archive produces the same row.
                CoverVersion = coverMedia is null ? null : CoverVersionFromDigest(coverMedia.Descriptor.Sha256),
                // Chapter metadata is portable and retained because there is
                // no lazy server-side re-extraction path today. epub.js
                // locations are a client-generated cache and are rebuilt.
                ChaptersJson = source.ChaptersJson,
                LocationsJson = null,
            };
            book.CreatedAt = source.CreatedAt;
            book.NormalizedIsbn = source.Type is "physical" or "ebook"
                ? BookIdentityNormalizer.NormalizeIsbn(source.Isbn)
                : null;
            book.NormalizedAsin = source.Type == "audiobook"
                ? BookIdentityNormalizer.NormalizeAsin(source.Asin)
                : null;

            books.Add(book.Id, book);
        }
        db.Books.AddRange(books.Values);

        foreach (var source in data.BookCollections)
        {
            db.BookCollections.Add(new BookCollectionModel
            {
                BookId = source.BookId,
                Book = books[source.BookId],
                CollectionId = source.CollectionId,
                Collection = collections[source.CollectionId],
                AddedAt = source.AddedAt,
            });
        }

        var notes = data.Notes.ToDictionary(
            x => x.Id,
            x => new NoteModel
            {
                Id = x.Id,
                Content = x.Content,
                CfiRange = x.CfiRange,
                SelectedText = x.SelectedText,
                CreatedAt = x.CreatedAt,
                BookId = x.BookId,
                Book = books[x.BookId],
                RawContent = x.RawContent,
                CaptureSource = x.CaptureSource,
                ProcessingMode = x.ProcessingMode,
                SourceAnchorKind = x.SourceAnchorKind,
                SourceAnchorValue = x.SourceAnchorValue,
                AnchorVerified = x.AnchorVerified,
                HighlightColour = x.HighlightColour,
                Kind = x.Kind ?? NoteKinds.Note,
                PassageTitle = x.PassageTitle,
                PassageEnd = x.PassageEnd,
                PassageHtml = x.PassageHtml,
                // Restored notes enter this library now, even when the archive
                // keeps the source's old CreatedAt (issue #2001). The candidate
                // builder passes its clock so a rebuild stays deterministic.
                AddedAt = addedAt,
            });
        db.Notes.AddRange(notes.Values);

        var (kindIdMap, topicKindImportResult) = await ApplyTopicKindsAsync(db, data, ct);

        var topics = data.Topics.ToDictionary(
            x => x.Id,
            x =>
            {
                Guid? mappedKindId = x.KindId is { } kindId && kindIdMap.TryGetValue(kindId, out var resolved)
                    ? resolved
                    : null;
                return new TopicModel
                {
                    Id = x.Id,
                    Topic = x.Topic,
                    Description = x.Description,
                    KindId = mappedKindId,
                    KindSource = mappedKindId is not null ? x.KindSource : null,
                };
            });
        ParkCaseVariants(topics.Values, data.NoteTopics);
        db.Topics.AddRange(topics.Values);

        foreach (var source in data.NoteTopics)
        {
            db.NoteTopics.Add(new NoteTopicModel
            {
                NoteId = source.NoteId,
                Note = notes[source.NoteId],
                TopicId = source.TopicId,
                Topic = topics[source.TopicId],
            });
        }

        if (data.WritingNotes is not null)
        {
            foreach (var source in data.WritingNotes)
            {
                db.WritingNotes.Add(new WritingNoteModel
                {
                    WritingId = source.WritingId,
                    Writing = writings[source.WritingId],
                    NoteId = source.NoteId,
                    Note = notes[source.NoteId],
                    AddedAt = source.AddedAt,
                });
            }
        }

        // The notes each writing cites are derived from its content and never
        // travel in the archive (issue #1162); ids are kept on import, so every
        // citation's src still names the same note and the index is rebuilt.
        WritingCitationIndex.AddForImport(db, writings, notes);

        if (data.ReadingListEntries is not null)
        {
            foreach (var source in data.ReadingListEntries)
            {
                db.ReadingListEntries.Add(new ReadingListEntryModel
                {
                    Id = source.Id,
                    Title = source.Title,
                    Author = source.Author,
                    Isbn = source.Isbn,
                    PublishedDate = source.PublishedDate,
                    Why = source.Why,
                    RecommendedBy = source.RecommendedBy,
                    NextPosition = source.NextPosition,
                    CreatedAt = source.CreatedAt,
                    LinkedBookId = source.LinkedBookId is { } linkedId && books.ContainsKey(linkedId)
                        ? linkedId
                        : null,
                    AutoLinkSuppressed = source.AutoLinkSuppressed,
                });
            }
        }

        if (data.NoteImportBookLinks is not null)
        {
            foreach (var source in data.NoteImportBookLinks)
            {
                db.NoteImportBookLinks.Add(new NoteImportBookLink
                {
                    Id = source.Id,
                    Source = source.Source,
                    SourceKey = source.SourceKey,
                    BookId = source.BookId,
                    Book = books[source.BookId],
                    CreatedAtUtc = source.CreatedAtUtc,
                });
            }
        }

        foreach (var source in data.BookAcquisitions)
        {
            db.BookAcquisitions.Add(new BookAcquisitionModel
            {
                Id = source.Id,
                BookId = source.BookId,
                Book = books[source.BookId],
                ProviderId = source.ProviderId,
                ProviderDisplayName = source.ProviderDisplayName,
                ExternalId = source.ExternalId,
                AssetId = source.AssetId,
                AssetFormat = source.AssetFormat,
                ImportedExtension = source.ImportedExtension,
                SourceUrl = source.SourceUrl,
                RightsStatement = source.RightsStatement,
                AcquiredAt = source.AcquiredAt,
            });
        }

        if (data.AssistantSettings is { } assistant)
        {
            var existing = await db.AssistantSettings
                .SingleOrDefaultAsync(x => x.Id == AssistantSettingsModel.SingletonId, ct);
            if (existing is null)
            {
                existing = new AssistantSettingsModel
                {
                    Id = AssistantSettingsModel.SingletonId,
                };
                db.AssistantSettings.Add(existing);
            }

            existing.CaptureProcessingMode = assistant.CaptureProcessingMode;
            existing.UpdatedAtUtc = assistant.UpdatedAtUtc;
        }

        return topicKindImportResult;
    }

    private static async Task<(Dictionary<Guid, Guid?> KindMap, TopicKindImportResult Result)> ApplyTopicKindsAsync(
        NostosDbContext db,
        PortableLibraryData data,
        CancellationToken ct)
    {
        var kindMap = new Dictionary<Guid, Guid?>();
        if (data.TopicKinds is null)
        {
            // Legacy archive without topicKinds: leave existing seeded defaults
            // untouched and keep every imported topic untyped.
            var clearedTopics = data.Topics.Any(t => t.KindId is not null || t.KindSource is not null)
                ? data with
                {
                    Topics = data.Topics
                        .Select(t => t with { KindId = null, KindSource = null })
                        .ToList(),
                }
                : data;
            return (kindMap, new TopicKindImportResult([], clearedTopics));
        }

        var existingKinds = await db.TopicKinds.ToListAsync(ct);
        var skipped = new List<string>();
        var keptPortableKinds = new List<PortableTopicKind>();
        var remapped = false;

        if (existingKinds.Count == 0 || TopicKindModel.MatchesBuiltInDefaults(existingKinds))
        {
            if (existingKinds.Count > 0)
            {
                // Flush the deletion of default seed rows before inserting the archive's
                // rows so SQLite unique constraints on NormalizedName / ColorKey and
                // ChangeTracker key tracking do not collide on shared seed IDs/names.
                db.TopicKinds.RemoveRange(existingKinds);
                await db.SaveChangesAsync(ct);
            }

            var usedColors = new HashSet<string>(StringComparer.Ordinal);
            foreach (var source in data.TopicKinds)
            {
                if (keptPortableKinds.Count >= TopicKindModel.MaxKinds)
                {
                    kindMap[source.Id] = null;
                    skipped.Add(source.Name);
                    remapped = true;
                    continue;
                }

                var colorKey = !usedColors.Contains(source.ColorKey)
                    ? source.ColorKey
                    : TopicKindModel.PaletteColorKeys.First(c => !usedColors.Contains(c));
                usedColors.Add(colorKey);
                if (!string.Equals(colorKey, source.ColorKey, StringComparison.Ordinal))
                {
                    remapped = true;
                }

                var model = new TopicKindModel
                {
                    Id = source.Id,
                    Name = source.Name.Trim(),
                    ColorKey = colorKey,
                    SortOrder = source.SortOrder,
                    CreatedAt = source.CreatedAt,
                };
                if (!string.Equals(model.Name, source.Name, StringComparison.Ordinal))
                {
                    remapped = true;
                }

                db.TopicKinds.Add(model);
                kindMap[source.Id] = model.Id;
                keptPortableKinds.Add(source with { Name = model.Name, ColorKey = colorKey });
            }
        }
        else
        {
            var byNormalizedName = existingKinds.ToDictionary(
                k => k.NormalizedName,
                StringComparer.Ordinal);
            var existingIds = existingKinds.Select(k => k.Id).ToHashSet();
            var usedColors = existingKinds.Select(k => k.ColorKey).ToHashSet(StringComparer.Ordinal);
            var totalKinds = existingKinds.Count;

            foreach (var existing in existingKinds)
            {
                keptPortableKinds.Add(new PortableTopicKind(
                    existing.Id,
                    existing.Name,
                    existing.ColorKey,
                    existing.SortOrder,
                    existing.CreatedAt));
            }

            foreach (var source in data.TopicKinds)
            {
                var normalizedName = TopicKindModel.NormalizeName(source.Name);
                if (byNormalizedName.TryGetValue(normalizedName, out var matched))
                {
                    kindMap[source.Id] = matched.Id;
                    if (matched.Id != source.Id
                        || !string.Equals(matched.Name, source.Name, StringComparison.Ordinal)
                        || !string.Equals(matched.ColorKey, source.ColorKey, StringComparison.Ordinal)
                        || matched.SortOrder != source.SortOrder
                        || matched.CreatedAt != source.CreatedAt)
                    {
                        remapped = true;
                    }
                    continue;
                }

                if (totalKinds >= TopicKindModel.MaxKinds)
                {
                    kindMap[source.Id] = null;
                    skipped.Add(source.Name);
                    remapped = true;
                    continue;
                }

                var colorKey = !usedColors.Contains(source.ColorKey)
                    ? source.ColorKey
                    : TopicKindModel.PaletteColorKeys.First(c => !usedColors.Contains(c));
                usedColors.Add(colorKey);
                var newId = existingIds.Contains(source.Id) ? Guid.NewGuid() : source.Id;
                existingIds.Add(newId);
                totalKinds++;

                var model = new TopicKindModel
                {
                    Id = newId,
                    Name = source.Name.Trim(),
                    ColorKey = colorKey,
                    SortOrder = source.SortOrder,
                    CreatedAt = source.CreatedAt,
                };
                db.TopicKinds.Add(model);
                byNormalizedName[model.NormalizedName] = model;
                kindMap[source.Id] = model.Id;
                keptPortableKinds.Add(new PortableTopicKind(
                    model.Id,
                    model.Name,
                    model.ColorKey,
                    model.SortOrder,
                    model.CreatedAt));
                remapped = true;
            }
        }

        if (!remapped && keptPortableKinds.Count == data.TopicKinds.Count)
        {
            return (kindMap, new TopicKindImportResult(skipped, data));
        }

        var effectiveData = data with
        {
            TopicKinds = keptPortableKinds,
            Topics = data.Topics.Select(t =>
            {
                if (t.KindId is not { } kindId)
                {
                    return t.KindSource is null ? t : t with { KindSource = null };
                }

                var mapped = kindMap.GetValueOrDefault(kindId);
                if (mapped is null)
                {
                    return t with { KindId = null, KindSource = null };
                }

                return mapped == kindId ? t : t with { KindId = mapped };
            }).ToList(),
        };
        return (kindMap, new TopicKindImportResult(skipped, effectiveData));
    }

    private static string CoverVersionFromDigest(string sha256) =>
        sha256.Length >= 16 ? sha256[..16].ToLowerInvariant() : FileInfoDetails.NewCoverVersion();

    /// <summary>
    /// An archive made before topic names compared in any case can hold names
    /// that differ only in case. They are restored exactly as archived, so the
    /// restore still verifies row for row; the variant on the most notes (then
    /// the first in ordinal order) keeps the key, and the others wait under
    /// <see cref="TopicModel.PendingMergeKey"/> until the merge pass joins them.
    /// </summary>
    private static void ParkCaseVariants(IEnumerable<TopicModel> topics, IEnumerable<PortableNoteTopic> links)
    {
        var linkCounts = links.GroupBy(link => link.TopicId).ToDictionary(group => group.Key, group => group.Count());
        foreach (var group in topics.GroupBy(topic => topic.NormalizedName, StringComparer.Ordinal))
        {
            foreach (var variant in group
                .OrderByDescending(topic => linkCounts.GetValueOrDefault(topic.Id))
                .ThenBy(topic => topic.Topic, StringComparer.Ordinal)
                .Skip(1))
            {
                variant.NormalizedName = TopicModel.PendingMergeKey(variant.Topic, variant.Id);
            }
        }
    }
}

/// <summary>
/// Opaque result of <see cref="PortableLibraryRelationalRestore.ApplyVerifiedPayloadAsync"/>
/// carrying any skipped topic kind names plus the effective relational state
/// actually materialized into the candidate database so verification compares
/// against the exact projection produced by restore.
/// </summary>
public sealed class PortableRelationalRestoreResult
{
    internal PortableRelationalRestoreResult(
        IReadOnlyList<string> skippedTopicKinds,
        PortableLibraryData effectiveData)
    {
        SkippedTopicKinds = skippedTopicKinds;
        EffectiveData = effectiveData;
    }

    public IReadOnlyList<string> SkippedTopicKinds { get; }

    internal PortableLibraryData EffectiveData { get; }
}

/// <summary>
/// Narrow public seam for hosts that must materialize a hash-verified portable
/// relational payload through the exact same restore as the compatibility import
/// endpoint. The SelfHosted activation candidate builder uses this instead of a
/// friend-assembly grant, so no Nostos.Product internals are exposed.
/// </summary>
public static class PortableLibraryRelationalRestore
{
    /// <summary>
    /// Deserializes and applies one already hash-verified relational payload
    /// stream. The caller owns the transaction and the <c>SaveChangesAsync</c>
    /// call, exactly like the compatibility import path.
    /// </summary>
    public static async Task<PortableRelationalRestoreResult> ApplyVerifiedPayloadAsync(
        NostosDbContext db,
        Stream verifiedRelationalPayload,
        IReadOnlyList<PortablePreparedMedia> stagedMedia,
        CancellationToken cancellationToken,
        DateTime? importedAt = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(verifiedRelationalPayload);
        ArgumentNullException.ThrowIfNull(stagedMedia);

        var data = await PortableLibraryDatabaseMaterializer
            .ReadRelationalDataAsync(verifiedRelationalPayload, stagedMedia, cancellationToken);
        var result = await PortableLibraryDatabaseMaterializer
            .ApplyRelationalDataAsync(db, data, stagedMedia, cancellationToken, importedAt);
        return new PortableRelationalRestoreResult(
            result.SkippedTopicKinds,
            result.EffectiveData);
    }
}
