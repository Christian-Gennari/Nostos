using Microsoft.Extensions.Logging;
using Nostos.Backend.Services.Ai;
using Nostos.Product.Services.Ai;

namespace Nostos.Product.Alignment;

/// <summary>
/// Default dense sync-map generator: splits the audiobook into overlapping
/// 120-second chunks, prioritizes the listener's current position so a
/// <c>Partial</c> sync map is published quickly, transcribes via
/// <see cref="IAlignmentTranscriber"/> with usage accounting leases, and runs
/// <see cref="SyncMapAligner"/> in pure C#.
/// </summary>
public sealed class SttSyncMapGenerator(
    ISyncAudioChunkCutter chunkCutter,
    IAlignmentTranscriber transcriber,
    IAiUsageAccountingService usage,
    ILogger<SttSyncMapGenerator> logger) : ISyncMapGenerator
{
    public const double DefaultChunkSeconds = 120;
    public const double DefaultOverlapSeconds = 5;
    private const int PartialPublishInterval = 4;

    public string GeneratorVersion => SyncMapSchema.CurrentGeneratorVersion;

    public Task<bool> IsAvailableAsync(CancellationToken ct = default) =>
        transcriber.IsAvailableAsync(ct);

    public Task<bool> CanGenerateLocallyAsync(
        AlignmentDocumentSnapshot snapshot,
        CancellationToken ct = default) =>
        Task.FromResult(SmilSyncMapBuilder.CanBuild(snapshot));

    public async Task GenerateAsync(
        SyncMapGenerationContext context,
        Func<SyncMapProgressUpdate, CancellationToken, Task> onProgress,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(onProgress);

        // EPUB 3 Media Overlays already carry exact text/audio timings:
        // publish the complete map locally without any STT/AI call.
        if (context.TextSnapshot.EffectiveMediaOverlays is { Count: > 0 })
        {
            try
            {
                if (SmilSyncMapBuilder.TryBuild(
                        context.TextBook.Id,
                        context.AudioBook.Id,
                        context.TextRevision,
                        context.AudioRevision,
                        context.TotalAudioSeconds,
                        context.TextSnapshot,
                        GeneratorVersion,
                        out var mediaOverlayMap) &&
                    mediaOverlayMap is not null)
                {
                    await onProgress(new SyncMapProgressUpdate(1, 1, mediaOverlayMap), ct);
                    logger.LogInformation(
                        "Generated local EPUB 3 Media Overlay sync map for text book {TextBookId} and audio book {AudioBookId} ({CueCount} cues).",
                        context.TextBook.Id,
                        context.AudioBook.Id,
                        mediaOverlayMap.Cues.Count);
                    return;
                }
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                logger.LogDebug(
                    "EPUB 3 Media Overlay sync map was malformed; falling back to STT alignment ({ExceptionType}).",
                    exception.GetType().Name);
            }
        }

        var sentences = SyncSentenceSegmenter.Segment(
            context.TextSnapshot.Document,
            context.TextSnapshot.ReadingAids);

        if (sentences.Count == 0)
        {
            throw new AlignmentException(
                "sync_text_empty",
                422,
                "The book has no alignable sentences.");
        }

        var plan = BuildChunkPlan(context.TotalAudioSeconds, context.PriorityAudioSeconds);
        var totalChunks = plan.Count;

        // Publish initial chunk count right away.
        await onProgress(new SyncMapProgressUpdate(0, totalChunks, null), ct);

        var transcribed = new List<SyncTranscriptChunk>(totalChunks);
        double transcribedSeconds = 0;

        var languageHint = string.IsNullOrWhiteSpace(context.AudioBook.Metadata.Language)
            ? (string.IsNullOrWhiteSpace(context.TextBook.Metadata.Language)
                ? null
                : context.TextBook.Metadata.Language.Trim())
            : context.AudioBook.Metadata.Language.Trim();

        for (var idx = 0; idx < totalChunks; idx++)
        {
            ct.ThrowIfCancellationRequested();

            var chunk = plan[idx];
            await using var clip = await chunkCutter.CutRangeAsync(
                context.AudioBook,
                chunk.ExtractStart,
                chunk.ExtractDuration,
                ct);

            var transcript = await TranscribeChunkWithUsageAsync(clip, languageHint, ct);

            transcribed.Add(new SyncTranscriptChunk(
                ChunkStartSeconds: chunk.ExtractStart,
                ChunkDurationSeconds: clip.DurationSeconds > 0 ? clip.DurationSeconds : chunk.ExtractDuration,
                OwnedStartSeconds: chunk.OwnedStart,
                OwnedEndSeconds: chunk.OwnedEnd,
                Transcript: transcript));

            transcribedSeconds += Math.Max(0, chunk.OwnedEnd - chunk.OwnedStart);

            var completed = idx + 1;
            var isFinal = completed == totalChunks;

            // Publish an early partial map right after the first priority chunk(s),
            // and periodically thereafter so the reader can follow along immediately.
            var shouldPublishSnapshot = isFinal
                || completed == 1
                || completed == 2
                || (completed % PartialPublishInterval == 0);

            SyncMapDocument? snapshot = null;
            if (shouldPublishSnapshot)
            {
                var tokens = SyncMapAligner.ExtractTimedTokens(transcribed);
                snapshot = SyncMapAligner.Align(
                    textBookId: context.TextBook.Id,
                    audioBookId: context.AudioBook.Id,
                    textRevision: context.TextRevision,
                    audioRevision: context.AudioRevision,
                    generatorVersion: GeneratorVersion,
                    totalAudioSeconds: context.TotalAudioSeconds,
                    isPartial: !isFinal,
                    sentences: sentences,
                    transcriptTokens: tokens,
                    transcribedAudioSeconds: isFinal ? context.TotalAudioSeconds : transcribedSeconds);
            }

            await onProgress(new SyncMapProgressUpdate(completed, totalChunks, snapshot), ct);
        }

        logger.LogInformation(
            "Generated sync map for text book {TextBookId} and audio book {AudioBookId} ({Chunks} chunks).",
            context.TextBook.Id,
            context.AudioBook.Id,
            totalChunks);
    }

    private async Task<SttResult> TranscribeChunkWithUsageAsync(
        AudioClip clip,
        string? languageHint,
        CancellationToken ct)
    {
        var lease = await usage.BeginSttAsync(ct);
        SttResult? result = null;
        var resultCategory = "ProviderError";

        try
        {
            ct.ThrowIfCancellationRequested();
            result = await transcriber.TranscribeWithTimestampsAsync(
                clip.Audio,
                "sync-chunk.wav",
                "audio/wav",
                languageHint,
                ct);
            resultCategory = "Completed";
            return result;
        }
        catch (OperationCanceledException)
        {
            resultCategory = "Cancelled";
            throw;
        }
        finally
        {
            await usage.CompleteSttAsync(
                lease,
                new TranscriptionUsage(
                    1,
                    resultCategory == "Completed"
                        ? (result?.DurationSeconds ?? clip.DurationSeconds)
                        : null,
                    resultCategory),
                CancellationToken.None);
        }
    }

    internal readonly record struct PlannedChunk(
        int Index,
        double OwnedStart,
        double OwnedEnd,
        double ExtractStart,
        double ExtractDuration);

    /// <summary>
    /// Builds overlapping extraction windows covering <c>[0, totalDurationSeconds)</c>,
    /// ordered forward-biased from <paramref name="priorityAudioSeconds"/> when given.
    /// </summary>
    internal static IReadOnlyList<PlannedChunk> BuildChunkPlan(
        double totalDurationSeconds,
        double? priorityAudioSeconds,
        double chunkSeconds = DefaultChunkSeconds,
        double overlapSeconds = DefaultOverlapSeconds)
    {
        if (!double.IsFinite(totalDurationSeconds) || totalDurationSeconds <= 0)
            return [];

        var chunks = new List<PlannedChunk>();
        var cursor = 0d;
        var index = 0;

        while (cursor < totalDurationSeconds - 0.05)
        {
            var ownedStart = cursor;
            var ownedEnd = Math.Min(totalDurationSeconds, cursor + chunkSeconds);
            var extractStart = Math.Max(0, ownedStart - overlapSeconds);
            var extractEnd = Math.Min(totalDurationSeconds, ownedEnd + overlapSeconds);
            var extractDuration = Math.Max(0.1, extractEnd - extractStart);

            chunks.Add(new PlannedChunk(
                Index: index++,
                OwnedStart: ownedStart,
                OwnedEnd: ownedEnd,
                ExtractStart: extractStart,
                ExtractDuration: extractDuration));

            cursor = ownedEnd;
        }

        if (chunks.Count <= 1 ||
            priorityAudioSeconds is not { } priority ||
            !double.IsFinite(priority) ||
            priority <= 0)
        {
            return chunks;
        }

        var clamped = Math.Clamp(priority, 0, totalDurationSeconds);
        var center = chunks.FindIndex(c => clamped >= c.OwnedStart && clamped < c.OwnedEnd);
        if (center < 0)
            center = chunks.Count - 1;

        // Forward-biased outward ordering: center, center+1, center+2, center-1, center+3, ...
        // Listeners move forward in time, so prioritizing upcoming minutes keeps them synced.
        var ordered = new List<PlannedChunk>(chunks.Count) { chunks[center] };
        var added = new HashSet<int> { center };

        var ahead = center + 1;
        var behind = center - 1;
        while (ordered.Count < chunks.Count)
        {
            for (var step = 0; step < 2 && ahead < chunks.Count; step++, ahead++)
            {
                if (added.Add(ahead))
                    ordered.Add(chunks[ahead]);
            }

            if (behind >= 0)
            {
                if (added.Add(behind))
                    ordered.Add(chunks[behind]);
                behind--;
            }
        }

        return ordered;
    }
}
