using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Xml.Linq;

namespace Nostos.Product.BookText;

/// <summary>
/// Reads and writes epub.js CFIs against an EPUB's own XHTML documents. It
/// verifies that a stored CFI still resolves and points at the stored words,
/// and can write a new range or point CFI when the words moved to one new
/// place (issue #1887). It uses the same DOM-to-CFI path rules as
/// <see cref="EpubCfiWriter"/> so the two writers agree step for step.
/// </summary>
internal sealed class EpubAnchorResolver
{
    private readonly ZipArchive _archive;
    private readonly EpubPackage _package;
    private readonly IReadOnlyList<EpubSpineItem> _spineItems;
    private readonly Dictionary<int, EpubDocumentLayout?> _layouts = [];
    private (string Text, List<(EpubDocumentLayout Layout, int Start)> Documents)? _wholeBook;

    public EpubAnchorResolver(ZipArchive archive)
    {
        _archive = archive;
        _package = EpubPackage.Read(archive);
        if (_package.SpineNodeIndex is null)
            throw new BookTextUnsupportedException(
                "book_text_epub_spine_missing",
                "The EPUB package has no spine.");
        _spineItems = _package.RawSpineItems;
    }

    /// <summary>
    /// The text between a range CFI's two ends, or a point CFI's pointed-to
    /// text onwards, with whitespace kept; null when the CFI does not resolve.
    /// </summary>
    public bool TryResolveRangeText(string cfi, out string text)
    {
        text = string.Empty;
        if (!TryParse(cfi, out var parsed))
            return false;

        if (parsed.Start is not null && parsed.End is not null)
        {
            if (!TryResolveSegment(parsed.Base, parsed.Path, parsed.Start, out var start)
                || !TryResolveSegment(parsed.Base, parsed.Path, parsed.End, out var end))
            {
                return false;
            }

            if (start.Layout.RawIndex != end.Layout.RawIndex)
                return false;

            var from = start.Layout.VisiblePositionAtRaw(start.RawPosition);
            var to = end.Layout.VisiblePositionAtRaw(end.RawPosition);
            if (to < from)
                return false;

            text = start.Layout.VisibleText[from..to];
            return true;
        }

        if (!TryResolveSegment(parsed.Base, parsed.Path, relative: null, out var point))
            return false;
        var visibleFrom = point.Layout.VisiblePositionAtRaw(point.RawPosition);
        text = point.Layout.VisibleText[visibleFrom..];
        return true;
    }

    /// <summary>The visible text between two point CFIs (a passage's two ends).</summary>
    public bool TryResolveSpanText(string startCfi, string endCfi, out string text)
    {
        text = string.Empty;
        if (!TryParse(startCfi, out var startParsed) || !TryParse(endCfi, out var endParsed))
            return false;
        if (!TryResolveSegment(startParsed.Base, startParsed.Path, startParsed.Start, out var start)
            || !TryResolveSegment(endParsed.Base, endParsed.Path, endParsed.Start, out var end))
        {
            return false;
        }

        if (start.Layout.RawIndex > end.Layout.RawIndex)
            return false;

        var builder = new StringBuilder();
        if (start.Layout.RawIndex == end.Layout.RawIndex)
        {
            var from = start.Layout.VisiblePositionAtRaw(start.RawPosition);
            var to = end.Layout.VisiblePositionAtRaw(end.RawPosition);
            if (to < from)
                return false;
            builder.Append(start.Layout.VisibleText, from, to - from);
        }
        else
        {
            var from = start.Layout.VisiblePositionAtRaw(start.RawPosition);
            builder.Append(start.Layout.VisibleText, from, start.Layout.VisibleText.Length - from);
            foreach (var item in _spineItems)
            {
                if (item.RawIndex <= start.Layout.RawIndex || item.RawIndex >= end.Layout.RawIndex)
                    continue;
                if (GetLayout(item.RawIndex) is { } middle)
                    builder.Append(middle.VisibleText);
            }

            var to = end.Layout.VisiblePositionAtRaw(end.RawPosition);
            builder.Append(end.Layout.VisibleText, 0, Math.Min(to, end.Layout.VisibleText.Length));
        }

        text = builder.ToString();
        return true;
    }

