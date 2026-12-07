import {
  ALARM_DEFAULT_MAX_RINGS,
  ALARM_MAX_RINGS_LIMIT,
  ALARM_REPEAT_MINUTES,
  type AlarmCreateInput,
  type AlarmDto,
  type AlarmRepeatMinutes,
  type AlarmSnoozeMinutes,
  type AlarmUpdateInput,
  type AlarmUrgency,
  HARK_PAGE_SOUND_CATALOG,
  type HarkPageSound,
} from "@hark/contracts";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { ErrorText, LIST_PANEL, SectionHeading } from "../../components/DashboardKit";
import { AlarmsIcon } from "../../components/dashboard/AppFrame";
import { api } from "../../lib/api";
import { errorMessage, useNow } from "../../lib/format";
import {
  ArrowUpRightIcon,
  Badge,
  Button,
  CloseIcon,
  ConfirmDialog,
  CopyField,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  Input,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  StatusDot,
  Textarea,
  type Tone,
  Toolbar,
} from "../../ui";

type Tab = "upcoming" | "history" | "all";

const TABS: { value: Tab; label: string }[] = [
  { value: "upcoming", label: "Upcoming" },
  { value: "history", label: "History" },
  { value: "all", label: "All" },
];

const REFRESH_MS = 15_000;
const CLI_EXAMPLE = 'sidetone alarms create "Standup" --in 15m --repeat 2';
const TITLE_MAX = 160;
const BODY_MAX = 500;
const KEY_MAX = 120;

const URGENCY_LABEL: Record<AlarmUrgency, string> = {
  critical: "Critical",
  time_sensitive: "Time-sensitive",
  active: "Standard",
};

const URGENCY_OPTIONS: { value: AlarmUrgency; label: string }[] = [
  { value: "critical", label: "Critical — rings through Silent & Focus" },
  { value: "time_sensitive", label: "Time-sensitive — breaks through Focus" },
  { value: "active", label: "Standard" },
];

const SOUND_LABEL = new Map(HARK_PAGE_SOUND_CATALOG.map((sound) => [sound.id, sound.label]));

const SOUND_OPTIONS = [
  { value: "", label: "Personal default" },
  ...HARK_PAGE_SOUND_CATALOG.map((sound) => ({ value: sound.id, label: sound.label })),
];

const REPEAT_OPTIONS = [
  { value: "0", label: "Ring once" },
  ...ALARM_REPEAT_MINUTES.map((minutes) => ({
    value: String(minutes),
    label: `Every ${minutes}m`,
  })),
];

const MAX_RING_OPTIONS = Array.from({ length: ALARM_MAX_RINGS_LIMIT }, (_, index) => ({
  value: String(index + 1),
  label: index === 0 ? "1 ring" : `${index + 1} rings`,
}));

const STATUS: Record<AlarmDto["status"], { label: string; tone: Tone }> = {
  scheduled: { label: "Scheduled", tone: "ok" },
  ringing: { label: "Ringing", tone: "critical" },
  snoozed: { label: "Snoozed", tone: "warning" },
  fired: { label: "Rang", tone: "neutral" },
  dismissed: { label: "Dismissed", tone: "neutral" },
  canceled: { label: "Canceled", tone: "neutral" },
};

const EDITABLE = new Set<AlarmDto["status"]>(["scheduled", "snoozed"]);

/** Quiet metadata label, flat on the panel. */
const META_CHIP =
  "inline-flex h-[22px] max-w-full shrink-0 items-center gap-1 truncate rounded-badge border border-edge px-2 text-micro whitespace-nowrap text-fg-muted tabular-nums";

