using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Services.Library;

/// <summary>
/// Server-side safety net for a large reading-position jump. A progress save
/// that moves a started book by 5 percentage points or more remembers the place
/// the reader was at, so the Book page can offer to restore it. The remembered
/// place expires after 14 days and is not overwritten by later saves near the
/// new position while it is active.
/// </summary>
public static class ProgressSafetyNet
{
    /// <summary>How far a single save must move progress to count as a jump.</summary>
    public const int JumpThresholdPercent = 5;

    /// <summary>How long a remembered pre-jump place stays visible and restorable.</summary>
    public static readonly TimeSpan PreJumpLifetime = TimeSpan.FromDays(14);

    /// <summary>The remembered pre-jump values after evaluating one progress save.</summary>
    public readonly record struct Decision(
        string? Location,
        int? Percent,
        DateTime? RecordedAt)
    {
        public static readonly Decision None = new(null, null, null);
    }

    /// <summary>True when a recorded pre-jump place exists and has not expired.</summary>
    public static bool IsActive(DateTime? recordedAt, DateTime now) =>
        recordedAt is { } at && now - at <= PreJumpLifetime;

    /// <summary>
    /// Applies the safety-net rule to one progress update and returns the
    /// pre-jump values the row should keep afterwards.
    /// </summary>
    public static Decision Decide(
        string? oldLocation,
        int oldPercent,
        int newPercent,
        string? existingLocation,
        int? existingPercent,
        DateTime? existingRecordedAt,
        DateTime now)
    {
        if (IsActive(existingRecordedAt, now))
        {
            // Returning close to the remembered place means the reader is back;
            // otherwise keep the first pre-jump place untouched.
            if (existingPercent is { } rememberedPercent
                && Math.Abs(newPercent - rememberedPercent) < JumpThresholdPercent)
            {
                return Decision.None;
            }

            return new Decision(existingLocation, existingPercent, existingRecordedAt);
        }

        // No active pre-jump (never recorded or expired): clear any stale
        // values, then record the old place when this save is a real jump from
        // a book the reader had already started.
        var wasStarted = oldPercent > 0 || !string.IsNullOrWhiteSpace(oldLocation);
        if (wasStarted && Math.Abs(newPercent - oldPercent) >= JumpThresholdPercent)
        {
            return new Decision(
                string.IsNullOrWhiteSpace(oldLocation) ? null : oldLocation,
                oldPercent,
                now);
        }

        return Decision.None;
    }

    /// <summary>
    /// Updates a tracked <see cref="ReadingProgress"/> with a new place and
    /// applies the safety-net rule in one step.
    /// </summary>
    public static void ApplyUpdate(
        ReadingProgress progress,
        string? newLocation,
        int newPercent,
        DateTime now)
    {
        var decision = Decide(
            progress.LastLocation,
            progress.ProgressPercent,
            newPercent,
            progress.PreJumpLocation,
            progress.PreJumpPercent,
            progress.PreJumpRecordedAt,
            now);

        progress.PreJumpLocation = decision.Location;
        progress.PreJumpPercent = decision.Percent;
        progress.PreJumpRecordedAt = decision.RecordedAt;
        progress.LastLocation = newLocation;
        progress.ProgressPercent = newPercent;
    }

    /// <summary>Removes every remembered pre-jump value.</summary>
    public static void ClearPreJump(ReadingProgress progress)
    {
        progress.PreJumpLocation = null;
        progress.PreJumpPercent = null;
        progress.PreJumpRecordedAt = null;
    }

    /// <summary>
    /// What <c>BookDto</c> projects: only an unexpired pre-jump place is visible.
    /// </summary>
    public static Decision VisiblePreJump(ReadingProgress progress, DateTime now)
    {
        if (!IsActive(progress.PreJumpRecordedAt, now))
            return Decision.None;

        return new Decision(
            progress.PreJumpLocation,
            progress.PreJumpPercent,
            progress.PreJumpRecordedAt);
    }
}
