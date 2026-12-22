/**
 * Wire shapes for the companion device management API (`/api/carrel`).
 *
 * The Carrel and Ruelle sync protocols themselves live under `/carrel/v1` and
 * `/ruelle/v1` and speak directly to paired devices; these endpoints are the
 * signed-in web app's pairing approval and Settings → Companions surfaces.
 */

export type CompanionKind = 'carrel' | 'ruelle' | 'mobile';

export interface CarrelPendingPairing {
  readonly code: string;
  readonly deviceName: string;
  readonly expiresAt: string;
  readonly companion?: CompanionKind;
}

export interface CarrelPairingApproved {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly companion?: CompanionKind;
}

export interface CarrelDevice {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly companion?: CompanionKind;
}

export interface CarrelDeviceList {
  readonly devices: CarrelDevice[];
}

/**
 * Resolves a companion kind from an API payload, falling back gracefully for
 * devices paired before companion tagging existed.
 */
export function resolveCompanionKind(
  companion: CompanionKind | string | null | undefined,
  deviceName?: string | null,
): CompanionKind {
  if (companion === 'ruelle') return 'ruelle';
  if (companion === 'mobile') return 'mobile';
  if (companion === 'carrel') return 'carrel';
  if (deviceName && /(ruelle|kobo)/i.test(deviceName)) return 'ruelle';
  return 'carrel';
}
