using Nostos.Backend.Services.Notes;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;
using Nostos.Product.Services.PageCapture;

namespace Nostos.Product.Composition;

internal static class NostosBookTextAndAlignmentServices
{
    internal static IServiceCollection AddNostosBookTextServices(
        this IServiceCollection services)
    {
        services.AddSingleton<IBookTextExtractor, PdfBookTextExtractor>();
        services.AddSingleton<IBookTextExtractor, EpubBookTextExtractor>();
        services.TryAddScoped<IBookTextIndex, NoOpBookTextIndex>();
        services.TryAddScoped<IBookDerivedArtifactStorage, NoOpBookTextArtifactStorage>();
        services.TryAddScoped<IBookTextIngestionScheduler, NoOpBookTextIngestionScheduler>();
        services.TryAddScoped<IBookTextLifecycle, BookTextLifecycle>();
        services.AddScoped<BookTextIngestionEngine>();
        // Embeddings are optional: with no host-supplied provider or vector
        // store these fallbacks keep the embedding pass a no-op.
        services.TryAddSingleton<IEmbeddingProvider, NoOpEmbeddingProvider>();
        services.TryAddScoped<IBookTextEmbeddingIndex, NoOpBookTextEmbeddingIndex>();
        services.AddScoped<BookTextEmbeddingEngine>();
        services.TryAddSingleton<EpubChapterCache>();
        services.AddScoped<BookTextChapters>();
        services.AddScoped<IBookTextSearchService, BookTextSearchService>();
        services.AddScoped<IBookTextQuoteFinder, BookTextQuoteFinder>();
        services.AddScoped<IBookTextPageFinder, BookTextPageFinder>();
        services.AddScoped<IPageCaptureService, PageCaptureService>();
        services.TryAddScoped<IBookPassageAnchors, BookPassageAnchors>();
        services.AddScoped<BookTextBackfillService>();

        return services;
    }

    internal static IServiceCollection AddNostosAlignmentServices(
        this IServiceCollection services)
    {
        services.AddSingleton<AlignmentDocumentCache>();
        services.TryAddSingleton<IAlignmentDocumentProvider>(
            sp => sp.GetRequiredService<AlignmentDocumentCache>());
        services.TryAddSingleton<BookSyncWorkSignal>();
        services.TryAddScoped<IAudioClipCutter, FfmpegAudioClipCutter>();
        services.TryAddScoped<ISyncAudioChunkCutter, FfmpegSyncAudioChunkCutter>();
        services.TryAddScoped<IAlignmentAnchorStore, EfAlignmentAnchorStore>();
        services.TryAddScoped<IAlignmentAudioRevisionProvider, AlignmentAudioRevisionProvider>();
        services.TryAddScoped<IAlignmentAudioDurationResolver, FfmpegAlignmentAudioDurationResolver>();
        services.TryAddScoped<IBookSyncArtifactStorage, NoOpBookSyncArtifactStorage>();
        services.TryAddScoped<ISyncMapGenerator, SttSyncMapGenerator>();
        services.AddScoped<BookSyncService>();
        services.TryAddScoped<IBookSyncService>(sp => sp.GetRequiredService<BookSyncService>());
        // Only query BookSyncAlignments on the one-shot alignment fast-path when
        // the host opted into dense book sync; otherwise stay a zero-DB no-op.
        services.TryAddScoped<IBookSyncMapLookup>(sp =>
            sp.GetService<IBookSyncAvailability>() is not null
                ? sp.GetRequiredService<BookSyncService>()
                : NoOpBookSyncMapLookup.Instance);
        services.TryAddScoped<IAlignmentService, AlignmentService>();
        services.TryAddScoped<IAlignmentTranscriber, VoiceAlignmentTranscriber>();

        return services;
    }
}
