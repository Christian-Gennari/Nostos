using System.Text.Json.Serialization;
using Nostos.Backend.Data.Models;
using Nostos.Product.BookText;

namespace Nostos.Product.Alignment;

/// <summary>
/// Stable schema and versioning constants for regeneratable dense sync maps.
/// </summary>
public static class SyncMapSchema
{
    public const int CurrentVersion = 1;
    public const string CurrentGeneratorVersion = "nostos-sync-v1";
    public const string FileName = "sync-map-v1.json.gz";
}

/// <summary>
/// Stable identifiers for PDF sync map cues. PDF cues keep the existing
/// normalized resource-offset contract with <c>SpineIndex</c> carrying the
/// zero-based physical page index and <c>ResourceHref</c> this sentinel, and
/// also expose explicit PDF anchoring fields (<c>PageIndex</c>,
/// <c>NormalizedOffset</c>, <c>AnchorText</c>).
/// </summary>
public static class PdfSyncFormat
{
    public const string ResourceHref = "pdf-page";
}

/// <summary>
/// One aligned sentence cue mapping an audio time span to a normalized EPUB
/// resource span (compatible with <c>rangeForNormalizedResourceSpan</c>).
/// For PDF editions the span is a normalized page offset with explicit
/// <see cref="PageIndex"/>, <see cref="NormalizedOffset"/> and
/// <see cref="AnchorText"/> anchoring metadata.
/// </summary>
public sealed record SyncMapCue(
    long StartMs,
    long EndMs,
    int SpineIndex,
    string ResourceHref,
    int StartOffset,
    int EndOffset,
    int GlobalStartOffset,
    int GlobalEndOffset,
    double Confidence,
    int? PageIndex = null,
    int? NormalizedOffset = null,
    string? AnchorText = null);

/// <summary>
/// An audio interval without aligned text cues (narrator intro/outro,
/// skipped chapter, music, or pending chunks in a partial map).
/// </summary>
public sealed record SyncMapGap(
    long StartMs,
    long EndMs,
    string Reason);

/// <summary>
/// Serialized dense sync map document stored gzipped per (text, audio) pair.
/// </summary>
public sealed record SyncMapDocument(
    int Version,
    Guid TextBookId,
    Guid AudioBookId,
    string TextRevision,
    string AudioRevision,
    string GeneratorVersion,
    bool IsPartial,
    double TotalAudioSeconds,
    double CoverageRatio,
    IReadOnlyList<SyncMapCue> Cues,
    IReadOnlyList<SyncMapGap> Gaps,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    SyncMapResumeState? Resume = null);

/// <summary>
/// The transcript behind a partial map, stored with it so an interrupted run
/// (provider rate limit, deploy, restart) continues where it stopped instead of
/// paying for the whole audiobook again. Host-internal: it is dropped from the
/// finished map and never served to a client.
/// </summary>
/// <param name="ChunkSeconds">Chunk length the indexes refer to.</param>
/// <param name="CompletedChunks">Indexes of the chunks already transcribed.</param>
/// <param name="Tokens">Space-separated <c>value startMs endMs</c> triples.</param>
public sealed record SyncMapResumeState(
    double ChunkSeconds,
    IReadOnlyList<int> CompletedChunks,
    string Tokens);

/// <summary>
/// Incremental progress emitted by an <see cref="ISyncMapGenerator"/>.
/// </summary>
public sealed record SyncMapProgressUpdate(
    int CompletedChunks,
    int TotalChunks,
    SyncMapDocument? Snapshot);

/// <summary>
/// Inputs passed to an <see cref="ISyncMapGenerator"/> for one alignment run.
/// </summary>
public sealed record SyncMapGenerationContext(
    EBookModel TextBook,
    AudioBookModel AudioBook,
    AlignmentDocumentSnapshot TextSnapshot,
    string TextRevision,
    string AudioRevision,
    double TotalAudioSeconds,
    double? PriorityAudioSeconds,
    int? PrioritySpineIndex,
    Func<CancellationToken, Task<double?>>? GetCurrentPriorityAudioSeconds = null,
    SyncMapResumeState? Resume = null);

/// <summary>
/// Pluggable dense sync-map generator boundary.
/// Default implementation transcribes chunked audio with timestamps and runs
/// pure-C# monotonic forced alignment; hosts may swap in another aligner.
/// </summary>
public interface ISyncMapGenerator
{
    string GeneratorVersion { get; }

    Task<bool> IsAvailableAsync(CancellationToken ct = default);

    /// <summary>
    /// Whether this generator can build a complete sync map locally from the
    /// extracted document alone, without any STT/AI provider (for example an
    /// EPUB carrying valid EPUB 3 Media Overlays).
    /// </summary>
    Task<bool> CanGenerateLocallyAsync(
        AlignmentDocumentSnapshot snapshot,
        CancellationToken ct = default) => Task.FromResult(false);

    Task GenerateAsync(
        SyncMapGenerationContext context,
        Func<SyncMapProgressUpdate, CancellationToken, Task> onProgress,
        CancellationToken ct = default);
}

/// <summary>
/// Host-owned derived storage for gzipped sync map artifacts.
/// Excluded from portable archives and regeneratable at any time.
/// </summary>
public interface IBookSyncArtifactStorage
{
    Task<string> WriteAsync(
        Guid textBookId,
        Guid audioBookId,
        SyncMapDocument document,
        CancellationToken ct = default);

