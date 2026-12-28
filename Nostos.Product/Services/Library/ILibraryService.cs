using System;
using System.Threading;
using System.Threading.Tasks;
using Nostos.Shared.Dtos;
using Nostos.Shared.Enums;

namespace Nostos.Backend.Services.Library;

/// <summary>A book as a text search needs it: no covers, editions or collections.</summary>
public sealed record LibraryBookScopeEntry(
    Guid Id,
    string Title,
    string? Author,
    string? FileName,
    bool HasFile)
{
    public static LibraryBookScopeEntry From(BookDto book) =>
        new(book.Id, book.Title, book.Author, book.FileName, book.HasFile);
}

/// <summary>
/// The memberships one <see cref="ILibraryService.ApplyBookCollectionChangesAsync"/>
/// call actually added and removed (issue #1625). A collection the book was
/// already in, or already out of, is in neither list: it changed nothing, so an
/// import's undo record never claims it.
/// </summary>
public sealed record LibraryBookCollectionChange(
    Guid BookId,
    IReadOnlyList<Guid> Added,
    IReadOnlyList<Guid> Removed);

/// <summary>
/// Canonical library domain service. REST endpoints, Ask Nostos and the UI
/// all call this one service; no surface computes or caches authoritative library
/// state. Mutations are exact-once through LibraryCommandReceipt.
/// </summary>
public interface ILibraryService
{
    // --- Read-only ---
    Task<LibraryCommandResultDto> ListBooksAsync(
        BookFilter filter,
        BookSort sort,
        string? search,
        int page,
        int pageSize,
        Guid? collectionId,
        bool? groupByWork = false,
        string? format = null,
        CancellationToken ct = default);

    Task<LibraryCommandResultDto> GetStatusCountsAsync(CancellationToken ct = default);

    Task<LibraryCommandResultDto> GetBookAsync(Guid bookId, CancellationToken ct = default);

    /// <summary>
    /// The books a text search may look in, as id/title/author/file only, in one
    /// query. With <paramref name="bookIds"/> (at most 32 distinct, request
    /// order, unknown ids dropped) it is those books; otherwise every book in
    /// <paramref name="collectionId"/> (descendants included) or in the whole
    /// library, in the same order and with the same rows as paging
    /// <see cref="ListBooksAsync"/> with <c>BookFilter.All</c>, capped at
    /// <paramref name="limit"/>.
    ///
    /// The default implementation pages the full-book reads, so a host that
    /// implements this interface without overriding it keeps working.
    /// </summary>
    async Task<IReadOnlyList<LibraryBookScopeEntry>> ListBookScopeAsync(
        IReadOnlyList<Guid>? bookIds,
        Guid? collectionId,
        int limit,
        CancellationToken ct = default)
    {
        var entries = new List<LibraryBookScopeEntry>();
        if (bookIds is { Count: > 0 })
        {
            foreach (var id in bookIds.Distinct().Take(32))
            {
                var result = await GetBookAsync(id, ct);
                if (result.Data is BookDto book)
                    entries.Add(LibraryBookScopeEntry.From(book));
            }
            return entries;
        }

        const int pageSize = 100;
        var page = 1;
        while (entries.Count < limit)
        {
            var result = await ListBooksAsync(
                BookFilter.All,
                BookSort.Title,
                search: null,
                page,
                pageSize,
                collectionId,
                groupByWork: false,
                format: null,
                ct);

            if (result.Data is not PaginatedResponse<BookDto> batch)
                break;

            var items = batch.Items.ToList();
            entries.AddRange(items.Select(LibraryBookScopeEntry.From));
            if (items.Count == 0 || entries.Count >= batch.TotalCount)
                break;
            page++;
        }

        return entries;
    }

    Task<LibraryResolveResult> ResolveBookAsync(LibraryResolveBookRequest request, CancellationToken ct = default);

    Task<LibraryCommandResultDto> ListCollectionsAsync(CancellationToken ct = default);

    /// <summary>
    /// REST-only descendant-inclusive book counts for every collection
    /// (sidebar). One grouped query for direct counts, then a post-order
    /// rollup in memory; never one query per collection.
    /// </summary>
    Task<LibraryCommandResultDto> ListCollectionCountsAsync(CancellationToken ct = default);

