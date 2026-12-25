using Microsoft.AspNetCore.Http;
using Nostos.Product.Http;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Maps library-domain error envelopes to HTTP Problem Details, mirroring the
/// Library ToHttp convention: invalid_* → 400, *_not_found → 404,
/// the conflict family → 409, everything else → 422.
///
/// The body is <see cref="ApiErrors.Problem"/>: the machine code in
/// <c>title</c> and the reply in <c>detail</c>, no <c>code</c> extension. That
/// is the shape this mapper has always returned; sharing the factory does not
/// change a byte on the wire.
/// </summary>
public static class LibraryHttpMapper
{
    public static bool TryGetError(
        LibraryCommandResultDto envelope,
        out string code,
        out string message,
        out int status)
    {
        code = envelope.Data switch
        {
            LibraryErrorDto e => e.Code,
            LibraryConfirmationErrorDto c => c.Code,
            _ => null,
        } ?? string.Empty;
        message = envelope.Reply;
        if (code.Length == 0)
        {
            status = 0;
            message = string.Empty;
            return false;
        }

        status = code switch
        {
            var c when c.Contains("_not_found", StringComparison.Ordinal) => StatusCodes.Status404NotFound,
            var c when c.StartsWith("invalid_", StringComparison.Ordinal) => StatusCodes.Status400BadRequest,
            var c when c is "identity_conflict" or "duplicate_identifier" or "confirmation_required"
                or "collection_name_conflict" or "collection_cycle" or "collection_has_children"
                or "book_in_use" => StatusCodes.Status409Conflict,
            _ => StatusCodes.Status422UnprocessableEntity,
        };
        return true;
    }

    public static IResult? MapError(LibraryCommandResultDto envelope)
    {
        if (!TryGetError(envelope, out var code, out var message, out var status))
            return null;

        return ApiErrors.Problem(status, code, message);
    }
}