    Task<SyncMapDocument?> ReadAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default);

    Task DeleteAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default);

    Task DeleteForBookAsync(
        Guid bookId,
        CancellationToken ct = default);
}

public sealed class NoOpBookSyncArtifactStorage : IBookSyncArtifactStorage
{
    public Task<string> WriteAsync(
        Guid textBookId,
        Guid audioBookId,
        SyncMapDocument document,
        CancellationToken ct = default) =>
        Task.FromResult(string.Empty);

    public Task<SyncMapDocument?> ReadAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default) =>
        Task.FromResult<SyncMapDocument?>(null);

    public Task DeleteAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default) =>
        Task.CompletedTask;

    public Task DeleteForBookAsync(
        Guid bookId,
        CancellationToken ct = default) =>
        Task.CompletedTask;
}

/// <summary>
/// Wakes an idle in-process sync alignment worker when a pair is queued.
/// </summary>
public sealed class BookSyncWorkSignal
{
    private readonly SemaphoreSlim _signal = new(0, 1);

    public void Signal()
    {
        try
        {
            _signal.Release();
        }
        catch (SemaphoreFullException)
        {
            // One pending wake-up is enough.
        }
    }

    public async Task WaitAsync(TimeSpan timeout, CancellationToken ct)
    {
        if (timeout <= TimeSpan.Zero)
            return;

        using var timer = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var delay = Task.Delay(timeout, timer.Token);
        var signalled = _signal.WaitAsync(timer.Token);
        await Task.WhenAny(delay, signalled).ConfigureAwait(false);
        timer.Cancel();
        ct.ThrowIfCancellationRequested();
    }
}

public sealed record PrepareBookSyncRequest(
    double? PriorityAudioSeconds = null,
    int? PrioritySpineIndex = null,
    bool Force = false);

public sealed record BookSyncStatusResult(
    string Status,
    bool Stale,
    bool SttAvailable,
    int CompletedChunks,
    int TotalChunks,
    int CueCount,
    double CoverageRatio,
    string? ETag,
    string? ErrorCode,
    string? ErrorMessage,
    DateTime? UpdatedAtUtc,
    DateTime? CompletedAtUtc);

public sealed record BookSyncMapResult(
    SyncMapDocument Document,
    string ETag);

/// <summary>
/// Marker service registered by a host that provides durable artifact storage,
/// background processing, and database schema for dense audiobook-to-EPUB text
/// sync. Both <c>GET /api/runtime/capabilities</c> (<c>supportsBookSync</c>)
/// and <c>MapBookSyncEndpoints</c> consult this single registration so hosts
/// without it fail closed (no routes mapped, no DB lookup in alignment
/// fast-path, and no Sync text UI).
/// </summary>
public interface IBookSyncAvailability
{
}

/// <summary>
/// Default marker implementation registered by hosts that enable dense book sync.
/// </summary>
public sealed class BookSyncEnabled : IBookSyncAvailability
{
    public static BookSyncEnabled Instance { get; } = new();

    private BookSyncEnabled()
    {
    }
}

/// <summary>
/// Fast-path lookup into an existing ready/partial sync map so one-shot
/// alignment endpoints can answer without calling STT when covered.
/// </summary>
public interface IBookSyncMapLookup
{
    Task<SyncMapCue?> TryLocateAudioToTextAsync(
        AudioBookModel audio,
        EBookModel text,
        string audioRevision,
        string textRevision,
        double positionSeconds,
        CancellationToken ct = default);

    Task<double?> TryLocateTextToAudioAsync(
        EBookModel text,
        AudioBookModel audio,
        string textRevision,
        string audioRevision,
        int textGlobalOffset,
        CancellationToken ct = default);
}

/// <summary>
/// No-op fast-path lookup used on hosts that do not register
/// <see cref="IBookSyncAvailability"/>. Returns <c>null</c> without querying
/// <c>BookSyncAlignments</c>.
/// </summary>
public sealed class NoOpBookSyncMapLookup : IBookSyncMapLookup
{
    public static NoOpBookSyncMapLookup Instance { get; } = new();

    private NoOpBookSyncMapLookup()
    {
    }

    public Task<SyncMapCue?> TryLocateAudioToTextAsync(
        AudioBookModel audio,
        EBookModel text,
        string audioRevision,
        string textRevision,
        double positionSeconds,
        CancellationToken ct = default) =>
        Task.FromResult<SyncMapCue?>(null);

    public Task<double?> TryLocateTextToAudioAsync(
        EBookModel text,
        AudioBookModel audio,
        string textRevision,
        string audioRevision,
        int textGlobalOffset,
        CancellationToken ct = default) =>
        Task.FromResult<double?>(null);
}

public interface IBookSyncService
{
    Task<BookSyncStatusResult> GetStatusAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        CancellationToken ct = default);

    Task<(BookSyncStatusResult Status, bool Accepted)> PrepareAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        PrepareBookSyncRequest request,
        CancellationToken ct = default);

    Task<BookSyncMapResult?> GetMapAsync(
        EBookModel textBook,
        AudioBookModel audioBook,
        CancellationToken ct = default);

    Task DeleteAsync(
        Guid textBookId,
        Guid audioBookId,
        CancellationToken ct = default);
}
