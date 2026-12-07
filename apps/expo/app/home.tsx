import type { CriticalAlertState, EventDto, PendingTeamInviteDto } from "@hark/contracts";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Redirect, router, Stack } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Linking, StyleSheet, View } from "react-native";
import { DeliveryRow } from "../src/components/delivery-row";
import {
  CriticalAlertsStep,
  criticalAlertsDecided,
  TestPageStep,
} from "../src/components/setup/paging-steps";
import { PendingInvites } from "../src/components/setup/pending-invites";
import { StepRow } from "../src/components/setup/step-row";
import {
  confirmDeleteAccount,
  confirmSignOut,
  EXPO_TOKEN_KEY,
  registerThisDevice,
} from "../src/lib/account";
import { trackAppEvent } from "../src/lib/analytics";
import { api } from "../src/lib/api";
import { refreshDirectory, useDirectory } from "../src/lib/app-directory";
import { useSession } from "../src/lib/auth";
import { criticalAlertsEnabled, readCriticalAlertState } from "../src/lib/critical-alerts";
import { DEVICE_ID_KEY } from "../src/lib/interactions";
import { deviceNoun, isPad } from "../src/lib/layout";
import {
  continuedWithoutNotifications,
  continueWithoutNotifications,
  type NotificationPermission,
  notificationPermission,
  pagesOwner,
  pagingSetupSkipped,
  pagingTeams,
  skipPagingSetup,
} from "../src/lib/setup";
import { useTestPage } from "../src/lib/test-page";
import { Button } from "../src/ui/button";
import { Cell, List, Section } from "../src/ui/list";
import { Text } from "../src/ui/text";
import { colors, metrics, space } from "../src/ui/tokens";

type RegistrationState = "idle" | "working" | "registered" | "error";

/** Recent Deliveries refresh while Set Up is open. */
const EVENTS_POLL_MS = 10_000;
/** How far the "Hark" wordmark grows with Dynamic Type next to its fixed dot. */
const WORDMARK_MAX_SCALE = 1.4;

/**
 * Set Up (DESIGN.md 5.2), what a new account sees after Sign In. Its rows
 * come from what the app already knows, read again whenever it opens or the
 * app comes back, so it skips what is done and resumes where the person
 * left off:
 *
 * - everyone: Allow Notifications (registering the device runs by itself);
 * - people a team can page (a team with on-call groups): Allow Critical
 *   Alerts and Send a Test Page (acknowledged, it proves this device
 *   rings), then Done, which opens On Call. "Skip for Now" leaves the rest
 *   to the Teams tab's Finish Paging Setup card.
 *
 * Invites waiting for the person's address come first (someone invited by
 * email who installed without the link): Join puts them on the team, and
 * the rows follow what it needs. "Not Now" leaves them for later.
 *
 * Denied notifications offer "Continue Without Notifications" (the Inbox
 * then says they are off). Solo developers keep one row and land in the
 * Inbox, as before. Recent Deliveries show webhooks arriving while they set
 * up. Sign out and delete account live in the More menu.
 */
