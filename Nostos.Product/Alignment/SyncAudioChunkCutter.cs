using System.Buffers.Binary;
using System.ComponentModel;
using System.Diagnostics;
using Microsoft.Extensions.Logging;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;

namespace Nostos.Product.Alignment;

/// <summary>
/// Extracts a wider audio window (<c>[startSeconds, startSeconds + durationSeconds)</c>)
/// as 16 kHz mono WAV for dense sync-map generation.
/// </summary>
public interface ISyncAudioChunkCutter
{
    Task<AudioClip> CutRangeAsync(
        AudioBookModel book,
        double startSeconds,
        double durationSeconds,
        CancellationToken ct = default);
}

/// <summary>
/// Extracts up to 310-second 16 kHz mono WAV windows via ffmpeg over seekable
/// loopback HTTP ranges backed exclusively by <see cref="IBookAssetStorage"/>
/// and <see cref="IBookTrackStorage"/>.
/// </summary>
public sealed class FfmpegSyncAudioChunkCutter(
    IBookAssetStorage assets,
    IBookTrackStorage? trackStorage = null,
    ILogger<FfmpegSyncAudioChunkCutter>? logger = null) : ISyncAudioChunkCutter
{
    // A 300s owned chunk with 5s of extraction overlap on each side is 310s.
    public const double MaxChunkSeconds = 310;
    public const int SampleRate = FfmpegAudioClipCutter.SampleRate;
    public const int Channels = FfmpegAudioClipCutter.Channels;
    public const int BitsPerSample = FfmpegAudioClipCutter.BitsPerSample;

    private const int BytesPerSecond = SampleRate * Channels * BitsPerSample / 8;

    // 310s * 32,000 B/s = 9.92 MB; keep a comfortable 10.5 MiB cap, well under
    // the 25 MB Whisper upload limit.
    public const int MaxPcmBytes = 10_500_000;
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(120);
    private static readonly TimeSpan ExitGrace = TimeSpan.FromSeconds(3);

    public async Task<AudioClip> CutRangeAsync(
        AudioBookModel book,
        double startSeconds,
        double durationSeconds,
        CancellationToken ct = default)
    {
        if (!double.IsFinite(startSeconds) ||
            startSeconds < 0 ||
            !double.IsFinite(durationSeconds) ||
            durationSeconds <= 0 ||
            durationSeconds > MaxChunkSeconds)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.InvalidPosition,
                "The requested sync chunk range is invalid.");
        }

        var tracks = BookTrackList.Parse(book.FileDetails.TracksJson);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(Timeout);

        var started = Stopwatch.GetTimestamp();

        try
        {
            var clip = tracks.Count > 0
                ? await CutTracksAsync(
                    book.Id,
                    tracks,
                    startSeconds,
                    durationSeconds,
                    deadline.Token)
                : await CutSingleAsync(
                    book.Id,
                    AlignmentAudioDuration.ParseSeconds(book.Duration),
                    startSeconds,
                    durationSeconds,
                    deadline.Token);

            logger?.LogDebug(
                "Sync audio chunk for audio book {AudioBookId} [{StartSeconds}s +{DurationSeconds}s] cut in {ElapsedMs} ms.",
                book.Id,
                Math.Round(startSeconds),
                Math.Round(durationSeconds),
                (long)Stopwatch.GetElapsedTime(started).TotalMilliseconds);

            return clip;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.Timeout,
                "Sync audio chunk extraction exceeded its timeout.");
        }
    }

    private async Task<AudioClip> CutTracksAsync(
        Guid bookId,
        IReadOnlyList<BookTrack> tracks,
        double startSeconds,
        double durationSeconds,
        CancellationToken ct)
    {
        var totalSeconds = BookTrackList.TotalDurationMs(tracks) / 1000d;
        var endSeconds = Math.Min(totalSeconds, startSeconds + durationSeconds);
        var actualDuration = endSeconds - startSeconds;
        if (actualDuration <= 0.05)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.InvalidPosition,
                "The requested sync chunk lies beyond the audiobook duration.");
        }

        IReadOnlyList<AudioClipSegment> plan;
        try
        {
            plan = AudioClipPlanner.Plan(tracks, endSeconds, actualDuration);
        }
        catch (ArgumentException)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.InvalidPosition,
                "The audiobook position or track layout is invalid.");
        }

        if (plan.Count == 0)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.InvalidPosition,
                "The requested sync chunk contains no audio.");
        }

        if (trackStorage is null)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.MediaMissing,
                "Multi-track storage is not available.");
        }

        using var pcm = new MemoryStream();
        foreach (var segment in plan)
        {
            ct.ThrowIfCancellationRequested();

            var info = await trackStorage.GetTrackInfoAsync(bookId, segment.TrackNumber, ct);
            if (info is null || info.Length <= 0)
            {
                throw new AudioClipException(
                    AudioClipErrorCodes.MediaMissing,
                    "The requested audiobook track is unavailable.");
            }

            Task<StoredAssetRead?> Open(StorageByteRange range, CancellationToken token) =>
                trackStorage.OpenTrackAsync(bookId, segment.TrackNumber, range, token);

            var track = tracks.FirstOrDefault(candidate => candidate.Number == segment.TrackNumber);
            var fastSeek = await CanSeekFastAsync(
                info,
                track is null ? null : track.DurationMs / 1000d,
                segment.StartSeconds,
                Open,
                ct);

            await using var server = await LoopbackRangeServer.StartAsync(info.Length, Open, ct);
            await DecodeAsync(
                server.Url,
                pcm,
                segment.StartSeconds,
                segment.DurationSeconds,
                fastSeek,
                ct);
        }

        return CreateWav(pcm);
    }

    private async Task<AudioClip> CutSingleAsync(
        Guid bookId,
        double? bookSeconds,
        double startSeconds,
        double durationSeconds,
        CancellationToken ct)
    {
        var effectiveDuration = bookSeconds is > 0
            ? Math.Min(durationSeconds, Math.Max(0, bookSeconds.Value - startSeconds))
            : durationSeconds;

        if (effectiveDuration <= 0.05)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.InvalidPosition,
                "The requested sync chunk lies beyond the audiobook duration.");
        }

        var info = await assets.GetBookFileInfoAsync(bookId, ct);
        if (info is null || info.Length <= 0)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.MediaMissing,
                "The audiobook media is missing.");
        }

        Task<StoredAssetRead?> Open(StorageByteRange range, CancellationToken token) =>
            assets.OpenBookFileAsync(bookId, range, token);

        var fastSeek = await CanSeekFastAsync(info, bookSeconds, startSeconds, Open, ct);

        await using var server = await LoopbackRangeServer.StartAsync(info.Length, Open, ct);
        using var pcm = new MemoryStream();
        await DecodeAsync(server.Url, pcm, startSeconds, effectiveDuration, fastSeek, ct);
        return CreateWav(pcm);
    }

    private static async Task<bool> CanSeekFastAsync(
        StoredAssetInfo info,
        double? durationSeconds,
        double offsetSeconds,
        Func<StorageByteRange, CancellationToken, Task<StoredAssetRead?>> open,
        CancellationToken ct) =>
        offsetSeconds > 0 &&
        Mp3ConstantBitrate.IsMp3(info.FileName) &&
        await Mp3ConstantBitrate.IsConstantAsync(info, durationSeconds, open, ct);

    private static async Task DecodeAsync(
        Uri input,
        MemoryStream output,
        double offsetSeconds,
        double durationSeconds,
        bool fastSeek,
        CancellationToken ct)
    {
        var startInfo = new ProcessStartInfo("ffmpeg")
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };

        foreach (var arg in FfmpegAudioClipCutter.DecodeArguments(
                     input, offsetSeconds, durationSeconds, fastSeek))
            startInfo.ArgumentList.Add(arg);

        using var process = new Process { StartInfo = startInfo };
        try
        {
            if (!process.Start())
            {
                throw new AudioClipException(
                    AudioClipErrorCodes.Unavailable,
                    "ffmpeg could not be started.");
            }
        }
        catch (Win32Exception)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.Unavailable,
                "ffmpeg is not installed or cannot be started.");
        }

        using var cancellation = ct.Register(() => KillProcessTree(process));

        var readOutput = ReadOutputAsync(process.StandardOutput.BaseStream, output, ct);
        var readErrors = DrainStderrAsync(process.StandardError.BaseStream, ct);

        try
        {
            await Task.WhenAll(readOutput, readErrors, process.WaitForExitAsync(ct));

            if (process.ExitCode != 0)
            {
                throw new AudioClipException(
                    AudioClipErrorCodes.DecodeFailed,
                    "ffmpeg could not decode the requested audiobook chunk.");
            }
        }
        catch
        {
            KillProcessTree(process);
            try
            {
                await process.WaitForExitAsync(CancellationToken.None).WaitAsync(ExitGrace);
            }
            catch
            {
            }

            _ = readOutput.ContinueWith(t => _ = t.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            _ = readErrors.ContinueWith(t => _ = t.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            throw;
        }
    }

    private static async Task ReadOutputAsync(Stream source, MemoryStream destination, CancellationToken ct)
    {
        var buffer = new byte[64 * 1024];
        while (true)
        {
            var read = await source.ReadAsync(buffer, ct);
            if (read == 0)
                break;

            if (destination.Length + read > MaxPcmBytes)
            {
                throw new AudioClipException(
                    AudioClipErrorCodes.DecodeFailed,
                    "The decoded sync audio chunk exceeds the permitted size.");
            }

            destination.Write(buffer, 0, read);
        }
    }

    private static async Task DrainStderrAsync(Stream source, CancellationToken ct)
    {
        var buffer = new byte[4096];
        while (await source.ReadAsync(buffer, ct) > 0)
        {
        }
    }

    private static AudioClip CreateWav(MemoryStream pcm)
    {
        if (pcm.Length == 0 || pcm.Length > MaxPcmBytes)
        {
            throw new AudioClipException(
                AudioClipErrorCodes.DecodeFailed,
                "ffmpeg did not produce a usable audio chunk.");
        }

        var output = new MemoryStream(checked((int)pcm.Length + 44));
        Span<byte> header = stackalloc byte[44];
        "RIFF"u8.CopyTo(header);
        BinaryPrimitives.WriteUInt32LittleEndian(header[4..], checked((uint)(pcm.Length + 36)));
        "WAVE"u8.CopyTo(header[8..]);
        "fmt "u8.CopyTo(header[12..]);
        BinaryPrimitives.WriteUInt32LittleEndian(header[16..], 16);
        BinaryPrimitives.WriteUInt16LittleEndian(header[20..], 1);
        BinaryPrimitives.WriteUInt16LittleEndian(header[22..], Channels);
        BinaryPrimitives.WriteUInt32LittleEndian(header[24..], SampleRate);
        BinaryPrimitives.WriteUInt32LittleEndian(header[28..], BytesPerSecond);
        BinaryPrimitives.WriteUInt16LittleEndian(header[32..], Channels * BitsPerSample / 8);
        BinaryPrimitives.WriteUInt16LittleEndian(header[34..], BitsPerSample);
        "data"u8.CopyTo(header[36..]);
        BinaryPrimitives.WriteUInt32LittleEndian(header[40..], checked((uint)pcm.Length));

        output.Write(header);
        pcm.Position = 0;
        pcm.CopyTo(output);
        output.Position = 0;

        return new AudioClip(output, pcm.Length / (double)BytesPerSecond);
    }

    private static void KillProcessTree(Process process)
    {
        try
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
        }
        catch
        {
        }
    }
}
