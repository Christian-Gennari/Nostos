using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Configuration;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Endpoints;
using Nostos.Backend.Integrations.Assistant;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Carrel;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Tests.Services.Ai;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Full-host coverage for Ask Nostos on the paired-phone protocol
/// (<c>/mobile/v1/assistant/*</c>): capability advertisement, device-token
/// authentication and scope, the shared turn/stream/changeset behaviour, and
/// that every route runs inside <see cref="IMobileOwnerScopeRunner"/> with the
/// device token's owner key.
/// </summary>
public sealed class MobileAssistantEndpointTests
    : IClassFixture<MobileAssistantEndpointTests.MobileAssistantHostFactory>, IAsyncLifetime
{
    private const string TokenVariable = "NOSTOS_MOBILE_ASSISTANT_ENDPOINT_TEST_TOKEN";
    private const string TokenValue = "sentinel-mobile-assistant-key-value";

    private readonly MobileAssistantHostFactory _factory;

    public MobileAssistantEndpointTests(MobileAssistantHostFactory factory) => _factory = factory;

    private HttpClient Client => _factory.CreateClient();

    public Task InitializeAsync()
    {
        Environment.SetEnvironmentVariable(TokenVariable, TokenValue);
        _factory.Configure(new FakeLlmProvider());
        _factory.ResetRecordedOwners();
        _factory.Runner.OwnerUnavailable = false;
        return _factory.ResetStateAsync();
    }

    public Task DisposeAsync()
    {
        Environment.SetEnvironmentVariable(TokenVariable, null);
        return Task.CompletedTask;
    }

    [Fact]
    public async Task Capabilities_advertise_the_assistant_feature()
    {
        var response = await Client.GetAsync("/mobile/v1/capabilities");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("features").EnumerateArray().Select(f => f.GetString())
            .Should().Contain("assistant");
    }

    [Fact]
    public async Task Unauthenticated_requests_are_401_and_ruelle_tokens_are_forbidden()
    {
        var anonymous = Client;
        foreach (var (label, request) in AssistantRequests())
        {
            using var response = await request(anonymous);
            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized, label);
            response.Headers.WwwAuthenticate.ToString().Should().Contain("Bearer", label);
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            body.GetProperty("error").GetString().Should().Be("missing or invalid token", label);
        }

        var ruelle = AuthedClient(await PairRuelleDeviceAsync("Assistant Scope Kobo"));
        foreach (var (label, request) in AssistantRequests())
        {
            using var response = await request(ruelle);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, label);
            response.Headers.CacheControl?.NoStore.Should().BeTrue(label);
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            body.GetProperty("error").GetString().Should().Be("forbidden", label);
        }

        _factory.Runner.OwnerKeys.Should().BeEmpty(
            "refused requests must not reach the owner scope");
    }

    [Fact]
    public async Task Mobile_token_reaches_every_assistant_route_inside_the_owner_scope()
    {
        var provider = new FakeLlmProvider()
            .Returns("Hello from mobile.")
            .Returns("Hello from the mobile stream.");
        _factory.Configure(provider);

        var ownerKey = $"tenant-{Guid.NewGuid():N}";
        var authed = AuthedClient(SeedMobileDevice("Assistant Phone", ownerKey));

        var status = await authed.GetFromJsonAsync<JsonElement>("/mobile/v1/assistant/status");
        status.GetProperty("available").GetBoolean().Should().BeTrue();

        var turnResponse = await authed.PostAsJsonAsync(
            "/mobile/v1/assistant/turn",
            new AssistantTurnRequest("mobile-client", "mobile-key", "Hello?", Context()));
        turnResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var turn = await turnResponse.Content.ReadFromJsonAsync<AssistantTurnResponse>();
        turn!.Reply.Should().Be("Hello from mobile.");

        var streamResponse = await authed.PostAsJsonAsync(
            "/mobile/v1/assistant/turn/stream",
            new AssistantTurnRequest(
                "mobile-conversation",
                "mobile-turn",
                "Hello?",
                Context(),
                ConversationId: "mobile-conversation",
                TurnId: "mobile-turn"));
        streamResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        streamResponse.Content.Headers.ContentType!.MediaType.Should().Be("application/x-ndjson");
        var events = ReadTurnEvents(await streamResponse.Content.ReadAsStringAsync());
        events.Select(e => e.Kind).Should().Equal(
            AssistantTurnEventKinds.Started,
            AssistantTurnEventKinds.Completed);
        events[^1].Response!.Reply.Should().Be("Hello from the mobile stream.");

        var cancelResponse = await authed.PostAsJsonAsync(
            "/mobile/v1/assistant/turn/cancel",
            new AssistantTurnCancelRequest("mobile-conversation", "mobile-turn"));
        cancelResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        var cancel = await cancelResponse.Content.ReadFromJsonAsync<AssistantTurnCancelResponse>();
        cancel!.Accepted.Should().BeFalse();
        cancel.State.Should().Be("not_active");

        var changesetActions = new (string Path, object Body)[]
        {
            ("preview", new AssistantChangesetPreviewRequest("some-token", null)),
            ("apply", new AssistantChangesetApplyRequest("some-token", null, null)),
            ("discard", new AssistantChangesetTokenRequest("some-token")),
            ("undo", new AssistantChangesetTokenRequest("some-token")),
        };
        foreach (var (action, body) in changesetActions)
        {
            var response = await authed.PostAsJsonAsync(
                $"/mobile/v1/assistant/changesets/does-not-exist/{action}",
                body);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, action);
            var changeset = await response.Content.ReadFromJsonAsync<AssistantChangesetActionResponse>();
            changeset!.ErrorCode.Should().Be(AssistantErrorCodes.ChangesetNotFound, action);
            changeset.Success.Should().BeFalse(action);
        }

        _factory.Runner.OwnerKeys.Should().HaveCount(8);
        _factory.Runner.OwnerKeys.Should().OnlyContain(key => key == ownerKey);
    }

    [Fact]
    public async Task Changeset_actions_stay_available_without_an_ai_provider()
    {
        _factory.Configure(provider: null, enabled: false);
        var authed = AuthedClient(SeedMobileDevice("No AI Phone", "selfhosted"));

        var response = await authed.PostAsJsonAsync(
            "/mobile/v1/assistant/changesets/does-not-exist/undo",
            new AssistantChangesetTokenRequest("some-token"));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound,
            "the route answers with the changeset's state, not an AI availability error");
    }

    [Fact]
    public async Task An_unavailable_owner_is_answered_as_401_by_the_mobile_filter()
    {
        var authed = AuthedClient(SeedMobileDevice("Unavailable Owner Phone", "selfhosted"));
        _factory.Runner.OwnerUnavailable = true;

        try
        {
            var response = await authed.GetAsync("/mobile/v1/assistant/status");

            response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            response.Headers.WwwAuthenticate.ToString().Should().Contain("Bearer");
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
            var body = await response.Content.ReadFromJsonAsync<JsonElement>();
            body.GetProperty("error").GetString().Should().Be("missing or invalid token");
        }
        finally
        {
            _factory.Runner.OwnerUnavailable = false;
        }
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static IEnumerable<(string Label, Func<HttpClient, Task<HttpResponseMessage>> Send)>
        AssistantRequests()
    {
        yield return ("status", c => c.GetAsync("/mobile/v1/assistant/status"));
        yield return ("turn", c => c.PostAsJsonAsync(
            "/mobile/v1/assistant/turn",
            new AssistantTurnRequest("c", "k", "Hello?", Context())));
        yield return ("stream", c => c.PostAsJsonAsync(
            "/mobile/v1/assistant/turn/stream",
            new AssistantTurnRequest("c", "k", "Hello?", Context())));
        yield return ("cancel", c => c.PostAsJsonAsync(
            "/mobile/v1/assistant/turn/cancel",
            new AssistantTurnCancelRequest("c", "t")));
        yield return ("preview", c => c.PostAsJsonAsync(
            "/mobile/v1/assistant/changesets/missing/preview",
            new AssistantChangesetPreviewRequest("token", null)));
        yield return ("apply", c => c.PostAsJsonAsync(
            "/mobile/v1/assistant/changesets/missing/apply",
            new AssistantChangesetApplyRequest("token", null, null)));
        yield return ("discard", c => c.PostAsJsonAsync(
            "/mobile/v1/assistant/changesets/missing/discard",
            new AssistantChangesetTokenRequest("token")));
        yield return ("undo", c => c.PostAsJsonAsync(
            "/mobile/v1/assistant/changesets/missing/undo",
            new AssistantChangesetTokenRequest("token")));
    }

    private static AssistantContextDto Context() =>
        new("second-brain", "/second-brain", null, null, null, null, null);

    private static List<AssistantTurnEventDto> ReadTurnEvents(string body) =>
        body.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(line => JsonSerializer.Deserialize<AssistantTurnEventDto>(
                line,
                new JsonSerializerOptions(JsonSerializerDefaults.Web))!)
            .ToList();

    private HttpClient AuthedClient(string token)
    {
        var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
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

    public sealed class RecordingMobileOwnerScopeRunner(IMobileOwnerScopeRunner inner)
        : IMobileOwnerScopeRunner
    {
        private readonly ConcurrentQueue<string> _ownerKeys = new();

        public bool OwnerUnavailable { get; set; }

        public IReadOnlyList<string> OwnerKeys => _ownerKeys.ToArray();

        public void Clear()
        {
            while (_ownerKeys.TryDequeue(out _))
            {
            }
        }

        public Task<T> RunAsync<T>(
            string ownerKey,
            Func<IServiceProvider, CancellationToken, Task<T>> action,
            CancellationToken ct)
        {
            Record(ownerKey);
            return inner.RunAsync(ownerKey, action, ct);
        }

        public Task RunAsync(
            string ownerKey,
            Func<IServiceProvider, CancellationToken, Task> action,
            CancellationToken ct)
        {
            Record(ownerKey);
            return inner.RunAsync(ownerKey, action, ct);
        }

        private void Record(string ownerKey)
        {
            if (OwnerUnavailable)
                throw new CarrelOwnerUnavailableException();
            _ownerKeys.Enqueue(ownerKey);
        }
    }

    public sealed class MobileAssistantHostFactory : LibraryEndpointFactory
    {
        private ILlmProvider? _provider;

        public RecordingMobileOwnerScopeRunner Runner { get; private set; } = null!;

        public void Configure(ILlmProvider? provider, bool enabled = true)
        {
            _provider = provider;
            Services.GetRequiredService<AssistantOptions>().Enabled = enabled;
        }

        public void ResetRecordedOwners()
        {
            _ = Services.GetRequiredService<IMobileOwnerScopeRunner>();
            Runner.Clear();
        }

        protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);

            builder.UseSetting("Assistant:Enabled", "true");
            builder.UseSetting("Assistant:BaseUrl", "http://assistant.invalid/v1");
            builder.UseSetting("Assistant:Model", "test-llm-model");
            builder.UseSetting("Assistant:ApiKeyEnvironmentVariable", TokenVariable);
            builder.UseSetting("Assistant:MaxToolIterations", "6");

            builder.ConfigureServices(services =>
            {
                services.AddSingleton<OpenAiCompatibleLlmProvider>();
                services.RemoveAll<ILlmProvider>();
                services.AddSingleton<ILlmProvider>(sp =>
                    new DelegatingLlmProvider(
                        this,
                        sp.GetRequiredService<OpenAiCompatibleLlmProvider>()));

                services.RemoveAll<IMobileOwnerScopeRunner>();
                services.AddSingleton<IMobileOwnerScopeRunner>(sp =>
                {
                    Runner = new RecordingMobileOwnerScopeRunner(
                        new DefaultMobileOwnerScopeRunner(
                            sp.GetRequiredService<IServiceScopeFactory>()));
                    return Runner;
                });
            });
        }

        private sealed class DelegatingLlmProvider(
            MobileAssistantHostFactory owner,
            OpenAiCompatibleLlmProvider realProvider) : ILlmProvider
        {
            public Task<LlmCompletion> CompleteAsync(
                LlmCompletionRequest request,
                CancellationToken ct = default) =>
                (owner._provider ?? realProvider).CompleteAsync(request, ct);
        }
    }
}
