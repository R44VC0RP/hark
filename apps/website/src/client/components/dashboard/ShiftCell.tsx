import type { OncallShiftDto } from "@hark/contracts";
import { Avatar, Badge, cn } from "../../ui";
import { formatDateTime, relativeFuture } from "../DashboardKit";

/**
 * "On call now" or "Next" for one group: the person, whether that is the
 * viewer or an override, and when the shift ends or starts.
 */
function nextShiftWhen(startsAt: string): string {
  const when = formatDateTime(startsAt);
  const relative = relativeFuture(startsAt);
  return relative === when ? when : `${when}, ${relative}`;
}

export function ShiftCell({
  kind,
  shift,
  viewerId,
  className,
}: {
  kind: "now" | "next";
  shift: OncallShiftDto | null;
  viewerId: string;
  /** The cell's surface, e.g. a quiet panel or a recessed well. */
  className: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="flex items-center justify-between gap-2 text-small text-fg-muted">
        <span>{kind === "now" ? "On call now" : "Next"}</span>
        {shift?.override ? (
          <Badge dot={false} tone="neutral">
            Override
          </Badge>
        ) : null}
      </dt>
      <dd className="mt-2">
        {shift ? (
          <div className="flex items-center gap-2.5">
            <Avatar image={shift.person.image} name={shift.person.name} size="md" />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-body font-medium text-fg">
                <span className="truncate">{shift.person.name}</span>
                {shift.person.userId === viewerId ? <Badge tone="info">You</Badge> : null}
              </p>
              <p className="text-small text-fg-muted tabular-nums">
                {kind === "now"
                  ? `until ${formatDateTime(shift.endsAt)}`
                  : nextShiftWhen(shift.startsAt)}
              </p>
            </div>
          </div>
        ) : (
          <p className="text-body text-fg-muted">
            {kind === "now" ? "Nobody. A page goes to the whole group." : "No handoff scheduled."}
          </p>
        )}
      </dd>
    </div>
  );
}