    /// <summary>True when a point CFI resolves and its following text starts with the stored text.</summary>
    public bool TryResolvePointStartingWith(string cfi, string storedVisible)
    {
        if (!TryResolveRangeText(cfi, out var text))
            return false;
        return EpubAnchorText.StartsWith(text, storedVisible);
    }

    /// <summary>
    /// Finds <paramref name="storedVisible"/> across the whole book. Succeeds
    /// only when it occurs exactly once; writes the new point CFIs and, when
    /// both ends are in one spine item, the epub.js range CFI too. Words that
    /// repeat are settled by <paramref name="context"/>, the text that stood
    /// around them, when exactly one place has it.
    /// </summary>
    public bool TryFindUnique(string storedVisible, out EpubReanchor match, AnchorContext context = default)
    {
        match = default;
        if (storedVisible.Length == 0)
            return false;

        var (all, documents) = _wholeBook ??= ReadWholeBook();
        if (documents.Count == 0)
            return false;
        var first = FindOnly(all, storedVisible, context);
        if (first < 0)
            return false;

        var last = first + storedVisible.Length - 1;
        var (startLayout, startBase) = DocumentAt(documents, first);
        var (endLayout, endBase) = DocumentAt(documents, last);
        var startLocal = first - startBase;
        var endLocal = last - endBase;
        if (startLocal < 0 || startLocal >= startLayout.VisibleText.Length
            || endLocal < 0 || endLocal >= endLayout.VisibleText.Length)
        {
            return false;
        }

        var startRaw = startLayout.RawPositionAtVisible(startLocal);
        var endLastRaw = endLayout.RawPositionAtVisible(endLocal);
        if (!startLayout.TryLocateRaw(startRaw, out var startNode, out var startOffset)
            || !endLayout.TryLocateRaw(endLastRaw, out var endNode, out var endLastOffset))
        {
            return false;
        }

        // The end stays in the node of the last word. The next raw position can
        // already be the following paragraph.
        var endOffset = endLastOffset + 1;

        if (!TrySpineStep(startLayout.RawIndex, out var startSpineStep)
            || !TrySpineStep(endLayout.RawIndex, out var endSpineStep))
        {
            return false;
        }

        var startPath = EpubCfiWriter.PathSteps(startNode);
        var endPath = EpubCfiWriter.PathSteps(endNode);
        var startPoint = $"epubcfi({startSpineStep}!{"/" + string.Join('/', startPath)}:{startOffset.ToString(CultureInfo.InvariantCulture)})";
        var endPoint = $"epubcfi({endSpineStep}!{"/" + string.Join('/', endPath)}:{endOffset.ToString(CultureInfo.InvariantCulture)})";

        string? range = null;
        if (startLayout.RawIndex == endLayout.RawIndex)
            range = BuildRange(startSpineStep, startPath, startOffset, endPath, endOffset);

        match = new EpubReanchor(range, startPoint, endPoint, startLayout.RawIndex != endLayout.RawIndex);
        return true;
    }

    private (string Text, List<(EpubDocumentLayout Layout, int Start)> Documents) ReadWholeBook()
    {
        var documents = new List<(EpubDocumentLayout Layout, int Start)>();
        var combined = new StringBuilder();
        foreach (var item in _spineItems
            .Where(item => !string.IsNullOrWhiteSpace(item.ResourceHref))
            .OrderBy(item => item.RawIndex))
        {
            if (GetLayout(item.RawIndex) is not { VisibleText.Length: > 0 } layout)
                continue;
            documents.Add((layout, combined.Length));
            combined.Append(layout.VisibleText);
        }
        return (combined.ToString(), documents);
    }

    /// <summary>The one place the words stand, or -1 when there is none or no single one.</summary>
    private static int FindOnly(string all, string words, AnchorContext context)
    {
        var first = all.IndexOf(words, StringComparison.Ordinal);
        if (first < 0 || all.IndexOf(words, first + 1, StringComparison.Ordinal) < 0)
            return first;
        if (context.IsEmpty)
            return -1;

        var before = EpubAnchorText.Visible(context.Before);
        var after = EpubAnchorText.Visible(context.After);
        var only = -1;
        for (var at = first; at >= 0; at = all.IndexOf(words, at + 1, StringComparison.Ordinal))
        {
            if (!all.AsSpan(0, at).EndsWith(before, StringComparison.Ordinal)
                || !all.AsSpan(at + words.Length).StartsWith(after, StringComparison.Ordinal))
                continue;
            if (only >= 0)
                return -1;
            only = at;
        }
        return only;
    }

