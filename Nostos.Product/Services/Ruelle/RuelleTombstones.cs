using Microsoft.EntityFrameworkCore;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Services.Ruelle;

public static class RuelleTombstoneKinds
{
    public const string Book = "book";
    public const string Note = "note";
    public const string Topic = "topic";
}

public sealed record RuelleTombstoneDraft(
    string EntityKind,
    Guid EntityId,
    Guid? BookId,
    string? Label,
    DateTime DeletedAtUtc);

/// <summary>
/// Records deletions that a paired Ruelle device may still hold. The row is
/// written in the same unit of work as the delete itself: a rolled-back delete
/// leaves no tombstone, and a committed delete always has one.
///
/// <para>Rows are scoped by the owner keys of devices paired with this library
/// database. When no device is known yet the wildcard owner key is used, and
/// readers match both their own key and the wildcard, so a later pairing still
/// sees the deletion (a device never held a row that predates it, and receiving
/// its tombstone is harmless and idempotent).</para>
/// </summary>
public static class RuelleTombstones
{
    public const string WildcardOwnerKey = "";

    public static async Task RecordBookDeletedAsync(
        NostosDbContext db,
        Guid bookId,
        string? title,
        IReadOnlyCollection<Guid> noteIds,
        DateTime deletedAtUtc,
        CancellationToken ct,
        string? ownerKey = null)
    {
        var drafts = new List<RuelleTombstoneDraft>(noteIds.Count + 1)
        {
            new(RuelleTombstoneKinds.Book, bookId, null, title, deletedAtUtc),
        };
        drafts.AddRange(noteIds.Select(noteId =>
            new RuelleTombstoneDraft(RuelleTombstoneKinds.Note, noteId, bookId, null, deletedAtUtc)));
        await RecordAsync(db, drafts, ownerKey, ct);
    }

    public static Task RecordNoteDeletedAsync(
        NostosDbContext db,
        Guid noteId,
        Guid? bookId,
        DateTime deletedAtUtc,
        CancellationToken ct,
        string? ownerKey = null,
        string? label = null) =>
        RecordAsync(
            db,
            [new RuelleTombstoneDraft(RuelleTombstoneKinds.Note, noteId, bookId, label, deletedAtUtc)],
            ownerKey,
            ct);

    public static Task RecordTopicDeletedAsync(
        NostosDbContext db,
        Guid topicId,
        string? name,
        DateTime deletedAtUtc,
        CancellationToken ct,
        string? ownerKey = null) =>
        RecordAsync(
            db,
            [new RuelleTombstoneDraft(RuelleTombstoneKinds.Topic, topicId, null, name, deletedAtUtc)],
            ownerKey,
            ct);

    public static Task RecordTopicsDeletedAsync(
        NostosDbContext db,
        IEnumerable<(Guid Id, string? Name)> topics,
        DateTime deletedAtUtc,
        CancellationToken ct,
        string? ownerKey = null) =>
        RecordAsync(
            db,
            topics.Select(topic => new RuelleTombstoneDraft(
                RuelleTombstoneKinds.Topic,
                topic.Id,
                null,
                topic.Name,
                deletedAtUtc)).ToList(),
            ownerKey,
            ct);

    public static IQueryable<RuelleTombstoneModel> VisibleToOwner(
        IQueryable<RuelleTombstoneModel> query,
        string ownerKey) =>
        query.Where(t => t.OwnerKey == ownerKey || t.OwnerKey == WildcardOwnerKey);

    private static async Task RecordAsync(
        NostosDbContext db,
        IReadOnlyList<RuelleTombstoneDraft> drafts,
        string? ownerKey,
        CancellationToken ct)
    {
        var distinctDrafts = drafts
            .Where(draft => draft.EntityId != Guid.Empty)
            .DistinctBy(draft => (draft.EntityKind, draft.EntityId))
            .ToList();
        if (distinctDrafts.Count == 0)
            return;

        List<string> ownerKeys;
        if (ownerKey is not null)
        {
            ownerKeys = [ownerKey];
        }
        else
        {
            ownerKeys = await db.CarrelDevices.AsNoTracking()
                .Select(d => d.OwnerKey)
                .Distinct()
                .ToListAsync(ct);
            if (ownerKeys.Count == 0)
                ownerKeys.Add(WildcardOwnerKey);
        }

        var entityIds = distinctDrafts.Select(draft => draft.EntityId).ToList();
        var rows = await db.RuelleTombstones
            .Where(t => entityIds.Contains(t.EntityId) && ownerKeys.Contains(t.OwnerKey))
            .ToListAsync(ct);

        // A row added earlier in this same context is not in the database yet.
        foreach (var local in db.RuelleTombstones.Local
            .Where(t => entityIds.Contains(t.EntityId) && ownerKeys.Contains(t.OwnerKey))
            .ToList())
        {
            if (!rows.Contains(local))
                rows.Add(local);
        }

        var byKey = rows.ToDictionary(t => (t.OwnerKey, t.EntityKind, t.EntityId));

        foreach (var draft in distinctDrafts)
        {
            foreach (var key in ownerKeys)
            {
                var lookup = (key, draft.EntityKind, draft.EntityId);
                if (byKey.TryGetValue(lookup, out var existing))
                {
                    // Keep the first deletion time: repeat deletes are idempotent
                    // and do not make every device pull the tombstone again.
                    if (draft.DeletedAtUtc < existing.DeletedAtUtc)
                        existing.DeletedAtUtc = draft.DeletedAtUtc;
                    existing.BookId ??= draft.BookId;
                    if (string.IsNullOrWhiteSpace(existing.Label) && !string.IsNullOrWhiteSpace(draft.Label))
                        existing.Label = Truncate(draft.Label);
                    continue;
                }

                var row = new RuelleTombstoneModel
                {
                    OwnerKey = key,
                    EntityKind = draft.EntityKind,
                    EntityId = draft.EntityId,
                    BookId = draft.BookId,
                    Label = Truncate(draft.Label),
                    DeletedAtUtc = draft.DeletedAtUtc,
                };
                db.RuelleTombstones.Add(row);
                byKey[lookup] = row;
            }
        }
    }

    private static string? Truncate(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return null;
        var trimmed = value.Trim();
        if (trimmed.Length <= RuelleTombstoneModel.LabelMaxLength)
            return trimmed;
        var length = RuelleTombstoneModel.LabelMaxLength;
        if (char.IsHighSurrogate(trimmed[length - 1]))
            length--;
        return trimmed[..length];
    }
}
