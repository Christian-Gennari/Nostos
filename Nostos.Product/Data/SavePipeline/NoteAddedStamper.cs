using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Nostos.Backend.Data.Models;

namespace Nostos.Backend.Data.SavePipeline;

/// <summary>
/// Records when a note entered this library (issue #2001). An importer keeps
/// the source date in <see cref="NoteModel.CreatedAt"/>, so a paired device
/// whose cursor is newer than that date needs this server-receive watermark
/// to receive the note. A value already set by a caller (the portable restore
/// uses its clock) is kept, so a rebuilt candidate stays byte-identical.
/// </summary>
internal static class NoteAddedStamper
{
    public static void Stamp(ChangeTracker changeTracker)
    {
        DateTime? now = null;
        foreach (var entry in changeTracker.Entries<NoteModel>())
        {
            if (entry.State is not EntityState.Added)
                continue;

            var note = entry.Entity;
            if (note.AddedAt is not null)
                continue;

            note.AddedAt = now ??= DateTime.UtcNow;
        }
    }
}
