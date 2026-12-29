using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Ai;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;
using Xunit;

namespace Nostos.Backend.Tests.Alignment;

public sealed class SttSyncMapGeneratorTests
{
    [Fact]
    public void Default_chunk_plan_uses_five_minute_chunks_and_fits_cutter_limits()
    {
        SttSyncMapGenerator.DefaultChunkSeconds.Should().Be(300);
        SttSyncMapGenerator.DefaultOverlapSeconds.Should().Be(5);
        SttSyncMapGenerator.MaxConcurrentChunks.Should().Be(3);

        // 7 hours of audio: 7 * 3600 / 300 = 84 chunks (down from 210 with 120s chunks).
        var plan = SttSyncMapGenerator.BuildChunkPlan(
            totalDurationSeconds: 7 * 3600,
            priorityAudioSeconds: null);

        plan.Should().HaveCount(84);
        plan[0].OwnedEnd.Should().Be(300);
        plan[^1].OwnedEnd.Should().Be(7 * 3600);
        plan.Max(chunk => chunk.ExtractDuration)
            .Should().BeLessThanOrEqualTo(FfmpegSyncAudioChunkCutter.MaxChunkSeconds);

        var maxExtractPcmBytes =
            (int)((SttSyncMapGenerator.DefaultChunkSeconds +
                   2 * SttSyncMapGenerator.DefaultOverlapSeconds) *
                  FfmpegSyncAudioChunkCutter.SampleRate *
                  FfmpegSyncAudioChunkCutter.Channels *
                  FfmpegSyncAudioChunkCutter.BitsPerSample / 8);

        FfmpegSyncAudioChunkCutter.MaxPcmBytes
            .Should().BeGreaterThanOrEqualTo(maxExtractPcmBytes);
        FfmpegSyncAudioChunkCutter.MaxPcmBytes
            .Should().BeLessThan(25 * 1024 * 1024);
    }

    [Fact]
    public void Spine_priority_estimates_audio_seconds_from_prose_proportions()
    {
        var snapshot = MakeSnapshot(
            [
                (0, new string('a', 100)),
                (1, new string('b', 200)),
                (2, new string('c', 300)),
                (3, new string('d', 400)),
            ]);

        SttSyncMapGenerator.EstimatePriorityAudioSeconds(snapshot, 0, 1000)
            .Should().Be(0);
        SttSyncMapGenerator.EstimatePriorityAudioSeconds(snapshot, 2, 1000)
            .Should().BeApproximately(300, 0.01);
        SttSyncMapGenerator.EstimatePriorityAudioSeconds(snapshot, 4, 1000)
            .Should().BeApproximately(1000, 0.01);

        var withAudio = MakeContext(
            snapshot,
            totalAudioSeconds: 1000,
            priorityAudioSeconds: 123,
            prioritySpineIndex: 2);
        SttSyncMapGenerator.ResolvePriorityAudioSeconds(withAudio).Should().Be(123);

        var withSpine = MakeContext(
            snapshot,
            totalAudioSeconds: 1000,
            priorityAudioSeconds: null,
            prioritySpineIndex: 2);
        SttSyncMapGenerator.ResolvePriorityAudioSeconds(withSpine)
            .Should().BeApproximately(300, 0.01);

        var withZeroAudioAndSpine = MakeContext(
            snapshot,
            totalAudioSeconds: 1000,
            priorityAudioSeconds: 0,
            prioritySpineIndex: 2);
        SttSyncMapGenerator.ResolvePriorityAudioSeconds(withZeroAudioAndSpine)
            .Should().BeApproximately(300, 0.01);
    }

