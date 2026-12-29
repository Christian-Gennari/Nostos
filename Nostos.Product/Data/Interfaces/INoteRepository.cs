using Nostos.Backend.Data.Models;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Data.Interfaces;

public interface INoteRepository
{
    Task<List<NoteModel>> GetByBookIdAsync(Guid bookId, CancellationToken cancellationToken = default);
    Task<NoteModel?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>A note and its topic links, tracked for an edit. Its book is not loaded.</summary>
    Task<NoteModel?> GetByIdWithTopicsAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>A note with its topics and its book's headline, for reading only.</summary>
    Task<NoteModel?> GetForReadingAsync(Guid id, CancellationToken cancellationToken = default);

    /// <summary>
    /// The listed notes that exist, with their topics and their book's
    /// headline, for reading only. Ids naming no note are left out.
    /// </summary>
    Task<List<NoteModel>> GetManyForReadingAsync(
        IReadOnlyCollection<Guid> ids,
        CancellationToken cancellationToken = default);

    /// <summary>The listed notes that exist, with their topic links, tracked for an edit.</summary>
    Task<List<NoteModel>> GetManyWithTopicsAsync(
        IReadOnlyCollection<Guid> ids,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// The topic links of one note, read from the database rather than the
    /// tracked navigation, so a repeated link request sees the committed link.
    /// </summary>
    Task<IReadOnlyList<NoteTopicLink>> GetTopicLinksAsync(
        Guid noteId,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Gets a note with its Book eagerly loaded (for building the response DTO after create).
    /// </summary>
    Task<NoteModel?> GetByIdWithBookAsync(Guid id, CancellationToken cancellationToken = default);

    Task AddAsync(NoteModel note, CancellationToken cancellationToken = default);
    Task SaveChangesAsync(CancellationToken cancellationToken = default);
    Task DeleteAsync(NoteModel note, CancellationToken cancellationToken = default);

    /// <summary>
    /// Bulk-deletes all NoteTopicModel links for a given note.
    /// </summary>
    Task DeleteTopicLinksAsync(Guid noteId, CancellationToken cancellationToken = default);
    /// <summary>
    /// Notes whose text, quote or book title matches `query` (issue #158). Case is
    /// ignored; the caller caps the row count.
    /// </summary>
    Task<List<NoteModel>> SearchByTextAsync(
        string query,
        int limit,
        IReadOnlyCollection<Guid>? bookIds = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Notes in which every term appears in at least one searchable field
    /// (text, quotation, passage title, book title or author), case-insensitively
    /// on every provider. Newest first; the caller caps the row count.
    /// With <c>forgiving</c>, a search that finds nothing as typed is retried
    /// ignoring accents and allowing a small typo (issue #1380).
    /// </summary>
    Task<List<NoteModel>> SearchByAllTermsAsync(
        IReadOnlyList<string> terms,
        int limit,
        IReadOnlyCollection<Guid>? bookIds = null,
        bool forgiving = false,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// The stored exactly-once receipt for a capture key pair, or null when the
    /// pair has not been seen. Read before a capture so a replay can return the
    /// stored result without touching the notes table (issue #260 §3).
    /// </summary>
    Task<NoteCommandReceipt?> GetReceiptAsync(
        string clientId,
        string idempotencyKey,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Stages a receipt for the next <see cref="SaveChangesAsync"/>. Never saved
    /// on its own: the caller writes it inside the capture transaction so the
    /// note and its receipt commit together, or not at all.
    /// </summary>
    Task AddReceiptAsync(NoteCommandReceipt receipt, CancellationToken cancellationToken = default);

    /// <summary>
    /// True when a capture under <paramref name="clientId"/> produced the note:
    /// how an Ask Nostos conversation proves a note is its own.
    /// </summary>
    Task<bool> HasReceiptForNoteAsync(
        string clientId,
        Guid noteId,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Notes linked to no topic at all. These are unreachable through the index's
    /// topic rows, which is the gap #158 was filed about.
    /// </summary>
    Task<List<NoteModel>> GetWithoutTopicsAsync(int limit, int offset, CancellationToken cancellationToken = default);

    /// <summary>A stable, bounded page across all notes, including notes without topics.</summary>
    Task<(List<NoteModel> Items, int Total)> BrowseAsync(
        NoteBrowseQuery query,
        int limit,
        int offset,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// The books that have notes matching <paramref name="query"/> (its book is
    /// ignored), with how many each: the Brain's Book filter for one place.
    /// </summary>
    Task<IReadOnlyList<NoteBookFacetDto>> GetBookFacetsAsync(
        NoteBrowseQuery query,
        CancellationToken cancellationToken = default);

    /// <summary>How many notes, passages and notes without a topic there are.</summary>
    Task<NoteSummaryDto> GetSummaryAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// How many notes are linked to no topic right now. The unlinked-note review
    /// queue traverses the whole set, so a page on its own would silently imply
    /// that the page IS the set (issue #256).
    /// </summary>
    Task<int> CountWithoutTopicsAsync(CancellationToken cancellationToken = default);

    /// <summary>Total canonical notes visible in the current persistence scope.</summary>
    Task<int> CountAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// Counts notes that can be resurfaced: a normal note with a quote, on an
    /// existing book, made before <paramref name="beforeUtc"/>.
    /// </summary>
    Task<int> CountResurfacedAsync(DateTime beforeUtc, CancellationToken cancellationToken = default);

    /// <summary>
    /// One resurfaceable note by its position in Id order, with its book
    /// headline. The caller computes the index from the count.
    /// </summary>
    Task<NoteModel?> GetResurfacedAsync(
        DateTime beforeUtc,
        int index,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Bounded structural note counts by book for whole-knowledge overview.
    /// </summary>
    Task<IReadOnlyList<NoteBookCount>> GetBookCountsAsync(int limit, CancellationToken cancellationToken = default);

}

public sealed record NoteBookCount(Guid BookId, string BookTitle, int NoteCount);

/// <summary>One committed note–topic link, as stored.</summary>
public sealed record NoteTopicLink(Guid TopicId, string Name);

/// <summary>
/// What a list of notes in the Brain shows: one place (everything, unsorted,
/// a kind, a topic, or what two topics share), narrowed by book and text.
/// </summary>
public sealed record NoteBrowseQuery(
    string? Text = null,
    Guid? BookId = null,
    bool WithoutTopics = false,
    string? Kind = null,
    Guid? TopicId = null,
    Guid? WithTopicId = null,
    NoteBrowseOrder Order = NoteBrowseOrder.Newest,
    // Every edition of one book (work), where BookId is a single edition. APPENDED.
    Guid? WorkId = null);

public enum NoteBrowseOrder
{
    Newest,
    Oldest,
    /// <summary>By book title, then in the order the notes were made.</summary>
    Book,
}

