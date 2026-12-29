using Nostos.Backend.Services.Notes;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Integrations.Mcp;
using Nostos.Backend.Services;
using Nostos.Backend.Tests.Portability;
using Nostos.Backend.Tests.Support;
using Xunit;

namespace Nostos.Backend.Tests.Mcp;

/// <summary>Issue #1952: naming chapters must not cost a file read per note.</summary>
public sealed class McpChaptersTests
{
    private static readonly McpNotePlace Verified =
        new("epub_cfi", "epubcfi(/6/2!/4/2/1:0)", true, "epubcfi(/6/2!/4/2,/1:0,/1:1)", HasQuote: true, IsPassage: false);

    private readonly CountingStorage _storage = new();
    private readonly EpubChapterCache _cache = new();

    private McpChapters Request() => new(_storage, _cache, NullLogger<McpChapters>.Instance);

    [Fact]
    public async Task A_book_is_read_once_for_all_its_notes_and_again_only_when_its_file_changes()
    {
        var book = Guid.NewGuid();
        var request = Request();
        for (var i = 0; i < 50; i++)
            (await request.ChapterAsync(book, Verified, default)).Should().Be("One");
        (_storage.Infos, _storage.Opens).Should().Be((1, 1));

        (await Request().ChapterAsync(book, Verified, default)).Should().Be("One");
        (_storage.Infos, _storage.Opens).Should().Be((2, 1), "the next request checks the version and uses the cache");

        _storage.Tag = "replaced";
        _storage.Title = "Another";
        (await Request().ChapterAsync(book, Verified, default)).Should().Be("Another");
        _storage.Opens.Should().Be(2);
    }

    [Fact]
    public async Task A_note_with_no_certain_epub_place_touches_no_storage()
    {
        McpNotePlace[] uncertain =
        [
            Verified with { Verified = false },
            Verified with { Kind = "unknown" },
            Verified with { Kind = "koreader_xpointer" },
            Verified with { CfiRange = null },
            Verified with { CfiRange = null, HasQuote = false, Value = null },
        ];
        foreach (var place in uncertain)
            (await Request().ChapterAsync(Guid.NewGuid(), place, default)).Should().BeNull();
        (_storage.Infos, _storage.Opens).Should().Be((0, 0));
    }

    [Fact]
    public async Task A_passage_is_placed_by_its_start() =>
        (await Request().ChapterAsync(Guid.NewGuid(), Verified with { CfiRange = null, IsPassage = true }, default)).Should().Be("One");

    [Fact]
    public async Task One_request_reads_a_bounded_number_of_files()
    {
        var request = Request();
        var books = Enumerable.Range(0, McpChapters.MaxFilesRead + 3).Select(_ => Guid.NewGuid()).ToList();
        var named = 0;
        foreach (var book in books)
            named += await request.ChapterAsync(book, Verified, default) is null ? 0 : 1;
        named.Should().Be(McpChapters.MaxFilesRead);
        _storage.Opens.Should().Be(McpChapters.MaxFilesRead);
    }

    [Fact]
    public async Task A_file_too_large_or_unreadable_leaves_the_chapter_out()
    {
        _storage.Length = McpChapters.MaxFileBytes + 1;
        (await Request().ChapterAsync(Guid.NewGuid(), Verified, default)).Should().BeNull();
        _storage.Opens.Should().Be(0);

        _storage.Length = 1;
        _storage.Fails = true;
        (await Request().ChapterAsync(Guid.NewGuid(), Verified, default)).Should().BeNull();
    }

    private sealed class CountingStorage : DelegatingBookAssetStorage
    {
        public int Infos { get; private set; }
        public int Opens { get; private set; }
        public string Tag { get; set; } = "first";
        public string Title { get; set; } = "One";
        public long Length { get; set; } = 1;
        public bool Fails { get; set; }

        private StoredAssetInfo Info => new("book.epub", "application/epub+zip", Length, Tag, DateTimeOffset.UnixEpoch);

        public override Task<StoredAssetInfo?> GetBookFileInfoAsync(Guid bookId, CancellationToken ct = default)
        {
            Infos++;
            return Task.FromResult<StoredAssetInfo?>(Info);
        }

        public override Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default)
        {
            Opens++;
            if (Fails) throw new HttpRequestException("storage is away");
            return Task.FromResult<StoredAssetRead?>(new StoredAssetRead(
                Info, new MemoryStream(TestEpub.Build([("c.xhtml", "<p>a</p>")], $"<li><a href=\"c.xhtml\">{Title}</a></li>"))));
        }
    }
}