    /// <summary>The point CFI at the start of a range or point CFI, when valid.</summary>
    public static string? StartPoint(string cfi)
    {
        var trimmed = cfi.Trim();
        if (!trimmed.StartsWith("epubcfi(", StringComparison.Ordinal) || !trimmed.EndsWith(')'))
            return null;
        var inner = trimmed["epubcfi(".Length..^1];
        var separators = TopLevelCommaPositions(inner);
        if (separators.Count == 1)
            return null;
        if (separators.Count == 0)
            return trimmed;
        if (separators.Count != 2)
            return null;
        return "epubcfi(" + inner[..separators[0]] + inner[(separators[0] + 1)..separators[1]] + ")";
    }

    /// <summary>
    /// The epub.js range CFI between two point CFIs, or null when they are not
    /// in one spine item: a range CFI cannot leave its document.
    /// </summary>
    public static string? RangeBetween(string startPointCfi, string endPointCfi)
    {
        if (SplitPoint(startPointCfi) is not var (startSpine, startPath, startOffset)
            || SplitPoint(endPointCfi) is not var (endSpine, endPath, endOffset)
            || !string.Equals(startSpine, endSpine, StringComparison.Ordinal))
        {
            return null;
        }

        return BuildRange(startSpine, startPath, startOffset, endPath, endOffset);
    }

    // epubcfi(/6/4[id]!/4/2/1:7), as EpubCfiWriter writes it: no escapes.
    private static (string Spine, string[] Path, int Offset)? SplitPoint(string cfi)
    {
        if (!cfi.StartsWith("epubcfi(", StringComparison.Ordinal) || !cfi.EndsWith(')'))
            return null;
        var inner = cfi["epubcfi(".Length..^1];
        var document = inner.IndexOf("!/", StringComparison.Ordinal);
        var colon = inner.LastIndexOf(':');
        if (document < 0
            || colon < document
            || !int.TryParse(inner[(colon + 1)..], NumberStyles.None, CultureInfo.InvariantCulture, out var offset))
        {
            return null;
        }

        return (inner[..document], inner[(document + 2)..colon].Split('/'), offset);
    }

    private static string BuildRange(
        string spineStep,
        IReadOnlyList<string> startPath,
        int startOffset,
        IReadOnlyList<string> endPath,
        int endOffset)
    {
        var common = 0;
        while (common < startPath.Count
            && common < endPath.Count
            && string.Equals(startPath[common], endPath[common], StringComparison.Ordinal))
        {
            common++;
        }

        if (common == startPath.Count && common == endPath.Count && common > 0)
            common--;
        if (common == 0)
            return $"epubcfi({spineStep}!{"/" + string.Join('/', startPath)}:{startOffset.ToString(CultureInfo.InvariantCulture)},{"/" + string.Join('/', startPath)}:{endOffset.ToString(CultureInfo.InvariantCulture)})";

        var parent = "/" + string.Join('/', startPath.Take(common));
        var startRel = "/" + string.Join('/', startPath.Skip(common));
        var endRel = "/" + string.Join('/', endPath.Skip(common));
        return $"epubcfi({spineStep}!{parent},{startRel}:{startOffset.ToString(CultureInfo.InvariantCulture)},{endRel}:{endOffset.ToString(CultureInfo.InvariantCulture)})";
    }

    private bool TrySpineStep(int rawIndex, out string step)
    {
        step = string.Empty;
        var item = _spineItems.FirstOrDefault(candidate => candidate.RawIndex == rawIndex);
        if (item is null || _package.SpineNodeIndex is not { } spineNodeIndex)
            return false;
        step = EpubCfiWriter.SpineStep(spineNodeIndex, item);
        return true;
    }

    private static (EpubDocumentLayout Layout, int Start) DocumentAt(
        IReadOnlyList<(EpubDocumentLayout Layout, int Start)> documents,
        int index)
    {
        var found = documents[0];
        foreach (var candidate in documents)
        {
            if (candidate.Start <= index)
                found = candidate;
            else
                break;
        }
        return found;
    }

