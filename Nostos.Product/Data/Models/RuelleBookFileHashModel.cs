namespace Nostos.Backend.Data.Models;

/// <summary>
/// The SHA-256 of one book's primary file, as the Ruelle library feed reports
/// it, together with the storage identity (length and entity tag) of the file
/// it was computed from. A row whose identity no longer matches the stored
/// file is stale and is recomputed, so writers of book files never have to
/// keep it in step. Derived cache: never part of a portable archive.
/// </summary>
public class RuelleBookFileHashModel
{
    public Guid BookId { get; set; }

    public long FileLength { get; set; }

    [System.ComponentModel.DataAnnotations.Required]
    [System.ComponentModel.DataAnnotations.MaxLength(256)]
    public string FileEntityTag { get; set; } = string.Empty;

    [System.ComponentModel.DataAnnotations.Required]
    [System.ComponentModel.DataAnnotations.MaxLength(64)]
    public string Sha256 { get; set; } = string.Empty;

    public DateTime ComputedAtUtc { get; set; } = DateTime.UtcNow;
}
