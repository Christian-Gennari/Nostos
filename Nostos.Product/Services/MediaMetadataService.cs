using System.Text.Json;
using ATL; // Library for Audio/Metadata extraction
using Nostos.Backend.Data.Models;
using Nostos.Product.Alignment;

namespace Nostos.Backend.Services;

public class MediaMetadataService
{
    private readonly ILogger<MediaMetadataService> _logger;

    public MediaMetadataService(ILogger<MediaMetadataService> logger)
    {
        _logger = logger;
    }

    /// <summary>
    /// Extracts chapters and duration from the file and updates the BookModel.
    /// Returns true if metadata was successfully updated.
    /// </summary>
    public bool EnrichBookMetadata(BookModel book, string filePath)
    {
        if (!File.Exists(filePath))
        {
            _logger.LogWarning("File not found for metadata extraction: {FilePath}", filePath);
            return false;
        }

        try
        {
            return ApplyMetadata(book, new Track(filePath));
        }
        catch (Exception ex)
        {
            _logger.LogWarning(
                "Metadata extraction failed for book {BookId}; exception type {ExceptionType}. Details suppressed.",
                book.Id,
                ex.GetType().Name);
            // We return false but don't throw, so the upload itself doesn't fail
            return false;
        }
    }

    /// <summary>
    /// Stream-based metadata extraction for provider-neutral storage. ATL can
    /// inspect audio directly from a stream, so remote uploads do not need a
    /// durable local file merely to discover chapters/duration.
    /// </summary>
    public bool EnrichBookMetadata(BookModel book, Stream content) =>
        EnrichBookMetadata(book, content, fileName: null);

    /// <summary>
    /// Stream-based metadata extraction with an optional filename hint so ATL
    /// receives the exact audio MIME type (e.g. <c>audio/mp4</c> for <c>.m4b</c>)
    /// instead of relying solely on stream sniffing.
    /// </summary>
    public bool EnrichBookMetadata(BookModel book, Stream content, string? fileName)
    {
        try
        {
            if (content.CanSeek)
                content.Position = 0;

            var mimeType = ResolveAudioMimeType(fileName);
            var track = mimeType is not null
                ? new Track(content, mimeType)
                : new Track(content);
            return ApplyMetadata(book, track);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(
                "Metadata extraction failed for book {BookId}; exception type {ExceptionType}. Details suppressed.",
                book.Id,
                ex.GetType().Name);
            return false;
        }
    }

    private static string? ResolveAudioMimeType(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
            return null;

        return Path.GetExtension(fileName).ToLowerInvariant() switch
        {
            ".mp3" => "audio/mpeg",
            ".m4b" or ".m4a" or ".mp4" or ".aac" => "audio/mp4",
            ".ogg" or ".oga" => "audio/ogg",
            ".opus" => "audio/opus",
            ".flac" => "audio/flac",
            ".wav" => "audio/wav",
            _ => null,
        };
    }

    private static bool ApplyMetadata(BookModel book, Track track)
    {
        if (track.Chapters != null && track.Chapters.Count > 0)
        {
            var chapters = track
                .Chapters.Select(c => new
                {
                    Title = c.Title,
                    StartTime = c.StartTime / 1000.0,
                })
                .ToList();

            book.FileDetails.ChaptersJson = JsonSerializer.Serialize(chapters);
        }

        if (
            book is AudioBookModel audioBook
            && track.Duration > 0
        )
        {
            // A replacement file's duration is the new file's, not the old
            // file's: timestamp anchors are checked against it (issue #1887).
            audioBook.Duration = AlignmentAudioDuration.FormatSeconds(track.Duration);
        }

        return true;
    }
}
