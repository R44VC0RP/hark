import {
  type AlarmDto,
  type AlarmRepeatMinutes,
  type AlarmUrgency,
  HARK_PAGE_SOUND_CATALOG,
  type HarkPageSound,
} from "@hark/contracts";
import * as Device from "expo-device";
import { Redirect, Stack, useFocusEffect, useRouter } from "expo-router";
import { type SFSymbol, SymbolView } from "expo-symbols";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  alarmMoment,
  createAlarm,
  formatAlarmDay,
  formatAlarmTime,
  formatCountdown,
  HISTORY_STATUSES,
  listAlarms,
  repeatLabel,
  STATUS_LABELS,
  STATUS_TONES,
  soundLabel,
  UPCOMING_STATUSES,
  URGENCY_LABELS,
} from "../../src/lib/alarms";
import { useSession } from "../../src/lib/auth";
import { spokenTime } from "../../src/lib/dates";
import { alertFailure, haptic } from "../../src/lib/haptics";
import { backOr } from "../../src/lib/navigation";
import { spoken } from "../../src/ui/a11y";
import { EmptyState, ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { Cell, Chevron, List, Section } from "../../src/ui/list";
import { Text } from "../../src/ui/text";
import { colors, metrics, palette, radius, space } from "../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
const POLL_MS = 30_000;
const TICK_MS = 30_000;

type Filter = "upcoming" | "history";
type Loaded = "loading" | "ready" | "network" | "failed";

/**
 * Alarms (1.4.3): a page sheet from Settings, with what will ring
 * (Upcoming) and what already did (History), and `+` for a quick alarm.
 * Agents create them too (`alarms_create`, `sidetone alarms create`).
 */
export default function AlarmsScreen() {
  const router = useRouter();
  const { data: session, isPending } = useSession();
  const [filter, setFilter] = useState<Filter>("upcoming");
  const [alarms, setAlarms] = useState<Record<Filter, AlarmDto[] | null>>({
    upcoming: null,
    history: null,
  });
  const [loaded, setLoaded] = useState<Loaded>("loading");
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const load = useCallback(async (which: Filter) => {
    const result = await listAlarms(which, 50);
    const wanted = which === "upcoming" ? UPCOMING_STATUSES : HISTORY_STATUSES;
    setAlarms((current) => ({
      ...current,
      [which]: result.alarms.filter((alarm) => wanted.includes(alarm.status)),
    }));
    setLoaded("ready");
    setNow(Date.now());
  }, []);

  const loadShown = useCallback(
    (quiet: boolean) => {
      void load(filterRef.current).catch((error: unknown) => {
        if (!quiet) setLoaded(isNetworkError(error) ? "network" : "failed");
      });
    },
    [load],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: each filter change loads that list.
  useEffect(() => {
    if (!session && !simulatorPreview) return;
    loadShown(false);
  }, [filter, loadShown, session]);

  useEffect(() => {
    const poll = setInterval(() => loadShown(true), POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") loadShown(true);
    });
    return () => {
      clearInterval(poll);
      clearInterval(tick);
      appState.remove();
    };
  }, [loadShown]);

  // Back from an alarm (dismissed, snoozed or canceled there).
  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) loadShown(true);
      focusedOnce.current = true;
    }, [loadShown]),
  );

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load(filter);
    } catch (error) {
      if (alarms[filter] === null) setLoaded(isNetworkError(error) ? "network" : "failed");
    } finally {
      setRefreshing(false);
    }
  };

  if (!isPending && !session && !simulatorPreview) return <Redirect href="/" />;

  const shown = alarms[filter];
  const open = (alarm: AlarmDto) =>
    router.push({ pathname: "/alarms/[id]", params: { id: alarm.id } });

  return (
    <>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button
          accessibilityLabel="Close"
          icon="xmark"
          onPress={() => backOr("/inbox")}
        />
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          accessibilityLabel="New Alarm"
          icon="plus"
          onPress={() => setCreating(true)}
        />
      </Stack.Toolbar>
      <List onRefresh={onRefresh} reading refreshing={refreshing}>
        <View style={styles.filters}>
          <PillGroup
            accessibilityLabel="Show"
            onChange={(value) => setFilter(value)}
            options={[
              { value: "upcoming", label: "Upcoming" },
              { value: "history", label: "History" },
            ]}
            stretch
            value={filter}
          />
        </View>
        {shown === null ? (
          loaded === "network" || loaded === "failed" ? (
            <ErrorState
              network={loaded === "network"}
              onRetry={() => {
                setLoaded("loading");
                loadShown(false);
              }}
              title="Couldn’t Load Alarms"
            />
          ) : (
            <LoadingState />
          )
        ) : shown.length === 0 ? (
          filter === "upcoming" ? (
            <EmptyState
              actionTitle="New Alarm"
              message="Tap + to set one, or ask any connected agent: alarms_create in MCP, or sidetone alarms create."
              onAction={() => setCreating(true)}
              symbol="alarm"
              title="No Alarms Set"
            />
          ) : (
            <EmptyState
              message="Alarms that rang, were dismissed or canceled show up here."
              symbol="clock.arrow.circlepath"
              title="No Past Alarms"
            />
          )
        ) : (
          <Section>
            {shown.map((alarm) => (
              <AlarmRow alarm={alarm} key={alarm.id} now={now} onPress={() => open(alarm)} />
            ))}
          </Section>
        )}
      </List>
      <CreateAlarmSheet
        onClose={() => setCreating(false)}
        onCreated={(alarm) => {
          setCreating(false);
          setFilter("upcoming");
          setAlarms((current) => ({
            ...current,
            upcoming: [
              ...(current.upcoming ?? []).filter((item) => item.id !== alarm.id),
              alarm,
            ].sort((a, b) => alarmMoment(a).localeCompare(alarmMoment(b))),
          }));
          loadShown(true);
        }}
        visible={creating}
      />
    </>
  );
}

