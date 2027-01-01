using System.Globalization;
using Nostos.Product.BookText;

namespace Nostos.Backend.Integrations.Assistant;

/// <summary>
/// Where a quote stands in the book it is saved on, for a note saved with no
/// reader open. Without it the phone app shows the quote as not placed and asks
/// for a re-pin. A quote that cannot be placed is still saved, without a place.
/// </summary>
/// <param name="Location">What a reader draws; null for a quote that crosses into another EPUB file.</param>
internal sealed record QuotePlace(string AnchorKind, string AnchorValue, string? Location)
{
    private const int PhraseWords = 6;

    /// <summary>The place of a quote the finder resolved, when it is in this very book.</summary>
    public static async Task<QuotePlace?> OfAsync(
        BookTextResolvedQuote quote,
        Guid bookId,
        IBookPassageAnchors? places,
        CancellationToken ct)
    {
        if (quote.SourceBookId != bookId)
            return null;

        if (quote.PdfPage is { } page)
        {
            return new QuotePlace(
                "pdf_page",
                page.ToString(CultureInfo.InvariantCulture),
                AssistantCapturePolicy.PdfPageLocation(page));
        }

        if (places is null)
            return null;

        BookPassageEnds? ends;
        try
        {
            ends = await places.AnchorAsync(quote, ct);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or HttpRequestException)
        {
            // The place only adds to the note: a book file that cannot be
            // read now must not lose the quote.
            return null;
        }

        return ends is { AnchorKind: "epub_cfi" }
            ? new QuotePlace(ends.AnchorKind, ends.Start, EpubAnchorResolver.RangeBetween(ends.Start, ends.End))
            : null;
    }

    /// <summary>
    /// The place of words given as plain text: only when the book has exactly
    /// these words, apart from punctuation and case, in exactly one place.
    /// </summary>
    public static async Task<QuotePlace?> FindAsync(
        string words,
        Guid bookId,
        IBookTextQuoteFinder? quotes,
        IBookPassageAnchors? places,
        CancellationToken ct)
    {
        if (quotes is null)
            return null;

        var tokens = QuoteMatcher.Tokenize(words);
        if (tokens.Count == 0)
            return null;

        var phrase = Math.Min(PhraseWords, tokens.Count);
        var result = await quotes.FindAsync(
            new BookTextQuoteFindRequest(
                bookId,
                words[tokens[0].Start..tokens[phrase - 1].End],
                words[tokens[^phrase].Start..tokens[^1].End]),
            ct);

        var spoken = tokens.Select(token => token.Value).ToList();
        var same = result.Candidates
            .Where(candidate => candidate.SourceBookId == bookId
                && QuoteMatcher.Tokenize(candidate.Text).Select(token => token.Value).SequenceEqual(spoken))
            .ToList();
        // A list cut at the finder's limit may hide another copy.
        if (same.Count != 1 || result.TotalMatches > result.Candidates.Count)
            return null;

        return await quotes.ResolveAsync(same[0].QuoteRef, ct) is { } quote
            ? await OfAsync(quote, bookId, places, ct)
            : null;
    }
}
