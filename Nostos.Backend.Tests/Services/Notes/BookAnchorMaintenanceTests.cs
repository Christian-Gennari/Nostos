using System.IO.Compression;
using System.Text;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Data.Repositories;
using Nostos.Backend.Services;
using Nostos.Backend.Services.BookUpload;
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Tests.BookText;
using Nostos.Backend.Tests.Portability;
using Nostos.Backend.Tests.Support;
using Nostos.Product.BookText;
using Nostos.Product.Storage;
using Xunit;

namespace Nostos.Backend.Tests.Services.Notes;

/// <summary>
/// Replacing a book's file re-checks every reader anchor against the new
/// bytes (issue #1887): still-valid anchors stay verified, a unique new home
/// is found automatically, and the rest wait unverified for the reader to
/// re-pin them.
/// </summary>
public sealed class BookAnchorMaintenanceTests : IClassFixture<SqliteTestFixture>
{
    private readonly SqliteTestFixture _fixture;

    public BookAnchorMaintenanceTests(SqliteTestFixture fixture) => _fixture = fixture;

    // ------------------------------------------------------------------
    // EPUB
    // ------------------------------------------------------------------

    [Fact]
    public async Task Epub_replace_keeps_a_matching_anchor_and_follows_a_unique_move()
    {
        var chapter = (string paragraph) =>
            $"<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>T</title></head><body>{paragraph}</body></html>";
        var alpha = "Alpha unique sentence here.";
        var beta = "Beta stays put.";
        var oldEpub = Epub(chapter($"<p id=\"b\">{beta}</p><p id=\"a\">{alpha}</p>"));
        var newEpub = Epub(chapter($"<p id=\"b\">{beta}</p><p id=\"new\">Different opening words here.</p><p id=\"a\">{alpha}</p>"));
        var alphaCfi = "epubcfi(/6/2!/4/4,/1:0,/1:" + alpha.Length + ")";
        var betaCfi = "epubcfi(/6/2!/4/2,/1:0,/1:" + beta.Length + ")";

        await using var db = _fixture.CreateContext();
        var book = await SeedBookAsync(db, "old.epub");
        var alphaNote = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "epub_cfi", SourceAnchorValue: "epubcfi(/6/2!/4/4/1:0)", CfiRange: alphaCfi, SelectedText: alpha);
        var betaNote = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "epub_cfi", SourceAnchorValue: "epubcfi(/6/2!/4/2/1:0)", CfiRange: betaCfi, SelectedText: beta);
        var storage = new MutableBookStorage(oldEpub, "book.epub");
        var service = CreateService(db, storage);

        var first = await service.RepairAfterFileReplaceAsync(book);
        first.Verified.Should().Be(2);
        first.Reanchored.Should().Be(0);
        first.MarkedStale.Should().Be(0);

        storage.Replace(newEpub, "book.epub");
        var second = await service.RepairAfterFileReplaceAsync(book);

        second.Verified.Should().Be(1, "Beta's anchor still resolves to its own words");
        second.Reanchored.Should().Be(1, "Alpha's words moved to exactly one place");
        second.MarkedStale.Should().Be(0);
        db.ChangeTracker.Clear();
        var storedAlpha = await db.Notes.SingleAsync(n => n.Id == alphaNote.Id);
        var storedBeta = await db.Notes.SingleAsync(n => n.Id == betaNote.Id);
        storedAlpha.AnchorVerified.Should().BeTrue();
        storedAlpha.CfiRange.Should().NotBe(alphaCfi);
        storedAlpha.CfiRange.Should().Contain("/4/6[a],");
        storedAlpha.SourceAnchorValue.Should().Be("epubcfi(/6/2!/4/6[a]/1:0)");
        storedBeta.AnchorVerified.Should().BeTrue();
        storedBeta.CfiRange.Should().Be(betaCfi);
        NoteAnchors.NeedsRepin(storedAlpha).Should().BeFalse();
        RangeText(storage.Bytes, storedAlpha.CfiRange!).Should().Be(EpubAnchorText.Visible(alpha));
    }

    [Fact]
    public async Task Epub_replace_marks_ambiguous_and_missing_anchors_unverified()
    {
        var chapter = (string paragraph) =>
            $"<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>T</title></head><body>{paragraph}</body></html>";
        var moved = "A sentence that appears twice in the new edition.";
        var missing = "A sentence that was deleted.";
        var oldEpub = Epub(chapter($"<p>{moved}</p><p>{missing}</p>"));
        var newEpub = Epub(chapter($"<p>Changed first words.</p><p>{moved}</p>"), chapter($"<p>{moved}</p>"));
        var movedCfi = "epubcfi(/6/2!/4/2,/1:0,/1:" + moved.Length + ")";
        var missingCfi = "epubcfi(/6/2!/4/4,/1:0,/1:" + missing.Length + ")";

        await using var db = _fixture.CreateContext();
        var book = await SeedBookAsync(db, "old.epub");
        var ambiguous = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "epub_cfi", SourceAnchorValue: "epubcfi(/6/2!/4/2/1:0)", CfiRange: movedCfi, SelectedText: moved);
        var missingNote = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "epub_cfi", SourceAnchorValue: "epubcfi(/6/2!/4/4/1:0)", CfiRange: missingCfi, SelectedText: missing);
        var storage = new MutableBookStorage(oldEpub, "book.epub");
        var service = CreateService(db, storage);

        storage.Replace(newEpub, "book.epub");
        var result = await service.RepairAfterFileReplaceAsync(book);

        result.MarkedStale.Should().Be(2);
        result.Reanchored.Should().Be(0);
        db.ChangeTracker.Clear();
        var storedAmbiguous = await db.Notes.SingleAsync(n => n.Id == ambiguous.Id);
        var storedMissing = await db.Notes.SingleAsync(n => n.Id == missingNote.Id);
        storedAmbiguous.AnchorVerified.Should().BeFalse();
        storedAmbiguous.CfiRange.Should().BeNull("the old range must not paint the wrong words");
        storedMissing.AnchorVerified.Should().BeFalse();
        storedMissing.CfiRange.Should().BeNull();
        NoteAnchors.NeedsRepin(storedAmbiguous).Should().BeTrue();
        NoteAnchors.NeedsRepin(storedMissing).Should().BeTrue();
    }

    [Fact]
    public async Task Epub_passage_is_checked_by_both_ends_and_reanchored_when_unique()
    {
        var chapter = (string paragraph) =>
            $"<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>T</title></head><body>{paragraph}</body></html>";
        var passage = "First part of the passage. Second part of the passage.";
        var oldEpub = Epub(chapter($"<p>{passage}</p>"));
        var newEpub = Epub(chapter($"<p>Inserted opening.</p><p>{passage}</p>"));
        var start = "epubcfi(/6/2!/4/2/1:0)";
        var end = "epubcfi(/6/2!/4/2/1:" + passage.Length + ")";

        await using var db = _fixture.CreateContext();
        var book = await SeedBookAsync(db, "old.epub");
        var note = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "epub_cfi", SourceAnchorValue: start, PassageEnd: end, SelectedText: passage,
            Kind: NoteKinds.Passage, PassageTitle: "Kept passage");
        var storage = new MutableBookStorage(oldEpub, "book.epub");
        var service = CreateService(db, storage);

        storage.Replace(newEpub, "book.epub");
        var result = await service.RepairAfterFileReplaceAsync(book);

        result.Reanchored.Should().Be(1);
        db.ChangeTracker.Clear();
        var stored = await db.Notes.SingleAsync(n => n.Id == note.Id);
        stored.AnchorVerified.Should().BeTrue();
        stored.CfiRange.Should().BeNull("passages are not painted as highlights");
        stored.SourceAnchorValue.Should().Be("epubcfi(/6/2!/4/4/1:0)");
        stored.PassageEnd.Should().Be("epubcfi(/6/2!/4/4/1:" + passage.Length + ")");
    }

    // ------------------------------------------------------------------
    // PDF
    // ------------------------------------------------------------------

    [Fact]
    public async Task Pdf_replace_keeps_valid_page_moves_unique_text_and_unverifies_the_rest()
    {
        var pdf = BookTextFixtureFactory.CreatePdf().Bytes;
        await using var db = _fixture.CreateContext();
        var book = await SeedBookAsync(db, "book.pdf");
        var valid = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "pdf_page", SourceAnchorValue: "1", SelectedText: "CHAPTER ONE",
            CfiRange: NoteAnchors.PdfLocation(1));
        var moved = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "pdf_page", SourceAnchorValue: "1", SelectedText: "CHAPTER TWO",
            CfiRange: NoteAnchors.PdfLocation(1));
        var ambiguous = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "pdf_page", SourceAnchorValue: "3", SelectedText: "A repeated sentence appears here.",
            CfiRange: NoteAnchors.PdfLocation(3));
        var missing = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "pdf_page", SourceAnchorValue: "1", SelectedText: "These words are not printed.",
            CfiRange: NoteAnchors.PdfLocation(1));
        var storage = new MutableBookStorage(pdf, "book.pdf");
        var service = CreateService(db, storage);

        var result = await service.RepairAfterFileReplaceAsync(book);

        result.Verified.Should().Be(1);
        result.Reanchored.Should().Be(1);
        result.MarkedStale.Should().Be(2);
        db.ChangeTracker.Clear();
        (await db.Notes.SingleAsync(n => n.Id == valid.Id)).AnchorVerified.Should().BeTrue();
        var storedMoved = await db.Notes.SingleAsync(n => n.Id == moved.Id);
        storedMoved.AnchorVerified.Should().BeTrue();
        storedMoved.SourceAnchorValue.Should().Be("4");
        storedMoved.CfiRange.Should().Be(NoteAnchors.PdfLocation(4));
        var storedAmbiguous = await db.Notes.SingleAsync(n => n.Id == ambiguous.Id);
        storedAmbiguous.AnchorVerified.Should().BeFalse();
        storedAmbiguous.CfiRange.Should().BeNull();
        var storedMissing = await db.Notes.SingleAsync(n => n.Id == missing.Id);
        storedMissing.AnchorVerified.Should().BeFalse();
        storedMissing.CfiRange.Should().BeNull();
    }

    // ------------------------------------------------------------------
    // Audio
    // ------------------------------------------------------------------

    [Fact]
    public async Task Audio_replace_verifies_timestamps_against_the_new_duration()
    {
        await using var db = _fixture.CreateContext();
        var book = await SeedAudioBookAsync(db, "00:01:00", "book.mp3");
        var inside = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "audio_timestamp", SourceAnchorValue: "30", CfiRange: "30", SelectedText: null);
        var after = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "audio_timestamp", SourceAnchorValue: "75", CfiRange: "75", SelectedText: null);
        var insideClip = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "audio_timestamp", SourceAnchorValue: "20", PassageEnd: "50", SelectedText: null,
            Kind: NoteKinds.Passage, PassageTitle: "Clip");
        var afterClip = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "audio_timestamp", SourceAnchorValue: "50", PassageEnd: "75", SelectedText: null,
            Kind: NoteKinds.Passage, PassageTitle: "Too long");
        var storage = new MutableBookStorage([1, 2, 3], "book.mp3");
        var service = CreateService(db, storage);

        var result = await service.RepairAfterFileReplaceAsync(book);

        result.Verified.Should().Be(2);
        result.MarkedStale.Should().Be(2);
        db.ChangeTracker.Clear();
        (await db.Notes.SingleAsync(n => n.Id == inside.Id)).AnchorVerified.Should().BeTrue();
        var storedAfter = await db.Notes.SingleAsync(n => n.Id == after.Id);
        storedAfter.AnchorVerified.Should().BeFalse();
        storedAfter.CfiRange.Should().BeNull();
        (await db.Notes.SingleAsync(n => n.Id == insideClip.Id)).AnchorVerified.Should().BeTrue();
        (await db.Notes.SingleAsync(n => n.Id == afterClip.Id)).AnchorVerified.Should().BeFalse();
    }

    [Fact]
    public async Task Book_file_commit_runs_anchor_repair_after_saving_the_replacement()
    {
        var chapter = (string paragraph) =>
            $"<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>T</title></head><body>{paragraph}</body></html>";
        var alpha = "Alpha unique sentence here.";
        var oldEpub = Epub(chapter($"<p>{alpha}</p>"));
        var newEpub = Epub(chapter($"<p>New opening.</p><p>{alpha}</p>"));
        var cfi = "epubcfi(/6/2!/4/2,/1:0,/1:" + alpha.Length + ")";

        await using var db = _fixture.CreateContext();
        var book = await SeedBookAsync(db, "book.epub");
        var note = await SeedNoteAsync(db, book.Id,
            SourceAnchorKind: "epub_cfi", SourceAnchorValue: "epubcfi(/6/2!/4/2/1:0)", CfiRange: cfi, SelectedText: alpha);
        var storage = new MutableBookStorage(oldEpub, "book.epub");
        var repo = new BookRepository(db);
        var anchors = CreateService(db, storage);
        var commit = new BookFileCommit(
            repo,
            storage,
            new MediaMetadataService(NullLogger<MediaMetadataService>.Instance),
            new NoOpBookTextIngestionScheduler(),
            trackStorage: null,
            anchorMaintenance: anchors);

        await commit.CommitStreamAsync(book, () => new MemoryStream(newEpub), "new.epub", CancellationToken.None);

        db.ChangeTracker.Clear();
        var stored = await db.Notes.SingleAsync(n => n.Id == note.Id);
        stored.AnchorVerified.Should().BeTrue();
        stored.SourceAnchorValue.Should().Be("epubcfi(/6/2!/4/4/1:0)");
        stored.CfiRange.Should().Be("epubcfi(/6/2!/4/4,/1:0,/1:" + alpha.Length + ")");
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private BookAnchorMaintenanceService CreateService(NostosDbContext db, MutableBookStorage storage)
    {
        var root = Path.Combine(Path.GetTempPath(), $"nostos-anchor-test-{Guid.NewGuid():N}");
        var scratch = new RecordingProductScratchStorage(root);
        return new BookAnchorMaintenanceService(db, storage, scratch);
    }

    private static async Task<TBook> SeedBookAsync<TBook>(NostosDbContext db, string fileName)
        where TBook : BookModel, new()
    {
        var work = new WorkModel { Id = Guid.NewGuid(), Title = "Anchored Book", Author = "A Writer" };
        db.Works.Add(work);
        await db.SaveChangesAsync();
        var book = new TBook
        {
            Id = Guid.NewGuid(),
            Title = "Anchored Book",
            Author = "A Writer",
            WorkId = work.Id,
            FileDetails = new FileInfoDetails { HasFile = true, FileName = fileName },
        };
        db.Books.Add(book);
        await db.SaveChangesAsync();
        return book;
    }

    private static Task<EBookModel> SeedBookAsync(NostosDbContext db, string fileName) =>
        SeedBookAsync<EBookModel>(db, fileName);

    private static Task<AudioBookModel> SeedAudioBookAsync(NostosDbContext db, string duration, string fileName) =>
        SeedBookWithDurationAsync(db, duration, fileName);

    private static async Task<AudioBookModel> SeedBookWithDurationAsync(
        NostosDbContext db, string duration, string fileName)
    {
        var work = new WorkModel { Id = Guid.NewGuid(), Title = "Spoken Book", Author = "A Writer" };
        db.Works.Add(work);
        await db.SaveChangesAsync();
        var book = new AudioBookModel
        {
            Id = Guid.NewGuid(),
            Title = "Spoken Book",
            Author = "A Writer",
            WorkId = work.Id,
            Duration = duration,
            FileDetails = new FileInfoDetails { HasFile = true, FileName = fileName },
        };
        db.Books.Add(book);
        await db.SaveChangesAsync();
        return book;
    }

    private static async Task<NoteModel> SeedNoteAsync(
        NostosDbContext db,
        Guid bookId,
        string SourceAnchorKind,
        string SourceAnchorValue,
        string? SelectedText,
        string? CfiRange = null,
        string? PassageEnd = null,
        string? Kind = null,
        string? PassageTitle = null)
    {
        var note = new NoteModel
        {
            Id = Guid.NewGuid(),
            BookId = bookId,
            Content = "a thought",
            SelectedText = SelectedText,
            CfiRange = CfiRange,
            SourceAnchorKind = SourceAnchorKind,
            SourceAnchorValue = SourceAnchorValue,
            PassageEnd = PassageEnd,
            Kind = Kind ?? NoteKinds.Note,
            PassageTitle = PassageTitle,
            AnchorVerified = true,
            CreatedAt = DateTime.UtcNow,
        };
        db.Notes.Add(note);
        await db.SaveChangesAsync();
        return note;
    }

    private static string? RangeText(byte[] epubBytes, string rangeCfi)
    {
        using var stream = new MemoryStream(epubBytes);
        using var archive = new ZipArchive(stream, ZipArchiveMode.Read);
        var resolver = new EpubAnchorResolver(archive);
        return resolver.TryResolveRangeText(rangeCfi, out var text) ? EpubAnchorText.Visible(text) : null;
    }

    private sealed class MutableBookStorage(byte[] bytes, string fileName) : DelegatingBookAssetStorage
    {
        public byte[] Bytes { get; private set; } = bytes;
        public string FileName { get; private set; } = fileName;

        public void Replace(byte[] newBytes, string newFileName)
        {
            Bytes = newBytes;
            FileName = newFileName;
        }

        public override Task<StoredAssetInfo?> GetBookFileInfoAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(Info());

        public override Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetRead?>(new StoredAssetRead(Info(), new MemoryStream(Bytes)));

        public override Task<string> SaveBookFileAsync(Guid bookId, Stream content, string fileName, CancellationToken ct = default)
        {
            using var buffer = new MemoryStream();
            content.CopyTo(buffer);
            Bytes = buffer.ToArray();
            FileName = $"book{Path.GetExtension(fileName)}";
            return Task.FromResult(FileName);
        }

        private StoredAssetInfo Info() =>
            new(FileName, "application/octet-stream", Bytes.Length, "etag", DateTimeOffset.UnixEpoch);
    }

    private static byte[] Epub(params string[] chapters)
    {
        var manifest = new StringBuilder();
        var spine = new StringBuilder();
        var files = new List<(string Path, string Text)>();
        for (var i = 0; i < chapters.Length; i++)
        {
            var id = $"c{i + 1}";
            var href = $"chapter-{i + 1}.xhtml";
            manifest.Append($"<item id=\"{id}\" href=\"{href}\" media-type=\"application/xhtml+xml\"/>");
            spine.Append($"<itemref idref=\"{id}\"/>");
            files.Add(($"OEBPS/{href}", chapters[i]));
        }

        var package = $"""
            <?xml version="1.0" encoding="UTF-8"?>
            <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
              <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
                <dc:identifier id="id">urn:uuid:00000000-0000-0000-0000-00000000a11c</dc:identifier>
                <dc:title>Anchor Book</dc:title>
                <dc:language>en</dc:language>
              </metadata>
              <manifest>{manifest}</manifest>
              <spine>{spine}</spine>
            </package>
            """;
        const string container = """
            <?xml version="1.0" encoding="UTF-8"?>
            <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
              <rootfiles><rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles>
            </container>
            """;

        using var output = new MemoryStream();
        using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
        {
            // A fixed timestamp keeps the two generated files deterministic.
            void Add(string path, string text)
            {
                var entry = archive.CreateEntry(path, CompressionLevel.Optimal);
                entry.LastWriteTime = new DateTimeOffset(1980, 1, 1, 0, 0, 0, TimeSpan.Zero);
                using var writer = new StreamWriter(entry.Open(), new UTF8Encoding(false));
                writer.Write(text);
            }
            Add("mimetype", "application/epub+zip");
            Add("META-INF/container.xml", container);
            Add("OEBPS/package.opf", package);
            foreach (var (path, text) in files)
                Add(path, text);
        }
        return output.ToArray();
    }
}
