import type {
  CriticalAlertState,
  OncallEscalationStep,
  OncallGroupDto,
  OncallOverrideDto,
  OncallSettingsDto,
  OncallSettingsUpdateInput,
  TeamMemberDto,
} from "@hark/contracts";
import { useEffect, useId, useMemo, useState } from "react";
import { ApiRequestError, api } from "../../lib/api";
import {
  MAX_ESCALATION_LOOPS,
  MAX_ESCALATION_PEOPLE,
  MAX_ESCALATION_STEPS,
  ONCALL_RING_INTERVAL_DEFAULT_SECONDS,
  ONCALL_RING_INTERVAL_MAX_SECONDS,
  ONCALL_RING_INTERVAL_MIN_SECONDS,
  ONCALL_RING_MAX_REPEATS_DEFAULT,
  ONCALL_RING_MAX_REPEATS_LIMIT,
  TEAM_NAME_MAX_CHARS,
} from "../../lib/teams";
import { useConfirm } from "../ConfirmDialog";
import {
  Badge,
  ErrorText,
  errorMessage,
  Field,
  formatDateTime,
  INPUT,
  Modal,
  PersonAvatar,
  Segmented,
  Select,
  Switch,
} from "../DashboardKit";
import { intervalLabel } from "../dashboard/EscalationLadder";
import { primaryButtonSmall, rowButton, rowDangerButton, secondaryButton } from "../ui";

type EscalationTarget = OncallEscalationStep["target"];
type EscalationMode = NonNullable<OncallGroupDto["escalationMode"]>;
type EscalationFinal = NonNullable<OncallGroupDto["escalationFinal"]>;

/** Waited before the last-resort page when a group has no extra steps (the server's default). */
const DEFAULT_FINAL_DELAY_MINUTES = 5;

const TARGET_LABELS: Record<EscalationTarget, string> = {
  next: "the next person in the rotation",
  oncall: "whoever is on call",
  people: "specific people",
  group: "the whole group",
  team: "the whole team",
};

const FINAL_LABELS: Record<EscalationFinal, string> = {
  none: "Nobody",
  group: "Everyone in the group",
  team: "Everyone in the team",
};

/** "Weekly rotation · 4 people · hands off at 09:00 America/New York". */
export function rotationSummary(group: OncallGroupDto): string {
  const count = group.rotation.members.length;
  return `${group.rotation.period === "daily" ? "Daily" : "Weekly"} rotation · ${count} ${
    count === 1 ? "person" : "people"
  } · hands off at ${group.rotation.handoffAt} ${group.rotation.timezone.replaceAll("_", " ")}`;
}

/**
 * Pages whoever is on call in a group, after asking first: this is a real
 * page that rings and escalates. Render `dialog` once, and `status` /
 * `error` wherever they fit the screen.
 */