    private bool TryResolveSegment(
        CfiSegment baseSegment,
        CfiSegment pathSegment,
        CfiSegment? relative,
        out EpubPoint point)
    {
        point = default;
        var baseSteps = baseSegment.Steps;
        if (baseSteps.Count < 2 || baseSteps[1].IsText)
            return false;
        var rawIndex = baseSteps[1].Index;
        var layout = GetLayout(rawIndex);
        if (layout?.Document.Root is not { } root)
            return false;

        var steps = new List<CfiStep>(pathSegment.Steps);
        int? terminalOffset = pathSegment.TerminalOffset;
        if (relative is not null)
        {
            steps.AddRange(relative.Steps);
            terminalOffset = relative.TerminalOffset ?? terminalOffset;
        }

        XElement? currentElement = root;
        XText? currentText = null;
        foreach (var step in steps)
        {
            if (step.IsText)
            {
                if (currentElement is null)
                    return false;
                var nodes = currentElement.Nodes()
                    .OfType<XText>()
                    .Where(node => node is not XCData)
                    .ToList();
                if (step.Index < 0 || step.Index >= nodes.Count)
                    return false;
                currentText = nodes[step.Index];
                currentElement = null;
            }
            else
            {
                if (currentElement is null)
                    return false;
                XElement? next = null;
                if (!string.IsNullOrEmpty(step.Id))
                {
                    next = root.DescendantsAndSelf().FirstOrDefault(
                        element => string.Equals(element.Attribute("id")?.Value, step.Id, StringComparison.Ordinal));
                }
                next ??= currentElement.Elements().ElementAtOrDefault(step.Index);
                if (next is null)
                    return false;
                currentElement = next;
                currentText = null;
            }
        }

        if (currentText is null)
            return false;
        var offset = terminalOffset ?? 0;
        if (offset < 0 || offset > currentText.Value.Length)
            return false;
        if (!layout.TryRawPosition(currentText, offset, out var rawPosition))
            return false;

        point = new EpubPoint(layout, currentText, offset, rawPosition);
        return true;
    }

    private EpubDocumentLayout? GetLayout(int rawIndex)
    {
        if (_layouts.TryGetValue(rawIndex, out var cached))
            return cached;

        EpubDocumentLayout? layout = null;
        try
        {
            var item = _spineItems.FirstOrDefault(candidate => candidate.RawIndex == rawIndex);
            if (item?.ResourceHref is { Length: > 0 } href
                && _package.FindResourceEntry(_archive, href) is { } entry)
            {
                string text;
                using (var reader = new StreamReader(entry.Open(), detectEncodingFromByteOrderMarks: true))
                    text = reader.ReadToEnd();
                var document = EpubCfiWriter.ParseXhtml(text);
                if (document is not null)
                {
                    var body = EpubContentHelper.FindBody(document) ?? document.Root;
                    if (body is not null)
                        layout = EpubDocumentLayout.Build(rawIndex, document, body);
                }
            }
        }
        catch (Exception exception) when (exception is InvalidDataException or IOException or System.Xml.XmlException)
        {
            layout = null;
        }

        _layouts[rawIndex] = layout;
        return layout;
    }

    private static bool TryParse(string cfi, out ParsedCfi parsed)
    {
        parsed = null!;
        var trimmed = cfi.Trim();
        if (!trimmed.StartsWith("epubcfi(", StringComparison.Ordinal) || !trimmed.EndsWith(')'))
            return false;
        var inner = trimmed["epubcfi(".Length..^1];
        var commas = TopLevelCommaPositions(inner);
        if (commas.Count is < 0 or > 2)
            return false;

        var firstPart = commas.Count == 0 ? inner : inner[..commas[0]];
        var bang = TopLevelBangPosition(firstPart);
        if (bang < 0)
            return false;
        var baseText = firstPart[..bang];
        var pathText = firstPart[(bang + 1)..];
        if (!TryParseSegment(baseText, out var baseSegment) || !TryParseSegment(pathText, out var pathSegment))
            return false;

        CfiSegment? start = null;
        CfiSegment? end = null;
        if (commas.Count == 2)
        {
            if (!TryParseSegment(inner[(commas[0] + 1)..commas[1]], out var startSegment)
                || !TryParseSegment(inner[(commas[1] + 1)..], out var endSegment))
            {
                return false;
            }
            start = startSegment;
            end = endSegment;
        }
        else if (commas.Count == 1)
        {
            return false;
        }

        parsed = new ParsedCfi(baseSegment, pathSegment, start, end);
        return true;
    }

