using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Data.Interfaces;

public interface IBookRepository
{
    Task<BookModel?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>
    /// How many editions each listed work has, keyed by work id: one query for a
    /// page of notes, never one per note.
    /// </summary>
    Task<IReadOnlyDictionary<Guid, int>> CountEditionsByWorkAsync(
        IReadOnlyCollection<Guid> workIds,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Number of books that have an uploaded file. Used by the OPDS catalog
    /// feed to describe the whole collection without materializing it.
    /// </summary>
    Task<int> CountBooksWithFilesAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// One page of books that have an uploaded file, newest first. Used by the
    /// OPDS catalog feed.
    ///
    /// The ordering is total (creation date descending, then id) so that
    /// consecutive pages cannot repeat or skip a book at a shared timestamp.
    /// </summary>
    Task<List<BookModel>> GetBooksWithFilesPageAsync(int skip, int take, CancellationToken cancellationToken = default);

    /// <summary>
    /// Every edition of the named works, batch-loaded so resolvers and
    /// serializers (OPDS, the audiobook manifest) never query per book.
    /// </summary>
    Task<List<BookModel>> GetEditionsByWorkIdsAsync(
        IReadOnlyCollection<Guid> workIds,
        CancellationToken cancellationToken = default);

    Task UpdateAsync(BookModel book, CancellationToken cancellationToken = default);
}
