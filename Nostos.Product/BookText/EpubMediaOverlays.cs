using System.Globalization;
using System.IO.Compression;
using System.Xml;
using System.Xml.Linq;

namespace Nostos.Product.BookText;

/// <summary>
/// One resolved EPUB 3 Media Overlay (<c>.smil</c>) cue: the audio clip time
/// span and the normalized XHTML resource span it narrates.
/// </summary>
public sealed record EpubMediaOverlayCue(
    long StartMs,
    long EndMs,
    int SpineIndex,
    string ResourceHref,
    int StartOffset,
    int EndOffset);

/// <summary>
/// Parser for SMIL clock values used by EPUB 3 Media Overlays.
/// Supports full clock values (<c>hh:mm:ss.ms</c>, <c>mm:ss.ms</c>) and time
/// count values (<c>12.3s</c>, <c>1230ms</c>, <c>1.5min</c>, <c>0.5h</c>).
/// </summary>
public static class SmilClock
{
    public static bool TryParse(string? value, out long milliseconds)
    {
        milliseconds = 0;
        if (string.IsNullOrWhiteSpace(value))
            return false;

        var text = value.Trim();
        if (text.Contains(':', StringComparison.Ordinal))
        {
            var parts = text.Split(':');
            if (parts.Length is not (2 or 3))
                return false;

            double totalSeconds = 0;
            for (var i = 0; i < parts.Length; i++)
            {
                var part = parts[i];
                if (part.Length == 0)
                    return false;

                var isLast = i == parts.Length - 1;
                if (!isLast)
                {
                    if (!int.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out var whole))
                        return false;
                    if (whole < 0)
                        return false;
                    if (parts.Length == 3 && i == 1 && whole >= 60)
                        return false;
                    totalSeconds = totalSeconds * 60 + whole;
                }
                else
                {
                    if (!double.TryParse(part, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var seconds) ||
                        !double.IsFinite(seconds) ||
                        seconds < 0 ||
                        seconds >= 60)
                        return false;
                    totalSeconds = totalSeconds * 60 + seconds;
                }
            }

            return TryRoundMilliseconds(totalSeconds, out milliseconds);
        }

        var unit = text.EndsWith("ms", StringComparison.OrdinalIgnoreCase)
            ? "ms"
            : text.EndsWith("min", StringComparison.OrdinalIgnoreCase)
                ? "min"
                : text.EndsWith("s", StringComparison.OrdinalIgnoreCase)
                    ? "s"
                    : text.EndsWith("h", StringComparison.OrdinalIgnoreCase)
                        ? "h"
                        : string.Empty;

        if (unit.Length == 0)
            return false;

        var numberText = text[..^unit.Length].Trim();
        if (!double.TryParse(numberText, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var number) ||
            !double.IsFinite(number) ||
            number < 0)
            return false;

        var secondsValue = unit switch
        {
            "ms" => number / 1000d,
            "s" => number,
            "min" => number * 60d,
            "h" => number * 3600d,
            _ => double.NaN,
        };

        return TryRoundMilliseconds(secondsValue, out milliseconds);
    }

    private static bool TryRoundMilliseconds(double seconds, out long milliseconds)
    {
        milliseconds = 0;
        if (!double.IsFinite(seconds) || seconds < 0 || seconds > long.MaxValue / 1000d)
            return false;
        milliseconds = (long)Math.Round(seconds * 1000d, MidpointRounding.AwayFromZero);
        return true;
    }
}

internal sealed record EpubMediaOverlayTextSpan(int StartOffset, int EndOffset);

internal sealed record EpubSpineDocumentIndex(
    int SpineIndex,
    string ResourceHref,
    string ArchivePath,
    IReadOnlyDictionary<string, EpubMediaOverlayTextSpan> IdSpans);

/// <summary>
/// Reads EPUB 3 Media Overlay SMIL documents referenced by OPF manifest
/// <c>media-overlay</c> attributes and resolves their text fragments against
/// the extracted XHTML spine documents.
/// </summary>
internal static class EpubMediaOverlayParser
{
    private sealed record RawOverlayCue(
        string AudioSrc,
        long StartMs,
        long EndMs,
        int SpineIndex,
        string ResourceHref,
        int StartOffset,
        int EndOffset);

