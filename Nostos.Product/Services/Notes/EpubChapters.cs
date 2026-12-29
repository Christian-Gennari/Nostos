using System.Globalization;
using System.IO.Compression;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Nostos.Product.BookText;

namespace Nostos.Backend.Services.Notes;

/// <summary>
/// The chapter a CFI is in, when the book's table of contents decides it
/// (issue #1952). <see cref="EpubSections.Titles"/> gives one title per file;
/// a file that holds several chapters needs the place each one starts, so this
/// compares the CFI with the elements the contents point at. Where the two
/// agree, the title is the same one the Studio cites. Where the contents do
/// not decide, the answer is null and never a guess.
/// </summary>
internal sealed partial class EpubChapters
{
    public static readonly EpubChapters None = new([]);

    private readonly Section[] _sections;

    private EpubChapters(Section[] sections) => _sections = sections;

    /// <param name="Before">The chapter that runs on into this file, or null when none does or it is not known.</param>
    /// <param name="Starts">The chapters that start in this file, in order; null when their places are not known.</param>
    private sealed record Section(string? Before, IReadOnlyList<Start>? Starts);

    private sealed record Start(int[] Place, string? Title);

    [GeneratedRegex(@"\[(?:\^.|[^\]^])*\]")]
    private static partial Regex Assertions();

    [GeneratedRegex(@"^epubcfi\(/6/(\d+)!((?:/\d+)+)(?::\d+)?\)$")]
    private static partial Regex PointCfi();

    /// <summary>The chapters of an EPUB; <see cref="None"/> when its contents cannot be read.</summary>
    public static EpubChapters Read(Stream epub)
    {
        try
        {
            if (epub.CanSeek) epub.Position = 0;
            using var archive = new ZipArchive(epub, ZipArchiveMode.Read, leaveOpen: true);
            return EpubSections.ReadContents(archive) is { } contents ? Read(archive, contents) : None;
        }
        catch (Exception ex) when (ex is InvalidDataException or System.Xml.XmlException or IOException or InvalidOperationException)
        {
            return None;
        }
    }

    /// <summary>The title of the chapter a point or range CFI starts in, or null when it is not certain.</summary>
    public string? At(string? cfi)
    {
        if (EpubAnchorResolver.StartPoint(cfi ?? string.Empty) is not { } point)
            return null;
        var match = PointCfi().Match(Assertions().Replace(point, string.Empty));
        if (!match.Success
            || !int.TryParse(match.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var step)
            || step < 2 || step % 2 != 0 || step / 2 > _sections.Length)
        {
            return null;
        }

        var steps = match.Groups[2].Value.Split('/', StringSplitOptions.RemoveEmptyEntries);
        var place = new int[steps.Length];
        for (var i = 0; i < steps.Length; i++)
        {
            if (!int.TryParse(steps[i], NumberStyles.None, CultureInfo.InvariantCulture, out place[i]))
                return null;
        }

        var section = _sections[step / 2 - 1];
        if (section.Starts is null)
            return null;
        var started = section.Starts.LastOrDefault(start => Compare(start.Place, place) <= 0);
        return started is null ? section.Before : started.Title;
    }

    /// <summary>
    /// The chapter of a whole spine file, for text that has no CFI: the chapter
    /// that runs on into a file the contents do not name, or the one chapter
    /// that starts at the top of it. Null when the file's words could belong to
    /// more than one.
    /// </summary>
    public string? AtSection(int spineIndex)
    {
        if (spineIndex < 0 || spineIndex >= _sections.Length || _sections[spineIndex] is not { Starts: { } starts } section)
            return null;
        return starts switch
        {
            [] => section.Before,
            [var only] when AtTop(only.Place) => only.Title,
            _ => null,
        };
    }

    // The file itself, or the chain of first elements under its body.
    private static bool AtTop(int[] place) =>
        place.Length == 0 || (place[0] == 4 && place.Skip(1).All(step => step == 2));

    private static EpubChapters Read(ZipArchive archive, EpubSections.EpubContents contents)
    {
        var bySection = contents.Entries.ToLookup(entry => entry.Section);
        var sections = new Section[contents.Spine.Count];
        string? current = null;
        for (var i = 0; i < sections.Length; i++)
        {
            // A heading inside a chapter that starts in the same file is part
            // of that chapter, as in the Studio.
            var nodes = bySection[i].Select(entry => entry.Node).ToHashSet();
            var entries = bySection[i].Where(entry => !entry.Ancestors.Any(nodes.Contains)).ToList();
            var starts = Starts(archive, contents.Spine[i], entries);
            sections[i] = new Section(current, starts);
            // A file the contents do not name carries on the chapter before it.
            if (entries.Count > 0)
                current = starts?[^1].Title;
        }

        return new EpubChapters(sections);
    }

    private static List<Start>? Starts(ZipArchive archive, string? path, List<EpubSections.EpubContentsEntry> entries)
    {
        Dictionary<string, XElement>? ids = null;
        var starts = new List<Start>();
        foreach (var entry in entries)
        {
            int[] place = [];
            if (entry.Fragment is { } fragment)
            {
                ids ??= Ids(path is null ? null : EpubSections.ReadEntry(archive, path));
                if (!ids.TryGetValue(fragment, out var element))
                    return null;
                place = Place(element);
            }

            starts.Add(new Start(place, entry.Title));
        }

        // Several chapters said to start at one place: the contents do not
        // say which of them the words after it belong to.
        return starts
            .GroupBy(start => string.Join('/', start.Place))
            .Select(group => new Start(
                group.First().Place,
                group.Select(start => start.Title).Distinct(StringComparer.Ordinal).Count() == 1 ? group.First().Title : null))
            .Order(Comparer<Start>.Create((a, b) => Compare(a.Place, b.Place)))
            .ToList();
    }

    private static Dictionary<string, XElement> Ids(string? xhtml)
    {
        var ids = new Dictionary<string, XElement>(StringComparer.Ordinal);
        if (xhtml is null || EpubContentHelper.ParseXhtml(xhtml)?.Root is not { } root)
            return ids;
        foreach (var element in root.DescendantsAndSelf())
        {
            if (element.Attribute("id")?.Value is { Length: > 0 } id)
                ids.TryAdd(id, element);
            if (element.Name.LocalName == "a" && element.Attribute("name")?.Value is { Length: > 0 } name)
                ids.TryAdd(name, element);
        }

        return ids;
    }

    /// <summary>An element's CFI steps, the root left out: the (n+1)*2 rule of <see cref="EpubCfiWriter"/>.</summary>
    private static int[] Place(XElement element)
    {
        var steps = new List<int>();
        for (var at = element; at.Parent is not null; at = at.Parent)
            steps.Add((at.ElementsBeforeSelf().Count() + 1) * 2);
        steps.Reverse();
        return [.. steps];
    }

    /// <summary>Document order of two CFI paths; an element comes before what it holds.</summary>
    private static int Compare(int[] a, int[] b)
    {
        for (var i = 0; i < Math.Min(a.Length, b.Length); i++)
        {
            if (a[i] != b[i])
                return a[i].CompareTo(b[i]);
        }

        return a.Length.CompareTo(b.Length);
    }
}
