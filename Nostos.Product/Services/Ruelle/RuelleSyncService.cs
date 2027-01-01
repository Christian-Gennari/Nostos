using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Notes;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Storage;
using Nostos.Shared.Enums;

namespace Nostos.Backend.Services.Ruelle;

/// <summary>
/// Ruelle OS Sync Protocol v1 (<c>/ruelle/v1</c>) service: serves the owner's
/// readable library, synchronizes Nostos Topics &amp; TopicKinds with canonical
/// Unicode NFC deduplication, ingests highlights and margin notes straight into
/// <see cref="NoteModel"/> + <see cref="NoteTopicModel"/> (so they appear both
/// in Nostos and in Carrel's <c>@</c> quote palette), and performs automatic
/// two-way reading progress synchronization on <see cref="BookModel.Progress"/>.
/// </summary>
public sealed class RuelleSyncService(
    ICarrelDeviceDirectory directory,
    IBookAssetStorage bookAssets,
    IProductScratchStorage? scratchStorage = null,
    ILogger<BookAnchorMaintenanceService>? anchorLogger = null)
{
    private static readonly string[] ValidAnchorKinds =
    [
        "epub_cfi",
        "pdf_page",
        "audio_timestamp",
        "physical_page",
        "external_audio_timestamp",
        "unknown",
    ];

    /// <summary>
    /// How long one library request may spend hashing book files whose
    /// SHA-256 is not cached yet. Hashing reads the whole file from storage,
    /// so a large uncached library would otherwise run past the gateway's
    /// request timeout (HTTP 504). Books left over are listed with an empty
    /// <c>file_sha256</c> (Ruelle then checks only the size) and are hashed by
    /// a later request.
    /// </summary>
    internal static TimeSpan FileHashBudget { get; set; } = TimeSpan.FromSeconds(20);

    /// <summary>
    /// How long one annotations request may go on opening books to check the
    /// places of highlights. The rest are checked by a later sync.
    /// </summary>
    internal static TimeSpan AnchorCheckBudget { get; set; } = TimeSpan.FromSeconds(15);

    /// <summary>
    /// Notes whose place was checked since the process started. One that could
    /// not be found waits for a re-pin instead of costing a file read per sync.
    /// </summary>
    private readonly ConcurrentDictionary<Guid, byte> _checkedAnchors = new();

    public async Task<RuelleLibrarySyncResponse> ListLibraryAsync(
        string ownerKey,
        string? since,
        CancellationToken ct)
    {
        var sinceUtc = ParseOptionalIsoUtc(since);
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var hashClock = System.Diagnostics.Stopwatch.StartNew();
        var cachedHashes = await db.RuelleBookFileHashes.ToDictionaryAsync(h => h.BookId, ct);

        var books = await db.Books
            .AsNoTracking()
            .Where(b => b.Status == BookStatus.Ready && !(b is AudioBookModel))
            .OrderBy(b => b.Title)
            .Select(b => new LibraryBookRow(
                b.Id,
                b.Title,
                b.Author,
                b.CreatedAt,
                b.WorkId,
                b.Progress.LastReadAt,
                b.Progress.LastLocation,
                b.Progress.ProgressPercent,
                b.Progress.FinishedAt,
                b.FileDetails.HasFile,
                b.FileDetails.FileName,
                b.FileDetails.CoverVersion,
                b.BookCollections.Select(bc => bc.Collection!.Name).ToList()))
            .ToListAsync(ct);

        var now = DateTime.UtcNow;
        var result = new List<RuelleLibraryBookDto>(books.Count);
        var liveBookIds = books.Select(book => book.Id).ToHashSet();

        foreach (var book in books)
        {
            var progress = new ReadingProgress
            {
                LastReadAt = book.LastReadAt,
                LastLocation = book.LastLocation,
                ProgressPercent = book.ProgressPercent,
                FinishedAt = book.FinishedAt,
            };
            var updatedAt = MaxUtc(book.CreatedAt, progress.LastReadAt);
            if (sinceUtc is not null && updatedAt < sinceUtc.Value)
                continue;

            var fileSha256 = string.Empty;
            long fileSize = 0;
            var format = InferFormat(book.FileName);
            var hasFile = false;

            if (book.HasFile)
            {
                var info = await bookAssets.GetBookFileInfoAsync(book.Id, ct);
                if (info is not null)
                {
                    fileSize = info.Length;
                    format = InferFormat(info.FileName);
                    hasFile = IsReadableFile(info.FileName);
                    fileSha256 = await ResolveFileSha256Async(
                        db, cachedHashes, book.Id, info, hashClock, ct);
                }
            }

            var shelfTags = book.CollectionNames
                .Where(n => !string.IsNullOrWhiteSpace(n))
                .Select(n => n!)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(n => n, StringComparer.OrdinalIgnoreCase)
                .ToList();

            result.Add(new RuelleLibraryBookDto(
                BookId: book.Id.ToString("D"),
                Title: book.Title,
                Author: book.Author ?? string.Empty,
                Format: format,
                FileSha256: fileSha256,
                FileSize: fileSize,
                CoverSha256: book.CoverVersion,
                ShelfTags: shelfTags,
                ReadingStatus: ReadingStatusFor(progress),
                UpdatedAt: FormatUtc(updatedAt),
                Deleted: false,
                WorkId: book.WorkId == Guid.Empty ? null : book.WorkId.ToString("D"),
                HasFile: hasFile));
        }

        var bookTombstones = await RuelleTombstones
            .VisibleToOwner(db.RuelleTombstones.AsNoTracking(), ownerKey)
            .Where(t => t.EntityKind == RuelleTombstoneKinds.Book)
            .ToListAsync(ct);
        foreach (var tombstone in DistinctTombstones(bookTombstones, ownerKey, liveBookIds)
            .Where(t => sinceUtc is null || t.DeletedAtUtc >= sinceUtc.Value))
        {
            result.Add(new RuelleLibraryBookDto(
                BookId: tombstone.EntityId.ToString("D"),
                Title: tombstone.Label ?? string.Empty,
                Author: string.Empty,
                Format: "epub",
                FileSha256: string.Empty,
                FileSize: 0,
                CoverSha256: null,
                ShelfTags: Array.Empty<string>(),
                ReadingStatus: "unread",
                UpdatedAt: FormatUtc(tombstone.DeletedAtUtc),
                Deleted: true,
                WorkId: null,
                HasFile: false));
        }

        await db.SaveChangesAsync(ct);
        return new RuelleLibrarySyncResponse(result, FormatUtc(now));
    }

    public async Task<bool> OwnerHasBookAsync(string ownerKey, Guid bookId, CancellationToken ct)
    {
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        return await db.Books.AsNoTracking().AnyAsync(b => b.Id == bookId, ct);
    }

    public async Task<RuelleTopicsSyncResponse> SyncTopicsAsync(
        string ownerKey,
        RuelleTopicsSyncRequest request,
        CancellationToken ct)
    {
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var now = DateTime.UtcNow;

        var kinds = await db.TopicKinds
            .AsNoTracking()
            .OrderBy(k => k.SortOrder)
            .ThenBy(k => k.Name)
            .ToListAsync(ct);

        if (kinds.Count == 0)
        {
            kinds = TopicKindModel.CreateBuiltInSeeds().ToList();
        }

        var validKindIds = kinds.Select(k => k.Id).ToHashSet();

        var existingTopics = await db.Topics.ToListAsync(ct);
        var byNormalized = new Dictionary<string, TopicModel>(StringComparer.Ordinal);
        var byId = new Dictionary<Guid, TopicModel>();
        foreach (var t in existingTopics)
        {
            var norm = string.IsNullOrEmpty(t.NormalizedName)
                ? TopicModel.NormalizeName(t.Topic)
                : t.NormalizedName;
            byNormalized.TryAdd(norm, t);
            byId[t.Id] = t;
        }

        var existingTopicTombstones = await RuelleTombstones
            .VisibleToOwner(db.RuelleTombstones.AsNoTracking(), ownerKey)
            .Where(t => t.EntityKind == RuelleTombstoneKinds.Topic)
            .Select(t => t.EntityId)
            .ToListAsync(ct);
        var tombstonedTopicIds = existingTopicTombstones.ToHashSet();

        var remappedIds = new Dictionary<string, string>(StringComparer.Ordinal);

        if (request.TopicsUpserted is { Count: > 0 })
        {
            foreach (var incoming in request.TopicsUpserted)
            {
                var incomingGuid = Guid.TryParse(incoming.TopicId, out var parsed) && parsed != Guid.Empty
                    ? parsed
                    : (Guid?)null;

                if (incoming.Deleted)
                {
                    TopicModel? deletedMatch = null;
                    if (incomingGuid is not null && byId.TryGetValue(incomingGuid.Value, out var byIdMatch))
                        deletedMatch = byIdMatch;
                    if (deletedMatch is null)
                    {
                        var deletedName = incoming.Name?.Trim() ?? string.Empty;
                        if (deletedName.Length > 0
                            && byNormalized.TryGetValue(TopicModel.NormalizeName(deletedName), out var byNameMatch))
                        {
                            deletedMatch = byNameMatch;
                        }
                    }

                    var deletedTopicId = deletedMatch?.Id ?? incomingGuid;
                    if (deletedTopicId is not null)
                    {
                        var deletedName = deletedMatch?.Topic
                            ?? (string.IsNullOrWhiteSpace(incoming.Name) ? null : incoming.Name.Trim());
                        if (deletedMatch is not null)
                        {
                            await DeleteTopicForRuelleAsync(db, deletedMatch, ct);
                            byId.Remove(deletedMatch.Id);
                            var matchNorm = string.IsNullOrEmpty(deletedMatch.NormalizedName)
                                ? TopicModel.NormalizeName(deletedMatch.Topic)
                                : deletedMatch.NormalizedName;
                            byNormalized.Remove(matchNorm);
                        }

                        await RuelleTombstones.RecordTopicDeletedAsync(
                            db, deletedTopicId.Value, deletedName, now, ct, ownerKey);
                        tombstonedTopicIds.Add(deletedTopicId.Value);
                    }
                    continue;
                }

                var trimmedName = incoming.Name?.Trim() ?? string.Empty;
                if (!TopicReferences.IsValidName(trimmedName))
                    continue;

                if (incomingGuid is not null && tombstonedTopicIds.Contains(incomingGuid.Value))
                    continue;

                var normalized = TopicModel.NormalizeName(trimmedName);

                Guid? validatedKindId = null;
                if (!string.IsNullOrWhiteSpace(incoming.KindId)
                    && Guid.TryParse(incoming.KindId, out var parsedKind)
                    && validKindIds.Contains(parsedKind))
                {
                    validatedKindId = parsedKind;
                }

                var kindSource = TopicKindSources.IsValid(incoming.KindSource)
                    ? incoming.KindSource
                    : TopicKindSources.Reader;

                TopicModel? match = null;
                if (byNormalized.TryGetValue(normalized, out var byNormMatch))
                {
                    match = byNormMatch;
                }
                else if (incomingGuid is not null && byId.TryGetValue(incomingGuid.Value, out var byIdMatch))
                {
                    match = byIdMatch;
                }

                if (match is not null)
                {
                    var canonicalId = match.Id.ToString("D");
                    if (!string.Equals(incoming.TopicId, canonicalId, StringComparison.OrdinalIgnoreCase))
                    {
                        remappedIds[incoming.TopicId] = canonicalId;
                    }

                    if (string.IsNullOrWhiteSpace(match.Description)
                        && !string.IsNullOrWhiteSpace(incoming.Description))
                    {
                        match.Description = TopicModel.NormalizeDescription(incoming.Description);
                    }

                    if (match.KindId is null && validatedKindId is not null)
                    {
                        match.KindId = validatedKindId;
                        match.KindSource = kindSource;
                    }
                }
                else
                {
                    var newId = incomingGuid ?? Guid.NewGuid();
                    var created = new TopicModel
                    {
                        Id = newId,
                        Topic = trimmedName,
                        Description = TopicModel.NormalizeDescription(incoming.Description),
                        KindId = validatedKindId,
                        KindSource = validatedKindId is not null ? kindSource : null,
                    };
                    db.Topics.Add(created);
                    byNormalized[created.NormalizedName] = created;
                    byId[created.Id] = created;

                    var canonicalId = created.Id.ToString("D");
                    if (!string.Equals(incoming.TopicId, canonicalId, StringComparison.OrdinalIgnoreCase))
                    {
                        remappedIds[incoming.TopicId] = canonicalId;
                    }
                }
            }

            await db.SaveChangesAsync(ct);
        }

        var kindDtos = kinds
            .Select(k => new RuelleTopicKindDto(
                KindId: k.Id.ToString("D"),
                Name: k.Name,
                NormalizedName: string.IsNullOrEmpty(k.NormalizedName)
                    ? TopicKindModel.NormalizeName(k.Name)
                    : k.NormalizedName,
                ColorKey: k.ColorKey,
                SortOrder: k.SortOrder))
            .ToList();

        var allTopics = await db.Topics
            .AsNoTracking()
            .OrderBy(t => t.Topic)
            .ToListAsync(ct);

        var topicDtos = allTopics
            .Select(t => new RuelleTopicDto(
                TopicId: t.Id.ToString("D"),
                Name: t.Topic,
                NormalizedName: string.IsNullOrEmpty(t.NormalizedName)
                    ? TopicModel.NormalizeName(t.Topic)
                    : t.NormalizedName,
                Description: t.Description,
                KindId: t.KindId?.ToString("D"),
                KindSource: t.KindSource,
                UpdatedAt: FormatUtc(now),
                Deleted: false))
            .ToList();

        var liveTopicIds = allTopics.Select(t => t.Id).ToHashSet();
        var topicTombstones = await RuelleTombstones
            .VisibleToOwner(db.RuelleTombstones.AsNoTracking(), ownerKey)
            .Where(t => t.EntityKind == RuelleTombstoneKinds.Topic)
            .ToListAsync(ct);
        foreach (var tombstone in DistinctTombstones(topicTombstones, ownerKey, liveTopicIds))
        {
            topicDtos.Add(new RuelleTopicDto(
                TopicId: tombstone.EntityId.ToString("D"),
                Name: tombstone.Label ?? string.Empty,
                NormalizedName: TopicModel.NormalizeName(tombstone.Label),
                Description: null,
                KindId: null,
                KindSource: null,
                UpdatedAt: FormatUtc(tombstone.DeletedAtUtc),
                Deleted: true));
        }

        var cursor = FormatUtc(now);
        return new RuelleTopicsSyncResponse(
            TopicKinds: kindDtos,
            Topics: topicDtos,
            RemappedIds: remappedIds,
            Cursor: cursor,
            KindsCursor: cursor);
    }

    public async Task<RuelleAnnotationsSyncResponse> SyncAnnotationsAsync(
        string ownerKey,
        RuelleAnnotationsSyncRequest request,
        CancellationToken ct,
        bool verifyAudioAnchors = false)
    {
        var sinceUtc = ParseOptionalIsoUtc(request.Since);
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var now = DateTime.UtcNow;
        var rejectedNoteIds = new HashSet<Guid>();
        var pushedContexts = new Dictionary<Guid, AnchorContext>();

        if (request.Annotations is { Count: > 0 })
        {
            var existingBooks = (await db.Books.AsNoTracking().Select(b => b.Id).ToListAsync(ct))
                .ToHashSet();
            var allTopics = await db.Topics.ToListAsync(ct);
            var topicsById = allTopics.ToDictionary(t => t.Id);
            var topicsByNorm = new Dictionary<string, TopicModel>(StringComparer.Ordinal);
            foreach (var t in allTopics)
            {
                var norm = string.IsNullOrEmpty(t.NormalizedName)
                    ? TopicModel.NormalizeName(t.Topic)
                    : t.NormalizedName;
                topicsByNorm.TryAdd(norm, t);
            }

            var existingTombstones = await RuelleTombstones.VisibleToOwner(db.RuelleTombstones.AsNoTracking(), ownerKey)
                .Where(t => t.EntityKind == RuelleTombstoneKinds.Note)
                .Select(t => t.EntityId)
                .ToListAsync(ct);
            var tombstonedNoteIds = existingTombstones.ToHashSet();

            foreach (var incoming in request.Annotations)
            {
                var noteGuid = ParseOrDeterministicGuid(incoming.NoteId);
                var existing = await db.Notes
                    .Include(n => n.NoteTopics)
                    .FirstOrDefaultAsync(n => n.Id == noteGuid, ct);

                if (!string.IsNullOrWhiteSpace(incoming.DeletedAt))
                {
                    Guid? deletedBookId = existing?.BookId;
                    if (deletedBookId is null
                        && Guid.TryParse(incoming.BookId, out var deletedBookGuid)
                        && deletedBookGuid != Guid.Empty)
                    {
                        deletedBookId = deletedBookGuid;
                    }

                    // Remember the deletion even when this device's push is the
                    // first one to tell us: another Kobo, or a later sync, must
                    // not see the note come back.
                    await RuelleTombstones.RecordNoteDeletedAsync(
                        db, noteGuid, deletedBookId, now, ct, ownerKey);
                    tombstonedNoteIds.Add(noteGuid);
                    if (existing is not null)
                    {
                        db.Notes.Remove(existing);
                    }
                    continue;
                }

                // Delete wins on a deleted note. A push that names a tombstoned
                // id, or that carries base_updated_at for a row that is gone
                // (the server had it once), never recreates the note: answer
                // with the tombstone so the device removes its stale copy.
                var carriesBaseVersion = !string.IsNullOrWhiteSpace(incoming.BaseUpdatedAt);
                if (existing is null && (tombstonedNoteIds.Contains(noteGuid) || carriesBaseVersion))
                {
                    if (!tombstonedNoteIds.Contains(noteGuid))
                    {
                        Guid? bookId = Guid.TryParse(incoming.BookId, out var pushedBookGuid)
                            && pushedBookGuid != Guid.Empty
                            ? pushedBookGuid
                            : null;
                        await RuelleTombstones.RecordNoteDeletedAsync(
                            db, noteGuid, bookId, now, ct, ownerKey);
                        tombstonedNoteIds.Add(noteGuid);
                    }
                    rejectedNoteIds.Add(noteGuid);
                    continue;
                }

                if (!Guid.TryParse(incoming.BookId, out var bookGuid) || !existingBooks.Contains(bookGuid))
                {
                    continue;
                }

                var incomingContent = incoming.Content ?? string.Empty;
                var resolvedTopics = ResolveTopicsForAnnotation(
                    db,
                    incoming.TopicIds,
                    incomingContent,
                    topicsById,
                    topicsByNorm);

                var normalizedKind = NoteKinds.Normalize(incoming.Kind) ?? NoteKinds.Note;
                var normalizedColour = NoteHighlightColours.Normalize(incoming.HighlightColour)
                    ?? (string.IsNullOrWhiteSpace(incoming.SelectedText) ? null : NoteHighlightColours.Amber);
                var anchorKind = NormalizeAnchorKind(incoming.SourceAnchorKind);

                if (existing is not null)
                {
                    var serverVersion = existing.UpdatedAt ?? existing.CreatedAt;
                    var baseUpdatedAt = ParseOptionalIsoUtc(incoming.BaseUpdatedAt);
                    var incomingUpdatedAt = ParseOptionalIsoUtc(incoming.UpdatedAt) ?? now;

                    // Preserve existing topics on conflict union
                    foreach (var nt in existing.NoteTopics)
                    {
                        if (topicsById.TryGetValue(nt.TopicId, out var prevTopic))
                        {
                            resolvedTopics.TryAdd(prevTopic.Id, prevTopic);
                        }
                    }

                    string finalContent;
                    if (baseUpdatedAt is not null
                        && serverVersion > baseUpdatedAt.Value.AddSeconds(1)
                        && !string.Equals(existing.Content.Trim(), incomingContent.Trim(), StringComparison.Ordinal))
                    {
                        finalContent = MergeConflictContent(existing.Content, incomingContent, now);
                    }
                    else
                    {
                        finalContent = incomingContent;
                    }

                    finalContent = EnsureTopicsInContent(finalContent, resolvedTopics.Values);

                    existing.Content = finalContent;

                    // A new colour or comment does not move the highlight. The
                    // device still holds its own approximate place, which must
                    // not replace one Nostos verified.
                    var sameWords = string.IsNullOrWhiteSpace(incoming.SelectedText)
                        || EpubAnchorText.Visible(incoming.SelectedText)
                            == EpubAnchorText.Visible(existing.SelectedText);
                    if (!existing.AnchorVerified || !sameWords)
                    {
                        existing.CfiRange = incoming.CfiRange ?? existing.CfiRange;
                        existing.SourceAnchorKind = anchorKind != "unknown" ? anchorKind : existing.SourceAnchorKind;
                        existing.SourceAnchorValue = incoming.SourceAnchorValue ?? existing.SourceAnchorValue;
                        existing.PassageEnd = incoming.PassageEnd ?? existing.PassageEnd;
                        existing.AnchorVerified = (!sameWords && IsExactDevicePage(anchorKind, incoming.SourceAnchorValue))
                            || (verifyAudioAnchors && IsVerifiedAudioAnchor(
                                anchorKind, incoming.SourceAnchorValue, incoming.PassageEnd, normalizedKind));
                        pushedContexts[noteGuid] = new AnchorContext(incoming.ContextBefore, incoming.ContextAfter);
                    }

                    existing.SelectedText = incoming.SelectedText ?? existing.SelectedText;
                    existing.HighlightColour = normalizedColour ?? existing.HighlightColour;
                    existing.Kind = normalizedKind;
                    existing.PassageTitle = incoming.PassageTitle ?? existing.PassageTitle;
                    existing.UpdatedAt = incomingUpdatedAt > now ? incomingUpdatedAt : now;

                    SyncNoteTopics(db, existing, resolvedTopics.Keys);
                }
                else
                {
                    var finalContent = EnsureTopicsInContent(incomingContent, resolvedTopics.Values);
                    var createdAt = ParseOptionalIsoUtc(incoming.CreatedAt) ?? now;
                    var incomingUpdatedAt = ParseOptionalIsoUtc(incoming.UpdatedAt) ?? now;
                    var updatedAt = incomingUpdatedAt > now ? incomingUpdatedAt : now;

                    var note = new NoteModel
                    {
                        Id = noteGuid,
                        BookId = bookGuid,
                        Kind = normalizedKind,
                        SelectedText = incoming.SelectedText,
                        Content = finalContent,
                        HighlightColour = normalizedColour,
                        CfiRange = incoming.CfiRange,
                        SourceAnchorKind = anchorKind,
                        SourceAnchorValue = incoming.SourceAnchorValue,
                        AnchorVerified = IsExactDevicePage(anchorKind, incoming.SourceAnchorValue)
                            || (verifyAudioAnchors && IsVerifiedAudioAnchor(
                                anchorKind, incoming.SourceAnchorValue, incoming.PassageEnd, normalizedKind)),
                        PassageTitle = incoming.PassageTitle,
                        PassageEnd = incoming.PassageEnd,
                        CaptureSource = string.IsNullOrWhiteSpace(incoming.CaptureSource)
                            ? "import"
                            : incoming.CaptureSource.Trim(),
                        ProcessingMode = "verbatim",
                        CreatedAt = createdAt,
                        UpdatedAt = updatedAt,
                    };

                    db.Notes.Add(note);
                    pushedContexts[noteGuid] = new AnchorContext(incoming.ContextBefore, incoming.ContextAfter);
                    foreach (var topicId in resolvedTopics.Keys)
                    {
                        db.NoteTopics.Add(new NoteTopicModel
                        {
                            NoteId = note.Id,
                            TopicId = topicId,
                        });
                    }
                }
            }

            await db.SaveChangesAsync(ct);
        }

        // The highlights are saved by now; finding their exact places can only
        // add to them.
        await CheckAnchorsAsync(db, pushedContexts, ct);

        var notes = await db.Notes
            .AsNoTracking()
            .Include(n => n.NoteTopics)
            .OrderBy(n => n.CreatedAt)
            .ToListAsync(ct);

        var liveNoteIds = notes.Select(n => n.Id).ToHashSet();
        var responseNotes = new List<RuelleAnnotationDto>(notes.Count);
        DateTime? newestNote = null;
        DateTime? newestTombstone = null;
        void RecordNote(DateTime when)
        {
            if (newestNote is null || when > newestNote.Value)
                newestNote = when;
        }

        foreach (var note in notes)
        {
            var effectiveUpdated = NoteDeliveryVersion(note);
            if (sinceUtc is not null && effectiveUpdated < sinceUtc.Value)
                continue;

            RecordNote(effectiveUpdated);
            var topicIds = note.NoteTopics
                .Select(nt => nt.TopicId.ToString("D"))
                .Distinct(StringComparer.Ordinal)
                .OrderBy(id => id, StringComparer.Ordinal)
                .ToList();

            responseNotes.Add(new RuelleAnnotationDto(
                NoteId: note.Id.ToString("D"),
                BookId: note.BookId.ToString("D"),
                Kind: NoteKinds.Normalize(note.Kind) ?? NoteKinds.Note,
                SelectedText: note.SelectedText,
                Content: note.Content,
                HighlightColour: NoteHighlightColours.Normalize(note.HighlightColour),
                CfiRange: note.CfiRange,
                SourceAnchorKind: NormalizeAnchorKind(note.SourceAnchorKind),
                SourceAnchorValue: note.SourceAnchorValue,
                ContextBefore: null,
                ContextAfter: null,
                PassageTitle: note.PassageTitle,
                PassageEnd: note.PassageEnd,
                TopicIds: topicIds,
                CreatedAt: FormatUtc(note.CreatedAt),
                UpdatedAt: FormatUtc(effectiveUpdated),
                BaseUpdatedAt: FormatUtc(effectiveUpdated),
                DeletedAt: null,
                AnchorVerified: note.AnchorVerified));
        }

        var noteTombstones = await RuelleTombstones.VisibleToOwner(db.RuelleTombstones.AsNoTracking(), ownerKey)
            .Where(t => t.EntityKind == RuelleTombstoneKinds.Note)
            .ToListAsync(ct);
        foreach (var tombstone in DistinctTombstones(noteTombstones, ownerKey, liveNoteIds)
            .Where(t => sinceUtc is null
                || t.DeletedAtUtc >= sinceUtc.Value
                || rejectedNoteIds.Contains(t.EntityId)))
        {
            var deletedAtUtc = tombstone.DeletedAtUtc;
            if (newestTombstone is null || deletedAtUtc > newestTombstone.Value)
                newestTombstone = deletedAtUtc;
            var deletedAt = FormatUtc(tombstone.DeletedAtUtc);
            responseNotes.Add(new RuelleAnnotationDto(
                NoteId: tombstone.EntityId.ToString("D"),
                BookId: tombstone.BookId?.ToString("D") ?? string.Empty,
                Kind: NoteKinds.Note,
                SelectedText: null,
                Content: string.Empty,
                HighlightColour: null,
                CfiRange: null,
                SourceAnchorKind: "unknown",
                SourceAnchorValue: null,
                ContextBefore: null,
                ContextAfter: null,
                PassageTitle: null,
                PassageEnd: null,
                TopicIds: Array.Empty<string>(),
                CreatedAt: deletedAt,
                UpdatedAt: deletedAt,
                BaseUpdatedAt: null,
                DeletedAt: deletedAt));
        }

        var cursorUtc = now;
        if (newestNote is { } noteVersion && noteVersion <= now
            && noteVersion.AddTicks(1) > cursorUtc)
        {
            cursorUtc = noteVersion.AddTicks(1);
        }
        if (newestTombstone is { } deletedVersion
            && deletedVersion <= now
            && deletedVersion > cursorUtc)
        {
            cursorUtc = deletedVersion;
        }
        return new RuelleAnnotationsSyncResponse(responseNotes, FormatUtc(cursorUtc));
    }

    /// <summary>
    /// Gives device highlights their exact place in the book's file. A Ruelle
    /// CFI is built from a paragraph count, so it is checked, never trusted.
    /// Covers this push first, then highlights that synced before Nostos
    /// checked them and quotes saved with no reader open, newest first.
    /// </summary>
    private async Task CheckAnchorsAsync(
        NostosDbContext db,
        IReadOnlyDictionary<Guid, AnchorContext> pushed,
        CancellationToken ct)
    {
        var unverified = await db.Notes
            .Where(n => !n.AnchorVerified
                && ((n.CaptureSource == "import"
                        && (n.SourceAnchorKind == NoteAnchors.EpubCfi || n.SourceAnchorKind == NoteAnchors.PdfPage))
                    // A quote a connected app or Ask Nostos saved without a
                    // place: a device shows it as not placed.
                    || ((n.CaptureSource == "mcp" || n.CaptureSource == "text")
                        && n.SourceAnchorKind == "unknown"
                        && n.Kind == NoteKinds.Note
                        && n.CfiRange == null
                        && n.SelectedText != null)))
            .ToListAsync(ct);
        var books = unverified
            .Where(n => pushed.ContainsKey(n.Id) || !_checkedAnchors.ContainsKey(n.Id))
            .GroupBy(n => n.BookId)
            .OrderByDescending(group => group.Any(n => pushed.ContainsKey(n.Id)))
            .ThenByDescending(group => group.Max(n => n.CreatedAt))
            .ToList();
        if (books.Count == 0)
            return;

        var anchors = new BookAnchorMaintenanceService(db, bookAssets, scratchStorage, anchorLogger);
        var clock = Stopwatch.StartNew();
        foreach (var book in books)
        {
            if (clock.Elapsed >= AnchorCheckBudget)
                break;
            await anchors.VerifyDeviceAnchorsAsync(
                book.Key,
                book.Select(n => (n, pushed.GetValueOrDefault(n.Id))).ToList(),
                ct);
            await db.SaveChangesAsync(ct);
            foreach (var note in book)
                _checkedAnchors.TryAdd(note.Id, 0);
        }
    }

    /// <summary>
    /// A PDF page from a device is the file's own page number, as exact as the
    /// one the web reader saves.
    /// </summary>
    private static bool IsExactDevicePage(string anchorKind, string? value) =>
        anchorKind == NoteAnchors.PdfPage
        && int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var page)
        && page > 0;

    private static bool IsVerifiedAudioAnchor(
        string anchorKind,
        string? startValue,
        string? endValue,
        string? kind)
    {
        if (anchorKind != NoteAnchors.AudioTimestamp)
            return false;
        if (!TryParseSeconds(startValue, out var start))
            return false;
        if (string.Equals(kind, NoteKinds.Passage, StringComparison.Ordinal))
        {
            return TryParseSeconds(endValue, out var end) && end > start;
        }
        return true;
    }

    private static bool TryParseSeconds(string? value, out double seconds)
    {
        seconds = 0;
        return double.TryParse(
                value?.Trim(),
                NumberStyles.Float,
                CultureInfo.InvariantCulture,
                out seconds)
            && double.IsFinite(seconds)
            && seconds >= 0;
    }

    public async Task<RuelleProgressSyncResponse> SyncProgressAsync(
        string ownerKey,
        RuelleProgressSyncRequest request,
        CancellationToken ct)
    {
        var sinceUtc = ParseOptionalIsoUtc(request.Since);
        await using var db = await directory.OpenOwnerAsync(ownerKey, ct);
        var now = DateTime.UtcNow;

        if (request.Entries is { Count: > 0 })
        {
            var bookIds = request.Entries
                .Select(e => Guid.TryParse(e.BookId, out var g) ? g : Guid.Empty)
                .Where(g => g != Guid.Empty)
                .Distinct()
                .ToList();

            var booksById = await db.Books
                .Where(b => bookIds.Contains(b.Id))
                .ToDictionaryAsync(b => b.Id, ct);

            foreach (var entry in request.Entries)
            {
                if (!Guid.TryParse(entry.BookId, out var bookId)
                    || !booksById.TryGetValue(bookId, out var book))
                {
                    continue;
                }

                var incomingUpdatedAt = ParseOptionalIsoUtc(entry.UpdatedAt) ?? now;
                if (book.Progress.LastReadAt is null || incomingUpdatedAt >= book.Progress.LastReadAt.Value)
                {
                    // Marked "Not started" on the Kobo: the same canonical reset
                    // as Start over in Nostos, so the book is back on the Not
                    // started shelf and no longer finished.
                    if (string.Equals(entry.ReadingStatus, "unread", StringComparison.OrdinalIgnoreCase))
                    {
                        book.Progress.LastLocation = null;
                        book.Progress.ProgressPercent = 0;
                        book.Progress.FinishedAt = null;
                        book.Progress.LastReadAt = null;
                        ProgressSafetyNet.ClearPreJump(book.Progress);
                        continue;
                    }

                    double requestedPercent;
                    if (entry.Percent is { } explicitPercent && double.IsFinite(explicitPercent))
                    {
                        requestedPercent = explicitPercent;
                    }
                    else if (entry.DeriveAudioPercent
                        && TryParseSeconds(entry.Locator, out var seconds)
                        && book is AudioBookModel audioBook
                        && AlignmentAudioDuration.GetSeconds(audioBook) is { } duration
                        && duration > 0)
                    {
                        requestedPercent = Math.Clamp(seconds / duration * 100d, 0d, 100d);
                    }
                    else
                    {
                        requestedPercent = 0;
                    }

                    var clampedPercent = Math.Clamp((int)Math.Round(requestedPercent), 0, 100);
                    ProgressSafetyNet.ApplyUpdate(
                        book.Progress,
                        string.IsNullOrWhiteSpace(entry.Locator) ? null : entry.Locator,
                        clampedPercent,
                        now);
                    book.Progress.LastReadAt = incomingUpdatedAt;
                    if (entry.PlaybackRate is { } rate && double.IsFinite(rate))
                        book.Progress.PlaybackRate = Math.Round(Math.Clamp(rate, 0.5, 3), 2);

                    var isFinished = string.Equals(entry.ReadingStatus, "finished", StringComparison.OrdinalIgnoreCase)
                        || clampedPercent >= 100;
                    // Finished stays finished on ordinary syncs, whichever
                    // reading_status an older client sends. Only an explicit
                    // reopen ("Read again") clears FinishedAt.
                    if (entry.Reopen == true)
                    {
                        book.Progress.FinishedAt = null;
                    }
                    else if (isFinished)
                    {
                        // Stamp a new finish with server now so it matches
                        // PreJumpRecordedAt; restoring an accidental sync jump
                        // to 100% then clears FinishedAt even when the client
                        // timestamp is earlier than server time.
                        book.Progress.FinishedAt ??= now;
                    }
                }
            }

            await db.SaveChangesAsync(ct);
        }

        var progressQuery = db.Books
            .AsNoTracking()
            .Where(b => b.Status == BookStatus.Ready && b.Progress.LastReadAt != null);
        if (sinceUtc is not null)
        {
            // SQL only narrows: PostgreSQL stores microseconds and .NET ticks are 100 ns, so the loop check is exact.
            var sinceFilter = sinceUtc.Value;
            progressQuery = progressQuery.Where(b => b.Progress.LastReadAt >= sinceFilter);
        }

        var progressedBooks = await progressQuery
            .OrderByDescending(b => b.Progress.LastReadAt)
            .Select(b => new ProgressBookRow(
                b.Id,
                b.Progress.LastReadAt,
                b.Progress.LastLocation,
                b.Progress.ProgressPercent,
                b.Progress.FinishedAt))
            .ToListAsync(ct);

        var entries = new List<RuelleProgressEntryDto>(progressedBooks.Count);
        foreach (var book in progressedBooks)
        {
            var lastRead = book.LastReadAt!.Value;
            if (sinceUtc is not null && lastRead < sinceUtc.Value)
                continue;

            var progress = new ReadingProgress
            {
                LastReadAt = book.LastReadAt,
                LastLocation = book.LastLocation,
                ProgressPercent = book.ProgressPercent,
                FinishedAt = book.FinishedAt,
            };
            entries.Add(new RuelleProgressEntryDto(
                BookId: book.Id.ToString("D"),
                Locator: progress.LastLocation ?? string.Empty,
                Percent: progress.ProgressPercent,
                ReadingStatus: ReadingStatusFor(progress),
                UpdatedAt: FormatUtc(lastRead)));
        }

        return new RuelleProgressSyncResponse(entries, FormatUtc(now));
    }

    /// <summary>
    /// The cached SHA-256 when it was computed from the file that is stored
    /// now (same length and entity tag); otherwise hashes the file while the
    /// request's hashing budget lasts and caches the result, or returns an
    /// empty string once the budget is spent.
    /// </summary>
    private async Task<string> ResolveFileSha256Async(
        NostosDbContext db,
        Dictionary<Guid, RuelleBookFileHashModel> cachedHashes,
        Guid bookId,
        StoredAssetInfo info,
        System.Diagnostics.Stopwatch hashClock,
        CancellationToken ct)
    {
        var entityTag = info.EntityTag ?? string.Empty;
        cachedHashes.TryGetValue(bookId, out var cached);
        if (cached is not null
            && cached.FileLength == info.Length
            && string.Equals(cached.FileEntityTag, entityTag, StringComparison.Ordinal))
        {
            return cached.Sha256;
        }

        if (hashClock.Elapsed >= FileHashBudget)
            return string.Empty;

        var sha = await ComputeFileSha256Async(bookId, ct);
        if (sha.Length == 0)
            return string.Empty;

        if (cached is null)
        {
            cached = new RuelleBookFileHashModel { BookId = bookId };
            db.RuelleBookFileHashes.Add(cached);
            cachedHashes[bookId] = cached;
        }

        cached.FileLength = info.Length;
        cached.FileEntityTag = entityTag;
        cached.Sha256 = sha;
        cached.ComputedAtUtc = DateTime.UtcNow;
        return sha;
    }

    private async Task<string> ComputeFileSha256Async(Guid bookId, CancellationToken ct)
    {
        await using var read = await bookAssets.OpenBookFileAsync(bookId, null, ct);
        if (read is null)
            return string.Empty;

        var hash = await SHA256.HashDataAsync(read.Content, ct);
        return Convert.ToHexStringLower(hash);
    }

    private static async Task DeleteTopicForRuelleAsync(
        NostosDbContext db, TopicModel topic, CancellationToken ct)
    {
        if (db.Entry(topic).State == EntityState.Added)
        {
            db.Topics.Remove(topic);
            return;
        }

        await db.Entry(topic).Collection(t => t.NoteTopics).Query()
            .Include(link => link.Note)
            .LoadAsync(ct);
        foreach (var note in topic.NoteTopics.Select(link => link.Note).OfType<NoteModel>())
            note.Content = TopicReferences.Remove(note.Content, topic.Topic);
        db.NoteTopics.RemoveRange(topic.NoteTopics);
        db.Topics.Remove(topic);
    }

    /// <summary>
    /// One row per entity id: an owner-specific tombstone wins over the
    /// wildcard one, and a live row always wins over a tombstone.
    /// </summary>
    private static IEnumerable<RuelleTombstoneModel> DistinctTombstones(
        IEnumerable<RuelleTombstoneModel> rows,
        string ownerKey,
        IReadOnlySet<Guid> liveIds) =>
        rows.Where(t => !liveIds.Contains(t.EntityId))
            .GroupBy(t => t.EntityId)
            .Select(group => group
                .OrderByDescending(t => t.OwnerKey == ownerKey)
                .ThenBy(t => t.DeletedAtUtc)
                .First())
            .OrderBy(t => t.DeletedAtUtc)
            .ThenBy(t => t.EntityId);

    private static Dictionary<Guid, TopicModel> ResolveTopicsForAnnotation(
        NostosDbContext db,
        IReadOnlyList<string>? topicIds,
        string content,
        Dictionary<Guid, TopicModel> topicsById,
        Dictionary<string, TopicModel> topicsByNorm)
    {
        var resolved = new Dictionary<Guid, TopicModel>();

        if (topicIds is not null)
        {
            foreach (var rawId in topicIds)
            {
                if (Guid.TryParse(rawId, out var guid) && topicsById.TryGetValue(guid, out var topic))
                {
                    resolved.TryAdd(topic.Id, topic);
                }
            }
        }

        foreach (var name in TopicReferences.Names(content))
        {
            var norm = TopicModel.NormalizeName(name);
            if (topicsByNorm.TryGetValue(norm, out var existing))
            {
                resolved.TryAdd(existing.Id, existing);
            }
            else if (TopicReferences.IsValidName(name))
            {
                var created = new TopicModel
                {
                    Id = Guid.NewGuid(),
                    Topic = name.Trim(),
                };
                db.Topics.Add(created);
                topicsById[created.Id] = created;
                topicsByNorm[created.NormalizedName] = created;
                resolved.TryAdd(created.Id, created);
            }
        }

        return resolved;
    }

    private static string EnsureTopicsInContent(string content, IEnumerable<TopicModel> topics)
    {
        var missingNames = topics
            .Select(t => t.Topic)
            .Where(name => !TopicReferences.Declares(content, name))
            .OrderBy(name => name, StringComparer.OrdinalIgnoreCase)
            .ToList();

        return missingNames.Count == 0
            ? content
            : TopicReferences.AppendAll(content, missingNames);
    }

    private static void SyncNoteTopics(NostosDbContext db, NoteModel note, IEnumerable<Guid> desiredTopicIds)
    {
        var desired = desiredTopicIds.ToHashSet();
        var current = note.NoteTopics.Select(nt => nt.TopicId).ToHashSet();

        foreach (var existingLink in note.NoteTopics.Where(nt => !desired.Contains(nt.TopicId)).ToList())
        {
            db.NoteTopics.Remove(existingLink);
        }

        foreach (var topicId in desired.Where(id => !current.Contains(id)))
        {
            db.NoteTopics.Add(new NoteTopicModel
            {
                NoteId = note.Id,
                TopicId = topicId,
            });
        }
    }

    private static string MergeConflictContent(string remoteContent, string localContent, DateTime mergedAtUtc)
    {
        var remoteTrim = remoteContent.Trim();
        var localTrim = localContent.Trim();
        if (string.IsNullOrEmpty(localTrim) || string.Equals(remoteTrim, localTrim, StringComparison.Ordinal))
            return remoteTrim;
        if (string.IsNullOrEmpty(remoteTrim))
            return localTrim;

        var day = mergedAtUtc.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        return $"{remoteTrim}\n\n--- Merged from Ruelle ({day}) ---\n{localTrim}";
    }

    private static Guid ParseOrDeterministicGuid(string? raw)
    {
        if (Guid.TryParse(raw, out var parsed) && parsed != Guid.Empty)
            return parsed;

        var hash = SHA256.HashData(Encoding.UTF8.GetBytes($"ruelle-note:{raw ?? string.Empty}"));
        Span<byte> bytes = stackalloc byte[16];
        hash.AsSpan(0, 16).CopyTo(bytes);
        bytes[6] = (byte)((bytes[6] & 0x0F) | 0x50);
        bytes[8] = (byte)((bytes[8] & 0x3F) | 0x80);
        return new Guid(bytes);
    }

    private static string InferFormat(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
            return "epub";
        return fileName.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase) ? "pdf" : "epub";
    }

    private static bool IsReadableFile(string fileName) =>
        fileName.EndsWith(".epub", StringComparison.OrdinalIgnoreCase)
        || fileName.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase);

    private static string ReadingStatusFor(ReadingProgress progress)
    {
        if (progress.FinishedAt is not null || progress.ProgressPercent >= 100)
            return "finished";
        if (progress.ProgressPercent > 0 || !string.IsNullOrWhiteSpace(progress.LastLocation))
            return "reading";
        return "unread";
    }

    private sealed record LibraryBookRow(
        Guid Id,
        string Title,
        string? Author,
        DateTime CreatedAt,
        Guid WorkId,
        DateTime? LastReadAt,
        string? LastLocation,
        int ProgressPercent,
        DateTime? FinishedAt,
        bool HasFile,
        string? FileName,
        string? CoverVersion,
        List<string> CollectionNames);

    private sealed record ProgressBookRow(
        Guid Id,
        DateTime? LastReadAt,
        string? LastLocation,
        int ProgressPercent,
        DateTime? FinishedAt);

    private static string NormalizeAnchorKind(string? kind)
    {
        var normalized = kind?.Trim().ToLowerInvariant();
        return normalized is not null && ValidAnchorKinds.Contains(normalized)
            ? normalized
            : "unknown";
    }

    private static DateTime MaxUtc(DateTime a, DateTime? b)
    {
        var aUtc = DateTime.SpecifyKind(a, DateTimeKind.Utc);
        if (b is null) return aUtc;
        var bUtc = DateTime.SpecifyKind(b.Value, DateTimeKind.Utc);
        return bUtc > aUtc ? bUtc : aUtc;
    }

    private static DateTime? ParseOptionalIsoUtc(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        if (DateTimeOffset.TryParse(
                value,
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
                out var dto))
        {
            return dto.UtcDateTime;
        }
        return null;
    }

    /// <summary>
    /// The version a device compares against its cursor. A note imported with
    /// the source's old CreatedAt still entered the library when AddedAt says,
    /// so that is when a paired device must receive it (issue #2001). The
    /// edit-conflict version stays <see cref="NoteModel.UpdatedAt"/> or
    /// CreatedAt: an old client's base_updated_at keeps matching until edited.
    /// </summary>
    private static DateTime NoteDeliveryVersion(NoteModel note)
    {
        var version = note.UpdatedAt ?? note.CreatedAt;
        return note.AddedAt is { } addedAt && addedAt > version ? addedAt : version;
    }

    internal static string FormatUtc(DateTime dt)
    {
        var utc = DateTime.SpecifyKind(dt, DateTimeKind.Utc);
        return utc.Ticks % TimeSpan.TicksPerSecond == 0
            ? utc.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture)
            : utc.ToString("yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'", CultureInfo.InvariantCulture);
    }
}
