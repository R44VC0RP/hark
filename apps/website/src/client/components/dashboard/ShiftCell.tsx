import type { OncallShiftDto } from "@hark/contracts";
import { Badge, formatDateTime, PersonAvatar, relativeFuture } from "../DashboardKit";

/**
 * "On call now" or "Next" for one group: the person, whether that is the
 * viewer or an override, and when the shift ends or starts.
 */
export function ShiftCell({
  kind,
  shift,
  viewerId,
  className,
}: {
  kind: "now" | "next";
  shift: OncallShiftDto | null;
  viewerId: string;
  /** The cell's surface, e.g. a glass panel or a recessed one. */
  className: string;
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <dt className="flex items-center justify-between gap-2 text-[13px] text-ink-faint">
        {kind === "now" ? "On call now" : "Next"}
        {shift?.override ? <Badge tone="outline">Override</Badge> : null}
      </dt>
      <dd className="mt-2">
        {shift ? (
          <div className="flex items-center gap-2.5">
            <PersonAvatar person={shift.person} />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 font-medium text-white">
                <span className="truncate">{shift.person.name}</span>
                {shift.person.userId === viewerId ? <Badge tone="strong">You</Badge> : null}
              </p>
              <p className="text-[13px] text-ink-faint tabular-nums">
                {kind === "now"
                  ? `until ${formatDateTime(shift.endsAt)}`
                  : `${formatDateTime(shift.startsAt)}, ${relativeFuture(shift.startsAt)}`}
              </p>
            </div>
          </div>
        ) : (
          <p className="text-[15px] text-ink-muted">
            {kind === "now" ? "Nobody. A page goes to the whole group." : "No handoff scheduled."}
          </p>
        )}
      </dd>
    </div>
  );
}
