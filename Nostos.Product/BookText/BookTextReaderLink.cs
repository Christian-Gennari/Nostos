using System.Globalization;

namespace Nostos.Product.BookText;

/// <summary>
/// The app path that opens a stretch of a book's text in the reader, in the
/// query parameters <c>reader-link.ts</c> reads.
/// </summary>
public static class BookTextReaderLink
{
    private const int MaxExcerpt = 240;

    /// <summary>The reader at the text, or the book's own page when the place is not known.</summary>
    public static string Path(Guid bookId, BookTextSourceLocator? locator, string text)
    {
        var query = new List<string>();
        switch (locator)
        {
            case PdfBookTextSourceLocator pdf:
                query.Add($"sourcePage={pdf.PageIndex + 1}");
                if (!string.IsNullOrWhiteSpace(pdf.PageLabel))
                    query.Add($"sourcePageLabel={Uri.EscapeDataString(pdf.PageLabel.Trim())}");
                break;
            case EpubBookTextSourceLocator epub:
                if (!string.IsNullOrWhiteSpace(epub.Cfi))
                    query.Add($"sourceCfi={Uri.EscapeDataString(epub.Cfi.Trim())}");
                query.Add($"sourceHref={Uri.EscapeDataString(epub.ResourceHref)}");
                query.Add($"sourceSpine={epub.SpineIndex}");
                if (epub.StartTextOffset is { } offset)
                    query.Add($"sourceOffset={offset}");
                query.Add($"sourceExcerpt={Uri.EscapeDataString(text.Length > MaxExcerpt ? text[..MaxExcerpt] : text)}");
                break;
            case AudioBookTextSourceLocator audio:
                query.Add($"sourceTime={(audio.StartMs / 1000.0).ToString(CultureInfo.InvariantCulture)}");
                break;
        }

        return query.Count > 0
            ? $"/read/{bookId:D}?{string.Join('&', query)}"
            : $"/library/{bookId:D}";
    }
}
