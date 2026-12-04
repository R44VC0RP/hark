import type { DeviceDto, EventDto } from "@hark/contracts";
import { CopyField } from "./CopyField";

/** Pieces shared by the dashboard's Overview and its other tabs. */

export const numberFormat = new Intl.NumberFormat("en-US");

export function curlExample(webhookUrl: string): string {
  return [
    `curl -X POST ${webhookUrl} \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H 'Idempotency-Key: unique-event-id' \\`,
    `  -d '{ "body": "Deploy finished ✅" }'`,
  ].join("\n");
}

/** A one-line command or URL on a dark code panel with a copy button. */
export function CopyLine({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-2xl bg-code py-0.5 pr-0.5 pl-4 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]">
      <CopyField label={label} value={value} />
    </div>
  );
}

function StatusDot({ status }: { status: string }) {
  const color =
    status === "accepted" || status === "delivered"
      ? "bg-mint"
      : status === "withdrawn"
        ? "bg-info"
        : status === "failed"
          ? "bg-danger-strong"
          : status === "partial" || status === "withdraw_partial"
            ? "bg-warn"
            : status === "processing"
              ? "bg-info"
              : "bg-idle";
  return <span className={`${color} size-2 rounded-full`} aria-hidden="true" />;
}

function ActivityAvatar({ activityEvent }: { activityEvent: EventDto }) {
  return (
    <span className="relative size-9 shrink-0">
      {activityEvent.imageUrl ? (
        <img
          alt=""
          className="size-9 rounded-full object-cover ring-1 ring-white/15"
          src={activityEvent.imageUrl}
        />
      ) : (
        <span className="grid size-9 place-items-center rounded-full bg-white/12 text-sm font-medium text-white">
          {activityEvent.serviceTitle.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="absolute -right-0.5 -bottom-0.5 grid size-3.5 place-items-center rounded-full bg-paper">
        <StatusDot status={activityEvent.status} />
      </span>
    </span>
  );
}

/** When the account's first active iPhone signed in (epoch ms), or `null` with none. */
export function phoneSince(devices: DeviceDto[] | null): number | null {
  const times = (devices ?? [])
    .filter((device) => device.active)
    .map((device) => new Date(device.createdAt).getTime());
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * What went wrong with a delivery, if anything. A request that arrived with
 * no iPhone signed in only counts as a problem when there was a phone to
 * reach: one from before the first iPhone signed in is `before_phone`, which
 * is how every account's first test request looks.
 */
export type DeliveryIssue = "failed" | "no_phone" | "before_phone" | null;

export function deliveryIssue(activityEvent: EventDto, since: number | null): DeliveryIssue {
  if (activityEvent.status === "failed") return "failed";
  if (activityEvent.status !== "no_devices") return null;
  return since !== null && new Date(activityEvent.createdAt).getTime() < since
    ? "before_phone"
    : "no_phone";
}

/** A delivery that should have reached an iPhone and didn't. */
export function isFailedEvent(activityEvent: EventDto, since: number | null): boolean {
  const issue = deliveryIssue(activityEvent, since);
  return issue === "failed" || issue === "no_phone";
}

export function activityLabel(activityEvent: EventDto, since: number | null = null): string {
  if (activityEvent.status === "accepted" || activityEvent.status === "delivered") {
    return `Accepted for ${activityEvent.deliveredCount} ${activityEvent.deliveredCount === 1 ? "device" : "devices"}`;
  }
  if (activityEvent.status === "withdrawn") return "Withdrawal requested";
  if (activityEvent.status === "withdraw_partial") return "Withdrawal partially accepted";
  if (activityEvent.status === "partial") {
    return `Partially accepted for ${activityEvent.deliveredCount} devices`;
  }
  if (activityEvent.status === "no_devices") {
    return deliveryIssue(activityEvent, since) === "before_phone"
      ? "Arrived before your iPhone signed in"
      : "No iPhone was signed in";
  }
  if (activityEvent.status === "processing") return "Processing";
  return "Failed";
}

/** One webhook delivery attempt in an activity list. */
export function ActivityItem({
  activityEvent,
  since,
}: {
  activityEvent: EventDto;
  /** From `phoneSince`: tells a missed delivery from one sent before there was an iPhone. */
  since: number | null;
}) {
  const issue = deliveryIssue(activityEvent, since);
  return (
    <li className="flex gap-3 py-3.5">
      <ActivityAvatar activityEvent={activityEvent} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-4">
          <p className="truncate leading-5 font-medium text-white">
            {activityEvent.serviceTitle} · {activityEvent.title}
          </p>
          <time
            className="shrink-0 text-[13px] text-ink-faint"
            dateTime={activityEvent.createdAt}
            title={new Date(activityEvent.createdAt).toLocaleString()}
          >
            {new Date(activityEvent.createdAt).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        </div>
        <p className="mt-0.5 truncate text-sm leading-5 text-ink-muted">{activityEvent.body}</p>
        <p
          className={`mt-0.5 text-[13px] leading-5 ${
            issue === "failed"
              ? "text-danger"
              : issue === "no_phone"
                ? "text-warn"
                : "text-ink-faint"
          }`}
        >
          {activityLabel(activityEvent, since)}
          {activityEvent.error ? ` · ${activityEvent.error}` : ""}
        </p>
      </div>
    </li>
  );
}
