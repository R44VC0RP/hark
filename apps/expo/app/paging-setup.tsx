import * as Notifications from "expo-notifications";
import { Stack } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { CriticalAlertsStep, TestPageStep } from "../src/components/setup/paging-steps";
import { StepRow } from "../src/components/setup/step-row";
import { registerThisDevice } from "../src/lib/account";
import { useDirectory } from "../src/lib/app-directory";
import { useSession } from "../src/lib/auth";
import { criticalAlertsEnabled } from "../src/lib/critical-alerts";
import { deviceNoun } from "../src/lib/layout";
import { backOr } from "../src/lib/navigation";
import { pagingTeams, useDeviceReadiness } from "../src/lib/setup";
import { useTestPage } from "../src/lib/test-page";
import { LoadingState } from "../src/ui/empty-state";
import { List, Section } from "../src/ui/list";
import { Text } from "../src/ui/text";
import { colors, metrics, palette, radius, space } from "../src/ui/tokens";

const TILE = 64;

/**
 * Get Ready for Pages: the paging steps of Set Up as a sheet, for people
 * who skipped them, turned notifications on later, or were added to a
 * rotation after Set Up. Opened from the Teams tab's Finish Paging Setup row
 * and from the rotation notice (`hark://oncall?setup=1`). Steps already done
 * show as done; Done closes it at any point.
 */
export default function PagingSetupSheet() {
  const directory = useDirectory();
  const teams = pagingTeams(directory?.teams);
  const { data: session } = useSession();
  const [readiness, refresh] = useDeviceReadiness();
  const [testPage, sendTestPage] = useTestPage(teams, session?.user.id);
  const [registering, setRegistering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const registerAttempted = useRef(false);

  const register = async () => {
    setRegistering(true);
    setError(null);
    try {
      await registerThisDevice();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Registration failed.");
    } finally {
      setRegistering(false);
      await refresh();
    }
  };

  // Notifications turned on in iOS Settings since Set Up: register now.
  useEffect(() => {
    if (!readiness || registerAttempted.current) return;
    if (readiness.notifications === "granted" && !readiness.registered) {
      registerAttempted.current = true;
      void register();
    }
  });

  const allowNotifications = async () => {
    const result = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    if (result.granted) await register();
    else await refresh();
  };

  const [only] = teams;
  const message =
    teams.length === 1 && only
      ? `${only.name} can page this ${deviceNoun} when you’re on call.`
      : `Your teams can page this ${deviceNoun} when you’re on call.`;
  const ready = readiness?.notifications === "granted" && readiness.registered;

  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          accessibilityLabel="Close"
          icon="xmark"
          onPress={() => backOr("/teams")}
        />
      </Stack.Toolbar>
      <List alwaysBounceVertical={false} reading>
        {!readiness ? (
          <LoadingState />
        ) : (
          <>
            <View style={styles.hero}>
              <View style={styles.tile}>
                <SymbolView
                  accessibilityElementsHidden
                  name="bell.and.waves.left.and.right.fill"
                  size={34}
                  tintColor={colors.danger}
                />
              </View>
              <Text accessibilityRole="header" align="center" variant="title1">
                Get Ready for Pages
              </Text>
              <Text align="center" color="secondaryLabel" variant="body">
                {message}
              </Text>
            </View>
            <Section
              footer={
                error ? (
                  <Text accessibilityLiveRegion="polite" color="danger" variant="footnote">
                    {error}
                  </Text>
                ) : undefined
              }
            >
              <StepRow
                action={
                  ready
                    ? null
                    : readiness.notifications === "denied"
                      ? { title: "Open Settings", onPress: () => void Linking.openSettings() }
                      : readiness.notifications === "granted"
                        ? {
                            title: "Try Again",
                            busy: registering,
                            busyTitle: "Registering…",
                            onPress: () => void register(),
                          }
                        : { title: "Allow", onPress: () => void allowNotifications() }
                }
                done={ready}
                subtitle={
                  ready
                    ? `On. This ${deviceNoun} is registered.`
                    : readiness.notifications === "denied"
                      ? "Notifications are off. Turn them on in Settings › Notifications › Sidetone."
                      : `Pages reach this ${deviceNoun}.`
                }
                symbol="bell.badge"
                title="Allow Notifications"
              />
              {criticalAlertsEnabled() ? (
                <CriticalAlertsStep
                  blocked={readiness.notifications !== "granted"}
                  onChange={() => void refresh()}
                  state={readiness.critical}
                />
              ) : null}
              {teams.length > 0 ? (
                <TestPageStep
                  blocked={!ready}
                  onSend={() => void sendTestPage()}
                  status={testPage}
                />
              ) : null}
            </Section>
          </>
        )}
      </List>
      <Stack.Toolbar placement="bottom">
        <Stack.Toolbar.Spacer />
        <Stack.Toolbar.Button
          onPress={() => backOr("/teams")}
          tintColor={palette.accent}
          variant="prominent"
        >
          Done
        </Stack.Toolbar.Button>
        <Stack.Toolbar.Spacer />
      </Stack.Toolbar>
    </>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: "center",
    gap: space.s,
    marginTop: space.l,
    paddingHorizontal: metrics.rowPaddingHorizontal,
  },
  tile: {
    width: TILE,
    height: TILE,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.xxs,
    borderRadius: radius.inner(10),
    borderCurve: "continuous",
    backgroundColor: colors.cell,
  },
});
