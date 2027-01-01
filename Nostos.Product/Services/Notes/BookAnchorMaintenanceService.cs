using System.Globalization;
using System.IO.Compression;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Storage;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Tokens;

namespace Nostos.Backend.Services.Notes;

/// <summary>What one file replacement did to the book's anchored notes.</summary>
public sealed record AnchorMaintenanceResult(int Verified, int Reanchored, int MarkedStale);

/// <summary>
/// Re-checks every reader-anchored note after a book's file is replaced
/// (issue #1887). A note whose anchor still resolves and matches its stored
/// words/place stays verified; when the words moved to exactly one new place
/// the anchor follows them; anything else loses verification and waits for
/// the reader to pin it again. A citation never names a place from the old
/// file because unverified reader anchors are ignored by every citation path.
/// </summary>
public sealed class BookAnchorMaintenanceService(
    NostosDbContext db,
    IBookAssetStorage storage,
    IProductScratchStorage? scratchStorage = null,
    ILogger<BookAnchorMaintenanceService>? logger = null)
{
    private readonly IProductScratchStorage _scratch = scratchStorage ?? ProductScratchStorage.TempPath;
    private readonly ILogger _logger = logger ?? NullLogger<BookAnchorMaintenanceService>.Instance;

    public async Task<AnchorMaintenanceResult> RepairAfterFileReplaceAsync(
        BookModel book,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(book);
        var notes = await db.Notes.Where(note => note.BookId == book.Id).ToListAsync(ct);
        var eligible = new List<(NoteModel Note, string Kind)>();
        foreach (var note in notes)
        {
            if (TryEffectiveAnchor(note, out var kind))
                eligible.Add((note, kind));
        }
        if (eligible.Count == 0)
            return new AnchorMaintenanceResult(0, 0, 0);

        var info = await storage.GetBookFileInfoAsync(book.Id, ct);
        var fileName = info?.FileName ?? book.FileDetails.FileName;
        var format = ResolveFormat(book, fileName);

        var verified = 0;
        var reanchored = 0;
        var stale = 0;
        var changed = false;
        string? tempPath = null;
        try
        {
            switch (format)
            {
                case BookFileFormat.Epub:
                    tempPath = await StageBookAsync(book.Id, ".epub", ct);
                    if (tempPath is null)
                    {
                        changed |= MarkAllStale(eligible);
                        stale = eligible.Count;
                        break;
                    }

                    await using (var file = new FileStream(
                        tempPath, FileMode.Open, FileAccess.Read, FileShare.Read, 128 * 1024,
                        FileOptions.Asynchronous | FileOptions.SequentialScan))
                    {
                        using var archive = new ZipArchive(file, ZipArchiveMode.Read);
                        var resolver = new EpubAnchorResolver(archive);
                        foreach (var (note, kind) in eligible)
                        {
                            var outcome = RepairEpub(note, kind, resolver, ref changed);
                            Count(outcome, ref verified, ref reanchored, ref stale);
                        }
                    }
                    break;

                case BookFileFormat.Pdf:
                    await using (var read = await storage.OpenBookFileAsync(book.Id, range: null, ct))
                    {
                        if (read is null)
                        {
                            changed |= MarkAllStale(eligible);
                            stale = eligible.Count;
                            break;
                        }

                        using var buffer = new MemoryStream();
                        await read.Content.CopyToAsync(buffer, ct);
                        buffer.Position = 0;
                        var pdf = PdfAnchorDocument.Read(buffer);
                        foreach (var (note, kind) in eligible)
                        {
                            var outcome = RepairPdf(note, kind, pdf, ref changed);
                            Count(outcome, ref verified, ref reanchored, ref stale);
                        }
                    }
                    break;

                case BookFileFormat.Audio:
                    var duration = book is AudioBookModel audio ? AlignmentAudioDuration.GetSeconds(audio) : null;
                    foreach (var (note, kind) in eligible)
                    {
                        var outcome = RepairAudio(note, kind, duration, ref changed);
                        Count(outcome, ref verified, ref reanchored, ref stale);
                    }
                    break;

                default:
                    changed |= MarkAllStale(eligible);
                    stale = eligible.Count;
                    break;
            }
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // A replacement must never leave a note claiming the old file's
            // place as verified. If the new file cannot be read, every reader
            // anchor waits for the reader.
            _logger.LogWarning(
                "Could not re-check note anchors for book {BookId} after a file replacement; exception type {ExceptionType}.",
                book.Id,
                exception.GetType().Name);
            changed |= MarkAllStale(eligible);
            stale = eligible.Count;
            verified = 0;
            reanchored = 0;
        }
        finally
        {
            if (tempPath is not null)
            {
                try { File.Delete(tempPath); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        if (changed)
            await db.SaveChangesAsync(ct);

        return new AnchorMaintenanceResult(verified, reanchored, stale);
    }

    /// <summary>
    /// Checks anchors another device wrote for one book: a Ruelle CFI counts
    /// paragraphs, so it can name the wrong element. Each note whose words are
    /// found gets the exact anchor and is verified. A note whose words are not
    /// found, or that cannot be checked, is left as it was. A quote saved
    /// without a place gets one the same way in an EPUB. The caller saves.
    /// Never throws for a book that cannot be read.
    /// </summary>
    internal async Task VerifyDeviceAnchorsAsync(
        Guid bookId,
        IReadOnlyList<(NoteModel Note, AnchorContext Context)> notes,
        CancellationToken ct)
    {
        string? tempPath = null;
        try
        {
            var info = await storage.GetBookFileInfoAsync(bookId, ct);
            var extension = Path.GetExtension(info?.FileName ?? string.Empty).ToLowerInvariant();
            var kind = extension switch
            {
                ".epub" => NoteAnchors.EpubCfi,
                ".pdf" => NoteAnchors.PdfPage,
                _ => null,
            };
            var eligible = notes
                .Where(item => item.Note.SourceAnchorKind == kind
                    || (kind == NoteAnchors.EpubCfi && FoundNoteLocation.LacksPlace(item.Note)))
                .ToList();
            if (kind is null || eligible.Count == 0)
                return;

            tempPath = await StageBookAsync(bookId, extension, ct);
            if (tempPath is null)
                return;

            await using var file = new FileStream(tempPath, FileMode.Open, FileAccess.Read, FileShare.Read);
            var changed = false;
            if (kind == NoteAnchors.EpubCfi)
            {
                using var archive = new ZipArchive(file, ZipArchiveMode.Read);
                var resolver = new EpubAnchorResolver(archive);
                foreach (var (note, context) in eligible)
                    PlaceEpub(note, kind, resolver, context, ref changed);
                return;
            }

            // Only the page the note names is read: a whole PDF takes too long
            // for a sync request.
            using var pdf = PdfDocument.Open(file);
            foreach (var (note, _) in eligible)
            {
                var words = EpubAnchorText.Visible(TextLigatures.Expand(note.SelectedText));
                if (words.Length > 0
                    && ParsePage(note.SourceAnchorValue) is { } page
                    && page <= pdf.NumberOfPages
                    && EpubAnchorText.Visible(PdfAnchorDocument.PageText(pdf, page))
                        .Contains(words, StringComparison.Ordinal))
                {
                    note.AnchorVerified = true;
                }
            }
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _logger.LogWarning(
                "Could not check device note anchors for book {BookId}; exception type {ExceptionType}.",
                bookId,
                exception.GetType().Name);
        }
        finally
        {
            if (tempPath is not null)
            {
                try { File.Delete(tempPath); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }

    private enum Outcome { Verified, Reanchored, Stale }

    private static void Count(Outcome outcome, ref int verified, ref int reanchored, ref int stale)
    {
        switch (outcome)
        {
            case Outcome.Verified: verified++; break;
            case Outcome.Reanchored: reanchored++; break;
            default: stale++; break;
        }
    }

    private static bool TryEffectiveAnchor(NoteModel note, out string kind)
    {
        var storedKind = note.SourceAnchorKind?.Trim().ToLowerInvariant() ?? string.Empty;
        if (NoteAnchors.IsReaderAnchorKind(storedKind))
        {
            kind = storedKind;
            return true;
        }

        if (LocationAnchor.FromLocation(note.CfiRange) is { } location
            && NoteAnchors.IsReaderAnchorKind(location.Kind))
        {
            kind = location.Kind;
            return true;
        }

        kind = string.Empty;
        return false;
    }

    private static BookFileFormat ResolveFormat(BookModel book, string? fileName)
    {
        var extension = Path.GetExtension(fileName ?? string.Empty).ToLowerInvariant();
        if (extension == ".epub") return BookFileFormat.Epub;
        if (extension == ".pdf") return BookFileFormat.Pdf;
        if (book is AudioBookModel
            || !string.IsNullOrWhiteSpace(book.FileDetails.TracksJson)
            || extension is ".mp3" or ".m4a" or ".m4b" or ".aac" or ".ogg" or ".oga" or ".opus" or ".flac" or ".wav")
        {
            return BookFileFormat.Audio;
        }
        return BookFileFormat.Other;
    }

    private async Task<string?> StageBookAsync(Guid bookId, string extension, CancellationToken ct)
    {
        await using var read = await storage.OpenBookFileAsync(bookId, range: null, ct);
        if (read is null)
            return null;
        var path = _scratch.CreateFilePath("nostos-anchor-repair", extension);
        try
        {
            await using (var staged = new FileStream(
                path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 128 * 1024, FileOptions.Asynchronous))
            {
                await read.Content.CopyToAsync(staged, ct);
            }
            return path;
        }
        catch
        {
            try { File.Delete(path); } catch { }
            throw;
        }
    }

    private bool MarkAllStale(IReadOnlyList<(NoteModel Note, string Kind)> eligible)
    {
        var changed = false;
        foreach (var (note, kind) in eligible)
            changed |= MarkStale(note, kind);
        return changed;
    }

    private static bool MarkStale(NoteModel note, string kind)
    {
        var changed = false;
        if (!string.Equals(note.SourceAnchorKind, kind, StringComparison.Ordinal))
        {
            note.SourceAnchorKind = kind;
            changed = true;
        }
        if (note.AnchorVerified)
        {
            note.AnchorVerified = false;
            changed = true;
        }
        // An old range must not keep painting or opening the words in the
        // replaced file; the old typed anchor stays as provenance only.
        if (note.CfiRange is not null)
        {
            note.CfiRange = null;
            changed = true;
        }
        return changed;
    }

    private static bool MarkVerified(NoteModel note, string kind)
    {
        var changed = false;
        if (!string.Equals(note.SourceAnchorKind, kind, StringComparison.Ordinal))
        {
            note.SourceAnchorKind = kind;
            changed = true;
        }
        if (!note.AnchorVerified)
        {
            note.AnchorVerified = true;
            changed = true;
        }
        return changed;
    }

    private static bool ApplyEpubAnchor(NoteModel note, EpubReanchor match)
    {
        note.SourceAnchorKind = NoteAnchors.EpubCfi;
        note.SourceAnchorValue = match.StartPointCfi;
        note.PassageEnd = note.IsPassage() ? match.EndPointCfi : null;
        note.CfiRange = note.IsPassage() ? null : match.RangeCfi;
        note.AnchorVerified = true;
        return true;
    }

    private static Outcome RepairEpub(
        NoteModel note,
        string kind,
        EpubAnchorResolver resolver,
        ref bool changed)
    {
        var outcome = PlaceEpub(note, kind, resolver, default, ref changed);
        if (outcome == Outcome.Stale)
            changed |= MarkStale(note, kind);
        return outcome;
    }

    /// <summary>Verifies or re-anchors one note. A stale outcome leaves the note as it was.</summary>
    private static Outcome PlaceEpub(
        NoteModel note,
        string kind,
        EpubAnchorResolver resolver,
        AnchorContext context,
        ref bool changed)
    {
        if (kind != NoteAnchors.EpubCfi)
        {
            return Outcome.Stale;
        }

        var storedVisible = EpubAnchorText.Visible(TextLigatures.Expand(note.SelectedText));
        if (note.IsPassage())
        {
            var start = note.SourceAnchorValue?.Trim();
            var end = note.PassageEnd?.Trim();
            var valid = !string.IsNullOrEmpty(start) && !string.IsNullOrEmpty(end)
                && resolver.TryResolveSpanText(start, end, out var extracted)
                && EpubAnchorText.MatchesExact(extracted, storedVisible);
            if (valid)
            {
                changed |= MarkVerified(note, kind);
                return Outcome.Verified;
            }

            if (storedVisible.Length > 0
                && resolver.TryFindUnique(storedVisible, out var match, context)
                && match.StartPointCfi is { Length: > 0 }
                && match.EndPointCfi is { Length: > 0 })
            {
                changed |= ApplyEpubAnchor(note, match);
                return Outcome.Reanchored;
            }

            return Outcome.Stale;
        }

        var cfi = note.CfiRange?.Trim();
        var anchor = note.SourceAnchorValue?.Trim();
        var validHighlight = false;
        if (!string.IsNullOrEmpty(cfi) && cfi.StartsWith("epubcfi(", StringComparison.Ordinal))
        {
            var isPoint = EpubAnchorResolver.StartPoint(cfi) == cfi;
            if (isPoint)
            {
                validHighlight = storedVisible.Length > 0
                    ? resolver.TryResolvePointStartingWith(cfi, storedVisible)
                    : resolver.TryResolveRangeText(cfi, out _);
            }
            else
            {
                validHighlight = resolver.TryResolveRangeText(cfi, out var extracted)
                    && EpubAnchorText.MatchesExact(extracted, storedVisible);
            }

            if (validHighlight)
            {
                var startPoint = EpubAnchorResolver.StartPoint(cfi);
                if (startPoint is { Length: > 0 } && !string.Equals(note.SourceAnchorValue, startPoint, StringComparison.Ordinal))
                {
                    note.SourceAnchorValue = startPoint;
                    changed = true;
                }
                changed |= MarkVerified(note, kind);
                return Outcome.Verified;
            }
        }
        else if (!string.IsNullOrEmpty(anchor) && anchor.StartsWith("epubcfi(", StringComparison.Ordinal))
        {
            if (storedVisible.Length > 0
                ? resolver.TryResolvePointStartingWith(anchor, storedVisible)
                : resolver.TryResolveRangeText(anchor, out _))
            {
                changed |= MarkVerified(note, kind);
                return Outcome.Verified;
            }
        }

        if (storedVisible.Length > 0 && resolver.TryFindUnique(storedVisible, out var unique, context))
        {
            if (unique.RangeCfi is not null || !unique.SpansSpineItems)
            {
                changed |= ApplyEpubAnchor(note, unique);
                return Outcome.Reanchored;
            }
        }

        return Outcome.Stale;
    }

    private static Outcome RepairPdf(
        NoteModel note,
        string kind,
        PdfAnchorDocument pdf,
        ref bool changed)
    {
        if (kind != NoteAnchors.PdfPage)
        {
            changed |= MarkStale(note, kind);
            return Outcome.Stale;
        }

        var storedVisible = EpubAnchorText.Visible(TextLigatures.Expand(note.SelectedText));
        if (note.IsPassage())
        {
            var startPage = ParsePage(note.SourceAnchorValue);
            var endPage = ParsePage(note.PassageEnd) ?? startPage;
            var valid = startPage is { } from && endPage is { } to && from <= to && to <= pdf.PageCount
                && (storedVisible.Length == 0 || pdf.TextContains(from, to, storedVisible));
            if (valid)
            {
                changed |= MarkVerified(note, kind);
                return Outcome.Verified;
            }

            if (storedVisible.Length > 0 && pdf.TryFindUnique(storedVisible, out var fromPage, out var toPage))
            {
                note.SourceAnchorKind = NoteAnchors.PdfPage;
                note.SourceAnchorValue = fromPage.ToString(CultureInfo.InvariantCulture);
                note.PassageEnd = toPage.ToString(CultureInfo.InvariantCulture);
                note.CfiRange = null;
                note.AnchorVerified = true;
                changed = true;
                return Outcome.Reanchored;
            }

            changed |= MarkStale(note, kind);
            return Outcome.Stale;
        }

        var page = ParsePage(note.SourceAnchorValue) ?? NoteAnchors.PageFromLocation(note.CfiRange);
        var validPage = page is { } number && number <= pdf.PageCount
            && (storedVisible.Length == 0 || pdf.PageContains(number, storedVisible));
        if (validPage)
        {
            if (page is { } foundPage && ParsePage(note.SourceAnchorValue) != foundPage)
            {
                note.SourceAnchorValue = foundPage.ToString(CultureInfo.InvariantCulture);
                changed = true;
            }
            changed |= MarkVerified(note, kind);
            return Outcome.Verified;
        }

        if (storedVisible.Length > 0 && pdf.TryFindUnique(storedVisible, out var start, out var end) && start == end)
        {
            note.SourceAnchorKind = NoteAnchors.PdfPage;
            note.SourceAnchorValue = start.ToString(CultureInfo.InvariantCulture);
            note.PassageEnd = null;
            note.CfiRange = NoteAnchors.PdfLocation(start);
            note.AnchorVerified = true;
            changed = true;
            return Outcome.Reanchored;
        }

        changed |= MarkStale(note, kind);
        return Outcome.Stale;
    }

    private static Outcome RepairAudio(
        NoteModel note,
        string kind,
        double? duration,
        ref bool changed)
    {
        if (kind != NoteAnchors.AudioTimestamp)
        {
            changed |= MarkStale(note, kind);
            return Outcome.Stale;
        }

        var start = ParseSeconds(note.SourceAnchorValue) ?? ParseSeconds(note.CfiRange);
        var valid = duration is > 0
            && start is { } from
            && from >= 0
            && from <= duration.Value;
        if (valid && note.IsPassage())
        {
            var end = ParseSeconds(note.PassageEnd);
            valid = end is { } to && to > start!.Value && to <= duration!.Value;
        }

        if (valid)
        {
            if (note.IsPassage() && ParseSeconds(note.SourceAnchorValue) is null)
            {
                note.SourceAnchorValue = start!.Value.ToString(CultureInfo.InvariantCulture);
                changed = true;
            }
            changed |= MarkVerified(note, kind);
            return Outcome.Verified;
        }

        changed |= MarkStale(note, kind);
        return Outcome.Stale;
    }

    private static int? ParsePage(string? value) =>
        int.TryParse(value?.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var page) && page > 0
            ? page
            : null;

    private static double? ParseSeconds(string? value) =>
        double.TryParse(value?.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var seconds)
        && double.IsFinite(seconds)
            ? seconds
            : null;

    private enum BookFileFormat { Other, Epub, Pdf, Audio }

    /// <summary>The new PDF's page texts, in the same placed-word order the
    /// book-text extractor reads them.</summary>
    private sealed class PdfAnchorDocument
    {
        private PdfAnchorDocument(int pageCount, IReadOnlyList<string> pageTexts)
        {
            PageCount = pageCount;
            PageTexts = pageTexts;
        }

        public int PageCount { get; }
        private IReadOnlyList<string> PageTexts { get; }

        public static PdfAnchorDocument Read(Stream source)
        {
            if (!source.CanSeek)
            {
                var buffer = new MemoryStream();
                source.CopyTo(buffer);
                buffer.Position = 0;
                source = buffer;
            }

            source.Position = 0;
            int pageCount;
            using (var probe = PdfDocument.Open(source))
                pageCount = probe.NumberOfPages;

            var texts = new string[pageCount];
            source.Position = 0;
            using (var document = PdfDocument.Open(source))
            {
                for (var number = 1; number <= pageCount; number++)
                    texts[number - 1] = PageText(document, number);
            }
            return new PdfAnchorDocument(pageCount, texts);
        }

        public static string PageText(PdfDocument document, int number)
        {
            var page = document.GetPage(number);
            return BookTextNormalization.Normalize(
                PdfReadingOrder.Compose(
                    page.GetWords()
                        .Select(word => new PlacedWord(
                            word.Text,
                            word.BoundingBox.Left,
                            word.BoundingBox.Right,
                            word.BoundingBox.Bottom,
                            word.BoundingBox.Height))
                        .ToList(),
                    page.CropBox.Bounds.Left,
                    page.CropBox.Bounds.Right));
        }

        public bool PageContains(int page, string storedVisible)
        {
            if (page < 1 || page > PageCount) return false;
            return EpubAnchorText.Visible(PageTexts[page - 1]).Contains(storedVisible, StringComparison.Ordinal);
        }

        public bool TextContains(int fromPage, int toPage, string storedVisible)
        {
            if (fromPage < 1 || toPage > PageCount || fromPage > toPage) return false;
            var builder = new StringBuilder();
            for (var page = fromPage; page <= toPage; page++)
                builder.Append(EpubAnchorText.Visible(PageTexts[page - 1]));
            return builder.ToString().Contains(storedVisible, StringComparison.Ordinal);
        }

        public bool TryFindUnique(string storedVisible, out int firstPage, out int lastPage)
        {
            firstPage = 0;
            lastPage = 0;
            var builder = new StringBuilder();
            var starts = new int[PageCount];
            for (var page = 1; page <= PageCount; page++)
            {
                starts[page - 1] = builder.Length;
                builder.Append(EpubAnchorText.Visible(PageTexts[page - 1]));
            }

            if (builder.Length == 0 || storedVisible.Length == 0)
                return false;
            var all = builder.ToString();
            var found = all.IndexOf(storedVisible, StringComparison.Ordinal);
            if (found < 0)
                return false;
            if (all.IndexOf(storedVisible, found + 1, StringComparison.Ordinal) >= 0)
                return false;

            firstPage = PageAt(starts, found);
            lastPage = PageAt(starts, found + storedVisible.Length - 1);
            return firstPage > 0 && lastPage > 0;
        }

        private static int PageAt(IReadOnlyList<int> starts, int index)
        {
            var page = 1;
            for (var i = 0; i < starts.Count; i++)
            {
                if (starts[i] <= index)
                    page = i + 1;
                else
                    break;
            }
            return page;
        }
    }
}
