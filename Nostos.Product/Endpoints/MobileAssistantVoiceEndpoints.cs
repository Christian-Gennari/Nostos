using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Ruelle;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Ask Nostos voice on the paired phone. The route shares
/// <see cref="TranscriptionEndpoints.TranscribeAsync"/> with the web endpoint
/// and runs it inside <see cref="IMobileOwnerScopeRunner"/> so provider
/// credentials, policy and quota resolve for the device token's owner.
/// </summary>
internal static class MobileAssistantVoiceEndpoints
{
    internal static void MapMobileAssistantVoiceRoutes(this RouteGroupBuilder group)
    {
        group.MapPost("/assistant/transcribe", async (
            HttpRequest request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await TranscriptionEndpoints.TranscribeAsync(request, sp, token);
                if (outcome.Succeeded)
                    return Results.Ok(outcome.Response);

                // The shared method returns the same status and message as the
                // web endpoint; the phone gets its own error envelope.
                return Results.Json(
                    new RuelleErrorResponse(outcome.ErrorMessage ?? outcome.ErrorCode ?? "transcription failed"),
                    statusCode: outcome.StatusCode);
            }, ct);
        });
    }
}
