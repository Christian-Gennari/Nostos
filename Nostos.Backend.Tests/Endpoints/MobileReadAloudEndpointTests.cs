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
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Tests.Support;
using Nostos.Product.Services.Ai;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Coverage for the paired-phone read-aloud routes:
/// <c>GET /mobile/v1/read-aloud/status</c> (snake_case web status) and
/// <c>POST /mobile/v1/read-aloud/speech</c> (same rules and failures as the
/// web route, in the mobile error envelope, inside the token owner's scope).
/// </summary>
public sealed class MobileReadAloudEndpointTests
    : IClassFixture<MobileReadAloudEndpointTests.ReadAloudMobileHostFactory>, IAsyncLifetime
{
    private readonly ReadAloudMobileHostFactory _factory;

    public MobileReadAloudEndpointTests(ReadAloudMobileHostFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public async Task InitializeAsync()
    {
        _factory.Configure(new FakeReadAloudProvider());
        await _factory.ResetStateAsync();
        _factory.Runner.Clear();
        _factory.Runner.OwnerUnavailable = false;
    }

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Status_returns_snake_case_web_fields_for_the_books_language()
    {
        _factory.Configure(new FakeReadAloudProvider());
        var ownerKey = $"read-aloud-status-{Guid.NewGuid():N}";
        var mobile = AuthedClient(SeedMobileDevice("Read Aloud Status Phone", ownerKey));

        var response = await mobile.GetAsync("/mobile/v1/read-aloud/status?language=en-GB");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = document.RootElement;
        root.EnumerateObject().Select(p => p.Name).Should().Equal(
            "available", "managed", "default_voice", "voices", "max_characters", "reason");
        root.GetProperty("available").GetBoolean().Should().BeTrue();
        root.GetProperty("managed").GetBoolean().Should().BeFalse();
        root.GetProperty("default_voice").GetString().Should().Be("bf_emma");
        root.GetProperty("max_characters").GetInt32().Should().Be(1200);
        root.GetProperty("reason").ValueKind.Should().Be(JsonValueKind.Null);

        var voices = root.GetProperty("voices").EnumerateArray().ToList();
        voices.Should().NotBeEmpty();
        voices.Should().OnlyContain(voice => voice.GetProperty("language").GetString() == "en-GB");
        voices[0].EnumerateObject().Select(p => p.Name).Should().Equal("id", "name", "language");
        voices[0].GetProperty("id").GetString().Should().NotBeNullOrWhiteSpace();
        voices[0].GetProperty("name").GetString().Should().NotBeNullOrWhiteSpace();

        // A language no voice reads is unavailable for that language.
        var unsupported = await mobile.GetFromJsonAsync<JsonElement>(
            "/mobile/v1/read-aloud/status?language=sv");
        unsupported.GetProperty("available").GetBoolean().Should().BeFalse();
        unsupported.GetProperty("default_voice").ValueKind.Should().Be(JsonValueKind.Null);
        unsupported.GetProperty("voices").GetArrayLength().Should().Be(0);
        unsupported.GetProperty("reason").GetString().Should().Be(ReadAloudErrorCodes.UnsupportedLanguage);

        // No language: every voice is listed, none is chosen.
        var unknown = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/read-aloud/status");
        unknown.GetProperty("available").GetBoolean().Should().BeTrue();
        unknown.GetProperty("default_voice").ValueKind.Should().Be(JsonValueKind.Null);
        unknown.GetProperty("voices").GetArrayLength().Should().Be(KokoroVoices.All.Count);
        unknown.GetProperty("reason").GetString().Should().Be(ReadAloudErrorCodes.LanguageUnknown);

        // The status route reports why the natural voice cannot be used.
        _factory.Configure(new FakeReadAloudProvider(), entitled: false);
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/read-aloud/status?language=en"))
            .GetProperty("reason").GetString().Should().Be(ReadAloudErrorCodes.AccessDenied);

        _factory.Configure(new FakeReadAloudProvider { Enabled = false });
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/read-aloud/status?language=en"))
            .GetProperty("reason").GetString().Should().Be(ReadAloudErrorCodes.Disabled);

        _factory.Configure(new FakeReadAloudProvider { Configured = false });
        (await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/read-aloud/status?language=en"))
            .GetProperty("reason").GetString().Should().Be(ReadAloudErrorCodes.NotConfigured);

        _factory.Runner.OwnerKeys.Should().NotBeEmpty();
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerKey);
    }

    [Fact]
    public async Task Status_is_unavailable_with_disabled_reason_on_a_host_without_a_provider()
    {
        var ownerKey = $"read-aloud-noprovider-{Guid.NewGuid():N}";
        var token = SeedMobileDevice("Read Aloud No Provider Phone", ownerKey);

        await using var host = _factory.WithWebHostBuilder(builder =>
            builder.ConfigureServices(services => services.RemoveAll<IReadAloudProvider>()));
        using var mobile = host.CreateClient();
        mobile.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

        var status = await mobile.GetFromJsonAsync<JsonElement>("/mobile/v1/read-aloud/status?language=en");
        status.GetProperty("available").GetBoolean().Should().BeFalse();
        status.GetProperty("managed").GetBoolean().Should().BeFalse();
        status.GetProperty("reason").GetString().Should().Be(ReadAloudErrorCodes.Disabled);

        var speech = await mobile.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new
        {
            text = "Hello.",
            language = "en",
        });
        speech.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var error = await speech.Content.ReadFromJsonAsync<JsonElement>();
        error.GetProperty("code").GetString().Should().Be(ReadAloudErrorCodes.Disabled);
        error.GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Speech_returns_the_web_audio_bytes_content_type_and_settles_usage()
    {
        var provider = new FakeReadAloudProvider();
        var usage = new RecordingUsage();
        _factory.Configure(provider, usage: usage);
        var ownerKey = $"read-aloud-speech-{Guid.NewGuid():N}";
        var mobile = AuthedClient(SeedMobileDevice("Read Aloud Speech Phone", ownerKey));

        const string text = "It is a truth universally acknowledged.";
        var response = await mobile.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new
        {
            text = $"  {text}  ",
            language = "en-GB",
        });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.MediaType.Should().Be("audio/mpeg");
        (await response.Content.ReadAsByteArrayAsync()).Should().Equal(provider.Audio);
        provider.Requests.Should().ContainSingle()
            .Which.Should().Be(new ReadAloudSpeechRequest(text, "bf_emma"));
        usage.Reserved.Should().Equal(text.Length);
        usage.Settled.Should().ContainSingle()
            .Which.Should().Be(new SpeechSynthesisUsage(1, text.Length, "Completed"));
        _factory.Runner.OwnerKeys.Should().ContainSingle().Which.Should().Be(ownerKey);

        // A named voice this host offers is used; an unknown one falls back to language.
        _factory.Runner.Clear();
        await mobile.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new
        {
            text = "Mr. Bennet made no answer.",
            language = "en",
            voice = "bm_george",
        });
        provider.Requests.Last().Voice.Should().Be("bm_george");
        await mobile.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new
        {
            text = "Mr. Bennet made no answer.",
            language = "it",
            voice = "../../etc/passwd",
        });
        provider.Requests.Last().Voice.Should().Be("if_sara");
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerKey);
    }

    [Fact]
    public async Task Speech_maps_every_failure_to_error_and_code_with_the_web_status()
    {
        var mobile = AuthedClient(SeedMobileDevice(
            "Read Aloud Failure Phone",
            $"read-aloud-failures-{Guid.NewGuid():N}"));

        _factory.Configure(new FakeReadAloudProvider());
        var empty = await PostSpeechAsync(mobile, "   ", "en");
        await AssertFailureAsync(empty, HttpStatusCode.BadRequest, ReadAloudErrorCodes.InvalidRequest);

        _factory.Configure(new FakeReadAloudProvider { MaxCharacters = 10 });
        var tooLong = await PostSpeechAsync(mobile, new string('a', 11), "en");
        await AssertFailureAsync(tooLong, HttpStatusCode.RequestEntityTooLarge, ReadAloudErrorCodes.TooLong);

        _factory.Configure(new FakeReadAloudProvider());
        var unsupported = await PostSpeechAsync(mobile, "Det var en afton i början av maj.", "sv");
        await AssertFailureAsync(
            unsupported,
            HttpStatusCode.UnprocessableEntity,
            ReadAloudErrorCodes.UnsupportedLanguage);

        _factory.Configure(new FakeReadAloudProvider { Enabled = false });
        await AssertFailureAsync(
            await PostSpeechAsync(mobile, "Hello.", "en"),
            HttpStatusCode.ServiceUnavailable,
            ReadAloudErrorCodes.Disabled);

        _factory.Configure(new FakeReadAloudProvider { Configured = false });
        await AssertFailureAsync(
            await PostSpeechAsync(mobile, "Hello.", "en"),
            HttpStatusCode.ServiceUnavailable,
            ReadAloudErrorCodes.NotConfigured);

        _factory.Configure(new FakeReadAloudProvider(), entitled: false);
        await AssertFailureAsync(
            await PostSpeechAsync(mobile, "Hello.", "en"),
            HttpStatusCode.Forbidden,
            ReadAloudErrorCodes.AccessDenied);

        _factory.Configure(new FakeReadAloudProvider
        {
            Failure = new ReadAloudException(ReadAloudErrorCodes.RateLimited, "slow down"),
        });
        await AssertFailureAsync(
            await PostSpeechAsync(mobile, "Hello.", "en"),
            HttpStatusCode.TooManyRequests,
            ReadAloudErrorCodes.RateLimited);
    }

    [Fact]
    public async Task Read_aloud_routes_require_a_mobile_token()
    {
        var anonymousStatus = await Client.GetAsync("/mobile/v1/read-aloud/status?language=en");
        anonymousStatus.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        var anonymousSpeech = await Client.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new { text = "Hi" });
        anonymousSpeech.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        var ruelle = AuthedClient(await PairRuelleDeviceAsync("Read Aloud Scope Kobo"));
        var forbidden = await ruelle.GetAsync("/mobile/v1/read-aloud/status?language=en");
        forbidden.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        forbidden.Headers.CacheControl?.NoStore.Should().BeTrue();
        (await forbidden.Content.ReadFromJsonAsync<JsonElement>())
            .GetProperty("error").GetString().Should().Be("forbidden");

        var forbiddenSpeech = await ruelle.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new { text = "Hi" });
        forbiddenSpeech.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    // ------------------------------------------------------------------
    // Helpers and host
    // ------------------------------------------------------------------

    private static Task<HttpResponseMessage> PostSpeechAsync(HttpClient client, string text, string language) =>
        client.PostAsJsonAsync("/mobile/v1/read-aloud/speech", new { text, language });

    private static async Task AssertFailureAsync(
        HttpResponseMessage response,
        HttpStatusCode status,
        string code)
    {
        response.StatusCode.Should().Be(status);
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = document.RootElement;
        root.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("error", "code");
        root.GetProperty("error").GetString().Should().NotBeNullOrWhiteSpace();
        root.GetProperty("code").GetString().Should().Be(code);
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

    public sealed class ReadAloudMobileHostFactory : LibraryEndpointFactory
    {
        private FakeReadAloudProvider _provider = new();
        private IAiUsageAccountingService _usage = NoOpAiUsageAccountingService.Instance;
        private bool _entitled = true;

        public RecordingMobileOwnerScopeRunner Runner =>
            (RecordingMobileOwnerScopeRunner)Services.GetRequiredService<IMobileOwnerScopeRunner>();

        public void Configure(
            FakeReadAloudProvider provider,
            IAiUsageAccountingService? usage = null,
            bool entitled = true)
        {
            _provider = provider;
            _usage = usage ?? NoOpAiUsageAccountingService.Instance;
            _entitled = entitled;
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IReadAloudProvider>();
                services.AddSingleton<IReadAloudProvider>(new DelegatingReadAloudProvider(this));

                services.RemoveAll<IAiUsageAccountingService>();
                services.AddSingleton<IAiUsageAccountingService>(new DelegatingUsageAccounting(this));

                services.RemoveAll<IAiAccessPolicy>();
                services.AddSingleton<IAiAccessPolicy>(new DelegatingAccessPolicy(this));

                services.RemoveAll<IMobileOwnerScopeRunner>();
                services.AddSingleton<IMobileOwnerScopeRunner>(sp =>
                    new RecordingMobileOwnerScopeRunner(
                        new DefaultMobileOwnerScopeRunner(
                            sp.GetRequiredService<IServiceScopeFactory>())));
            });
        }

        private sealed class DelegatingReadAloudProvider(ReadAloudMobileHostFactory owner) : IReadAloudProvider
        {
            public IReadOnlyList<ReadAloudVoice> Voices => owner._provider.Voices;

            public Task<ReadAloudAvailability> GetAvailabilityAsync(CancellationToken ct = default) =>
                owner._provider.GetAvailabilityAsync(ct);

            public Task<ReadAloudAudio> SynthesizeAsync(
                ReadAloudSpeechRequest request,
                CancellationToken ct = default) =>
                owner._provider.SynthesizeAsync(request, ct);
        }

        private sealed class DelegatingUsageAccounting(ReadAloudMobileHostFactory owner)
            : IAiUsageAccountingService
        {
            public Task<AiUsageLease?> BeginLlmTurnAsync(CancellationToken cancellationToken = default) =>
                owner._usage.BeginLlmTurnAsync(cancellationToken);

            public Task CompleteLlmTurnAsync(
                AiUsageLease? lease,
                LlmProviderUsage usage,
                CancellationToken cancellationToken = default) =>
                owner._usage.CompleteLlmTurnAsync(lease, usage, cancellationToken);

            public Task<AiUsageLease?> BeginSttAsync(CancellationToken cancellationToken = default) =>
                owner._usage.BeginSttAsync(cancellationToken);

            public Task CompleteSttAsync(
                AiUsageLease? lease,
                TranscriptionUsage usage,
                CancellationToken cancellationToken = default) =>
                owner._usage.CompleteSttAsync(lease, usage, cancellationToken);

            public Task<AiUsageLease?> BeginTtsAsync(
                int characters,
                CancellationToken cancellationToken = default) =>
                owner._usage.BeginTtsAsync(characters, cancellationToken);

            public Task CompleteTtsAsync(
                AiUsageLease? lease,
                SpeechSynthesisUsage usage,
                CancellationToken cancellationToken = default) =>
                owner._usage.CompleteTtsAsync(lease, usage, cancellationToken);
        }

        private sealed class DelegatingAccessPolicy(ReadAloudMobileHostFactory owner) : IAiAccessPolicy
        {
            public Task<bool> IsAllowedAsync(CancellationToken ct = default) =>
                Task.FromResult(owner._entitled);
        }
    }

    public sealed class FakeReadAloudProvider : IReadAloudProvider
    {
        public bool Enabled { get; set; } = true;
        public bool Configured { get; set; } = true;
        public int MaxCharacters { get; set; } = 1200;
        public Exception? Failure { get; set; }
        public byte[] Audio { get; } = [0x49, 0x44, 0x33, 0x04, 0x00];
        public List<ReadAloudSpeechRequest> Requests { get; } = [];

        public IReadOnlyList<ReadAloudVoice> Voices => KokoroVoices.All;

        public Task<ReadAloudAvailability> GetAvailabilityAsync(CancellationToken ct = default) =>
            Task.FromResult(new ReadAloudAvailability(Enabled, Configured, Managed: false, MaxCharacters));

        public Task<ReadAloudAudio> SynthesizeAsync(
            ReadAloudSpeechRequest request,
            CancellationToken ct = default)
        {
            Requests.Add(request);
            return Failure is null
                ? Task.FromResult(new ReadAloudAudio(Audio, "audio/mpeg"))
                : Task.FromException<ReadAloudAudio>(Failure);
        }
    }

    private sealed class RecordingUsage : IAiUsageAccountingService
    {
        public List<int> Reserved { get; } = [];
        public List<SpeechSynthesisUsage> Settled { get; } = [];

        public Task<AiUsageLease?> BeginTtsAsync(int characters, CancellationToken cancellationToken = default)
        {
            Reserved.Add(characters);
            return Task.FromResult<AiUsageLease?>(new AiUsageLease(Guid.NewGuid(), AiUsageKind.Tts));
        }

        public Task CompleteTtsAsync(
            AiUsageLease? lease,
            SpeechSynthesisUsage usage,
            CancellationToken cancellationToken = default)
        {
            Settled.Add(usage);
            return Task.CompletedTask;
        }

        public Task<AiUsageLease?> BeginLlmTurnAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<AiUsageLease?>(null);

        public Task CompleteLlmTurnAsync(
            AiUsageLease? lease,
            LlmProviderUsage usage,
            CancellationToken cancellationToken = default) => Task.CompletedTask;

        public Task<AiUsageLease?> BeginSttAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<AiUsageLease?>(null);

        public Task CompleteSttAsync(
            AiUsageLease? lease,
            TranscriptionUsage usage,
            CancellationToken cancellationToken = default) => Task.CompletedTask;
    }
}
