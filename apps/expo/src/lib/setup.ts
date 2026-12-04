import type { CriticalAlertState, TeamDto } from "@hark/contracts";
import * as Notifications from "expo-notifications";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, Settings } from "react-native";
import { readCriticalAlertState } from "./critical-alerts";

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

/** Signing out forgets the choices made on this device for the account. */
export function clearSetupChoices(): void {
  Settings.set({ [PAGING_SKIPPED_KEY]: null, [WITHOUT_NOTIFICATIONS_KEY]: null });
}

export interface DeviceReadiness {
  notifications: NotificationPermission;
  critical: CriticalAlertState;
}

async function readDeviceReadiness(): Promise<DeviceReadiness> {
  const [permission, critical] = await Promise.all([
    Notifications.getPermissionsAsync(),
    readCriticalAlertState(),
  ]);
  return { notifications: notificationPermission(permission), critical };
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
