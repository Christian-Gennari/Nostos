using FluentAssertions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Notes;
using Nostos.Product.BookText;
using Xunit;

namespace Nostos.Backend.Tests.Services.Notes;

/// <summary>
/// Surrounding-sentence resolution for highlights in the Studio's @ citation
/// picker (issue #1890).
/// </summary>
public sealed class NoteHighlightContextResolverTests
{
    private const string Sha = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private const string Version = BookTextArtifactSchema.CurrentExtractorVersion;

    [Fact]
    public async Task Extracts_one_sentence_before_and_one_sentence_after_highlight()
    {
        var bookId = Guid.NewGuid();
        var chunk = Chunk(
            bookId,
            0,
            "Distant earlier sentence. The sentence right before the quote. Every true act of his will is a movement of his body. The sentence right after the quote. Distant later sentence.");
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(bookId, "Every true act of his will is a movement of his body.");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        contexts[note.Id].Before.Should().Be("The sentence right before the quote.");
        contexts[note.Id].After.Should().Be("The sentence right after the quote.");
    }

    [Fact]
    public async Task Resolves_surrounding_sentences_across_chunk_boundaries()
    {
        var bookId = Guid.NewGuid();
        var previous = Chunk(bookId, 0, "Earlier thought. Preceding sentence in the previous chunk.");
        var middle = Chunk(bookId, 1, "The highlighted passage sits alone in the middle chunk.");
        var next = Chunk(bookId, 2, "Following sentence in the next chunk. Another later sentence.");
        var index = new FakeBookTextIndex(bookId, [previous, middle, next]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(bookId, "The highlighted passage sits alone in the middle chunk.");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        contexts[note.Id].Before.Should().Be("Preceding sentence in the previous chunk.");
        contexts[note.Id].After.Should().Be("Following sentence in the next chunk.");
    }

    [Fact]
    public async Task Truncates_long_sentences_on_the_far_side_with_ellipsis()
    {
        var bookId = Guid.NewGuid();
        var longBefore = string.Join(' ', Enumerable.Repeat("beforeword", 25)) + ".";
        var longAfter = string.Join(' ', Enumerable.Repeat("afterword", 25)) + ".";
        var chunk = Chunk(bookId, 0, $"{longBefore} Short highlight here. {longAfter}");
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(bookId, "Short highlight here.");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        var before = contexts[note.Id].Before!;
        var after = contexts[note.Id].After!;

        before.Should().StartWith("…");
        before.Should().EndWith(".");
        before.Length.Should().BeLessThanOrEqualTo(NoteHighlightContextResolver.MaxContextChars);

        after.Should().EndWith("…");
        after.Should().StartWith("afterword");
        after.Length.Should().BeLessThanOrEqualTo(NoteHighlightContextResolver.MaxContextChars);
    }

    [Fact]
    public async Task Disambiguates_identical_highlights_using_pdf_page_anchor()
    {
        var bookId = Guid.NewGuid();
        var page3 = Chunk(
            bookId,
            0,
            "Page three opening. Attention is the rarest form of generosity. Page three closing.",
            new PdfBookTextSourceLocator(PageIndex: 2));
        var page10 = Chunk(
            bookId,
            5,
            "Page ten opening. Attention is the rarest form of generosity. Page ten closing.",
            new PdfBookTextSourceLocator(PageIndex: 9));
        var index = new FakeBookTextIndex(bookId, [page3, page10]);
        var resolver = new NoteHighlightContextResolver(index);

        var first = Highlight(bookId, "Attention is the rarest form of generosity.", "pdf_page", "3");
        var second = Highlight(bookId, "Attention is the rarest form of generosity.", "pdf_page", "10");

        var contexts = await resolver.ResolveAsync([first, second]);

        contexts[first.Id].Before.Should().Be("Page three opening.");
        contexts[first.Id].After.Should().Be("Page three closing.");
        contexts[second.Id].Before.Should().Be("Page ten opening.");
        contexts[second.Id].After.Should().Be("Page ten closing.");
    }

    [Fact]
    public async Task Disambiguates_identical_highlights_using_epub_cfi_spine()
    {
        var bookId = Guid.NewGuid();
        var chapter1 = Chunk(
            bookId,
            0,
            "Chapter one lead-in. The sea never forgets its coast. Chapter one follow-up.",
            new EpubBookTextSourceLocator(SpineIndex: 1, ResourceHref: "ch1.xhtml"));
        var chapter6 = Chunk(
            bookId,
            8,
            "Chapter six lead-in. The sea never forgets its coast. Chapter six follow-up.",
            new EpubBookTextSourceLocator(SpineIndex: 6, ResourceHref: "ch6.xhtml"));
        var index = new FakeBookTextIndex(bookId, [chapter1, chapter6]);
        var resolver = new NoteHighlightContextResolver(index);

        // /6/4 -> raw spine index (4/2)-1 = 1; /6/14 -> raw spine index (14/2)-1 = 6.
        var first = Highlight(bookId, "The sea never forgets its coast.", "epub_cfi", "epubcfi(/6/4[ch1]!/4/2/1:0)");
        var second = Highlight(bookId, "The sea never forgets its coast.", "epub_cfi", "epubcfi(/6/14[ch6]!/4/2/1:0)");

        var contexts = await resolver.ResolveAsync([first, second]);

        contexts[first.Id].Before.Should().Be("Chapter one lead-in.");
        contexts[first.Id].After.Should().Be("Chapter one follow-up.");
        contexts[second.Id].Before.Should().Be("Chapter six lead-in.");
        contexts[second.Id].After.Should().Be("Chapter six follow-up.");
    }

    [Fact]
    public async Task Returns_null_for_missing_side_at_start_of_book_and_never_empty_string()
    {
        var bookId = Guid.NewGuid();
        var chunk = Chunk(bookId, 0, "Opening highlight at chapter start. Sentence that follows it.");
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(bookId, "Opening highlight at chapter start.");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        contexts[note.Id].Before.Should().BeNull();
        contexts[note.Id].After.Should().Be("Sentence that follows it.");
    }

    [Fact]
    public async Task Skips_books_without_ready_text_and_highlights_not_found_in_text()
    {
        var paperBookId = Guid.NewGuid();
        var indexedBookId = Guid.NewGuid();
        var chunk = Chunk(indexedBookId, 0, "Completely different words in the indexed book.");
        var index = new FakeBookTextIndex(indexedBookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);

        var paperNote = Highlight(paperBookId, "A quote from a paper book.");
        var missingNote = Highlight(indexedBookId, "Words that do not exist in the book.");

        var contexts = await resolver.ResolveAsync([paperNote, missingNote]);

        contexts.Should().BeEmpty();
    }

    [Fact]
    public async Task Does_not_match_highlight_inside_a_longer_word()
    {
        var bookId = Guid.NewGuid();
        var chunk = Chunk(bookId, 0, "Starting early helps. We all know that true art endures beyond any single life. Finish well.");
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(bookId, "art");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        contexts[note.Id].Before.Should().Be("We all know that true");
        contexts[note.Id].After.Should().Be("endures beyond any single life.");

        var onlySubstringChunk = Chunk(bookId, 0, "Starting early helps.");
        var substringResolver = new NoteHighlightContextResolver(new FakeBookTextIndex(bookId, [onlySubstringChunk]));
        (await substringResolver.ResolveAsync([note])).Should().BeEmpty();
    }

    [Fact]
    public async Task Resolves_context_across_pdf_line_break_hyphens_and_dehyphenates_context()
    {
        var bookId = Guid.NewGuid();
        var chunk = Chunk(
            bookId,
            0,
            "Earlier moral philoso-\nphers framed the problem narrowly. Modern moral philoso-\nphers, tend to assume that morality should occupy an over-\narching place in practical reason. Later philoso-\nphers questioned this over-\narching assumption.",
            new PdfBookTextSourceLocator(PageIndex: 4));
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(
            bookId,
            "Modern moral philosophers, tend to assume that morality should occupy an overarching place in practical reason.",
            "pdf_page",
            "5");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        contexts[note.Id].Before.Should().Be("Earlier moral philosophers framed the problem narrowly.");
        contexts[note.Id].After.Should().Be("Later philosophers questioned this overarching assumption.");
    }

    [Fact]
    public async Task Resolves_context_when_middle_of_long_highlight_differs_from_index()
    {
        var bookId = Guid.NewGuid();
        var chunk = Chunk(
            bookId,
            0,
            "Before the passage comes a short remark. The poet felt a need to say something in poetic meter,29 that it is he who— Gives peace to the restless mind in winter. After the passage the argument resumes.");
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(
            bookId,
            "The poet felt a need to say something in poetic meter:\n\n that it is he who— Gives peace to the restless mind in winter.");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        contexts[note.Id].Before.Should().Be("Before the passage comes a short remark.");
        contexts[note.Id].After.Should().Be("After the passage the argument resumes.");
    }

    [Fact]
    public async Task Queries_index_with_three_longest_distinct_words_not_first_words()
    {
        var bookId = Guid.NewGuid();
        var chunk = Chunk(
            bookId,
            0,
            "This comes before it. The art of the contemplation of architecture and contemplation endures. This comes after it.");
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index);
        var note = Highlight(
            bookId,
            "The art of the contemplation of architecture and contemplation endures.");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().ContainKey(note.Id);
        index.Queries.Should().ContainSingle().Which.Should().Be("contemplation architecture endures");
    }

