using FluentAssertions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Tests.Support;
using Nostos.Product.BookText;
using Xunit;

namespace Nostos.Backend.Tests.Services.Notes;

/// <summary>
/// Lexical note search (issue #1619): what a phrase finds, which hit comes
/// first, and the page bound the search box shares with every other list.
/// </summary>
public sealed class NoteSearchServiceTests : IClassFixture<SqliteTestFixture>
{
    private readonly SqliteTestFixture _fixture;

    public NoteSearchServiceTests(SqliteTestFixture fixture) => _fixture = fixture;

    [Fact]
    public async Task A_word_in_the_body_finds_the_note()
    {
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath());
        var book = await h.SeedBookAsync<EBookModel>("A Book", author: null);
        var note = await h.SeedNoteAsync(book.Id, "reading about the will");

        var hits = await h.Search.SearchAsync("will", 50);

        hits.Should().ContainSingle().Which.Id.Should().Be(note.Id);
    }

    [Fact]
    public async Task The_note_holding_every_word_comes_first()
    {
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath());
        var schopenhauer = await h.SeedBookAsync<EBookModel>("The World as Will and Representation", author: "Arthur Schopenhauer");
        var other = await h.SeedBookAsync<EBookModel>("Notebook", author: null);
        var both = await h.SeedNoteAsync(schopenhauer.Id, "the will is not free");
        await h.SeedNoteAsync(other.Id, "will power in a notebook");

        var hits = await h.Search.SearchAsync("schopenhauer will", 50);

        hits.Should().HaveCountGreaterThanOrEqualTo(2);
        hits[0].Id.Should().Be(both.Id);
    }

    [Fact]
    public async Task A_search_page_is_bounded_even_when_the_caller_asks_for_none()
    {
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath());
        var book = await h.SeedBookAsync<EBookModel>("A Book", author: null);
        await h.SeedNoteAsync(book.Id, "will one");
        await h.SeedNoteAsync(book.Id, "will two");
        await h.SeedNoteAsync(book.Id, "will three");

        var hits = await h.Search.SearchAsync("will", limit: 0);

        hits.Should().ContainSingle();
    }

    [Fact]
    public async Task An_empty_query_finds_nothing()
    {
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath());
        var book = await h.SeedBookAsync<EBookModel>("A Book", author: null);
        await h.SeedNoteAsync(book.Id, "a note");

        (await h.Search.SearchAsync("   ", 50)).Should().BeEmpty();
    }

    [Fact]
    public async Task Book_ids_narrow_the_search_to_those_editions()
    {
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath());
        var kept = await h.SeedBookAsync<EBookModel>("Kept", author: null);
        var other = await h.SeedBookAsync<EBookModel>("Other", author: null);
        var hit = await h.SeedNoteAsync(kept.Id, "about the will");
        await h.SeedNoteAsync(other.Id, "about the will too");

        var hits = await h.Search.SearchAsync("will", 50, [kept.Id]);

        hits.Should().ContainSingle().Which.Id.Should().Be(hit.Id);
    }

    [Fact]
    public async Task Notes_filed_under_a_matching_topic_are_included_without_text_match()
    {
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath());
        var book = await h.SeedBookAsync<EBookModel>("The Salt Meridian", author: null);
        var topicTagged = await h.SeedNoteAsync(
            book.Id,
            "The keeper trims each wick at dusk and climbs to the gallery once at midnight.");
        var textMatched = await h.SeedNoteAsync(
            book.Id,
            "Repair philosophy: attention first, tools second.");
        var distractor = await h.SeedNoteAsync(
            book.Id,
            "A quick note on boat varnish and cedar planks.");

        var topic = new TopicModel { Id = Guid.NewGuid(), Topic = "Attention" };
        h.Db.Topics.Add(topic);
        h.Db.NoteTopics.Add(new NoteTopicModel { NoteId = topicTagged.Id, TopicId = topic.Id });
        await h.Db.SaveChangesAsync();

        var directHits = await h.Search.SearchAsync("attention", 50);
        directHits.Select(hit => hit.Id).Should().BeEquivalentTo([textMatched.Id, topicTagged.Id]);
        directHits.Select(hit => hit.Id).Should().NotContain(distractor.Id);

        var questionHits = await h.Search.SearchAsync("What did I note about attention?", 50);
        questionHits.Select(hit => hit.Id).Should().Contain([textMatched.Id, topicTagged.Id]);
    }

    [Fact]
    public async Task Include_context_populates_surrounding_sentences_for_indexed_books_only()
    {
        var sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        var version = BookTextArtifactSchema.CurrentExtractorVersion;
        var index = new StubBookTextIndex();
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath(), bookTextIndex: index);

        var ebook = await h.SeedBookAsync<EBookModel>("The Will", author: "Arthur Schopenhauer");
        var paper = await h.SeedBookAsync<PhysicalBookModel>("Paper Notes", author: "Arthur Schopenhauer");

        var ebookText = "Before the will quote. Every true act of his will is a movement of his body. After the will quote.";
        index.SeedReady(ebook.Id, new BookTextIndexedChunk(
            Guid.NewGuid(),
            ebook.Id,
            sha,
            version,
            BookTextSourceFormat.Epub,
            0,
            ebookText,
            [],
            [new BookTextSourceSegment(0, ebookText.Length, new EpubBookTextSourceLocator(0, "ch1.xhtml"))]));

        var ebookNote = new NoteModel
        {
            Id = Guid.NewGuid(),
            BookId = ebook.Id,
            Content = "will note",
            SelectedText = "Every true act of his will is a movement of his body.",
            CreatedAt = DateTime.UtcNow,
        };
        var paperNote = new NoteModel
        {
            Id = Guid.NewGuid(),
            BookId = paper.Id,
            Content = "paper will note",
            SelectedText = "Another remark about will in a paper book.",
            CreatedAt = DateTime.UtcNow,
        };
        h.Db.Notes.AddRange(ebookNote, paperNote);
        await h.Db.SaveChangesAsync();

        var withoutContext = await h.Search.SearchAsync("will", 20, includeContext: false);
        withoutContext.Should().OnlyContain(hit => hit.ContextBefore == null && hit.ContextAfter == null);

        var withContext = await h.Search.SearchAsync("will", 20, includeContext: true);
        var ebookHit = withContext.Single(hit => hit.Id == ebookNote.Id);
        ebookHit.ContextBefore.Should().Be("Before the will quote.");
        ebookHit.ContextAfter.Should().Be("After the will quote.");

        var paperHit = withContext.Single(hit => hit.Id == paperNote.Id);
        paperHit.ContextBefore.Should().BeNull();
        paperHit.ContextAfter.Should().BeNull();
    }

    [Fact]
    public async Task Search_still_returns_hits_when_context_index_throws()
    {
        var index = new ThrowingBookTextIndex();
        using var h = new NoteServiceTestContext(_fixture.CreateDatabasePath(), bookTextIndex: index);
        var book = await h.SeedBookAsync<EBookModel>("The Will", author: null);
        var note = new NoteModel
        {
            Id = Guid.NewGuid(),
            BookId = book.Id,
            Content = "about the will",
            SelectedText = "Every true act of his will is a movement of his body.",
            CreatedAt = DateTime.UtcNow,
        };
        h.Db.Notes.Add(note);
        await h.Db.SaveChangesAsync();

        var hits = await h.Search.SearchAsync("will", 20, includeContext: true);

        hits.Should().ContainSingle();
        hits[0].Id.Should().Be(note.Id);
        hits[0].ContextBefore.Should().BeNull();
        hits[0].ContextAfter.Should().BeNull();
    }

    private sealed class StubBookTextIndex : IBookTextIndex
    {
        private readonly Dictionary<Guid, List<BookTextIndexedChunk>> _chunksByBook = [];

        public void SeedReady(Guid bookId, params BookTextIndexedChunk[] chunks) =>
            _chunksByBook[bookId] = chunks.ToList();

        public Task EnsureSchemaAsync(CancellationToken ct = default) => Task.CompletedTask;
        public Task ScheduleAsync(Guid bookId, string sourceFileName, BookTextSourceFormat format, CancellationToken ct = default) => Task.CompletedTask;
        public Task<BookTextIngestionWork?> TryClaimNextAsync(TimeSpan staleAfter, CancellationToken ct = default) => Task.FromResult<BookTextIngestionWork?>(null);
        public Task<bool> ReplaceReadyAsync(BookTextSourceRevision revision, IReadOnlyList<BookTextIndexedChunk> chunks, long characterCount, int expectedAttempt, CancellationToken ct = default) => Task.FromResult(false);
        public Task<bool> MarkFailedAsync(Guid bookId, string errorCode, string errorMessage, bool unsupported, int expectedAttempt, CancellationToken ct = default) => Task.FromResult(false);
        public Task DeleteBookAsync(Guid bookId, CancellationToken ct = default) => Task.CompletedTask;

        public Task<BookTextIngestionState?> GetStateAsync(Guid bookId, CancellationToken ct = default)
        {
            if (!_chunksByBook.TryGetValue(bookId, out var chunks) || chunks.Count == 0)
                return Task.FromResult<BookTextIngestionState?>(null);
            var first = chunks[0];
            return Task.FromResult<BookTextIngestionState?>(new BookTextIngestionState(
                bookId,
                BookTextIngestionStatus.Ready,
                "book.epub",
                first.Format,
                first.SourceSha256,
                first.ExtractorVersion,
                null,
                null,
                1,
                chunks.Count,
                chunks.Sum(c => (long)c.Text.Length),
                DateTime.UtcNow));
        }

        public Task<IReadOnlyList<BookTextSearchHit>> SearchAsync(
            string query, IReadOnlyList<Guid> bookIds, int maxCandidates, CancellationToken ct = default)
        {
            var terms = query.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            var hits = bookIds
                .Where(_chunksByBook.ContainsKey)
                .SelectMany(id => _chunksByBook[id])
                .Where(chunk => terms.Any(term => chunk.Text.Contains(term, StringComparison.OrdinalIgnoreCase)))
                .Take(maxCandidates)
                .Select(chunk => new BookTextSearchHit(chunk, 1.0))
                .ToList();
            return Task.FromResult<IReadOnlyList<BookTextSearchHit>>(hits);
        }

        public Task<IReadOnlyList<BookTextIndexedChunk>> GetNeighborsAsync(
            Guid bookId, string sourceSha256, string extractorVersion, int ordinal, int radius, CancellationToken ct = default)
        {
            if (!_chunksByBook.TryGetValue(bookId, out var chunks))
                return Task.FromResult<IReadOnlyList<BookTextIndexedChunk>>([]);
            return Task.FromResult<IReadOnlyList<BookTextIndexedChunk>>(chunks
                .Where(chunk => chunk.SourceSha256 == sourceSha256
                    && chunk.ExtractorVersion == extractorVersion
                    && Math.Abs(chunk.Ordinal - ordinal) <= radius)
                .OrderBy(chunk => chunk.Ordinal)
                .ToList());
        }
    }

    private sealed class ThrowingBookTextIndex : IBookTextIndex
    {
        private const string Sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

        public Task EnsureSchemaAsync(CancellationToken ct = default) => Task.CompletedTask;
        public Task ScheduleAsync(Guid bookId, string sourceFileName, BookTextSourceFormat format, CancellationToken ct = default) => Task.CompletedTask;
        public Task<BookTextIngestionWork?> TryClaimNextAsync(TimeSpan staleAfter, CancellationToken ct = default) => Task.FromResult<BookTextIngestionWork?>(null);
        public Task<bool> ReplaceReadyAsync(BookTextSourceRevision revision, IReadOnlyList<BookTextIndexedChunk> chunks, long characterCount, int expectedAttempt, CancellationToken ct = default) => Task.FromResult(false);
        public Task<bool> MarkFailedAsync(Guid bookId, string errorCode, string errorMessage, bool unsupported, int expectedAttempt, CancellationToken ct = default) => Task.FromResult(false);
        public Task DeleteBookAsync(Guid bookId, CancellationToken ct = default) => Task.CompletedTask;

        public Task<BookTextIngestionState?> GetStateAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<BookTextIngestionState?>(new BookTextIngestionState(
                bookId,
                BookTextIngestionStatus.Ready,
                "book.epub",
                BookTextSourceFormat.Epub,
                Sha,
                BookTextArtifactSchema.CurrentExtractorVersion,
                null,
                null,
                1,
                1,
                100,
                DateTime.UtcNow));

        public Task<IReadOnlyList<BookTextSearchHit>> SearchAsync(
            string query, IReadOnlyList<Guid> bookIds, int maxCandidates, CancellationToken ct = default) =>
            throw new InvalidOperationException("Simulated book-text index failure.");

        public Task<IReadOnlyList<BookTextIndexedChunk>> GetNeighborsAsync(
            Guid bookId, string sourceSha256, string extractorVersion, int ordinal, int radius, CancellationToken ct = default) =>
            Task.FromResult<IReadOnlyList<BookTextIndexedChunk>>([]);
    }
}
