import { expoClient } from "@better-auth/expo/client";
import type { BetterAuthClientPlugin } from "better-auth";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";
import { useMemo } from "react";
import { AppState, Platform } from "react-native";

/**
 * In development point this at your machine's LAN address so the device or
 * simulator can reach the Hono API, e.g. EXPO_PUBLIC_API_URL=http://192.168.1.20:8787
 */
const DEFAULT_API_URL =
  typeof __DEV__ !== "undefined" && __DEV__ ? "http://localhost:8787" : "https://sidetone.page";
export const API_URL = process.env.EXPO_PUBLIC_API_URL || DEFAULT_API_URL;

const STORAGE_PREFIX = "hark";
const COOKIE_KEY = `${STORAGE_PREFIX}_cookie`;
const SESSION_DATA_KEY = `${STORAGE_PREFIX}_session_data`;
const MIGRATED_KEY = `${STORAGE_PREFIX}_auth_kc_v1`;
const BACKUP_SUFFIX = "__bak";

/**
 * Accessible once the device has been unlocked after reboot so lock-screen
 * notification actions and background wakes can read and refresh the session
 * instead of failing with errSecInteractionNotAllowed.
 */
const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

interface StoredCookieEntry {
  value?: unknown;
  expires?: string | null;
}

/**
 * Better Auth's Expo plugin drops stored cookies locally once their `expires`
 * timestamp passes, even when the server still accepts the session (for
 * example a cookie whose DB row already slid forward). Keep `session_token`
 * entries readable so the server stays authoritative; expired or revoked
 * sessions are cleared by the server's `Max-Age=0` and explicit sign-out writes
 * `{}`. Exported for testing.
 */
