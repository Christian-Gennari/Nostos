using System.Net;
using System.Text;
using FluentAssertions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Configuration;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Tests.Support;
using Xunit;

namespace Nostos.Backend.Tests.Services.Ai;

/// <summary>
/// SelfHosted alignment transcription retries transient HTTP 429 responses with
/// a bounded backoff over a buffered snapshot of seekable audio. Non-429
/// failures and cancellations are not retried.
/// </summary>
public sealed class SettingsAlignmentTranscriberTests
{
    private const string Key = "sk-alignment-test-not-a-real-secret";
    private const string AudioSentinel = "AUDIO-PRIVATE-SENTINEL";

    private const string ValidTranscript = """
        {
          "text": " Call me Ishmael. ",
          "language": "en",
          "duration": 1.8,
          "segments": [ { "start": 0.0, "end": 1.7, "text": " Call me Ishmael." } ],
          "words": [ { "word": "Call", "start": 0.1, "end": 0.5 } ]
        }
        """;

    [Fact]
    public async Task Retries_rate_limited_responses_with_bounded_backoff_and_replays_the_payload()
    {
        var clock = new TestTimeProvider();
        var bodies = new List<string>();
        var calls = 0;
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", request =>
        {
            calls++;
            bodies.Add(request.Content!.ReadAsStringAsync().GetAwaiter().GetResult());
            return calls <= 2
                ? Error(HttpStatusCode.TooManyRequests)
                : Json(ValidTranscript);
        });
        var logger = new RecordingLogger<SettingsAlignmentTranscriber>();
        var transcriber = CreateTranscriber(handler, logger, clock);

        using var audio = new MemoryStream(Encoding.UTF8.GetBytes(AudioSentinel));
        var task = transcriber.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", "en-GB");

        await AdvanceRetriesAsync(
            task, clock,
            TimeSpan.FromSeconds(5),
            TimeSpan.FromSeconds(15));

        var result = await task;
        result.Text.Should().Be("Call me Ishmael.");
        result.Words.Should().ContainSingle(w => w.Word == "Call");
        calls.Should().Be(3);
        bodies.Should().HaveCount(3);
        bodies.Should().OnlyContain(body => body.Contains(AudioSentinel, StringComparison.Ordinal));
        bodies.Should().OnlyContain(body => body.Contains("name=language", StringComparison.Ordinal));
        bodies.Should().OnlyContain(body => !body.Contains("en-GB", StringComparison.Ordinal));
        audio.Position.Should().Be(0);

