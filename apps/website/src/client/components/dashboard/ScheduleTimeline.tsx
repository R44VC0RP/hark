import { firstName, formatDateTime, PersonAvatar } from "../DashboardKit";
import { addLocalDays, type TimelineSegment } from "./schedule";

/**
 * A schedule drawn as rows of blocks over the next days, with a "now" line.
 * The track is a CSS grid with one column per half hour, so a shift is just a
 * `grid-column` span and handoffs land where they really are. Times are in
 * the viewer's own zone, like everywhere else in the dashboard.
 */

const SLOT_MS = 30 * 60_000;

export interface TimelineRow {
  id: string;
  /** Row heading; a link on the groups overview. */
  label: React.ReactNode;
  /** The same heading as plain text, for the text version of the row. */
  name: string;
  hint?: string;
  segments: TimelineSegment[];
  /** Supporting rows (the plain rotation, the overrides) are drawn fainter. */
  quiet?: boolean;
  /** Said in place of blocks when the row has none. */
  empty?: string;
}

/** Flat pastel fills with dark type, one per person; the viewer's own blocks are white. */
const TONES = [
  "bg-person-1",
  "bg-person-2",
  "bg-person-3",
  "bg-person-4",
  "bg-person-5",
  "bg-person-6",
] as const;

/** A stable tint per person, in the order given (use the team's member order). */
export function personTones(userIds: string[]): Map<string, string> {
  const tones = new Map<string, string>();
  for (const userId of userIds) {
    if (!tones.has(userId)) tones.set(userId, TONES[tones.size % TONES.length] ?? TONES[0]);
  }
  return tones;
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const rangeDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** "Dec 4 – Dec 17" for a range starting at `from` and lasting `days`. */
export function rangeLabel(from: number, days: number): string {
  return `${rangeDay.format(from)} – ${rangeDay.format(addLocalDays(from, days - 1))}`;
}

export function ScheduleTimeline({
  rows,
  from,
  days,
  now,
  viewerId,
  tones,
}: {
  rows: TimelineRow[];
  /** Local midnight the range starts at. */
  from: number;
  days: number;
  now: number;
  viewerId: string;
  tones: Map<string, string>;
}) {
  const to = addLocalDays(from, days);
  const slots = Math.max(1, Math.round((to - from) / SLOT_MS));
  const slotOf = (instant: number) =>
    Math.min(slots, Math.max(0, Math.round((instant - from) / SLOT_MS)));
  const columns = { gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` };
  const dayCells = Array.from({ length: days }, (_, index) => {
    const start = addLocalDays(from, index);
    return {
      start,
      column: `${slotOf(start) + 1} / ${slotOf(addLocalDays(from, index + 1)) + 1}`,
      today: now >= start && now < addLocalDays(from, index + 1),
    };
  });
  const nowLeft =
    now >= from && now < to ? `${(((now - from) / (to - from)) * 100).toFixed(3)}%` : null;

  return (
    <div>
      <div aria-hidden="true">
        <div className="sm:grid sm:grid-cols-[9.5rem_minmax(0,1fr)] sm:gap-x-3">
          <span className="hidden sm:block" />
          <div className="relative grid pt-5 pb-2" style={columns}>
            {nowLeft ? (
              <span
                className="absolute top-0 -translate-x-1/2 rounded-full bg-white px-1.5 text-[10px] leading-4 font-medium text-green"
                style={{ left: nowLeft }}
              >
                Now
              </span>
            ) : null}
            {dayCells.map((day) => (
              <div
                className={`flex flex-col items-center text-[11px] leading-tight ${
                  day.today ? "text-white" : "text-ink-faint"
                }`}
                key={day.start}
                style={{ gridColumn: day.column }}
              >
                <span>{weekday.format(day.start)}</span>
                <span
                  className={`mt-0.5 grid h-5 min-w-5 place-items-center rounded-full px-1 text-[12px] tabular-nums ${
                    day.today ? "bg-white font-medium text-green" : ""
                  }`}
                >
                  {new Date(day.start).getDate()}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          {rows.map((row) => (
            <div
              className="sm:grid sm:grid-cols-[9.5rem_minmax(0,1fr)] sm:items-center sm:gap-x-3"
              key={row.id}
            >
              <div className="mb-1 min-w-0 sm:mb-0">
                <div className="truncate text-[14px] leading-5 text-white">{row.label}</div>
                {row.hint ? (
                  <div className="truncate text-[12px] leading-4 text-ink-faint">{row.hint}</div>
                ) : null}
              </div>
              <div className="relative h-9 rounded-lg bg-black/15">
                <div className="absolute inset-0 grid" style={columns}>
                  {dayCells.map((day, index) => (
                    <span
                      className={index === 0 ? "" : "border-l border-white/8"}
                      key={day.start}
                      style={{ gridColumn: day.column }}
                    />
                  ))}
                </div>
                {row.segments.length === 0 && row.empty ? (
                  <span className="absolute inset-0 flex items-center px-3 text-[12.5px] text-ink-faint">
                    {row.empty}
                  </span>
                ) : null}
                <div className="absolute inset-0 grid py-0.5" style={columns}>
                  {row.segments.map((segment) => {
                    const start = slotOf(segment.startsAt);
                    const end = Math.max(start + 1, slotOf(segment.endsAt));
                    const you = segment.person.userId === viewerId;
                    const tone = you
                      ? "bg-white"
                      : (tones.get(segment.person.userId) ?? "bg-white/70");
                    return (
                      <div
                        className={`@container mx-px flex min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-1 text-[12.5px] leading-none font-medium text-green ${tone} ${
                          row.quiet ? "opacity-55" : ""
                        } ${segment.override && !row.quiet ? "ring-2 ring-green/70 ring-inset" : ""}`}
                        key={segment.key}
                        style={{ gridColumn: `${start + 1} / ${end + 1}` }}
                        title={`${segment.person.name}${segment.override ? " (override)" : ""}: ${formatDateTime(
                          new Date(segment.startsAt).toISOString(),
                        )} – ${formatDateTime(new Date(segment.endsAt).toISOString())}`}
                      >
                        <span className="hidden shrink-0 @[2.25rem]:block">
                          <PersonAvatar person={segment.person} size="xs" />
                        </span>
                        <span className="hidden truncate @[5rem]:block">
                          {you ? "You" : firstName(segment.person.name)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {nowLeft ? (
                  <span
                    className="absolute -inset-y-1 z-[2] w-0.5 -translate-x-1/2 rounded-full bg-white shadow-[0_0_0_1px_rgb(2_63_51/0.6)]"
                    style={{ left: nowLeft }}
                  />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="sr-only">
        {rows.map((row) => (
          <div key={row.id}>
            <p>{row.name}</p>
            <ul>
              {row.segments.length === 0 ? <li>{row.empty ?? "Nobody"}</li> : null}
              {row.segments.map((segment) => (
                <li key={segment.key}>
                  {segment.person.name}
                  {segment.override ? " (override)" : ""}:{" "}
                  {formatDateTime(new Date(segment.startsAt).toISOString())} to{" "}
                  {formatDateTime(new Date(segment.endsAt).toISOString())}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

/** What the blocks mean, under a timeline. */
export function TimelineLegend({ overrides }: { overrides: boolean }) {
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-faint">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="h-3 w-5 rounded-[4px] bg-white" />
        You
      </span>
      {overrides ? (
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-3 w-5 rounded-[4px] bg-person-1 ring-2 ring-green/70 ring-inset"
          />
          Override (someone covering)
        </span>
      ) : null}
      <span>Times are in your time zone.</span>
    </p>
  );
}
