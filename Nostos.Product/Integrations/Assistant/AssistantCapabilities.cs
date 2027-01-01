using System.Text.Json;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Services.Knowledge;
using Nostos.Backend.Services.ReadingList;
using Nostos.Shared.Dtos;
using Nostos.Shared.Enums;
using Nostos.Product.BookText;

namespace Nostos.Backend.Integrations.Assistant;

/// <summary>
/// The complete assistant action surface (issue #260 §5, §6). It is
/// deliberately small: every capability delegates to a canonical service
/// (<see cref="INoteService"/>, <see cref="ILibraryService"/>, or the existing
/// topic read repository) and nothing here reimplements library or note
/// logic.
///
/// Trust classes: read-only capabilities are <see cref="AssistantTrustClass.Suggest"/>
/// and never call a write method; capture is <see cref="AssistantTrustClass.Capture"/>;
/// adding a book and linking a note are <see cref="AssistantTrustClass.Act"/> and
/// run immediately; library organisation is <see cref="AssistantTrustClass.Stage"/>
/// and only ever reaches the library as a whole changeset the change policy
/// has judged. Every write still goes through the canonical domain service.
/// </summary>
public static partial class AssistantCapabilities
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// Builds the ordered capability list against the canonical services. The
    /// registry owns enforcement; this method only declares what can be done.
    /// </summary>
    public static IReadOnlyList<AssistantCapability> Build(
        INoteService notes,
        ILibraryService library,
        ITopicRepository topics) =>
        Build(
            notes,
            library,
            topics,
            NoOpKnowledgeRetrievalService.Instance,
            bookText: null);

    public static IReadOnlyList<AssistantCapability> Build(
        INoteService notes,
        ILibraryService library,
        ITopicRepository topics,
        IBookTextSearchService bookText) =>
        Build(
            notes,
            library,
            topics,
            NoOpKnowledgeRetrievalService.Instance,
            bookText);

    public static IReadOnlyList<AssistantCapability> Build(
        INoteService notes,
        ILibraryService library,
        ITopicRepository topics,
        IKnowledgeRetrievalService knowledge,
        IBookTextSearchService? bookText = null,
        IBookTextQuoteFinder? quotes = null,
        IWritingRepository? writings = null,
        IReadingListService? readingList = null,
        IBookPassageAnchors? passages = null)
    {
        var capabilities = BuildLibraryBookCapabilities(library)
            .Concat(BuildKnowledgeCapabilities(notes, topics, knowledge))
            .Concat(BuildCollectionAndCaptureCapabilities(notes, library, quotes, passages))
            .ToList();

        if (writings is not null)
            capabilities.AddRange(BuildWritingCapabilities(writings));

        if (readingList is not null)
            capabilities.AddRange(BuildReadingListCapabilities(readingList));

        capabilities.AddRange(BuildChangeCapabilities(topics));

        if (bookText is not null)
            capabilities.AddRange(BuildBookTextCapabilities(bookText));

        if (quotes is not null)
            capabilities.Add(BuildFindQuoteCapability(quotes));

        if (quotes is not null && passages is not null)
            capabilities.Add(BuildSavePassageCapability(notes, quotes, passages));

        return capabilities
            .Select(capability => McpExposed.Contains(capability.Name)
                ? capability with { Surfaces = capability.Surfaces | AssistantSurface.Mcp }
                : capability)
            .ToList();
    }

    /// <summary>
    /// The capabilities an MCP client may list and call (the v1 set of epic
    /// #1465), in addition to the surfaces they declare themselves (Ask Nostos
    /// by default). Two are MCP only: <c>notes_save_passage</c>, since in Ask
    /// Nostos the reader marks a passage, and the book-details edit (issue
    /// #1490), since Ask Nostos edits books through its reviewed changeset.
    /// Everything else is Ask Nostos only. Nothing here deletes or stages a
    /// library change: reads, capture, the creates, and the careful
    /// book-details edit, which keeps a value the book already has unless the
    /// caller says replace and reports every old value it changed.
    /// </summary>
    public static readonly IReadOnlySet<string> McpExposed = new HashSet<string>(StringComparer.Ordinal)
    {
        "knowledge_search",
        "knowledge_read_evidence",
        "knowledge_overview",
        "book_text_find_quote",
        "library_overview",
        "library_list_books",
        "library_resolve_book",
        "library_get_book",
        "notes_list_for_book",
        "notes_capture",
        "notes_save_passage",
        "topics_list",
        "topics_search",
        "topics_get",
        "writings_list",
        "writings_read",
        "writings_create",
        "reading_list_list",
        "reading_list_add",
        "library_create_or_match_book",
        EditBookDetailsName,
    };

    // ------------------------------------------------------------------
    // Argument readers. The tool args are JSON objects keyed by the canonical
    // camelCase request field names; a missing or mistyped field reads null and
    // the capability turns that into a typed invalid-arguments failure.
    // ------------------------------------------------------------------

    private static JsonElement Property(JsonElement args, string name)
    {
        if (args.ValueKind != JsonValueKind.Object)
        {
            return default;
        }

        if (args.TryGetProperty(name, out var value))
        {
            return value;
        }

        // Accept PascalCase too: the orchestrator is not the only possible
        // caller, and a wrong-cased key should not silently read as absent.
        var pascal = char.ToUpperInvariant(name[0]) + name[1..];
        return args.TryGetProperty(pascal, out value) ? value : default;
    }

    private static string? Str(JsonElement args, string name)
    {
        var value = Property(args, name);
        return value.ValueKind == JsonValueKind.String ? value.GetString() : null;
    }

    private static Guid? Id(JsonElement args, string name)
    {
        var value = Property(args, name);
        return value.ValueKind == JsonValueKind.String
            && Guid.TryParse(value.GetString(), out var id)
                ? id
                : null;
    }

    private static int? Num(JsonElement args, string name)
    {
        var value = Property(args, name);
        return value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number)
            ? number
            : null;
    }

    private static bool? Bool(JsonElement args, string name) =>
        Property(args, name).ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null,
        };

    /// <summary>
    /// The valid topic names in a string array, distinct and at most five. A
    /// name a topic cannot carry is dropped rather than failing the whole call.
    /// </summary>
    private static IReadOnlyList<string> StrList(JsonElement args, string name)
    {
        var value = Property(args, name);
        if (value.ValueKind != JsonValueKind.Array)
            return [];

        return value.EnumerateArray()
            .Where(item => item.ValueKind == JsonValueKind.String)
            .Select(item => item.GetString()!.Trim())
            .Where(TopicReferences.IsValidName)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(5)
            .ToList();
    }

    private static bool TryIds(JsonElement args, string name, out IReadOnlyList<Guid>? ids)
    {
        var value = Property(args, name);
        if (value.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
        {
            ids = null;
            return true;
        }

        if (value.ValueKind != JsonValueKind.Array)
        {
            ids = null;
            return false;
        }

        var parsed = new List<Guid>();
        foreach (var item in value.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.String
                || !Guid.TryParse(item.GetString(), out var id))
            {
                ids = null;
                return false;
            }

            parsed.Add(id);
        }

        ids = parsed;
        return true;
    }

    private static TEnum ValueEnum<TEnum>(JsonElement args, string name, TEnum fallback)
        where TEnum : struct, Enum
    {
        var value = Str(args, name);
        return !string.IsNullOrWhiteSpace(value)
            && Enum.TryParse<TEnum>(value, ignoreCase: true, out var parsed)
                ? parsed
                : fallback;
    }

    // ------------------------------------------------------------------
    // Result shaping.
    // ------------------------------------------------------------------

    private static AssistantToolResult Invalid(string message) =>
        AssistantToolResult.Fail(AssistantErrorCodes.InvalidArguments, message);

    /// <summary>
    /// Serializes a value using its own runtime type: several canonical results
    /// carry their payload as <c>object</c>, and the declared type would drop
    /// it.
    /// </summary>
    private static JsonElement Element(object value) =>
        JsonSerializer.SerializeToElement(value, value.GetType(), Json);

    private static AssistantToolResult NoteResult<T>(NoteCommandResult<T> result) =>
        result.Success
            ? AssistantToolResult.Ok(Element(result))
            : AssistantToolResult.Fail(
                result.ErrorCode ?? AssistantErrorCodes.NotFound,
                result.ErrorMessage ?? "Note command failed.");

    /// <summary>
    /// Library mutations return an envelope whose failures are data, exactly as
    /// the REST callers receive them; the assistant does not re-map those
    /// codes.
    /// </summary>
    private static AssistantToolResult LibraryResult(LibraryCommandResultDto result)
    {
        var payload = Element(new
        {
            result.Reply,
            result.Data,
            result.StateVersion,
            result.Duplicate,
        });

        return result.Data switch
        {
            LibraryConfirmationErrorDto error =>
                AssistantToolResult.Fail(error.Code, result.Reply, payload),
            LibraryErrorDto error =>
                AssistantToolResult.Fail(error.Code, result.Reply, payload),
            _ => AssistantToolResult.Ok(payload),
        };
    }
}
