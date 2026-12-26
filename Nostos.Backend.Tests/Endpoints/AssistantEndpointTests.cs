using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Configuration;
using Nostos.Backend.Endpoints;
using Nostos.Backend.Integrations.Assistant;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Tests.Services.Ai;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Tests.Endpoints;

/// <summary>
/// Full-host coverage for the assistant bridge routes (issue #261 §3, §7).
///
/// Every turn test runs against <see cref="FakeLlmProvider"/>; the real provider
/// free pool is never called here. The only tests that exercise the real
/// provider are the "unconfigured" ones, and those never reach the network.
/// </summary>
public sealed class AssistantEndpointTests
    : IClassFixture<AssistantEndpointTests.AssistantHostFactory>, IAsyncLifetime
{
    // A variable owned solely by this class: the provider tests set a variable
    // with the same name, and the process-wide environment is shared, so a
    // distinct name keeps the two classes from racing.
    private const string TokenVariable = "NOSTOS_ASSISTANT_ENDPOINT_TEST_TOKEN";
    private const string TokenValue = "sentinel-assistant-key-value";

    private readonly AssistantHostFactory _factory;

    public AssistantEndpointTests(AssistantHostFactory factory) => _factory = factory;

    /// <summary>
    /// A configured key for the duration of every test, so the availability gate
    /// is satisfied by default; tests about the unconfigured state clear it
    /// explicitly. Cleared on dispose.
    /// </summary>
    public Task InitializeAsync()
    {
        Environment.SetEnvironmentVariable(TokenVariable, TokenValue);
        _factory.Configure(new FakeLlmProvider());
        return _factory.ResetStateAsync();
    }

    public Task DisposeAsync()
    {
        Environment.SetEnvironmentVariable(TokenVariable, null);
        return Task.CompletedTask;
    }

    // ------------------------------------------------------------------
    // Turn
    // ------------------------------------------------------------------

    [Fact]
    public async Task A_turn_returns_the_reply_and_never_the_api_key()
    {
        var provider = new FakeLlmProvider().Returns("Hello from the assistant.");

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        Environment.SetEnvironmentVariable(TokenVariable, TokenValue);
        try
        {
            var response = await client.PostAsJsonAsync(
                AssistantEndpoints.TurnRoute,
                new AssistantTurnRequest("client-1", "key-1", "Hello?", Context()));

            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var body = await response.Content.ReadAsStringAsync();
            var turn = await response.Content.ReadFromJsonAsync<AssistantTurnResponse>();

            turn!.Reply.Should().Be("Hello from the assistant.");
            turn.Suggestions.Should().NotBeNull();

            // The credential lives only behind the server.
            body.Should().NotContain(TokenValue);
            body.Should().NotContain(TokenVariable);
            AssertNoCredentialField(typeof(AssistantTurnRequest));
            AssertNoCredentialField(typeof(AssistantTurnResponse));
            AssertNoCredentialField(typeof(AssistantContextDto));
        }
        finally
        {
            Environment.SetEnvironmentVariable(TokenVariable, null);
        }
    }

    [Fact]
    public async Task A_turn_accepts_client_supplied_history_over_json()
    {
        var provider = new FakeLlmProvider().Returns("Noted.");

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        // History is an appended positional member: this proves the JSON field
        // binds to AssistantTurnRequest.History (issue #286).
        var request = new AssistantTurnRequest(
            "client-1",
            "key-1",
            "And now?",
            Context(),
            History: [
                new AssistantHistoryMessageDto("user", "Remember the mountain."),
                new AssistantHistoryMessageDto("assistant", "Saved to The Magic Mountain."),
            ]);

        var response = await client.PostAsJsonAsync(AssistantEndpoints.TurnRoute, request);

        response.StatusCode.Should().Be(HttpStatusCode.OK);

        var messages = provider.LastRequest.Messages;
        messages.Should().Contain(m => m.Role == "user" && m.Content == "Remember the mountain.");
        messages.Should().Contain(m => m.Role == "assistant" && m.Content == "Saved to The Magic Mountain.");
    }

    [Fact]
    public async Task A_disabled_config_is_a_typed_error_not_a_500()
    {
        var provider = new FakeLlmProvider();

        _factory.Configure(provider, enabled: false);
        using var client = _factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.TurnRoute,
            new AssistantTurnRequest("client-1", "key-1", "Hello?", Context()));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await ProblemTitleAsync(response)).Should().Be(LlmErrorCodes.Disabled);
        provider.CallCount.Should().Be(0);
    }

    [Fact]
    public async Task An_unconfigured_provider_is_a_typed_error_not_a_500()
    {
        // The surface is enabled but has no address or model: it must fail
        // typed before any outbound request.
        _factory.Configure(provider: null, configured: false);
        using var client = _factory.CreateClient();

        Environment.SetEnvironmentVariable(TokenVariable, null);

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.TurnRoute,
            new AssistantTurnRequest("client-1", "key-1", "Hello?", Context()));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await ProblemTitleAsync(response)).Should().Be(LlmErrorCodes.NotConfigured);
    }

    [Fact]
    public async Task Streamed_plain_turn_is_ordered_owned_by_the_requested_turn_and_quiet()
    {
        var provider = new FakeLlmProvider().Returns("Hello from the stream.");

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.StreamTurnRoute,
            new AssistantTurnRequest(
                "conversation-stream",
                "turn-stream",
                "Hello?",
                Context(),
                ConversationId: "conversation-stream",
                TurnId: "turn-stream"));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var events = await ReadTurnEventsAsync(response);

        events.Should().HaveCount(2);
        events.Select(e => e.TurnId).Should().OnlyContain(id => id == "turn-stream");
        events.Select(e => e.Sequence).Should().Equal(1L, 2L);
        events.Select(e => e.Kind).Should().Equal(
            AssistantTurnEventKinds.Started,
            AssistantTurnEventKinds.Completed);
        events.Should().NotContain(e => e.Kind == AssistantTurnEventKinds.Activity);
        events[^1].Response!.Reply.Should().Be("Hello from the stream.");
    }

    [Fact]
    public async Task Started_acknowledges_that_the_exact_turn_is_already_stoppable()
    {
        var provider = new FakeLlmProvider().Returns("must not run");
        var access = new BlockingManagedAiAccessPolicy();

        _factory.Configure(provider, accessPolicy: access);
        using var client = _factory.CreateClient();

        var request = new AssistantTurnRequest(
            "conversation-start-race",
            "turn-start-race",
            "Hello?",
            Context(),
            ConversationId: "conversation-start-race",
            TurnId: "turn-start-race");

        using var message = new HttpRequestMessage(HttpMethod.Post, AssistantEndpoints.StreamTurnRoute)
        {
            Content = JsonContent.Create(request),
        };

        using var response = await client.SendAsync(
            message,
            HttpCompletionOption.ResponseHeadersRead);
        response.StatusCode.Should().Be(HttpStatusCode.OK);

        await access.Entered;
        await using var stream = await response.Content.ReadAsStreamAsync();
        using var reader = new StreamReader(stream);

        try
        {
            var firstLine = await reader.ReadLineAsync();
            firstLine.Should().NotBeNullOrWhiteSpace();
            var started = JsonSerializer.Deserialize<AssistantTurnEventDto>(
                firstLine!,
                new JsonSerializerOptions(JsonSerializerDefaults.Web));
            started!.Kind.Should().Be(AssistantTurnEventKinds.Started);
            started.TurnId.Should().Be("turn-start-race");

            var stopResponse = await client.PostAsJsonAsync(
                AssistantEndpoints.CancelTurnRoute,
                new AssistantTurnCancelRequest(
                    "conversation-start-race",
                    "turn-start-race"));
            stopResponse.StatusCode.Should().Be(HttpStatusCode.OK);
            var stop = await stopResponse.Content.ReadFromJsonAsync<AssistantTurnCancelResponse>();
            stop!.Accepted.Should().BeTrue();
            stop.State.Should().Be("cancel_requested");
        }
        finally
        {
            access.Release();
        }

        var terminalLine = await reader.ReadLineAsync();
        terminalLine.Should().NotBeNullOrWhiteSpace();
        var terminal = JsonSerializer.Deserialize<AssistantTurnEventDto>(
            terminalLine!,
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        terminal!.Kind.Should().Be(AssistantTurnEventKinds.Cancelled);
        terminal.Failure!.Code.Should().Be(AssistantErrorCodes.TurnCancelled);
        provider.CallCount.Should().Be(0);
    }

    [Fact]
    public async Task Streamed_retrieval_activity_is_product_owned_and_no_evidence_is_typed()
    {
        var provider = new FakeLlmProvider()
            .CallsTool("knowledge_search", """{"query":"private-needle"}""")
            .Returns("I could not find it.");

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.StreamTurnRoute,
            new AssistantTurnRequest(
                "conversation-retrieval",
                "turn-retrieval",
                "Find it.",
                Context(),
                ConversationId: "conversation-retrieval",
                TurnId: "turn-retrieval"));

        var body = await response.Content.ReadAsStringAsync();
        var events = ReadTurnEvents(body);

        events.Select(e => e.Sequence)
            .Should().Equal(Enumerable.Range(1, events.Count).Select(i => (long)i));
        events.Select(e => e.TurnId).Should().OnlyContain(id => id == "turn-retrieval");
        events.Should().ContainSingle(e =>
            e.Kind == AssistantTurnEventKinds.Activity
            && e.Activity!.Code == "searching_material"
            && e.Activity.Message == "Searching your notes and books…");

        var terminal = events[^1];
        terminal.Kind.Should().Be(AssistantTurnEventKinds.Failed);
        terminal.Failure!.Code.Should().Be(AssistantErrorCodes.NoEvidence);
        terminal.Response!.Error!.Code.Should().Be(AssistantErrorCodes.NoEvidence);

        // The event transport contains product state, not raw tool/model internals.
        body.Should().NotContain("private-needle");
        body.Should().NotContain("argumentsJson");
        body.Should().NotContain("tool_calls");
        body.Should().NotContain("reasoning");
    }

    [Theory]
    [InlineData(LlmErrorCodes.Timeout)]
    [InlineData(LlmErrorCodes.RateLimited)]
    public async Task Streamed_provider_failures_keep_their_typed_product_code(string errorCode)
    {
        var provider = new FakeLlmProvider
        {
            Failure = errorCode == LlmErrorCodes.Timeout
                ? LlmException.TimedOut()
                : LlmException.RateLimited(),
        };

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.StreamTurnRoute,
            new AssistantTurnRequest(
                "conversation-provider",
                $"turn-{errorCode}",
                "Hello?",
                Context(),
                ConversationId: "conversation-provider",
                TurnId: $"turn-{errorCode}"));

        var events = await ReadTurnEventsAsync(response);

        events[^1].Kind.Should().Be(AssistantTurnEventKinds.Failed);
        events[^1].Failure!.Code.Should().Be(errorCode);
        events[^1].Failure.Retryable.Should().BeTrue();
        // The panel shows this sentence, once, beside its one action (C15,
        // #1563); the action itself is pinned in `assistant-failure.spec.ts`.
        events[^1].Failure.Message.Should().Be(errorCode == LlmErrorCodes.Timeout
            // The whole-turn budget reports "execution limit"; a provider request
            // that times out must say what actually happened (#1561).
            ? "Ask Nostos took too long to answer. Try again."
            : "Ask Nostos is temporarily busy. Try again shortly.");
    }

    [Fact]
    public async Task Streamed_usage_limit_is_distinct_from_provider_rate_limit()
    {
        var provider = new FakeLlmProvider().Returns("must not run");

        _factory.Configure(
            provider,
            usageBlockReason: AiUsageBlockReason.LimitReached);
        using var client = _factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.StreamTurnRoute,
            new AssistantTurnRequest(
                "conversation-quota",
                "turn-quota",
                "Hello?",
                Context(),
                ConversationId: "conversation-quota",
                TurnId: "turn-quota"));

        var events = await ReadTurnEventsAsync(response);

        events[^1].Kind.Should().Be(AssistantTurnEventKinds.Failed);
        events[^1].Failure!.Code.Should().Be("ai_usage_limit_reached");
        events[^1].Failure.Retryable.Should().BeFalse();
        events[^1].Failure.Message.Should().Be("Your AI allowance is used up for now.");
        provider.CallCount.Should().Be(0);
    }

    [Fact]
    public async Task Streamed_selfhosted_not_configured_is_a_terminal_product_failure()
    {
        _factory.Configure(provider: null, configured: false);
        using var client = _factory.CreateClient();

        Environment.SetEnvironmentVariable(TokenVariable, null);

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.StreamTurnRoute,
            new AssistantTurnRequest(
                "conversation-unconfigured",
                "turn-unconfigured",
                "Hello?",
                Context(),
                ConversationId: "conversation-unconfigured",
                TurnId: "turn-unconfigured"));

        var events = await ReadTurnEventsAsync(response);

        events.Select(e => e.Kind).Should().Equal(
            AssistantTurnEventKinds.Started,
            AssistantTurnEventKinds.Failed);
        events[^1].Failure!.Code.Should().Be(LlmErrorCodes.NotConfigured);
        events[^1].Failure.Retryable.Should().BeFalse();
    }

    // ------------------------------------------------------------------
    // Status — the single source of availability
    // ------------------------------------------------------------------

    [Fact]
    public async Task Status_is_unavailable_when_the_provider_is_unconfigured()
    {
        Environment.SetEnvironmentVariable(TokenVariable, null);

        var provider = new FakeLlmProvider();

        _factory.Configure(provider, configured: false);
        using var client = _factory.CreateClient();

        var response = await client.GetAsync(AssistantEndpoints.StatusRoute);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadAsStringAsync();
        var status = await response.Content.ReadFromJsonAsync<JsonElement>();
        status.GetProperty("available").GetBoolean().Should().BeFalse();

        // Presence, never a hint: neither the variable's name nor its value may
        // appear in the body.
        body.Should().NotContain(TokenVariable);
        body.Should().NotContain(TokenValue);
    }

    [Fact]
    public async Task Status_and_turns_are_available_for_a_keyless_local_provider()
    {
        var provider = new FakeLlmProvider().Returns("Hello, local.");
        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        Environment.SetEnvironmentVariable(TokenVariable, null);

        var response = await client.GetAsync(AssistantEndpoints.StatusRoute);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadAsStringAsync();
        var status = await response.Content.ReadFromJsonAsync<JsonElement>();
        status.GetProperty("available").GetBoolean().Should().BeTrue();
        body.Should().NotContain(TokenVariable);
        body.Should().NotContain(TokenValue);

        var turn = await client.PostAsJsonAsync(
            AssistantEndpoints.TurnRoute,
            new AssistantTurnRequest("client-local", "key-local", "Hello?", Context()));
        turn.StatusCode.Should().Be(HttpStatusCode.OK);
        provider.CallCount.Should().Be(1);
    }

    [Fact]
    public async Task Status_is_available_when_a_key_is_configured_and_never_contains_it()
    {
        var provider = new FakeLlmProvider();

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        var response = await client.GetAsync(AssistantEndpoints.StatusRoute);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadAsStringAsync();
        var status = await response.Content.ReadFromJsonAsync<JsonElement>();
        status.GetProperty("available").GetBoolean().Should().BeTrue();
        body.Should().NotContain(TokenValue);
        body.Should().NotContain(TokenVariable);
    }

    [Fact]
    public async Task Status_answers_without_requiring_the_kill_switch_to_be_on()
    {
        var provider = new FakeLlmProvider();

        _factory.Configure(provider, enabled: false);
        using var client = _factory.CreateClient();

        var response = await client.GetAsync(AssistantEndpoints.StatusRoute);

        // Not a 503: the status route reports availability, it does not require
        // it. The kill switch simply renders the answer false.
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var status = await response.Content.ReadFromJsonAsync<JsonElement>();
        status.GetProperty("available").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task Turn_is_a_typed_503_when_the_status_reports_unavailable()
    {
        Environment.SetEnvironmentVariable(TokenVariable, null);

        var provider = new FakeLlmProvider();

        _factory.Configure(provider, configured: false);
        using var client = _factory.CreateClient();

        var status = await client.GetFromJsonAsync<JsonElement>(AssistantEndpoints.StatusRoute);
        status.GetProperty("available").GetBoolean().Should().BeFalse();

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.TurnRoute,
            new AssistantTurnRequest("client-1", "key-1", "Hello?", Context()));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await ProblemTitleAsync(response)).Should().Be(LlmErrorCodes.NotConfigured);
        provider.CallCount.Should().Be(0);
    }

    [Fact]
    public async Task A_capture_turn_saves_through_the_canonical_note_path()
    {
        var bookId = Guid.Empty;

        // The book is created after the host exists, so the responder reads the
        // id at call time through the captured variable.
        var provider = new FakeLlmProvider
        {
            Responder = call => call == 1
                ? new LlmCompletion(
                    null,
                    "tool_calls",
                    [new LlmToolCall(
                        "call-1",
                        "notes_capture",
                        JsonSerializer.Serialize(new { bookId, content = "Captured via HTTP" }))])
                : new LlmCompletion("Saved.", "stop", []),
        };

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        var book = await CreateBookAsync(client);
        bookId = book.Id;

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.TurnRoute,
            new AssistantTurnRequest(
                "client-http",
                "key-http",
                "Remember this.",
                Context(
                    bookId: book.Id.ToString(),
                    bookTitle: book.Title,
                    bookFormat: "ebook",
                    readerType: "epub",
                    epubCfi: "epubcfi(/6/4[chap01]!/4/2/2)")));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var turn = await response.Content.ReadFromJsonAsync<AssistantTurnResponse>();
        turn!.Acknowledgement.Should().NotBeNullOrWhiteSpace();

        // The note is the canonical one, reachable through the ordinary REST route.
        var notes = await client.GetFromJsonAsync<NoteDto[]>($"/api/books/{book.Id}/notes");
        notes.Should().ContainSingle().Which.Content.Should().Be("Captured via HTTP");
    }

    [Fact]
    public async Task Entitlement_denial_stops_the_turn_before_the_provider()
    {
        var provider = new FakeLlmProvider().Returns("must not run");

        _factory.Configure(provider, entitled: false);
        using var client = _factory.CreateClient();

        var status = await client.GetFromJsonAsync<JsonElement>(AssistantEndpoints.StatusRoute);
        status.GetProperty("available").GetBoolean().Should().BeFalse();

        var response = await client.PostAsJsonAsync(
            AssistantEndpoints.TurnRoute,
            new AssistantTurnRequest("client-1", "key-1", "Hello?", Context()));

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await ProblemTitleAsync(response)).Should().Be(LlmErrorCodes.AccessDenied);
        provider.CallCount.Should().Be(0);
    }

    // ------------------------------------------------------------------
    // Changesets
    // ------------------------------------------------------------------

    [Fact]
    public async Task An_unknown_changeset_is_refused_with_a_typed_error()
    {
        var provider = new FakeLlmProvider();

        _factory.Configure(provider);
        using var client = _factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            "/api/assistant/changesets/does-not-exist/apply",
            new AssistantChangesetApplyRequest("some-token", null, null));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        var body = await response.Content.ReadFromJsonAsync<AssistantChangesetActionResponse>();
        body!.ErrorCode.Should().Be(AssistantErrorCodes.ChangesetNotFound);
        body.Success.Should().BeFalse();
    }

    [Fact]
    public async Task Changeset_actions_stay_available_without_an_ai_provider()
    {
        // Applying, discarding and undoing touch only the library; a review
        // must never be stranded because the model became unavailable.
        Environment.SetEnvironmentVariable(TokenVariable, null);
        _factory.Configure(provider: null, enabled: false);
        using var client = _factory.CreateClient();

        var response = await client.PostAsJsonAsync(
            "/api/assistant/changesets/does-not-exist/undo",
            new AssistantChangesetTokenRequest("some-token"));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound,
            "the route answers with the changeset's state, not an AI availability error");
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static AssistantContextDto Context(
        string? bookId = null,
        string? bookTitle = null,
        string? bookFormat = null,
        string? readerType = null,
        string? epubCfi = null) =>
        new(
            "second-brain",
            "/second-brain",
            bookId,
            bookTitle,
            bookFormat,
            readerType,
            epubCfi);

    private static async Task<BookDto> CreateBookAsync(HttpClient client)
    {
        var response = await client.PostAsJsonAsync("/api/books", new
        {
            type = "physical",
            title = $"Assistant Book {Guid.NewGuid():N}",
            author = "An Author",
            forceCreate = true,
        });
        response.StatusCode.Should().Be(HttpStatusCode.Created);
        return (await response.Content.ReadFromJsonAsync<BookDto>())!;
    }

    private static async Task<string?> ProblemTitleAsync(HttpResponseMessage response)
    {
        var document = await response.Content.ReadFromJsonAsync<JsonElement>();
        return document.GetProperty("title").GetString();
    }

    private static async Task<List<AssistantTurnEventDto>> ReadTurnEventsAsync(
        HttpResponseMessage response) =>
        ReadTurnEvents(await response.Content.ReadAsStringAsync());

    private static List<AssistantTurnEventDto> ReadTurnEvents(string body) =>
        body.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(line => JsonSerializer.Deserialize<AssistantTurnEventDto>(
                line,
                new JsonSerializerOptions(JsonSerializerDefaults.Web))!)
            .ToList();

    private static void AssertNoCredentialField(Type dtoType)
    {
        var suspicious = dtoType.GetProperties()
            .Select(p => p.Name)
            .Where(name => name.Contains("apikey", StringComparison.OrdinalIgnoreCase)
                        || name.Contains("secret", StringComparison.OrdinalIgnoreCase)
                        || name.Contains("credential", StringComparison.OrdinalIgnoreCase))
            .ToList();

        suspicious.Should().BeEmpty(
            $"{dtoType.Name} must never carry the provider credential (found: {string.Join(", ", suspicious)})");
    }

    public sealed class AssistantHostFactory : LibraryEndpointFactory
    {
        private ILlmProvider? _provider;
        private IAiAccessPolicy _accessPolicy = AllowAllPolicy;
        private IAiUsageAccountingService _usage = NoOpAiUsageAccountingService.Instance;

        public void Configure(
            ILlmProvider? provider,
            bool enabled = true,
            bool entitled = true,
            AiUsageBlockReason? usageBlockReason = null,
            IAiAccessPolicy? accessPolicy = null,
            bool configured = true)
        {
            _provider = provider;
            _accessPolicy = accessPolicy
                ?? (entitled ? AllowAllPolicy : DenyPolicy);
            _usage = usageBlockReason is { } reason
                ? new BlockingUsageAccountingService(reason)
                : NoOpAiUsageAccountingService.Instance;

            var options = Services.GetRequiredService<AssistantOptions>();
            options.Enabled = enabled;
            options.BaseUrl = configured ? "http://assistant.invalid/v1" : string.Empty;
            options.Model = configured ? "test-llm-model" : string.Empty;
        }

        private static readonly IAiAccessPolicy AllowAllPolicy = new AllowAllAiAccessPolicy();
        private static readonly IAiAccessPolicy DenyPolicy = new DenyManagedAiAccessPolicy();

        protected override void ConfigureWebHost(Microsoft.AspNetCore.Hosting.IWebHostBuilder builder)
        {
            base.ConfigureWebHost(builder);

            // UseSetting (host configuration) reaches the top-level Program.cs
            // read of builder.Configuration, exactly like the Speech tests.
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

                services.RemoveAll<IAiAccessPolicy>();
                services.AddSingleton<IAiAccessPolicy>(new DelegatingAccessPolicy(this));

                services.RemoveAll<IAiUsageAccountingService>();
                services.AddSingleton<IAiUsageAccountingService>(new DelegatingUsageAccounting(this));
            });
        }

        private sealed class DelegatingLlmProvider(
            AssistantHostFactory owner,
            OpenAiCompatibleLlmProvider realProvider) : ILlmProvider
        {
            public Task<LlmCompletion> CompleteAsync(
                LlmCompletionRequest request,
                CancellationToken ct = default) =>
                (owner._provider ?? realProvider).CompleteAsync(request, ct);
        }

        private sealed class DelegatingAccessPolicy(AssistantHostFactory owner) : IAiAccessPolicy
        {
            public Task<bool> IsAllowedAsync(CancellationToken ct = default) =>
                owner._accessPolicy.IsAllowedAsync(ct);
        }

        private sealed class DelegatingUsageAccounting(AssistantHostFactory owner)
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
    }

    private sealed class BlockingUsageAccountingService(
        AiUsageBlockReason reason) : IAiUsageAccountingService
    {
        public Task<AiUsageLease?> BeginLlmTurnAsync(CancellationToken cancellationToken = default) =>
            throw new AiUsageException(reason, "blocked for deterministic endpoint coverage");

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

    private sealed class BlockingManagedAiAccessPolicy : IAiAccessPolicy
    {
        private readonly TaskCompletionSource _entered =
            new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release =
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Entered => _entered.Task;

        public async Task<bool> IsAllowedAsync(CancellationToken ct = default)
        {
            _entered.TrySetResult();
            await _release.Task.WaitAsync(ct);
            return true;
        }

        public void Release() => _release.TrySetResult();
    }

    private sealed class DenyManagedAiAccessPolicy : IAiAccessPolicy
    {
        public Task<bool> IsAllowedAsync(CancellationToken ct = default) =>
            Task.FromResult(false);
    }
}
