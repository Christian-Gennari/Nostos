using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Data.Repositories;

public class BookRepository : IBookRepository
{
    // "The library's downloadable books" — one definition so the OPDS feed's
    // page query and its total count can never disagree about what the
    // catalogue contains.
    private static readonly Expression<Func<BookModel, bool>> BooksWithFiles = b =>
        b.FileDetails.HasFile
        && (b.FileDetails.FileName != null || b.FileDetails.TracksJson != null);

    private readonly NostosDbContext _db;

    public BookRepository(NostosDbContext db)
    {
        _db = db;
    }

    public async Task<BookModel?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default)
    {
        // A LINQ query (not Find) so the Work auto-include applies: resolvers
        // and manifest writers read the book's values from its work.
        return await _db.Books.SingleOrDefaultAsync(b => b.Id == id, cancellationToken);
    }

    public async Task<IReadOnlyDictionary<Guid, int>> CountEditionsByWorkAsync(
        IReadOnlyCollection<Guid> workIds,
        CancellationToken cancellationToken = default)
    {
        if (workIds.Count == 0) return new Dictionary<Guid, int>();

        return await _db.Books
            .AsNoTracking()
            .Where(b => workIds.Contains(b.WorkId))
            .GroupBy(b => b.WorkId)
            .Select(g => new { WorkId = g.Key, Count = g.Count() })
            .ToDictionaryAsync(row => row.WorkId, row => row.Count, cancellationToken);
    }

    public async Task<int> CountBooksWithFilesAsync(CancellationToken cancellationToken = default)
    {
        return await _db.Books.AsNoTracking().CountAsync(BooksWithFiles, cancellationToken);
    }

    public async Task<List<BookModel>> GetBooksWithFilesPageAsync(
        int skip,
        int take,
        CancellationToken cancellationToken = default)
    {
        return await _db
            .Books.AsNoTracking()
            .Where(BooksWithFiles)
            // Creation date is not unique (an import can create several books in
            // the same tick), and SQLite is free to return tied rows in any
            // order — which would let a paged feed repeat one book and skip
            // another. The id is the tiebreaker that makes the ordering total.
            .OrderByDescending(b => b.CreatedAt)
            .ThenBy(b => b.Id)
            .Skip(skip)
            .Take(take)
            .Select(BookReadShapes.WithoutLocations)
            .ToListAsync(cancellationToken);
    }

    public async Task<List<BookModel>> GetEditionsByWorkIdsAsync(
        IReadOnlyCollection<Guid> workIds,
        CancellationToken cancellationToken = default)
    {
        if (workIds.Count == 0)
            return [];

        var ids = workIds.Where(id => id != Guid.Empty).Distinct().ToList();
        if (ids.Count == 0)
            return [];

        return await _db.Books
            .AsNoTracking()
            .Where(b => ids.Contains(b.WorkId))
            .Select(BookReadShapes.WithoutLocations)
            .ToListAsync(cancellationToken);
    }

    public async Task UpdateAsync(BookModel book, CancellationToken cancellationToken = default)
    {
        // Entity is likely already tracked, so Update usually just means SaveChanges
        // But explicit Update call is safe.
        _db.Books.Update(book);
        await _db.SaveChangesAsync(cancellationToken);
    }
}
