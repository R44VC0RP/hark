import type { OncallGroupDto, OncallPersonDto } from "@hark/contracts";
// The server's schedule math is pure and has no imports, so the dashboard
// draws timelines with the very functions the API uses for `current` and
// `upcoming`, DST handling included, instead of keeping a second copy.
import {
  nextInRotation,
  type OverrideWindow,
  type RotationConfig,
  upcomingShifts,
} from "../../../server/lib/oncall-schedule";

/** One block on a timeline row: who, from when, until when. */
export interface TimelineSegment {
  key: string;
  person: OncallPersonDto;
  startsAt: number;
  endsAt: number;
  /** An override put this person on call. */
  override: boolean;
}

const FORMER: Omit<OncallPersonDto, "userId"> = { name: "Former member", image: null };

function rotationOf(group: OncallGroupDto): RotationConfig {
  return {
    memberIds: group.rotation.members.map((person) => person.userId),
    period: group.rotation.period,
    handoffAt: group.rotation.handoffAt,
    timezone: group.rotation.timezone,
    startsAt: new Date(group.rotation.startsAt).getTime(),
  };
}

function overrideWindows(group: OncallGroupDto): OverrideWindow[] {
  return (group.overrides ?? []).map((override) => ({
    id: override.id,
    userId: override.person.userId,
    startsAt: new Date(override.startsAt).getTime(),
    endsAt: new Date(override.endsAt).getTime(),
  }));
}

function peopleOf(group: OncallGroupDto): Map<string, OncallPersonDto> {
  const map = new Map<string, OncallPersonDto>();
  for (const person of group.rotation.members) map.set(person.userId, person);
  for (const override of group.overrides ?? []) map.set(override.person.userId, override.person);
  return map;
}

/**
 * Who is on call in `[from, to)`. With `overrides: false` it is the plain
 * rotation, as if nobody had swapped. Overrides that already ended are not in
 * the API, so ranges before now show the rotation only.
 */
export function shiftsBetween(
  group: OncallGroupDto,
  from: number,
  to: number,
  options: { overrides: boolean } = { overrides: true },
): TimelineSegment[] {
  const people = peopleOf(group);
  const days = Math.ceil((to - from) / 86_400_000);
  const windows = options.overrides ? overrideWindows(group) : [];
  // Enough for a daily rotation across the range, with room for override splits.
  const count = days + windows.length * 2 + 4;
  const segments: TimelineSegment[] = [];
  for (const shift of upcomingShifts(rotationOf(group), windows, from, count)) {
    if (shift.startsAt >= to) break;
    const startsAt = Math.max(shift.startsAt, from);
    const endsAt = Math.min(shift.endsAt, to);
    if (endsAt <= startsAt) continue;
    segments.push({
      key: `${shift.userId}-${startsAt}`,
      person: people.get(shift.userId) ?? { userId: shift.userId, ...FORMER },
      startsAt,
      endsAt,
      override: shift.override,
    });
  }
  return segments;
}

/** The overrides themselves, clipped to `[from, to)`. */
export function overridesBetween(group: OncallGroupDto, from: number, to: number) {
  const segments: TimelineSegment[] = [];
  for (const override of group.overrides ?? []) {
    const startsAt = Math.max(new Date(override.startsAt).getTime(), from);
    const endsAt = Math.min(new Date(override.endsAt).getTime(), to);
    if (endsAt <= startsAt) continue;
    segments.push({
      key: override.id,
      person: override.person,
      startsAt,
      endsAt,
      override: true,
    });
  }
  return segments.sort((a, b) => a.startsAt - b.startsAt);
}

/** Who an escalation step targeting "the next person in the rotation" would page right now. */
export function nextPersonInRotation(group: OncallGroupDto, now: number): OncallPersonDto | null {
  const current = group.current?.person.userId ?? null;
  const userId = nextInRotation(rotationOf(group), current, new Set(current ? [current] : []), now);
  return userId ? (peopleOf(group).get(userId) ?? null) : null;
}

/** Local midnight at the start of the day containing `instant`, in the viewer's zone. */
export function startOfLocalDay(instant: number): number {
  const date = new Date(instant);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Local midnight `days` days after the local day of `instant` (DST-safe). */
export function addLocalDays(instant: number, days: number): number {
  const date = new Date(instant);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return date.getTime();
}
