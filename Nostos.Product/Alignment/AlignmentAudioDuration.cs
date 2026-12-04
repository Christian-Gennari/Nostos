using System.Globalization;
using System.Text.RegularExpressions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;

namespace Nostos.Product.Alignment;

/// <summary>
/// Reads the audiobook's stored global duration without opening media.
/// Malformed or incomplete duration metadata is treated as unknown.
/// </summary>
public static partial class AlignmentAudioDuration
{
    public const double MaxDurationSeconds = 3_600_000; // 1,000 hours

    [GeneratedRegex(
        @"^(?:(?<h>\d+)\s*(?:hours?|hrs?|h)\b)?[\s,]*(?:(?<m>\d+)\s*(?:minutes?|mins?|m)\b)?[\s,]*(?:(?<s>\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b)?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex HumanDurationRegex();

    public static double? GetSeconds(AudioBookModel book)
    {
        if (!string.IsNullOrWhiteSpace(book.FileDetails.TracksJson))
        {
            try
            {
                var tracks = BookTrackList.Parse(
                    book.FileDetails.TracksJson);

                if (tracks is null || tracks.Count == 0)
                    return null;

                if (BookTrackList.Validate(tracks) is not null)
                    return null;

                var totalMs = BookTrackList.TotalDurationMs(tracks);
                var seconds = totalMs / 1000d;

                return totalMs > 0 &&
                    double.IsFinite(seconds) &&
                    seconds > 0
                        ? seconds
                        : null;
            }
            catch (Exception ex) when (
                ex is ArgumentException or
                    FormatException or
                    OverflowException or
                    System.Text.Json.JsonException or
                    InvalidOperationException)
            {
                return null;
            }
        }

        return ParseSeconds(book.Duration);
    }

    public static double? ParseSeconds(string? stored)
    {
        if (string.IsNullOrWhiteSpace(stored))
            return null;

        var trimmed = stored.Trim();
        var colonSeconds = TryParseColonDuration(trimmed);
        if (colonSeconds.HasValue)
            return colonSeconds;

        return TryParseHumanDuration(trimmed);
    }

    /// <summary>
    /// Formats a positive duration in seconds as <c>HH:MM:SS</c> without
    /// <see cref="TimeSpan"/>'s 24-hour wrap (e.g. 26 hours → <c>26:00:00</c>).
    /// </summary>
    public static string FormatSeconds(double seconds)
    {
        var clamped = Math.Clamp(
            Math.Round(seconds, MidpointRounding.AwayFromZero),
            1,
            MaxDurationSeconds);
        var span = TimeSpan.FromSeconds(clamped);
        return $"{(int)span.TotalHours:D2}:{span.Minutes:D2}:{span.Seconds:D2}";
    }

    private static double? TryParseColonDuration(string trimmed)
    {
        var parts = trimmed.Split(':');

        if (parts.Length is < 2 or > 3)
            return null;

        var values = new double[parts.Length];

        for (var i = 0; i < parts.Length; i++)
        {
            if (!double.TryParse(
                    parts[i],
                    NumberStyles.AllowDecimalPoint,
                    CultureInfo.InvariantCulture,
                    out values[i]) ||
                !double.IsFinite(values[i]) ||
                values[i] < 0)
                return null;
        }

        if (values[^1] >= 60)
            return null;

        if (parts.Length == 3 && values[1] >= 60)
            return null;

        var seconds = parts.Length == 3
            ? values[0] * 3600 + values[1] * 60 + values[2]
            : values[0] * 60 + values[1];

        // Anything beyond 1,000 hours is corrupt metadata, not an audiobook.
        return double.IsFinite(seconds) && seconds > 0 && seconds <= MaxDurationSeconds
            ? seconds
            : null;
    }

    private static double? TryParseHumanDuration(string trimmed)
    {
        var match = HumanDurationRegex().Match(trimmed);
        if (!match.Success)
            return null;

        var hasHours = match.Groups["h"].Success;
        var hasMinutes = match.Groups["m"].Success;
        var hasSeconds = match.Groups["s"].Success;
        if (!hasHours && !hasMinutes && !hasSeconds)
            return null;

        double hours = 0;
        double minutes = 0;
        double seconds = 0;

        if (hasHours && (!double.TryParse(match.Groups["h"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out hours) || !double.IsFinite(hours)))
            return null;
        if (hasMinutes && (!double.TryParse(match.Groups["m"].Value, NumberStyles.None, CultureInfo.InvariantCulture, out minutes) || !double.IsFinite(minutes)))
            return null;
        if (hasSeconds && (!double.TryParse(match.Groups["s"].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out seconds) || !double.IsFinite(seconds)))
            return null;

        if (hasHours && minutes >= 60)
            return null;
        if ((hasHours || hasMinutes) && seconds >= 60)
            return null;

        var total = hours * 3600 + minutes * 60 + seconds;
        return double.IsFinite(total) && total > 0 && total <= MaxDurationSeconds
            ? total
            : null;
    }
}