function AlarmRow({ alarm, now, onPress }: { alarm: AlarmDto; now: number; onPress: () => void }) {
  const moment = alarmMoment(alarm);
  const time = formatAlarmTime(moment);
  const when = `${formatAlarmDay(moment, now)} · ${formatCountdown(moment, now)}`;
  const caption = [URGENCY_LABELS[alarm.urgency], soundLabel(alarm.sound), repeatLabel(alarm)].join(
    " · ",
  );
  const tone = STATUS_TONES[alarm.status];
  const muted = alarm.status === "canceled" || alarm.status === "dismissed";
  return (
    <Cell
      accessibilityLabel={spoken(
        time,
        alarm.title,
        spokenTime(when),
        STATUS_LABELS[alarm.status],
        caption,
      )}
      accessibilityRole="button"
      minHeight={metrics.rowMinHeightSubtitle}
      onPress={onPress}
      style={styles.row}
    >
      <View style={styles.rowCopy}>
        <View style={styles.rowTop}>
          <Text
            color={muted ? "secondaryLabel" : "label"}
            style={styles.rowTime}
            tabular
            variant="title2"
          >
            {time}
          </Text>
          {alarm.status !== "scheduled" ? (
            <View style={[styles.pill, { backgroundColor: tone.bg }]}>
              <Text
                maxFontSizeMultiplier={1.3}
                style={{ color: tone.fg }}
                variant="caption1"
                weight="600"
              >
                {STATUS_LABELS[alarm.status]}
              </Text>
            </View>
          ) : null}
        </View>
        <Text numberOfLines={2} variant="body" weight="600">
          {alarm.title}
        </Text>
        <Text color="secondaryLabel" tabular variant="subheadline">
          {when}
        </Text>
        <Text color="tertiaryLabel" numberOfLines={1} variant="footnote">
          {caption}
        </Text>
      </View>
      <Chevron />
    </Cell>
  );
}

interface PillOption<T extends string> {
  value: T;
  label: string;
}

function PillGroup<T extends string>({
  options,
  value,
  onChange,
  stretch,
  accessibilityLabel,
}: {
  options: readonly PillOption<T>[];
  value: T;
  onChange: (value: T) => void;
  stretch?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <View
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="radiogroup"
      style={styles.pillGroup}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            accessibilityLabel={option.label}
            accessibilityRole="radio"
            accessibilityState={{ selected, checked: selected }}
            key={option.value}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [
              styles.choice,
              stretch && styles.choiceStretch,
              selected && styles.choiceSelected,
              pressed && !selected && styles.choicePressed,
            ]}
          >
            <Text
              color={selected ? "onAccent" : "label"}
              maxFontSizeMultiplier={1.4}
              tabular
              variant="subheadline"
              weight="600"
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// --- Quick create -------------------------------------------------------------

type When = { kind: "offset"; minutes: number } | { kind: "tomorrow9" };

const PRESETS: readonly { label: string; when: When }[] = [
  { label: "+5m", when: { kind: "offset", minutes: 5 } },
  { label: "+10m", when: { kind: "offset", minutes: 10 } },
  { label: "+30m", when: { kind: "offset", minutes: 30 } },
  { label: "+1h", when: { kind: "offset", minutes: 60 } },
  { label: "+2h", when: { kind: "offset", minutes: 120 } },
  { label: "Tomorrow 9a", when: { kind: "tomorrow9" } },
];

const URGENCY_OPTIONS: readonly PillOption<AlarmUrgency>[] = [
  { value: "critical", label: "Critical" },
  { value: "time_sensitive", label: "Time-sensitive" },
  { value: "active", label: "Standard" },
];

type RepeatChoice = "once" | `${AlarmRepeatMinutes}`;
const REPEAT_OPTIONS: readonly PillOption<RepeatChoice>[] = [
  { value: "once", label: "Once" },
  { value: "1", label: "1m" },
  { value: "2", label: "2m" },
  { value: "5", label: "5m" },
  { value: "10", label: "10m" },
];

const MAX_OFFSET_MINUTES = 7 * 24 * 60;

function fireTime(when: When, now: number): Date {
  if (when.kind === "offset") return new Date(now + when.minutes * 60_000);
  const date = new Date(now);
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date;
}

function sameWhen(a: When, b: When): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === "tomorrow9" || (b.kind === "offset" && a.minutes === b.minutes);
}