    Task<LibraryCommandResultDto> GetCollectionAsync(Guid collectionId, CancellationToken ct = default);

    // --- Mutations (all exact-once) ---
    /// <summary>
    /// Create or match a book by normalized identity. When
    /// <paramref name="strictConfirmation"/> is true (Ask Nostos), ambiguity returns
    /// confirmation_required instead of creating; when false (REST, preserving
    /// legacy UI behavior), ambiguity auto-creates while exact matches still
    /// match.
    /// </summary>
    Task<LibraryCommandResultDto> CreateOrMatchBookAsync(
        LibraryCreateBookRequest request,
        bool strictConfirmation,
        CancellationToken ct = default);

    /// <summary>
    /// Records that a book's file has been written to storage by the acquisition
    /// layer, together with where it came from.
    ///
    /// One receipt-guarded, transactional mutation that sets the file details and
    /// inserts the provenance row: doing it in two calls, or by writing through a
    /// repository, is exactly how a book ends up with a file nobody can trace or
    /// provenance pointing at a file that was never stored.
    /// </summary>
    Task<LibraryCommandResultDto> AttachAcquiredAssetAsync(
        LibraryAttachAcquiredAssetRequest request,
        CancellationToken ct = default);

    Task<LibraryCommandResultDto> UpdateBookAsync(LibraryUpdateBookRequest request, CancellationToken ct = default);

    /// <summary>
    /// Manual multi-edition override: merge <c>BookId</c>'s work into
    /// <c>TargetBookId</c>'s work, so both books (and everything already
    /// grouped with either of them) become editions of one work. Metadata is
    /// deliberately NOT consulted — differing title/author is the case this
    /// exists for.
    ///
    /// Rejects a self-link. A request whose two books already share a work —
    /// or that names the same pair twice in either order — succeeds as a
    /// no-op with no stateVersion bump. The target's work survives; the
    /// source work is deleted when the merge empties it.
    /// </summary>
    Task<LibraryCommandResultDto> LinkWorkAsync(LibraryLinkWorkRequest request, CancellationToken ct = default);

