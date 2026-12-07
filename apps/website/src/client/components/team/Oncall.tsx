import {
  type CriticalAlertState,
  HARK_PAGE_SOUND_CATALOG,
  type HarkPageSound,
  type OncallEscalationStep,
  type OncallGroupDto,
  type OncallOverrideDto,
  type OncallSettingsDto,
  type OncallSettingsUpdateInput,
  type TeamMemberDto,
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
import {
  Avatar,
  Badge,
  Button,
  ChevronDownIcon,
  Chip,
  CloseIcon,
  Dialog,
  DialogFooter,
  Field,
  FormError,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  Switch,
} from "../../ui";
import { useConfirm } from "../ConfirmDialog";
import { errorMessage, formatDateTime } from "../DashboardKit";
import { intervalLabel } from "../dashboard/EscalationLadder";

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
    return <p className="text-small text-fg-muted">No shifts scheduled.</p>;
  }
  return (
    <ol className="divide-y divide-edge">
      {group.upcoming.map((shift, index) => (
        <li
          className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-2.5"
          key={`${shift.startsAt}-${shift.person.userId}`}
        >
          <Avatar image={shift.person.image} name={shift.person.name} size="sm" />
          <span className="min-w-0 flex-1 truncate text-table text-fg">{shift.person.name}</span>
          {shift.override ? (
            <Badge dot={false} tone="neutral">
              Override
            </Badge>
          ) : null}
          {index === 0 && group.current ? <Badge tone="ok">Now</Badge> : null}
          <span className="w-full pl-[34px] text-small text-fg-muted tabular-nums sm:w-auto sm:pl-0 sm:text-right">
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
  viewerId,
  manage,
  onUpdated,
}: {
  group: OncallGroupDto;
  members: TeamMemberDto[];
  viewerId: string;
  manage: boolean;
  onUpdated: (group: OncallGroupDto) => void;
}) {
  const overrides = group.overrides ?? null;
  const defaultUserId =
    members.find((member) => member.userId === viewerId)?.userId ?? members[0]?.userId ?? "";
  const [userId, setUserId] = useState(defaultUserId);
  const selectedUserId = manage
    ? members.some((member) => member.userId === userId)
      ? userId
      : defaultUserId
    : viewerId;
  const selectableMembers = manage
    ? members
    : members.filter((member) => member.userId === viewerId);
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
  const whoId = useId();
  const fromId = useId();
  const toId = useId();

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedUserId) return;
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
        userId: selectedUserId,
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
        <ul className="mt-2 divide-y divide-edge">
          {overrides.map((override) => (
            <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-2.5" key={override.id}>
              <Avatar image={override.person.image} name={override.person.name} size="sm" />
              <span className="min-w-0 flex-1 truncate text-table text-fg">
                {override.person.name}
              </span>
              <span className="order-last w-full pl-[34px] text-small text-fg-muted tabular-nums sm:order-none sm:w-auto sm:pl-0">
                {formatDateTime(override.startsAt)} – {formatDateTime(override.endsAt)}
              </span>
              {manage || override.person.userId === viewerId ? (
                <Button
                  className="shrink-0"
                  disabled={busy}
                  onClick={() => void remove(override)}
                  size="sm"
                  variant="danger"
                >
                  Remove
                </Button>
              ) : null}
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
        <Field className="min-w-0" htmlFor={whoId} label="Who">
          <Select
            className="w-full min-w-0"
            disabled={!manage}
            id={whoId}
            onChange={(event) => setUserId(event.target.value)}
            value={selectedUserId}
          >
            {selectableMembers.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field className="min-w-0" htmlFor={fromId} label="From">
          <Input
            className="min-w-0 max-w-full [color-scheme:dark]"
            id={fromId}
            onChange={(event) => setStartsAt(event.target.value)}
            required
            type="datetime-local"
            value={startsAt}
          />
        </Field>
        <Field className="min-w-0" htmlFor={toId} label="To">
          <Input
            className="min-w-0 max-w-full [color-scheme:dark]"
            id={toId}
            onChange={(event) => setEndsAt(event.target.value)}
            required
            type="datetime-local"
            value={endsAt}
          />
        </Field>
        <div className="sm:col-span-3">
          <Button disabled={!selectedUserId} loading={busy} type="submit" variant="secondary">
            Add override
          </Button>
        </div>
      </form>
      <FormError className="mt-3" message={error} />
    </div>
  );
}

type DraftEscalationStep = Omit<OncallEscalationStep, "afterMinutes"> & {
  /** Kept as text while editing so backspacing isn't clamped mid-keystroke. */
  afterMinutes: string;
};

const DEFAULT_ESCALATION: OncallEscalationStep[] = [
  { afterMinutes: 5, target: "next" },
  { afterMinutes: 10, target: "group" },
];

function toDraftSteps(
  steps: OncallEscalationStep[],
  memberIds: Set<string>,
): DraftEscalationStep[] {
  return steps.map((step) => ({
    ...step,
    afterMinutes: String(step.afterMinutes),
    ...(step.target === "people"
      ? { userIds: (step.userIds ?? []).filter((id) => memberIds.has(id)) }
      : {}),
  }));
}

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
  const [steps, setSteps] = useState<DraftEscalationStep[]>(() =>
    toDraftSteps(
      group?.escalation ?? DEFAULT_ESCALATION,
      new Set(members.map((member) => member.userId)),
    ),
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
  const formId = useId();
  const nameId = useId();
  const handoffId = useId();
  const timezoneId = useId();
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
    const normalizedSteps: OncallEscalationStep[] = [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      if (!step) continue;
      const minutes = Number(step.afterMinutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
        setError(`Enter a wait between 1 and 1440 minutes for step ${index + 2}.`);
        return;
      }
      if (step.target === "people") {
        const activeUserIds = (step.userIds ?? []).filter((id) => byId.has(id));
        if (activeUserIds.length === 0) {
          setError(`Choose at least one person for step ${index + 2}.`);
          return;
        }
        normalizedSteps.push({ afterMinutes: minutes, target: "people", userIds: activeUserIds });
      } else {
        normalizedSteps.push({
          afterMinutes: minutes,
          target: step.target,
          ...(step.target === "oncall" && step.groupId ? { groupId: step.groupId } : {}),
        });
      }
    }
    setBusy(true);
    setError(null);
    const input = {
      name: name.trim(),
      rotation: { memberIds: rotation, period, handoffAt, timezone },
      escalation: normalizedSteps,
      escalationMode: mode,
      escalationLoops: normalizedSteps.length === 0 ? 0 : loops,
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
    <Dialog
      busy={busy}
      description="Who takes turns being on call, when shifts change, and who is paged if nobody answers."
      footer={
        <DialogFooter>
          <Button disabled={busy} onClick={onClose} variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={name.trim().length === 0 || rotation.length === 0}
            form={formId}
            loading={busy}
            type="submit"
            variant="primary"
          >
            {group ? "Save changes" : "Create group"}
          </Button>
        </DialogFooter>
      }
      onClose={onClose}
      open
      size="lg"
      title={group ? `Edit ${group.name}` : "New on-call group"}
    >
      <form className="space-y-6" id={formId} onSubmit={submit}>
        <Field htmlFor={nameId} label="Name">
          <Input
            data-autofocus
            id={nameId}
            maxLength={TEAM_NAME_MAX_CHARS}
            onChange={(event) => setName(event.target.value)}
            placeholder="Platform on-call"
            required
            value={name}
          />
        </Field>

        <fieldset>
          <legend className="mb-1.5 text-small font-medium text-fg">Rotation order</legend>
          {rotation.length === 0 ? (
            <p className="rounded-control border border-dashed border-edge-strong bg-pit px-4 py-3 text-small text-fg-muted">
              Nobody in the rotation yet.
            </p>
          ) : (
            <ol className="sunk divide-y divide-edge rounded-control bg-pit px-3">
              {rotation.map((userId, index) => {
                const member = byId.get(userId);
                const label = member?.name ?? "Former member";
                return (
                  <li className="flex items-center gap-2.5 py-2" key={userId}>
                    <span className="w-5 text-right text-small text-fg-muted tabular-nums">
                      {index + 1}
                    </span>
                    {member ? <Avatar image={member.image} name={member.name} size="sm" /> : null}
                    <span className="min-w-0 flex-1 truncate text-table text-fg">{label}</span>
                    <div className="flex gap-1">
                      <IconButton
                        disabled={index === 0}
                        icon={<ChevronDownIcon className="rotate-180" />}
                        label={`Move ${label} up`}
                        onClick={() => move(index, -1)}
                        size="sm"
                        variant="ghost"
                      />
                      <IconButton
                        disabled={index === rotation.length - 1}
                        icon={<ChevronDownIcon />}
                        label={`Move ${label} down`}
                        onClick={() => move(index, 1)}
                        size="sm"
                        variant="ghost"
                      />
                      <IconButton
                        icon={<CloseIcon />}
                        label={`Remove ${label} from the rotation`}
                        onClick={() =>
                          setRotation((current) => current.filter((id) => id !== userId))
                        }
                        size="sm"
                        variant="ghost"
                      />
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
                className="w-full"
                onChange={(event) => {
                  const value = event.target.value;
                  if (value) setRotation((current) => [...current, value]);
                }}
                size="sm"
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
          <Field label="Shift length">
            <SegmentedControl
              label="Shift length"
              onChange={setPeriod}
              options={[
                { value: "daily", label: "Daily" },
                { value: "weekly", label: "Weekly" },
              ]}
              value={period}
            />
          </Field>
          <Field className="min-w-0" htmlFor={handoffId} label="Handoff time">
            <Input
              className="min-w-0 max-w-full [color-scheme:dark]"
              id={handoffId}
              onChange={(event) => setHandoffAt(event.target.value)}
              pattern="[0-2][0-9]:[0-5][0-9]"
              required
              type="time"
              value={handoffAt}
            />
          </Field>
          <Field className="min-w-0" htmlFor={timezoneId} label="Time zone">
            <Select
              className="w-full min-w-0"
              id={timezoneId}
              onChange={(event) => setTimezone(event.target.value)}
              value={timezone}
            >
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
          <legend className="mb-1.5 text-small font-medium text-fg">Repeat alerts</legend>
          <p className="mb-2 text-small text-fg-muted">
            Whoever is being paged gets the alert again until someone acknowledges. Repeats replace
            the alert instead of stacking. 0 alerts once.
          </p>
          <div className="sunk flex flex-wrap items-center gap-2 rounded-control bg-pit px-3 py-2 text-small text-fg-muted">
            <span>Repeat every</span>
            <span className="w-20 shrink-0">
              <Input
                aria-label="Seconds between repeat alerts"
                className="text-center tabular-nums"
                max={ONCALL_RING_INTERVAL_MAX_SECONDS}
                min={ONCALL_RING_INTERVAL_MIN_SECONDS}
                onChange={(event) => setRingInterval(event.target.value)}
                required
                size="sm"
                step={1}
                type="number"
                value={ringInterval}
              />
            </span>
            <span>seconds, up to</span>
            <span className="w-16 shrink-0">
              <Input
                aria-label="Repeat alerts per person"
                className="text-center tabular-nums"
                max={ONCALL_RING_MAX_REPEATS_LIMIT}
                min={0}
                onChange={(event) => setRingRepeats(event.target.value)}
                required
                size="sm"
                step={1}
                type="number"
                value={ringRepeats}
              />
            </span>
            <span>times</span>
          </div>
          <p className="mt-2 text-micro text-fg-muted">
            {ONCALL_RING_INTERVAL_MIN_SECONDS}–{ONCALL_RING_INTERVAL_MAX_SECONDS} seconds, up to{" "}
            {ONCALL_RING_MAX_REPEATS_LIMIT} repeats. Each person can turn ringing off or pick their
            own interval.
          </p>
        </fieldset>

        <FormError message={error} />
      </form>
    </Dialog>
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
  steps: DraftEscalationStep[];
  mode: EscalationMode;
  loops: number;
  final: EscalationFinal;
  onSteps: React.Dispatch<React.SetStateAction<DraftEscalationStep[]>>;
  onMode: (mode: EscalationMode) => void;
  onLoops: (loops: number) => void;
  onFinal: (final: EscalationFinal) => void;
}) {
  const loopsId = useId();
  const finalId = useId();
  const otherGroups = groups.filter((item) => item.id !== groupId);
  const parsedFirstWait = Number(steps[0]?.afterMinutes);
  const firstWait =
    Number.isInteger(parsedFirstWait) && parsedFirstWait >= 1
      ? parsedFirstWait
      : DEFAULT_FINAL_DELAY_MINUTES;

  const replaceStep = (index: number, next: (step: DraftEscalationStep) => DraftEscalationStep) =>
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
      <legend className="mb-1.5 text-small font-medium text-fg">If nobody acknowledges</legend>
      <p className="mb-2.5 text-small text-fg-muted">
        Each step starts when the one before it isn't acknowledged in time. The first person to
        acknowledge claims the page; everyone else's alert turns into a quiet "Claimed by" notice.
      </p>
      <ol className="space-y-2">
        <li className="sunk flex flex-wrap items-center gap-2 rounded-control bg-pit px-3 py-2 text-table text-fg">
          <Chip className="min-w-[3.25rem] text-micro">Step 1</Chip>
          <span className="font-medium text-fg">Whoever is on call</span>
          <span className="text-small text-fg-muted">(the whole group if nobody is)</span>
        </li>
        {steps.map((step, index) => {
          const level = index + 2;
          return (
            <li
              className="sunk rounded-control bg-pit px-3 py-2 text-small text-fg"
              // biome-ignore lint/suspicious/noArrayIndexKey: steps are positional and have no identity
              key={index}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Chip className="min-w-[3.25rem] text-micro">Step {level}</Chip>
                <span className="text-fg-muted">If not acknowledged in</span>
                <span className="w-16 shrink-0">
                  <Input
                    aria-label={`Minutes before step ${level}`}
                    className="text-center tabular-nums"
                    max={1440}
                    min={1}
                    onChange={(event) =>
                      replaceStep(index, (current) => ({
                        ...current,
                        afterMinutes: event.target.value,
                      }))
                    }
                    required
                    size="sm"
                    step={1}
                    type="number"
                    value={step.afterMinutes}
                  />
                </span>
                <span className="text-fg-muted">min, page</span>
                <Select
                  aria-label={`Who step ${level} pages`}
                  className="w-full min-w-0 sm:w-56"
                  onChange={(event) => setTarget(index, event.target.value as EscalationTarget)}
                  size="sm"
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
                    className="w-full min-w-0 sm:w-44"
                    onChange={(event) => setGroup(index, event.target.value)}
                    size="sm"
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
                  icon={<CloseIcon />}
                  label={`Remove step ${level}`}
                  onClick={() =>
                    onSteps((current) => current.filter((_, position) => position !== index))
                  }
                  size="sm"
                  variant="ghost"
                />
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
        <Button
          className="mt-2"
          onClick={() =>
            onSteps((current) => [
              ...current,
              { afterMinutes: "10", target: current.length === 0 ? "next" : "group" },
            ])
          }
          size="sm"
          variant="secondary"
        >
          Add a step
        </Button>
      ) : (
        <p className="mt-2 text-micro text-fg-muted">Up to {MAX_ESCALATION_STEPS + 1} steps.</p>
      )}

      <div className="mt-4 grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]">
        <Field label="When a new step starts">
          <SegmentedControl
            label="When a new step starts"
            onChange={onMode}
            options={[
              { value: "fan_out", label: "Keep ringing" },
              { value: "hand_off", label: "Hand over" },
            ]}
            value={mode}
          />
        </Field>
        <Field className="min-w-0" htmlFor={loopsId} label="After the last step">
          <Select
            className="w-full min-w-0"
            disabled={steps.length === 0}
            id={loopsId}
            onChange={(event) => onLoops(Number(event.target.value))}
            value={String(steps.length === 0 ? 0 : loops)}
          >
            {LOOP_LABELS.slice(0, MAX_ESCALATION_LOOPS + 1).map((label, value) => (
              <option key={label} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field className="min-w-0" htmlFor={finalId} label="Finally page">
          <Select
            className="w-full min-w-0"
            id={finalId}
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
      <p className="mt-2 text-micro text-fg-muted">
        {mode === "fan_out"
          ? "Keep ringing: people paged at earlier steps keep ringing as new ones join."
          : "Hand over: a new step silences the steps before it."}{" "}
        {steps.length > 0 && loops > 0
          ? `Sidetone starts again from step 1 ${loops === 1 ? "once" : `${loops} times`}, waiting ${firstWait} min after the last step.`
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
    <div className="mt-2 flex flex-wrap items-center gap-1.5 sm:pl-[3.75rem]">
      {userIds.map((userId) => {
        const member = byId.get(userId);
        const name = member?.name ?? "Former member";
        return (
          <span
            className="raised inline-flex h-8 items-center gap-1.5 rounded-badge pr-0.5 pl-1.5"
            key={userId}
          >
            {member ? <Avatar image={member.image} name={member.name} size="xs" /> : null}
            <span className="max-w-40 truncate text-small text-fg">{name}</span>
            <IconButton
              icon={<CloseIcon />}
              label={`Remove ${name} from ${label}`}
              onClick={() => onChange(userIds.filter((id) => id !== userId))}
              size="sm"
              variant="ghost"
            />
          </span>
        );
      })}
      {available.length > 0 && userIds.length < MAX_ESCALATION_PEOPLE ? (
        <div className="w-full sm:w-48">
          <Select
            aria-label={`Add a person to ${label}`}
            className="w-full"
            onChange={(event) => {
              const value = event.target.value;
              if (value) onChange([...userIds, value]);
            }}
            size="sm"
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
        <span className="text-small text-fg-muted">Choose who this step pages.</span>
      ) : null}
    </div>
  );
}

const PERSONAL_INTERVALS = [30, 60, 120, 300] as const;

const CRITICAL_ALERTS: Record<
  CriticalAlertState | "unknown",
  { label: string; tone: "ok" | "neutral"; dot: boolean; detail: string }
> = {
  authorized: {
    label: "Critical Alerts on",
    tone: "ok",
    dot: true,
    detail: "Pages ring through silent mode and Focus.",
  },
  denied: {
    label: "Critical Alerts off",
    tone: "neutral",
    dot: false,
    detail:
      "Turned off in iOS Settings. Pages are time-sensitive with the alarm sound, so keep the ringer on.",
  },
  notDetermined: {
    label: "Not set up",
    tone: "neutral",
    dot: false,
    detail: "Sidetone hasn't asked yet. Pages are time-sensitive with the alarm sound.",
  },
  unavailable: {
    label: "Not available",
    tone: "neutral",
    dot: false,
    detail:
      "This build doesn't have Critical Alerts yet. Pages are time-sensitive with the alarm sound.",
  },
  unknown: {
    label: "Unknown",
    tone: "neutral",
    dot: false,
    detail:
      "Update Sidetone on this iPhone to report it. Pages are time-sensitive with the alarm sound.",
  },
};

const CRITICAL_VOLUME_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: "100% (Full)" },
  { value: 0.75, label: "75%" },
  { value: 0.5, label: "50%" },
];

/** The viewer's own ringing preferences and each iPhone's Critical Alerts status. */
export function PagingSettings() {
  const [settings, setSettings] = useState<OncallSettingsDto | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const soundId = useId();
  const volumeId = useId();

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
  const pageSound: HarkPageSound = settings?.pageSound ?? "classic";
  const criticalVolume = settings?.criticalVolume ?? 1;
  const volumeOptions = CRITICAL_VOLUME_OPTIONS.some(
    (option) => Math.abs(option.value - criticalVolume) < 0.005,
  )
    ? CRITICAL_VOLUME_OPTIONS
    : [
        ...CRITICAL_VOLUME_OPTIONS,
        { value: criticalVolume, label: `${Math.round(criticalVolume * 100)}%` },
      ].sort((a, b) => b.value - a.value);
  const selectedVolumeValue =
    volumeOptions.find((option) => Math.abs(option.value - criticalVolume) < 0.005)?.value ??
    criticalVolume;

  return (
    <article
      aria-labelledby={headingId}
      className="rounded-card border border-edge bg-band/40 p-4 sm:p-5"
    >
      <h3 className="text-[16px] leading-6 font-medium text-fg" id={headingId}>
        Your paging
      </h3>
      <p className="mt-0.5 text-small text-fg-muted">
        How pages reach you, in every on-call group.
      </p>
      {settings === null ? (
        error ? null : (
          <p className="mt-3 text-small text-fg-muted">Loading your paging settings…</p>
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
                className="w-full"
                disabled={busy || !settings.ringUntilAcknowledged}
                onChange={(event) =>
                  void update({
                    ringIntervalSeconds: event.target.value ? Number(event.target.value) : null,
                  })
                }
                size="sm"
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
          <p className="mt-2 text-small text-fg-muted">
            {settings.ringUntilAcknowledged
              ? "Pages repeat until someone acknowledges, up to each group's limit."
              : "You get one alert per page. Escalation still moves on if nobody acknowledges."}
          </p>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field htmlFor={soundId} label="Alert sound">
              <Select
                className="w-full"
                disabled={busy}
                id={soundId}
                onChange={(event) =>
                  void update({ pageSound: event.target.value as HarkPageSound })
                }
                size="sm"
                value={pageSound}
              >
                {HARK_PAGE_SOUND_CATALOG.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field htmlFor={volumeId} label="Critical volume">
              <Select
                className="w-full"
                disabled={busy}
                id={volumeId}
                onChange={(event) => void update({ criticalVolume: Number(event.target.value) })}
                size="sm"
                value={String(selectedVolumeValue)}
              >
                {volumeOptions.map((option) => (
                  <option key={option.value} value={String(option.value)}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <p className="mt-2 text-small text-fg-muted">
            Preview alert tones in the Sidetone iOS app. Critical volume applies when Critical
            Alerts ring through silent mode.
          </p>

          <h4 className="mt-5 text-body font-medium text-fg">Critical Alerts</h4>
          {settings.devices.length === 0 ? (
            <p className="mt-2 text-small text-fg-muted">
              No iPhone yet. Install Sidetone and sign in to get pages.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-edge">
              {settings.devices.map((device) => {
                const state = CRITICAL_ALERTS[device.criticalAlerts ?? "unknown"];
                return (
                  <li className="py-2.5" key={device.id}>
                    <div className="flex items-center gap-2.5">
                      <span className="min-w-0 flex-1 truncate text-table text-fg">
                        {device.deviceName ?? "iPhone"}
                      </span>
                      <Badge dot={state.dot} tone={state.tone}>
                        {state.label}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-small text-fg-muted">{state.detail}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      <FormError className="mt-3" message={error} />
    </article>
  );
}
