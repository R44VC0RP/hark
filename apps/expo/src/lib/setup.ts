import type { CriticalAlertState, TeamDto } from "@hark/contracts";
import * as Notifications from "expo-notifications";
import { useFocusEffect } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useState } from "react";
import { AppState, Settings } from "react-native";
import type { OncallMeDto } from "./api";
import { criticalAlertsEnabled, readCriticalAlertState } from "./critical-alerts";
import { formatUpcoming } from "./dates";
import { DEVICE_ID_KEY } from "./interactions";
import { deviceNoun, isPad } from "./layout";
import { currentShift } from "./teams";

/**
 * What Set Up and the screens after it know about this device and person,
 * so the first run never asks a question the app can answer itself: who
 * gets paged, which permissions are decided, what the person chose to skip.
 *
 * Choices are kept per install in the app's user defaults (deleted with the
 * app), never in the keychain, which outlives a reinstall.
 */

/** "Skip for Now" on the paging steps: Set Up no longer waits for them. */
const PAGING_SKIPPED_KEY = "hark.setup.pagingSkipped";
/** "Continue Without Notifications": the app opens although Set Up isn't done. */
const WITHOUT_NOTIFICATIONS_KEY = "hark.setup.withoutNotifications";
/** When this device's test page was acknowledged (ISO): it is proven to ring. */
const TESTED_AT_KEY = "hark.setup.testedAt";
/** The test page this device sent and is waiting on, across launches. */
const TEST_PAGE_KEY = "hark.setup.testPageId";

export type NotificationPermission = "undetermined" | "granted" | "denied";

export function notificationPermission(
  result: Notifications.NotificationPermissionsStatus,
): NotificationPermission {
  return result.granted ? "granted" : result.canAskAgain ? "undetermined" : "denied";
}

/** Teams that can page this person: those with at least one on-call group. */
export function pagingTeams(teams: TeamDto[] | null | undefined): TeamDto[] {
  return (teams ?? []).filter((team) => team.oncallGroupCount > 0);
}

/** Whose pages, in copy: "Northwind Platform’s" or, for several teams, "your teams’". */
export function pagesOwner(teams: TeamDto[]): string {
  const [only] = teams;
  return teams.length === 1 && only ? `${only.name}’s` : "your teams’";
}

function flag(key: string): boolean {
  return Settings.get(key) === 1;
}

export function pagingSetupSkipped(): boolean {
  return flag(PAGING_SKIPPED_KEY);
}

export function skipPagingSetup(): void {
  Settings.set({ [PAGING_SKIPPED_KEY]: 1 });
}

export function continuedWithoutNotifications(): boolean {
  return flag(WITHOUT_NOTIFICATIONS_KEY);
}

export function continueWithoutNotifications(): void {
  Settings.set({ [WITHOUT_NOTIFICATIONS_KEY]: 1 });
}

function text(key: string): string | null {
  const value: unknown = Settings.get(key);
  return typeof value === "string" && value ? value : null;
}

/** When this device's test page was acknowledged, or `null` before. */
export function testedAt(): string | null {
  return text(TESTED_AT_KEY);
}

export function markTested(at: string): void {
  // RN 0.86's Settings TurboModule drops null keys instead of clearing them.
  Settings.set({ [TESTED_AT_KEY]: at, [TEST_PAGE_KEY]: "" });
}

export function pendingTestPage(): string | null {
  return text(TEST_PAGE_KEY);
}

export function setPendingTestPage(pageId: string | null): void {
  Settings.set({ [TEST_PAGE_KEY]: pageId ?? "" });
}

/** Signing out forgets the choices made on this device for the account. */
export function clearSetupChoices(): void {
  Settings.set({
    [PAGING_SKIPPED_KEY]: 0,
    [WITHOUT_NOTIFICATIONS_KEY]: 0,
    [TESTED_AT_KEY]: "",
    [TEST_PAGE_KEY]: "",
  });
}

export interface DeviceReadiness {
  notifications: NotificationPermission;
  /** This device is registered with the server (it can be reached at all). */
  registered: boolean;
  critical: CriticalAlertState;
  /** When this device's test page was acknowledged; `null` until then. */
  testedAt: string | null;
}

async function readDeviceReadiness(): Promise<DeviceReadiness> {
  const [permission, deviceId, critical] = await Promise.all([
    Notifications.getPermissionsAsync(),
    SecureStore.getItemAsync(DEVICE_ID_KEY),
    readCriticalAlertState(),
  ]);
  return {
    notifications: notificationPermission(permission),
    registered: Boolean(deviceId),
    critical,
    testedAt: testedAt(),
  };
}

/**
 * What still stands between this device and a page that rings, in a line
 * for the Teams tab's Finish Paging Setup row, or `null` when nothing does
 * (or nobody can page this person). A denied Critical Alerts prompt counts
 * as decided: pages still ring, and On Call shows it as Off. Last comes a
 * test page acknowledged on this device, the proof that it rings.
 */
export function pagingSetupRemaining(
  teams: TeamDto[],
  readiness: DeviceReadiness | null,
): string | null {
  if (teams.length === 0 || !readiness) return null;
  if (readiness.notifications !== "granted" || !readiness.registered) {
    return `Turn on notifications so pages reach this ${deviceNoun}.`;
  }
  if (criticalAlertsEnabled() && readiness.critical === "notDetermined") {
    return isPad
      ? "Allow Critical Alerts so pages ring when muted."
      : "Allow Critical Alerts so pages ring on silent.";
  }
  if (!readiness.testedAt) return `Send a test page to hear this ${deviceNoun} ring.`;
  return null;
}

/**
 * The empty Inbox for someone a team can page: pages ring rather than land
 * here, so it says when they can expect one instead of pitching webhooks.
 */
export function noPagesMessage(
  teams: TeamDto[],
  oncall: OncallMeDto | null | undefined,
  now: number,
): string {
  const [only] = teams;
  const who = teams.length === 1 && only ? only.name : "one of your teams";
  const first = `When ${who} pages you, this ${deviceNoun} rings.`;
  const shifts = oncall?.shifts ?? [];
  const shift = currentShift(shifts, now);
  if (shift) return `${first} You’re on call until ${formatUpcoming(shift.endsAt, now)}.`;
  const next = shifts
    .filter((item) => Date.parse(item.startsAt) > now)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0];
  if (next) return `${first} Your next shift starts ${formatUpcoming(next.startsAt, now)}.`;
  return `${first} You’re not in a rotation yet.`;
}

/**
 * This device's notification and Critical Alerts permissions, read again
 * whenever the screen comes back into view or the app becomes active (back
 * from iOS Settings or a system prompt). `null` until the first read.
 */
export function useDeviceReadiness(): [DeviceReadiness | null, () => Promise<void>] {
  const [readiness, setReadiness] = useState<DeviceReadiness | null>(null);
  const refresh = useCallback(async () => {
    setReadiness(await readDeviceReadiness());
  }, []);
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);
  return [readiness, refresh];
}
