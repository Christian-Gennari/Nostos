using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Nostos.Shared.Enums;
using Xunit;

namespace Nostos.Backend.Tests.Services.Library;

/// <summary>
/// Issue #1611: progress, reset, status and delete used to hand-roll their own
/// transaction and revision advance. They now run through
/// <see cref="Nostos.Backend.Services.Library.LibraryMutationExecutor"/>'s gate,
/// so each of them still advances the committed state version exactly once, and
/// a command that wrote nothing still advances nothing.
/// </summary>
public sealed class LibraryProgressServiceTests
{
    [Fact]
    public async Task Progress_update_advances_the_committed_version_and_returns_it()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Progress.UpdateProgressAsync(bookId, "cfi(/6/4)", 40);

        var after = await graph.CommittedVersionAsync();
        long.Parse(result.StateVersion).Should().Be(after).And.BeGreaterThan(before);
        after.Should().Be(before + 1, "one progress save is one revision advance");
    }

    [Fact]
    public async Task Progress_update_below_100_on_a_finished_book_preserves_finished_at()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        await graph.Progress.UpdateProgressAsync(bookId, "finish", 100, playbackRate: 1.5);
        DateTime? originalFinishedAt;
        await using (var db = await graph.Contexts.CreateDbContextAsync())
        {
            var progress = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
            originalFinishedAt = progress.FinishedAt;
            originalFinishedAt.Should().NotBeNull();
        }

        var result = await graph.Progress.UpdateProgressAsync(bookId, "loc-26", 26, playbackRate: 1.75);

        result.Data.Should().BeEquivalentTo(new { updated = true });
        await using var check = await graph.Contexts.CreateDbContextAsync();
        var stored = (await check.Books.SingleAsync(b => b.Id == bookId)).Progress;
        stored.ProgressPercent.Should().Be(26);
        stored.LastLocation.Should().Be("loc-26");
        stored.PlaybackRate.Should().Be(1.75);
        stored.FinishedAt.Should().Be(originalFinishedAt,
            "an ordinary progress save never clears FinishedAt");
    }

    [Fact]
    public async Task Progress_update_with_reopen_clears_finished_at_and_stores_the_new_position()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        await graph.Progress.UpdateProgressAsync(bookId, "finish", 100, playbackRate: 1.5);
        await using (var db = await graph.Contexts.CreateDbContextAsync())
        {
            (await db.Books.SingleAsync(b => b.Id == bookId)).Progress.FinishedAt.Should().NotBeNull();
        }

        var result = await graph.Progress.UpdateProgressAsync(
            bookId, "reopen-loc", 26, playbackRate: 1.25, reopen: true);

        result.Data.Should().BeEquivalentTo(new { updated = true });
        await using var check = await graph.Contexts.CreateDbContextAsync();
        var stored = (await check.Books.SingleAsync(b => b.Id == bookId)).Progress;
        stored.FinishedAt.Should().BeNull("reopen clears the finished state");
        stored.ProgressPercent.Should().Be(26);
        stored.LastLocation.Should().Be("reopen-loc");
        stored.PlaybackRate.Should().Be(1.25);
        stored.LastReadAt.Should().NotBeNull();
    }

    [Fact]
    public async Task Progress_update_for_a_missing_book_advances_nothing()
    {
        using var graph = new LibraryTestGraph();
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Progress.UpdateProgressAsync(Guid.NewGuid(), "cfi", 10);

        ((LibraryErrorDto)result.Data!).Code.Should().Be("book_not_found");
        (await graph.CommittedVersionAsync()).Should().Be(before);
    }

    [Fact]
    public async Task Progress_reset_advances_the_committed_version()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        await graph.Progress.UpdateProgressAsync(bookId, "cfi", 100);
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Progress.ResetProgressAsync(bookId);

        var after = await graph.CommittedVersionAsync();
        result.Data.Should().BeEquivalentTo(new { updated = true });
        long.Parse(result.StateVersion).Should().Be(after).And.Be(before + 1);
    }

    [Fact]
    public async Task Progress_reset_of_an_already_reset_book_advances_nothing()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Progress.ResetProgressAsync(bookId);

        result.Data.Should().BeEquivalentTo(new { updated = false });
        result.StateVersion.Should().Be(before.ToString());
        (await graph.CommittedVersionAsync()).Should().Be(before);
    }

    [Fact]
    public async Task Book_status_update_advances_the_committed_version()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Progress.SetBookStatusAsync(bookId, BookStatus.Failed, "testing");

        var after = await graph.CommittedVersionAsync();
        long.Parse(result.StateVersion).Should().Be(after).And.Be(before + 1);

        await using var db = await graph.Contexts.CreateDbContextAsync();
        var stored = await db.Books.SingleAsync(b => b.Id == bookId);
        stored.Status.Should().Be(BookStatus.Failed);
        stored.StatusMessage.Should().Be("testing");
    }

    [Fact]
    public async Task Book_delete_advances_the_committed_version_and_removes_the_empty_work()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Books.DeleteAsync(bookId);

        var after = await graph.CommittedVersionAsync();
        long.Parse(result.StateVersion).Should().Be(after).And.BeGreaterThan(before);

        await using var db = await graph.Contexts.CreateDbContextAsync();
        (await db.Books.CountAsync()).Should().Be(0);
        (await db.Works.CountAsync()).Should().Be(0, "a work with no editions left is removed with its last book");
    }

    [Fact]
    public async Task Book_delete_for_a_missing_book_advances_nothing()
    {
        using var graph = new LibraryTestGraph();
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Books.DeleteAsync(Guid.NewGuid());

        ((LibraryErrorDto)result.Data!).Code.Should().Be("book_not_found");
        (await graph.CommittedVersionAsync()).Should().Be(before);
    }

    // ------------------------------------------------------------------
    // Progress jump safety net
    // ------------------------------------------------------------------

    [Fact]
    public async Task Jump_of_at_least_five_points_records_the_previous_place()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);

        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await using (var db = await graph.Contexts.CreateDbContextAsync())
        {
            var progress = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
            progress.PreJumpRecordedAt.Should().BeNull("starting a book is not a jump");
        }

        await graph.Progress.UpdateProgressAsync(bookId, "loc-12", 12);

        await using var check = await graph.Contexts.CreateDbContextAsync();
        var stored = (await check.Books.SingleAsync(b => b.Id == bookId)).Progress;
        stored.LastLocation.Should().Be("loc-12");
        stored.ProgressPercent.Should().Be(12);
        stored.PreJumpLocation.Should().Be("loc-56");
        stored.PreJumpPercent.Should().Be(56);
        stored.PreJumpRecordedAt.Should().BeCloseTo(DateTime.UtcNow, TimeSpan.FromMinutes(1));

        var dto = (BookDto)(await graph.Reads.GetBookAsync(bookId)).Data!;
        dto.ProgressPercent.Should().Be(12);
        dto.PreJumpLocation.Should().Be("loc-56");
        dto.PreJumpPercent.Should().Be(56);
        dto.PreJumpRecordedAt.Should().NotBeNull();
    }

    [Fact]
    public async Task Jump_below_five_points_does_not_record_a_pre_jump_place()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);

        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-52", 52);

        await using var db = await graph.Contexts.CreateDbContextAsync();
        var progress = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
        progress.PreJumpLocation.Should().BeNull();
        progress.PreJumpPercent.Should().BeNull();
        progress.PreJumpRecordedAt.Should().BeNull();
    }

    [Fact]
    public async Task Later_saves_near_the_new_place_do_not_overwrite_the_pre_jump_place()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);

        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-12", 12);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-13", 13);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-29", 29);

        await using var db = await graph.Contexts.CreateDbContextAsync();
        var progress = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
        progress.LastLocation.Should().Be("loc-29");
        progress.ProgressPercent.Should().Be(29);
        progress.PreJumpLocation.Should().Be("loc-56");
        progress.PreJumpPercent.Should().Be(56);
    }

    [Fact]
    public async Task Returning_within_five_points_of_the_pre_jump_place_clears_it()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);

        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-12", 12);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-53", 53);

        await using var db = await graph.Contexts.CreateDbContextAsync();
        var progress = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
        progress.LastLocation.Should().Be("loc-53");
        progress.ProgressPercent.Should().Be(53);
        progress.PreJumpLocation.Should().BeNull();
        progress.PreJumpPercent.Should().BeNull();
        progress.PreJumpRecordedAt.Should().BeNull();
    }

    [Fact]
    public async Task Restore_endpoint_service_restores_place_and_clears_pre_jump()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);

        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-12", 12);
        var before = await graph.CommittedVersionAsync();

        var result = await graph.Progress.RestorePreJumpProgressAsync(bookId);

        var after = await graph.CommittedVersionAsync();
        after.Should().BeGreaterThan(before);
        result.Data.Should().BeOfType<BookDto>();
        var dto = (BookDto)result.Data!;
        dto.ProgressPercent.Should().Be(56);
        dto.LastLocation.Should().Be("loc-56");
        dto.PreJumpLocation.Should().BeNull();
        dto.PreJumpPercent.Should().BeNull();
        dto.PreJumpRecordedAt.Should().BeNull();

        await using var db = await graph.Contexts.CreateDbContextAsync();
        var stored = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
        stored.LastLocation.Should().Be("loc-56");
        stored.ProgressPercent.Should().Be(56);
        stored.PreJumpLocation.Should().BeNull();
        stored.PreJumpPercent.Should().BeNull();
        stored.PreJumpRecordedAt.Should().BeNull();
        stored.LastReadAt.Should().NotBeNull();
    }

    [Fact]
    public async Task Restore_undoes_an_accidental_jump_to_finished()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);

        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "end", 100);
        await using (var db = await graph.Contexts.CreateDbContextAsync())
        {
            var finished = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
            finished.FinishedAt.Should().NotBeNull();
            finished.PreJumpPercent.Should().Be(56);
        }

        var result = await graph.Progress.RestorePreJumpProgressAsync(bookId);

        var dto = (BookDto)result.Data!;
        dto.ProgressPercent.Should().Be(56);
        dto.LastLocation.Should().Be("loc-56");
        dto.FinishedAt.Should().BeNull("an accidental finish is undone by restore");
        dto.PreJumpPercent.Should().BeNull();
    }

    [Fact]
    public async Task Dismiss_clears_pre_jump_without_moving_progress()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);

        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-12", 12);

        var result = await graph.Progress.DismissPreJumpProgressAsync(bookId);

        var dto = (BookDto)result.Data!;
        dto.ProgressPercent.Should().Be(12);
        dto.LastLocation.Should().Be("loc-12");
        dto.PreJumpPercent.Should().BeNull();
        dto.PreJumpLocation.Should().BeNull();
        dto.PreJumpRecordedAt.Should().BeNull();

        var missing = await graph.Progress.DismissPreJumpProgressAsync(bookId);
        ((LibraryErrorDto)missing.Data!).Code.Should().Be("pre_jump_not_found");
    }

    [Fact]
    public async Task Restore_without_an_active_pre_jump_returns_pre_jump_not_found()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);

        var result = await graph.Progress.RestorePreJumpProgressAsync(bookId);

        ((LibraryErrorDto)result.Data!).Code.Should().Be("pre_jump_not_found");
    }

    [Fact]
    public async Task Pre_jump_older_than_fourteen_days_expires_and_is_hidden_from_the_dto()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-12", 12);
        await using (var db = await graph.Contexts.CreateDbContextAsync())
        {
            var book = await db.Books.SingleAsync(b => b.Id == bookId);
            book.Progress.PreJumpRecordedAt = DateTime.UtcNow.AddDays(-15);
            await db.SaveChangesAsync();
        }

        var dto = (BookDto)(await graph.Reads.GetBookAsync(bookId)).Data!;
        dto.ProgressPercent.Should().Be(12);
        dto.PreJumpLocation.Should().BeNull();
        dto.PreJumpPercent.Should().BeNull();
        dto.PreJumpRecordedAt.Should().BeNull();

        var restore = await graph.Progress.RestorePreJumpProgressAsync(bookId);
        ((LibraryErrorDto)restore.Data!).Code.Should().Be("pre_jump_not_found");
        await using var check = await graph.Contexts.CreateDbContextAsync();
        var stored = (await check.Books.SingleAsync(b => b.Id == bookId)).Progress;
        stored.ProgressPercent.Should().Be(12, "an expired pre-jump place cannot be restored");
    }

    [Fact]
    public async Task Reset_progress_clears_the_pre_jump_place()
    {
        using var graph = new LibraryTestGraph();
        var bookId = await CreateBookAsync(graph);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-56", 56);
        await graph.Progress.UpdateProgressAsync(bookId, "loc-12", 12);

        await graph.Progress.ResetProgressAsync(bookId);

        await using var db = await graph.Contexts.CreateDbContextAsync();
        var progress = (await db.Books.SingleAsync(b => b.Id == bookId)).Progress;
        progress.ProgressPercent.Should().Be(0);
        progress.PreJumpLocation.Should().BeNull();
        progress.PreJumpPercent.Should().BeNull();
        progress.PreJumpRecordedAt.Should().BeNull();
    }

    private static async Task<Guid> CreateBookAsync(LibraryTestGraph graph)
    {
        var created = await graph.Books.CreateOrMatchAsync(
            new LibraryCreateBookRequest(
                "test-client",
                $"k-{Guid.NewGuid():N}",
                "physical",
                "Progress Book",
                Author: "Author A"),
            strictConfirmation: false);
        return ((LibraryCreateOrMatchResultDto)created.Data!).BookId!.Value;
    }
}