export function usePageOnCall({
  viewerName,
  onSent,
}: {
  viewerName: string;
  /** The page exists; refresh whatever shows pages. */
  onSent?: () => unknown;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  const send = async (group: OncallGroupDto) => {
    const target = group.current?.person.name ?? "everyone in the group";
    const confirmed = await confirm({
      title: "Page whoever is on call",
      message: `This is a real page. It rings ${target} until someone acknowledges it, and moves on to the next step if nobody does.`,
      confirmLabel: "Send the page",
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const response = await api.createOncallPage(group.id, {
        title: `Test page from ${viewerName}`,
        body: "This is a test. Acknowledge it to confirm on-call works.",
      });
      const notified = response.page.notified[0]?.name ?? target;
      setStatus(
        response.deduplicated
          ? "Merged into the test page that is already open."
          : `Paged ${notified}. Acknowledge it from the iPhone, or from Now.`,
      );
      await onSent?.();
    } catch (err) {
      setError(errorMessage(err, "Could not send the page"));
    } finally {
      setBusy(false);
    }
  };

  return { send, busy, status, error, dialog };
}

/** The next few shifts as a list: the text version of the timeline. */
export function UpcomingShifts({ group }: { group: OncallGroupDto }) {
  if (group.upcoming.length === 0) {
    return <p className="text-sm text-ink-muted">No shifts scheduled.</p>;
  }
  return (
    <ol className="divide-y divide-line">
      {group.upcoming.map((shift, index) => (
        <li
          className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 py-2"
          key={`${shift.startsAt}-${shift.person.userId}`}
        >
          <PersonAvatar person={shift.person} size="sm" />
          <span className="min-w-0 flex-1 truncate text-[15px] text-white">
            {shift.person.name}
          </span>
          {shift.override ? <Badge tone="outline">Override</Badge> : null}
          {index === 0 && group.current ? <Badge tone="ok">Now</Badge> : null}
          <span className="w-full pl-[34px] text-[13px] text-ink-faint tabular-nums sm:w-auto sm:pl-0 sm:text-right">
            {formatDateTime(shift.startsAt)} – {formatDateTime(shift.endsAt)}
          </span>
        </li>
      ))}
    </ol>
  );
}
/** `YYYY-MM-DDTHH:MM` in local time, for datetime-local inputs. */
function toLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function Overrides({
  group,
  members,
  onUpdated,
}: {
  group: OncallGroupDto;
  members: TeamMemberDto[];
  onUpdated: (group: OncallGroupDto) => void;
}) {
  const overrides = group.overrides ?? null;
  const [userId, setUserId] = useState(members[0]?.userId ?? "");
  const [startsAt, setStartsAt] = useState(() => {
    const start = new Date();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + 1);
    return toLocalInput(start);
  });
  const [endsAt, setEndsAt] = useState(() => {
    const end = new Date();
    end.setMinutes(0, 0, 0);
    end.setHours(end.getHours() + 25);
    return toLocalInput(end);
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formId = useId();

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    if (!(end > start)) {
      setError("The override must end after it starts.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { group: next } = await api.addOncallOverride(group.id, {
        userId,
        startsAt: start.toISOString(),
        endsAt: end.toISOString(),
      });
      onUpdated(next);
    } catch (err) {
      setError(errorMessage(err, "Could not add the override"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (override: OncallOverrideDto) => {
    setBusy(true);
    setError(null);
    try {
      onUpdated((await api.removeOncallOverride(group.id, override.id)).group);
    } catch (err) {
      setError(errorMessage(err, "Could not remove the override"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      {overrides && overrides.length > 0 ? (
        <ul className="mt-2 divide-y divide-line">
          {overrides.map((override) => (
            <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-2" key={override.id}>
              <PersonAvatar person={override.person} size="sm" />
              <span className="min-w-0 flex-1 truncate text-[15px] text-white">
                {override.person.name}
              </span>
              <span className="order-last w-full pl-[34px] text-[13px] text-ink-faint tabular-nums sm:order-none sm:w-auto sm:pl-0">
                {formatDateTime(override.startsAt)} – {formatDateTime(override.endsAt)}
              </span>
              <button
                className={rowDangerButton}
                disabled={busy}
                onClick={() => void remove(override)}
                type="button"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        aria-label={`Add an override to ${group.name}`}
        className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.1fr)_minmax(0,1.1fr)]"
        id={formId}
        onSubmit={add}
      >
        <Field label="Who">
          <Select onChange={(event) => setUserId(event.target.value)} value={userId}>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="From">
          <input
            className={`${INPUT} [color-scheme:dark]`}
            onChange={(event) => setStartsAt(event.target.value)}
            required
            type="datetime-local"
            value={startsAt}
          />
        </Field>
        <Field label="To">
          <input
            className={`${INPUT} [color-scheme:dark]`}
            onChange={(event) => setEndsAt(event.target.value)}
            required
            type="datetime-local"
            value={endsAt}
          />
        </Field>
        <div className="sm:col-span-3">
          <button className={secondaryButton} disabled={busy} type="submit">
            {busy ? "Adding…" : "Add override"}
          </button>
        </div>
      </form>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

const DEFAULT_ESCALATION: OncallEscalationStep[] = [
  { afterMinutes: 5, target: "next" },
  { afterMinutes: 10, target: "group" },
];

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function timeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    zones = [];
  }
  return zones.includes(current) ? zones : [current, ...zones];
}

export function GroupModal({
  teamId,
  group,
  groups,
  members,
  initialName = "",
  onClose,
  onSaved,
}: {
  teamId: string;
  group: OncallGroupDto | null;
  groups: OncallGroupDto[];
  /** For a new group, the rotation starts with everyone, in this order. */
  members: TeamMemberDto[];
  /** A new group's name, already filled in. */
  initialName?: string;
  onClose: () => void;
  onSaved: (group: OncallGroupDto) => void;
}) {
  const [name, setName] = useState(group?.name ?? initialName);
  const [rotation, setRotation] = useState<string[]>(
    group
      ? group.rotation.members
          .map((person) => person.userId)
          .filter((id) => members.some((member) => member.userId === id))
      : members.map((member) => member.userId),
  );
  const [period, setPeriod] = useState<"daily" | "weekly">(group?.rotation.period ?? "weekly");
  const [handoffAt, setHandoffAt] = useState(group?.rotation.handoffAt ?? "09:00");
  const [timezone, setTimezone] = useState(group?.rotation.timezone ?? browserTimeZone());
  const [steps, setSteps] = useState<OncallEscalationStep[]>(
    group?.escalation ?? DEFAULT_ESCALATION,
  );
  const [mode, setMode] = useState<EscalationMode>(group?.escalationMode ?? "fan_out");
  const [loops, setLoops] = useState(group?.escalationLoops ?? 0);
  const [final, setFinal] = useState<EscalationFinal>(group?.escalationFinal ?? "none");
  // Strings so a half-typed number isn't clamped; the inputs' min/max validate on submit.
  const [ringInterval, setRingInterval] = useState(
    String(group?.ringIntervalSeconds ?? ONCALL_RING_INTERVAL_DEFAULT_SECONDS),
  );
  const [ringRepeats, setRingRepeats] = useState(
    String(group?.ringMaxRepeats ?? ONCALL_RING_MAX_REPEATS_DEFAULT),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const zones = useMemo(() => timeZones(timezone), [timezone]);
  const byId = new Map(members.map((member) => [member.userId, member]));
  const available = members.filter((member) => !rotation.includes(member.userId));

  const move = (index: number, delta: -1 | 1) =>
    setRotation((current) => {
      const next = [...current];
      const target = index + delta;
      const a = next[index];
      const b = next[target];
      if (a === undefined || b === undefined) return current;
      next[index] = b;
      next[target] = a;
      return next;
    });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (rotation.length === 0) {
      setError("Add at least one person to the rotation.");
      return;
    }
    const empty = steps.findIndex((step) => step.target === "people" && !step.userIds?.length);
    if (empty !== -1) {
      setError(`Choose at least one person for step ${empty + 2}.`);
      return;
    }
    setBusy(true);
    setError(null);
    const input = {
      name: name.trim(),
      rotation: { memberIds: rotation, period, handoffAt, timezone },
      escalation: steps,
      escalationMode: mode,
      escalationLoops: loops,
      escalationFinal: final,
      ringIntervalSeconds: Number(ringInterval),
      ringMaxRepeats: Number(ringRepeats),
    };
    try {
      const response = group
        ? await api.updateOncallGroup(group.id, input)
        : await api.createOncallGroup(teamId, input);
      onSaved(response.group);
    } catch (err) {
      setError(errorMessage(err, `Could not ${group ? "save" : "create"} this group`));
      setBusy(false);
    }
  };

  return (
    <Modal
      busy={busy}
      description="Who takes turns being on call, when shifts change, and who is paged if nobody answers."
      onClose={onClose}
      onSubmit={submit}
      title={group ? `Edit ${group.name}` : "New on-call group"}
      wide
    >
      <div className="space-y-6">
        <Field label="Name">
          <input
            className={INPUT}
            data-autofocus
            maxLength={TEAM_NAME_MAX_CHARS}
            onChange={(event) => setName(event.target.value)}
            placeholder="Platform on-call"
            required
            value={name}
          />
        </Field>

        <fieldset>
          <legend className="mb-1.5 text-sm text-ink-muted">Rotation order</legend>
          {rotation.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-line-strong px-4 py-3 text-sm text-ink-muted">
              Nobody in the rotation yet.
            </p>
          ) : (
            <ol className="divide-y divide-line rounded-2xl bg-panel px-3">
              {rotation.map((userId, index) => {
                const member = byId.get(userId);
                const label = member?.name ?? "Former member";
                return (
                  <li className="flex items-center gap-2.5 py-2" key={userId}>
                    <span className="w-5 text-right text-[13px] text-ink-faint tabular-nums">
                      {index + 1}
                    </span>
                    {member ? <PersonAvatar person={member} size="sm" /> : null}
                    <span className="min-w-0 flex-1 truncate text-[15px] text-white">{label}</span>
                    <div className="flex gap-1">
                      <IconButton
                        disabled={index === 0}
                        label={`Move ${label} up`}
                        onClick={() => move(index, -1)}
                      >
                        <path d="m4 10 4-4 4 4" />
                      </IconButton>
                      <IconButton
                        disabled={index === rotation.length - 1}
                        label={`Move ${label} down`}
                        onClick={() => move(index, 1)}
                      >
                        <path d="m4 6 4 4 4-4" />
                      </IconButton>
                      <IconButton
                        label={`Remove ${label} from the rotation`}
                        onClick={() =>
                          setRotation((current) => current.filter((id) => id !== userId))
                        }
                      >
                        <path d="m4.5 4.5 7 7m0-7-7 7" />
                      </IconButton>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {available.length > 0 ? (
            <div className="mt-2 w-full sm:w-64">
              <Select
                aria-label="Add a person to the rotation"
                compact
                onChange={(event) => {
                  const value = event.target.value;
                  if (value) setRotation((current) => [...current, value]);
                }}
                value=""
              >
                <option value="">Add a person…</option>
                {available.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-[auto_8.5rem_minmax(0,1fr)]">
          <div>
            <span className="mb-1.5 block text-sm text-ink-muted">Shift length</span>
            <div className="flex h-[46px] items-center">
              <Segmented
                label="Shift length"
                onChange={setPeriod}
                options={[
                  { value: "daily", label: "Daily" },
                  { value: "weekly", label: "Weekly" },
                ]}
                value={period}
              />
            </div>
          </div>
          <Field label="Handoff time">
            <input
              className={`${INPUT} [color-scheme:dark]`}
              onChange={(event) => setHandoffAt(event.target.value)}
              pattern="[0-2][0-9]:[0-5][0-9]"
              required
              type="time"
              value={handoffAt}
            />
          </Field>
          <Field label="Time zone">
            <Select onChange={(event) => setTimezone(event.target.value)} value={timezone}>
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone.replaceAll("_", " ")}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <EscalationEditor
          final={final}
          groupId={group?.id ?? null}
          groups={groups}
          loops={loops}
          members={members}
          mode={mode}
          onFinal={setFinal}
          onLoops={setLoops}
          onMode={setMode}
          onSteps={setSteps}
          steps={steps}
        />

        <fieldset>
          <legend className="mb-1.5 text-sm text-ink-muted">Repeat alerts</legend>
          <p className="mb-2 text-[13px] text-ink-faint">
            Whoever is being paged gets the alert again until someone acknowledges. Repeats replace
            the alert instead of stacking. 0 alerts once.
          </p>
          <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-panel px-3 py-2 text-[15px] text-ink">
            <span className="text-ink-muted">Repeat every</span>
            <input
              aria-label="Seconds between repeat alerts"
              className="hark-field h-8 w-20 rounded-full px-3 text-center text-[15px] tabular-nums"
              max={ONCALL_RING_INTERVAL_MAX_SECONDS}
              min={ONCALL_RING_INTERVAL_MIN_SECONDS}
              onChange={(event) => setRingInterval(event.target.value)}
              required
              step={1}
              type="number"
              value={ringInterval}
            />
            <span className="text-ink-muted">seconds, up to</span>
            <input
              aria-label="Repeat alerts per person"
              className="hark-field h-8 w-16 rounded-full px-3 text-center text-[15px] tabular-nums"
              max={ONCALL_RING_MAX_REPEATS_LIMIT}
              min={0}
              onChange={(event) => setRingRepeats(event.target.value)}
              required
              step={1}
              type="number"
              value={ringRepeats}
            />
            <span className="text-ink-muted">times</span>
          </div>
          <p className="mt-2 text-[13px] text-ink-faint">
            {ONCALL_RING_INTERVAL_MIN_SECONDS}–{ONCALL_RING_INTERVAL_MAX_SECONDS} seconds, up to{" "}
            {ONCALL_RING_MAX_REPEATS_LIMIT} repeats. Each person can turn ringing off or pick their
            own interval.
          </p>
        </fieldset>
      </div>
      <ErrorText>{error}</ErrorText>
      <div className="mt-6 flex justify-end gap-2">
        <button className={secondaryButton} disabled={busy} onClick={onClose} type="button">
          Cancel
        </button>
        <button
          className={primaryButtonSmall}
          disabled={busy || name.trim().length === 0 || rotation.length === 0}
          type="submit"
        >
          {busy ? "Saving…" : group ? "Save changes" : "Create group"}
        </button>
      </div>
    </Modal>
  );
}

const LOOP_LABELS = [
  "Stop there",
  "Start again once",
  "Start again twice",
  "Start again 3 times",
] as const;

/**
 * What happens when nobody acknowledges: step 1 (whoever is on call), then up
 * to MAX_ESCALATION_STEPS more steps with their waits, whether earlier steps
 * keep ringing, starting again, and the last-resort page. The API calls the
 * steps levels 0..n.
 */
function EscalationEditor({
  groupId,
  groups,
  members,
  steps,
  mode,
  loops,
  final,
  onSteps,
  onMode,
  onLoops,
  onFinal,
}: {
  groupId: string | null;
  groups: OncallGroupDto[];
  members: TeamMemberDto[];
  steps: OncallEscalationStep[];
  mode: EscalationMode;
  loops: number;
  final: EscalationFinal;
  onSteps: React.Dispatch<React.SetStateAction<OncallEscalationStep[]>>;
  onMode: (mode: EscalationMode) => void;
  onLoops: (loops: number) => void;
  onFinal: (final: EscalationFinal) => void;
}) {
  const otherGroups = groups.filter((item) => item.id !== groupId);
  const firstWait = steps[0]?.afterMinutes ?? DEFAULT_FINAL_DELAY_MINUTES;

  const replaceStep = (index: number, next: (step: OncallEscalationStep) => OncallEscalationStep) =>
    onSteps((current) => current.map((step, position) => (position === index ? next(step) : step)));

  // A fresh step per target, so fields that belong to another target never linger.
  const setTarget = (index: number, target: EscalationTarget) =>
    replaceStep(index, (step) => ({
      afterMinutes: step.afterMinutes,
      target,
      ...(target === "people" ? { userIds: step.userIds ?? [] } : {}),
      ...(target === "oncall" && step.groupId ? { groupId: step.groupId } : {}),
    }));

  const setGroup = (index: number, value: string) =>
    replaceStep(index, ({ groupId: _previous, ...step }) =>
      value ? { ...step, groupId: value } : step,
    );

  const setPeople = (index: number, userIds: string[]) =>
    replaceStep(index, (step) => ({ ...step, userIds }));

  return (
    <fieldset>
      <legend className="mb-1.5 text-sm text-ink-muted">If nobody acknowledges</legend>
      <p className="mb-2 text-[13px] text-ink-faint">
        Each step starts when the one before it isn't acknowledged in time. The first person to
        acknowledge claims the page; everyone else's alert turns into a quiet "Claimed by" notice.
      </p>
      <ol className="space-y-2">
        <li className="flex flex-wrap items-center gap-2 rounded-2xl bg-panel px-3 py-2 text-[15px] text-ink">
          <span className="w-14 text-[13px] text-ink-faint tabular-nums">Step 1</span>
          <span className="text-white">Whoever is on call</span>
          <span className="text-[13px] text-ink-faint">(the whole group if nobody is)</span>
        </li>
        {steps.map((step, index) => {
          const level = index + 2;
          return (
            <li
              className="rounded-2xl bg-panel px-3 py-2 text-[15px] text-ink"
              // biome-ignore lint/suspicious/noArrayIndexKey: steps are positional and have no identity
              key={index}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-14 text-[13px] text-ink-faint tabular-nums">Step {level}</span>
                <span className="text-ink-muted">If not acknowledged in</span>
                <input
                  aria-label={`Minutes before step ${level}`}
                  className="hark-field h-8 w-16 rounded-full px-3 text-center text-[15px] tabular-nums"
                  max={1440}
                  min={1}
                  onChange={(event) => {
                    const afterMinutes = Math.max(
                      1,
                      Math.min(1440, Number(event.target.value) || 1),
                    );
                    replaceStep(index, (current) => ({ ...current, afterMinutes }));
                  }}
                  required
                  type="number"
                  value={step.afterMinutes}
                />
                <span className="text-ink-muted">min, page</span>
                <Select
                  aria-label={`Who step ${level} pages`}
                  className="w-56"
                  compact
                  onChange={(event) => setTarget(index, event.target.value as EscalationTarget)}
                  value={step.target}
                >
                  {(Object.keys(TARGET_LABELS) as EscalationTarget[]).map((target) => (
                    <option key={target} value={target}>
                      {TARGET_LABELS[target]}
                    </option>
                  ))}
                </Select>
                {step.target === "oncall" && (otherGroups.length > 0 || step.groupId) ? (
                  <Select
                    aria-label={`Group step ${level} pages`}
                    className="w-44"
                    compact
                    onChange={(event) => setGroup(index, event.target.value)}
                    value={step.groupId ?? ""}
                  >
                    <option value="">in this group</option>
                    {step.groupId && !otherGroups.some((item) => item.id === step.groupId) ? (
                      <option value={step.groupId}>in another group</option>
                    ) : null}
                    {otherGroups.map((item) => (
                      <option key={item.id} value={item.id}>
                        in {item.name}
                      </option>
                    ))}
                  </Select>
                ) : null}
                <span className="flex-1" />
                <IconButton
                  label={`Remove step ${level}`}
                  onClick={() =>
                    onSteps((current) => current.filter((_, position) => position !== index))
                  }
                >
                  <path d="m4.5 4.5 7 7m0-7-7 7" />
                </IconButton>
              </div>
              {step.target === "people" ? (
                <PeoplePicker
                  label={`step ${level}`}
                  members={members}
                  onChange={(userIds) => setPeople(index, userIds)}
                  userIds={step.userIds ?? []}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
      {steps.length < MAX_ESCALATION_STEPS ? (
        <button
          className={`${rowButton} mt-2`}
          onClick={() =>
            onSteps((current) => [
              ...current,
              { afterMinutes: 10, target: current.length === 0 ? "next" : "group" },
            ])
          }
          type="button"
        >
          Add a step
        </button>
      ) : (
        <p className="mt-2 text-[13px] text-ink-faint">Up to {MAX_ESCALATION_STEPS + 1} steps.</p>
      )}

      <div className="mt-4 grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <span className="mb-1.5 block text-sm text-ink-muted">When a new step starts</span>
          <div className="flex h-[46px] items-center">
            <Segmented
              label="When a new step starts"
              onChange={onMode}
              options={[
                { value: "fan_out", label: "Keep ringing" },
                { value: "hand_off", label: "Hand over" },
              ]}
              value={mode}
            />
          </div>
        </div>
        <Field label="After the last step">
          <Select
            disabled={steps.length === 0}
            onChange={(event) => onLoops(Number(event.target.value))}
            value={steps.length === 0 ? 0 : loops}
          >
            {LOOP_LABELS.slice(0, MAX_ESCALATION_LOOPS + 1).map((label, value) => (
              <option key={label} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Finally page">
          <Select
            onChange={(event) => onFinal(event.target.value as EscalationFinal)}
            value={final}
          >
            {(Object.keys(FINAL_LABELS) as EscalationFinal[]).map((value) => (
              <option key={value} value={value}>
                {FINAL_LABELS[value]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <p className="mt-2 text-[13px] text-ink-faint">
        {mode === "fan_out"
          ? "Keep ringing: people paged at earlier steps keep ringing as new ones join."
          : "Hand over: a new step silences the steps before it."}{" "}
        {steps.length > 0 && loops > 0
          ? `Hark starts again from step 1 ${loops === 1 ? "once" : `${loops} times`}, waiting ${firstWait} min after the last step.`
          : null}
        {final !== "none"
          ? ` If still nobody acknowledges, ${FINAL_LABELS[final].toLowerCase()} is paged once.`
          : null}
      </p>
    </fieldset>
  );
}

/** Chips for the people a level pages, plus a picker for more team members. */
function PeoplePicker({
  label,
  members,
  userIds,
  onChange,
}: {
  label: string;
  members: TeamMemberDto[];
  userIds: string[];
  onChange: (userIds: string[]) => void;
}) {
  const byId = new Map(members.map((member) => [member.userId, member]));
  const available = members.filter((member) => !userIds.includes(member.userId));
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 sm:pl-16">
      {userIds.map((userId) => {
        const member = byId.get(userId);
        const name = member?.name ?? "Former member";
        return (
          <span
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/8 pr-0.5 pl-1"
            key={userId}
          >
            {member ? <PersonAvatar person={member} size="sm" /> : null}
            <span className="max-w-40 truncate text-[13px] text-white">{name}</span>
            <IconButton
              label={`Remove ${name} from ${label}`}
              onClick={() => onChange(userIds.filter((id) => id !== userId))}
            >
              <path d="m4.5 4.5 7 7m0-7-7 7" />
            </IconButton>
          </span>
        );
      })}
      {available.length > 0 && userIds.length < MAX_ESCALATION_PEOPLE ? (
        <div className="w-full sm:w-48">
          <Select
            aria-label={`Add a person to ${label}`}
            compact
            onChange={(event) => {
              const value = event.target.value;
              if (value) onChange([...userIds, value]);
            }}
            value=""
          >
            <option value="">Add a person…</option>
            {available.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.name}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      {userIds.length === 0 ? (
        <span className="text-[13px] text-ink-faint">Choose who this level pages.</span>
      ) : null}
    </div>
  );
}

const PERSONAL_INTERVALS = [30, 60, 120, 300] as const;

const CRITICAL_ALERTS: Record<
  CriticalAlertState | "unknown",
  { label: string; tone: "ok" | "outline"; detail: string }
> = {
  authorized: {
    label: "Critical Alerts on",
    tone: "ok",
    detail: "Pages ring through silent mode and Focus.",
  },
  denied: {
    label: "Critical Alerts off",
    tone: "outline",
    detail:
      "Turned off in iOS Settings. Pages are time-sensitive with the alarm sound, so keep the ringer on.",
  },
  notDetermined: {
    label: "Not set up",
    tone: "outline",
    detail: "Hark hasn't asked yet. Pages are time-sensitive with the alarm sound.",
  },
  unavailable: {
    label: "Not available",
    tone: "outline",
    detail:
      "This build doesn't have Critical Alerts yet. Pages are time-sensitive with the alarm sound.",
  },
  unknown: {
    label: "Unknown",
    tone: "outline",
    detail:
      "Update Hark on this iPhone to report it. Pages are time-sensitive with the alarm sound.",
  },
};

/** The viewer's own ringing preferences and each iPhone's Critical Alerts status. */
export function PagingSettings() {
  const [settings, setSettings] = useState<OncallSettingsDto | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();

  useEffect(() => {
    let cancelled = false;
    api
      .getOncallSettings()
      .then((response) => {
        if (!cancelled) setSettings(response.settings);
      })
      .catch((err) => {
        if (cancelled) return;
        // Servers without ringing have no settings route.
        if (err instanceof ApiRequestError && err.status === 404) setHidden(true);
        else setError(errorMessage(err, "Could not load your paging settings"));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const update = async (input: OncallSettingsUpdateInput) => {
    setBusy(true);
    setError(null);
    try {
      setSettings((await api.updateOncallSettings(input)).settings);
    } catch (err) {
      setError(errorMessage(err, "Could not save your paging settings"));
    } finally {
      setBusy(false);
    }
  };

  if (hidden) return null;
  const interval = settings?.ringIntervalSeconds ?? null;
  const intervals =
    interval !== null && !PERSONAL_INTERVALS.some((value) => value === interval)
      ? [...PERSONAL_INTERVALS, interval].sort((a, b) => a - b)
      : PERSONAL_INTERVALS;

  return (
    <article aria-labelledby={headingId} className="hark-glass rounded-3xl p-4 sm:p-5">
      <h3 className="text-[17px] font-medium text-white" id={headingId}>
        Your paging
      </h3>
      <p className="mt-0.5 text-[13px] text-ink-faint">
        How pages reach you, in every on-call group.
      </p>
      {settings === null ? (
        error ? null : (
          <p className="mt-3 text-sm text-ink-faint">Loading your paging settings…</p>
        )
      ) : (
        <>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
            <Switch
              checked={settings.ringUntilAcknowledged}
              disabled={busy}
              label="Ring until acknowledged"
              onChange={(value) => void update({ ringUntilAcknowledged: value })}
            />
            <div className="w-full sm:w-48">
              <Select
                aria-label="Repeat interval"
                compact
                disabled={busy || !settings.ringUntilAcknowledged}
                onChange={(event) =>
                  void update({
                    ringIntervalSeconds: event.target.value ? Number(event.target.value) : null,
                  })
                }
                value={interval === null ? "" : String(interval)}
              >
                <option value="">Group default</option>
                {intervals.map((value) => (
                  <option key={value} value={value}>
                    Every {intervalLabel(value)}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <p className="mt-2 text-[13px] text-ink-faint">
            {settings.ringUntilAcknowledged
              ? "Pages repeat until someone acknowledges, up to each group's limit."
              : "You get one alert per page. Escalation still moves on if nobody acknowledges."}
          </p>

          <h4 className="mt-5 text-[15px] font-medium text-white">Critical Alerts</h4>
          {settings.devices.length === 0 ? (
            <p className="mt-2 text-sm text-ink-muted">
              No iPhone yet. Install Hark and sign in to get pages.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-line">
              {settings.devices.map((device) => {
                const state = CRITICAL_ALERTS[device.criticalAlerts ?? "unknown"];
                return (
                  <li className="py-2" key={device.id}>
                    <div className="flex items-center gap-2.5">
                      <span className="min-w-0 flex-1 truncate text-[15px] text-white">
                        {device.deviceName ?? "iPhone"}
                      </span>
                      <Badge tone={state.tone}>{state.label}</Badge>
                    </div>
                    <p className="mt-0.5 text-[13px] text-ink-faint">{state.detail}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </article>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      aria-label={label}
      className="grid size-8 place-items-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      <svg
        aria-hidden="true"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
        viewBox="0 0 16 16"
      >
        {children}
      </svg>
    </button>
  );
}
