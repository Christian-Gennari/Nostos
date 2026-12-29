using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Services.Ruelle;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Data.Repositories;

public class NoteRepository : INoteRepository
{
    private readonly NostosDbContext _db;

    public NoteRepository(NostosDbContext db)
    {
        _db = db;
    }

    public async Task<List<NoteModel>> GetByBookIdAsync(
        Guid bookId,
        CancellationToken cancellationToken = default)
    {
        // Oldest first, with Id as a tiebreak: the book page shows the latest notes
        // at the end of a collapsed feed, which needs a defined order (#1062).
        return await _db.Notes.Where(n => n.BookId == bookId)
            .OrderBy(n => n.CreatedAt).ThenBy(n => n.Id)
            .ToListWithBookHeadlineAsync(cancellationToken);
    }

    public async Task<NoteModel?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default)
    {
        return await _db.Notes.FindAsync([id], cancellationToken);
    }

    public async Task<NoteModel?> GetByIdWithTopicsAsync(
        Guid id,
        CancellationToken cancellationToken = default)
    {
        // Tracked for the edit that follows, so without the book: a tracked note
        // would drag the whole book row along. The caller reloads the saved note
        // with GetByIdWithBookAsync for its reply.
        return await _db
            .Notes.Include(n => n.NoteTopics)
            .FirstOrDefaultAsync(n => n.Id == id, cancellationToken);
    }

    public async Task<NoteModel?> GetForReadingAsync(
        Guid id,
        CancellationToken cancellationToken = default)
    {
        var notes = await _db.Notes
            .Include(n => n.NoteTopics).ThenInclude(nc => nc.Topic)
            .Where(n => n.Id == id)
            .ToListWithBookHeadlineAsync(cancellationToken);
        return notes.FirstOrDefault();
    }

    public async Task<List<NoteModel>> GetManyForReadingAsync(
        IReadOnlyCollection<Guid> ids,
        CancellationToken cancellationToken = default)
    {
        return await _db.Notes
            .Include(n => n.NoteTopics)
            .ThenInclude(nc => nc.Topic)
            .Where(n => ids.Contains(n.Id))
            .ToListWithBookHeadlineAsync(cancellationToken);
    }

    public async Task<List<NoteModel>> GetManyWithTopicsAsync(
        IReadOnlyCollection<Guid> ids,
        CancellationToken cancellationToken = default)
    {
        return await _db.Notes
            .Include(n => n.NoteTopics).ThenInclude(link => link.Topic)
            .Where(n => ids.Contains(n.Id))
            .ToListAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<NoteTopicLink>> GetTopicLinksAsync(
        Guid noteId,
        CancellationToken cancellationToken = default)
    {
        // AsNoTracking: this is a check of the committed links, never a read
        // that the caller edits.
        return await _db.NoteTopics
            .AsNoTracking()
            .Where(nc => nc.NoteId == noteId)
            .Select(nc => new NoteTopicLink(nc.TopicId, nc.Topic!.Topic))
            .ToListAsync(cancellationToken);
    }

    public async Task<NoteModel?> GetByIdWithBookAsync(
        Guid id,
        CancellationToken cancellationToken = default)
    {
        var notes = await _db.Notes.Where(n => n.Id == id).ToListWithBookHeadlineAsync(cancellationToken);
        return notes.FirstOrDefault();
    }

    public Task AddAsync(NoteModel note, CancellationToken cancellationToken = default)
    {
        if (cancellationToken.IsCancellationRequested)
            return Task.FromCanceled(cancellationToken);

        _db.Notes.Add(note);
        // Don't save here — the endpoint calls ProcessNoteAsync first, then saves
        return Task.CompletedTask;
    }

    public async Task SaveChangesAsync(CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        await _db.SaveChangesAsync(cancellationToken);
    }

    public async Task<NoteCommandReceipt?> GetReceiptAsync(
        string clientId,
        string idempotencyKey,
        CancellationToken cancellationToken = default)
    {
        // AsNoTracking keeps the replay read out of the change tracker; the
        // stored result is returned as-is and never mutated.
        return await _db
            .NoteCommandReceipts.AsNoTracking()
            .FirstOrDefaultAsync(
                r => r.ClientId == clientId && r.IdempotencyKey == idempotencyKey,
                cancellationToken);
    }

    public Task AddReceiptAsync(NoteCommandReceipt receipt, CancellationToken cancellationToken = default)
    {
        if (cancellationToken.IsCancellationRequested)
            return Task.FromCanceled(cancellationToken);

        // Don't save here — the service writes the note and its receipt inside
        // one transaction, then commits.
        _db.NoteCommandReceipts.Add(receipt);
        return Task.CompletedTask;
    }

    public async Task<bool> HasReceiptForNoteAsync(
        string clientId,
        Guid noteId,
        CancellationToken cancellationToken = default)
    {
        // Containment narrows the candidates, but note text may itself mention
        // another note's id. Only the receipt's result id proves ownership.
        var id = noteId.ToString();
        var receipts = await _db.NoteCommandReceipts.AsNoTracking()
            .Where(r => r.ClientId == clientId && r.ResultJson.Contains(id))
            .Select(r => r.ResultJson)
            .ToListAsync(cancellationToken);
        return receipts.Any(json =>
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.TryGetProperty("value", out var value)
                && value.ValueKind == JsonValueKind.Object
                && value.TryGetProperty("id", out var resultId)
                && resultId.TryGetGuid(out var capturedId)
                && capturedId == noteId;
        });
    }

    public async Task DeleteAsync(NoteModel note, CancellationToken cancellationToken = default)
    {
        await RuelleTombstones.RecordNoteDeletedAsync(
            _db, note.Id, note.BookId, DateTime.UtcNow, cancellationToken);
        _db.Notes.Remove(note);
        await _db.SaveChangesAsync(cancellationToken);
    }

    public async Task DeleteTopicLinksAsync(Guid noteId, CancellationToken cancellationToken = default)
    {
        // ExecuteDelete bypasses the change tracker. The revision row is
        // advanced FIRST, before the portable rows, so every portable writer
        // takes the singleton lock in the same order (issue #679 Slice 11).
        await using var transaction = await _db.Database.BeginTransactionAsync(cancellationToken);
        await LibraryRevision.AdvanceAndGetAsync(_db, cancellationToken);
        await _db.NoteTopics.Where(nc => nc.NoteId == noteId).ExecuteDeleteAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }
    public Task<List<NoteModel>> SearchByTextAsync(
        string query,
        int limit,
        IReadOnlyCollection<Guid>? bookIds = null,
        CancellationToken cancellationToken = default) =>
        SearchByAllTermsAsync([query], limit, bookIds, cancellationToken: cancellationToken);

    /// <summary>
    /// Notes where EVERY term appears in at least one of the fields a person
    /// would describe a note by: its text, its quotation, its passage title,
    /// its linked topic names, or its book's title or author (issue #1038, #1744).
    /// One term is the plain phrase search; several let "schopenhauer will"
    /// find his notes about the will although no single field holds both words.
    /// </summary>
    public async Task<List<NoteModel>> SearchByAllTermsAsync(
        IReadOnlyList<string> terms,
        int limit,
        IReadOnlyCollection<Guid>? bookIds = null,
        bool forgiving = false,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();

        var cleaned = terms.Select(t => t.Trim()).Where(t => t.Length > 0).Distinct().ToList();
        if (cleaned.Count == 0 || bookIds is { Count: 0 }) return [];

        var notes = _db
            .Notes.Include(n => n.NoteTopics)
            .ThenInclude(nc => nc.Topic)
            .AsQueryable();

        if (bookIds is { Count: > 0 })
            notes = notes.Where(n => bookIds.Contains(n.BookId));

        var scoped = notes;
        foreach (var term in cleaned)
            notes = WhereAnyFieldContains(notes, term);

        var found = await notes
            .OrderByDescending(n => n.CreatedAt)
            .Take(limit)
            .ToListWithBookHeadlineAsync(cancellationToken);
        if (found.Count > 0 || !forgiving)
            return found;

        // Nothing contains the words as typed: try again ignoring accents and
        // forgiving a small typo (issue #1380).
        var fuzzyIds = await FuzzyNoteIdsAsync(scoped, cleaned, cancellationToken);
        if (fuzzyIds.Count == 0)
            return [];
        return await scoped
            .Where(n => fuzzyIds.Contains(n.Id))
            .OrderByDescending(n => n.CreatedAt)
            .Take(limit)
            .ToListWithBookHeadlineAsync(cancellationToken);
    }

    public async Task<List<NoteModel>> GetWithoutTopicsAsync(
        int limit,
        int offset,
        CancellationToken cancellationToken = default)
    {
        return await _db.Notes
            .Where(n => !n.NoteTopics.Any())
            // `Id` breaks CreatedAt ties. Without it two notes saved in the same
            // tick can swap places between two page requests, which makes an
            // offset page skip one row and show another twice.
            .OrderByDescending(n => n.CreatedAt)
            .ThenBy(n => n.Id)
            .Skip(offset)
            .Take(limit)
            .ToListWithBookHeadlineAsync(cancellationToken);
    }

    public async Task<(List<NoteModel> Items, int Total)> BrowseAsync(
        NoteBrowseQuery query,
        int limit,
        int offset,
        CancellationToken cancellationToken = default)
    {
        var notes = await FilterAsync(query, cancellationToken);
        var total = await notes.CountAsync(cancellationToken);
        var ordered = query.Order switch
        {
            NoteBrowseOrder.Oldest => notes.OrderBy(n => n.CreatedAt).ThenBy(n => n.Id),
            // Notes without a book row sort last rather than first.
            NoteBrowseOrder.Book => notes
                .OrderBy(n => n.Book == null)
                .ThenBy(n => n.Book!.Title.ToLower())
                // Editions of one book sit together under it.
                .ThenBy(n => n.Book!.WorkId)
                .ThenBy(n => n.BookId)
                .ThenBy(n => n.CreatedAt)
                .ThenBy(n => n.Id),
            _ => notes.OrderByDescending(n => n.CreatedAt).ThenBy(n => n.Id),
        };
        var items = await ordered.Skip(offset).Take(limit)
            .Include(n => n.NoteTopics).ThenInclude(nc => nc.Topic)
            .ToListWithBookHeadlineAsync(cancellationToken);
        return (items, total);
    }

    public async Task<IReadOnlyList<NoteBookFacetDto>> GetBookFacetsAsync(
        NoteBrowseQuery query,
        CancellationToken cancellationToken = default)
    {
        var rows = await (await FilterAsync(query with { BookId = null, WorkId = null }, cancellationToken))
            .GroupBy(note => new
            {
                note.BookId,
                WorkId = note.Book != null ? (Guid?)note.Book.WorkId : null,
                Title = note.Book != null ? note.Book.Title : string.Empty,
                Author = note.Book != null ? note.Book.Author : null,
            })
            .Select(group => new { group.Key.BookId, group.Key.WorkId, group.Key.Title, group.Key.Author, Count = group.Count() })
            .ToListAsync(cancellationToken);

        // A book is listed once however many editions it has: its editions'
        // notes are counted together, under the title and author of the edition
        // whose id sorts first so the entry does not change between requests.
        return rows
            .GroupBy(row => row.WorkId ?? row.BookId)
            .Select(group =>
            {
                var first = group.OrderBy(row => row.BookId).First();
                return new NoteBookFacetDto(
                    first.BookId, first.Title, first.Author, group.Sum(row => row.Count), first.WorkId);
            })
            // The same order as the list's "by book": title ignoring case, a note
            // whose book row is gone last.
            .OrderBy(row => row.BookTitle.Length == 0)
            .ThenBy(row => row.BookTitle.ToLowerInvariant(), StringComparer.Ordinal)
            .ThenBy(row => row.BookId)
            .ToList();
    }

    public async Task<NoteSummaryDto> GetSummaryAsync(CancellationToken cancellationToken = default)
    {
        // One pass, the shape TopicRepository.GetStatsAsync already uses.
        var summary = await _db.Notes
            .Select(n => new { Passage = n.Kind == NoteKinds.Passage, Unsorted = !n.NoteTopics.Any() })
            .GroupBy(_ => 1)
            .Select(group => new NoteSummaryDto(
                group.Count(),
                group.Count(n => n.Passage),
                group.Count(n => n.Unsorted)))
            .SingleOrDefaultAsync(cancellationToken);
        return summary ?? new NoteSummaryDto(0, 0, 0);
    }

    /// <summary>The notes in one place of the Brain, before order and paging.</summary>
    private async Task<IQueryable<NoteModel>> FilterAsync(
        NoteBrowseQuery query,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        var notes = _db.Notes.AsNoTracking().AsQueryable();
        if (query.BookId is { } bookId) notes = notes.Where(n => n.BookId == bookId);
        if (query.WorkId is { } workId) notes = notes.Where(n => n.Book!.WorkId == workId);
        if (!string.IsNullOrEmpty(query.Kind)) notes = notes.Where(n => n.Kind == query.Kind);
        if (query.WithoutTopics) notes = notes.Where(n => !n.NoteTopics.Any());
        if (query.TopicId is { } topicId)
            notes = notes.Where(n => n.NoteTopics.Any(link => link.TopicId == topicId));
        if (query.WithTopicId is { } withTopicId)
            notes = notes.Where(n => n.NoteTopics.Any(link => link.TopicId == withTopicId));
        var term = query.Text?.Trim();
        if (!string.IsNullOrEmpty(term))
        {
            var matched = WhereAnyFieldContains(notes, term);
            if (await matched.AnyAsync(cancellationToken))
                return matched;

            // Nothing contains the text as typed: ignore accents and forgive a
            // small typo before saying there is nothing (issue #1380).
            var fuzzyIds = await FuzzyNoteIdsAsync(notes, [term], cancellationToken);
            return notes.Where(n => fuzzyIds.Contains(n.Id));
        }
        return notes;
    }

    /// <summary>The most notes read to look for accent or typo matches.</summary>
    private const int FuzzyCandidateCap = 20000;

    /// <summary>
    /// Ids of the notes in <paramref name="scope"/> that match every term once
    /// accents and case are ignored, or with a small typo. SQL LIKE cannot do
    /// this alike on SQLite and PostgreSQL, so it runs in memory over the
    /// searchable fields of the notes in scope, and only as the fallback when
    /// the exact search found nothing.
    /// </summary>
    private static async Task<List<Guid>> FuzzyNoteIdsAsync(
        IQueryable<NoteModel> scope,
        IReadOnlyList<string> terms,
        CancellationToken cancellationToken)
    {
        var rows = await scope
            .AsNoTracking()
            .OrderBy(n => n.Id)
            .Select(n => new
            {
                n.Id,
                n.Content,
                n.SelectedText,
                n.PassageTitle,
                Topics = n.NoteTopics
                    .Where(nt => nt.Topic != null)
                    .Select(nt => nt.Topic!.Topic)
                    .ToList(),
                BookTitle = n.Book != null ? n.Book.Title : null,
                BookAuthor = n.Book != null ? n.Book.Author : null,
            })
            .Take(FuzzyCandidateCap)
            .ToListAsync(cancellationToken);
        var candidates = rows
            .Select(r => new FuzzyRow(
                r.Id,
                $"{r.Content} {r.SelectedText} {r.PassageTitle} {string.Join(' ', r.Topics)}",
                $"{r.BookTitle} {r.BookAuthor}"))
            .ToList();

        IEnumerable<Guid>? ids = null;
        foreach (var term in terms)
        {
            var matched = LibrarySearchMatcher
                .Match(term, candidates, r => r.Text, r => r.Book)
                .Select(r => r.Id);
            ids = ids is null ? matched : ids.Intersect(matched);
        }
        return ids?.ToList() ?? [];
    }

    private sealed record FuzzyRow(Guid Id, string? Text, string? Book);

    public async Task<int> CountWithoutTopicsAsync(CancellationToken cancellationToken = default)
    {
        return await _db.Notes.CountAsync(n => !n.NoteTopics.Any(), cancellationToken);
    }

    public Task<int> CountAsync(CancellationToken cancellationToken = default) =>
        _db.Notes.CountAsync(cancellationToken);

    public Task<int> CountResurfacedAsync(
        DateTime beforeUtc,
        CancellationToken cancellationToken = default) =>
        ResurfacedCandidates(beforeUtc).CountAsync(cancellationToken);

    public async Task<NoteModel?> GetResurfacedAsync(
        DateTime beforeUtc,
        int index,
        CancellationToken cancellationToken = default)
    {
        var notes = await ResurfacedCandidates(beforeUtc)
            .OrderBy(n => n.Id)
            .Skip(Math.Max(index, 0))
            .Take(1)
            .ToListWithBookHeadlineAsync(cancellationToken);
        return notes.FirstOrDefault();
    }

    /// <summary>
    /// The notes a daily highlight may pick from: a normal note with a quote,
    /// on an existing book, made strictly before the instant.
    /// </summary>
    private IQueryable<NoteModel> ResurfacedCandidates(DateTime beforeUtc) =>
        _db.Notes.AsNoTracking().Where(n =>
            n.Kind != NoteKinds.Passage
            && n.SelectedText != null
            && n.SelectedText.Trim() != ""
            && n.Book != null
            && n.CreatedAt < beforeUtc);

    public async Task<IReadOnlyList<NoteBookCount>> GetBookCountsAsync(
        int limit,
        CancellationToken cancellationToken = default)
    {
        var take = Math.Clamp(limit, 1, 50);
        var rows = await _db.Notes
            .AsNoTracking()
            .GroupBy(note => new
            {
                note.BookId,
                BookTitle = note.Book != null ? note.Book.Title : string.Empty,
            })
            .Select(group => new
            {
                group.Key.BookId,
                group.Key.BookTitle,
                NoteCount = group.Count(),
            })
            .OrderByDescending(item => item.NoteCount)
            .ThenBy(item => item.BookTitle)
            .ThenBy(item => item.BookId)
            .Take(take)
            .ToListAsync(cancellationToken);

        return rows
            .Select(item => new NoteBookCount(
                item.BookId,
                item.BookTitle,
                item.NoteCount))
            .ToList();
    }

    /// <summary>
    /// Notes where <paramref name="term"/> appears in a field a person would
    /// describe the note by: its text, its quotation, its passage title, its
    /// linked topic names, or its book's title or author (issue #1038, #1744).
    /// Search and Browse share this so the two boxes never disagree.
    ///
    /// Each field is tried as typed and lower-cased. SQLite's LIKE ignores ASCII
    /// case but its lower() leaves "Å" alone, so the as-typed form keeps "Åsa"
    /// finding "Åsa"; PostgreSQL's LIKE is case-sensitive, so the lower-cased
    /// form is what lets "schopenhauer" find "Schopenhauer" on Cloud.
    /// </summary>
    private static IQueryable<NoteModel> WhereAnyFieldContains(IQueryable<NoteModel> notes, string term)
    {
        var typed = SqlLikePatternHelper.Contains(term);
        var lower = SqlLikePatternHelper.Contains(term.ToLowerInvariant());
        // Quotes saved before ligatures were cleaned still hold "ﬁ" for "fi".
        var ligatured = TextLigatures.LigatureForm(term);
        if (ligatured is not null)
        {
            var ligTyped = SqlLikePatternHelper.Contains(ligatured);
            var ligLower = SqlLikePatternHelper.Contains(ligatured.ToLowerInvariant());
            return notes.Where(n =>
                EF.Functions.Like(n.Content, typed, SqlLikePatternHelper.EscapeChar)
                || EF.Functions.Like(n.Content.ToLower(), lower, SqlLikePatternHelper.EscapeChar)
                || (n.SelectedText != null
                    && (EF.Functions.Like(n.SelectedText, typed, SqlLikePatternHelper.EscapeChar)
                        || EF.Functions.Like(n.SelectedText.ToLower(), lower, SqlLikePatternHelper.EscapeChar)
                        || EF.Functions.Like(n.SelectedText, ligTyped, SqlLikePatternHelper.EscapeChar)
                        || EF.Functions.Like(n.SelectedText.ToLower(), ligLower, SqlLikePatternHelper.EscapeChar)))
                || (n.PassageTitle != null
                    && (EF.Functions.Like(n.PassageTitle, typed, SqlLikePatternHelper.EscapeChar)
                        || EF.Functions.Like(n.PassageTitle.ToLower(), lower, SqlLikePatternHelper.EscapeChar)))
                || (n.Book != null && n.Book.Title != null
                    && (EF.Functions.Like(n.Book.Title, typed, SqlLikePatternHelper.EscapeChar)
                        || EF.Functions.Like(n.Book.Title.ToLower(), lower, SqlLikePatternHelper.EscapeChar)))
                || (n.Book != null && n.Book.Author != null
                    && (EF.Functions.Like(n.Book.Author, typed, SqlLikePatternHelper.EscapeChar)
                        || EF.Functions.Like(n.Book.Author.ToLower(), lower, SqlLikePatternHelper.EscapeChar)))
                || n.NoteTopics.Any(nt => nt.Topic != null
                    && (EF.Functions.Like(nt.Topic.Topic, typed, SqlLikePatternHelper.EscapeChar)
                        || EF.Functions.Like(nt.Topic.Topic.ToLower(), lower, SqlLikePatternHelper.EscapeChar))));
        }

        return notes.Where(n =>
            EF.Functions.Like(n.Content, typed, SqlLikePatternHelper.EscapeChar)
            || EF.Functions.Like(n.Content.ToLower(), lower, SqlLikePatternHelper.EscapeChar)
            || (n.SelectedText != null
                && (EF.Functions.Like(n.SelectedText, typed, SqlLikePatternHelper.EscapeChar)
                    || EF.Functions.Like(n.SelectedText.ToLower(), lower, SqlLikePatternHelper.EscapeChar)))
            || (n.PassageTitle != null
                && (EF.Functions.Like(n.PassageTitle, typed, SqlLikePatternHelper.EscapeChar)
                    || EF.Functions.Like(n.PassageTitle.ToLower(), lower, SqlLikePatternHelper.EscapeChar)))
            || (n.Book != null && n.Book.Title != null
                && (EF.Functions.Like(n.Book.Title, typed, SqlLikePatternHelper.EscapeChar)
                    || EF.Functions.Like(n.Book.Title.ToLower(), lower, SqlLikePatternHelper.EscapeChar)))
            || (n.Book != null && n.Book.Author != null
                && (EF.Functions.Like(n.Book.Author, typed, SqlLikePatternHelper.EscapeChar)
                    || EF.Functions.Like(n.Book.Author.ToLower(), lower, SqlLikePatternHelper.EscapeChar)))
            || n.NoteTopics.Any(nt => nt.Topic != null
                && (EF.Functions.Like(nt.Topic.Topic, typed, SqlLikePatternHelper.EscapeChar)
                    || EF.Functions.Like(nt.Topic.Topic.ToLower(), lower, SqlLikePatternHelper.EscapeChar))));
    }

}
