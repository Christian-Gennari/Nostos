using System.Net;
using System.Text;
using FluentAssertions;
using Microsoft.Extensions.Logging;
using Nostos.Backend.Configuration;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Tests.Support;
using Nostos.Product.Services.Ai;
using Xunit;

namespace Nostos.Backend.Tests.Services.Ai;

/// <summary>
/// Read-along sync passes the book's metadata language to SelfHosted STT.
/// Whisper accepts only bare ISO-639-1 codes, so the provider must normalise
/// the hint, drop unknown values, and log a bounded rejection reason without
/// leaking the audio or the API key.
/// </summary>
public sealed class WhisperLanguageHintTests
{
    private const string Model = "groq/whisper-large-v3-turbo";
    private const string Key = "sk-stt-test-not-a-real-secret";

    [Theory]
    [InlineData("en", "en")]
    [InlineData(" EN ", "en")]
    [InlineData("en-GB", "en")]
    [InlineData("en_US", "en")]
    [InlineData("en_US.UTF-8", "en")]
    [InlineData("eng", "en")]
    [InlineData("English", "en")]
    [InlineData("English (United Kingdom)", "en")]
    [InlineData("en, la", "en")]
    [InlineData("de-DE", "de")]
    [InlineData("ger", "de")]
    [InlineData("deu", "de")]
    [InlineData("Deutsch", "de")]
    [InlineData("fre", "fr")]
    [InlineData("pt-BR", "pt")]
    [InlineData("zh-Hant-TW", "zh")]
    [InlineData("nb-NO", "no")]
    [InlineData("iw", "he")]
    [InlineData("lat", "la")]
    [InlineData("Latin", "la")]
    [InlineData("haw", "haw")]
    [InlineData("yue", "yue")]
    public void Normalize_maps_book_metadata_to_whisper_codes(string hint, string expected) =>
        WhisperLanguageHint.Normalize(hint).Should().Be(expected);

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("und")]
    [InlineData("mul")]
    [InlineData("xx")]
    [InlineData("grc")]
    [InlineData("Klingon")]
    [InlineData("-GB")]
    public void Normalize_drops_unknown_hints_so_whisper_detects_the_language(string? hint) =>
        WhisperLanguageHint.Normalize(hint).Should().BeNull();

    [Theory]
    [InlineData("en-GB", "en")]
    [InlineData("eng", "en")]
    [InlineData("English", "en")]
    [InlineData("en, la", "en")]
    [InlineData("sv", "sv")]
    public async Task Sync_transcription_sends_a_bare_iso_code(string hint, string expected)
    {
        var captured = new CapturedForm();
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", request =>
        {
            captured.Capture(request);
            return Json(ValidTranscript);
        });
        var provider = CreateProvider(handler);

        using var audio = new MemoryStream([1, 2, 3, 4]);
        var result = await provider.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", hint);

        result.Text.Should().Be("Call me Ishmael.");
        captured.Fields.Should().ContainKey("language")
            .WhoseValue.Should().Equal(expected);
        captured.Fields["timestamp_granularities[]"].Should().Equal("word", "segment");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("Klingon")]
    [InlineData("und")]
    public async Task Unrecognised_or_missing_hint_omits_the_language_field(string? hint)
    {
        var captured = new CapturedForm();
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", request =>
        {
            captured.Capture(request);
            return Json(ValidTranscript);
        });
        var logger = new RecordingLogger<OpenAiCompatibleSttProvider>();
        var provider = CreateProvider(handler, logger);

        using var audio = new MemoryStream([1, 2, 3, 4]);
        await provider.TranscribeWithTimestampsAsync(audio, "sync-chunk.wav", "audio/wav", hint);

        captured.Fields.Should().NotContainKey("language");
        captured.Fields.Should().ContainKey("model");
        if (!string.IsNullOrWhiteSpace(hint))
        {
            logger.Entries
                .Where(e => e.Level == LogLevel.Debug)
                .Select(e => e.Message)
                .Should().ContainSingle(message =>
                    message.Contains("dropped unrecognised language hint", StringComparison.Ordinal)
                    && message.Contains(hint, StringComparison.Ordinal));
        }
    }

    [Fact]
    public async Task Rejection_logs_the_provider_reason_without_the_key_or_audio()
    {
        const string providerError = """
            {"error":{"message":"language \"en-gb\" is not supported","type":"invalid_request_error"}}
            """;
        var logger = new RecordingLogger<OpenAiCompatibleSttProvider>();
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ => new HttpResponseMessage(
            HttpStatusCode.BadRequest)
        {
            Content = new StringContent(providerError, Encoding.UTF8, "application/json"),
        });
        var provider = CreateProvider(handler, logger);

        using var audio = new MemoryStream(Encoding.UTF8.GetBytes("AUDIO-PRIVATE-SENTINEL"));
        var act = () => provider.TranscribeWithTimestampsAsync(
            audio, "sync-chunk.wav", "audio/wav", "en-GB");

        var failure = await act.Should().ThrowAsync<SttException>();
        failure.Which.Code.Should().Be(SttErrorCodes.Provider);
        failure.Which.Message.Should().Contain("HTTP 400");

        var warning = logger.Entries.Should().ContainSingle(e => e.Level == LogLevel.Warning)
            .Which.Message;
        warning.Should()
            .Contain("HTTP 400")
            .And.Contain(Model)
            .And.Contain("language en")
            .And.Contain("timestamps True")
            .And.Contain("language \"en-gb\" is not supported")
            .And.NotContain(Key)
            .And.NotContain("AUDIO-PRIVATE-SENTINEL");
    }

    [Fact]
    public async Task Rejection_reason_is_bounded_for_non_json_bodies()
    {
        var logger = new RecordingLogger<OpenAiCompatibleSttProvider>();
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ => new HttpResponseMessage(
            HttpStatusCode.BadRequest)
        {
            Content = new StringContent(new string('x', 5_000), Encoding.UTF8, "text/html"),
        });
        var provider = CreateProvider(handler, logger);

        using var audio = new MemoryStream([1, 2, 3, 4]);
        var act = () => provider.TranscribeAsync(audio, "voice.webm", "audio/webm", null);

        await act.Should().ThrowAsync<SttException>();

        var warning = logger.Entries.Should().ContainSingle(e => e.Level == LogLevel.Warning)
            .Which.Message;
        warning.Should().Contain("language auto");
        warning.Should().Contain(new string('x', OpenAiCompatibleSttProvider.MaxErrorReasonLength) + "…");
        warning.Should().NotContain(new string('x', OpenAiCompatibleSttProvider.MaxErrorReasonLength + 1));
        warning.Should().NotContain(Key);
    }

    [Fact]
    public async Task Rejection_reason_is_bounded_for_long_json_error_messages()
    {
        var logger = new RecordingLogger<OpenAiCompatibleSttProvider>();
        var errorJson =
            "{\"error\":{\"message\":\"" + new string('y', 1_000) + "\"}}";
        var handler = new StubHttpMessageHandler();
        handler.Register("/v1/audio/transcriptions", _ => new HttpResponseMessage(
            HttpStatusCode.BadRequest)
        {
            Content = new StringContent(errorJson, Encoding.UTF8, "application/json"),
        });
        var provider = CreateProvider(handler, logger);

        using var audio = new MemoryStream([1, 2, 3, 4]);
        var act = () => provider.TranscribeAsync(audio, "voice.webm", "audio/webm", null);

        await act.Should().ThrowAsync<SttException>();

        var warning = logger.Entries.Should().ContainSingle(e => e.Level == LogLevel.Warning)
            .Which.Message;
        warning.Should().Contain(new string('y', OpenAiCompatibleSttProvider.MaxErrorReasonLength) + "…");
        warning.Should().NotContain(new string('y', OpenAiCompatibleSttProvider.MaxErrorReasonLength + 1));
    }

    private const string ValidTranscript = """
        {
          "text": " Call me Ishmael. ",
          "language": "english",
          "duration": 1.8,
          "segments": [ { "start": 0.0, "end": 1.7, "text": " Call me Ishmael." } ],
          "words": [ { "word": "Call", "start": 0.1, "end": 0.5 } ]
        }
        """;

    private static HttpResponseMessage Json(string json) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(json, Encoding.UTF8, "application/json"),
    };

    private static EffectiveAiProviderConfig TestConfig() => new(
        Enabled: true,
        BaseUrl: "http://omenhub:20128",
        Model: Model,
        ApiKeyEnvironmentVariable: "NOSTOS_STT_TEST_TOKEN",
        ApiKey: Key,
        KeyFromServerEnv: false);

    private static OpenAiCompatibleSttProvider CreateProvider(
        StubHttpMessageHandler handler,
        RecordingLogger<OpenAiCompatibleSttProvider>? logger = null) =>
        new(
            new StubHttpClientFactory(handler, new Uri("http://omenhub:20128")),
            new SpeechOptions { Enabled = true, MaxUploadBytes = 26_214_400 },
            new StubAiProviderConfigResolver { Stt = TestConfig() },
            logger ?? new RecordingLogger<OpenAiCompatibleSttProvider>());

    private sealed class CapturedForm
    {
        public Dictionary<string, List<string>> Fields { get; } = new(StringComparer.Ordinal);

        public void Capture(HttpRequestMessage request)
        {
            if (request.Content is not MultipartFormDataContent form)
                return;

            foreach (var part in form)
            {
                var name = part.Headers.ContentDisposition?.Name?.Trim('"');
                if (name is null || part is StreamContent)
                    continue;

                if (!Fields.TryGetValue(name, out var values))
                    Fields[name] = values = [];
                values.Add(part.ReadAsStringAsync().GetAwaiter().GetResult());
            }
        }
    }
}
