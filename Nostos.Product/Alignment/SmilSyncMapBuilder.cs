using Nostos.Product.BookText;

namespace Nostos.Product.Alignment;

/// <summary>
/// Zero-STT fast path that turns resolved EPUB 3 Media Overlay cues directly
/// into a dense <see cref="SyncMapDocument"/>.
/// </summary>
public static class SmilSyncMapBuilder
{
    public const double MediaOverlayConfidence = 0.99;
    private const long MinReportedGapMs = 3_000;

    private sealed record TextBlock(
        int SpineIndex,
        string ResourceHref,
        int ResourceStart,
        int ResourceEnd,
        int GlobalStart,
        int Length);

    public static bool CanBuild(AlignmentDocumentSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        return TryBuildCues(snapshot.Document, snapshot.EffectiveMediaOverlays, out _) > 0;
    }

    public static bool TryBuild(
        SyncMapGenerationContext context,
        out SyncMapDocument? document)
    {
        ArgumentNullException.ThrowIfNull(context);
        return TryBuild(
            context.TextBook.Id,
            context.AudioBook.Id,
            context.TextRevision,
            context.AudioRevision,
            context.TotalAudioSeconds,
            context.TextSnapshot,
            SyncMapSchema.CurrentGeneratorVersion,
            out document);
    }

    public static bool TryBuild(
        Guid textBookId,
        Guid audioBookId,
        string textRevision,
        string audioRevision,
        double totalAudioSeconds,
        AlignmentDocumentSnapshot snapshot,
        string generatorVersion,
        out SyncMapDocument? document)
    {
        document = null;
        var cues = TryBuildCues(snapshot.Document, snapshot.EffectiveMediaOverlays, out var mapped);
        if (cues == 0 || mapped is null || mapped.Count == 0)
            return false;

        var totalAudioMs = Math.Max(0L, ToMs(totalAudioSeconds));
        var coveredMs = 0L;
        foreach (var cue in mapped)
            coveredMs += Math.Max(0L, cue.EndMs - cue.StartMs);

        var coverage = totalAudioMs > 0
            ? Math.Clamp(coveredMs / (double)totalAudioMs, 0d, 1d)
            : 0d;

        document = new SyncMapDocument(
            Version: SyncMapSchema.CurrentVersion,
            TextBookId: textBookId,
            AudioBookId: audioBookId,
            TextRevision: textRevision,
            AudioRevision: audioRevision,
            GeneratorVersion: generatorVersion,
            IsPartial: false,
            TotalAudioSeconds: totalAudioSeconds,
            CoverageRatio: Math.Round(coverage, 4),
            Cues: mapped,
            Gaps: ComputeGaps(mapped, totalAudioMs));
        return true;
    }

    private static int TryBuildCues(
        BookTextExtractedDocument document,
        IReadOnlyList<EpubMediaOverlayCue>? overlays,
        out List<SyncMapCue>? cues)
    {
        cues = null;
        if (overlays is not { Count: > 0 } || document.Blocks.Count == 0)
            return 0;

        var blocks = IndexBlocks(document);
        if (blocks.Count == 0)
            return 0;

        var result = new List<SyncMapCue>(overlays.Count);
        foreach (var overlay in overlays)
        {
            if (overlay.EndMs <= overlay.StartMs || overlay.EndOffset <= overlay.StartOffset)
                continue;

            var start = FindBlockAtOffset(blocks, overlay, overlay.StartOffset, isEnd: false);
            var end = FindBlockAtOffset(blocks, overlay, overlay.EndOffset, isEnd: true);
            if (start is null || end is null)
                continue;

            var globalStart = checked(start.Value.Block.GlobalStart + start.Value.LocalOffset);
            var globalEnd = checked(end.Value.Block.GlobalStart + end.Value.LocalOffset);
            if (globalEnd <= globalStart)
                continue;

            var startMs = overlay.StartMs;
            var endMs = overlay.EndMs;
            if (result.Count > 0)
            {
                var previous = result[^1];
                if (endMs <= previous.StartMs)
                    continue;
                if (startMs < previous.EndMs)
                {
                    startMs = previous.EndMs;
                    if (endMs <= startMs)
                        continue;
                }
            }

            result.Add(new SyncMapCue(
                StartMs: startMs,
                EndMs: endMs,
                SpineIndex: overlay.SpineIndex,
                ResourceHref: overlay.ResourceHref,
                StartOffset: overlay.StartOffset,
                EndOffset: overlay.EndOffset,
                GlobalStartOffset: globalStart,
                GlobalEndOffset: globalEnd,
                Confidence: MediaOverlayConfidence));
        }

        if (result.Count == 0)
            return 0;

        cues = result;
        return result.Count;
    }

