using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Services.Writings;

public enum WritingCreateStatus
{
    Created,
    AlreadyExists,
    InvalidId,
    InvalidType,
    InvalidParent,
}

public sealed record WritingCreateResult(
    WritingCreateStatus Status,
    WritingModel? Writing,
    string? ErrorMessage = null);

public enum WritingUpdateStatus
{
    Updated,
    NotFound,
    Conflict,
}

public sealed record WritingUpdateResult(
    WritingUpdateStatus Status,
    WritingModel? Writing);

public enum WritingMoveStatus
{
    Moved,
    NotFound,
    IntoItself,
    IntoDescendant,
    CircularHierarchy,
    UnknownParent,
}

public sealed record WritingMoveResult(
    WritingMoveStatus Status,
    WritingModel? Writing,
    string? ErrorMessage = null);

/// <summary>
/// The writing rules shared by the web <c>/api/writings</c> routes and the
/// paired-phone <c>/mobile/v1/writings</c> routes: type validation, the
/// millisecond optimistic-concurrency check, folder-cycle refusal and delete
/// lookup. The endpoints only translate these outcomes into their own wire
/// shapes.
/// </summary>
public static class WritingOperations
{
    public static bool SameInstantToMillisecond(DateTime a, DateTime b) =>
        a.ToUniversalTime().Ticks / TimeSpan.TicksPerMillisecond
        == b.ToUniversalTime().Ticks / TimeSpan.TicksPerMillisecond;

    public static async Task<WritingCreateResult> CreateAsync(
        IWritingRepository repository,
        Guid? clientId,
        string? name,
        string? type,
        Guid? parentId,
        CancellationToken ct = default)
    {
        if (clientId == Guid.Empty)
            return new WritingCreateResult(WritingCreateStatus.InvalidId, null, "invalid writing id");

        if (clientId is { } existingId)
        {
            var existing = await repository.GetByIdAsync(existingId, ct);
            if (existing is not null)
                return new WritingCreateResult(WritingCreateStatus.AlreadyExists, existing);
        }

        if (!Enum.TryParse<WritingType>(type, true, out var writingType))
        {
            return new WritingCreateResult(
                WritingCreateStatus.InvalidType,
                null,
                "Invalid type. Must be 'Folder' or 'Document'.");
        }

        if (parentId is { } parent && await repository.GetByIdAsync(parent, ct) is null)
            return new WritingCreateResult(WritingCreateStatus.InvalidParent, null, "Parent folder not found.");

        var model = new WritingModel
        {
            Id = clientId ?? Guid.NewGuid(),
            Name = name ?? "Untitled",
            Type = writingType,
            ParentId = parentId,
        };

        await repository.AddAsync(model, ct);
        return new WritingCreateResult(WritingCreateStatus.Created, model);
    }

    public static async Task<WritingUpdateResult> UpdateAsync(
        IWritingRepository repository,
        Guid id,
        bool changeName,
        string? name,
        bool changeContent,
        string? content,
        DateTime? baseUpdatedAt,
        CancellationToken ct = default)
    {
        var item = await repository.GetByIdAsync(id, ct);
        if (item is null)
            return new WritingUpdateResult(WritingUpdateStatus.NotFound, null);

        // Optimistic concurrency (issue #1363): a save made from a copy older
        // than the stored one is refused, not written over it. Compared to the
        // millisecond: PostgreSQL keeps microseconds, SQLite 100 ns, and the
        // client echoes back what it was given.
        if (baseUpdatedAt is { } baseInstant
            && !SameInstantToMillisecond(baseInstant, item.UpdatedAt))
        {
            return new WritingUpdateResult(WritingUpdateStatus.Conflict, item);
        }

        if (!changeName && !changeContent)
            return new WritingUpdateResult(WritingUpdateStatus.Updated, item);

        if (changeName)
            item.Name = name ?? "Untitled";
        if (changeContent)
            item.Content = content;
        item.UpdatedAt = DateTime.UtcNow;

        await repository.SaveContentAsync(item, ct);
        return new WritingUpdateResult(WritingUpdateStatus.Updated, item);
    }

    public static async Task<WritingMoveResult> MoveAsync(
        IWritingRepository repository,
        WritingTreeService tree,
        Guid id,
        Guid? newParentId,
        CancellationToken ct = default)
    {
        var item = await repository.GetByIdAsync(id, ct);
        if (item is null)
            return new WritingMoveResult(WritingMoveStatus.NotFound, null);

        // The tree check is one read for the whole move (WritingTreeService,
        // issue #1715); the messages below are the bodies clients already see.
        var outcome = await tree.CheckMoveAsync(id, newParentId, ct);
        if (outcome != WritingMoveOutcome.Allowed)
        {
            return outcome switch
            {
                WritingMoveOutcome.IntoItself => new WritingMoveResult(
                    WritingMoveStatus.IntoItself,
                    item,
                    "Cannot move a folder into itself."),
                WritingMoveOutcome.IntoDescendant => new WritingMoveResult(
                    WritingMoveStatus.IntoDescendant,
                    item,
                    "Cannot move a folder into its own descendant."),
                WritingMoveOutcome.CircularHierarchy => new WritingMoveResult(
                    WritingMoveStatus.CircularHierarchy,
                    item,
                    "Circular reference detected in folder hierarchy."),
                _ => new WritingMoveResult(
                    WritingMoveStatus.UnknownParent,
                    item,
                    "Parent folder not found."),
            };
        }

        item.ParentId = newParentId;
        item.UpdatedAt = DateTime.UtcNow;
        await repository.UpdateAsync(item, ct);
        return new WritingMoveResult(WritingMoveStatus.Moved, item);
    }

    public static async Task<bool> DeleteAsync(
        IWritingRepository repository,
        Guid id,
        CancellationToken ct = default)
    {
        var item = await repository.GetByIdAsync(id, ct);
        if (item is null)
            return false;

        await repository.DeleteAsync(item, ct);
        return true;
    }
}
