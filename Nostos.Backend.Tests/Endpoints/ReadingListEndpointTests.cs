using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// The reading list holds books the user wants to read, owned or not yet. These
/// tests pin the things that make it worth having: an entry needs nothing but a
/// title, links to a library book without duplicating it, and never leaks into
/// the library.
/// </summary>
public sealed class ReadingListEndpointTests : IClassFixture<LibraryEndpointFactory>
{
    private readonly LibraryEndpointFactory _factory;

    public ReadingListEndpointTests(LibraryEndpointFactory factory)
    {
        _factory = factory;
    }

    private HttpClient Client => _factory.CreateClient();

    /// <summary>The class shares one database, so every test starts from an empty list.</summary>
    private async Task ResetAsync()
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        db.ReadingListEntries.RemoveRange(await db.ReadingListEntries.ToListAsync());
        await db.SaveChangesAsync();
    }

    private async Task<ReadingListEntryDto> AddAsync(
        string title, string? author = null, string? why = null, string? recommendedBy = null,
        bool readNext = false, string? isbn = null)
    {
        var response = await Client.PostAsJsonAsync(
            "/api/reading-list",
            new SaveReadingListEntryDto(title, author, isbn, null, why, recommendedBy, readNext));
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await response.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
    }

    private async Task AgeAsync(Guid id, TimeSpan age)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var entry = await db.ReadingListEntries.SingleAsync(e => e.Id == id);
        entry.CreatedAt = DateTime.UtcNow - age;
        await db.SaveChangesAsync();
    }

    private async Task<List<ReadingListEntryDto>> ListAsync() =>
        (await Client.GetFromJsonAsync<List<ReadingListEntryDto>>("/api/reading-list"))!;

    private async Task<Guid> SeedBookAsync(
        string title, string? author = null, string? isbn = null, string? coverFileName = null,
        string? publishedDate = null)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var book = new PhysicalBookModel { Title = title, Author = author, Isbn = isbn, NormalizedIsbn = isbn };
        if (publishedDate is not null)
            book.Metadata.PublishedDate = publishedDate;
        if (coverFileName is not null)
            book.FileDetails.SetCover(coverFileName);
        db.Books.Add(book);
        await db.SaveChangesAsync();
        return book.Id;
    }

    private async Task<string?> SetBookCoverAsync(Guid bookId, string? coverFileName)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var book = await db.Books.SingleAsync(b => b.Id == bookId);
        book.FileDetails.SetCover(coverFileName);
        await db.SaveChangesAsync();
        return book.FileDetails.CoverVersion;
    }

    private static async Task<string?> ErrorCodeAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    [Fact]
    public async Task An_entry_needs_only_a_title_and_starts_in_someday()
    {
        await ResetAsync();

        var created = await AddAsync("  Middlemarch  ");

        created.Title.Should().Be("Middlemarch");
        created.Author.Should().BeNull();
        created.NextPosition.Should().BeNull();

        (await ListAsync()).Should().ContainSingle().Which.Id.Should().Be(created.Id);
    }

    [Fact]
    public async Task An_entry_is_not_a_library_book()
    {
        await ResetAsync();
        var before = await Client.GetFromJsonAsync<LibraryStatusCountsDto>("/api/books/status-counts");

        await AddAsync("The Rings of Saturn", "W. G. Sebald");

        var after = await Client.GetFromJsonAsync<LibraryStatusCountsDto>("/api/books/status-counts");
        after.Should().Be(before);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task A_blank_title_is_refused(string? title)
    {
        await ResetAsync();

        var response = await Client.PostAsJsonAsync(
            "/api/reading-list", new SaveReadingListEntryDto(title));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ErrorCodeAsync(response)).Should().Be("invalid_reading_list_entry");
        (await ListAsync()).Should().BeEmpty();
    }

    [Fact]
    public async Task An_isbn_is_normalized_and_an_invalid_one_refused()
    {
        await ResetAsync();

        var created = await AddAsync("Stoner", isbn: "978-1-59017-199-8");
        created.Isbn.Should().Be("9781590171998");

        var refused = await Client.PostAsJsonAsync(
            "/api/reading-list", new SaveReadingListEntryDto("Stoner", Isbn: "12345"));
        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await ErrorCodeAsync(refused)).Should().Be("invalid_isbn");
    }

    [Fact]
    public async Task Creating_from_a_library_book_fills_missing_fields_and_links_it()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var bookId = await SeedBookAsync(
            $"The Magic Mountain {marker}", "Thomas Mann", isbn: "978-1-59017-199-8",
            publishedDate: "1924");

        var response = await Client.PostAsJsonAsync(
            "/api/reading-list", new SaveReadingListEntryDto(null, BookId: bookId));

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var created = (await response.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        created.Title.Should().Be($"The Magic Mountain {marker}");
        created.Author.Should().Be("Thomas Mann");
        created.Isbn.Should().Be("9781590171998");
        created.PublishedDate.Should().Be("1924");
        created.OwnedBookId.Should().Be(bookId);
        created.LinkedBookId.Should().Be(bookId);
        created.NextPosition.Should().BeNull();
        created.SuggestedBooks.Should().BeEmpty();

        var listed = (await ListAsync()).Single(e => e.Id == created.Id);
        listed.OwnedBookId.Should().Be(bookId);
        listed.LinkedBookId.Should().Be(bookId);
    }

    [Fact]
    public async Task Creating_from_a_library_book_keeps_explicit_values()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var bookId = await SeedBookAsync(
            $"Library Title {marker}", "Library Author", isbn: "9781590171998", publishedDate: "1924");

        var response = await Client.PostAsJsonAsync(
            "/api/reading-list",
            new SaveReadingListEntryDto(
                "My Own Title", "My Author", "978-0-14-044913-6", "1999", BookId: bookId));

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var created = (await response.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        created.Title.Should().Be("My Own Title");
        created.Author.Should().Be("My Author");
        created.Isbn.Should().Be("9780140449136");
        created.PublishedDate.Should().Be("1999");
        created.OwnedBookId.Should().Be(bookId);
        created.LinkedBookId.Should().Be(bookId);
    }

    [Fact]
    public async Task Creating_from_a_library_book_leaves_an_unusable_isbn_null()
    {
        await ResetAsync();
        var bookId = await SeedBookAsync("No Usable Isbn", "Someone", isbn: "not-an-isbn");

        var response = await Client.PostAsJsonAsync(
            "/api/reading-list", new SaveReadingListEntryDto(null, BookId: bookId));

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var created = (await response.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        created.Title.Should().Be("No Usable Isbn");
        created.Isbn.Should().BeNull();
        created.LinkedBookId.Should().Be(bookId);
    }

    [Fact]
    public async Task Creating_from_an_unknown_library_book_is_not_found()
    {
        await ResetAsync();

        var response = await Client.PostAsJsonAsync(
            "/api/reading-list", new SaveReadingListEntryDto("Stoner", BookId: Guid.NewGuid()));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ErrorCodeAsync(response)).Should().Be("book_not_found");
        (await ListAsync()).Should().BeEmpty();
    }

    [Fact]
    public async Task The_list_is_next_up_in_shelf_order_then_someday_newest_first()
    {
        await ResetAsync();
        var older = await AddAsync("Older someday");
        // "Newest first" reads CreatedAt, which the endpoint stamps from the
        // wall clock: age the first entry instead of sleeping for the next tick.
        await AgeAsync(older.Id, TimeSpan.FromMinutes(5));
        var newer = await AddAsync("Newer someday");
        var first = await AddAsync("First next", readNext: true);
        var second = await AddAsync("Second next", readNext: true);

        var list = await ListAsync();

        list.Select(e => e.Id).Should().Equal(first.Id, second.Id, newer.Id, older.Id);
        list.Select(e => e.NextPosition).Should().Equal(0, 1, null, null);
    }

    [Fact]
    public async Task Setting_next_replaces_the_whole_shelf()
    {
        await ResetAsync();
        var a = await AddAsync("A", readNext: true);
        var b = await AddAsync("B", readNext: true);
        var c = await AddAsync("C");

        // Promote C to the front, keep B, drop A back to Someday.
        var response = await Client.PutAsJsonAsync(
            "/api/reading-list/next", new SetReadingListNextDto([c.Id, b.Id]));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var list = (await response.Content.ReadFromJsonAsync<List<ReadingListEntryDto>>())!;
        list.Select(e => e.Id).Should().Equal(c.Id, b.Id, a.Id);
        list.Select(e => e.NextPosition).Should().Equal(0, 1, null);
    }

    [Fact]
    public async Task Setting_next_refuses_unknown_and_repeated_books_and_changes_nothing()
    {
        await ResetAsync();
        var a = await AddAsync("A", readNext: true);

        var unknown = await Client.PutAsJsonAsync(
            "/api/reading-list/next", new SetReadingListNextDto([Guid.NewGuid()]));
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);

        var repeated = await Client.PutAsJsonAsync(
            "/api/reading-list/next", new SetReadingListNextDto([a.Id, a.Id]));
        repeated.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var missing = await Client.PutAsJsonAsync(
            "/api/reading-list/next", new SetReadingListNextDto(null));
        missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        (await ListAsync()).Single().NextPosition.Should().Be(0);
    }

    [Fact]
    public async Task Updating_replaces_the_fields_and_keeps_the_shelf_slot()
    {
        await ResetAsync();
        var created = await AddAsync("rings of saturn", readNext: true);

        var response = await Client.PutAsJsonAsync(
            $"/api/reading-list/{created.Id}",
            new SaveReadingListEntryDto(
                "The Rings of Saturn", "W. G. Sebald", null, "1995", "Walking and memory.", "Anna"));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var updated = (await response.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        updated.Title.Should().Be("The Rings of Saturn");
        updated.Author.Should().Be("W. G. Sebald");
        updated.PublishedDate.Should().Be("1995");
        updated.Why.Should().Be("Walking and memory.");
        updated.RecommendedBy.Should().Be("Anna");
        updated.NextPosition.Should().Be(0);
        updated.CreatedAt.Should().Be(created.CreatedAt);
    }

    [Fact]
    public async Task Deleting_removes_the_entry_and_a_second_delete_is_not_found()
    {
        await ResetAsync();
        var created = await AddAsync("Pedro Páramo");

        (await Client.DeleteAsync($"/api/reading-list/{created.Id}"))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await Client.DeleteAsync($"/api/reading-list/{created.Id}"))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ListAsync()).Should().BeEmpty();
    }

    [Fact]
    public async Task An_entry_names_the_library_book_it_already_is()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var bookId = await SeedBookAsync($"Owned Title {marker}", "Real Author");

        var sameTitle = await AddAsync($"owned title {marker}");
        var sameAuthor = await AddAsync($"Owned Title {marker}", "real author");
        var otherAuthor = await AddAsync($"Owned Title {marker}", "Someone Else");
        var unrelated = await AddAsync($"Unowned {marker}");

        sameTitle.OwnedBookId.Should().Be(bookId);
        sameTitle.OwnedCoverUrl.Should().BeNull();
        sameTitle.OwnedCoverVersion.Should().BeNull();
        sameAuthor.OwnedBookId.Should().Be(bookId);
        otherAuthor.OwnedBookId.Should().BeNull();
        unrelated.OwnedBookId.Should().BeNull();
    }

    [Fact]
    public async Task An_owned_entry_carries_the_library_books_cover_url_and_version()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var coveredBookId = await SeedBookAsync(
            $"Time and Free Will {marker}", "Henri Bergson", coverFileName: "cover.jpg");
        var plainBookId = await SeedBookAsync(
            $"Matter and Memory {marker}", "Henri Bergson");

        var covered = await AddAsync($"Time and Free Will {marker}", "Henri Bergson");
        var plain = await AddAsync($"Matter and Memory {marker}", "Henri Bergson");
        var unowned = await AddAsync($"Creative Evolution {marker}", "Henri Bergson");

        covered.OwnedBookId.Should().Be(coveredBookId);
        covered.OwnedCoverUrl.Should().Be($"/api/books/{coveredBookId}/cover");
        covered.OwnedCoverVersion.Should().NotBeNullOrEmpty();

        plain.OwnedBookId.Should().Be(plainBookId);
        plain.OwnedCoverUrl.Should().BeNull();
        plain.OwnedCoverVersion.Should().BeNull();

        unowned.OwnedBookId.Should().BeNull();
        unowned.OwnedCoverUrl.Should().BeNull();
        unowned.OwnedCoverVersion.Should().BeNull();

        // Replacing the library book's cover updates the version returned by the reading list.
        var initialVersion = covered.OwnedCoverVersion;
        var nextVersion = await SetBookCoverAsync(coveredBookId, "cover.png");
        nextVersion.Should().NotBeNullOrEmpty().And.NotBe(initialVersion);

        var refreshed = (await ListAsync()).Single(e => e.Id == covered.Id);
        refreshed.OwnedCoverUrl.Should().Be($"/api/books/{coveredBookId}/cover");
        refreshed.OwnedCoverVersion.Should().Be(nextVersion);
    }

    [Fact]
    public async Task An_owned_entry_without_a_cover_borrows_a_sibling_editions()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var plainId = await SeedBookAsync($"Walden {marker}", "Henry David Thoreau");
        var lenderId = await SeedBookAsync(
            $"Walden Annotated {marker}", "Henry David Thoreau", coverFileName: "cover.jpg");
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
            var plain = await db.Books.SingleAsync(b => b.Id == plainId);
            var lender = await db.Books.SingleAsync(b => b.Id == lenderId);
            lender.WorkId = plain.WorkId;
            await db.SaveChangesAsync();
        }

        var entry = await AddAsync($"Walden {marker}", "Henry David Thoreau");

        entry.OwnedBookId.Should().Be(plainId);
        entry.OwnedCoverUrl.Should().Be($"/api/books/{lenderId}/cover");
        entry.OwnedCoverVersion.Should().NotBeNullOrEmpty();
    }

    [Fact]
    public async Task An_explicit_link_names_any_library_book_and_survives_title_changes()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var bookId = await SeedBookAsync(
            $"Selected Essays {marker}", "Michel de Montaigne", coverFileName: "cover.jpg");
        var entry = await AddAsync($"Essays {marker}", "Michel de Montaigne");

        // No exact match yet; the close one is only suggested.
        entry.OwnedBookId.Should().BeNull();
        entry.LinkedBookId.Should().BeNull();
        entry.SuggestedBooks.Should().ContainSingle(s => s.Id == bookId);

        var linkedResponse = await Client.PutAsJsonAsync(
            $"/api/reading-list/{entry.Id}/link", new LinkReadingListEntryDto(bookId));
        linkedResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var linked = (await linkedResponse.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        linked.OwnedBookId.Should().Be(bookId);
        linked.LinkedBookId.Should().Be(bookId);
        linked.OwnedCoverUrl.Should().Be($"/api/books/{bookId}/cover");
        linked.SuggestedBooks.Should().BeEmpty();

        // Editing the entry's title keeps the explicit link.
        var updatedResponse = await Client.PutAsJsonAsync(
            $"/api/reading-list/{entry.Id}",
            new SaveReadingListEntryDto("Notes on Montaigne", "M. de Montaigne"));
        updatedResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var updated = (await updatedResponse.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        updated.OwnedBookId.Should().Be(bookId);
        updated.LinkedBookId.Should().Be(bookId);
        updated.SuggestedBooks.Should().BeEmpty();
    }

    [Fact]
    public async Task Unlinking_clears_the_match_and_suppresses_the_automatic_hint()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var bookId = await SeedBookAsync($"Exact Title {marker}", "Real Author");
        var entry = await AddAsync($"Exact Title {marker}", "Real Author");
        entry.OwnedBookId.Should().Be(bookId);

        var unlinkedResponse = await Client.PutAsJsonAsync(
            $"/api/reading-list/{entry.Id}/link", new LinkReadingListEntryDto(null));
        unlinkedResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var unlinked = (await unlinkedResponse.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        unlinked.OwnedBookId.Should().BeNull();
        unlinked.LinkedBookId.Should().BeNull();

        // Still suppressed after a reload, until a book is linked again.
        (await ListAsync()).Single(e => e.Id == entry.Id).OwnedBookId.Should().BeNull();

        var relinked = await Client.PutAsJsonAsync(
            $"/api/reading-list/{entry.Id}/link", new LinkReadingListEntryDto(bookId));
        var relinkedEntry = (await relinked.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;
        relinkedEntry.OwnedBookId.Should().Be(bookId);
        relinkedEntry.LinkedBookId.Should().Be(bookId);
    }

    [Fact]
    public async Task Linking_refuses_unknown_entries_and_books()
    {
        await ResetAsync();
        var entry = await AddAsync("Stoner");

        var missingEntry = await Client.PutAsJsonAsync(
            $"/api/reading-list/{Guid.NewGuid()}/link", new LinkReadingListEntryDto(Guid.NewGuid()));
        missingEntry.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ErrorCodeAsync(missingEntry)).Should().Be("reading_list_entry_not_found");

        var missingBook = await Client.PutAsJsonAsync(
            $"/api/reading-list/{entry.Id}/link", new LinkReadingListEntryDto(Guid.NewGuid()));
        missingBook.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ErrorCodeAsync(missingBook)).Should().Be("book_not_found");
        (await ListAsync()).Single().OwnedBookId.Should().BeNull();
    }

    [Fact]
    public async Task Close_matches_are_offered_as_suggestions_never_silently_linked()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var selected = await SeedBookAsync($"Selected Essays {marker}", "Michel de Montaigne");
        var montaigneOther = await SeedBookAsync(
            $"The Complete Essays {marker}", "Michel de Montaigne");
        await SeedBookAsync($"Essays and Aphorisms {marker}", "Arthur Schopenhauer");
        await SeedBookAsync($"{marker} Essays", "Someone Else");

        var essays = await AddAsync($"Essays {marker}", "Michel de Montaigne");
        essays.OwnedBookId.Should().BeNull();
        essays.SuggestedBooks!.Select(s => s.Id).Should().BeEquivalentTo([selected, montaigneOther]);

        // A subtitle on the library edition is still suggested, not linked.
        var subtitled = await SeedBookAsync(
            $"Being and Time: A Reader's Guide {marker}", "Martin Heidegger");
        var being = await AddAsync($"Being and Time {marker}", "Martin Heidegger");
        being.OwnedBookId.Should().BeNull();
        being.SuggestedBooks!.Should().ContainSingle(s => s.Id == subtitled);
    }

    [Fact]
    public async Task Getting_the_book_moves_the_reason_onto_it_and_removes_the_entry()
    {
        await ResetAsync();
        var bookId = await SeedBookAsync($"Acquired {Guid.NewGuid():N}");
        var entry = await AddAsync("Middlemarch", why: "Winter book.", recommendedBy: "Anna");

        var response = await Client.PostAsJsonAsync(
            $"/api/reading-list/{entry.Id}/acquired", new ReadingListAcquiredDto(bookId));

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ListAsync()).Should().BeEmpty();

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var note = await db.Notes.SingleAsync(n => n.BookId == bookId);
        note.Content.Should().Be("Why I wanted to read this: Winter book.\n\nRecommended by: Anna");
    }

    [Fact]
    public async Task Getting_a_book_with_no_reason_leaves_no_note()
    {
        await ResetAsync();
        var bookId = await SeedBookAsync($"Acquired {Guid.NewGuid():N}");
        var entry = await AddAsync("Stoner");

        (await Client.PostAsJsonAsync(
            $"/api/reading-list/{entry.Id}/acquired", new ReadingListAcquiredDto(bookId)))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        (await db.Notes.AnyAsync(n => n.BookId == bookId)).Should().BeFalse();
        (await db.ReadingListEntries.AnyAsync()).Should().BeFalse();
    }

    [Fact]
    public async Task Getting_an_unknown_book_keeps_the_entry()
    {
        await ResetAsync();
        var entry = await AddAsync("Stoner", why: "Slow and plain.");

        var response = await Client.PostAsJsonAsync(
            $"/api/reading-list/{entry.Id}/acquired", new ReadingListAcquiredDto(Guid.NewGuid()));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ErrorCodeAsync(response)).Should().Be("book_not_found");
        (await ListAsync()).Should().ContainSingle();
    }

    [Fact]
    public async Task Owned_book_finished_reflects_work_reading_status()
    {
        await ResetAsync();
        var marker = Guid.NewGuid().ToString("N")[..8];
        var t = new DateTime(2026, 9, 1, 8, 0, 0, DateTimeKind.Utc);

        Guid unreadBookId;
        Guid readingBookId;
        Guid finishedBookId;
        Guid siblingUnreadId;
        Guid rereadFinishedId;

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();

            var unread = new PhysicalBookModel { Title = $"Unread {marker}", Author = "Author A" };
            var reading = new EBookModel
            {
                Title = $"Reading {marker}",
                Author = "Author B",
                Progress = new ReadingProgress { ProgressPercent = 45, LastReadAt = t },
            };
            var finished = new EBookModel
            {
                Title = $"Finished {marker}",
                Author = "Author C",
                Progress = new ReadingProgress { ProgressPercent = 100, FinishedAt = t, LastReadAt = t },
            };

            // Multi-edition work: linked edition is unread, sibling edition is finished.
            var sharedWork = new WorkModel
            {
                Title = $"Shared Work {marker}",
                Author = "Author D",
                NormalizedTitle = $"shared work {marker}",
                NormalizedAuthor = "author d",
            };
            var siblingUnread = new PhysicalBookModel
            {
                Work = sharedWork,
                Title = $"Shared Work {marker} (Paperback)",
                Author = "Author D",
            };
            var siblingFinished = new EBookModel
            {
                Work = sharedWork,
                Title = $"Shared Work {marker} (EPUB)",
                Author = "Author D",
                Progress = new ReadingProgress { ProgressPercent = 100, FinishedAt = t, LastReadAt = t },
            };

            // Reread work: one edition finished earlier, another unfinished edition read more recently.
            var rereadWork = new WorkModel
            {
                Title = $"Reread Work {marker}",
                Author = "Author E",
                NormalizedTitle = $"reread work {marker}",
                NormalizedAuthor = "author e",
            };
            var rereadFinished = new EBookModel
            {
                Work = rereadWork,
                Title = $"Reread Work {marker} (First)",
                Author = "Author E",
                Progress = new ReadingProgress { ProgressPercent = 100, FinishedAt = t, LastReadAt = t },
            };
            var rereadActive = new AudioBookModel
            {
                Work = rereadWork,
                Title = $"Reread Work {marker} (Audio)",
                Author = "Author E",
                Progress = new ReadingProgress
                {
                    ProgressPercent = 25,
                    LastLocation = "chapter-3",
                    LastReadAt = t.AddDays(2),
                },
            };

            db.AddRange(
                unread, reading, finished,
                sharedWork, siblingUnread, siblingFinished,
                rereadWork, rereadFinished, rereadActive);
            await db.SaveChangesAsync();

            unreadBookId = unread.Id;
            readingBookId = reading.Id;
            finishedBookId = finished.Id;
            siblingUnreadId = siblingUnread.Id;
            rereadFinishedId = rereadFinished.Id;
        }

        var unownedEntry = await AddAsync($"Never Owned {marker}", "Author Z");
        var unreadEntry = await AddAsync($"Unread {marker}", "Author A");
        var readingEntry = await AddAsync($"Reading {marker}", "Author B");
        var finishedEntry = await AddAsync($"Finished {marker}", "Author C");

        var siblingResp = await Client.PostAsJsonAsync(
            "/api/reading-list", new SaveReadingListEntryDto(null, BookId: siblingUnreadId));
        siblingResp.StatusCode.Should().Be(HttpStatusCode.Created);
        var siblingEntry = (await siblingResp.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;

        var rereadResp = await Client.PostAsJsonAsync(
            "/api/reading-list", new SaveReadingListEntryDto(null, BookId: rereadFinishedId));
        rereadResp.StatusCode.Should().Be(HttpStatusCode.Created);
        var rereadEntry = (await rereadResp.Content.ReadFromJsonAsync<ReadingListEntryDto>())!;

        unownedEntry.OwnedBookId.Should().BeNull();
        unownedEntry.OwnedBookFinished.Should().BeFalse();

        unreadEntry.OwnedBookId.Should().Be(unreadBookId);
        unreadEntry.OwnedBookFinished.Should().BeFalse();

        readingEntry.OwnedBookId.Should().Be(readingBookId);
        readingEntry.OwnedBookFinished.Should().BeFalse();

        finishedEntry.OwnedBookId.Should().Be(finishedBookId);
        finishedEntry.OwnedBookFinished.Should().BeTrue();

        siblingEntry.OwnedBookId.Should().Be(siblingUnreadId);
        siblingEntry.OwnedBookFinished.Should().BeTrue();

        rereadEntry.OwnedBookId.Should().Be(rereadFinishedId);
        rereadEntry.OwnedBookFinished.Should().BeFalse();

        var listed = (await ListAsync()).ToDictionary(e => e.Id);
        listed[unownedEntry.Id].OwnedBookFinished.Should().BeFalse();
        listed[unreadEntry.Id].OwnedBookFinished.Should().BeFalse();
        listed[readingEntry.Id].OwnedBookFinished.Should().BeFalse();
        listed[finishedEntry.Id].OwnedBookFinished.Should().BeTrue();
        listed[siblingEntry.Id].OwnedBookFinished.Should().BeTrue();
        listed[rereadEntry.Id].OwnedBookFinished.Should().BeFalse();
    }
}
