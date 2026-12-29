using System.Globalization;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Shapes the additive mobile annotation and progress requests into the shared
/// Ruelle merge service and maps its answers back to the mobile wire. The merge
/// rules stay in <see cref="RuelleSyncService"/>; only names and the web's
/// audio-clip vocabulary are translated here.
/// </summary>
internal static class MobileSyncMapping
{
    public static RuelleAnnotationsSyncRequest ToRuelleRequest(
        MobileAnnotationsSyncRequest? request,
        out string? error)
    {
        error = null;
        if (request?.Annotations is null)
            return new RuelleAnnotationsSyncRequest(request?.Since, null);

        var mapped = new List<RuelleAnnotationDto>(request.Annotations.Count);
        foreach (var incoming in request.Annotations)
        {
            if (incoming is null)
                continue;

            var normalized = NormalizeAnnotation(incoming, out error);
            if (error is not null)
                return new RuelleAnnotationsSyncRequest(request.Since, null);
            mapped.Add(normalized!);
        }

        return new RuelleAnnotationsSyncRequest(request.Since, mapped);
    }

    public static MobileAnnotationsSyncResponse ToMobileResponse(RuelleAnnotationsSyncResponse response) =>
        new(
            response.Annotations.Select(ToMobileAnnotation).ToList(),
            response.Cursor);

    public static RuelleProgressSyncRequest ToRuelleRequest(
        MobileProgressSyncRequest? request,
        out string? error)
    {
        error = null;
        if (request?.Entries is null)
            return new RuelleProgressSyncRequest(request?.Since, null);

        var mapped = new List<RuelleProgressEntryDto>(request.Entries.Count);
        foreach (var incoming in request.Entries)
        {
            if (incoming is null)
                continue;

            var locator = incoming.Locator ?? string.Empty;
            var seconds = incoming.PositionSeconds ?? incoming.AudioSeconds;
            if (seconds is { } value)
            {
                if (!double.IsFinite(value) || value < 0)
                {
                    error = "position_seconds must be a non-negative number";
                    return new RuelleProgressSyncRequest(request.Since, null);
                }
                locator = FormatSeconds(value);
            }

            if (incoming.Percent is { } percent && (!double.IsFinite(percent) || percent < 0 || percent > 100))
            {
                error = "percent must be between 0 and 100";
                return new RuelleProgressSyncRequest(request.Since, null);
            }

            if (incoming.PlaybackRate is { } rate
                && (!double.IsFinite(rate) || rate < 0.5 || rate > 3))
            {
                error = "playback_rate must be between 0.5 and 3";
                return new RuelleProgressSyncRequest(request.Since, null);
            }

            mapped.Add(new RuelleProgressEntryDto(
                incoming.BookId ?? string.Empty,
                locator,
                incoming.Percent,
                incoming.ReadingStatus,
                incoming.UpdatedAt ?? string.Empty,
                incoming.PlaybackRate,
                DeriveAudioPercent: incoming.Percent is null,
                Reopen: incoming.Reopen));
        }

        return new RuelleProgressSyncRequest(request.Since, mapped);
    }

    public static MobileProgressSyncResponse ToMobileResponse(RuelleProgressSyncResponse response) =>
        new(
            response.Entries.Select(entry =>
            {
                double? position = TryParseSeconds(entry.Locator, out var seconds)
                    ? seconds
                    : null;
                return new MobileProgressEntryDto(
                    BookId: entry.BookId,
                    Locator: entry.Locator,
                    Percent: entry.Percent,
                    ReadingStatus: entry.ReadingStatus,
                    UpdatedAt: entry.UpdatedAt,
                    PositionSeconds: position,
                    AudioSeconds: position,
                    PlaybackRate: entry.PlaybackRate);
            }).ToList(),
            response.Cursor);

