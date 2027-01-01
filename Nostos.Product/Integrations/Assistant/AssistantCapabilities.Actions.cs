using System.Globalization;
using Nostos.Product.BookText;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Services.Notes;
using Nostos.Shared.Dtos;
using Nostos.Shared.Enums;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Integrations.Assistant;

public static partial class AssistantCapabilities
{
    private static IReadOnlyList<AssistantCapability> BuildCollectionAndCaptureCapabilities(
        INoteService notes,
        ILibraryService library,
        IBookTextQuoteFinder? quotes = null,
        IBookPassageAnchors? places = null) =>
    [
        new AssistantCapability(
            "library_list_collections",
            AssistantTrustClass.Suggest,
            AssistantCapabilityCategory.Organization,
            "Lists all collections as a flat (id, name, parentId) list.",
            """
            {
              "type": "object",
              "properties": {},
              "required": [],
              "additionalProperties": true
            }
            """,
            async (context, args, ct) =>
            {
                var result = await library.ListCollectionsAsync(ct);
                return LibraryResult(result);
            }),

        new AssistantCapability(
            "library_get_collection",
            AssistantTrustClass.Suggest,
            AssistantCapabilityCategory.Organization,
            "Gets one collection and its membership.",
            """
            {
              "type": "object",
              "properties": {
                "collectionId": { "type": "string", "format": "uuid", "description": "The id of the collection to read. Required." }
              },
              "required": ["collectionId"],
              "additionalProperties": true
            }
            """,
            async (context, args, ct) =>
            {
                if (Id(args, "collectionId") is not { } collectionId)
                {
                    return Invalid("'collectionId' is required.");
                }

                var result = await library.GetCollectionAsync(collectionId, ct);
                return LibraryResult(result);
            }),

        // ------------------------------------------------------------------
        // Capture: low risk, runs immediately. The context's client/key pair
        // flows straight into CanonicalCapture, so a retry is exactly-once.
        // ------------------------------------------------------------------

        new AssistantCapability(
            "notes_capture",
            AssistantTrustClass.Capture,
            AssistantCapabilityCategory.Capture,
            "Saves one of the user's own thoughts, observations or quotes as a note against the book that is open. Use it for genuine thoughts the user gives you to keep even when they do not literally say 'save' or 'note'. Never use it for read-only requests about selected text (repeating, quoting back, explaining, translating or summarising a selection), corrections, source/book clarifications, answers to a previous question, explicit instructions not to save, or a request to rephrase a note already saved in this conversation (that is notes_rewrite_capture). The book is supplied by the app; never pass one.",
            """
            {
              "type": "object",
              "properties": {
                "content": { "type": "string", "description": "The user's own words for the note, exactly as they said or wrote them, with every instruction to you removed (\"can you add a note on…\", \"rephrase this and post it for me\"). Never paraphrase, shorten, translate, correct or add to them yourself: when the user asks for a rewrite, set rewrite and Nostos does it." },
                "rewrite": { "type": "boolean", "description": "True only when the user asked you to rephrase, clean up or make the thought more coherent. Nostos then saves a tidied version and keeps their exact words as the original. Never set it on your own judgement." },
                "topics": { "type": "array", "items": { "type": "string" }, "description": "With rewrite, or when the user asks for topics: up to five topic names the thought is plainly about (a character, a theme, an idea it names). Prefer the exact names of topics that already exist. Ignored otherwise." },
                "wholeBook": { "type": "boolean", "description": "True when the thought is about the book as a whole (a character across the book, a theme, an overall reaction) rather than the moment the user is at. The note is then saved without a page or timestamp, and the user is not asked for one." },
                "selectedText": { "type": "string", "description": "A passage quoted from the book itself. Only pass this when the user asked to save, capture, note or highlight the passage — never for read-only requests such as repeating, quoting back or explaining a reader selection. When the reader has a passage selected and the user asks to save it, it is already in the current context — capture it here rather than asking for it. It is stored as the quotation exactly as given." },
                "quoteRef": { "type": "string", "description": "The quoteRef book_text_find_quote returned for the passage the user named by its first and last words. Nostos stores that passage exactly as the book has it; do not pass selectedText with it." },
                "captureSource": { "type": "string", "description": "Where the words came from. Defaults to 'text'." }
              },
              "required": [],
              "additionalProperties": true
            }
            """,
            async (context, args, ct) =>
            {
                if (Id(args, "bookId") is not { } bookId)
                {
                    return Invalid("'bookId' is required.");
                }

                var content = Str(args, "content");
                var selectedText = Str(args, "selectedText");
                var cfiRange = Str(args, "cfiRange");
                var anchorKind = Str(args, "sourceAnchorKind") ?? "unknown";
                var anchorValue = Str(args, "sourceAnchorValue");
                var anchorVerified = Bool(args, "anchorVerified") ?? false;
                if (Str(args, "quoteRef") is { Length: > 0 } quoteRef)
                {
                    // The words are the book's, never the model's copy of them.
                    var quote = quotes is null ? null : await quotes.ResolveAsync(quoteRef, ct);
                    if (quote is null)
                        return Invalid("That quoteRef no longer resolves. Look the passage up again with book_text_find_quote.");
                    selectedText = quote.Text;

                    // The passage's own page, in this very PDF, beats the page
                    // the reader happens to be on, and is known with no reader open.
                    if (quote.PdfPage is { } page && quote.SourceBookId == bookId)
                    {
                        anchorKind = "pdf_page";
                        anchorValue = page.ToString(CultureInfo.InvariantCulture);
                        anchorVerified = true;
                        cfiRange = AssistantCapturePolicy.PdfPageLocation(page);
                    }
                    else if (await QuotePlace.OfAsync(quote, bookId, places, ct) is { } place)
                    {
                        (anchorKind, anchorValue, cfiRange) = (place.AnchorKind, place.AnchorValue, place.Location);
                        anchorVerified = true;
                    }
                }
                else if (anchorKind == "unknown"
                    && string.IsNullOrWhiteSpace(anchorValue)
                    && string.IsNullOrWhiteSpace(cfiRange)
                    && !string.IsNullOrWhiteSpace(selectedText)
                    && await QuotePlace.FindAsync(selectedText, bookId, quotes, places, ct) is { } found)
                {
                    // Words with no place, as a connected app sends them: the
                    // phone app cannot look them up, so they get it here.
                    (anchorKind, anchorValue, cfiRange) = (found.AnchorKind, found.AnchorValue, found.Location);
                    anchorVerified = true;
                }

                if (string.IsNullOrWhiteSpace(content) && string.IsNullOrWhiteSpace(selectedText))
                {
                    return Invalid("'content' or 'selectedText' is required.");
                }

                var request = new CaptureNoteRequest(
                    BookId: bookId,
                    Content: content ?? string.Empty,
                    CfiRange: cfiRange,
                    SelectedText: selectedText,
                    RawContent: Str(args, "rawContent"),
                    CaptureSource: Str(args, "captureSource") ?? "text",
                    ProcessingMode: Str(args, "processingMode") ?? "verbatim",
                    SourceAnchorKind: anchorKind,
                    SourceAnchorValue: anchorValue,
                    AnchorVerified: anchorVerified,
                    ClientId: context.ClientId,
                    IdempotencyKey: context.IdempotencyKey);

                var result = await notes.CaptureAsync(request, ct);
                if (result.Success && StrList(args, "topics") is { Count: > 0 } topics)
                {
                    // After the rewrite, never before it: the references are
                    // appended to the stored text, so the processor cannot drop them.
                    await notes.LinkTopicsAsync(topics, [result.Value!.Id], ct);
                }

                return NoteResult(result);
            })
        {
            // Ask Nostos never advertises the book: the app knows the open book
            // or asks the user (AssistantCapturePolicy), and a model told it may
            // pass one went and found a book of its own. An MCP client has no
            // open book, so there the book is an explicit, required argument.
            McpSummary = "Saves the user's own thought, observation or quote as a note on one book in their Nostos library. Use it only when the user asks you to keep something. Pass the book's id from a Nostos result; never guess one. To save a quote the user names by its first and last words, find it with book_text_find_quote first and pass its quoteRef instead of the words.",
            McpParametersJsonSchema = """
            {
              "type": "object",
              "properties": {
                "bookId": { "type": "string", "format": "uuid", "description": "The id of the book the note belongs to, from a Nostos tool result. Required." },
                "content": { "type": "string", "description": "The user's own words for the note, exactly as they said or wrote them, without your instructions or paraphrase." },
                "selectedText": { "type": "string", "description": "A passage quoted from the book itself, stored as the quotation exactly as given. Only text the user or a Nostos result gave you." },
                "quoteRef": { "type": "string", "description": "The quoteRef book_text_find_quote returned for the passage. Nostos stores that passage exactly as the book has it; do not pass selectedText with it." },
                "wholeBook": { "type": "boolean", "description": "True when the thought is about the book as a whole rather than one place in it." },
                "topics": { "type": "array", "items": { "type": "string" }, "description": "Up to five topic names the thought is plainly about. Prefer the exact names of topics that already exist." }
              },
              "required": ["bookId"],
              "additionalProperties": true
            }
            """,
        },

        new AssistantCapability(
            "notes_rewrite_capture",
            AssistantTrustClass.Act,
            AssistantCapabilityCategory.Capture,
            "Rewrites a note saved earlier in this conversation into a tidier, more coherent version when the user asks for that afterwards (\"clean that up\", \"rephrase it\"). Their exact words stay with the note as the original. Only for a note this conversation captured.",
            """
            {
              "type": "object",
              "properties": {
                "noteId": { "type": "string", "format": "uuid", "description": "The id of the note this conversation captured. Required." },
                "topics": { "type": "array", "items": { "type": "string" }, "description": "Up to five topic names the thought is plainly about. Prefer the exact names of topics that already exist." }
              },
              "required": ["noteId"],
              "additionalProperties": true
            }
            """,
            async (context, args, ct) =>
            {
                if (Id(args, "noteId") is not { } noteId)
                {
                    return Invalid("'noteId' is required.");
                }

                NoteCommandResult<NoteDto> result;
                try
                {
                    result = await notes.RewriteCaptureAsync(noteId, context.ClientId ?? string.Empty, ct);
                }
                catch (Exception ex) when (ex is LlmException or AiUsageException)
                {
                    // The rewrite's own provider call failed or was refused. The
                    // note keeps its words; the turn reports the failure instead
                    // of losing the whole turn to an exception.
                    return AssistantToolResult.Fail(
                        ex is AiUsageException usage ? usage.Code : ((LlmException)ex).Code,
                        "The note could not be rewritten right now. It keeps its current words.");
                }

                if (result.Success && StrList(args, "topics") is { Count: > 0 } topics)
                {
                    await notes.LinkTopicsAsync(topics, [noteId], ct);
                }

                return NoteResult(result);
            }),

        // ------------------------------------------------------------------
        // Act: a normal user-requested write that runs inside the tool loop.
        // Library organisation is staged instead (AssistantCapabilities.Changes).
        // ------------------------------------------------------------------

        new AssistantCapability(
            "notes_link_existing_topic",
            AssistantTrustClass.Act,
            AssistantCapabilityCategory.Organization,
            "Links a note to an existing topic. Never creates a topic.",
            """
            {
              "type": "object",
              "properties": {
                "noteId": { "type": "string", "format": "uuid", "description": "The id of the note to link. Required." },
                "topicId": { "type": "string", "format": "uuid", "description": "The id of an existing topic to link the note to. Never invent one; find it with topics_list or topics_search. Required." }
              },
              "required": ["noteId", "topicId"],
              "additionalProperties": true
            }
            """,
            async (context, args, ct) =>
            {
                if (Id(args, "noteId") is not { } noteId || Id(args, "topicId") is not { } topicId)
                {
                    return Invalid("'noteId' and 'topicId' are required.");
                }

                var result = await notes.LinkToExistingTopicAsync(noteId, topicId, ct);
                return NoteResult(result);
            }),
    ];
}