    [Fact]
    public async Task Stops_before_searching_when_time_budget_is_zero()
    {
        var bookId = Guid.NewGuid();
        var chunk = Chunk(bookId, 0, "Before it. Every true act of his will is a movement of his body. After it.");
        var index = new FakeBookTextIndex(bookId, [chunk]);
        var resolver = new NoteHighlightContextResolver(index, searchBudget: TimeSpan.Zero);
        var note = Highlight(bookId, "Every true act of his will is a movement of his body.");

        var contexts = await resolver.ResolveAsync([note]);

        contexts.Should().BeEmpty();
        index.Queries.Should().BeEmpty();
    }

    [Theory]
    [InlineData("’ To endure war is the most difficult thing.", 2)]
    [InlineData("But what if the meaning of life were hidden?", 1)]
    public void Drops_a_before_side_shorter_than_three_words(string text, int highlightStartWord)
    {
        var start = 0;
        for (var i = 0; i < highlightStartWord; i++)
            start = text.IndexOf(' ', start) + 1;

        Assert.Null(NoteHighlightContextResolver.ExtractSentenceBefore(text, start));
    }

    [Fact]
    public void Drops_an_after_side_shorter_than_three_words()
    {
        const string text = "He thought about it for a long time. Then: yes.";
        var end = text.IndexOf("time.", StringComparison.Ordinal) + "time.".Length;

        Assert.Null(NoteHighlightContextResolver.ExtractSentenceAfter(text, end));
        Assert.Equal(
            "He thought about it for a long time.",
            NoteHighlightContextResolver.ExtractSentenceBefore("He thought about it for a long time. Then he left.", 37));
    }