    private static RuelleAnnotationDto? NormalizeAnnotation(
        MobileAnnotationDto incoming,
        out string? error)
    {
        error = null;

        var anchorKind = NormalizeAnchorKind(incoming.SourceAnchorKind);
        var anchorValue = incoming.SourceAnchorValue;

        var clipStart = incoming.ClipStartSeconds ?? incoming.StartSeconds;
        var clipEnd = incoming.ClipEndSeconds ?? incoming.EndSeconds;
        if (clipStart is { } start)
        {
            if (!double.IsFinite(start) || start < 0)
            {
                error = "clip_start_seconds must be a non-negative number";
                return null;
            }
            anchorValue = FormatSeconds(start);
            anchorKind ??= "audio_timestamp";
        }

        string? passageEnd = incoming.PassageEnd;
        if (clipEnd is { } end)
        {
            if (!double.IsFinite(end) || end < 0)
            {
                error = "clip_end_seconds must be a non-negative number";
                return null;
            }
            passageEnd = FormatSeconds(end);
            anchorKind ??= "audio_timestamp";
        }

        if (anchorKind == "audio_timestamp")
        {
            if (anchorValue is not null && TryParseSeconds(anchorValue, out var parsedStart))
                anchorValue = FormatSeconds(parsedStart);
            if (passageEnd is not null && TryParseSeconds(passageEnd, out var parsedEnd))
                passageEnd = FormatSeconds(parsedEnd);
        }

        var kind = incoming.Kind?.Trim().ToLowerInvariant();
        if (kind == "audio_clip")
            kind = "passage";
        if (string.IsNullOrEmpty(kind))
        {
            kind = passageEnd is not null && anchorKind == "audio_timestamp"
                ? "passage"
                : null;
        }
        else if (kind == "passage"
            && anchorKind == "audio_timestamp"
            && string.IsNullOrWhiteSpace(incoming.PassageTitle))
        {
            // The web passage viewer always shows a title for a clip.
            var title = "Audio clip";
            if (TryParseSeconds(anchorValue, out var from) && TryParseSeconds(passageEnd, out var to))
                title = $"Clip at {FormatClock(from)}–{FormatClock(to)}";
            return new RuelleAnnotationDto(
                incoming.NoteId ?? string.Empty,
                incoming.BookId ?? string.Empty,
                kind,
                incoming.SelectedText,
                incoming.Content,
                incoming.HighlightColour,
                incoming.CfiRange,
                anchorKind,
                anchorValue,
                incoming.ContextBefore,
                incoming.ContextAfter,
                title,
                passageEnd,
                incoming.TopicIds,
                incoming.CreatedAt,
                incoming.UpdatedAt,
                incoming.BaseUpdatedAt,
                incoming.DeletedAt,
                incoming.CaptureSource);
        }

        return new RuelleAnnotationDto(
            incoming.NoteId ?? string.Empty,
            incoming.BookId ?? string.Empty,
            kind,
            incoming.SelectedText,
            incoming.Content,
            incoming.HighlightColour,
            incoming.CfiRange,
            anchorKind,
            anchorValue,
            incoming.ContextBefore,
            incoming.ContextAfter,
            incoming.PassageTitle,
            passageEnd,
            incoming.TopicIds,
            incoming.CreatedAt,
            incoming.UpdatedAt,
            incoming.BaseUpdatedAt,
            incoming.DeletedAt,
            incoming.CaptureSource);
    }

    private static MobileAnnotationDto ToMobileAnnotation(RuelleAnnotationDto entry)
    {
        double? clipStart = null;
        double? clipEnd = null;
        if (entry.DeletedAt is null
            && string.Equals(entry.SourceAnchorKind, "audio_timestamp", StringComparison.OrdinalIgnoreCase))
        {
            if (TryParseSeconds(entry.SourceAnchorValue, out var start))
                clipStart = start;
            else if (TryParseSeconds(entry.CfiRange, out var cfiStart))
                clipStart = cfiStart;
            if (TryParseSeconds(entry.PassageEnd, out var end))
                clipEnd = end;
        }

        return new MobileAnnotationDto(
            NoteId: entry.NoteId,
            BookId: entry.BookId,
            Kind: entry.Kind,
            SelectedText: entry.SelectedText,
            Content: entry.Content,
            HighlightColour: entry.HighlightColour,
            CfiRange: entry.CfiRange,
            SourceAnchorKind: entry.SourceAnchorKind,
            SourceAnchorValue: entry.SourceAnchorValue,
            ContextBefore: entry.ContextBefore,
            ContextAfter: entry.ContextAfter,
            PassageTitle: entry.PassageTitle,
            PassageEnd: entry.PassageEnd,
            TopicIds: entry.TopicIds,
            CreatedAt: entry.CreatedAt,
            UpdatedAt: entry.UpdatedAt,
            BaseUpdatedAt: entry.BaseUpdatedAt,
            DeletedAt: entry.DeletedAt,
            AnchorVerified: entry.DeletedAt is null ? entry.AnchorVerified : null,
            ClipStartSeconds: clipStart,
            ClipEndSeconds: clipEnd,
            StartSeconds: clipStart,
            EndSeconds: clipEnd);
    }

    private static string? NormalizeAnchorKind(string? kind)
    {
        var normalized = kind?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(normalized))
            return null;

        return normalized switch
        {
            "audio_clip" => "audio_timestamp",
            "paper_page" => "physical_page",
            _ => normalized,
        };
    }

    private static string FormatSeconds(double seconds) =>
        seconds.ToString("0.############", CultureInfo.InvariantCulture);

    private static string FormatClock(double seconds)
    {
        var total = TimeSpan.FromSeconds(Math.Max(0, seconds));
        return total.TotalHours >= 1
            ? $"{(int)total.TotalHours}:{total.Minutes:D2}:{total.Seconds:D2}"
            : $"{total.Minutes}:{total.Seconds:D2}";
    }

    private static bool TryParseSeconds(string? value, out double seconds)
    {
        seconds = 0;
        return double.TryParse(
                value?.Trim(),
                NumberStyles.Float,
                CultureInfo.InvariantCulture,
                out seconds)
            && double.IsFinite(seconds)
            && seconds >= 0;
    }
}