    [Fact]
    public async Task Generator_honors_priority_spine_when_audio_priority_missing()
    {
        var snapshot = MakeSnapshot(
            [
                (0, "First chapter sentence one. First chapter sentence two."),
                (1, "Second chapter sentence one. Second chapter sentence two."),
            ]);
        var cutter = new RecordingChunkCutter();
        var generator = MakeGenerator(cutter, new EmptyTranscriber());
        var context = MakeContext(
            snapshot,
            totalAudioSeconds: 900,
            priorityAudioSeconds: null,
            prioritySpineIndex: 1);

        var updates = new List<SyncMapProgressUpdate>();
        await generator.GenerateAsync(
            context,
            (update, _) =>
            {
                updates.Add(update);
                return Task.CompletedTask;
            });

        // Priority spine 1 estimates ~50% of 900s = 450s -> chunk [300..600].
        cutter.Calls.Should().NotBeEmpty();
        cutter.Calls[0].Start.Should().Be(295);
        cutter.Calls.Select(call => call.Start).Should().Equal(295, 595, 0);
        updates[0].CompletedChunks.Should().Be(0);
        updates[^1].CompletedChunks.Should().Be(3);
        updates[^1].TotalChunks.Should().Be(3);
        updates[^1].Snapshot!.IsPartial.Should().BeFalse();
    }

    [Fact]
    public async Task Generator_runs_priority_chunk_alone_then_bounds_concurrency_and_publishes_monotonic_progress()
    {
        var snapshot = MakeSnapshot(
            [(0, "One sentence for alignment. Another sentence for alignment.")]);
        var cutter = new GatedChunkCutter();
        var generator = MakeGenerator(cutter, new EmptyTranscriber());
        var context = MakeContext(
            snapshot,
            totalAudioSeconds: 1500,
            priorityAudioSeconds: 600,
            prioritySpineIndex: null);

        var updates = new List<SyncMapProgressUpdate>();
        var generateTask = generator.GenerateAsync(
            context,
            (update, _) =>
            {
                updates.Add(update);
                return Task.CompletedTask;
            });

        await cutter.FirstStarted.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await Task.Delay(50);
        cutter.CallCount.Should().Be(1, "the first priority chunk runs alone");
        cutter.Calls[0].Start.Should().Be(595);

        cutter.ReleaseFirst.TrySetResult();
        await cutter.ThreeActive.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await Task.Delay(50);
        cutter.MaxActive.Should().Be(3);
        cutter.CallCount.Should().Be(4, "the first chunk plus three concurrent chunks are in flight");

        cutter.ReleaseRest.TrySetResult();
        await generateTask.WaitAsync(TimeSpan.FromSeconds(5));

        cutter.CallCount.Should().Be(5);
        updates.Select(update => update.CompletedChunks)
            .Should().Equal(0, 1, 2, 3, 4, 5);
        updates.Should().OnlyContain(update => update.TotalChunks == 5);

        updates[1].Snapshot.Should().NotBeNull();
        updates[1].Snapshot!.IsPartial.Should().BeTrue();
        updates[^1].Snapshot.Should().NotBeNull();
        updates[^1].Snapshot!.IsPartial.Should().BeFalse();
        updates[^1].Snapshot!.Cues.Should().NotBeNull();
    }

    [Fact]
    public async Task Generator_dynamically_reprioritizes_remaining_chunks_when_callback_shifts_priority()
    {
        var snapshot = MakeSnapshot(
            [(0, "One sentence for alignment. Another sentence for alignment.")]);
        var cutter = new RecordingChunkCutter();
        var generator = MakeGenerator(cutter, new EmptyTranscriber());
        var context = MakeContext(
            snapshot,
            totalAudioSeconds: 1500,
            priorityAudioSeconds: 0,
            prioritySpineIndex: null,
            getCurrentPriorityAudioSeconds: _ => Task.FromResult<double?>(1500));

        SyncMapProgressUpdate? final = null;
        await generator.GenerateAsync(
            context,
            (update, _) =>
            {
                final = update;
                return Task.CompletedTask;
            });

        // Starts at chunk 0, then the callback jumps to the end: 4, 3, 2, 1.
        cutter.Calls.Select(call => call.Start)
            .Should().Equal(0, 1195, 895, 595, 295);
        final.Should().NotBeNull();
        final!.CompletedChunks.Should().Be(5);
        final.TotalChunks.Should().Be(5);
        final.Snapshot!.IsPartial.Should().BeFalse();
    }

    private const string ChapterText = "Call me Ishmael some years ago never mind how long precisely.";