    private static bool TryParseSegment(string text, out CfiSegment segment)
    {
        segment = null!;
        var steps = new List<CfiStep>();
        int? terminalOffset = null;
        var i = 0;
        while (i < text.Length)
        {
            if (text[i] != '/')
                return false;
            i++;
            var start = i;
            var bracketDepth = 0;
            while (i < text.Length && (text[i] != '/' || bracketDepth > 0))
            {
                if (text[i] == '[' && (i == 0 || text[i - 1] != '^')) bracketDepth++;
                else if (text[i] == ']' && bracketDepth > 0 && (i == 0 || text[i - 1] != '^')) bracketDepth--;
                else if (text[i] == '/' && bracketDepth == 0) break;
                i++;
            }

            var token = text[start..i];
            if (token.Length == 0)
                continue;
            if (!TryParseStep(token, out var step, out var offset))
                return false;
            steps.Add(step);
            if (offset is not null)
                terminalOffset = offset;
        }

        segment = new CfiSegment(steps, terminalOffset);
        return true;
    }

    private static bool TryParseStep(string token, out CfiStep step, out int? offset)
    {
        step = null!;
        offset = null;
        var i = 0;
        var digitsStart = i;
        while (i < token.Length && char.IsAsciiDigit(token[i])) i++;
        if (i == digitsStart || !int.TryParse(token[digitsStart..i], NumberStyles.None, CultureInfo.InvariantCulture, out var number))
            return false;

        if (i < token.Length && token[i] == ':')
        {
            i++;
            var offsetStart = i;
            while (i < token.Length && char.IsAsciiDigit(token[i])) i++;
            if (i == offsetStart || !int.TryParse(token[offsetStart..i], NumberStyles.None, CultureInfo.InvariantCulture, out var parsedOffset))
                return false;
            offset = parsedOffset;
        }

        string? id = null;
        if (i < token.Length && token[i] == '[')
        {
            var end = token.LastIndexOf(']');
            if (end <= i)
                return false;
            id = token[(i + 1)..end].Replace("^[", "[").Replace("^]", "]");
            i = end + 1;
        }
        if (i != token.Length)
            return false;

        if (number % 2 == 0)
            step = new CfiStep(IsText: false, Index: number / 2 - 1, Id: id);
        else
            step = new CfiStep(IsText: true, Index: (number - 1) / 2, Id: id);
        return true;
    }

