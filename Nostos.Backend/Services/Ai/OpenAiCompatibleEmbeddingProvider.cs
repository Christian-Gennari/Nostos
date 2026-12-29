using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Nostos.Product.Services.Ai;

namespace Nostos.Backend.Services.Ai;

/// <summary>
/// SelfHosted BYOK embeddings against any OpenAI-compatible
/// <c>POST {BaseUrl}/embeddings</c> route (Vercel AI Gateway, OpenAI,
/// Ollama, vLLM, …).
///
/// The endpoint, model and credential are read at call time from the EFFECTIVE
/// configuration — the override stored in Settings → AI when set, otherwise the
/// appsettings/environment fallback. A key, when present, is attached only to
/// the outbound request and omits the Authorization header when blank for a
/// keyless local server: it is never logged or returned. A single send, no
/// retry loop; a failed call is a typed <see cref="EmbeddingException"/>.
/// </summary>
public sealed class OpenAiCompatibleEmbeddingProvider(
    IHttpClientFactory httpClientFactory,
    IAiProviderConfigResolver config,
    ILogger<OpenAiCompatibleEmbeddingProvider> logger) : IEmbeddingProvider
{
    /// <summary>Name of the registered <see cref="IHttpClientFactory"/> client.</summary>
    public const string HttpClientName = "embedding-openai-compatible";

    public async Task<string?> GetActiveModelAsync(CancellationToken ct = default)
    {
        var effective = await config.GetEffectiveEmbeddingAsync(ct);
        return effective.IsAvailable ? effective.Model : null;
    }

    public async Task<EmbeddingBatch> EmbedAsync(
        IReadOnlyList<string> inputs,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(inputs);
        if (inputs.Count == 0)
        {
            throw new ArgumentException("At least one input is required.", nameof(inputs));
        }

        var effective = await config.GetEffectiveEmbeddingAsync(ct);
        if (!effective.IsAvailable)
        {
            throw EmbeddingException.NotConfigured();
        }

        // The model id is sent verbatim: gateway prefixes such as `alibaba/`
        // are load-bearing.
        var body = OpenAiCompatibleEmbeddings.BuildRequestBody(effective.Model, inputs);

        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            OpenAiCompatibleEmbeddings.BuildUri(effective.BaseUrl))
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };
        if (!string.IsNullOrWhiteSpace(effective.ApiKey))
        {
            request.Headers.Authorization =
                new AuthenticationHeaderValue("Bearer", effective.ApiKey.Trim());
        }

        var client = httpClientFactory.CreateClient(HttpClientName);

        HttpResponseMessage response;
        try
        {
            // Buffered so the client timeout covers the body too, and a
            // dropped connection mid-body is a provider failure (#1466).
            response = await client.SendAsync(request, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (HttpRequestException ex)
        {
            throw EmbeddingException.ProviderFailure($"the endpoint could not be reached ({ex.Message})");
        }
        catch (TaskCanceledException)
        {
            throw EmbeddingException.TimedOut();
        }

        using (response)
        {
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            {
                throw EmbeddingException.PermissionDenied();
            }

            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                throw EmbeddingException.RateLimited();
            }

            if (!response.IsSuccessStatusCode)
            {
                var detail = await ProviderErrorDetail.ReadAsync(response, ct);
                throw EmbeddingException.ProviderFailure(
                    $"HTTP {(int)response.StatusCode}{(detail is null ? string.Empty : $": {detail}")}");
            }

            var responseBody = await response.Content.ReadAsStringAsync(ct);
            var batch = OpenAiCompatibleEmbeddings.ParseResponse(
                responseBody,
                effective.Model,
                inputs.Count);

            // Deliberately no input text and no credential in this line.
            logger.LogDebug(
                "Embedded {Count} input(s) with model {Model}: {Dimensions} dimensions, {Tokens} token(s).",
                batch.Vectors.Count,
                effective.Model,
                batch.Vectors[0].Length,
                batch.TotalTokens);

            // Stored vectors are keyed by the CONFIGURED id, not whatever alias
            // the provider echoes back, so "is this chunk embedded with the
            // active model" stays a stable comparison.
            return batch with { Model = effective.Model };
        }
    }
}
