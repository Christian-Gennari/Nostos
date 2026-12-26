using FluentAssertions;
using Nostos.Backend.Services.Ai;
using Xunit;

namespace Nostos.Backend.Tests.Services.Ai;

/// <summary>
/// The availability rule shared by Ask Nostos, voice transcription, alignment,
/// embeddings and read aloud: enabled, addressed and given a model; a key is
/// required only when the host says so or the wire protocol needs Bearer auth.
/// </summary>
public sealed class EffectiveAiProviderConfigTests
{
    [Fact]
    public void A_keyless_local_server_is_available_when_enabled_addressed_and_modelled()
    {
        var config = Config(apiKey: null, keyRequired: false);

        config.HasKey.Should().BeFalse();
        config.IsAvailable.Should().BeTrue();
    }

    [Theory]
    [InlineData(false, "http://ollama:11434/v1", "qwen3:8b")]
    [InlineData(true, "", "qwen3:8b")]
    [InlineData(true, "   ", "qwen3:8b")]
    [InlineData(true, "http://ollama:11434/v1", "")]
    [InlineData(true, "http://ollama:11434/v1", "   ")]
    public void An_unconfigured_surface_is_never_available(
        bool enabled,
        string baseUrl,
        string model)
    {
        Config(enabled, baseUrl, model, apiKey: null, keyRequired: false)
            .IsAvailable.Should().BeFalse();
    }

    [Fact]
    public void A_host_that_requires_a_key_keeps_the_key_gate()
    {
        Config(apiKey: null, keyRequired: true).IsAvailable.Should().BeFalse();
        Config(apiKey: "sk-key", keyRequired: true).IsAvailable.Should().BeTrue();
    }

    [Fact]
    public void A_keyless_local_server_is_available_with_its_key_present_too()
    {
        var config = Config(apiKey: "sk-key", keyRequired: false);

        config.HasKey.Should().BeTrue();
        config.IsAvailable.Should().BeTrue();
    }

    [Fact]
    public void Alignment_json_base64_requires_a_key_even_when_the_host_allows_keyless()
    {
        var config = Config(apiKey: null, keyRequired: false);
        var json = new EffectiveAlignmentSttConfig(
            config,
            AlignmentTranscriptionApiStyles.JsonBase64,
            UseVoiceTranscription: false);

        json.IsAvailable.Should().BeFalse();
    }

    [Fact]
    public void Alignment_multipart_allows_a_keyless_local_server()
    {
        var config = Config(apiKey: null, keyRequired: false);
        var multipart = new EffectiveAlignmentSttConfig(
            config,
            AlignmentTranscriptionApiStyles.OpenAiMultipart,
            UseVoiceTranscription: false);

        multipart.IsAvailable.Should().BeTrue();
    }

    [Fact]
    public void Alignment_requires_an_address_and_model_like_every_other_surface()
    {
        var config = Config(baseUrl: "", model: "", apiKey: "sk-key", keyRequired: false);
        var alignment = new EffectiveAlignmentSttConfig(
            config,
            AlignmentTranscriptionApiStyles.OpenAiMultipart,
            UseVoiceTranscription: true);

        alignment.IsAvailable.Should().BeFalse();
    }

    private static EffectiveAiProviderConfig Config(
        bool enabled = true,
        string baseUrl = "http://ollama:11434/v1",
        string model = "qwen3:8b",
        string? apiKey = null,
        bool keyRequired = false) =>
        new(
            enabled,
            baseUrl,
            model,
            "NOSTOS_TEST_TOKEN",
            apiKey,
            KeyFromServerEnv: apiKey is not null,
            KeyRequired: keyRequired);
}
