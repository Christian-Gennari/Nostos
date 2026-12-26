using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Tests.Services.Ai;
using Nostos.Backend.Tests.Support;
using Nostos.Product.Services.Ai;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for Ask Nostos voice on the paired-phone protocol:
/// <c>POST /mobile/v1/assistant/transcribe</c> sharing the web transcription
/// rules inside the owner scope, and the additive <c>voiceAvailable</c> field
/// on <c>GET /mobile/v1/assistant/status</c>.
/// </summary>
public sealed class MobileAssistantVoiceEndpointTests
    : IClassFixture<MobileAssistantVoiceEndpointTests.MobileVoiceHostFactory>, IAsyncLifetime
{
    private readonly MobileVoiceHostFactory _factory;

    public MobileAssistantVoiceEndpointTests(MobileVoiceHostFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public async Task InitializeAsync()
    {
        _factory.Configure(new FakeSttProvider());
        await _factory.ResetStateAsync();
        _factory.Runner.Clear();
        _factory.Runner.OwnerUnavailable = false;
    }

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Status_reports_voice_available_only_when_stt_is_usable_and_allowed()
    {
        var provider = new FakeSttProvider();
        _factory.Configure(provider, enabled: true, configured: true, entitled: true);
        var mobile = AuthedClient(SeedMobileDevice("Voice Status Phone", "voice-status-owner"));

        var status = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/assistant/status");
        status.GetProperty("available").GetBoolean().Should().BeFalse(
            "the stub LLM has no key, so only voice availability is under test");
        status.GetProperty("voiceAvailable").GetBoolean().Should().BeTrue();

        // The shared status body gains the same additive field on the web route.
        var webStatus = await Client.GetFromJsonAsync<JsonElement>("/api/assistant/status");
        webStatus.GetProperty("voiceAvailable").GetBoolean().Should().BeTrue();

        _factory.Configure(provider, keyless: true);
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/assistant/status"))
            .GetProperty("voiceAvailable").GetBoolean().Should().BeTrue(
                "a keyless local server is available");

        _factory.Configure(provider, configured: false);
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/assistant/status"))
            .GetProperty("voiceAvailable").GetBoolean().Should().BeFalse(
                "an unconfigured surface is unavailable");

        _factory.Configure(provider, enabled: false);
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/assistant/status"))
            .GetProperty("voiceAvailable").GetBoolean().Should().BeFalse("a disabled surface is unavailable");

        _factory.Configure(provider, entitled: false);
        var denied = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/assistant/status");
        denied.GetProperty("available").GetBoolean().Should().BeFalse();
        denied.GetProperty("voiceAvailable").GetBoolean().Should().BeFalse(
            "a denied request may not use transcription either");
    }

    [Fact]
    public async Task Transcribe_returns_the_web_answer_in_the_token_owners_scope()
    {
        var provider = new FakeSttProvider
        {
            Result = new SttResult("voice note text", "en", 2.5),
        };
        _factory.Configure(provider);
        var ownerKey = $"voice-owner-{Guid.NewGuid():N}";
        var authed = AuthedClient(SeedMobileDevice("Voice Transcribe Phone", ownerKey));

        var response = await PostAudioAsync(authed, Audio(256), language: "en");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(
            "text", "language", "durationSeconds");
        body.GetProperty("text").GetString().Should().Be("voice note text");
        body.GetProperty("language").GetString().Should().Be("en");
        body.GetProperty("durationSeconds").GetDouble().Should().Be(2.5);
        provider.CallCount.Should().Be(1);
        provider.LastFileName.Should().Be("clip.webm");
        provider.LastContentType.Should().Be("audio/webm");
        provider.LastLanguageHint.Should().Be("en");
        provider.LastByteCount.Should().Be(256);
        _factory.Runner.OwnerKeys.Should().ContainSingle().Which.Should().Be(ownerKey);

        // A second owner uses its own owner key.
        _factory.Runner.Clear();
        var secondOwner = $"voice-owner-{Guid.NewGuid():N}";
        var second = AuthedClient(SeedMobileDevice("Voice Second Phone", secondOwner));
        (await PostAudioAsync(second, Audio(64))).StatusCode.Should().Be(HttpStatusCode.OK);
        _factory.Runner.OwnerKeys.Should().ContainSingle().Which.Should().Be(secondOwner);
    }

    [Fact]
    public async Task Transcribe_maps_failures_to_the_mobile_error_envelope_and_checks_scope()
    {
        var provider = new FakeSttProvider();
        _factory.Configure(provider);
        var authed = AuthedClient(SeedMobileDevice("Voice Errors Phone", $"voice-errors-{Guid.NewGuid():N}"));

        using (var form = new MultipartFormDataContent())
        {
            form.Add(new StringContent("en"), "language");
            var missingFile = await authed.PostAsync("/mobile/v1/assistant/transcribe", form);
            missingFile.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            var missingBody = await missingFile.Content.ReadFromJsonAsync<JsonElement>();
            missingBody.GetProperty("error").GetString().Should().Contain("file");
            missingBody.TryGetProperty("title", out _).Should().BeFalse("phone errors use the mobile envelope");
        }
        provider.CallCount.Should().Be(0);

        _factory.Configure(provider, enabled: false);
        var disabled = await PostAudioAsync(authed, Audio(64));
        disabled.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await disabled.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Contain("disabled");

        _factory.Configure(provider, configured: false);
        var unconfigured = await PostAudioAsync(authed, Audio(64));
        unconfigured.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await unconfigured.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();

        _factory.Configure(provider, entitled: false);
        var denied = await PostAudioAsync(authed, Audio(64));
        denied.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await denied.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        provider.CallCount.Should().Be(0);

        // Authentication and token scope apply to the phone route.
        var anonymous = await PostAudioAsync(Client, Audio(64));
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await anonymous.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("missing or invalid token");

        _factory.Configure(provider);
        var ruelle = AuthedClient(await PairRuelleDeviceAsync("Voice Scope Kobo"));
        var forbidden = await PostAudioAsync(ruelle, Audio(64));
        forbidden.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        forbidden.Headers.CacheControl?.NoStore.Should().BeTrue();
        (await forbidden.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("forbidden");
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static byte[] Audio(int length)
    {
        var bytes = new byte[length];
        for (var i = 0; i < length; i++)
        {
            bytes[i] = (byte)(i % 251);
        }
        return bytes;
    }

    private static async Task<HttpResponseMessage> PostAudioAsync(
        HttpClient client,
        byte[] audio,
        string? language = null)
    {
        using var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(audio);
        file.Headers.ContentType = new MediaTypeHeaderValue("audio/webm");
        form.Add(file, "file", "clip.webm");
        if (language is not null)
            form.Add(new StringContent(language), "language");
        return await client.PostAsync("/mobile/v1/assistant/transcribe", form);
    }

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private string SeedMobileDevice(string name, string ownerKey)
    {
        var token = CarrelTokens.Create();
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        db.CarrelDevices.Add(new CarrelDeviceModel
        {
            Id = Guid.NewGuid(),
            OwnerKey = ownerKey,
            Name = name,
            PublicKey = $"mobile:{Guid.NewGuid():N}{Guid.NewGuid():N}",
            TokenHash = CarrelTokens.Hash(token),
            CreatedAtUtc = DateTime.UtcNow,
        });
        db.SaveChanges();
        return token;
    }

    private async Task<string> PairRuelleDeviceAsync(string name)
    {
        var startResp = await Client.PostAsJsonAsync("/ruelle/v1/pair/start", new
        {
            device_name = name,
            device_pubkey = $"ed25519:{Guid.NewGuid():N}",
        });
        startResp.StatusCode.Should().Be(HttpStatusCode.OK);
        var started = await startResp.Content.ReadFromJsonAsync<JsonElement>();
        var pairId = started.GetProperty("pair_id").GetString()!;
        var code = started.GetProperty("code").GetString()!;

        var approve = await Client.PostAsync($"/api/carrel/pairing/{code}/approve", null);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);

        var poll = await Client.GetFromJsonAsync<JsonElement>($"/ruelle/v1/pair/{pairId}");
        poll.GetProperty("status").GetString().Should().Be("approved");
        return poll.GetProperty("token").GetString()!;
    }

    public sealed class MobileVoiceHostFactory : LibraryEndpointFactory
    {
        private readonly StubAiProviderConfigResolver _resolver = new();
        private FakeSttProvider _provider = new();
        private bool _entitled = true;

        public RecordingMobileOwnerScopeRunner Runner =>
            (RecordingMobileOwnerScopeRunner)Services.GetRequiredService<IMobileOwnerScopeRunner>();

        public void Configure(
            FakeSttProvider provider,
            bool enabled = true,
            bool configured = true,
            bool keyless = false,
            bool entitled = true)
        {
            _provider = provider;
            _entitled = entitled;
            _resolver.Stt = new EffectiveAiProviderConfig(
                Enabled: enabled,
                BaseUrl: configured ? "http://stt.invalid" : string.Empty,
                Model: configured ? "groq/whisper-large-v3-turbo" : string.Empty,
                ApiKeyEnvironmentVariable: "NOSTOS_STT_MOBILE_TEST_TOKEN",
                ApiKey: configured && !keyless ? "sentinel-stt-key-value" : null,
                KeyFromServerEnv: configured && !keyless,
                KeyRequired: false);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);

            builder.UseSetting("Speech:Enabled", "true");
            builder.UseSetting("Speech:BaseUrl", "http://stt.invalid");
            builder.UseSetting("Speech:Model", "groq/whisper-large-v3-turbo");
            builder.UseSetting("Speech:ApiKeyEnvironmentVariable", "NOSTOS_STT_MOBILE_TEST_TOKEN");
            builder.UseSetting("Speech:MaxUploadBytes", "26214400");
            builder.UseSetting("Speech:MaxDurationSeconds", 300.ToString(CultureInfo.InvariantCulture));

            builder.ConfigureServices(services =>
            {
                services.RemoveAll<ISTtProvider>();
                services.AddSingleton<ISTtProvider>(new DelegatingSttProvider(this));

                services.RemoveAll<IAiProviderConfigResolver>();
                services.AddSingleton<IAiProviderConfigResolver>(_resolver);

                services.RemoveAll<IAiAccessPolicy>();
                services.AddSingleton<IAiAccessPolicy>(new DelegatingAccessPolicy(this));

                services.RemoveAll<IMobileOwnerScopeRunner>();
                services.AddSingleton<IMobileOwnerScopeRunner>(sp =>
                    new RecordingMobileOwnerScopeRunner(
                        new DefaultMobileOwnerScopeRunner(
                            sp.GetRequiredService<IServiceScopeFactory>())));
            });
        }

        private sealed class DelegatingSttProvider(MobileVoiceHostFactory owner) : ISTtProvider
        {
            public Task<SttResult> TranscribeAsync(
                Stream audio,
                string fileName,
                string? contentType,
                string? languageHint = null,
                CancellationToken cancellationToken = default) =>
                owner._provider.TranscribeAsync(audio, fileName, contentType, languageHint, cancellationToken);
        }

        private sealed class DelegatingAccessPolicy(MobileVoiceHostFactory owner) : IAiAccessPolicy
        {
            public Task<bool> IsAllowedAsync(CancellationToken ct = default) =>
                Task.FromResult(owner._entitled);
        }
    }
}