        var messages = InformationMessages(logger);
        messages.Should().HaveCount(2);
        messages[0].Should().Contain("attempt 1/4").And.Contain("retrying after 5s");
        messages[1].Should().Contain("attempt 2/4").And.Contain("retrying after 15s");
        logger.Entries.Should().OnlyContain(entry =>
            !entry.Message.Contains(Key, StringComparison.Ordinal)
            && !entry.Message.Contains(AudioSentinel, StringComparison.Ordinal));
    }

    [Fact]
    public async Task Exhausts_three_rate_limit_retries_and_rethrows_the_typed_failure()
    {
        var clock = new TestTimeProvider();
        var calls = 0;
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ =>
        {
            calls++;
            return Error(HttpStatusCode.TooManyRequests);
        });
        var logger = new RecordingLogger<SettingsAlignmentTranscriber>();
        var transcriber = CreateTranscriber(handler, logger, clock);

        using var audio = new MemoryStream(Encoding.UTF8.GetBytes(AudioSentinel));
        var task = transcriber.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", "en");

        var act = async () =>
        {
            await AdvanceRetriesAsync(
                task, clock,
                TimeSpan.FromSeconds(5),
                TimeSpan.FromSeconds(15),
                TimeSpan.FromSeconds(30));
            await task;
        };

        var failure = await act.Should().ThrowAsync<SttException>();
        failure.Which.Code.Should().Be(SttErrorCodes.RateLimited);
        calls.Should().Be(4);

        var messages = InformationMessages(logger);
        messages.Should().HaveCount(3);
        messages[0].Should().Contain("attempt 1/4").And.Contain("retrying after 5s");
        messages[1].Should().Contain("attempt 2/4").And.Contain("retrying after 15s");
        messages[2].Should().Contain("attempt 3/4").And.Contain("retrying after 30s");
        logger.Entries.Should().OnlyContain(entry =>
            !entry.Message.Contains(Key, StringComparison.Ordinal)
            && !entry.Message.Contains(AudioSentinel, StringComparison.Ordinal));
    }

    [Fact]
    public async Task TranscribeAsync_also_retries_rate_limits_without_requesting_timestamps()
    {
        var clock = new TestTimeProvider();
        var bodies = new List<string>();
        var calls = 0;
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", request =>
        {
            calls++;
            bodies.Add(request.Content!.ReadAsStringAsync().GetAwaiter().GetResult());
            return calls == 1
                ? Error(HttpStatusCode.TooManyRequests)
                : Json(ValidTranscript);
        });
        var logger = new RecordingLogger<SettingsAlignmentTranscriber>();
        var transcriber = CreateTranscriber(handler, logger, clock);

        using var audio = new MemoryStream(Encoding.UTF8.GetBytes(AudioSentinel));
        var task = transcriber.TranscribeAsync(audio, "clip.wav", "audio/wav", "English");

        await AdvanceRetriesAsync(task, clock, TimeSpan.FromSeconds(5));

        var result = await task;
        result.Text.Should().Be("Call me Ishmael.");
        calls.Should().Be(2);
        bodies.Should().HaveCount(2);
        bodies.Should().OnlyContain(body =>
            body.Contains(AudioSentinel, StringComparison.Ordinal)
            && !body.Contains("timestamp_granularities[]", StringComparison.Ordinal));
        InformationMessages(logger).Should().ContainSingle()
            .Which.Should().Contain("attempt 1/4").And.Contain("retrying after 5s");
    }

    [Fact]
    public async Task Non_rate_limit_failure_fails_immediately_without_waiting()
    {
        var clock = new TestTimeProvider();
        var calls = 0;
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ =>
        {
            calls++;
            return new HttpResponseMessage(HttpStatusCode.InternalServerError)
            {
                Content = new StringContent(
                    """{"error":{"message":"upstream down"}}""",
                    Encoding.UTF8,
                    "application/json"),
            };
        });
        var logger = new RecordingLogger<SettingsAlignmentTranscriber>();
        var transcriber = CreateTranscriber(handler, logger, clock);

        using var audio = new MemoryStream([1, 2, 3, 4]);
        var act = () => transcriber.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", "en");

        var failure = await act.Should().ThrowAsync<SttException>();
        failure.Which.Code.Should().Be(SttErrorCodes.Provider);
        calls.Should().Be(1);
        clock.CreatedTimerCount.Should().Be(0);
        InformationMessages(logger).Should().BeEmpty();
    }

    [Fact]
    public async Task Cancellation_during_the_backoff_stops_the_retry_loop()
    {
        var clock = new TestTimeProvider();
        var calls = 0;
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ =>
        {
            calls++;
            return Error(HttpStatusCode.TooManyRequests);
        });
        var logger = new RecordingLogger<SettingsAlignmentTranscriber>();
        var transcriber = CreateTranscriber(handler, logger, clock);
        using var cts = new CancellationTokenSource();

        using var audio = new MemoryStream([1, 2, 3, 4]);
        var task = transcriber.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", "en", cts.Token);

        await clock.WaitForTimerCountAsync(1);
        await cts.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => task.WaitAsync(TimeSpan.FromSeconds(5)));
        calls.Should().Be(1);
        InformationMessages(logger).Should().ContainSingle()
            .Which.Should().Contain("attempt 1/4");
    }

    [Fact]
    public async Task Cancellation_before_the_first_attempt_sends_no_request()
    {
        var clock = new TestTimeProvider();
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ => Json(ValidTranscript));
        var transcriber = CreateTranscriber(
            handler, new RecordingLogger<SettingsAlignmentTranscriber>(), clock);
        using var cts = new CancellationTokenSource();
        await cts.CancelAsync();

        using var audio = new MemoryStream([1, 2, 3, 4]);
        var act = () => transcriber.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", "en", cts.Token);

        await act.Should().ThrowAsync<OperationCanceledException>();
        handler.RecordedRequests.Should().BeEmpty();
    }

    [Fact]
    public async Task Non_seekable_stream_is_passed_through_without_retrying()
    {
        var clock = new TestTimeProvider();
        var calls = 0;
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ =>
        {
            calls++;
            return Error(HttpStatusCode.TooManyRequests);
        });
        var transcriber = CreateTranscriber(
            handler, new RecordingLogger<SettingsAlignmentTranscriber>(), clock);

        using var audio = new NonSeekableStream(Encoding.UTF8.GetBytes(AudioSentinel));
        var act = () => transcriber.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", "en");

        var failure = await act.Should().ThrowAsync<SttException>();
        failure.Which.Code.Should().Be(SttErrorCodes.RateLimited);
        calls.Should().Be(1);
        clock.CreatedTimerCount.Should().Be(0);
    }

    private static SettingsAlignmentTranscriber CreateTranscriber(
        StubHttpMessageHandler handler,
        RecordingLogger<SettingsAlignmentTranscriber> logger,
        TimeProvider clock)
    {
        var resolver = new StubAiProviderConfigResolver
        {
            Stt = new EffectiveAiProviderConfig(
                Enabled: true,
                BaseUrl: "https://alignment.example.test",
                Model: "whisper-1",
                ApiKeyEnvironmentVariable: "NOSTOS_ALIGNMENT_TEST_TOKEN",
                ApiKey: Key,
                KeyFromServerEnv: false),
        };
        var factory = new StubHttpClientFactory(
            handler,
            new Uri("https://alignment.example.test"));
        var options = new SpeechOptions
        {
            Enabled = true,
            MaxUploadBytes = 26_214_400,
        };
        var multipart = new OpenAiCompatibleSttProvider(
            factory,
            options,
            resolver,
            NullLogger<OpenAiCompatibleSttProvider>.Instance);
        var json = new JsonBase64SttProvider(factory, options, resolver);
        var provider = new AlignmentSttProvider(resolver, multipart, json);
        return new SettingsAlignmentTranscriber(provider, resolver, logger, clock);
    }

    private static async Task AdvanceRetriesAsync(
        Task task,
        TestTimeProvider clock,
        params TimeSpan[] delays)
    {
        for (var i = 1; i <= delays.Length; i++)
        {
            if (task.IsCompleted)
                break;

            var timerWait = clock.WaitForTimerCountAsync(i);
            var first = await Task.WhenAny(task, timerWait);
            if (first == task)
                break;

            clock.ArmedDueTimes.Should().Contain(delays[i - 1]);
            clock.Advance(delays[i - 1]);
        }

        await task.WaitAsync(TimeSpan.FromSeconds(5));
    }

    private static IReadOnlyList<string> InformationMessages(
        RecordingLogger<SettingsAlignmentTranscriber> logger) =>
        logger.Entries
            .Where(entry => entry.Level == LogLevel.Information)
            .Select(entry => entry.Message)
            .ToList();

    private static HttpResponseMessage Json(string json) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(json, Encoding.UTF8, "application/json"),
    };

    private static HttpResponseMessage Error(HttpStatusCode status) => new(status)
    {
        Content = new StringContent(
            """{"error":{"message":"slow down"}}""",
            Encoding.UTF8,
            "application/json"),
    };

    private sealed class NonSeekableStream(byte[] payload) : Stream
    {
        private readonly MemoryStream _inner = new(payload);

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override void Flush() { }

        public override int Read(byte[] buffer, int offset, int count) =>
            _inner.Read(buffer, offset, count);

        public override ValueTask<int> ReadAsync(
            Memory<byte> buffer,
            CancellationToken cancellationToken = default) =>
            _inner.ReadAsync(buffer, cancellationToken);

        public override long Seek(long offset, SeekOrigin origin) =>
            throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) =>
            throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
                _inner.Dispose();
            base.Dispose(disposing);
        }
    }
}