    /// <summary>
    /// Other works that look like the same book as <paramref name="bookId"/>
    /// (see <see cref="EditionMatcher.IsSuggestion"/>), one entry per work. Read
    /// only: it never links anything. The default is no suggestion, so a host
    /// that implements this interface without overriding it keeps working.
    /// </summary>
    Task<IReadOnlyList<EditionSuggestionDto>> FindEditionSuggestionsAsync(
        Guid bookId,
        CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyList<EditionSuggestionDto>>([]);

    /// <summary>
    /// Manual multi-edition override: move <c>BookId</c> out of its work into
    /// a NEW work carrying that book's own current title/author identity. The
    /// book always ends up with a valid work — never a null or empty WorkId.
    /// A book already alone in its work is a successful no-op.
    /// </summary>
    Task<LibraryCommandResultDto> UnlinkWorkAsync(LibraryUnlinkWorkRequest request, CancellationToken ct = default);

    /// <summary>
    /// High-frequency progress update. Deliberately NOT receipt-guarded
    /// (last-write-wins, idempotent by nature); validates 0..100. An ordinary
    /// save never clears FinishedAt (reaching 100 sets it when absent); only an
    /// explicit <paramref name="reopen"/> ("Read again") clears it, in the same
    /// transaction as the incoming position. A <paramref name="playbackRate"/>
    /// is the audiobook's saved speed (clamped to 0.5..3); null leaves it as it is.
    /// </summary>
    Task<LibraryCommandResultDto> UpdateProgressAsync(Guid bookId, string location, int percentage, double? playbackRate = null, bool reopen = false, CancellationToken ct = default);

    /// <summary>
    /// Resets a book's reading progress to the canonical "not started" state
    /// (LastLocation null, ProgressPercent 0, FinishedAt null, LastReadAt
    /// null). Explicit reset intent — deliberately NOT a 0% progress update,
    /// which would set LastReadAt to now and make the book look recently
    /// read. Like UpdateProgressAsync, deliberately NOT receipt-guarded
    /// (last-write-wins, idempotent by nature). An already-reset book
    /// succeeds as a no-op with no state-version change.
    /// </summary>
    Task<LibraryCommandResultDto> ResetProgressAsync(Guid bookId, bool allEditions = false, CancellationToken ct = default);

    /// <summary>
    /// Restores the place remembered before a large progress jump (unexpired
    /// within 14 days), clears the remembered values and returns the updated
    /// book DTO. Fails with <c>pre_jump_not_found</c> when none is active.
    /// </summary>
    Task<LibraryCommandResultDto> RestorePreJumpProgressAsync(Guid bookId, CancellationToken ct = default) =>
        Task.FromResult(new LibraryCommandResultDto(
            LibraryReplyFormatter.PreJumpNotFound,
            new LibraryErrorDto("pre_jump_not_found"),
            "0"));

    /// <summary>
    /// Clears the remembered pre-jump place and returns the updated book DTO.
    /// Fails with <c>pre_jump_not_found</c> when none is active.
    /// </summary>
    Task<LibraryCommandResultDto> DismissPreJumpProgressAsync(Guid bookId, CancellationToken ct = default) =>
        Task.FromResult(new LibraryCommandResultDto(
            LibraryReplyFormatter.PreJumpNotFound,
            new LibraryErrorDto("pre_jump_not_found"),
            "0"));

    /// <summary>
    /// Deletes the library row first (reading/notes FKs reject in-use books
    /// with book_in_use before any file is touched); the caller removes
    /// storage files only after this succeeds.
    /// </summary>
    Task<LibraryCommandResultDto> DeleteBookAsync(Guid bookId, CancellationToken ct = default);

    /// <summary>
    /// Update the life-cycle status of an in-flight or completed book import.
    /// High-frequency / internal milestone update, not receipt-guarded.
    /// </summary>
    Task<LibraryCommandResultDto> SetBookStatusAsync(
        Guid bookId,
        BookStatus status,
        string? statusMessage = null,
        CancellationToken ct = default);

    Task<LibraryCommandResultDto> CreateCollectionAsync(LibraryCreateCollectionRequest request, CancellationToken ct = default);

    Task<LibraryCommandResultDto> RenameCollectionAsync(LibraryRenameCollectionRequest request, CancellationToken ct = default);

    Task<LibraryCommandResultDto> MoveCollectionAsync(LibraryMoveCollectionRequest request, CancellationToken ct = default);

    /// <summary>
    /// Atomic full-replacement update (collections Phase 1): renames and/or
    /// moves a collection in ONE transaction with ONE receipt and at most
    /// ONE stateVersion bump. Missing/invalid name, invalid parent, cycles
    /// and normalized sibling collisions reject the whole update. When name
    /// and parent are both unchanged the operation succeeds as a no-op
    /// (receipt written, stateVersion untouched).
    /// </summary>
    Task<LibraryCommandResultDto> UpdateCollectionAsync(
        string clientId,
        string idempotencyKey,
        Guid collectionId,
        string name,
        Guid? parentId,
        CancellationToken ct = default);

    Task<LibraryCommandResultDto> DeleteCollectionAsync(LibraryDeleteCollectionRequest request, CancellationToken ct = default);

    /// <summary>
    /// Adds and removes one book's collection memberships in one transaction,
    /// addressing the exact rows named rather than replacing the set
    /// (issue #1625). Importers bring tags and shelves and take them back on
    /// undo; a full-replacement update would race another writer and drop a
    /// membership nobody asked about.
    ///
    /// A row already in the requested state is left alone, and a call that
    /// changes nothing succeeds without advancing the state version. Data is a
    /// <see cref="LibraryBookCollectionChange"/>: what actually changed.
    /// </summary>
    Task<LibraryCommandResultDto> ApplyBookCollectionChangesAsync(
        Guid bookId,
        IReadOnlyList<Guid> addCollectionIds,
        IReadOnlyList<Guid> removeCollectionIds,
        CancellationToken ct = default);
}
