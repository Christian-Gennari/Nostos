using System.ComponentModel.DataAnnotations;

namespace Nostos.Backend.Data.Models;

/// <summary>
/// One book, note, or topic deleted from the owner's library, remembered so
/// the Ruelle library feed can tell a paired Kobo to remove the item it may
/// still hold (protocol <c>deleted</c> / <c>deleted_at</c> tombstones).
///
/// <para>Tombstones are kept for as long as a device's cursor can be behind
/// them. They carry no foreign key to the deleted row: the row is gone, which
/// is exactly why this record exists. Operational state: never part of a
/// portable archive.</para>
/// </summary>
public class RuelleTombstoneModel
{
    public const int KindMaxLength = 16;
    public const int LabelMaxLength = 512;

    /// <summary>The owner whose device may hold a copy of the item.</summary>
    [Required]
    [MaxLength(200)]
    public string OwnerKey { get; set; } = string.Empty;

    /// <summary><c>book</c>, <c>note</c>, or <c>topic</c>.</summary>
    [Required]
    [MaxLength(KindMaxLength)]
    public string EntityKind { get; set; } = string.Empty;

    /// <summary>The deleted row's id, which is its id on the device too.</summary>
    public Guid EntityId { get; set; }

    /// <summary>
    /// The note's book id, for an annotation tombstone: a device only applies
    /// an annotation whose book it still knows.
    /// </summary>
    public Guid? BookId { get; set; }

    /// <summary>
    /// Last known display label (a book title or topic name), so a tombstone
    /// still carries a valid non-empty wire payload.
    /// </summary>
    [MaxLength(LabelMaxLength)]
    public string? Label { get; set; }

    public DateTime DeletedAtUtc { get; set; } = DateTime.UtcNow;
}