export function keepSessionCookieReadable(raw: string): string {
  if (!raw.startsWith("{")) return raw;
  let parsed: Record<string, StoredCookieEntry>;
  try {
    parsed = JSON.parse(raw) as Record<string, StoredCookieEntry>;
  } catch {
    return raw;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return raw;
  let changed = false;
  for (const [name, entry] of Object.entries(parsed)) {
    if (!name.includes("session_token") || !entry || typeof entry !== "object") continue;
    if (entry.expires && new Date(entry.expires).getTime() <= Date.now()) {
      parsed[name] = { ...entry, expires: null };
      changed = true;
    }
  }
  return changed ? JSON.stringify(parsed) : raw;
}

const memoryCache = new Map<string, string | null>();
const migratedKeys = new Set<string>();
const writeChains = new Map<string, Promise<void>>();

/** Serializes Keychain writes per key so async migration swaps cannot reorder. */
function serializeWrite(key: string, task: () => Promise<void>): Promise<void> {
  const previous = writeChains.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  writeChains.set(key, next);
  return next.finally(() => {
    if (writeChains.get(key) === next) writeChains.delete(key);
  });
}
let migratedLoaded = false;
let lastCookieReadLocked = false;
let cachedSessionRaw: string | null = null;
let cachedSessionValue: { user: SessionUser } | null = null;

function readKeychainRaw(key: string): { ok: true; value: string | null } | { ok: false } {
  try {
    const value = SecureStore.getItem(key, KEYCHAIN_OPTIONS);
    if (value !== null) return { ok: true, value };
    const backup = SecureStore.getItem(`${key}${BACKUP_SUFFIX}`, KEYCHAIN_OPTIONS);
    return { ok: true, value: backup };
  } catch {
    return { ok: false };
  }
}

function loadMigratedSet(): void {
  if (migratedLoaded || Platform.OS === "web") return;
  const result = readKeychainRaw(MIGRATED_KEY);
  if (!result.ok) return;
  migratedLoaded = true;
  if (!result.value) return;
  for (const item of result.value.split(",")) {
    if (item) migratedKeys.add(item);
  }
}

/**
 * `expo-secure-store` uses `SecItemUpdate` on duplicate keys, which leaves the
 * old `kSecAttrAccessible` (`WHEN_UNLOCKED`) intact. Once per key while the
 * app is active and unlocked, swap via a backup key so existing installs get
 * `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` without risking data loss on a crash.
 */
async function writeWithAccessibility(key: string, value: string): Promise<void> {
  loadMigratedSet();
  const backupKey = `${key}${BACKUP_SUFFIX}`;
  const needsUpgrade =
    Platform.OS === "ios" &&
    migratedLoaded &&
    !migratedKeys.has(key) &&
    AppState.currentState === "active";

  if (needsUpgrade) {
    SecureStore.setItem(backupKey, value, KEYCHAIN_OPTIONS);
    await SecureStore.deleteItemAsync(key, KEYCHAIN_OPTIONS);
    SecureStore.setItem(key, value, KEYCHAIN_OPTIONS);
    await SecureStore.deleteItemAsync(backupKey, KEYCHAIN_OPTIONS).catch(() => {});
    migratedKeys.add(key);
    try {
      SecureStore.setItem(MIGRATED_KEY, [...migratedKeys].join(","), KEYCHAIN_OPTIONS);
    } catch {
      // Best effort: the key itself already has the new accessibility.
    }
    return;
  }

  await SecureStore.setItemAsync(key, value, KEYCHAIN_OPTIONS);
  await SecureStore.deleteItemAsync(backupKey, KEYCHAIN_OPTIONS).catch(() => {});
}

const authStorage = {
  getItem(key: string): string | null {
    // Fast path: once read or written in this process, avoid blocking the JS
    // thread with synchronous iOS Keychain IPC on every API call and render.
    if (memoryCache.has(key)) {
      const cached = memoryCache.get(key) ?? null;
      return key === COOKIE_KEY && cached ? keepSessionCookieReadable(cached) : cached;
    }
    const result = readKeychainRaw(key);
    if (!result.ok) {
      if (key === COOKIE_KEY) lastCookieReadLocked = true;
      return null;
    }
    if (key === COOKIE_KEY) lastCookieReadLocked = false;
    memoryCache.set(key, result.value);
    if (key === COOKIE_KEY && result.value) {
      return keepSessionCookieReadable(result.value);
    }
    return result.value;
  },
  async setItem(key: string, value: string): Promise<void> {
    memoryCache.set(key, value);
    if (key === COOKIE_KEY) lastCookieReadLocked = false;
    await serializeWrite(key, () => writeWithAccessibility(key, value));
    // Upgrade the cookie item on the first active session-data write too, so
    // an existing install whose cookie was not re-issued yet is migrated immediately.
    if (
      key === SESSION_DATA_KEY &&
      Platform.OS === "ios" &&
      migratedLoaded &&
      !migratedKeys.has(COOKIE_KEY) &&
      AppState.currentState === "active"
    ) {
      await serializeWrite(COOKIE_KEY, async () => {
        if (migratedKeys.has(COOKIE_KEY)) return;
        const existing = readKeychainRaw(COOKIE_KEY);
        // Never restore a cookie over a concurrent sign-out (which writes "{}").
        if (existing.ok && existing.value !== null && existing.value !== "{}") {
          await writeWithAccessibility(COOKIE_KEY, existing.value);
        }
      }).catch(() => {});
    }
  },
};

function readCachedSession(): { user: SessionUser } | null {
  const raw = authStorage.getItem(SESSION_DATA_KEY);
  if (raw === cachedSessionRaw) return cachedSessionValue;
  cachedSessionRaw = raw;
  if (!raw?.startsWith("{")) {
    cachedSessionValue = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as { user?: SessionUser } | null;
    cachedSessionValue = parsed?.user?.id ? { user: parsed.user } : null;
  } catch {
    cachedSessionValue = null;
  }
  return cachedSessionValue;
}

/**
 * Aborts `/get-session` before hitting the network if the Keychain was locked
 * when reading the cookie, so Better Auth never sends a cookie-less request
 * that returns `200 null` and wipes `hark_session_data`.
 */
const lockedKeychainGuard = {
  id: "hark-keychain-guard",
  fetchPlugins: [
    {
      id: "hark-keychain-guard",
      name: "HarkKeychainGuard",
      async init(url: string, options?: RequestInit) {
        if (url.includes("/get-session") && lastCookieReadLocked) {
          throw new Error("Keychain unavailable while device is locked");
        }
        return { url, options };
      },
    },
  ],
} as unknown as BetterAuthClientPlugin;

// The cast works around a known @better-auth/expo type mismatch against
// better-auth's BetterAuthClientPlugin (see better-auth #2031); the plugin is
// correct at runtime.
const expoPlugin = expoClient({
  scheme: "hark",
  storagePrefix: STORAGE_PREFIX,
  storage: authStorage,
}) as unknown as BetterAuthClientPlugin;

export const authClient = createAuthClient({
  baseURL: API_URL,
  plugins: [expoPlugin, lockedKeychainGuard],
});

// Retry session hydration as soon as the phone is unlocked and returned to foreground.
if (Platform.OS !== "web") {
  AppState.addEventListener("change", (next) => {
    if (next === "active" && lastCookieReadLocked) {
      lastCookieReadLocked = false;
      (authClient as unknown as { $store?: { notify: (signal: string) => void } }).$store?.notify(
        "$sessionSignal",
      );
    }
  });
}

/** Session cookie header value managed by the Better Auth Expo plugin. */
export function getCookie(): string {
  return (authClient as unknown as { getCookie: () => string }).getCookie();
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}

interface RawSessionState {
  data: { user: SessionUser } | null;
  error: { status?: number } | null;
  isPending: boolean;
}

/**
 * Resolves Better Auth's raw hook state so transient network/5xx errors or a
 * locked Keychain never look like a signed-out user while a session cookie is
 * still present. Exported for testing.
 */
export function resolveSessionState(
  state: RawSessionState,
  opts: { locked: boolean; hasCookie: boolean; cached: { user: SessionUser } | null },
): { data: { user: SessionUser } | null; isPending: boolean } {
  if (state.data) return { data: state.data, isPending: false };
  if (state.isPending) return { data: null, isPending: true };
  if (opts.locked) {
    return opts.cached ? { data: opts.cached, isPending: false } : { data: null, isPending: true };
  }
  if (state.error && state.error.status !== 401 && opts.hasCookie) {
    return opts.cached ? { data: opts.cached, isPending: false } : { data: null, isPending: true };
  }
  return { data: null, isPending: false };
}

/** Typed wrapper around useSession (plugin cast above erases inference). */
export function useSession(): { data: { user: SessionUser } | null; isPending: boolean } {
  const state = authClient.useSession() as unknown as RawSessionState;
  let data: { user: SessionUser } | null;
  let isPending: boolean;
  if (state.data) {
    data = state.data;
    isPending = false;
  } else if (state.isPending) {
    data = null;
    isPending = true;
  } else {
    const hasCookie = getCookie().includes("session_token=");
    const cached = lastCookieReadLocked || (state.error && hasCookie) ? readCachedSession() : null;
    const resolved = resolveSessionState(state, {
      locked: lastCookieReadLocked,
      hasCookie,
      cached,
    });
    data = resolved.data;
    isPending = resolved.isPending;
  }
  return useMemo(() => ({ data, isPending }), [data, isPending]);
}
