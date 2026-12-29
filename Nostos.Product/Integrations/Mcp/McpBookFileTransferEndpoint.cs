using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Routing;
using Nostos.Backend.Middleware;

namespace Nostos.Backend.Integrations.Mcp;

/// <summary>
/// Where an app sends the bytes of a file it announced with
/// <c>send_book_file</c> (issue #2043). An agent never sees its connection's
/// token, so the request carries the ticket's own key instead, in a header
/// because addresses end up in logs. It only fills the staging file: it never
/// opens the library, and attaching the file takes a second, signed-in tool
/// call. A dropped transfer keeps what arrived, and <c>Content-Range</c> (what
/// <c>curl -C</c> sends) continues it.
/// </summary>
internal static class McpBookFileTransferEndpoint
{
    public const string BasePath = NostosMcp.Path + "/files";
    public const string KeyHeader = "Nostos-File-Key";

    private const int BufferBytes = 81920;

    public static RouteHandlerBuilder Map(IEndpointRouteBuilder endpoints) =>
        endpoints.MapPut(BasePath + "/{ticketId}", ReceiveAsync)
            .AllowAnonymous()
            .ExcludeFromDescription()
            .WithMetadata(new LibraryMaintenanceMemorySafe());

    private static async Task<IResult> ReceiveAsync(
        string ticketId,
        HttpContext context,
        McpBookFileTickets tickets,
        McpBookFileStaging staging)
    {
        var request = context.Request;
        var ct = context.RequestAborted;
        context.Response.Headers.CacheControl = "no-store";

        var ticket = tickets.Find(ticketId, request.Headers[KeyHeader].ToString());
        if (ticket is null)
            return Answer(StatusCodes.Status404NotFound, "This upload address is not valid or has expired. Call send_book_file again for a new one.");

        var total = ticket.File.TotalBytes;
        if (!TryReadStart(request, total, out var start))
            return Answer(StatusCodes.Status400BadRequest, "The Content-Range header does not fit this file.");

        McpBookFileStaging.StagedUpload? staged;
        try
        {
            staged = staging.TryOpen(ticket.OwnerKey, ticket.BookId);
        }
        catch (IOException)
        {
            return Answer(StatusCodes.Status409Conflict, "This file is already being received. Wait until that transfer ends.");
        }

        using (staged)
        {
            if (staged is null || staged.ReadMeta() != ticket.File)
                return Answer(StatusCodes.Status409Conflict, "Nostos is no longer waiting for this file. Call send_book_file again.");

            // Without a range the whole file is sent, also after a dropped try.
            if (start != 0 && start != staged.Received)
                return Answer(StatusCodes.Status409Conflict, $"Nostos has {staged.Received} of {total} bytes. Continue from byte {staged.Received}.");
            if (request.ContentLength is { } declared && declared != total - start)
                return Answer(StatusCodes.Status400BadRequest, $"The file must have exactly {total} bytes, as announced. Nothing was saved.");

            var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if (limit is { IsReadOnly: false })
                limit.MaxRequestBodySize = total - start + 1;

            staged.Stream.SetLength(start);
            staged.Stream.Position = start;
            var buffer = new byte[BufferBytes];
            var received = start;
            while (true)
            {
                var read = await request.Body.ReadAsync(buffer, ct);
                if (read == 0)
                    break;
                if (received + read > total)
                {
                    staged.Stream.SetLength(0);
                    return Answer(StatusCodes.Status400BadRequest, $"The file has more than the {total} bytes that were announced. Nothing was saved.");
                }

                try
                {
                    await staged.Stream.WriteAsync(buffer.AsMemory(0, read), ct);
                }
                catch (IOException)
                {
                    staged.Stream.SetLength(received);
                    return Answer(StatusCodes.Status507InsufficientStorage, "There is not enough free storage on the Nostos server for this file.");
                }

                received += read;
            }

            await staged.Stream.FlushAsync(ct);
            return received == total
                ? Answer(StatusCodes.Status200OK, "Nostos has the whole file. Call send_book_file again with the same arguments to attach it to the book.")
                : Answer(StatusCodes.Status400BadRequest, $"Nostos has {received} of {total} bytes. Call send_book_file again to continue.");
        }
    }

    /// <summary>The first byte sent: 0 without a range, otherwise a range that runs to the end of the file.</summary>
    private static bool TryReadStart(HttpRequest request, long total, out long start)
    {
        start = 0;
        if (!request.Headers.ContainsKey("Content-Range"))
            return true;
        var range = request.GetTypedHeaders().ContentRange;
        if (range is not { From: { } from, To: { } to, Length: { } length }
            || length != total
            || to != total - 1)
        {
            return false;
        }

        start = from;
        return true;
    }

    private static IResult Answer(int status, string message) =>
        Results.Text(message + "\n", "text/plain", statusCode: status);
}
