using System.Net.Http.Headers;
using System.Net.Http.Json;
using FluentAssertions;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;
using Nostos.Backend.Integrations.Mcp;
using Xunit;

namespace Nostos.Backend.Tests.Mcp;

/// <summary>
/// The tool list a connected app gets (issue #1957): only the tools its scopes
/// cover, by the same rules as <see cref="McpScopes.CanRead"/> and
/// <see cref="McpScopes.CanWrite"/>, while a call to a tool that is not listed
/// is still refused.
/// </summary>
public sealed class McpToolListTests : IAsyncLifetime
{
    private static readonly string[] Reads =
    [
        "search", "fetch", "find_quote", "overview", "list_books", "get_book", "list_notes", "list_topics",
        "get_topic", "list_topic_kinds", "list_drafts", "read_draft", "reading_list",
    ];

    private static readonly string[] Writes =
    [
        "save_note", "save_passage", "update_note", "update_passage", "delete_note", "delete_passage",
        "create_draft", "add_to_reading_list", "add_book", "update_book", "send_book_file", "upload_book_file", "set_topic_kinds", "create_topic_kind",
    ];

    private readonly McpEndpointFactory _factory = new();

    public async Task InitializeAsync()
    {
        using var http = _factory.CreateClient();
        (await http.GetAsync("/health/live")).EnsureSuccessStatusCode();
    }

    public async Task DisposeAsync() => await _factory.DisposeAsync();

    [Fact]
    public async Task A_read_and_write_connection_lists_every_tool()
    {
        await using var mcp = await ConnectAsync(McpEndpointFactory.Token);

        (await ListAsync(mcp)).Should().BeEquivalentTo([.. Reads, .. Writes]);
    }

    [Theory]
    [InlineData(McpEndpointFactory.ReadOnlyToken)]
    [InlineData(McpEndpointFactory.NoScopeToken)]
    public async Task A_connection_that_may_only_read_lists_the_read_tools_and_is_still_refused_the_others(string token)
    {
        await using var mcp = await ConnectAsync(token);

        (await ListAsync(mcp)).Should().BeEquivalentTo(Reads);
        foreach (var tool in Writes)
            await ShouldRefuseAsync(mcp, tool, McpScopes.ReadOnlyRefusal);
    }

    [Fact]
    public async Task A_connection_without_the_read_scope_lists_nothing_and_is_refused_every_tool()
    {
        await using var mcp = await ConnectAsync(McpEndpointFactory.WriteWithoutReadToken);

        (await ListAsync(mcp)).Should().BeEmpty();
        foreach (var tool in Reads.Concat(Writes))
            await ShouldRefuseAsync(mcp, tool, McpScopes.NoReadRefusal);
    }

    [Fact]
    public async Task One_callers_list_does_not_change_the_next_callers()
    {
        await using var readOnly = await ConnectAsync(McpEndpointFactory.ReadOnlyToken);
        await using var full = await ConnectAsync(McpEndpointFactory.Token);

        (await ListAsync(readOnly)).Should().HaveCount(Reads.Length);
        (await ListAsync(full)).Should().HaveCount(Reads.Length + Writes.Length);
        (await ListAsync(readOnly)).Should().HaveCount(Reads.Length);
    }

    [Fact]
    public async Task The_list_is_marked_private_so_no_shared_cache_serves_it_to_another_caller()
    {
        using var http = _factory.CreateClient();
        var request = new HttpRequestMessage(HttpMethod.Post, NostosMcp.Path)
        {
            Content = JsonContent.Create(new { jsonrpc = "2.0", id = 1, method = "tools/list" }),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", McpEndpointFactory.ReadOnlyToken);
        request.Headers.Accept.ParseAdd("application/json");
        request.Headers.Accept.ParseAdd("text/event-stream");

        var response = await http.SendAsync(request);
        var body = await response.Content.ReadAsStringAsync();

        response.IsSuccessStatusCode.Should().BeTrue(body);
        body.Should().Contain("\"cacheScope\":\"private\"").And.Contain("\"list_books\"").And.NotContain("\"save_note\"");
    }

    [Fact]
    public async Task A_read_only_app_is_told_why_the_tools_that_change_something_are_missing()
    {
        await using var mcp = await ConnectAsync(McpEndpointFactory.ReadOnlyToken);

        mcp.ServerInstructions.Should().Contain("A connection can be read-only")
            .And.Contain("connect Nostos again with read and write access");
    }

    private static async Task<string[]> ListAsync(McpClient mcp) =>
        [.. (await mcp.ListToolsAsync()).Select(tool => tool.Name)];

    private static async Task ShouldRefuseAsync(McpClient mcp, string tool, string refusal)
    {
        var result = await mcp.CallToolAsync(tool, new Dictionary<string, object?>());

        result.IsError.Should().BeTrue(tool);
        result.Content.OfType<TextContentBlock>().Single().Text.Should().Be(refusal, tool);
    }

    private async Task<McpClient> ConnectAsync(string token)
    {
        var http = _factory.CreateClient();
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return await McpClient.CreateAsync(
            new HttpClientTransport(
                new HttpClientTransportOptions
                {
                    Endpoint = new Uri(http.BaseAddress!, NostosMcp.Path),
                    TransportMode = HttpTransportMode.StreamableHttp,
                },
                http,
                ownsHttpClient: true),
            new McpClientOptions
            {
                InitializationTimeout = TimeSpan.FromMinutes(3),
                DiscoverProbeTimeout = TimeSpan.FromMinutes(1),
            });
    }
}