    private static NoteModel Highlight(
        Guid bookId,
        string selectedText,
        string anchorKind = "unknown",
        string? anchorValue = null) => new()
        {
            Id = Guid.NewGuid(),
            BookId = bookId,
            Content = string.Empty,
            SelectedText = selectedText,
            SourceAnchorKind = anchorKind,
            SourceAnchorValue = anchorValue,
            CreatedAt = DateTime.UtcNow,
        };

    private static BookTextIndexedChunk Chunk(
        Guid bookId,
        int ordinal,
        string text,
        BookTextSourceLocator? locator = null)
    {
        var format = locator is PdfBookTextSourceLocator ? BookTextSourceFormat.Pdf : BookTextSourceFormat.Epub;
        var resolvedLocator = locator ?? new EpubBookTextSourceLocator(0, "ch1.xhtml");
        return new BookTextIndexedChunk(
            Guid.NewGuid(),
            bookId,
            Sha,
            Version,
            format,
            ordinal,
            text,
            [],
            [new BookTextSourceSegment(0, text.Length, resolvedLocator)]);
    }

    private sealed class FakeBookTextIndex(Guid readyBookId, IReadOnlyList<BookTextIndexedChunk> chunks) : IBookTextIndex
    {
        public List<string> Queries { get; } = [];

        public Task EnsureSchemaAsync(CancellationToken ct = default) => Task.CompletedTask;
        public Task ScheduleAsync(Guid bookId, string sourceFileName, BookTextSourceFormat format, CancellationToken ct = default) => Task.CompletedTask;
        public Task<BookTextIngestionWork?> TryClaimNextAsync(TimeSpan staleAfter, CancellationToken ct = default) => Task.FromResult<BookTextIngestionWork?>(null);
        public Task<bool> ReplaceReadyAsync(BookTextSourceRevision revision, IReadOnlyList<BookTextIndexedChunk> c, long characterCount, int expectedAttempt, CancellationToken ct = default) => Task.FromResult(false);
        public Task<bool> MarkFailedAsync(Guid bookId, string errorCode, string errorMessage, bool unsupported, int expectedAttempt, CancellationToken ct = default) => Task.FromResult(false);
        public Task DeleteBookAsync(Guid bookId, CancellationToken ct = default) => Task.CompletedTask;

        public Task<BookTextIngestionState?> GetStateAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult(bookId == readyBookId
                ? new BookTextIngestionState(
                    bookId,
                    BookTextIngestionStatus.Ready,
                    "book.epub",
                    BookTextSourceFormat.Epub,
                    Sha,
                    Version,
                    null,
                    null,
                    1,
                    chunks.Count,
                    chunks.Sum(c => (long)c.Text.Length),
                    DateTime.UtcNow)
                : null);

        public Task<IReadOnlyList<BookTextSearchHit>> SearchAsync(
            string query,
            IReadOnlyList<Guid> bookIds,
            int maxCandidates,
            CancellationToken ct = default)
        {
            Queries.Add(query);
            if (!bookIds.Contains(readyBookId))
                return Task.FromResult<IReadOnlyList<BookTextSearchHit>>([]);

            var terms = query.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            var hits = chunks
                .Where(chunk => terms.Any(term => chunk.Text.Contains(term, StringComparison.OrdinalIgnoreCase)))
                .Take(maxCandidates)
                .Select(chunk => new BookTextSearchHit(chunk, 1.0))
                .ToList();
            return Task.FromResult<IReadOnlyList<BookTextSearchHit>>(hits);
        }

        public Task<IReadOnlyList<BookTextIndexedChunk>> GetNeighborsAsync(
            Guid bookId,
            string sourceSha256,
            string extractorVersion,
            int ordinal,
            int radius,
            CancellationToken ct = default)
        {
            var found = chunks
                .Where(chunk => chunk.BookId == bookId
                    && chunk.SourceSha256 == sourceSha256
                    && chunk.ExtractorVersion == extractorVersion
                    && Math.Abs(chunk.Ordinal - ordinal) <= radius)
                .OrderBy(chunk => chunk.Ordinal)
                .ToList();
            return Task.FromResult<IReadOnlyList<BookTextIndexedChunk>>(found);
        }
    }
}
