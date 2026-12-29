using Microsoft.Extensions.Logging;
using Nostos.Backend.Services.Ai;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;

namespace Nostos.Product.Alignment;

/// <summary>
/// Default dense sync-map generator: splits the audiobook into overlapping
/// 300-second chunks, prioritizes the listener's current position so a
/// <c>Partial</c> sync map is published quickly, transcribes via
/// <see cref="IAlignmentTranscriber"/> with bounded concurrency and usage
/// accounting leases, and runs <see cref="SyncMapAligner"/> in pure C#.
/// </summary>
public sealed class SttSyncMapGenerator(
    ISyncAudioChunkCutter chunkCutter,
    IAlignmentTranscriber transcriber,
    IAiUsageAccountingService usage,
    ILogger<SttSyncMapGenerator> logger) : ISyncMapGenerator
{
    public const double DefaultChunkSeconds = 300;
    public const double DefaultOverlapSeconds = 5;
    public const int MaxConcurrentChunks = 3;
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

        var allChunks = BuildChunkPlan(context.TotalAudioSeconds, priorityAudioSeconds: null);
        var totalChunks = allChunks.Count;

        // Publish initial chunk count right away.
        await onProgress(new SyncMapProgressUpdate(0, totalChunks, null), ct);

        if (totalChunks == 0)
            return;

        var transcribed = new List<SyncTranscriptChunk>(totalChunks);
        var transcribedSeconds = 0d;
        var completedCount = 0;
        var scheduled = new HashSet<int>();
        using var publishGate = new SemaphoreSlim(1, 1);
        var stateGate = new object();

        var languageHint = string.IsNullOrWhiteSpace(context.AudioBook.Metadata.Language)
            ? (string.IsNullOrWhiteSpace(context.TextBook.Metadata.Language)
                ? null
                : context.TextBook.Metadata.Language.Trim())
            : context.AudioBook.Metadata.Language.Trim();

        var priority = ResolvePriorityAudioSeconds(context);

        async Task<double?> ResolveLatestPriorityAsync(CancellationToken token)
        {
            if (context.GetCurrentPriorityAudioSeconds is null)
                return priority;

            await publishGate.WaitAsync(token);
            try
            {
                var latest = await context.GetCurrentPriorityAudioSeconds(token);
                if (latest is { } value && double.IsFinite(value))
                    priority = value;
                return priority;
            }
            finally
            {
                publishGate.Release();
            }
        }

        async Task RecordCompletedAsync(
            PlannedChunk chunk,
            double clipDurationSeconds,
            SttResult transcript,
            CancellationToken token)
        {
            await publishGate.WaitAsync(token);
            try
            {
                int completed;
                SyncMapDocument? snapshot = null;

                lock (stateGate)
                {
                    transcribed.Add(new SyncTranscriptChunk(
                        ChunkStartSeconds: chunk.ExtractStart,
                        ChunkDurationSeconds: clipDurationSeconds > 0
                            ? clipDurationSeconds
                            : chunk.ExtractDuration,
                        OwnedStartSeconds: chunk.OwnedStart,
                        OwnedEndSeconds: chunk.OwnedEnd,
                        Transcript: transcript));

                    transcribedSeconds += Math.Max(0, chunk.OwnedEnd - chunk.OwnedStart);

                    completed = ++completedCount;
                    var isFinal = completed == totalChunks;

                    // Publish an early partial map right after the first priority
                    // chunk, and periodically thereafter so the reader can follow
                    // along immediately.
                    var shouldPublishSnapshot = isFinal
                        || completed == 1
                        || completed == 2
                        || (completed % PartialPublishInterval == 0);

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
                }

                await onProgress(new SyncMapProgressUpdate(completed, totalChunks, snapshot), token);
            }
            finally
            {
                publishGate.Release();
            }
        }

        async Task ProcessChunkAsync(PlannedChunk chunk, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();

            await using var clip = await chunkCutter.CutRangeAsync(
                context.AudioBook,
                chunk.ExtractStart,
                chunk.ExtractDuration,
                token);

            var transcript = await TranscribeChunkWithUsageAsync(clip, languageHint, publishGate, token);
            await RecordCompletedAsync(
                chunk,
                clip.DurationSeconds > 0 ? clip.DurationSeconds : chunk.ExtractDuration,
                transcript,
                token);
        }

        // Chunk #0 is the user's current priority chunk: run it alone and publish
        // the first partial snapshot before fanning out to other chunks.
        var first = SelectNextUnscheduled(allChunks, scheduled, priority);
        scheduled.Add(first.Index);
        await ProcessChunkAsync(first, ct);

        using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var inFlight = new List<Task>(MaxConcurrentChunks);
        try
        {
            while (scheduled.Count < totalChunks || inFlight.Count > 0)
            {
                while (inFlight.Count < MaxConcurrentChunks && scheduled.Count < totalChunks)
                {
                    linkedCts.Token.ThrowIfCancellationRequested();

                    var currentPriority = await ResolveLatestPriorityAsync(linkedCts.Token);
                    var next = SelectNextUnscheduled(allChunks, scheduled, currentPriority);
                    scheduled.Add(next.Index);
                    inFlight.Add(ProcessChunkAsync(next, linkedCts.Token));
                }

                if (inFlight.Count == 0)
                    break;

                var finished = await Task.WhenAny(inFlight);
                inFlight.Remove(finished);
                await finished;
            }
        }
        catch
        {
            linkedCts.Cancel();
            if (inFlight.Count > 0)
            {
                try
                {
                    await Task.WhenAll(inFlight);
                }
                catch
                {
                }
            }
            throw;
        }

        logger.LogInformation(
            "Generated sync map for text book {TextBookId} and audio book {AudioBookId} ({Chunks} chunks).",
            context.TextBook.Id,
            context.AudioBook.Id,
            totalChunks);
    }

    internal static double? ResolvePriorityAudioSeconds(SyncMapGenerationContext context)
    {
        if (context.PriorityAudioSeconds is { } audio &&
            double.IsFinite(audio) &&
            audio > 0)
        {
            return audio;
        }

        if (context.PrioritySpineIndex is { } spine && spine >= 0)
        {
            var estimated = EstimatePriorityAudioSeconds(
                context.TextSnapshot,
                spine,
                context.TotalAudioSeconds);
            if (estimated is not null)
                return estimated;
        }

        if (context.PriorityAudioSeconds is { } fallback &&
            double.IsFinite(fallback) &&
            fallback >= 0)
        {
            return fallback;
        }

        return null;
    }

    /// <summary>
    /// Estimates the audio timestamp for a spine target from the proportion of
    /// prose characters before that spine index in the extracted document.
    /// </summary>
    internal static double? EstimatePriorityAudioSeconds(
        AlignmentDocumentSnapshot snapshot,
        int prioritySpineIndex,
        double totalAudioSeconds)
    {
        if (!double.IsFinite(totalAudioSeconds) ||
            totalAudioSeconds <= 0 ||
            prioritySpineIndex < 0)
        {
            return null;
        }

        long totalChars = 0;
        long beforeChars = 0;

        foreach (var block in snapshot.Document.Blocks)
        {
            var text = block.Text;
            if (string.IsNullOrEmpty(text))
                continue;

            totalChars += text.Length;
            var spineIndex = ResolveBlockSpineIndex(block);
            if (spineIndex is { } index && index < prioritySpineIndex)
                beforeChars += text.Length;
        }

        if (totalChars == 0)
            return null;

        var ratio = Math.Clamp(beforeChars / (double)totalChars, 0d, 1d);
        return ratio * totalAudioSeconds;
    }

    private static int? ResolveBlockSpineIndex(BookTextArtifactBlock block)
    {
        foreach (var segment in block.SourceSegments)
        {
            switch (segment.Locator)
            {
                case EpubBookTextSourceLocator epub:
                    return epub.SpineIndex;
                case PdfBookTextSourceLocator pdf:
                    return pdf.PageIndex;
            }
        }

        return null;
    }

    internal static PlannedChunk SelectNextUnscheduled(
        IReadOnlyList<PlannedChunk> chronologicalChunks,
        IReadOnlySet<int> scheduledIndices,
        double? priorityAudioSeconds)
    {
        if (chronologicalChunks.Count == 0)
            throw new InvalidOperationException("There are no sync chunks to schedule.");

        var center = FindCenterIndex(chronologicalChunks, priorityAudioSeconds);
        foreach (var index in PriorityOrder(chronologicalChunks.Count, center))
        {
            if (!scheduledIndices.Contains(index))
                return chronologicalChunks[index];
        }

        throw new InvalidOperationException("Every sync chunk is already scheduled.");
    }

    private static int FindCenterIndex(
        IReadOnlyList<PlannedChunk> chunks,
        double? priorityAudioSeconds)
    {
        if (chunks.Count == 0)
            return -1;

        if (priorityAudioSeconds is not { } priority ||
            !double.IsFinite(priority) ||
            priority <= 0)
        {
            return 0;
        }

        var clamped = Math.Clamp(priority, 0, chunks[^1].OwnedEnd);
        for (var i = 0; i < chunks.Count; i++)
        {
            if (clamped >= chunks[i].OwnedStart && clamped < chunks[i].OwnedEnd)
                return i;
        }

        return chunks.Count - 1;
    }

    /// <summary>
    /// Forward-biased outward ordering: center, +1, +2, -1, +3, +4, -2, ...
    /// Listeners move forward in time, so prioritizing upcoming chunks keeps
    /// them synced.
    /// </summary>
    internal static IEnumerable<int> PriorityOrder(int count, int center)
    {
        if (count <= 0)
            yield break;

        center = Math.Clamp(center, 0, count - 1);
        yield return center;

        var emitted = 1;
        var ahead = center + 1;
        var behind = center - 1;
        while (emitted < count)
        {
            for (var step = 0; step < 2 && ahead < count; step++, ahead++)
            {
                yield return ahead;
                emitted++;
            }

            if (emitted < count && behind >= 0)
            {
                yield return behind;
                emitted++;
                behind--;
            }
        }
    }

    private async Task<SttResult> TranscribeChunkWithUsageAsync(
        AudioClip clip,
        string? languageHint,
        SemaphoreSlim usageGate,
        CancellationToken ct)
    {
        AiUsageLease? lease;
        await usageGate.WaitAsync(ct);
        try
        {
            lease = await usage.BeginSttAsync(ct);
        }
        finally
        {
            usageGate.Release();
        }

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
            await usageGate.WaitAsync(CancellationToken.None);
            try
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
            finally
            {
                usageGate.Release();
            }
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
