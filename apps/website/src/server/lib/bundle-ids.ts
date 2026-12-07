import { env } from "../env";

function parseCsvBundleIds(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/** Earlier APNs bundle IDs kept active during migration, excluding `APNS_BUNDLE_ID`. */
export function legacyApnsBundleIds(): string[] {
  const result: string[] = [];
  for (const id of parseCsvBundleIds(env.LEGACY_APNS_BUNDLE_IDS)) {
    if (id !== env.APNS_BUNDLE_ID && !result.includes(id)) result.push(id);
  }
  return result;
}

/** Primary `APNS_BUNDLE_ID` followed by every unique legacy entry. */
export function allowedApnsBundleIds(): string[] {
  return [env.APNS_BUNDLE_ID, ...legacyApnsBundleIds()];
}

/**
 * Fallback APNs bundle ID for legacy devices whose row has no stored `bundle_id`.
 * Uses the first legacy bundle ID when configured, otherwise `APNS_BUNDLE_ID`.
 */
export function defaultLegacyApnsBundleId(): string {
  return legacyApnsBundleIds()[0] ?? env.APNS_BUNDLE_ID;
}

/** Earlier Sign in with Apple native bundle IDs, excluding `APPLE_SIGN_IN_BUNDLE_ID`. */
export function legacyAppleSignInBundleIds(): string[] {
  const result: string[] = [];
  for (const id of parseCsvBundleIds(env.LEGACY_APPLE_SIGN_IN_BUNDLE_IDS)) {
    if (id !== env.APPLE_SIGN_IN_BUNDLE_ID && !result.includes(id)) result.push(id);
  }
  return result;
}

/** Primary `APPLE_SIGN_IN_BUNDLE_ID` followed by every unique legacy entry. */
export function allowedAppleSignInBundleIds(): string[] {
  return [env.APPLE_SIGN_IN_BUNDLE_ID, ...legacyAppleSignInBundleIds()];
}
