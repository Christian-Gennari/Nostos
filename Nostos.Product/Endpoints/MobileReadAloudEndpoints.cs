using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Services.Mobile;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1/read-aloud</c> routes for the paired phone. Both
/// routes call the same read-aloud rules as the web endpoint inside
/// <see cref="IMobileOwnerScopeRunner"/>, so the provider, access policy and
/// usage accounting resolve for the device token's owner. Status fields are
/// snake_case; speech returns the web route's audio bytes and content type,
/// and a failure carries the web route's status and stable code in the phone's
/// <c>{error, code}</c> envelope.
/// </summary>
internal static class MobileReadAloudEndpoints
{
    internal static void MapMobileReadAloudRoutes(this RouteGroupBuilder group)
    {
        group.MapGet("/read-aloud/status", async (
            string? language,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var status = await ReadAloudEndpoints.GetStatusAsync(
                    language,
                    sp,
                    sp.GetRequiredService<IAiAccessPolicy>(),
                    token);
                return Results.Ok(new MobileReadAloudStatusResponse(
                    status.Available,
                    status.Managed,
                    status.DefaultVoice,
                    status.Voices
                        .Select(voice => new MobileReadAloudVoiceDto(voice.Id, voice.Name, voice.Language))
                        .ToList(),
                    status.MaxCharacters,
                    status.Reason));
            }, ct);
        });

        group.MapPost("/read-aloud/speech", async (
            MobileReadAloudSpeechRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var outcome = await ReadAloudEndpoints.SynthesizeSpeechAsync(
                    new ReadAloudEndpoints.ReadAloudSpeechBody(
                        request?.Text,
                        request?.Voice,
                        request?.Language),
                    sp,
                    sp.GetRequiredService<IAiAccessPolicy>(),
                    sp.GetRequiredService<IAiUsageAccountingService>(),
                    token);
                if (outcome.Succeeded)
                    return Results.Bytes(outcome.Audio!.Audio, outcome.Audio.ContentType);

                return Results.Json(
                    new MobileReadAloudErrorResponse(
                        outcome.ErrorMessage ?? outcome.ErrorCode ?? "read aloud failed",
                        outcome.ErrorCode ?? ReadAloudErrorCodes.Provider),
                    statusCode: outcome.StatusCode);
            }, ct);
        });
    }
}
