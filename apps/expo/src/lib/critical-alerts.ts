import type { CriticalAlertState } from "@hark/contracts";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Settings } from "react-native";
import { api } from "./api";
import { DEVICE_ID_KEY } from "./interactions";

/**
 * Set once this install has shown the system Critical Alerts prompt. It lives
 * in the app's user defaults, which iOS deletes with the app, and not in the
 * keychain, which survives a reinstall: a reinstalled app starts with fresh
 * notification permissions and must be able to ask again.
 */
const ASKED_KEY = "hark.criticalAlerts.asked";

function askedThisInstall(): boolean {
  return Settings.get(ASKED_KEY) === 1;
}

/**
 * Whether this build carries the Critical Alerts entitlement. It is set at
 * build time by `HARK_CRITICAL_ALERTS=1` (see app.config.ts); without it the
 * app never offers the prompt and reports `unavailable`.
 */
export function criticalAlertsEnabled(): boolean {
  return (
    (Constants.expoConfig?.extra as { criticalAlerts?: unknown } | undefined)?.criticalAlerts ===
    true
  );
}

/**
 * Maps iOS permission state to what the server stores. iOS reports the
 * Critical Alerts setting as "not supported" (`null` here) until the app
 * first asks for it, even when the build has the entitlement, so `null`
 * means "not asked yet" unless this install already asked.
 */
export function toCriticalAlertState(
  enabled: boolean,
  allowsCriticalAlerts: boolean | null | undefined,
  asked: boolean,
): CriticalAlertState {
  if (!enabled) return "unavailable";
  if (allowsCriticalAlerts === true) return "authorized";
  if (allowsCriticalAlerts === false) return "denied";
  return asked ? "denied" : "notDetermined";
}

export async function readCriticalAlertState(): Promise<CriticalAlertState> {
  const enabled = criticalAlertsEnabled();
  if (!enabled) return "unavailable";
  const permission = await Notifications.getPermissionsAsync();
  return toCriticalAlertState(enabled, permission.ios?.allowsCriticalAlerts, askedThisInstall());
}

/** Sends the current state to the server so page pushes pick the right sound. */
export async function reportCriticalAlertState(): Promise<CriticalAlertState> {
  const state = await readCriticalAlertState();
  const deviceId = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (deviceId) {
    await api.reportAlertSettings({ deviceId, criticalAlerts: state }).catch(() => undefined);
  }
  return state;
}

/** Shows the system Critical Alerts prompt (only when the build has the entitlement). */
export async function requestCriticalAlerts(): Promise<CriticalAlertState> {
  if (!criticalAlertsEnabled()) return "unavailable";
  const current = await Notifications.getPermissionsAsync();
  if (!current.granted && !current.canAskAgain) {
    // iOS suppresses the Critical Alerts prompt while base notifications are off;
    // avoid marking ASKED_KEY so the state does not lock to "denied".
    return reportCriticalAlertState();
  }
  const requested = await Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowBadge: true, allowSound: true, allowCriticalAlerts: true },
  });
  const allows = requested.ios?.allowsCriticalAlerts;
  if (requested.granted || (allows !== null && allows !== undefined)) {
    Settings.set({ [ASKED_KEY]: 1 });
  }
  // Earlier builds kept the flag in the keychain, where it outlived a reinstall.
  await SecureStore.deleteItemAsync(ASKED_KEY).catch(() => {});
  return reportCriticalAlertState();
}
