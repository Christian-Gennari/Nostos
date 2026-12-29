using Microsoft.Extensions.DependencyInjection;
using Nostos.Backend.Data.Interfaces;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Mobile;
using Nostos.Backend.Services.Ruelle;
using Nostos.Shared.Dtos;

namespace Nostos.Backend.Endpoints;

/// <summary>
/// Additive <c>/mobile/v1</c> topic and topic-kind write routes. The topic
/// repository is resolved inside <see cref="IMobileOwnerScopeRunner"/> for the
/// device token's owner; merge, rename-into-existing, note-text rewrite and
/// deletion tombstones stay in the repository the web routes already call.
/// </summary>
internal static class MobileTopicWriteEndpoints
{
    internal static void MapMobileTopicWriteRoutes(this RouteGroupBuilder group)
    {
        // Literal segment registered before /topics/{topicId}.
        group.MapPut("/topics/kind", async (
            MobileSetTopicsKindRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                var outcome = await repo.SetTopicsKindAsync(
                    request.TopicIds ?? [],
                    request.KindId,
                    TopicKindSources.Reader,
                    token);
                if (TopicsEndpoints.SetTopicsKindError(outcome) is { } error)
                    return MobileWriteResults.Error(error.StatusCode, error.Message);

                var ids = (request.TopicIds ?? []).Distinct().ToList();
                var topics = await repo.GetByIdsAsync(ids, token);
                var byId = topics.ToDictionary(topic => topic.Id);
                var now = DateTime.UtcNow;
                var response = ids
                    .Where(byId.ContainsKey)
                    .Select(id => ToRuelleTopicDto(byId[id], now))
                    .ToList();
                return Results.Ok(new MobileTopicsResponse(response));
            }, ct);
        });

        group.MapPut("/topics/{topicId}", async (
            string topicId,
            MobileTopicRenameRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(topicId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid topic id");
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");
            if (TopicsEndpoints.RenameValidationError(request.Name) is { } validation)
                return CompanionProtocolEndpoints.BadRequest(validation);

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                var topic = await repo.RenameAsync(id, request.Name!.Trim(), token);
                if (topic is null)
                    return CompanionProtocolEndpoints.NotFound("topic not found");

                var now = DateTime.UtcNow;
                return Results.Ok(new MobileTopicMutationResponse(
                    ToRuelleTopicDto(topic, now),
                    topic.Id != id ? topic.Id.ToString("D") : null));
            }, ct);
        });

        group.MapPost("/topics/{topicId}/merge", async (
            string topicId,
            MobileTopicMergeRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(topicId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid topic id");
            if (request?.TargetId is not { } targetId || targetId == Guid.Empty)
                return CompanionProtocolEndpoints.BadRequest("target_id is required");
            if (TopicsEndpoints.MergeValidationError(id, targetId) is { } validation)
                return CompanionProtocolEndpoints.BadRequest(validation);

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                var topic = await repo.MergeAsync(id, targetId, token);
                if (topic is null)
                    return CompanionProtocolEndpoints.NotFound("topic not found");

                var now = DateTime.UtcNow;
                return Results.Ok(new MobileTopicMutationResponse(
                    ToRuelleTopicDto(topic, now),
                    topic.Id.ToString("D")));
            }, ct);
        });

        group.MapPut("/topics/{topicId}/description", async (
            string topicId,
            MobileTopicDescriptionRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(topicId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid topic id");
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");
            if (TopicsEndpoints.DescriptionValidationError(request.Description) is { } validation)
                return CompanionProtocolEndpoints.BadRequest(validation);

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                var topic = await repo.SetDescriptionAsync(id, request.Description, token);
                if (topic is null)
                    return CompanionProtocolEndpoints.NotFound("topic not found");

                return Results.Ok(new MobileTopicMutationResponse(
                    ToRuelleTopicDto(topic, DateTime.UtcNow),
                    MergedInto: null));
            }, ct);
        });

        group.MapDelete("/topics/{topicId}", async (
            string topicId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(topicId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid topic id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                await repo.DeleteAsync(id, token);
                return Results.NoContent();
            }, ct);
        });

        group.MapPost("/topic-kinds", async (
            MobileCreateTopicKindRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                var result = await repo.CreateKindAsync(
                    request.Name ?? string.Empty,
                    request.ColorKey ?? string.Empty,
                    token);
                return result.Status switch
                {
                    TopicKindMutationStatus.Success => Results.Created(
                        $"{MobileProtocolEndpoints.Route}/topic-kinds/{result.Kind!.Id:D}",
                        ToRuelleKind(result.Kind!)),
                    TopicKindMutationStatus.LimitReached => MobileWriteResults.Error(
                        StatusCodes.Status422UnprocessableEntity,
                        result.ErrorMessage!),
                    TopicKindMutationStatus.Conflict => MobileWriteResults.Error(
                        StatusCodes.Status409Conflict,
                        result.ErrorMessage!),
                    _ => MobileWriteResults.Error(
                        StatusCodes.Status400BadRequest,
                        result.ErrorMessage ?? "invalid topic kind"),
                };
            }, ct);
        });

        // Literal segment registered before /topic-kinds/{kindId}.
        group.MapPut("/topic-kinds/order", async (
            MobileReorderTopicKindsRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                var result = await repo.ReorderKindsAsync(request.Ids, token);
                if (result.Status == TopicKindReorderStatus.Conflict)
                {
                    return MobileWriteResults.Error(
                        StatusCodes.Status409Conflict,
                        result.ErrorMessage ?? "The order must list every topic kind exactly once.");
                }

                var kinds = await repo.GetAllKindsAsync(token);
                return Results.Ok(new MobileTopicKindsResponse(
                    kinds.Select(ToRuelleKind).ToList()));
            }, ct);
        });

        group.MapPut("/topic-kinds/{kindId}", async (
            string kindId,
            MobileUpdateTopicKindRequest? request,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(kindId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid topic kind id");
            if (request is null)
                return CompanionProtocolEndpoints.BadRequest("request body is required");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                var result = await repo.UpdateKindAsync(
                    id,
                    request.Name,
                    request.ColorKey,
                    request.SortOrder,
                    request.SwapColor,
                    token);
                switch (result.Status)
                {
                    case TopicKindMutationStatus.NotFound:
                        return CompanionProtocolEndpoints.NotFound("topic kind not found");
                    case TopicKindMutationStatus.Conflict:
                        return MobileWriteResults.Error(
                            StatusCodes.Status409Conflict,
                            result.ErrorMessage ?? "topic kind conflict");
                    case TopicKindMutationStatus.InvalidInput:
                        return MobileWriteResults.Error(
                            StatusCodes.Status400BadRequest,
                            result.ErrorMessage ?? "invalid topic kind");
                }

                var kinds = await repo.GetAllKindsAsync(token);
                return Results.Ok(new MobileTopicKindsResponse(
                    kinds.Select(ToRuelleKind).ToList()));
            }, ct);
        });

        group.MapDelete("/topic-kinds/{kindId}", async (
            string kindId,
            HttpContext http,
            IMobileOwnerScopeRunner scopes,
            CancellationToken ct) =>
        {
            if (!Guid.TryParse(kindId, out var id))
                return CompanionProtocolEndpoints.BadRequest("invalid topic kind id");

            var ownerKey = CompanionProtocolEndpoints.OwnerOf(http);
            return await scopes.RunAsync(ownerKey, async (sp, token) =>
            {
                var repo = sp.GetRequiredService<ITopicRepository>();
                await repo.DeleteKindAsync(id, token);
                return Results.NoContent();
            }, ct);
        });
    }

    private static RuelleTopicDto ToRuelleTopicDto(TopicModel topic, DateTime now) =>
        new(
            TopicId: topic.Id.ToString("D"),
            Name: topic.Topic,
            NormalizedName: string.IsNullOrEmpty(topic.NormalizedName)
                ? TopicModel.NormalizeName(topic.Topic)
                : topic.NormalizedName,
            Description: topic.Description,
            KindId: topic.KindId?.ToString("D"),
            KindSource: topic.KindSource,
            UpdatedAt: RuelleSyncService.FormatUtc(now),
            Deleted: false);

    private static RuelleTopicDto ToRuelleTopicDto(TopicDto topic, DateTime now) =>
        new(
            TopicId: topic.Id.ToString("D"),
            Name: topic.Name,
            NormalizedName: TopicModel.NormalizeName(topic.Name),
            Description: topic.Description,
            KindId: topic.KindId?.ToString("D"),
            KindSource: topic.KindSource,
            UpdatedAt: RuelleSyncService.FormatUtc(now),
            Deleted: false);

    private static RuelleTopicKindDto ToRuelleKind(TopicKindDto kind) =>
        new(
            KindId: kind.Id.ToString("D"),
            Name: kind.Name,
            NormalizedName: TopicKindModel.NormalizeName(kind.Name),
            ColorKey: kind.ColorKey,
            SortOrder: kind.SortOrder);
}