    private static List<TextBlock> IndexBlocks(BookTextExtractedDocument document)
    {
        var blocks = new List<TextBlock>();
        var globalOffset = 0;
        foreach (var block in document.Blocks)
        {
            var locator = block.SourceSegments
                .Select(segment => segment.Locator)
                .OfType<EpubBookTextSourceLocator>()
                .FirstOrDefault();
            var text = block.Text ?? string.Empty;
            if (locator is not null && text.Length > 0)
            {
                var resourceStart = locator.StartTextOffset ?? 0;
                blocks.Add(new TextBlock(
                    locator.SpineIndex,
                    locator.ResourceHref,
                    resourceStart,
                    checked(resourceStart + text.Length),
                    globalOffset,
                    text.Length));
            }

            globalOffset = checked(globalOffset + text.Length + 1);
        }
        return blocks;
    }

    private static (TextBlock Block, int LocalOffset)? FindBlockAtOffset(
        IReadOnlyList<TextBlock> blocks,
        EpubMediaOverlayCue overlay,
        int offset,
        bool isEnd)
    {
        TextBlock? fallback = null;
        var fallbackDistance = int.MaxValue;

        foreach (var block in blocks)
        {
            if (block.SpineIndex != overlay.SpineIndex)
                continue;
            if (!string.Equals(block.ResourceHref, overlay.ResourceHref, StringComparison.OrdinalIgnoreCase))
                continue;

            if (offset >= block.ResourceStart && offset <= block.ResourceEnd)
            {
                if (!isEnd && offset == block.ResourceEnd &&
                    blocks.Any(other => other.SpineIndex == block.SpineIndex &&
                        string.Equals(other.ResourceHref, block.ResourceHref, StringComparison.OrdinalIgnoreCase) &&
                        other.ResourceStart == block.ResourceEnd + 1))
                {
                    continue;
                }

                var local = Math.Clamp(offset - block.ResourceStart, 0, block.Length);
                return (block, local);
            }

            var distance = offset < block.ResourceStart
                ? block.ResourceStart - offset
                : offset - block.ResourceEnd;
            if (distance < fallbackDistance)
            {
                fallbackDistance = distance;
                fallback = block;
            }
        }

        if (fallback is { } nearest && fallbackDistance <= 1)
        {
            var local = Math.Clamp(offset - nearest.ResourceStart, 0, nearest.Length);
            return (nearest, local);
        }

        return null;
    }

    private static List<SyncMapGap> ComputeGaps(
        IReadOnlyList<SyncMapCue> cues,
        long totalAudioMs)
    {
        var gaps = new List<SyncMapGap>();
        if (cues.Count == 0)
            return gaps;

        if (cues[0].StartMs >= MinReportedGapMs)
            gaps.Add(new SyncMapGap(0, cues[0].StartMs, "unaligned"));

        for (var i = 1; i < cues.Count; i++)
        {
            var gapStart = cues[i - 1].EndMs;
            var gapEnd = cues[i].StartMs;
            if (gapEnd - gapStart >= MinReportedGapMs)
                gaps.Add(new SyncMapGap(gapStart, gapEnd, "unaligned"));
        }

        if (totalAudioMs - cues[^1].EndMs >= MinReportedGapMs)
            gaps.Add(new SyncMapGap(cues[^1].EndMs, totalAudioMs, "unaligned"));

        return gaps;
    }

    private static long ToMs(double seconds) =>
        (long)Math.Round(Math.Max(0d, seconds) * 1000d, MidpointRounding.AwayFromZero);
}
