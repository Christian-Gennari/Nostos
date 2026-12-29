using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Ai;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;

namespace Nostos.Product.Alignment;

/// <summary>
/// Manages dense audiobook-to-EPUB sync map lifecycle, single-flight preparation,
/// artifact serving, background processing, and fast-path lookup for one-shot
/// edition alignment.
/// </summary>
public sealed class BookSyncService(
    NostosDbContext db,
    IBookAssetStorage assets,
    IEnumerable<IBookTextExtractor> extractors,
    IAlignmentDocumentProvider documentProvider,
    IAlignmentAudioRevisionProvider audioRevisions,
    ISyncMapGenerator generator,
    IBookSyncArtifactStorage artifactStorage,
    BookSyncWorkSignal workSignal,
    ILogger<BookSyncService> logger,
    IAlignmentAudioDurationResolver? durationResolver = null) : IBookSyncService, IBookSyncMapLookup
{
    public const int MaxErrorMessageLength = 500;
    public const int MaxErrorCodeLength = 100;

    public async Task<BookSyncStatusResult> GetStatusAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        CancellationToken ct = default)
    {
        var sttAvailable = await generator.IsAvailableAsync(ct);

        var row = await db.BookSyncAlignments
            .AsNoTracking()
            .FirstOrDefaultAsync(
                s => s.TextBookId == textBook.Id && s.AudioBookId == audioBook.Id,
                ct);

        if (row is null)
        {
            // EPUB 3 Media Overlays need no STT/AI calls: build and persist the
            // Ready map on first status open so SMIL books are immediately ready.
            var localRow = await TryAutoBuildLocalMapAsync(textBook, audioBook, ct);
            if (localRow is not null)
                return ToStatusDto(localRow, stale: false, sttAvailable: true);
        }

        if (!sttAvailable)
            sttAvailable = await CanGenerateLocallyAsync(textBook, ct);

        if (row is null)
        {
            return new BookSyncStatusResult(
                Status: "NotStarted",
                Stale: false,
                SttAvailable: sttAvailable,
                CompletedChunks: 0,
                TotalChunks: 0,
                CueCount: 0,
                CoverageRatio: 0,
                ETag: null,
                ErrorCode: null,
                ErrorMessage: null,
                UpdatedAtUtc: null,
                CompletedAtUtc: null);
        }

        var (textRev, audioRev) = await ResolveCurrentRevisionsAsync(textBook, audioBook, ct);
        var stale = !IsCurrentRevision(row, textRev, audioRev, generator.GeneratorVersion);

        return ToStatusDto(row, stale, sttAvailable);
    }

    public async Task<(BookSyncStatusResult Status, bool Accepted)> PrepareAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        PrepareBookSyncRequest request,
        CancellationToken ct = default)
    {
        ValidateSyncPair(textBook, audioBook);

        var duration = await ResolveDurationSecondsAsync(audioBook, ct);
        if (duration is null || !double.IsFinite(duration.Value) || duration.Value <= 0)
        {
            throw new AlignmentException(
                "sync_duration_unknown",
                422,
                "The audiobook duration could not be determined.");
        }

        if (!await generator.IsAvailableAsync(ct) &&
            !await CanGenerateLocallyAsync(textBook, ct))
        {
            throw new AlignmentException(
                "sync_transcription_unavailable",
                503,
                "Speech-to-text is not configured for read-along sync.");
        }

        var (textRev, audioRev) = await ResolveCurrentRevisionsAsync(textBook, audioBook, ct);
        if (string.IsNullOrWhiteSpace(textRev) || string.IsNullOrWhiteSpace(audioRev))
        {
            throw new AlignmentException(
                "sync_revision_unavailable",
                422,
                "Media revision metadata could not be determined for this pair.");
        }

        var priorityAudio = request.PriorityAudioSeconds is { } pos && double.IsFinite(pos) && pos >= 0
            ? Math.Clamp(pos, 0, duration.Value)
            : (double?)null;

        var prioritySpine = request.PrioritySpineIndex is { } spine && spine >= 0
            ? spine
            : (int?)null;

        var existing = await db.BookSyncAlignments
            .FirstOrDefaultAsync(
                s => s.TextBookId == textBook.Id && s.AudioBookId == audioBook.Id,
                ct);
        if (existing is not null)
        {
            await db.Entry(existing).ReloadAsync(ct);
        }

        var now = DateTime.UtcNow;

        if (existing is not null &&
            !request.Force &&
            IsCurrentRevision(existing, textRev, audioRev, generator.GeneratorVersion))
        {
            if (existing.Status == BookSyncStatus.Ready)
            {
                return (ToStatusDto(existing, stale: false, sttAvailable: true), Accepted: false);
            }

            if (existing.Status is BookSyncStatus.Queued or BookSyncStatus.Processing or BookSyncStatus.Partial)
            {
                if (priorityAudio.HasValue || prioritySpine.HasValue)
                {
                    existing.PriorityAudioSeconds = priorityAudio;
                    existing.PrioritySpineIndex = prioritySpine;
                    existing.UpdatedAtUtc = now;
                    await db.SaveChangesAsync(ct);
                }

                if (existing.Status == BookSyncStatus.Queued)
                    workSignal.Signal();

                return (ToStatusDto(existing, stale: false, sttAvailable: true), Accepted: true);
            }
        }

        if (existing is null)
        {
            existing = new BookSyncAlignmentModel
            {
                TextBookId = textBook.Id,
                AudioBookId = audioBook.Id,
                TextRevision = textRev,
                AudioRevision = audioRev,
                GeneratorVersion = generator.GeneratorVersion,
                Status = BookSyncStatus.Queued,
                TotalChunks = 0,
                CompletedChunks = 0,
                CueCount = 0,
                CoverageRatio = 0,
                PriorityAudioSeconds = priorityAudio,
                PrioritySpineIndex = prioritySpine,
                ArtifactETag = null,
                ErrorCode = null,
                ErrorMessage = null,
                Attempts = 0,
                CreatedAtUtc = now,
                UpdatedAtUtc = now,
                CompletedAtUtc = null,
            };
            db.BookSyncAlignments.Add(existing);
        }
        else
        {
            existing.TextRevision = textRev;
            existing.AudioRevision = audioRev;
            existing.GeneratorVersion = generator.GeneratorVersion;
            existing.Status = BookSyncStatus.Queued;
            existing.TotalChunks = 0;
            existing.CompletedChunks = 0;
            existing.CueCount = 0;
            existing.CoverageRatio = 0;
            existing.PriorityAudioSeconds = priorityAudio;
            existing.PrioritySpineIndex = prioritySpine;
            existing.ArtifactETag = null;
            existing.ErrorCode = null;
            existing.ErrorMessage = null;
            existing.Attempts = 0;
            existing.UpdatedAtUtc = now;
            existing.CompletedAtUtc = null;
        }

        await db.SaveChangesAsync(ct);
        workSignal.Signal();

        return (ToStatusDto(existing, stale: false, sttAvailable: true), Accepted: true);
    }

    public async Task<BookSyncMapResult?> GetMapAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        CancellationToken ct = default)
    {
        var row = await db.BookSyncAlignments
            .AsNoTracking()
            .FirstOrDefaultAsync(
                s => s.TextBookId == textBook.Id && s.AudioBookId == audioBook.Id,
                ct);

        // A failed run keeps the part it finished: that text still follows the audio.
        if (row is null ||
            row.Status is not (BookSyncStatus.Partial or BookSyncStatus.Ready or BookSyncStatus.Failed) ||
            string.IsNullOrWhiteSpace(row.ArtifactETag))
        {
            return null;
        }

        var (textRev, audioRev) = await ResolveCurrentRevisionsAsync(textBook, audioBook, ct);
        if (!IsCurrentRevision(row, textRev, audioRev, generator.GeneratorVersion))
            return null;

        var document = await artifactStorage.ReadAsync(textBook.Id, audioBook.Id, ct);
        if (document is null)
            return null;

        if (!string.Equals(document.TextRevision, row.TextRevision, StringComparison.Ordinal) ||
            !string.Equals(document.AudioRevision, row.AudioRevision, StringComparison.Ordinal))
        {
            return null;
        }

        return new BookSyncMapResult(document with { Resume = null }, row.ArtifactETag);
    }

    public async Task DeleteAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default)
    {
        var row = await db.BookSyncAlignments
            .FirstOrDefaultAsync(
                s => s.TextBookId == textBookId && s.AudioBookId == audioBookId,
                ct);

        if (row is not null)
        {
            db.BookSyncAlignments.Remove(row);
            await db.SaveChangesAsync(ct);
        }

        await artifactStorage.DeleteAsync(textBookId, audioBookId, ct);
    }

    /// <summary>
    /// Fast-path audio-to-text lookup for <see cref="AlignmentService.LocateAsync"/>.
    /// Returns a cue without invoking STT when a ready/partial sync map covers the position.
    /// </summary>
    public async Task<SyncMapCue?> TryLocateAudioToTextAsync(
        AudioBookModel audio,
        EBookModel text,
        string audioRevision,
        string textRevision,
        double positionSeconds,
        CancellationToken ct = default)
    {
        var doc = await TryLoadMatchingMapAsync(text.Id, audio.Id, textRevision, audioRevision, ct);
        if (doc is null)
            return null;

        var ms = (long)Math.Round(positionSeconds * 1000d, MidpointRounding.AwayFromZero);
        return SyncMapAligner.LookupByAudioMs(doc, ms);
    }

    /// <summary>
    /// Fast-path text-to-audio lookup for <see cref="AlignmentService.LocateAudioAsync"/>.
    /// Returns the audio timestamp (in seconds) without invoking STT when covered.
    /// </summary>
    public async Task<double?> TryLocateTextToAudioAsync(
        EBookModel text,
        AudioBookModel audio,
        string textRevision,
        string audioRevision,
        int textGlobalOffset,
        CancellationToken ct = default)
    {
        var doc = await TryLoadMatchingMapAsync(text.Id, audio.Id, textRevision, audioRevision, ct);
        if (doc is null)
            return null;

        return SyncMapAligner.LookupByGlobalTextOffset(doc, textGlobalOffset);
    }

    private async Task<SyncMapDocument?> TryLoadMatchingMapAsync(
        Guid textBookId,
        Guid audioBookId,
        string textRevision,
        string audioRevision,
        CancellationToken ct)
    {
        if (artifactStorage is NoOpBookSyncArtifactStorage)
            return null;

        var row = await db.BookSyncAlignments
            .AsNoTracking()
            .FirstOrDefaultAsync(
                s => s.TextBookId == textBookId && s.AudioBookId == audioBookId,
                ct);

        if (row is null ||
            row.Status is not (BookSyncStatus.Partial or BookSyncStatus.Ready or BookSyncStatus.Failed) ||
            string.IsNullOrWhiteSpace(row.ArtifactETag) ||
            !string.Equals(row.TextRevision, textRevision, StringComparison.Ordinal) ||
            !string.Equals(row.AudioRevision, audioRevision, StringComparison.Ordinal))
        {
            return null;
        }

        var doc = await artifactStorage.ReadAsync(textBookId, audioBookId, ct);
        if (doc is null ||
            !string.Equals(doc.TextRevision, textRevision, StringComparison.Ordinal) ||
            !string.Equals(doc.AudioRevision, audioRevision, StringComparison.Ordinal))
        {
            return null;
        }

        return doc;
    }

    /// <summary>
    /// Claims the next queued (or stale in-progress) sync job and executes it.
    /// Called by the background <c>SyncAlignmentWorker</c>.
    /// </summary>
    public async Task<bool> ProcessNextQueuedAsync(
        TimeSpan staleAfter,
        CancellationToken ct = default)
    {
        var cutoff = DateTime.UtcNow - staleAfter;

        var candidate = await db.BookSyncAlignments
            .Where(s =>
                s.Status == BookSyncStatus.Queued ||
                ((s.Status == BookSyncStatus.Processing || s.Status == BookSyncStatus.Partial) && s.UpdatedAtUtc < cutoff))
            .OrderBy(s => s.UpdatedAtUtc)
            .FirstOrDefaultAsync(ct);

        if (candidate is null)
            return false;

        var expectedAttempt = candidate.Attempts + 1;
        var now = DateTime.UtcNow;

        var claimed = await db.BookSyncAlignments
            .Where(s =>
                s.Id == candidate.Id &&
                s.Attempts == candidate.Attempts &&
                (s.Status == BookSyncStatus.Queued ||
                 ((s.Status == BookSyncStatus.Processing || s.Status == BookSyncStatus.Partial) && s.UpdatedAtUtc < cutoff)))
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(s => s.Status, BookSyncStatus.Processing)
                    .SetProperty(s => s.Attempts, expectedAttempt)
                    .SetProperty(s => s.ErrorCode, (string?)null)
                    .SetProperty(s => s.ErrorMessage, (string?)null)
                    .SetProperty(s => s.UpdatedAtUtc, now),
                ct);

        if (claimed != 1)
            return false;

        await ExecuteClaimedJobAsync(candidate.Id, expectedAttempt, ct);
        return true;
    }

    private async Task ExecuteClaimedJobAsync(Guid jobId, int expectedAttempt, CancellationToken ct)
    {
        var job = await db.BookSyncAlignments
            .AsNoTracking()
            .FirstOrDefaultAsync(s => s.Id == jobId, ct);

        if (job is null)
            return;

        try
        {
            var textBook = await db.Books.AsNoTracking()
                .OfType<EBookModel>()
                .FirstOrDefaultAsync(b => b.Id == job.TextBookId, ct);

            var audioBook = await db.Books.AsNoTracking()
                .OfType<AudioBookModel>()
                .FirstOrDefaultAsync(b => b.Id == job.AudioBookId, ct);

            if (textBook is null || audioBook is null)
            {
                await MarkFailedAsync(jobId, expectedAttempt, "sync_book_not_found", "One of the books is no longer in the library.", ct);
                return;
            }

            ValidateSyncPair(textBook, audioBook);

            var duration = await ResolveDurationSecondsAsync(audioBook, ct);
            if (duration is null || !double.IsFinite(duration.Value) || duration.Value <= 0)
            {
                await MarkFailedAsync(jobId, expectedAttempt, "sync_duration_unknown", "The audiobook duration could not be determined.", ct);
                return;
            }

            if (!BookTextFormatResolver.TryResolve(textBook.FileDetails.FileName, out var format) ||
                format is not (BookTextSourceFormat.Epub or BookTextSourceFormat.Pdf))
            {
                await MarkFailedAsync(jobId, expectedAttempt, "sync_unsupported_format", "Live text sync is supported for EPUB and PDF editions.", ct);
                return;
            }

            var extractor = TryResolveExtractor(format);
            if (extractor is null)
            {
                await MarkFailedAsync(jobId, expectedAttempt, "sync_text_extractor_unavailable", "No text extractor is available for this edition.", ct);
                return;
            }

            var textSnapshot = await documentProvider.GetAsync(textBook.Id, assets, extractor, ct);
            var textRev = textSnapshot.Revision;
            var audioRev = await audioRevisions.GetAsync(audioBook, ct);

            if (string.IsNullOrWhiteSpace(textRev) || string.IsNullOrWhiteSpace(audioRev))
            {
                await MarkFailedAsync(jobId, expectedAttempt, "sync_revision_unavailable", "Media revisions could not be resolved.", ct);
                return;
            }

            // Continue an interrupted run of the same two files.
            var previous = await artifactStorage.ReadAsync(textBook.Id, audioBook.Id, ct);
            var resume = previous is { IsPartial: true } &&
                string.Equals(previous.TextRevision, textRev, StringComparison.Ordinal) &&
                string.Equals(previous.AudioRevision, audioRev, StringComparison.Ordinal) &&
                string.Equals(previous.GeneratorVersion, generator.GeneratorVersion, StringComparison.Ordinal)
                    ? previous.Resume
                    : null;

            var context = new SyncMapGenerationContext(
                TextBook: textBook,
                AudioBook: audioBook,
                TextSnapshot: textSnapshot,
                TextRevision: textRev,
                AudioRevision: audioRev,
                TotalAudioSeconds: duration.Value,
                PriorityAudioSeconds: job.PriorityAudioSeconds,
                PrioritySpineIndex: job.PrioritySpineIndex,
                GetCurrentPriorityAudioSeconds: async token =>
                {
                    var latest = await db.BookSyncAlignments
                        .AsNoTracking()
                        .Where(s => s.Id == jobId && s.Attempts == expectedAttempt)
                        .Select(s => new { s.PriorityAudioSeconds, s.PrioritySpineIndex })
                        .FirstOrDefaultAsync(token);

                    if (latest is null)
                        return null;

                    if (latest.PriorityAudioSeconds is { } audio &&
                        double.IsFinite(audio) &&
                        audio > 0)
                    {
                        return audio;
                    }

                    if (latest.PrioritySpineIndex is { } spine && spine >= 0)
                    {
                        var estimated = SttSyncMapGenerator.EstimatePriorityAudioSeconds(
                            textSnapshot,
                            spine,
                            duration.Value);
                        if (estimated is not null)
                            return estimated;
                    }

                    if (latest.PriorityAudioSeconds is { } fallback &&
                        double.IsFinite(fallback) &&
                        fallback >= 0)
                    {
                        return fallback;
                    }

                    return null;
                },
                Resume: resume);

            await generator.GenerateAsync(
                context,
                async (update, token) =>
                {
                    await PersistProgressAsync(jobId, expectedAttempt, textBook.Id, audioBook.Id, textRev, audioRev, update, token);
                },
                ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Host shutdown or explicit cancellation: leave row recoverable on next restart.
            throw;
        }
        catch (Exception ex)
        {
            var (code, message) = MapFailure(ex);
            logger.LogWarning(
                "Sync map generation failed for pair ({TextBookId}, {AudioBookId}) with {ErrorCode} ({ExceptionType}).",
                job.TextBookId,
                job.AudioBookId,
                code,
                ex.GetType().Name);
            await MarkFailedAsync(jobId, expectedAttempt, code, message, CancellationToken.None);
        }
    }

    private async Task PersistProgressAsync(
        Guid jobId,
        int expectedAttempt,
        Guid textBookId,
        Guid audioBookId,
        string textRev,
        string audioRev,
        SyncMapProgressUpdate update,
        CancellationToken ct)
    {
        string? etag = null;
        int? cueCount = null;
        double? coverage = null;
        BookSyncStatus nextStatus = BookSyncStatus.Processing;
        DateTime? completedAt = null;

        if (update.Snapshot is { } snapshot)
        {
            etag = await artifactStorage.WriteAsync(textBookId, audioBookId, snapshot, ct);
            cueCount = snapshot.Cues.Count;
            coverage = snapshot.CoverageRatio;
            nextStatus = snapshot.IsPartial ? BookSyncStatus.Partial : BookSyncStatus.Ready;
            if (!snapshot.IsPartial)
                completedAt = DateTime.UtcNow;
        }

        // Progress without a new map must not hide the partial map already
        // published: readers only load a map while the row is Partial or Ready.
        var hasSnapshot = update.Snapshot is not null;
        var now = DateTime.UtcNow;
        var updated = await db.BookSyncAlignments
            .Where(s => s.Id == jobId && s.Attempts == expectedAttempt)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(s => s.TextRevision, textRev)
                    .SetProperty(s => s.AudioRevision, audioRev)
                    .SetProperty(s => s.GeneratorVersion, generator.GeneratorVersion)
                    .SetProperty(s => s.TotalChunks, update.TotalChunks)
                    .SetProperty(s => s.CompletedChunks, update.CompletedChunks)
                    .SetProperty(
                        s => s.Status,
                        s => !hasSnapshot && s.Status == BookSyncStatus.Partial
                            ? BookSyncStatus.Partial
                            : nextStatus)
                    .SetProperty(s => s.CueCount, s => cueCount ?? s.CueCount)
                    .SetProperty(s => s.CoverageRatio, s => coverage ?? s.CoverageRatio)
                    .SetProperty(s => s.ArtifactETag, s => etag ?? s.ArtifactETag)
                    .SetProperty(s => s.UpdatedAtUtc, now)
                    .SetProperty(s => s.CompletedAtUtc, s => completedAt ?? s.CompletedAtUtc),
                ct);

        if (updated == 0)
        {
            // Row was deleted or superseded by a newer Force request; stop working.
            // The artifact was written before the guarded update, so when the
            // pair's row is gone (a book or the map was deleted mid-run) nothing
            // would ever find or delete it again. A superseded run keeps the
            // file: the pair's newer run writes to the same path.
            if (etag is not null)
                await DeleteOrphanedArtifactAsync(textBookId, audioBookId);
            throw new OperationCanceledException("Sync job was superseded or deleted.");
        }
    }

    private async Task DeleteOrphanedArtifactAsync(Guid textBookId, Guid audioBookId)
    {
        var rowExists = await db.BookSyncAlignments
            .AsNoTracking()
            .AnyAsync(
                s => s.TextBookId == textBookId && s.AudioBookId == audioBookId,
                CancellationToken.None);
        if (!rowExists)
            await artifactStorage.DeleteAsync(textBookId, audioBookId, CancellationToken.None);
    }

    private async Task MarkFailedAsync(
        Guid jobId,
        int expectedAttempt,
        string code,
        string message,
        CancellationToken ct)
    {
        var safeCode = code.Length <= MaxErrorCodeLength ? code : code[..MaxErrorCodeLength];
        var safeMessage = message.Length <= MaxErrorMessageLength ? message : message[..MaxErrorMessageLength];

        await db.BookSyncAlignments
            .Where(s => s.Id == jobId && s.Attempts == expectedAttempt)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(s => s.Status, BookSyncStatus.Failed)
                    .SetProperty(s => s.ErrorCode, safeCode)
                    .SetProperty(s => s.ErrorMessage, safeMessage)
                    .SetProperty(s => s.UpdatedAtUtc, DateTime.UtcNow),
                ct);
    }

    private async Task<(string? TextRevision, string? AudioRevision)> ResolveCurrentRevisionsAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        CancellationToken ct)
    {
        var textInfo = await assets.GetBookFileInfoAsync(textBook.Id, ct);
        var textRev = AlignmentRevisions.Text(textBook.Id, textInfo);
        var audioRev = await audioRevisions.GetAsync(audioBook, ct);
        return (textRev, audioRev);
    }

    private static bool IsCurrentRevision(
        BookSyncAlignmentModel row,
        string? textRev,
        string? audioRev,
        string generatorVersion) =>
        !string.IsNullOrWhiteSpace(textRev) &&
        !string.IsNullOrWhiteSpace(audioRev) &&
        string.Equals(row.TextRevision, textRev, StringComparison.Ordinal) &&
        string.Equals(row.AudioRevision, audioRev, StringComparison.Ordinal) &&
        string.Equals(row.GeneratorVersion, generatorVersion, StringComparison.Ordinal);

    private static void ValidateSyncPair(EBookModel textBook, AudioBookModel audioBook)
    {
        if (!audioBook.FileDetails.HasFile)
        {
            throw new AlignmentException(
                "alignment_source_media_missing",
                422,
                "The audiobook has no stored audio.");
        }

        if (!textBook.FileDetails.HasFile)
        {
            throw new AlignmentException(
                "alignment_target_not_epub",
                422,
                "The ebook has no stored media.");
        }

        if (!BookTextFormatResolver.TryResolve(textBook.FileDetails.FileName, out var format) ||
            format is not (BookTextSourceFormat.Epub or BookTextSourceFormat.Pdf))
        {
            throw new AlignmentException(
                "sync_unsupported_format",
                422,
                "Live text sync is supported for EPUB and PDF editions.");
        }

        if (audioBook.WorkId == Guid.Empty || audioBook.WorkId != textBook.WorkId)
        {
            throw new AlignmentException(
                "alignment_work_mismatch",
                422,
                "The two editions do not belong to the same work.");
        }
    }

    private IBookTextExtractor? TryResolveExtractor(BookTextSourceFormat format) =>
        extractors.FirstOrDefault(extractor => extractor.Format == format);

    private async Task<BookSyncAlignmentModel?> TryAutoBuildLocalMapAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        CancellationToken ct)
    {
        if (!textBook.FileDetails.HasFile ||
            !BookTextFormatResolver.TryResolve(textBook.FileDetails.FileName, out var format) ||
            format != BookTextSourceFormat.Epub)
        {
            return null;
        }

        var extractor = TryResolveExtractor(format);
        if (extractor is null)
            return null;

        try
        {
            var snapshot = await documentProvider.GetAsync(textBook.Id, assets, extractor, ct);
            if (!await generator.CanGenerateLocallyAsync(snapshot, ct))
                return null;

            var duration = await ResolveDurationSecondsAsync(audioBook, ct);
            if (duration is null || !double.IsFinite(duration.Value) || duration.Value <= 0)
                return null;

            var (textRev, audioRev) = await ResolveCurrentRevisionsAsync(textBook, audioBook, ct);
            if (string.IsNullOrWhiteSpace(textRev) || string.IsNullOrWhiteSpace(audioRev))
                return null;

            if (!SmilSyncMapBuilder.TryBuild(
                    textBook.Id,
                    audioBook.Id,
                    textRev,
                    audioRev,
                    duration.Value,
                    snapshot,
                    generator.GeneratorVersion,
                    out var document) ||
                document is null)
            {
                return null;
            }

            var etag = await artifactStorage.WriteAsync(textBook.Id, audioBook.Id, document, ct);
            var now = DateTime.UtcNow;
            var row = new BookSyncAlignmentModel
            {
                TextBookId = textBook.Id,
                AudioBookId = audioBook.Id,
                TextRevision = textRev,
                AudioRevision = audioRev,
                GeneratorVersion = generator.GeneratorVersion,
                Status = BookSyncStatus.Ready,
                TotalChunks = 1,
                CompletedChunks = 1,
                CueCount = document.Cues.Count,
                CoverageRatio = document.CoverageRatio,
                ArtifactETag = etag,
                CreatedAtUtc = now,
                UpdatedAtUtc = now,
                CompletedAtUtc = now,
            };

            db.BookSyncAlignments.Add(row);
            try
            {
                await db.SaveChangesAsync(ct);
                return row;
            }
            catch (DbUpdateException)
            {
                db.Entry(row).State = EntityState.Detached;
                var raced = await db.BookSyncAlignments
                    .AsNoTracking()
                    .FirstOrDefaultAsync(
                        s => s.TextBookId == textBook.Id && s.AudioBookId == audioBook.Id,
                        ct);
                if (raced is not null)
                    return raced;
                throw;
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            logger.LogDebug(
                "Local sync map auto-build skipped for text book {TextBookId}; exception type {ExceptionType}.",
                textBook.Id,
                ex.GetType().Name);
            return null;
        }
    }

    private async Task<bool> CanGenerateLocallyAsync(
        EBookModel textBook,
        CancellationToken ct)
    {
        if (!textBook.FileDetails.HasFile ||
            !BookTextFormatResolver.TryResolve(textBook.FileDetails.FileName, out var format) ||
            format != BookTextSourceFormat.Epub)
        {
            return false;
        }

        var extractor = TryResolveExtractor(format);
        if (extractor is null)
            return false;

        try
        {
            var snapshot = await documentProvider.GetAsync(textBook.Id, assets, extractor, ct);
            return await generator.CanGenerateLocallyAsync(snapshot, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return false;
        }
    }

    private async Task<double?> ResolveDurationSecondsAsync(
        AudioBookModel audioBook,
        CancellationToken ct)
    {
        var stored = AlignmentAudioDuration.GetSeconds(audioBook);
        if (stored is { } s && double.IsFinite(s) && s > 0)
            return s;

        if (durationResolver is null)
            return null;

        var probed = await durationResolver.ResolveSecondsAsync(audioBook, ct);
        if (probed is not { } resolved || !double.IsFinite(resolved) || resolved <= 0)
            return null;

        // Backfill single-file duration so SyncAudioChunkCutter, AlignmentService,
        // and future sync sessions do not need to re-probe stored media.
        if (string.IsNullOrWhiteSpace(audioBook.FileDetails.TracksJson) &&
            AlignmentAudioDuration.ParseSeconds(audioBook.Duration) is null)
        {
            var formatted = AlignmentAudioDuration.FormatSeconds(resolved);
            audioBook.Duration = formatted;
            try
            {
                await db.Books
                    .OfType<AudioBookModel>()
                    .Where(b => b.Id == audioBook.Id)
                    .ExecuteUpdateAsync(
                        setters => setters.SetProperty(b => b.Duration, formatted),
                        ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogDebug(
                    "Could not backfill probed duration for audio book {AudioBookId}; exception type {ExceptionType}.",
                    audioBook.Id,
                    ex.GetType().Name);
            }
        }

        return resolved;
    }

    private static (string Code, string Message) MapFailure(Exception ex) =>
        ex switch
        {
            AlignmentException a => (a.Code, a.Message),
            AudioClipException c => (c.Code, c.Message),
            AiUsageException u => (u.Code, u.Message),
            SttException s => (s.Code, s.Message),
            _ => ("sync_internal_error", "Sync map generation failed unexpectedly."),
        };

    private static BookSyncStatusResult ToStatusDto(
        BookSyncAlignmentModel row,
        bool stale,
        bool sttAvailable) =>
        new(
            Status: row.Status.ToString(),
            Stale: stale,
            SttAvailable: sttAvailable,
            CompletedChunks: row.CompletedChunks,
            TotalChunks: row.TotalChunks,
            CueCount: row.CueCount,
            CoverageRatio: row.CoverageRatio,
            ETag: row.ArtifactETag,
            ErrorCode: row.ErrorCode,
            ErrorMessage: row.ErrorMessage,
            UpdatedAtUtc: row.UpdatedAtUtc,
            CompletedAtUtc: row.CompletedAtUtc);
}
