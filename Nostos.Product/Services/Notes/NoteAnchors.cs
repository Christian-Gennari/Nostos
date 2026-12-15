using System.Text.Json;
using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Services.Notes;

/// <summary>
/// The anchors a reader app writes (issue #260, #1887). They are the only
/// anchors a book-file replacement checks and re-anchors; imported positions
/// and a paper book's typed page are another app's or the reader's own word.
/// </summary>
public static class NoteAnchors
{
    public const string EpubCfi = "epub_cfi";
    public const string PdfPage = "pdf_page";
    public const string AudioTimestamp = "audio_timestamp";

    public static bool IsReaderAnchorKind(string? kind) =>
        kind?.Trim().ToLowerInvariant() is EpubCfi or PdfPage or AudioTimestamp;

    /// <summary>
    /// True for a reader anchor that is no longer verified against the book's
    /// current file. Every reader anchor is verified when it is made; losing
    /// it after a replace leaves it here until the reader pins it again.
    /// </summary>
    public static bool NeedsRepin(NoteModel note) =>
        !note.AnchorVerified && IsReaderAnchorKind(note.SourceAnchorKind);

    /// <summary>The PDF reader's location JSON for a page with no drawn rectangles yet.</summary>
    public static string PdfLocation(int page) =>
        JsonSerializer.Serialize(new
        {
            pageNumber = page,
            yPercent = 0,
            rects = Array.Empty<object>(),
        });

    /// <summary>The 1-based page in a PDF location JSON, when it names one.</summary>
    public static int? PageFromLocation(string? location)
    {
        var text = location?.Trim();
        if (string.IsNullOrEmpty(text) || text[0] != '{' || text.Length > 1024 * 1024)
            return null;
        try
        {
            using var document = JsonDocument.Parse(text);
            var root = document.RootElement;
            if (root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("pageNumber", out var number)
                && number.ValueKind == JsonValueKind.Number
                && number.TryGetInt32(out var page)
                && page >= 1)
            {
                return page;
            }
        }
        catch (JsonException)
        {
        }
        return null;
    }
}
