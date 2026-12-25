using System.Collections.Concurrent;
using Nostos.Product.Storage;

namespace Nostos.Backend.Services.Notes;

/// <summary>
/// The chapters of the EPUBs read most recently, kept for the process. The key
/// holds the stored file's own version, so a replaced file is read again.
/// </summary>
public sealed class EpubChapterCache
{
    private const int Capacity = 256;
    private readonly ConcurrentDictionary<string, EpubChapters> _books = new(StringComparer.Ordinal);

    public static string Key(Guid bookId, StoredAssetInfo info) =>
        $"{bookId:N}:{info.EntityTag}:{info.Length}:{info.LastModified.UtcTicks}";

    internal EpubChapters? Get(string key) => _books.GetValueOrDefault(key);

    internal void Set(string key, EpubChapters chapters)
    {
        if (_books.Count >= Capacity)
            _books.Clear();
        _books[key] = chapters;
    }
}
