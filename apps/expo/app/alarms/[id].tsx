import type { AlarmDto, AlarmSnoozeMinutes } from "@hark/contracts";
import * as Device from "expo-device";
import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { type SFSymbol, SymbolView } from "expo-symbols";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  alarmMoment,
  cancelAlarm,
  dismissAlarm,
  dismissAlarmNotifications,
  formatAlarmDay,
  formatAlarmTime,
  formatCountdown,
  getAlarm,
  isSettledAlarmError,
  repeatLabel,
  ringBadge,
  STATUS_LABELS,
  STATUS_TONES,
  snoozeAlarm,
  soundLabel,
  URGENCY_LABELS,
  URGENCY_SYMBOLS,
} from "../../src/lib/alarms";
import { ApiError } from "../../src/lib/api";
import { useSession } from "../../src/lib/auth";
import { spokenTime } from "../../src/lib/dates";
import { alertFailure, haptic } from "../../src/lib/haptics";
import { isHttpUrl, linkDestinationLabel, openExternalLink } from "../../src/lib/inbox-body";
import { backOr } from "../../src/lib/navigation";
import { spoken } from "../../src/ui/a11y";
import { Button } from "../../src/ui/button";
import { EmptyState, ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { List } from "../../src/ui/list";
import { Text, useFontScale } from "../../src/ui/text";
import { colors, palette, radius, space } from "../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
/** While the sheet is up it checks the alarm every 15 s (another device may answer it). */
const POLL_MS = 15_000;
/** "in 42 min" moves on while it is open. */
const TICK_MS = 30_000;
const SNOOZE_CHOICES: readonly AlarmSnoozeMinutes[] = [5, 10, 15];

type Loaded = "loading" | "ready" | "missing" | "network" | "failed";
type Busy = "dismiss" | "snooze" | "cancel" | null;

/**
 * An alarm (1.4.3): a page sheet like an ask, opened from its notification,
 * the Inbox's ringing banner or Alarms. The time and title lead; the one
 * decision (Dismiss and Snooze while it rings, Cancel before) is pinned to
 * the bottom, under the thumb.
 */
export default function AlarmScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: session, isPending } = useSession();
  const insets = useSafeAreaInsets();
  const [alarm, setAlarm] = useState<AlarmDto | null>(null);
  const [loaded, setLoaded] = useState<Loaded>("loading");
  const [busy, setBusy] = useState<Busy>(null);
  const busyRef = useRef(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(
    async (quiet: boolean) => {
      if (!id) return;
      try {
        const result = await getAlarm(id);
        setAlarm(result.alarm);
        setLoaded("ready");
        setNow(Date.now());
      } catch (error) {
        if (quiet) return;
        if (error instanceof ApiError && error.status === 404) setLoaded("missing");
        else setLoaded(isNetworkError(error) ? "network" : "failed");
      }
    },
    [id],
  );

  useEffect(() => {
    if (loaded !== "loading") return;
    void load(false);
  }, [load, loaded]);

  const live = alarm !== null && !["dismissed", "canceled"].includes(alarm.status);
  useEffect(() => {
    if (!live) return;
    const poll = setInterval(() => {
      if (!busyRef.current) void load(true);
    }, POLL_MS);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active" && !busyRef.current) void load(true);
    });
    return () => {
      clearInterval(poll);
      appState.remove();
    };
  }, [live, load]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const close = () => backOr("/inbox");

  const run = async (
    kind: Exclude<Busy, null>,
    task: () => Promise<{ alarm: AlarmDto }>,
    failureTitle: string,
  ) => {
    if (!id || busyRef.current) return;
    busyRef.current = true;
    setBusy(kind);
    try {
      const result = await task();
      setAlarm(result.alarm);
      setNow(Date.now());
      haptic.success();
      if (kind !== "cancel") void dismissAlarmNotifications(id).catch(() => 0);
      if (kind === "dismiss") close();
    } catch (error) {
      if (isSettledAlarmError(error)) {
        // Answered on another device, or it moved on: show where it is now.
        haptic.warning();
        void dismissAlarmNotifications(id).catch(() => 0);
        await load(true);
      } else {
        alertFailure(failureTitle, error);
      }
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const dismiss = () => void run("dismiss", () => dismissAlarm(id), "Couldn’t Dismiss Alarm");
  const snooze = (minutes: AlarmSnoozeMinutes) =>
    void run("snooze", () => snoozeAlarm(id, minutes), "Couldn’t Snooze Alarm");
  const confirmCancel = () => {
    if (!alarm || busyRef.current) return;
    Alert.alert("Cancel Alarm?", `“${alarm.title}” won’t ring.`, [
      { text: "Keep Alarm", style: "cancel" },
      {
        text: "Cancel Alarm",
        style: "destructive",
        onPress: () => void run("cancel", () => cancelAlarm(id), "Couldn’t Cancel Alarm"),
      },
    ]);
  };

  if (!isPending && !session && !simulatorPreview) return <Redirect href="/" />;

  const ringingNow = alarm?.status === "ringing" || alarm?.status === "fired";
  const pending = alarm?.status === "scheduled" || alarm?.status === "snoozed";
  const bottom = Math.max(insets.bottom, space.m);

  return (
    <>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button accessibilityLabel="Close" icon="xmark" onPress={close} />
      </Stack.Toolbar>
      <View style={styles.root}>
        <List reading style={styles.list}>
          {loaded === "loading" ? (
            <LoadingState />
          ) : loaded === "network" || loaded === "failed" ? (
            <ErrorState
              network={loaded === "network"}
              onRetry={() => setLoaded("loading")}
              title="Couldn’t Load Alarm"
            />
          ) : loaded === "missing" || !alarm ? (
            <EmptyState
              message="It was deleted, or it belongs to another account."
              symbol="alarm"
              title="Alarm Unavailable"
            />
          ) : (
            <AlarmBody alarm={alarm} now={now} />
          )}
        </List>
        {alarm && (ringingNow || pending) ? (
          <View style={[styles.bar, { paddingBottom: bottom }]}>
            {ringingNow ? (
              <>
                <Pressable
                  accessibilityLabel="Dismiss"
                  accessibilityRole="button"
                  accessibilityState={{ disabled: busy !== null, busy: busy === "dismiss" }}
                  disabled={busy !== null}
                  onPress={dismiss}
                  style={({ pressed }) => [
                    styles.dismiss,
                    pressed && styles.dismissPressed,
                    busy !== null && busy !== "dismiss" && styles.inactive,
                  ]}
                >
                  <SymbolView name="alarm.fill" size={19} tintColor={palette.onAccent} />
                  <Text color="onAccent" maxFontSizeMultiplier={1.4} variant="headline">
                    {busy === "dismiss" ? "Dismissing…" : "Dismiss"}
                  </Text>
                </Pressable>
                <View style={styles.snoozeRow}>
                  {SNOOZE_CHOICES.map((minutes) => (
                    <Pressable
                      accessibilityLabel={`Snooze ${minutes} minutes`}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busy !== null }}
                      disabled={busy !== null}
                      key={minutes}
                      onPress={() => snooze(minutes)}
                      style={({ pressed }) => [
                        styles.snooze,
                        pressed && styles.snoozePressed,
                        busy !== null && styles.inactive,
                      ]}
                    >
                      <SymbolView name="moon.zzz" size={14} tintColor={palette.secondaryLabel} />
                      <Text maxFontSizeMultiplier={1.4} tabular variant="subheadline" weight="600">
                        {`${minutes} min`}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </>
            ) : (
              <Button
                busy={busy === "cancel"}
                busyTitle="Canceling…"
                onPress={confirmCancel}
                size="large"
                symbol="xmark.circle"
                title="Cancel Alarm"
                variant="destructive"
              />
            )}
          </View>
        ) : null}
      </View>
    </>
  );
}

function AlarmBody({ alarm, now }: { alarm: AlarmDto; now: number }) {
  const scale = useFontScale();
  const moment = alarmMoment(alarm);
  const time = formatAlarmTime(moment);
  const countdown = formatCountdown(moment, now);
  const day = formatAlarmDay(moment, now);
  const when =
    alarm.status === "snoozed"
      ? `${day} · rings again ${countdown}`
      : alarm.status === "canceled"
        ? `${day} · Canceled`
        : `${day} · ${countdown}`;
  const tone = STATUS_TONES[alarm.status];
  const badge = ringBadge(alarm);
  const link = alarm.url && isHttpUrl(alarm.url) ? linkDestinationLabel(alarm.url) : null;
  const meta: { symbol: SFSymbol; label: string }[] = [
    { symbol: URGENCY_SYMBOLS[alarm.urgency] as SFSymbol, label: URGENCY_LABELS[alarm.urgency] },
    { symbol: "speaker.wave.2", label: soundLabel(alarm.sound) },
    { symbol: "repeat", label: repeatLabel(alarm) },
    ...(alarm.source ? [{ symbol: "person.crop.circle" as SFSymbol, label: alarm.source }] : []),
  ];
  return (
    <View style={styles.body}>
      <View style={styles.pills}>
        <View style={[styles.pill, { backgroundColor: tone.bg }]}>
          {alarm.status === "ringing" ? (
            <SymbolView
              name="alarm.waves.left.and.right.fill"
              size={12}
              tintColor={tone.fg}
              type="monochrome"
            />
          ) : null}
          <Text
            maxFontSizeMultiplier={1.3}
            style={{ color: tone.fg }}
            variant="footnote"
            weight="600"
          >
            {STATUS_LABELS[alarm.status]}
          </Text>
        </View>
        {badge ? (
          <View style={[styles.pill, styles.badge]}>
            <Text color="secondaryLabel" maxFontSizeMultiplier={1.3} tabular variant="footnote">
              {badge}
            </Text>
          </View>
        ) : null}
      </View>

      <View accessible accessibilityLabel={spoken(time, spokenTime(when))} style={styles.clock}>
        <Text
          maxFontSizeMultiplier={1.4}
          style={[
            styles.time,
            alarm.status === "canceled" || alarm.status === "dismissed" ? styles.timeMuted : null,
          ]}
          tabular
          variant="largeTitle"
        >
          {time}
        </Text>
        <Text color="secondaryLabel" tabular variant="subheadline">
          {when}
        </Text>
      </View>

      <Text selectable variant="title2" weight="600">
        {alarm.title}
      </Text>

      {alarm.body ? (
        <View style={styles.card}>
          <Text selectable variant="body">
            {alarm.body}
          </Text>
        </View>
      ) : null}

      {alarm.url && link ? (
        <Pressable
          accessibilityHint="Opens the link"
          accessibilityLabel={`Open ${link}`}
          accessibilityRole="link"
          onPress={() => {
            if (alarm.url) void openExternalLink(alarm.url);
          }}
          style={({ pressed }) => [styles.link, pressed && styles.linkPressed]}
        >
          <SymbolView
            name="arrow.up.right"
            size={Math.round(13 * scale)}
            tintColor={colors.accent}
          />
          <Text color="accent" numberOfLines={1} variant="subheadline" weight="600">
            {link}
          </Text>
        </Pressable>
      ) : null}

      <View
        accessible
        accessibilityLabel={spoken(...meta.map((item) => item.label))}
        style={styles.meta}
      >
        {meta.map((item) => (
          <View key={item.symbol} style={styles.metaItem}>
            <SymbolView
              name={item.symbol}
              size={Math.round(13 * scale)}
              tintColor={colors.secondaryLabel}
            />
            <Text color="secondaryLabel" numberOfLines={1} variant="footnote">
              {item.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const DISMISS_HEIGHT = 56;
const SNOOZE_HEIGHT = 44;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: palette.groupedBackground,
  },
  list: {
    flex: 1,
  },
  body: {
    paddingTop: space.m,
    gap: space.m,
  },
  pills: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.xs,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: "continuous",
  },
  badge: {
    backgroundColor: palette.fill,
  },
  clock: {
    gap: 2,
  },
  time: {
    fontSize: 56,
    lineHeight: 62,
    fontWeight: "700",
    letterSpacing: -1,
  },
  timeMuted: {
    color: palette.secondaryLabel,
  },
  card: {
    backgroundColor: palette.cell,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.separator,
    padding: 14,
  },
  link: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: radius.capsule(36),
    borderCurve: "continuous",
    backgroundColor: palette.accentSoft,
  },
  linkPressed: {
    opacity: 0.7,
  },
  meta: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: space.m,
    rowGap: space.xs,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    maxWidth: "100%",
  },
  bar: {
    gap: space.s,
    paddingHorizontal: space.m,
    paddingTop: space.s,
    backgroundColor: palette.groupedBackground,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.separator,
  },
  dismiss: {
    minHeight: DISMISS_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
    borderRadius: radius.capsule(DISMISS_HEIGHT),
    borderCurve: "continuous",
    backgroundColor: palette.accent,
  },
  dismissPressed: {
    backgroundColor: palette.accentPressed,
    transform: [{ scale: 0.98 }],
  },
  snoozeRow: {
    flexDirection: "row",
    gap: space.xs,
  },
  snooze: {
    flex: 1,
    minHeight: SNOOZE_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: radius.capsule(SNOOZE_HEIGHT),
    borderCurve: "continuous",
    backgroundColor: palette.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.separator,
  },
  snoozePressed: {
    backgroundColor: palette.fillPressed,
    transform: [{ scale: 0.97 }],
  },
  inactive: {
    opacity: 0.5,
  },
});