    [Fact]
    public async Task Rate_limited_chunks_wait_and_finish_instead_of_failing_the_run()
    {
        var clock = new InstantClock();
        var transcriber = new ScriptedTranscriber(call => call is >= 2 and <= 7
            ? throw SttException.RateLimited()
            : Spoken(ChapterText));
        var updates = new List<SyncMapProgressUpdate>();

        await MakeGenerator(new RecordingChunkCutter(), transcriber, clock).GenerateAsync(
            MakeContext(MakeSnapshot([(0, ChapterText)]), 1200, null, null),
            (update, _) => { updates.Add(update); return Task.CompletedTask; });

        updates[^1].CompletedChunks.Should().Be(4);
        updates[^1].Snapshot!.IsPartial.Should().BeFalse();
        updates[^1].Snapshot!.Resume.Should().BeNull("a finished map carries no transcript");
        clock.LongestDelay.Should().BeLessThanOrEqualTo(
            SttSyncMapGenerator.HeartbeatInterval,
            "a waiting job must report before a host treats it as abandoned");
    }

    [Fact]
    public async Task Rate_limit_without_any_progress_gives_up_with_the_rate_limit_code()
    {
        var transcriber = new ScriptedTranscriber(call => call == 1
            ? Spoken(ChapterText)
            : throw SttException.RateLimited(TimeSpan.FromMinutes(10)));
        var updates = new List<SyncMapProgressUpdate>();

        var act = () => MakeGenerator(new RecordingChunkCutter(), transcriber, new InstantClock()).GenerateAsync(
            MakeContext(MakeSnapshot([(0, ChapterText)]), 1200, null, null),
            (update, _) => { updates.Add(update); return Task.CompletedTask; });

        (await act.Should().ThrowAsync<SttException>()).Which.Code.Should().Be(SttErrorCodes.RateLimited);
        updates.Last(update => update.Snapshot is not null).Snapshot!.Resume!.CompletedChunks.Should().Equal(0);
    }

    [Fact]
    public async Task Rejected_credential_still_fails_at_once()
    {
        var transcriber = new ScriptedTranscriber(_ => throw SttException.PermissionDenied());

        var act = () => MakeGenerator(new RecordingChunkCutter(), transcriber, new InstantClock()).GenerateAsync(
            MakeContext(MakeSnapshot([(0, ChapterText)]), 1200, null, null),
            (_, _) => Task.CompletedTask);

        await act.Should().ThrowAsync<SttException>();
        transcriber.Calls.Should().Be(1);
    }

    [Fact]
    public async Task Run_resumes_from_the_stored_transcript_and_only_cuts_the_missing_chunks()
    {
        var snapshot = MakeSnapshot([(0, ChapterText)]);
        SyncMapDocument? partial = null;
        var interrupted = new ScriptedTranscriber(call => call == 1
            ? Spoken(ChapterText)
            : throw SttException.PermissionDenied());
        var first = () => MakeGenerator(new RecordingChunkCutter(), interrupted).GenerateAsync(
            MakeContext(snapshot, 900, null, null),
            (update, _) => { partial = update.Snapshot ?? partial; return Task.CompletedTask; });
        await first.Should().ThrowAsync<SttException>();
        partial!.Cues.Should().NotBeEmpty();

        // The state survives the storage format.
        var json = System.Text.Json.JsonSerializer.Serialize(partial);
        var stored = System.Text.Json.JsonSerializer.Deserialize<SyncMapDocument>(json)!;

        var cutter = new RecordingChunkCutter();
        var updates = new List<SyncMapProgressUpdate>();
        await MakeGenerator(cutter, new EmptyTranscriber()).GenerateAsync(
            MakeContext(snapshot, 900, null, null) with { Resume = stored.Resume },
            (update, _) => { updates.Add(update); return Task.CompletedTask; });

        cutter.Calls.Select(call => call.Start).Should().BeEquivalentTo([295d, 595d]);
        updates[0].CompletedChunks.Should().Be(1);
        updates[0].Snapshot!.Cues.Should().BeEquivalentTo(partial.Cues);
        updates[^1].Snapshot!.Cues.Should().BeEquivalentTo(partial.Cues);
    }