    public static IReadOnlyList<EpubMediaOverlayCue>? Read(
        ZipArchive archive,
        EpubPackage package,
        IReadOnlyList<EpubSpineDocumentIndex> documents)
    {
        var rawCues = new List<RawOverlayCue>();
        var anyOverlay = false;

        var documentByPath = new Dictionary<string, EpubSpineDocumentIndex>(StringComparer.OrdinalIgnoreCase);
        var documentBySpineIndex = new Dictionary<int, EpubSpineDocumentIndex>();
        foreach (var document in documents)
        {
            documentByPath[document.ArchivePath] = document;
            documentBySpineIndex[document.SpineIndex] = document;
        }

        try
        {
            foreach (var item in package.IndexedSpineItems)
            {
                if (string.IsNullOrWhiteSpace(item.MediaOverlayId))
                    continue;

                anyOverlay = true;

                if (!package.ManifestItemsById.TryGetValue(item.MediaOverlayId, out var overlayItem) ||
                    string.IsNullOrWhiteSpace(overlayItem.Href))
                    return null;

                var entry = package.FindResourceEntry(archive, overlayItem.Href);
                if (entry is null)
                    return null;

                string smilText;
                using (var reader = new StreamReader(entry.Open(), detectEncodingFromByteOrderMarks: true))
                    smilText = reader.ReadToEnd();

                var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Ignore, XmlResolver = null };
                XDocument document;
                using (var reader = XmlReader.Create(new StringReader(smilText), settings))
                    document = XDocument.Load(reader, LoadOptions.PreserveWhitespace);

                if (document.Root is null ||
                    !string.Equals(document.Root.Name.LocalName, "smil", StringComparison.OrdinalIgnoreCase))
                    return null;

                var smilDirectory = EpubContentHelper.ZipDirectory(entry.FullName);
                var pars = document.Descendants()
                    .Where(element => string.Equals(element.Name.LocalName, "par", StringComparison.OrdinalIgnoreCase))
                    .ToList();
                if (pars.Count == 0)
                    return null;

                foreach (var par in pars)
                {
                    var textElement = par.Descendants().FirstOrDefault(element =>
                        string.Equals(element.Name.LocalName, "text", StringComparison.OrdinalIgnoreCase));
                    var audioElement = par.Descendants().FirstOrDefault(element =>
                        string.Equals(element.Name.LocalName, "audio", StringComparison.OrdinalIgnoreCase));
                    if (textElement is null || audioElement is null)
                        return null;

                    var textSrc = textElement.Attribute("src")?.Value?.Trim();
                    var clipBegin = audioElement.Attribute("clipBegin")?.Value;
                    var clipEnd = audioElement.Attribute("clipEnd")?.Value;
                    if (string.IsNullOrWhiteSpace(textSrc) ||
                        string.IsNullOrWhiteSpace(clipBegin) ||
                        string.IsNullOrWhiteSpace(clipEnd))
                        return null;

                    if (!SmilClock.TryParse(clipBegin, out var beginMs) ||
                        !SmilClock.TryParse(clipEnd, out var endMs))
                        return null;
                    if (endMs <= beginMs)
                        return null;

                    var hashIndex = textSrc.IndexOf('#');
                    if (hashIndex < 0)
                        return null;

                    var textPath = hashIndex == 0 ? string.Empty : textSrc[..hashIndex];
                    var fragment = textSrc[(hashIndex + 1)..];
                    if (string.IsNullOrWhiteSpace(fragment))
                        return null;

                    string decodedFragment;
                    try
                    {
                        decodedFragment = Uri.UnescapeDataString(fragment);
                    }
                    catch
                    {
                        return null;
                    }

                    EpubSpineDocumentIndex? textDocument;
                    if (string.IsNullOrWhiteSpace(textPath))
                    {
                        if (item.IndexedIndex is not { } currentSpineIndex ||
                            !documentBySpineIndex.TryGetValue(currentSpineIndex, out textDocument))
                            continue;
                    }
                    else
                    {
                        var resolvedTextPath = EpubContentHelper.ResolvePath(smilDirectory, textPath);
                        if (!documentByPath.TryGetValue(resolvedTextPath, out textDocument))
                            continue;
                    }

                    if (!textDocument.IdSpans.TryGetValue(decodedFragment, out var span))
                        continue;

                    var audioSrc = audioElement.Attribute("src")?.Value?.Trim() ?? string.Empty;
                    var resolvedAudio = string.IsNullOrWhiteSpace(audioSrc)
                        ? string.Empty
                        : ResolveArchivePath(smilDirectory, audioSrc);

                    rawCues.Add(new RawOverlayCue(
                        resolvedAudio,
                        beginMs,
                        endMs,
                        textDocument.SpineIndex,
                        textDocument.ResourceHref,
                        span.StartOffset,
                        span.EndOffset));
                }
            }
        }
        catch (Exception exception) when (exception is XmlException or InvalidDataException or IOException or ArgumentException)
        {
            return null;
        }

