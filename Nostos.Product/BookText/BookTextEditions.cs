using Nostos.Backend.Services.Library;
using Nostos.Shared.Dtos;

namespace Nostos.Product.BookText;

/// <summary>A book whose text is indexed and can be searched.</summary>
internal sealed record BookTextEdition(BookDto Book, BookTextIngestionState State);

/// <summary>
/// The editions a paper book's words can be read from: the book itself when it
/// has text, then the other editions of the same work, EPUB before PDF.
/// </summary>
internal static class BookTextEditions
{
    public static async Task<(List<BookTextEdition> Ready, bool AnyPending)> ReadyAsync(
        IBookTextIndex index,
        ILibraryService library,
        BookDto book,
        CancellationToken ct)
    {
        var editions = new List<BookDto> { book };
        foreach (var edition in (book.OtherEditions ?? [])
            .Where(edition => edition.HasFile)
            .OrderBy(edition => FormatRank(edition.FileName))
            .ThenBy(edition => edition.Id))
        {
            if ((await library.GetBookAsync(edition.Id, ct)).Data is BookDto other)
                editions.Add(other);
        }

        var ready = new List<BookTextEdition>();
        var anyPending = false;
        foreach (var edition in editions.Where(edition => edition.HasFile))
        {
            var state = await index.GetStateAsync(edition.Id, ct);
            if (state is null)
                continue;
            if (state.Status == BookTextIngestionStatus.Ready)
                ready.Add(new BookTextEdition(edition, state));
            else if (state.Status is BookTextIngestionStatus.Pending or BookTextIngestionStatus.Processing)
                anyPending = true;
        }

        return (ready, anyPending);
    }

    // By file name: an edition's type says "ebook" for EPUB and PDF alike.
    private static int FormatRank(string? fileName) => Path.GetExtension(fileName)?.ToLowerInvariant() switch
    {
        ".epub" => 0,
        ".pdf" => 1,
        _ => 2,
    };
}
