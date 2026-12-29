using System.Security.Cryptography;
using System.Text;

namespace Nostos.Backend.Integrations.Mcp;

/// <summary>
/// The short-lived permissions behind <c>send_book_file</c> (issue #2043): each
/// one lets whoever holds its key send the bytes of one named file, for one
/// book of one account, and nothing else. The key is handed out once and kept
/// here only as a hash. They live in memory: after a restart the app asks for a
/// new one, and the bytes already staged still count.
/// </summary>
internal sealed class McpBookFileTickets(TimeProvider? clock = null)
{
    /// <summary>How long after it was issued a transfer may start.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(30);

    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly Lock _gate = new();
    private readonly Dictionary<string, Ticket> _tickets = new(StringComparer.Ordinal);

    public sealed record Ticket(
        string Id,
        string OwnerKey,
        Guid BookId,
        McpBookFileStaging.StagedMeta File,
        DateTimeOffset ExpiresAt,
        byte[] KeyHash);

    /// <summary>Issues a ticket; an earlier one for the same book stops working.</summary>
    public (Ticket Ticket, string Key) Issue(string ownerKey, Guid bookId, McpBookFileStaging.StagedMeta file)
    {
        var key = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24));
        var now = _clock.GetUtcNow();
        var ticket = new Ticket(
            Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(8)),
            ownerKey, bookId, file, now + Lifetime, Hash(key));
        lock (_gate)
        {
            RemoveWhere(other => other.ExpiresAt <= now || IsFor(other, ownerKey, bookId));
            _tickets[ticket.Id] = ticket;
        }

        return (ticket, key);
    }

    /// <summary>The live ticket with this id and key, or null: an unknown id, a wrong key and an expired one look the same.</summary>
    public Ticket? Find(string id, string? key)
    {
        if (string.IsNullOrEmpty(key))
            return null;
        Ticket? ticket;
        lock (_gate)
            _tickets.TryGetValue(id, out ticket);
        return ticket is not null
            && ticket.ExpiresAt > _clock.GetUtcNow()
            && CryptographicOperations.FixedTimeEquals(ticket.KeyHash, Hash(key))
                ? ticket
                : null;
    }

    /// <summary>Ends the ticket of a book whose file is attached.</summary>
    public void Revoke(string ownerKey, Guid bookId)
    {
        lock (_gate)
            RemoveWhere(ticket => IsFor(ticket, ownerKey, bookId));
    }

    private void RemoveWhere(Func<Ticket, bool> match)
    {
        foreach (var id in _tickets.Values.Where(match).Select(ticket => ticket.Id).ToList())
            _tickets.Remove(id);
    }

    private static bool IsFor(Ticket ticket, string ownerKey, Guid bookId) =>
        ticket.BookId == bookId && string.Equals(ticket.OwnerKey, ownerKey, StringComparison.Ordinal);

    private static byte[] Hash(string key) => SHA256.HashData(Encoding.UTF8.GetBytes(key));
}