export default function SetUpScreen() {
  const { data: session, isPending } = useSession();
  const directory = useDirectory();

  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [critical, setCritical] = useState<CriticalAlertState | null>(null);
  const [registration, setRegistration] = useState<RegistrationState>("idle");
  const [lastError, setLastError] = useState<string | null>(null);
  const [events, setEvents] = useState<EventDto[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [storageHydrated, setStorageHydrated] = useState(false);
  /** The teams were loaded for this account since Set Up opened (or failed to load). */
  const [teamsLoaded, setTeamsLoaded] = useState(false);
  /** Holds the post-join redirect until the new team's paging setup is known. */
  const [refreshingTeams, setRefreshingTeams] = useState(false);
  const [skipped, setSkipped] = useState(pagingSetupSkipped);
  /** Invites for this person's address; `null` until read. */
  const [invites, setInvites] = useState<PendingTeamInviteDto[] | null>(null);
  const [invitesDeferred, setInvitesDeferred] = useState(false);
  /** Keeps Set Up visible after a 404 on the last invite so the error can be read. */
  const [inviteError, setInviteError] = useState<string | null>(null);
  const autoRegistrationAttempted = useRef(false);
  const eventsJson = useRef("");

  const refreshPermissions = useCallback(async () => {
    const [result, criticalState] = await Promise.all([
      Notifications.getPermissionsAsync(),
      readCriticalAlertState(),
    ]);
    setPermission(notificationPermission(result));
    setCritical(criticalState);
  }, []);

  const refreshTeams = useCallback(async () => {
    try {
      await refreshDirectory();
    } catch {
      // Offline: Set Up goes on with what it knows (no paging steps).
    } finally {
      setTeamsLoaded(true);
      setRefreshingTeams(false);
    }
  }, []);

  useEffect(() => {
    void refreshPermissions();
    // Back from the Settings app ("Open Settings") or a system prompt.
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshPermissions();
    });
    return () => appState.remove();
  }, [refreshPermissions]);

  const refreshInvites = useCallback(async () => {
    try {
      setInvites((await api.listPendingInvites()).invites);
    } catch {
      // Offline, or a server without pending invites: Set Up goes on without them.
      setInvites([]);
    }
  }, []);

  useEffect(() => {
    if (!session) return;
    void refreshTeams();
    void refreshInvites();
  }, [session, refreshTeams, refreshInvites]);

  useEffect(() => {
    void Promise.all([
      SecureStore.getItemAsync(EXPO_TOKEN_KEY),
      SecureStore.getItemAsync(DEVICE_ID_KEY),
    ])
      .then(([storedExpoToken, storedDeviceId]) => {
        if (storedExpoToken && storedDeviceId) setRegistration("registered");
      })
      .catch(() => {
        // Keychain unavailable: stay idle so setup can retry registration.
      })
      .finally(() => setStorageHydrated(true));
  }, []);

  const requestPermission = async () => {
    void trackAppEvent("notification_permission_prompted", { path: "/home" });
    const result = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    const state = notificationPermission(result);
    setPermission(state);
    void trackAppEvent("notification_permission_resolved", {
      path: "/home",
      outcome: state,
      properties: { permission: state },
    });
  };

  const registerDevice = useCallback(async (preserveReadyState = false) => {
    if (!preserveReadyState) setRegistration("working");
    setLastError(null);
    try {
      await registerThisDevice();
      setRegistration("registered");
    } catch (err) {
      if (!preserveReadyState) {
        setRegistration("error");
        setLastError(err instanceof Error ? err.message : "Registration failed.");
      }
    }
  }, []);

  useEffect(() => {
    if (
      !storageHydrated ||
      !session ||
      permission !== "granted" ||
      autoRegistrationAttempted.current
    ) {
      return;
    }
    autoRegistrationAttempted.current = true;
    void registerDevice(registration === "registered");
  }, [storageHydrated, session, permission, registration, registerDevice]);

  const refreshEvents = useCallback(async () => {
    try {
      const activity = await api.listEvents();
      // Polling only re-renders when something changed.
      const json = JSON.stringify(activity.events);
      if (json === eventsJson.current) return;
      eventsJson.current = json;
      setEvents(activity.events);
    } catch {
      // Keep the last successful snapshot visible while offline.
    }
  }, []);

  useEffect(() => {
    if (!session) return;
    void refreshEvents();
    const interval = setInterval(() => void refreshEvents(), EVENTS_POLL_MS);
    const received = Notifications.addNotificationReceivedListener(() => {
      void refreshEvents();
    });
    return () => {
      clearInterval(interval);
      received.remove();
    };
  }, [session, refreshEvents]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshEvents(), refreshPermissions(), refreshTeams(), refreshInvites()]);
    } finally {
      setRefreshing(false);
    }
  };

  const teams = pagingTeams(directory?.teams);
  const [testPage, sendTestPage] = useTestPage(teams, session?.user.id);
  const paging = !skipped && teams.length > 0;
  const allowed = permission === "granted";
  const registered = registration === "registered";
  const ready = allowed && registered;
  const offerCritical = paging && criticalAlertsEnabled();
  const offeredInvites = invitesDeferred ? [] : (invites ?? []);
  const pagingDone =
    (!offerCritical || criticalAlertsDecided(critical)) && testPage.kind === "done";

  if (!isPending && !session) return <Redirect href="/" />;
  if (__DEV__ && !Device.isDevice) return <Redirect href="/inbox" />;
  // Until permissions, the stored registration and the teams are read (a
  // moment), the rows would show the wrong steps: Allow for notifications
  // that are already on, or a solo screen for someone on call.
  if (permission === null || !storageHydrated || !teamsLoaded || invites === null) {
    return <View style={styles.pending} />;
  }
  if (ready && !paging && offeredInvites.length === 0 && !refreshingTeams && !inviteError) {
    return <Redirect href="/inbox" />;
  }
  if (permission === "denied" && continuedWithoutNotifications()) {
    return <Redirect href="/inbox" />;
  }

  const owner = pagesOwner(teams);
  const headline = !paging
    ? `One tap and this ${deviceNoun} starts receiving your webhooks.`
    : ready && pagingDone
      ? `This ${deviceNoun} is ready for ${owner} pages.`
      : `Get this ${deviceNoun} ready for ${owner} pages.`;

  const notificationsAction = !allowed
    ? permission === "denied"
      ? { title: "Open Settings", onPress: () => void Linking.openSettings() }
      : { title: "Allow", onPress: () => void requestPermission() }
    : registration === "error"
      ? { title: "Try Again", onPress: () => void registerDevice(false) }
      : registration !== "registered"
        ? {
            title: "Allow",
            busy: true,
            busyTitle: "Registering…",
            onPress: () => {},
          }
        : null;
  const notificationsSubtitle =
    permission === "denied"
      ? "Notifications are off. Turn them on in Settings › Notifications › Sidetone."
      : ready
        ? `On. This ${deviceNoun} is registered.`
        : paging
          ? `Pages from ${teams.length === 1 ? teams[0]?.name : "your teams"} reach this ${deviceNoun}.`
          : "Webhooks show up with your service’s name and avatar.";

  return (
    <>
      {/* A root screen: nothing to go back to, even when something opened it with a push. */}
      <Stack.Screen options={{ headerBackVisible: false, gestureEnabled: false }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu accessibilityLabel="More" icon="ellipsis">
          <Stack.Toolbar.MenuAction
            icon="rectangle.portrait.and.arrow.right"
            onPress={() => confirmSignOut()}
          >
            Sign Out
          </Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction destructive icon="trash" onPress={confirmDeleteAccount}>
            Delete Account
          </Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      <List onRefresh={() => void onRefresh()} reading refreshing={refreshing}>
        <View accessibilityLabel="Sidetone" accessible style={styles.wordmark}>
          <View style={styles.dot} />
          {/* The dot doesn't scale, so the wordmark grows only so far. */}
          <Text maxFontSizeMultiplier={WORDMARK_MAX_SCALE} variant="brandMark">
            Sidetone
          </Text>
        </View>
        <Text
          accessibilityRole="header"
          lineBreakStrategyIOS="standard"
          style={styles.headline}
          variant="brandDisplay"
        >
          {headline}
        </Text>

        {offeredInvites.length > 0 || inviteError ? (
          <PendingInvites
            email={session?.user.email}
            invites={offeredInvites}
            onChange={(rest, joined, removedError) => {
              setInviteError(removedError ?? null);
              if (joined) {
                setRefreshingTeams(true);
                void refreshTeams();
              }
              setInvites(rest);
            }}
          />
        ) : null}

        <Section
          footer={
            lastError ? (
              <Text
                accessibilityLiveRegion="polite"
                color="danger"
                lineBreakStrategyIOS="standard"
                variant="footnote"
              >
                {lastError}
              </Text>
            ) : undefined
          }
        >
          <StepRow
            action={notificationsAction}
            done={ready}
            subtitle={notificationsSubtitle}
            symbol="bell.badge"
            title="Allow Notifications"
          />
          {offerCritical ? (
            <CriticalAlertsStep blocked={!ready} onChange={setCritical} state={critical} />
          ) : null}
          {paging ? (
            <TestPageStep blocked={!ready} onSend={() => void sendTestPage()} status={testPage} />
          ) : null}
        </Section>

        {/*
          A denial never locks the app: the person can look around, and the
          Inbox keeps saying notifications are off until they turn them on.
        */}
        {permission === "denied" ? (
          <Button
            accessibilityHint="Opens Sidetone. Nothing can notify this device until notifications are on."
            onPress={() => {
              continueWithoutNotifications();
              router.replace("/inbox");
            }}
            style={styles.finish}
            title="Continue Without Notifications"
            variant="plain"
          />
        ) : null}
        {!paging && ready && offeredInvites.length > 0 ? (
          <Button
            accessibilityHint="Opens the Inbox. Invites stay open until they expire."
            onPress={() => {
              setInviteError(null);
              setInvitesDeferred(true);
            }}
            style={styles.finish}
            title="Not Now"
            variant="plain"
          />
        ) : !paging && ready && inviteError ? (
          <Button
            accessibilityHint="Opens the Inbox."
            onPress={() => setInviteError(null)}
            size="large"
            style={styles.finish}
            title="Continue"
            variant="prominent"
          />
        ) : null}
        {paging && ready ? (
          pagingDone ? (
            <Button
              // With the anchor, On Call opens over Teams, so Back goes there.
              onPress={() => router.replace("/oncall", { withAnchor: true })}
              size="large"
              style={styles.finish}
              title="Done"
              variant="prominent"
            />
          ) : (
            <Button
              accessibilityHint="Opens the Inbox. Teams keeps a reminder until paging is set up."
              onPress={() => {
                skipPagingSetup();
                setSkipped(true);
                setInviteError(null);
                // Skipping leaves Set Up for the Inbox; open invites wait too.
                setInvitesDeferred(true);
              }}
              style={styles.finish}
              title="Skip for Now"
              variant="plain"
            />
          )
        ) : null}

        {paging ? null : (
          <Section
            footer={
              events?.length === 0 ? "No webhooks yet. Send one and it shows up here." : undefined
            }
            title="Recent Deliveries"
          >
            {events === null ? (
              <Cell minHeight={metrics.rowMinHeightSubtitle} style={styles.loadingCell}>
                <ActivityIndicator accessibilityLabel="Loading deliveries" />
              </Cell>
            ) : (
              events.map((event) => <DeliveryRow event={event} key={event.id} />)
            )}
          </Section>
        )}
      </List>
    </>
  );
}

const styles = StyleSheet.create({
  pending: {
    flex: 1,
    backgroundColor: colors.groupedBackground,
  },
  wordmark: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    marginTop: space.xs,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.accent,
  },
  headline: {
    marginTop: space.m,
  },
  finish: {
    alignSelf: isPad ? "center" : "stretch",
    marginTop: space.l,
    marginHorizontal: metrics.rowPaddingHorizontal,
  },
  loadingCell: {
    justifyContent: "center",
  },
});
