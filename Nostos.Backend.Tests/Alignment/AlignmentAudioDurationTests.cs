using System.Diagnostics;
using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Product.Alignment;
using Xunit;

namespace Nostos.Backend.Tests.Alignment;

public sealed class AlignmentAudioDurationTests
{
    [Theory]
    [InlineData("1:20", 80)]
    [InlineData("01:02:03", 3723)]
    [InlineData("25:00:00", 90000)]
    [InlineData("100:15:30", 360930)]
    [InlineData("8h 22m", 30120)]
    [InlineData("1h 2m 3s", 3723)]
    [InlineData("45m", 2700)]
    [InlineData("2 hours 15 mins", 8100)]
    public void Parses_stored_duration(
        string duration,
        double expected)
    {
        AlignmentAudioDuration.ParseSeconds(duration)
            .Should().Be(expected);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("unknown")]
    [InlineData("00:60:00")]
    [InlineData("1:90")]
    [InlineData("1h 60m")]
    [InlineData("0h 0m")]
    [InlineData("-1:00")]
    [InlineData("0:00")]
    [InlineData("NaN:00")]
    [InlineData("Infinity:00")]
    [InlineData("999999999999999999999999999999999:00:00")]
    public void Invalid_duration_is_unknown(string? duration)
    {
        AlignmentAudioDuration.ParseSeconds(duration)
            .Should().BeNull();
    }

    [Theory]
    [InlineData(80, "00:01:20")]
    [InlineData(3723, "01:02:03")]
    [InlineData(90000, "25:00:00")]
    [InlineData(95415.4, "26:30:15")]
    public void Formats_duration_without_24_hour_wrap(
        double seconds,
        string expected)
    {
        AlignmentAudioDuration.FormatSeconds(seconds)
            .Should().Be(expected);
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("{invalid")]
    [InlineData("null")]
    public async Task Malformed_or_empty_tracks_json_returns_null_without_probing_single_file(string tracksJson)
    {
        var audio = new AudioBookModel
        {
            Id = Guid.NewGuid(),
            Title = "Seneca",
            Duration = "05:12:30",
        };
        audio.FileDetails.TracksJson = tracksJson;

        AlignmentAudioDuration.GetSeconds(audio).Should().BeNull();

        var storage = new InMemoryRangeAssetStorage([1, 2, 3, 4], "book.m4b", "audio/mp4");
        var resolver = new FfmpegAlignmentAudioDurationResolver(storage);
        (await resolver.ResolveSecondsAsync(audio)).Should().BeNull();
    }

    [Theory]
    [InlineData("streams.stream.0.duration=\"3.500000\"\nformat.duration=\"3.512000\"\n", 3.512)]
    [InlineData("streams.stream.0.duration=\"12.250000\"\nformat.duration=\"N/A\"\n", 12.25)]
    [InlineData("format.duration=\"N/A\"\n", null)]
    [InlineData("", null)]
    public void Parses_ffprobe_flat_duration_output(string output, double? expected)
    {
        FfmpegAlignmentAudioDurationResolver.ParseFfprobeOutput(output)
            .Should().Be(expected);
    }

    [Fact]
    public async Task Ffmpeg_duration_resolver_probes_single_file_over_range_storage_and_media_metadata_reads_m4b_stream()
    {
        var bytes = await TryGenerateSyntheticM4bAsync(durationSeconds: 3.0);
        if (bytes is null)
            return; // ffmpeg unavailable in this environment

        // 1. MediaMetadataService with filename hint extracts duration from an M4B stream.
        var metadataService = new MediaMetadataService(NullLogger<MediaMetadataService>.Instance);
        var uploaded = new AudioBookModel { Title = "Synthetic" };
        using (var ms = new MemoryStream(bytes, writable: false))
        {
            metadataService.EnrichBookMetadata(uploaded, ms, "seneca.m4b").Should().BeTrue();
        }
        AlignmentAudioDuration.ParseSeconds(uploaded.Duration).Should().BeInRange(2.0, 4.0);

        // 2. FfmpegAlignmentAudioDurationResolver probes a book with null Duration over byte ranges.
        var unenriched = new AudioBookModel { Id = Guid.NewGuid(), Title = "Unenriched", Duration = null };
        unenriched.FileDetails.FileName = "book.m4b";
        unenriched.FileDetails.HasFile = true;

        var storage = new InMemoryRangeAssetStorage(bytes, "book.m4b", "audio/mp4");
        var resolver = new FfmpegAlignmentAudioDurationResolver(storage);

        var probed = await resolver.ResolveSecondsAsync(unenriched);
        probed.Should().NotBeNull();
        probed!.Value.Should().BeInRange(2.5, 3.5);
    }