/** An optional link: empty, or a valid `https://` address. */
function linkProblem(link: string): string | null {
  const value = link.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname) return "Use an https:// link.";
    return null;
  } catch {
    return "Use an https:// link.";
  }
}

function CreateAlarmSheet({
  visible,
  onClose,
  onCreated,
}: {
  visible: boolean;
  onClose: () => void;
  onCreated: (alarm: AlarmDto) => void;
}) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState<When>({ kind: "offset", minutes: 10 });
  const [minutesText, setMinutesText] = useState("10");
  const [urgency, setUrgency] = useState<AlarmUrgency>("time_sensitive");
  const [sound, setSound] = useState<HarkPageSound | null>(null);
  const [repeat, setRepeat] = useState<RepeatChoice>("once");
  const [note, setNote] = useState("");
  const [link, setLink] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [now, setNow] = useState(() => Date.now());

  // Every time it opens, it starts fresh.
  useEffect(() => {
    if (!visible) return;
    setTitle("");
    setWhen({ kind: "offset", minutes: 10 });
    setMinutesText("10");
    setUrgency("time_sensitive");
    setSound(null);
    setRepeat("once");
    setNote("");
    setLink("");
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(tick);
  }, [visible]);

  const fireAt = useMemo(() => fireTime(when, now), [when, now]);
  const problem = linkProblem(link);
  const canSave = title.trim().length > 0 && problem === null && !saving;

  const chooseWhen = (next: When) => {
    setWhen(next);
    if (next.kind === "offset") setMinutesText(String(next.minutes));
  };
  const step = (delta: number) => {
    const current = when.kind === "offset" ? when.minutes : 0;
    const next = Math.min(MAX_OFFSET_MINUTES, Math.max(1, current + delta));
    chooseWhen({ kind: "offset", minutes: next });
  };
  const typeMinutes = (text: string) => {
    const digits = text.replace(/[^0-9]/g, "").slice(0, 5);
    setMinutesText(digits);
    const minutes = Number(digits);
    if (digits && minutes >= 1) {
      setWhen({ kind: "offset", minutes: Math.min(MAX_OFFSET_MINUTES, minutes) });
    }
  };

  const save = async () => {
    if (!canSave || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await createAlarm({
        title: title.trim(),
        fireAt: fireTime(when, Date.now()).toISOString(),
        urgency,
        ...(sound ? { sound } : {}),
        ...(repeat !== "once" ? { repeatEveryMinutes: Number(repeat) as AlarmRepeatMinutes } : {}),
        ...(note.trim() ? { body: note.trim() } : {}),
        ...(link.trim() ? { url: link.trim() } : {}),
      });
      haptic.success();
      onCreated(result.alarm);
      if (result.deviceCount === 0) {
        Alert.alert(
          "No Devices Registered",
          "The alarm is saved, but no device is set up to ring yet. Finish setup on this iPhone to hear it.",
        );
      } else if (urgency === "critical" && result.criticalAlertsAuthorizedCount === 0) {
        Alert.alert(
          "Critical Alerts Are Off",
          "This alarm will ring as a regular notification, so Silent mode and Focus can mute it. Allow Critical Alerts so it always sounds.",
          [
            { text: "Not Now", style: "cancel" },
            { text: "Set Up", onPress: () => router.push("/critical-alerts") },
          ],
        );
      }
    } catch (error) {
      alertFailure("Couldn’t Set Alarm", error);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Modal
      animationType="slide"
      onRequestClose={onClose}
      presentationStyle="pageSheet"
      visible={visible}
    >
      <View style={styles.sheet}>
        <View style={styles.sheetBar}>
          <Pressable
            accessibilityLabel="Cancel"
            accessibilityRole="button"
            hitSlop={8}
            onPress={onClose}
            style={({ pressed }) => [styles.barButton, pressed && styles.choicePressed]}
          >
            <SymbolView name="xmark" size={16} tintColor={colors.label} weight="semibold" />
          </Pressable>
          <Text accessibilityRole="header" style={styles.sheetTitle} variant="headline">
            New Alarm
          </Text>
          <Pressable
            accessibilityLabel="Set Alarm"
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSave, busy: saving }}
            disabled={!canSave}
            onPress={() => void save()}
            style={({ pressed }) => [
              styles.saveButton,
              !canSave && styles.inactive,
              pressed && styles.saveButtonPressed,
            ]}
          >
            <Text color="onAccent" maxFontSizeMultiplier={1.3} variant="subheadline" weight="600">
              {saving ? "Setting…" : "Set"}
            </Text>
          </Pressable>
        </View>
        <KeyboardAvoidingView behavior="padding" style={styles.flex}>
          <ScrollView
            contentContainerStyle={[styles.form, { paddingBottom: insets.bottom + space.xxl }]}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.card}>
              <TextInput
                accessibilityLabel="Title"
                autoFocus
                maxLength={160}
                onChangeText={setTitle}
                placeholder="What’s it for?"
                placeholderTextColor={colors.tertiaryLabel}
                returnKeyType="done"
                style={styles.input}
                value={title}
              />
            </View>

            <FormSection
              detail={`${formatAlarmDay(fireAt, now)} at ${formatAlarmTime(fireAt)}`}
              title="When"
            >
              <View style={styles.wrap}>
                {PRESETS.map((preset) => {
                  const selected = sameWhen(preset.when, when);
                  return (
                    <Pressable
                      accessibilityLabel={preset.label}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      key={preset.label}
                      onPress={() => chooseWhen(preset.when)}
                      style={({ pressed }) => [
                        styles.choice,
                        selected && styles.choiceSelected,
                        pressed && !selected && styles.choicePressed,
                      ]}
                    >
                      <Text
                        color={selected ? "onAccent" : "label"}
                        maxFontSizeMultiplier={1.4}
                        tabular
                        variant="subheadline"
                        weight="600"
                      >
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={styles.stepper}>
                <StepButton label="5 minutes earlier" onPress={() => step(-5)} symbol="minus" />
                <View style={styles.minutesField}>
                  <TextInput
                    accessibilityLabel="Minutes from now"
                    keyboardType="number-pad"
                    onChangeText={typeMinutes}
                    placeholder="10"
                    placeholderTextColor={colors.tertiaryLabel}
                    selectTextOnFocus
                    style={styles.minutesInput}
                    value={when.kind === "offset" ? minutesText : ""}
                  />
                  <Text color="secondaryLabel" variant="subheadline">
                    min from now
                  </Text>
                </View>
                <StepButton label="5 minutes later" onPress={() => step(5)} symbol="plus" />
              </View>
            </FormSection>

            <FormSection title="Urgency">
              <PillGroup onChange={setUrgency} options={URGENCY_OPTIONS} stretch value={urgency} />
            </FormSection>

            <FormSection title="Repeat Until Dismissed">
              <PillGroup onChange={setRepeat} options={REPEAT_OPTIONS} stretch value={repeat} />
            </FormSection>

            <FormSection title="Sound">
              <View style={styles.card}>
                {[null, ...HARK_PAGE_SOUND_CATALOG.map((entry) => entry.id)].map((id, index) => {
                  const selected = sound === id;
                  const meta = id ? HARK_PAGE_SOUND_CATALOG.find((entry) => entry.id === id) : null;
                  return (
                    <Pressable
                      accessibilityLabel={spoken(soundLabel(id), meta?.description)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected, checked: selected }}
                      key={id ?? "default"}
                      onPress={() => setSound(id)}
                      style={({ pressed }) => [
                        styles.soundRow,
                        index > 0 && styles.soundSeparator,
                        pressed && styles.soundPressed,
                      ]}
                    >
                      <View style={styles.flex}>
                        <Text variant="body">{soundLabel(id)}</Text>
                        <Text color="secondaryLabel" numberOfLines={1} variant="footnote">
                          {meta?.description ?? "Your usual alarm sound"}
                        </Text>
                      </View>
                      {selected ? (
                        <SymbolView
                          name="checkmark"
                          size={17}
                          tintColor={colors.accent}
                          weight="semibold"
                        />
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            </FormSection>

            <FormSection title="Details">
              <View style={styles.card}>
                <TextInput
                  accessibilityLabel="Note"
                  maxLength={500}
                  multiline
                  onChangeText={setNote}
                  placeholder="Note (optional)"
                  placeholderTextColor={colors.tertiaryLabel}
                  style={[styles.input, styles.note]}
                  value={note}
                />
                <View style={styles.inputSeparator} />
                <TextInput
                  accessibilityLabel="Link"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  onChangeText={setLink}
                  placeholder="https:// link (optional)"
                  placeholderTextColor={colors.tertiaryLabel}
                  style={styles.input}
                  textContentType="URL"
                  value={link}
                />
              </View>
              {problem ? (
                <Text color="danger" style={styles.hint} variant="footnote">
                  {problem}
                </Text>
              ) : null}
            </FormSection>
          </ScrollView>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

function FormSection({
  title,
  detail,
  children,
}: {
  title: string;
  detail?: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.formSection}>
      <View style={styles.formHeader}>
        <Text accessibilityRole="header" color="secondaryLabel" variant="subheadline" weight="500">
          {title}
        </Text>
        {detail ? (
          <Text color="label" tabular variant="subheadline" weight="600">
            {detail}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function StepButton({
  symbol,
  label,
  onPress,
}: {
  symbol: SFSymbol;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.stepButton, pressed && styles.choicePressed]}
    >
      <SymbolView name={symbol} size={15} tintColor={colors.label} weight="semibold" />
    </Pressable>
  );
}

const CHOICE_HEIGHT = 36;

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  filters: {
    paddingTop: space.xs,
    paddingBottom: space.xs,
  },
  row: {
    alignItems: "center",
    gap: metrics.rowAccessoryGap,
    paddingVertical: space.s,
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space.xs,
  },
  rowTime: {
    fontWeight: "700",
  },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: "continuous",
  },
  pillGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.xs,
  },
  choice: {
    minHeight: CHOICE_HEIGHT,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.capsule(CHOICE_HEIGHT),
    borderCurve: "continuous",
    backgroundColor: palette.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.separator,
  },
  choiceStretch: {
    flexGrow: 1,
  },
  choiceSelected: {
    backgroundColor: palette.accent,
    borderColor: palette.accent,
  },
  choicePressed: {
    backgroundColor: palette.fillPressed,
  },
  inactive: {
    opacity: 0.45,
  },
  sheet: {
    flex: 1,
    backgroundColor: palette.groupedBackground,
  },
  sheetBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    backgroundColor: palette.groupedBackground,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.separator,
  },
  sheetTitle: {
    flex: 1,
    textAlign: "center",
  },
  barButton: {
    width: metrics.hitTarget,
    height: metrics.hitTarget,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: metrics.hitTarget / 2,
    backgroundColor: palette.fill,
  },
  saveButton: {
    minWidth: metrics.hitTarget + 16,
    height: 36,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.capsule(36),
    borderCurve: "continuous",
    backgroundColor: palette.accent,
  },
  saveButtonPressed: {
    backgroundColor: palette.accentPressed,
  },
  form: {
    padding: space.m,
    gap: space.xl,
  },
  formSection: {
    gap: space.xs,
  },
  formHeader: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: space.xs,
    paddingHorizontal: 4,
  },
  card: {
    backgroundColor: palette.cell,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.separator,
    overflow: "hidden",
  },
  input: {
    minHeight: 48,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 17,
    color: palette.label,
  },
  note: {
    minHeight: 88,
    textAlignVertical: "top",
  },
  inputSeparator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 14,
    backgroundColor: palette.separator,
  },
  hint: {
    paddingHorizontal: 4,
  },
  wrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.xs,
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    marginTop: space.xs,
  },
  stepButton: {
    width: metrics.hitTarget,
    height: metrics.hitTarget,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: metrics.hitTarget / 2,
    backgroundColor: palette.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.separator,
  },
  minutesField: {
    flex: 1,
    minHeight: metrics.hitTarget,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 14,
    borderRadius: radius.capsule(metrics.hitTarget),
    borderCurve: "continuous",
    backgroundColor: palette.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.separator,
  },
  minutesInput: {
    minWidth: 40,
    fontSize: 17,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    textAlign: "right",
    color: palette.label,
  },
  soundRow: {
    minHeight: metrics.rowMinHeight,
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  soundSeparator: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.separator,
  },
  soundPressed: {
    backgroundColor: palette.fillPressed,
  },
});