        if (!anyOverlay || rawCues.Count == 0)
            return null;

        return ResolveTimeline(rawCues);
    }

    private static IReadOnlyList<EpubMediaOverlayCue>? ResolveTimeline(IReadOnlyList<RawOverlayCue> rawCues)
    {
        var cues = new List<EpubMediaOverlayCue>();
        var sourceBaseMs = new Dictionary<string, long>(StringComparer.Ordinal);
        var maxEndMs = 0L;

        foreach (var raw in rawCues)
        {
            if (!sourceBaseMs.TryGetValue(raw.AudioSrc, out var baseMs))
            {
                // A new audio file usually restarts at 0:00 for its chapter.
                // Keep it monotonic against the previous clip unless its times
                // already continue past the previous end (one shared audio file).
                baseMs = maxEndMs > 0 && raw.StartMs < maxEndMs ? maxEndMs : 0;
                sourceBaseMs[raw.AudioSrc] = baseMs;
            }

            var startMs = baseMs + raw.StartMs;
            var endMs = baseMs + raw.EndMs;
            if (endMs <= startMs)
                continue;

            if (cues.Count > 0)
            {
                var previous = cues[^1];
                if (endMs <= previous.StartMs)
                    continue;
                if (startMs < previous.EndMs)
                {
                    startMs = previous.EndMs;
                    if (endMs <= startMs)
                        continue;
                }
            }

            if (raw.EndOffset <= raw.StartOffset)
                continue;

            cues.Add(new EpubMediaOverlayCue(
                startMs,
                endMs,
                raw.SpineIndex,
                raw.ResourceHref,
                raw.StartOffset,
                raw.EndOffset));
            if (endMs > maxEndMs)
                maxEndMs = endMs;
        }

        return cues.Count > 0 ? cues : null;
    }

    private static string ResolveArchivePath(string directory, string href)
    {
        var withoutQuery = href.Split('?')[0];
        var withoutFragment = withoutQuery.Split('#')[0];
        try
        {
            withoutFragment = Uri.UnescapeDataString(withoutFragment);
        }
        catch
        {
            // Keep the literal path when percent-decoding fails.
        }
        return EpubContentHelper.ResolvePath(directory, withoutFragment);
    }
}

/// <summary>
/// Resolves element ids in an XHTML spine document to normalized resource
/// offsets matching <see cref="EpubBookTextExtractor"/>'s block offsets.
/// </summary>
internal static class EpubMediaOverlayTextMap
{
    public static IReadOnlyDictionary<string, EpubMediaOverlayTextSpan> Build(string xhtml)
    {
        var result = new Dictionary<string, EpubMediaOverlayTextSpan>(StringComparer.Ordinal);
        var xdoc = EpubContentHelper.ParseXhtml(xhtml);
        var body = EpubContentHelper.FindBody(xdoc);
        if (body is null)
            return result;

        var blocks = EpubContentHelper.EnumerateBlocks(body).ToList();
        if (blocks.Count == 0)
            return result;

        var blockByNode = new Dictionary<XElement, EpubExtractedBlock<XElement>>();
        foreach (var block in blocks)
            blockByNode[block.Node] = block;

        foreach (var element in body.DescendantsAndSelf())
        {
            var id = element.Attribute("id")?.Value
                ?? element.Attribute(XNamespace.Xml + "id")?.Value;
            if (string.IsNullOrWhiteSpace(id))
                continue;

            var containingBlocks = blocks
                .Where(block => ReferenceEquals(block.Node, element) || block.Node.Ancestors().Contains(element))
                .OrderBy(block => block.ResourceOffset)
                .ToList();

            if (containingBlocks.Count > 0)
            {
                var start = containingBlocks[0].ResourceOffset;
                var end = containingBlocks.Max(block => block.ResourceOffset + block.Text.Length);
                if (end > start)
                    result[id] = new EpubMediaOverlayTextSpan(start, end);
                continue;
            }

            var ancestorBlocks = blocks
                .Where(block => block.Node.Descendants().Contains(element))
                .OrderBy(block => block.ResourceOffset)
                .ToList();
            if (ancestorBlocks.Count == 0)
                continue;

            var inline = InlineSpan(ancestorBlocks[0], element);
            if (inline is { } span && span.EndOffset > span.StartOffset)
            {
                var blockStart = ancestorBlocks[0].ResourceOffset;
                result[id] = new EpubMediaOverlayTextSpan(
                    blockStart + span.StartOffset,
                    blockStart + span.EndOffset);
            }
        }

        return result;
    }