    [Theory]
    [InlineData(0, 0, 1, 5)]
    [InlineData(-10, -20, 1, 5)]
    [InlineData(1, 5, 1, 5)]
    [InlineData(5, 20, 5, 20)]
    [InlineData(8, 30, 8, 30)]
    [InlineData(20, 100, 8, 30)]
    [InlineData(int.MaxValue, double.PositiveInfinity, 8, 30)]
    public void Reverse_probe_options_are_bounded(
        int maxProbes,
        double probeSeconds,
        int expectedProbes,
        double expectedSeconds)
    {
        var options = new AlignmentOptions
        {
            MaxProbes = maxProbes,
            ProbeSeconds = probeSeconds,
        };

        options.NormalizeProbeSettings();

        options.MaxProbes.Should().Be(expectedProbes);
        options.ProbeSeconds.Should().Be(expectedSeconds);
    }

    [Fact]
    public void Non_finite_probe_setting_uses_safe_default()
    {
        var options = new AlignmentOptions
        {
            ProbeSeconds = double.NaN,
        };

        options.NormalizeProbeSettings();

        options.ProbeSeconds.Should().Be(20);
    }

    private static async Task<byte[]?> TryGenerateSyntheticM4bAsync(double durationSeconds)
    {
        var path = Path.Combine(Path.GetTempPath(), $"nostos-duration-test-{Guid.NewGuid():N}.m4b");
        try
        {
            var psi = new ProcessStartInfo("ffmpeg")
            {
                UseShellExecute = false,
                RedirectStandardError = true,
                CreateNoWindow = true,
            };
            psi.ArgumentList.Add("-v");
            psi.ArgumentList.Add("error");
            psi.ArgumentList.Add("-f");
            psi.ArgumentList.Add("lavfi");
            psi.ArgumentList.Add("-i");
            psi.ArgumentList.Add("anullsrc=r=16000:cl=mono");
            psi.ArgumentList.Add("-t");
            psi.ArgumentList.Add(durationSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture));
            psi.ArgumentList.Add("-c:a");
            psi.ArgumentList.Add("aac");
            psi.ArgumentList.Add("-f");
            psi.ArgumentList.Add("ipod");
            psi.ArgumentList.Add("-y");
            psi.ArgumentList.Add(path);

            using var proc = Process.Start(psi);
            if (proc is null)
                return null;
            await proc.WaitForExitAsync();
            if (proc.ExitCode != 0 || !File.Exists(path))
                return null;

            return await File.ReadAllBytesAsync(path);
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return null;
        }
        finally
        {
            try { File.Delete(path); } catch { }
        }
    }

    private sealed class InMemoryRangeAssetStorage(byte[] data, string fileName, string contentType) : IBookAssetStorage
    {
        public Task<string> SaveBookFileAsync(Guid bookId, Stream content, string name, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<string> AdoptBookFileAsync(Guid bookId, string sourcePath, string name, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<StoredAssetInfo?> GetBookFileInfoAsync(Guid bookId, CancellationToken ct = default) =>
            Task.FromResult<StoredAssetInfo?>(new StoredAssetInfo(fileName, contentType, data.Length, "etag-1", DateTimeOffset.UtcNow));
        public Task<StoredAssetRead?> OpenBookFileAsync(Guid bookId, StorageByteRange? range = null, CancellationToken ct = default)
        {
            var start = range?.Start ?? 0;
            var end = range?.EndInclusive ?? (data.Length - 1);
            var len = (int)(end - start + 1);
            var slice = new MemoryStream(data, (int)start, len, writable: false);
            return Task.FromResult<StoredAssetRead?>(new StoredAssetRead(
                new StoredAssetInfo(fileName, contentType, data.Length, "etag-1", DateTimeOffset.UtcNow),
                slice,
                range));
        }
        public Task<bool> DeleteBookFileAsync(Guid bookId, CancellationToken ct = default) => Task.FromResult(false);
        public Task DeleteBookFilesAsync(Guid bookId, CancellationToken ct = default) => Task.CompletedTask;
        public Task<string> SaveBookCoverAsync(Guid bookId, Stream content, string name, CancellationToken ct = default) =>
            throw new NotImplementedException();
        public Task<StoredAssetInfo?> GetBookCoverInfoAsync(Guid bookId, CancellationToken ct = default) => Task.FromResult<StoredAssetInfo?>(null);
        public Task<StoredAssetRead?> OpenBookCoverAsync(Guid bookId, CancellationToken ct = default) => Task.FromResult<StoredAssetRead?>(null);
        public Task<StoredAssetInfo?> GetBookCoverThumbnailInfoAsync(Guid bookId, int width, CancellationToken ct = default) => Task.FromResult<StoredAssetInfo?>(null);
        public Task<StoredAssetRead?> OpenBookCoverThumbnailAsync(Guid bookId, int width, CancellationToken ct = default) => Task.FromResult<StoredAssetRead?>(null);
        public Task<bool> DeleteCoverAsync(Guid bookId, CancellationToken ct = default) => Task.FromResult(false);
    }
}