    private static List<int> TopLevelCommaPositions(string text)
    {
        var positions = new List<int>();
        var brackets = 0;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (i > 0 && text[i - 1] == '^')
                continue;
            if (c == '[') brackets++;
            else if (c == ']' && brackets > 0) brackets--;
            else if (c == ',' && brackets == 0) positions.Add(i);
        }
        return positions;
    }

    private static int TopLevelBangPosition(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            if (text[i] == '!' && (i == 0 || text[i - 1] != '^'))
                return i;
        }
        return -1;
    }

    private sealed record CfiStep(bool IsText, int Index, string? Id);

    private sealed record CfiSegment(IReadOnlyList<CfiStep> Steps, int? TerminalOffset);

    private sealed record ParsedCfi(
        CfiSegment Base,
        CfiSegment Path,
        CfiSegment? Start,
        CfiSegment? End);

    private readonly record struct EpubPoint(
        EpubDocumentLayout Layout,
        XText Node,
        int Offset,
        int RawPosition);

    private sealed class EpubDocumentLayout
    {
        private EpubDocumentLayout(
            int rawIndex,
            XDocument document,
            IReadOnlyList<EpubTextRun> runs,
            string rawText,
            string visibleText,
            int[] visibleRawPositions)
        {
            RawIndex = rawIndex;
            Document = document;
            Runs = runs;
            RawText = rawText;
            VisibleText = visibleText;
            _visibleRawPositions = visibleRawPositions;
        }

        public int RawIndex { get; }
        public XDocument Document { get; }
        public IReadOnlyList<EpubTextRun> Runs { get; }
        public string RawText { get; }
        public string VisibleText { get; }
        private readonly int[] _visibleRawPositions;

        public static EpubDocumentLayout Build(int rawIndex, XDocument document, XElement body)
        {
            var runs = new List<EpubTextRun>();
            var raw = new StringBuilder();
            var visible = new StringBuilder();
            var visibleRawPositions = new List<int>();
            foreach (var node in body.DescendantNodes().OfType<XText>())
            {
                if (node is XCData) continue;
                if (node.Ancestors().Any(ancestor => ancestor.Name.LocalName is "script" or "style"))
                    continue;
                var start = raw.Length;
                var value = node.Value;
                raw.Append(value);
                runs.Add(new EpubTextRun(node, start, value.Length));
                for (var i = 0; i < value.Length; i++)
                {
                    if (EpubAnchorText.IsInvisible(value[i]))
                        continue;
                    visible.Append(value[i]);
                    visibleRawPositions.Add(start + i);
                }
            }

            return new EpubDocumentLayout(
                rawIndex,
                document,
                runs,
                raw.ToString(),
                visible.ToString(),
                visibleRawPositions.ToArray());
        }

        public int VisiblePositionAtRaw(int rawPosition)
        {
            var position = Math.Clamp(rawPosition, 0, RawText.Length);
            var count = 0;
            for (var i = 0; i < position; i++)
            {
                if (!EpubAnchorText.IsInvisible(RawText[i]))
                    count++;
            }
            return count;
        }

        public int RawPositionAtVisible(int visibleIndex)
        {
            if (visibleIndex < 0)
                return 0;
            if (visibleIndex >= _visibleRawPositions.Length)
                return RawText.Length;
            return _visibleRawPositions[visibleIndex];
        }

        public bool TryRawPosition(XText node, int offset, out int rawPosition)
        {
            rawPosition = 0;
            foreach (var run in Runs)
            {
                if (!ReferenceEquals(run.Node, node))
                    continue;
                if (offset < 0 || offset > run.Length)
                    return false;
                rawPosition = run.RawStart + offset;
                return true;
            }
            return false;
        }

        public bool TryLocateRaw(int rawPosition, out XText node, out int offset)
        {
            node = null!;
            offset = 0;
            if (Runs.Count == 0)
                return false;
            foreach (var run in Runs)
            {
                if (rawPosition >= run.RawStart && rawPosition < run.RawStart + run.Length)
                {
                    node = run.Node;
                    offset = rawPosition - run.RawStart;
                    return true;
                }
            }
            var last = Runs[^1];
            if (rawPosition == last.RawStart + last.Length)
            {
                node = last.Node;
                offset = last.Length;
                return true;
            }
            return false;
        }
    }

    private sealed record EpubTextRun(XText Node, int RawStart, int Length);
}

internal readonly record struct EpubReanchor(
    string? RangeCfi,
    string StartPointCfi,
    string? EndPointCfi,
    bool SpansSpineItems);

/// <summary>The text around a highlight, as the app that made it saw it.</summary>
internal readonly record struct AnchorContext(string? Before, string? After)
{
    public bool IsEmpty => string.IsNullOrWhiteSpace(Before) && string.IsNullOrWhiteSpace(After);
}

/// <summary>The comparison rule for stored highlight words against book text:
/// whitespace and invisible break hints are folding noise, every other
/// character must match.</summary>
internal static class EpubAnchorText
{
    /// <summary>
    /// Whitespace, a soft hyphen or a zero-width space. A Kobo leaves the last
    /// two out of the words it stores, and a browser selection keeps them.
    /// </summary>
    public static bool IsInvisible(char ch) => char.IsWhiteSpace(ch) || ch is '\u00ad' or '\u200b';

    public static string Visible(string? text)
    {
        if (string.IsNullOrEmpty(text))
            return string.Empty;
        var builder = new StringBuilder(text.Length);
        foreach (var ch in text)
        {
            if (!IsInvisible(ch))
                builder.Append(ch);
        }
        return builder.ToString();
    }

    public static bool MatchesExact(string? extracted, string? storedVisible) =>
        !string.IsNullOrEmpty(storedVisible)
        && string.Equals(Visible(extracted), storedVisible, StringComparison.Ordinal);

    public static bool StartsWith(string? extracted, string? storedVisible) =>
        !string.IsNullOrEmpty(storedVisible)
        && Visible(extracted).StartsWith(storedVisible, StringComparison.Ordinal);
}
