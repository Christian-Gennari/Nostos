using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;

namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Opaque account identifier for the paired-phone sync protocol. A phone keeps
/// unsent notes between pairings and must know whether a new pairing points at
/// the same account, without learning the owner key itself. The identifier is
/// derived from the owner key only, so it stays the same across pairings.
/// </summary>
public static class MobileAccountId
{
    public const string HashPrefix = "nostos:mobile-account:v1:";

    public static string ForOwner(string ownerKey)
    {
        ArgumentNullException.ThrowIfNull(ownerKey);
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(HashPrefix + ownerKey));
        return Base64Url.EncodeToString(hash);
    }
}
