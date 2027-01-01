namespace Nostos.Backend.Services.Mobile;

/// <summary>
/// Who the paired phone's owner is, for the phone's account menu. Every part is
/// optional: a host answers only what it knows.
/// </summary>
/// <param name="Name">The person's name.</param>
/// <param name="Email">The address the person signs in with.</param>
/// <param name="Plan">The plan name as the person reads it, such as "Pro".</param>
public sealed record MobileAccountProfile(string? Name, string? Email, string? Plan);

/// <summary>
/// Optional host seam for <c>GET /mobile/v1/account</c>. SelfHosted has no
/// accounts and registers nothing, so its answer stays the opaque id alone. A
/// hosted deployment registers an implementation; it is resolved inside
/// <see cref="IMobileOwnerScopeRunner"/> for the device token's owner.
/// </summary>
public interface IMobileAccountProfileProvider
{
    Task<MobileAccountProfile> GetAsync(CancellationToken cancellationToken);
}
