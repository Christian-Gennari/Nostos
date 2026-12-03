namespace Nostos.Backend.Data.Models;

/// <summary>
/// Lifecycle status of a dense audiobook-to-ebook sync map.
/// </summary>
public enum BookSyncStatus
{
    Queued,
    Processing,
    Partial,
    Ready,
    Failed,
}

/// <summary>
/// Regeneratable dense audiobook-to-EPUB sync map job and metadata record.
/// Valid only for the exact media revisions and generator version recorded here.
/// Never included in portable library archives.
/// </summary>
public sealed class BookSyncAlignmentModel
{
    public Guid Id { get; set; } = Guid.NewGuid();

    public Guid TextBookId { get; set; }
    public BookModel TextBook { get; set; } = null!;

    public Guid AudioBookId { get; set; }
    public BookModel AudioBook { get; set; } = null!;

    public string TextRevision { get; set; } = string.Empty;
    public string AudioRevision { get; set; } = string.Empty;
    public string GeneratorVersion { get; set; } = string.Empty;

    public BookSyncStatus Status { get; set; } = BookSyncStatus.Queued;

    public int TotalChunks { get; set; }
    public int CompletedChunks { get; set; }
    public int CueCount { get; set; }
    public double CoverageRatio { get; set; }

    public double? PriorityAudioSeconds { get; set; }
    public int? PrioritySpineIndex { get; set; }

    public string? ArtifactETag { get; set; }
    public string? ErrorCode { get; set; }
    public string? ErrorMessage { get; set; }
    public int Attempts { get; set; }

    public DateTime CreatedAtUtc { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAtUtc { get; set; } = DateTime.UtcNow;
    public DateTime? CompletedAtUtc { get; set; }
}