    [Fact]
    public void Resume_state_from_another_chunk_plan_is_ignored()
    {
        SttSyncMapGenerator.TryRestore(new(120, [0], ""), 3, out _, out _).Should().BeFalse();
        SttSyncMapGenerator.TryRestore(new(300, [3], ""), 3, out _, out _).Should().BeFalse();
        SttSyncMapGenerator.TryRestore(new(300, [0], "word 1"), 3, out _, out _).Should().BeFalse();
        SttSyncMapGenerator.TryRestore(new(300, [0], "word 1 2"), 3, out _, out var tokens).Should().BeTrue();
        tokens.Should().Equal(new TimedTranscriptToken("word", 1, 2));
    }

    private static SttResult Spoken(string text) => new(text, "en", 30);

    /// <summary>Every delay finishes at once and moves the clock by its length.</summary>
    private sealed class InstantClock : TimeProvider
    {
        private readonly object _gate = new();
        private DateTimeOffset _now = new(2026, 12, 30, 0, 0, 0, TimeSpan.Zero);

        public TimeSpan LongestDelay { get; private set; }

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;
        public override DateTimeOffset GetUtcNow() { lock (_gate) return _now; }
        public override long GetTimestamp() { lock (_gate) return _now.Ticks; }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            lock (_gate)
            {
                _now += dueTime;
                if (dueTime > LongestDelay) LongestDelay = dueTime;
            }

            ThreadPool.QueueUserWorkItem(_ => callback(state));
            return new FiredTimer();
        }

