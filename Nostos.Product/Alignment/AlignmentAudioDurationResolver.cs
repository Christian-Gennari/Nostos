using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using Microsoft.Extensions.Logging;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;

namespace Nostos.Product.Alignment;

/// <summary>
/// Resolves an audiobook's total duration in seconds, using stored metadata when
/// available and probing the underlying stored media over byte-range requests
/// when the database row is missing duration metadata.
/// </summary>
public interface IAlignmentAudioDurationResolver
{
    Task<double?> ResolveSecondsAsync(
        AudioBookModel book,
        CancellationToken ct = default);
}

/// <summary>
/// Probes audiobook duration via <c>ffprobe</c> over <see cref="LoopbackRangeServer"/>
/// backed exclusively by <see cref="IBookAssetStorage"/> and <see cref="IBookTrackStorage"/>,
/// avoiding full-file downloads for cloud object storage.
/// </summary>
public sealed class FfmpegAlignmentAudioDurationResolver(
    IBookAssetStorage assets,
    IBookTrackStorage? trackStorage = null,
    ILogger<FfmpegAlignmentAudioDurationResolver>? logger = null) : IAlignmentAudioDurationResolver
{
    private const int MaxStdoutBytes = 16 * 1024;
    private const int MaxStderrBytes = 8 * 1024;
    private static readonly TimeSpan ProbeTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan ExitGrace = TimeSpan.FromSeconds(2);

    public async Task<double?> ResolveSecondsAsync(
        AudioBookModel book,
        CancellationToken ct = default)
    {
        var stored = AlignmentAudioDuration.GetSeconds(book);
        if (stored is { } s && double.IsFinite(s) && s > 0)
            return s;

        if (!string.IsNullOrWhiteSpace(book.FileDetails.TracksJson))
        {
            var tracks = TryParseTracks(book.FileDetails.TracksJson);
            if (tracks.Count == 0 || BookTrackList.Validate(tracks) is not null)
                return null;

            return await ProbeTracksAsync(book.Id, tracks, ct);
        }

        return await ProbeSingleAsync(book.Id, ct);
    }

    private async Task<double?> ProbeSingleAsync(Guid bookId, CancellationToken ct)
    {
        var info = await assets.GetBookFileInfoAsync(bookId, ct);
        if (info is null || info.Length <= 0)
            return null;

        Task<StoredAssetRead?> Open(StorageByteRange range, CancellationToken token) =>
            assets.OpenBookFileAsync(bookId, range, token);

        return await ProbeRangeSourceAsync(bookId, info.Length, Open, ct);
    }

    private async Task<double?> ProbeTracksAsync(
        Guid bookId,
        IReadOnlyList<BookTrack> tracks,
        CancellationToken ct)
    {
        if (trackStorage is null)
            return null;

        double totalSeconds = 0;
        foreach (var track in tracks)
        {
            ct.ThrowIfCancellationRequested();

            if (track.DurationMs > 0)
            {
                totalSeconds += track.DurationMs / 1000d;
                continue;
            }

            var info = await trackStorage.GetTrackInfoAsync(bookId, track.Number, ct);
            if (info is null || info.Length <= 0)
                return null;

            var trackNumber = track.Number;
            Task<StoredAssetRead?> Open(StorageByteRange range, CancellationToken token) =>
                trackStorage.OpenTrackAsync(bookId, trackNumber, range, token);

            var probed = await ProbeRangeSourceAsync(bookId, info.Length, Open, ct);
            if (probed is not > 0)
                return null;

            totalSeconds += probed.Value;
        }

        return double.IsFinite(totalSeconds) &&
            totalSeconds > 0 &&
            totalSeconds <= AlignmentAudioDuration.MaxDurationSeconds
                ? totalSeconds
                : null;
    }

    private async Task<double?> ProbeRangeSourceAsync(
        Guid bookId,
        long length,
        Func<StorageByteRange, CancellationToken, Task<StoredAssetRead?>> open,
        CancellationToken ct)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(ProbeTimeout);

        try
        {
            await using var server = await LoopbackRangeServer.StartAsync(length, open, deadline.Token);
            var stdout = await RunFfprobeAsync(server.Url, deadline.Token);
            return stdout is null ? null : ParseFfprobeOutput(stdout);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            logger?.LogWarning(
                "ffprobe duration probe failed for audio book {AudioBookId}; exception type {ExceptionType}.",
                bookId,
                ex.GetType().Name);
            return null;
        }
    }

    internal static double? ParseFfprobeOutput(string output)
    {
        if (string.IsNullOrWhiteSpace(output))
            return null;

        double? formatDuration = null;
        double? streamDuration = null;

        foreach (var rawLine in output.Split('\n'))
        {
            var line = rawLine.Trim();
            if (line.Length == 0)
                continue;

            var eq = line.IndexOf('=');
            if (eq <= 0 || eq >= line.Length - 1)
                continue;

            var key = line[..eq].Trim();
            var rawValue = line[(eq + 1)..].Trim().Trim('"');

            if (!double.TryParse(
                    rawValue,
                    NumberStyles.Float,
                    CultureInfo.InvariantCulture,
                    out var parsed) ||
                !double.IsFinite(parsed) ||
                parsed <= 0 ||
                parsed > AlignmentAudioDuration.MaxDurationSeconds)
            {
                continue;
            }

            if (string.Equals(key, "format.duration", StringComparison.OrdinalIgnoreCase))
            {
                formatDuration = parsed;
            }
            else if (streamDuration is null &&
                key.EndsWith(".duration", StringComparison.OrdinalIgnoreCase))
            {
                streamDuration = parsed;
            }
        }

        return formatDuration ?? streamDuration;
    }

    private static async Task<string?> RunFfprobeAsync(Uri input, CancellationToken ct)
    {
        var startInfo = new ProcessStartInfo("ffprobe")
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };

        startInfo.ArgumentList.Add("-v");
        startInfo.ArgumentList.Add("error");
        startInfo.ArgumentList.Add("-select_streams");
        startInfo.ArgumentList.Add("a:0");
        startInfo.ArgumentList.Add("-show_entries");
        startInfo.ArgumentList.Add("format=duration:stream=duration");
        startInfo.ArgumentList.Add("-of");
        startInfo.ArgumentList.Add("flat");
        startInfo.ArgumentList.Add(input.AbsoluteUri);

        using var process = new Process { StartInfo = startInfo };
        try
        {
            if (!process.Start())
                return null;
        }
        catch (Win32Exception)
        {
            return null;
        }

        using var cancellation = ct.Register(() => KillProcessTree(process));

        var readStdout = ReadBoundedAsync(process.StandardOutput.BaseStream, MaxStdoutBytes, ct);
        var readStderr = ReadBoundedAsync(process.StandardError.BaseStream, MaxStderrBytes, ct);

        try
        {
            await Task.WhenAll(readStdout, readStderr, process.WaitForExitAsync(ct));
            if (process.ExitCode != 0)
                return null;

            return Encoding.UTF8.GetString(await readStdout);
        }
        catch
        {
            KillProcessTree(process);
            try
            {
                await process.WaitForExitAsync(CancellationToken.None).WaitAsync(ExitGrace);
            }
            catch (TimeoutException)
            {
            }
            catch (InvalidOperationException)
            {
            }

            _ = readStdout.ContinueWith(t => _ = t.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            _ = readStderr.ContinueWith(t => _ = t.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            throw;
        }
    }

    private static async Task<byte[]> ReadBoundedAsync(Stream source, int maxBytes, CancellationToken ct)
    {
        using var ms = new MemoryStream();
        var buffer = new byte[2048];
        while (true)
        {
            var read = await source.ReadAsync(buffer, ct);
            if (read == 0)
                break;

            var remaining = maxBytes - (int)ms.Length;
            if (remaining > 0)
                ms.Write(buffer, 0, Math.Min(read, remaining));
        }

        return ms.ToArray();
    }

    private static IReadOnlyList<BookTrack> TryParseTracks(string? tracksJson)
    {
        if (string.IsNullOrWhiteSpace(tracksJson))
            return [];

        try
        {
            return BookTrackList.Parse(tracksJson) ?? [];
        }
        catch (Exception ex) when (
            ex is ArgumentException or
                FormatException or
                OverflowException or
                System.Text.Json.JsonException or
                InvalidOperationException)
        {
            return [];
        }
    }

    private static void KillProcessTree(Process process)
    {
        try
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
        }
        catch (InvalidOperationException)
        {
        }
        catch (Win32Exception)
        {
        }
    }
}
