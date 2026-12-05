import type { DeviceDto, EventDto } from "@hark/contracts";
import { CopyField, type Tone, StatusDot as UiStatusDot } from "../ui";

/** Pieces shared by the dashboard's Overview and its other tabs. */

export const numberFormat = new Intl.NumberFormat("en-US");

export function curlExample(webhookUrl: string): string {
  return [
    `curl -X POST ${webhookUrl} \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H 'Idempotency-Key: unique-event-id' \\`,
    `  -d '{ "body": "Deploy finished" }'`,
  ].join("\n");
}

/** A one-line command or URL in a sunk field with a copy button. */
export function CopyLine({ value, label }: { value: string; label: string }) {
  return <CopyField copyLabel="Copy" label={label} value={value} />;
}

function deliveryTone(status: string): Tone {
  if (status === "accepted" || status === "delivered") return "ok";
  if (status === "withdrawn" || status === "processing") return "info";
  if (status === "failed") return "critical";
  if (status === "partial" || status === "withdraw_partial") return "warning";
  return "neutral";
}

function ActivityAvatar({ activityEvent }: { activityEvent: EventDto }) {
  return (
    <span className="relative size-9 shrink-0">
      {activityEvent.imageUrl ? (
        <img
          alt=""
          className="size-9 rounded-full border border-edge-strong object-cover"
          height={36}
          src={activityEvent.imageUrl}
          width={36}
        />
      ) : (
        <span className="grid size-9 place-items-center rounded-full border border-edge-strong bg-control text-small font-medium text-fg-muted">
          {activityEvent.serviceTitle.slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="absolute -right-0.5 -bottom-0.5 grid size-3.5 place-items-center rounded-full bg-well">
        <UiStatusDot tone={deliveryTone(activityEvent.status)} />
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

export type DeliveryIssue = "failed" | "no_phone" | "before_phone" | null;

export function deliveryIssue(activityEvent: EventDto, since: number | null): DeliveryIssue {
  if (activityEvent.status === "failed") return "failed";
  if (activityEvent.status !== "no_devices") return null;
  return since !== null && new Date(activityEvent.createdAt).getTime() < since
    ? "before_phone"
    : "no_phone";
}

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
  since: number | null;
}) {
  const issue = deliveryIssue(activityEvent, since);
  return (
    <li className="flex gap-3 py-3.5">
      <ActivityAvatar activityEvent={activityEvent} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-4">
          <p className="truncate text-table font-medium text-fg">
            {activityEvent.serviceTitle} · {activityEvent.title}
          </p>
          <time
            className="shrink-0 text-small text-fg-muted tabular-nums"
            dateTime={activityEvent.createdAt}
            title={new Date(activityEvent.createdAt).toLocaleString()}
          >
            {new Date(activityEvent.createdAt).toLocaleTimeString([], {
              hour: "numeric",
              minute: "2-digit",
            })}
          </time>
        </div>
        <p className="mt-0.5 truncate text-small text-fg-muted">{activityEvent.body}</p>
        <p
          className={`mt-0.5 text-micro ${
            issue === "failed"
              ? "text-critical-fg"
              : issue === "no_phone"
                ? "text-warning"
                : "text-fg-muted"
          }`}
        >
          {activityLabel(activityEvent, since)}
          {activityEvent.error ? ` · ${activityEvent.error}` : ""}
        </p>
      </div>
    </li>
  );
}
