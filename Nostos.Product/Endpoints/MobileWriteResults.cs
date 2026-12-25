using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Ruelle;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Shared error shaping for the additive <c>/mobile/v1</c> write routes: every
/// failure uses the paired-phone <see cref="RuelleErrorResponse"/> envelope and
/// the library status classification the web API already uses.
/// </summary>
internal static class MobileWriteResults
{
    internal static IResult Error(int statusCode, string message) =>
        Results.Json(new RuelleErrorResponse(message), statusCode: statusCode);

    internal static IResult? LibraryError(LibraryCommandResultDto result)
    {
        if (!LibraryHttpMapper.TryGetError(result, out _, out var message, out var status))
            return null;
        return Error(status, message);
    }

    internal static bool IsLibraryError(LibraryCommandResultDto result, string code) =>
        LibraryHttpMapper.TryGetError(result, out var actual, out _, out _)
        && string.Equals(actual, code, StringComparison.Ordinal);
}