    private static EpubMediaOverlayTextSpan? InlineSpan(
        EpubExtractedBlock<XElement> block,
        XElement element)
    {
        var textNodes = block.Node.DescendantNodes().OfType<XText>().ToList();
        if (textNodes.Count == 0)
            return null;

        var raw = string.Concat(textNodes.Select(node => node.Value));
        if (raw.Length == 0)
            return null;

        var nodeStarts = new List<int>(textNodes.Count);
        var cursor = 0;
        foreach (var node in textNodes)
        {
            nodeStarts.Add(cursor);
            cursor += node.Value.Length;
        }

        var rawStart = int.MaxValue;
        var rawEnd = -1;
        for (var i = 0; i < textNodes.Count; i++)
        {
            var node = textNodes[i];
            if (!ReferenceEquals(node, element) && !node.Ancestors().Contains(element))
                continue;

            var start = nodeStarts[i];
            var end = start + node.Value.Length;
            if (start < rawStart) rawStart = start;
            if (end > rawEnd) rawEnd = end;
        }

        if (rawEnd <= rawStart)
            return null;

        var normalized = NormalizeWithMap(raw, rawStart, rawEnd);
        return normalized;
    }

    private static EpubMediaOverlayTextSpan? NormalizeWithMap(string raw, int rawStart, int rawEnd)
    {
        var builder = new System.Text.StringBuilder(raw.Length);
        var emittedAt = new int[raw.Length];
        Array.Fill(emittedAt, -1);
        var pendingSpace = false;

        for (var index = 0; index < raw.Length; index++)
        {
            var ch = raw[index];
            if (ch == '\r')
            {
                if (index + 1 < raw.Length && raw[index + 1] == '\n')
                    index++;
                ch = '\n';
            }

            if (ch == '\n')
            {
                while (builder.Length > 0 && builder[^1] == ' ')
                    builder.Length--;
                if (builder.Length > 0 && builder[^1] != '\n')
                {
                    emittedAt[index] = builder.Length;
                    builder.Append('\n');
                }
                pendingSpace = false;
                continue;
            }

            if (char.IsWhiteSpace(ch))
            {
                pendingSpace = true;
                continue;
            }

            if (pendingSpace && builder.Length > 0 && builder[^1] != '\n')
                builder.Append(' ');
            pendingSpace = false;
            emittedAt[index] = builder.Length;
            builder.Append(ch);
        }

        var normalizedLength = builder.Length;
        while (normalizedLength > 0 && char.IsWhiteSpace(builder[normalizedLength - 1]))
            normalizedLength--;

        var first = -1;
        var last = -1;
        for (var index = Math.Max(0, rawStart); index < Math.Min(raw.Length, rawEnd); index++)
        {
            var at = emittedAt[index];
            if (at < 0 || at >= normalizedLength)
                continue;
            if (char.IsWhiteSpace(builder[at]))
                continue;
            if (first < 0) first = at;
            last = at;
        }

        if (first < 0 || last < first)
            return null;

        return new EpubMediaOverlayTextSpan(first, last + 1);
    }
}