// Time words ---------------------------------------------------------------

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayAndDate = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const fullDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function startOfDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** "Today, 3:00 PM", "Tomorrow, 9:00 AM", "Mon, Dec 9, 3:00 PM". */
function whenLabel(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / 86_400_000);
  const time = clock.format(ms);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Tomorrow, ${time}`;
  if (days === -1) return `Yesterday, ${time}`;
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return `${sameYear ? dayAndDate.format(ms) : fullDate.format(ms)}, ${time}`;
}

/** "in 42s", "in 42m", "in 2h 05m", "3d ago". */
function relativeLabel(deltaMs: number): string {
  const seconds = Math.round(Math.abs(deltaMs) / 1000);
  if (seconds < 1) return "now";
  let span: string;
  if (seconds < 60) span = `${seconds}s`;
  else if (seconds < 3600) span = `${Math.floor(seconds / 60)}m`;
  else if (seconds < 86_400) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    span = `${hours}h ${String(minutes).padStart(2, "0")}m`;
  } else {
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3600);
    span = hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  return deltaMs > 0 ? `in ${span}` : `${span} ago`;
}

function Countdown({ at }: { at: string }) {
  const now = useNow(1000);
  return <span className="tabular-nums">{relativeLabel(Date.parse(at) - now)}</span>;
}

/** The moment an alarm row is about: the next ring for live alarms, the ending for past ones. */
function rowMoment(alarm: AlarmDto): string {
  if (EDITABLE.has(alarm.status) || alarm.status === "ringing") {
    return alarm.nextRingAt ?? alarm.snoozedUntil ?? alarm.fireAt;
  }
  return alarm.dismissedAt ?? alarm.canceledAt ?? alarm.firedAt ?? alarm.fireAt;
}

function urlHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** `datetime-local` value in the browser's own timezone. */
function toLocalInput(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function minuteFromNow(minutes: number): number {
  const date = new Date(Date.now() + minutes * 60_000);
  date.setSeconds(0, 0);
  return date.getTime();
}

function tomorrowAtNine(): number {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date.getTime();
}

// Page ---------------------------------------------------------------------

interface Notice {
  id: string;
  message: string;
}

/**
 * `/dashboard/alarms`: alarms the signed-in person or their agents scheduled.
 * Ringing alarms sit on top with Dismiss and Snooze; below, upcoming alarms
 * can be edited or canceled, and past ones are kept as history.
 */
export function AlarmsPage() {
  const [tab, setTab] = useState<Tab>("upcoming");
  const [lists, setLists] = useState<Partial<Record<Tab, AlarmDto[]>>>({});
  const [ringing, setRinging] = useState<AlarmDto[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ id: string; action: string } | null>(null);
  const [editor, setEditor] = useState<
    { mode: "create" } | { mode: "edit"; alarm: AlarmDto } | null
  >(null);
  const [canceling, setCanceling] = useState<AlarmDto | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const seq = useRef(0);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useEffect(() => {
    document.title = "Alarms — Sidetone";
  }, []);

  const load = useCallback(async (which: Tab) => {
    const mine = ++seq.current;
    try {
      const [list, ring] = await Promise.all([api.listAlarms(which), api.listAlarms("ringing")]);
      if (mine !== seq.current) return;
      setLists((current) => ({ ...current, [which]: list.alarms }));
      setRinging(ring.alarms);
      setLoadError(null);
    } catch (error) {
      if (mine !== seq.current) return;
      setLoadError(errorMessage(error, "Couldn't load your alarms."));
    }
  }, []);

  useEffect(() => {
    void load(tab);
  }, [load, tab]);

  // Refresh quietly while the tab is visible, and right away when it comes back.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void load(tabRef.current);
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const current = lists[tab] ?? null;
  const rows = current?.filter((alarm) => alarm.status !== "ringing") ?? null;

  // When the soonest alarm is due, fetch again so it moves into Ringing without waiting.
  const soonest = rows
    ?.filter((alarm) => EDITABLE.has(alarm.status))
    .map((alarm) => Date.parse(rowMoment(alarm)))
    .filter((ms) => Number.isFinite(ms))
    .sort((a, b) => a - b)[0];
  useEffect(() => {
    if (soonest === undefined) return;
    const wait = soonest - Date.now() + 2000;
    if (wait < 0 || wait > REFRESH_MS) return;
    const timer = window.setTimeout(() => void load(tabRef.current), wait);
    return () => window.clearTimeout(timer);
  }, [soonest, load]);

  const applyAlarm = (alarm: AlarmDto) => {
    setLists((all) => {
      const next: Partial<Record<Tab, AlarmDto[]>> = {};
      for (const [key, list] of Object.entries(all) as [Tab, AlarmDto[]][]) {
        next[key] = list.map((item) => (item.id === alarm.id ? alarm : item));
      }
      return next;
    });
    setRinging((list) =>
      alarm.status === "ringing"
        ? list.map((item) => (item.id === alarm.id ? alarm : item))
        : list.filter((item) => item.id !== alarm.id),
    );
  };

  const act = async (alarm: AlarmDto, action: string, run: () => Promise<{ alarm: AlarmDto }>) => {
    setBusy({ id: alarm.id, action });
    setActionError(null);
    try {
      const result = await run();
      applyAlarm(result.alarm);
      void load(tabRef.current);
    } catch (error) {
      setActionError(errorMessage(error, "That didn't work. Try again."));
      void load(tabRef.current);
    } finally {
      setBusy(null);
    }
  };

  const dismiss = (alarm: AlarmDto) => act(alarm, "dismiss", () => api.dismissAlarm(alarm.id));
  const snooze = (alarm: AlarmDto, minutes: AlarmSnoozeMinutes) =>
    act(alarm, `snooze-${minutes}`, () => api.snoozeAlarm(alarm.id, minutes));

  const confirmCancel = async () => {
    if (!canceling) return;
    setBusy({ id: canceling.id, action: "cancel" });
    setCancelError(null);
    try {
      const result = await api.cancelAlarm(canceling.id);
      applyAlarm(result.alarm);
      setCanceling(null);
      void load(tabRef.current);
    } catch (error) {
      setCancelError(errorMessage(error, "Couldn't cancel this alarm."));
    } finally {
      setBusy(null);
    }
  };

  const onSaved = (alarm: AlarmDto, created?: { deviceCount: number; critical: number }) => {
    setEditor(null);
    applyAlarm(alarm);
    if (created) {
      if (created.deviceCount === 0) {
        setNotice({
          id: alarm.id,
          message:
            "No iPhone is signed in to Sidetone yet, so this alarm has nowhere to ring. Sign in on your iPhone to get it.",
        });
      } else if (alarm.urgency === "critical" && created.critical === 0) {
        setNotice({
          id: alarm.id,
          message:
            "None of your iPhones have Critical Alerts turned on yet. This alarm will ring as Time-sensitive until you allow Critical Alerts in Sidetone on your iPhone.",
        });
      } else {
        setNotice(null);
      }
    }
    void load(tabRef.current);
  };

  const newAlarm = (
    <Button onClick={() => setEditor({ mode: "create" })} variant="primary">
      New alarm
    </Button>
  );

  return (
    <div className="max-w-[56rem] min-w-0">
      <PageHeader
        actions={newAlarm}
        description="Scheduled Critical Alerts managed by you or your agents."
        title="Alarms"
      />

      {notice ? (
        <div
          className="mb-5 flex items-start gap-3 rounded-card border border-edge-strong bg-track py-3 pr-2 pl-4"
          role="status"
        >
          <StatusDot className="mt-[7px]" tone="warning" />
          <p className="min-w-0 flex-1 text-small text-fg">{notice.message}</p>
          <IconButton
            icon={<CloseIcon />}
            label="Dismiss notice"
            onClick={() => setNotice(null)}
            size="sm"
          />
        </div>
      ) : null}

      {ringing.length > 0 ? (
        <section aria-labelledby="alarms-ringing-heading" className="mb-8">
          <SectionHeading id="alarms-ringing-heading" title="Ringing now" />
          <ul className="flex flex-col gap-3">
            {ringing.map((alarm) => (
              <RingingCard
                alarm={alarm}
                busy={busy?.id === alarm.id ? busy.action : null}
                key={alarm.id}
                onDismiss={() => void dismiss(alarm)}
                onSnooze={(minutes) => void snooze(alarm, minutes)}
              />
            ))}
          </ul>
        </section>
      ) : null}

      <Toolbar>
        <SegmentedControl label="Show alarms" onChange={setTab} options={TABS} value={tab} />
      </Toolbar>

      {actionError ? <ErrorText>{actionError}</ErrorText> : null}
      {loadError && !current ? <ErrorText>{loadError}</ErrorText> : null}

      <div className="mt-3">
        {rows === null ? (
          loadError ? null : (
            <ListSkeleton />
          )
        ) : rows.length === 0 ? (
          tab === "history" ? (
            <EmptyState
              description="Dismissed, rung and canceled alarms show up here."
              icon={<AlarmsIcon />}
              title="No past alarms"
            />
          ) : (
            <EmptyState
              action={
                <div className="flex w-full flex-col items-center gap-4">
                  {newAlarm}
                  <CopyField className="w-full max-w-md text-left" value={CLI_EXAMPLE} />
                  <p className="text-micro text-fg-muted">
                    Agents can schedule one with the{" "}
                    <code className="font-mono">alarms_create</code> MCP tool.
                  </p>
                </div>
              }
              description="Set one here, or let an agent ring your iPhone when it's time: a standup, a build, a meeting link."
              icon={<AlarmsIcon />}
              title={tab === "all" ? "No alarms yet" : "No upcoming alarms"}
            />
          )
        ) : (
          <ul className={LIST_PANEL}>
            {rows.map((alarm) => (
              <AlarmRow
                alarm={alarm}
                busy={busy?.id === alarm.id}
                key={alarm.id}
                onCancel={() => {
                  setCancelError(null);
                  setCanceling(alarm);
                }}
                onEdit={() => setEditor({ mode: "edit", alarm })}
              />
            ))}
          </ul>
        )}
      </div>

      {editor ? (
        <AlarmDialog
          alarm={editor.mode === "edit" ? editor.alarm : null}
          onClose={() => setEditor(null)}
          onSaved={onSaved}
        />
      ) : null}

      <ConfirmDialog
        busy={busy?.action === "cancel"}
        cancelLabel="Keep"
        confirmLabel="Cancel alarm"
        danger
        description={
          canceling ? `“${canceling.title}” won't ring. This can't be undone.` : undefined
        }
        error={cancelError}
        onClose={() => setCanceling(null)}
        onConfirm={confirmCancel}
        open={canceling !== null}
        title="Cancel this alarm?"
      />
    </div>
  );
}

function ListSkeleton() {
  return (
    <ul aria-busy="true" aria-label="Loading alarms" className={LIST_PANEL}>
      {[0, 1, 2].map((index) => (
        <li className="flex items-center gap-3 py-4" key={index}>
          <Skeleton className="size-1.5" round />
          <div className="min-w-0 flex-1">
            <Skeleton className="h-4 w-48 max-w-full" />
            <Skeleton className="mt-2 h-3 w-32 max-w-full" />
          </div>
          <Skeleton className="h-4 w-24" />
        </li>
      ))}
    </ul>
  );
}

// Ringing ------------------------------------------------------------------

function RingingCard({
  alarm,
  busy,
  onDismiss,
  onSnooze,
}: {
  alarm: AlarmDto;
  busy: string | null;
  onDismiss: () => void;
  onSnooze: (minutes: AlarmSnoozeMinutes) => void;
}) {
  const since = alarm.firedAt ?? alarm.fireAt;
  return (
    <li className="sunk rounded-card bg-pit p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-fg-muted">
        <span className="inline-flex items-center gap-2 font-medium text-fg">
          <StatusDot tone="critical" />
          Ringing
        </span>
        {alarm.maxRings > 1 ? (
          <span className="tabular-nums">
            Ring {Math.max(1, alarm.ringCount)} of {alarm.maxRings}
          </span>
        ) : null}
        <span className="tabular-nums">
          since {clock.format(Date.parse(since))} · <Countdown at={since} />
        </span>
      </div>
      <h3 className="mt-2 text-[16px] leading-6 font-medium break-words text-fg">{alarm.title}</h3>
      {alarm.body ? (
        <p className="mt-1 text-body break-words whitespace-pre-line text-fg-muted">{alarm.body}</p>
      ) : null}
      {alarm.url ? (
        <a
          className="mt-2 inline-flex max-w-full items-center gap-1 text-small font-medium text-fg underline decoration-edge-strong underline-offset-4 t-quick hover:decoration-fg"
          href={alarm.url}
          rel="noopener noreferrer"
          target="_blank"
        >
          <span className="truncate">{urlHost(alarm.url)}</span>
          <ArrowUpRightIcon className="shrink-0 text-fg-muted" />
        </a>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button
          disabled={busy !== null && busy !== "dismiss"}
          loading={busy === "dismiss"}
          onClick={onDismiss}
          variant="primary"
        >
          Dismiss
        </Button>
        {([5, 10, 15] as const).map((minutes, index) => (
          <Button
            aria-label={`Snooze ${minutes} minutes`}
            className="tabular-nums"
            disabled={busy !== null && busy !== `snooze-${minutes}`}
            key={minutes}
            loading={busy === `snooze-${minutes}`}
            onClick={() => onSnooze(minutes)}
          >
            {index === 0 ? `Snooze ${minutes}m` : `${minutes}m`}
          </Button>
        ))}
      </div>
    </li>
  );
}

// Rows ---------------------------------------------------------------------

function AlarmRow({
  alarm,
  busy,
  onEdit,
  onCancel,
}: {
  alarm: AlarmDto;
  busy: boolean;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const status = STATUS[alarm.status];
  const moment = rowMoment(alarm);
  const live = EDITABLE.has(alarm.status);
  const sound = SOUND_LABEL.get(alarm.effectiveSound) ?? alarm.effectiveSound;

  return (
    <li className="flex min-w-0 flex-col gap-3 py-4 sm:flex-row sm:items-start sm:gap-5">
      <div className="flex min-w-0 flex-1 gap-3">
        <span className="flex h-6 items-center">
          <StatusDot tone={status.tone} />
          <span className="sr-only">{status.label}</span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <p className="max-w-full min-w-0 truncate text-body leading-6 font-medium text-fg">
              {alarm.title}
            </p>
            {alarm.source ? (
              <Badge className="max-w-full truncate" dot={false}>
                {alarm.source}
              </Badge>
            ) : null}
            {alarm.url ? (
              <a
                className={`${META_CHIP} text-fg t-quick hover:border-edge-strong`}
                href={alarm.url}
                rel="noopener noreferrer"
                target="_blank"
              >
                <span className="truncate">{urlHost(alarm.url)}</span>
                <ArrowUpRightIcon className="size-3 shrink-0 text-fg-muted" />
              </a>
            ) : null}
          </div>
          {alarm.body ? (
            <p className="mt-0.5 truncate text-small text-fg-muted">{alarm.body}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {!live ? <span className={META_CHIP}>{status.label}</span> : null}
            <span className={META_CHIP}>{URGENCY_LABEL[alarm.urgency]}</span>
            <span className={META_CHIP}>{alarm.sound ? sound : `Default · ${sound}`}</span>
            {alarm.repeatEveryMinutes ? (
              <span className={META_CHIP}>
                Every {alarm.repeatEveryMinutes}m · max {alarm.maxRings}×
              </span>
            ) : null}
            {alarm.status === "snoozed" && alarm.snoozedUntil ? (
              <span className={META_CHIP}>
                Snoozed until {clock.format(Date.parse(alarm.snoozedUntil))}
              </span>
            ) : null}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 pl-[18px] sm:flex-col sm:items-end sm:pl-0">
        <div className="min-w-0 text-left sm:min-w-[9.5rem] sm:text-right">
          <p className="text-small font-medium whitespace-nowrap text-fg tabular-nums">
            <time dateTime={moment}>{whenLabel(moment)}</time>
          </p>
          <p className="text-small whitespace-nowrap text-fg-muted">
            <Countdown at={moment} />
          </p>
        </div>
        {live ? (
          <div className="flex items-center gap-1">
            <Button disabled={busy} onClick={onEdit} size="sm" variant="ghost">
              Edit
            </Button>
            <Button disabled={busy} onClick={onCancel} size="sm" variant="ghost">
              Cancel
            </Button>
          </div>
        ) : null}
      </div>
    </li>
  );
}

// Create / edit -------------------------------------------------------------

interface FormState {
  title: string;
  when: string;
  body: string;
  url: string;
  urgency: AlarmUrgency;
  sound: "" | HarkPageSound;
  repeat: string;
  maxRings: string;
  key: string;
}

type FormErrors = Partial<Record<"title" | "when" | "body" | "url" | "key", string>>;

function initialForm(alarm: AlarmDto | null): FormState {
  if (!alarm) {
    return {
      title: "",
      when: toLocalInput(minuteFromNow(30)),
      body: "",
      url: "",
      urgency: "critical",
      sound: "",
      repeat: "0",
      maxRings: String(ALARM_DEFAULT_MAX_RINGS),
      key: "",
    };
  }
  return {
    title: alarm.title,
    when: toLocalInput(Date.parse(alarm.nextRingAt ?? alarm.fireAt)),
    body: alarm.body ?? "",
    url: alarm.url ?? "",
    urgency: alarm.urgency,
    sound: alarm.sound ?? "",
    repeat: alarm.repeatEveryMinutes ? String(alarm.repeatEveryMinutes) : "0",
    maxRings: String(alarm.repeatEveryMinutes ? alarm.maxRings : ALARM_DEFAULT_MAX_RINGS),
    key: alarm.key ?? "",
  };
}

function validate(form: FormState, whenChanged: boolean): FormErrors {
  const errors: FormErrors = {};
  const title = form.title.trim();
  if (!title) errors.title = "Give the alarm a title.";
  else if (title.length > TITLE_MAX) errors.title = `Keep it under ${TITLE_MAX} characters.`;
  const ms = Date.parse(form.when);
  if (!form.when || !Number.isFinite(ms)) errors.when = "Pick a date and time.";
  else if (whenChanged && ms <= Date.now()) errors.when = "Pick a time in the future.";
  if (form.body.trim().length > BODY_MAX) errors.body = `Keep it under ${BODY_MAX} characters.`;
  const url = form.url.trim();
  if (url) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(url);
    } catch {}
    if (parsed?.protocol !== "https:") errors.url = "Use a full https:// link.";
  }
  if (form.key.trim().length > KEY_MAX) errors.key = `Keep it under ${KEY_MAX} characters.`;
  return errors;
}

function AlarmDialog({
  alarm,
  onClose,
  onSaved,
}: {
  alarm: AlarmDto | null;
  onClose: () => void;
  onSaved: (alarm: AlarmDto, created?: { deviceCount: number; critical: number }) => void;
}) {
  const editing = alarm !== null;
  const [initial] = useState(() => initialForm(alarm));
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<FormErrors>({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const formId = useId();

  const whenChanged = form.when !== initial.when;
  const repeating = form.repeat !== "0";

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    const next = { ...form, [key]: value };
    setForm(next);
    if (submitted) setErrors(validate(next, !editing || next.when !== initial.when));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    const found = validate(form, !editing || whenChanged);
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    const title = form.title.trim();
    const body = form.body.trim() || null;
    const url = form.url.trim() || null;
    const sound = form.sound || null;
    const repeatEveryMinutes = repeating ? (Number(form.repeat) as AlarmRepeatMinutes) : null;
    const maxRings = Number(form.maxRings);

    setSaving(true);
    setApiError(null);
    try {
      if (!alarm) {
        const input: AlarmCreateInput = {
          title,
          fireAt: new Date(form.when).toISOString(),
          body,
          url,
          sound,
          urgency: form.urgency,
          repeatEveryMinutes,
          ...(repeating ? { maxRings } : {}),
          ...(form.key.trim() ? { key: form.key.trim() } : {}),
        };
        const result = await api.createAlarm(input);
        onSaved(result.alarm, {
          deviceCount: result.deviceCount,
          critical: result.criticalAlertsAuthorizedCount,
        });
        return;
      }

      const patch: AlarmUpdateInput = {};
      if (title !== initial.title.trim()) patch.title = title;
      if (body !== (initial.body.trim() || null)) patch.body = body;
      if (url !== (initial.url.trim() || null)) patch.url = url;
      if (whenChanged) patch.fireAt = new Date(form.when).toISOString();
      if (form.urgency !== initial.urgency) patch.urgency = form.urgency;
      if (form.sound !== initial.sound) patch.sound = sound;
      if (form.repeat !== initial.repeat) patch.repeatEveryMinutes = repeatEveryMinutes;
      if (repeating && (form.maxRings !== initial.maxRings || form.repeat !== initial.repeat)) {
        patch.maxRings = maxRings;
      }
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      const result = await api.updateAlarm(alarm.id, patch);
      onSaved(result.alarm);
    } catch (error) {
      setApiError(
        errorMessage(error, editing ? "Couldn't save the alarm." : "Couldn't create the alarm."),
      );
    } finally {
      setSaving(false);
    }
  };

  const quickPicks: { label: string; at: () => number }[] = [
    { label: "+10m", at: () => minuteFromNow(10) },
    { label: "+30m", at: () => minuteFromNow(30) },
    { label: "+1h", at: () => minuteFromNow(60) },
    { label: "Tomorrow 9am", at: tomorrowAtNine },
  ];

  return (
    <Dialog
      busy={saving}
      footer={
        <>
          <Button disabled={saving} onClick={onClose} variant="secondary">
            {editing ? "Discard" : "Cancel"}
          </Button>
          <Button form={formId} loading={saving} type="submit" variant="primary">
            {editing ? "Save" : "Create alarm"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="md"
      title={editing ? "Edit alarm" : "New alarm"}
    >
      <form className="flex flex-col gap-4" id={formId} noValidate onSubmit={submit}>
        <Field error={errors.title} label="Title">
          <Input
            data-autofocus
            invalid={Boolean(errors.title)}
            maxLength={TITLE_MAX}
            onChange={(event) => update("title", event.target.value)}
            placeholder="Standup"
            value={form.title}
          />
        </Field>

        <Field error={errors.when} hint={whenHint(form.when)} label="When">
          <Input
            className="tabular-nums [color-scheme:dark]"
            invalid={Boolean(errors.when)}
            min={toLocalInput(Date.now())}
            onChange={(event) => update("when", event.target.value)}
            type="datetime-local"
            value={form.when}
          />
        </Field>
        <div className="-mt-2 flex flex-wrap gap-1.5">
          {quickPicks.map((pick) => (
            <Button
              key={pick.label}
              onClick={() => update("when", toLocalInput(pick.at()))}
              size="sm"
            >
              {pick.label}
            </Button>
          ))}
        </div>

        <Field error={errors.body} label="Note" optional>
          <Textarea
            invalid={Boolean(errors.body)}
            maxLength={BODY_MAX}
            onChange={(event) => update("body", event.target.value)}
            placeholder="What it's for"
            rows={3}
            value={form.body}
          />
        </Field>

        <Field
          error={errors.url}
          hint="A Zoom or Meet link opens from the alarm."
          label="Link"
          optional
        >
          <Input
            autoComplete="off"
            inputMode="url"
            invalid={Boolean(errors.url)}
            mono
            onChange={(event) => update("url", event.target.value)}
            placeholder="https://"
            type="url"
            value={form.url}
          />
        </Field>

        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <Field label="Urgency">
            <Select
              className="w-full"
              onValueChange={(value) => update("urgency", value as AlarmUrgency)}
              options={URGENCY_OPTIONS}
              value={form.urgency}
            />
          </Field>
          <Field label="Sound">
            <Select
              className="w-full"
              onValueChange={(value) => update("sound", value as FormState["sound"])}
              options={SOUND_OPTIONS}
              value={form.sound}
            />
          </Field>
          <Field label="Repeat until dismissed">
            <Select
              className="w-full"
              onValueChange={(value) => update("repeat", value)}
              options={REPEAT_OPTIONS}
              value={form.repeat}
            />
          </Field>
          {repeating ? (
            <Field label="Max rings">
              <Select
                className="w-full"
                onValueChange={(value) => update("maxRings", value)}
                options={MAX_RING_OPTIONS}
                value={form.maxRings}
              />
            </Field>
          ) : null}
        </div>

        {!editing ? (
          showKey ? (
            <Field
              error={errors.key}
              hint="Creating again with the same key updates this alarm instead of adding another."
              label="Dedupe key"
              optional
            >
              <Input
                autoComplete="off"
                invalid={Boolean(errors.key)}
                maxLength={KEY_MAX}
                mono
                onChange={(event) => update("key", event.target.value)}
                placeholder="standup-daily"
                value={form.key}
              />
            </Field>
          ) : (
            <div>
              <Button onClick={() => setShowKey(true)} size="sm" variant="ghost">
                Add a dedupe key
              </Button>
            </div>
          )
        ) : null}

        {apiError ? (
          <p className="text-small text-critical-fg" role="alert">
            {apiError}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function whenHint(value: string): string | undefined {
  const ms = Date.parse(value);
  if (!value || !Number.isFinite(ms)) return undefined;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `${whenLabel(new Date(ms).toISOString())} · ${relativeLabel(ms - Date.now())}${
    zone ? ` · ${zone}` : ""
  }`;
}