        private sealed class FiredTimer : ITimer
        {
            public bool Change(TimeSpan dueTime, TimeSpan period) => true;
            public void Dispose() { }
            public ValueTask DisposeAsync() => ValueTask.CompletedTask;
        }
    }

    private sealed class ScriptedTranscriber(Func<int, SttResult> answer) : IAlignmentTranscriber
    {
        private int _calls;
        public int Calls => _calls;
        public Task<bool> IsAvailableAsync(CancellationToken ct = default) => Task.FromResult(true);

        public Task<SttResult> TranscribeAsync(Stream audio, string fileName, string? contentType, string? languageHint, CancellationToken ct = default) =>
            TranscribeWithTimestampsAsync(audio, fileName, contentType, languageHint, ct);

        public async Task<SttResult> TranscribeWithTimestampsAsync(Stream audio, string fileName, string? contentType, string? languageHint, CancellationToken ct = default)
        {
            await Task.Yield();
            audio.Length.Should().BeGreaterThan(0, "every try sends the whole clip again");
            await audio.DisposeAsync();
            return answer(Interlocked.Increment(ref _calls));
        }
    }

    private static SttSyncMapGenerator MakeGenerator(
        ISyncAudioChunkCutter cutter,
        IAlignmentTranscriber transcriber,
        TimeProvider? clock = null) =>
        new(
            cutter,
            transcriber,
            NoOpAiUsageAccountingService.Instance,
            NullLogger<SttSyncMapGenerator>.Instance,
            clock);

    private static AlignmentDocumentSnapshot MakeSnapshot(
        IReadOnlyList<(int Spine, string Text)> blocks)
    {
        var artifactBlocks = new List<BookTextArtifactBlock>();
        var order = 0;
        foreach (var (spine, text) in blocks)
        {
            artifactBlocks.Add(new BookTextArtifactBlock(
                order++,
                text,
                [],
                [
                    new BookTextSourceSegment(
                        0,
                        text.Length,
                        new EpubBookTextSourceLocator(
                            spine,
                            $"ch{spine}.xhtml",
                            null,
                            0,
                            text.Length)),
                ]));
        }

        var document = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            artifactBlocks);
        return new AlignmentDocumentSnapshot(document, "text-rev");
    }

    private static SyncMapGenerationContext MakeContext(
        AlignmentDocumentSnapshot snapshot,
        double totalAudioSeconds,
        double? priorityAudioSeconds,
        int? prioritySpineIndex,
        Func<CancellationToken, Task<double?>>? getCurrentPriorityAudioSeconds = null)
    {
        var text = new EBookModel { Title = "Book" };
        text.FileDetails.FileName = "book.epub";
        text.FileDetails.HasFile = true;
        var audio = new AudioBookModel { Title = "Audiobook" };
        audio.FileDetails.FileName = "book.m4b";
        audio.FileDetails.HasFile = true;

        return new SyncMapGenerationContext(
            TextBook: text,
            AudioBook: audio,
            TextSnapshot: snapshot,
            TextRevision: "text-rev",
            AudioRevision: "audio-rev",
            TotalAudioSeconds: totalAudioSeconds,
            PriorityAudioSeconds: priorityAudioSeconds,
            PrioritySpineIndex: prioritySpineIndex,
            GetCurrentPriorityAudioSeconds: getCurrentPriorityAudioSeconds);
    }

    private sealed class RecordingChunkCutter : ISyncAudioChunkCutter
    {
        private readonly object _gate = new();
        private readonly List<(double Start, double Duration)> _calls = [];

        public IReadOnlyList<(double Start, double Duration)> Calls
        {
            get
            {
                lock (_gate)
                    return _calls.ToList();
            }
        }

        public Task<AudioClip> CutRangeAsync(
            AudioBookModel book,
            double startSeconds,
            double durationSeconds,
            CancellationToken ct = default)
        {
            lock (_gate)
                _calls.Add((startSeconds, durationSeconds));
            return Task.FromResult(new AudioClip(new MemoryStream(new byte[64]), durationSeconds));
        }
    }

    private sealed class GatedChunkCutter : ISyncAudioChunkCutter
    {
        private readonly object _gate = new();
        private readonly List<(double Start, double Duration)> _calls = [];
        private int _active;
        private int _maxActive;

        public TaskCompletionSource FirstStarted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource ReleaseFirst { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource ThreeActive { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource ReleaseRest { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public IReadOnlyList<(double Start, double Duration)> Calls
        {
            get
            {
                lock (_gate)
                    return _calls.ToList();
            }
        }

        public int CallCount
        {
            get
            {
                lock (_gate)
                    return _calls.Count;
            }
        }

        public int MaxActive
        {
            get
            {
                lock (_gate)
                    return _maxActive;
            }
        }

        public async Task<AudioClip> CutRangeAsync(
            AudioBookModel book,
            double startSeconds,
            double durationSeconds,
            CancellationToken ct = default)
        {
            int callNumber;
            lock (_gate)
            {
                _calls.Add((startSeconds, durationSeconds));
                callNumber = _calls.Count;
            }

            if (callNumber == 1)
            {
                FirstStarted.TrySetResult();
                await ReleaseFirst.Task.WaitAsync(ct);
            }
            else
            {
                lock (_gate)
                {
                    _active++;
                    if (_active > _maxActive)
                        _maxActive = _active;
                    if (_active >= SttSyncMapGenerator.MaxConcurrentChunks)
                        ThreeActive.TrySetResult();
                }

                try
                {
                    await ReleaseRest.Task.WaitAsync(ct);
                }
                finally
                {
                    lock (_gate)
                        _active--;
                }
            }

            return new AudioClip(new MemoryStream(new byte[64]), durationSeconds);
        }
    }

    private sealed class EmptyTranscriber : IAlignmentTranscriber
    {
        public Task<bool> IsAvailableAsync(CancellationToken ct = default) =>
            Task.FromResult(true);

        public Task<SttResult> TranscribeAsync(
            Stream audio,
            string fileName,
            string? contentType,
            string? languageHint,
            CancellationToken ct = default) =>
            Task.FromResult(new SttResult(string.Empty, "en", 0));

        public Task<SttResult> TranscribeWithTimestampsAsync(
            Stream audio,
            string fileName,
            string? contentType,
            string? languageHint,
            CancellationToken ct = default) =>
            Task.FromResult(new SttResult(string.Empty, "en", 0));
    }
}
