namespace Nostos.Backend.Data.Models;

/// <summary>
/// Singleton row holding this installation's Discover preferences: which
/// library signals to use, whether audiobooks and shelves are included, which
/// collections are excluded from taste signals, and the keys of picks the
/// reader has dismissed.
///
/// Host/browsing preferences, not portable library content. Like
/// <see cref="AssistantSettingsModel"/> there is exactly one row, pinned by a
/// CHECK constraint on the fixed primary key.
/// </summary>
public class DiscoverSettingsModel
{
    /// <summary>The fixed primary key of the one settings row.</summary>
    public const int SingletonId = 1;

    public const int MaxExcludedCollectionIdsJsonLength = 8000;
    public const int MaxDismissedKeysJsonLength = 32000;

    public int Id { get; set; } = SingletonId;

    public bool UseLibrary { get; set; } = true;

    public bool UseNotes { get; set; } = true;

    public bool IncludeShelves { get; set; } = true;

    public bool InstantOnly { get; set; }

    public bool IncludeAudio { get; set; } = true;

    /// <summary>JSON array of excluded collection ids (GUID strings).</summary>
    public string ExcludedCollectionIdsJson { get; set; } = "[]";

    /// <summary>JSON array of dismissed Discover pick keys.</summary>
    public string DismissedKeysJson { get; set; } = "[]";

    public DateTime UpdatedAtUtc { get; set; } = DateTime.UtcNow;
}
