import type {
  OncallPageDto,
  OncallPageEventDto,
  OncallPageStatus,
  OncallPersonDto,
} from "@hark/contracts";
import { useState } from "react";
import { Link } from "react-router";
import type { PageAction } from "../../lib/teams";
import { Badge, Button, buttonStyles, cn, FormError, type Tone } from "../../ui";
import {
  durationLabel,
  errorMessage,
  nameList,
  relativeFuture,
  relativeTime,
} from "../DashboardKit";

/** Words and helpers for pages, shared by Now, Pages and the page screen. */

export const PAGE_STATUS: Record<OncallPageStatus, { label: string; tone: Tone }> = {
  triggered: { label: "Triggered", tone: "critical" },
  acknowledged: { label: "Acknowledged", tone: "warning" },
  resolved: { label: "Resolved", tone: "ok" },
};

export function PageStatusBadge({ status }: { status: OncallPageStatus }) {
  const { label, tone } = PAGE_STATUS[status];
  return <Badge tone={tone}>{label}</Badge>;
}

/** Unacknowledged first, then newest first. */
export function sortOpenPages(pages: OncallPageDto[]): OncallPageDto[] {
  return [...pages].sort((a, b) =>
    a.status === b.status
      ? b.createdAt.localeCompare(a.createdAt)
      : a.status === "triggered"
        ? -1
        : 1,
  );
}

const namesOf = (people: OncallPersonDto[]) => nameList(people.map((person) => person.name));

/** Who has the page right now, in a few words. */
export function pageOwner(page: OncallPageDto): string {
  if (page.status === "resolved") {
    // A source that reported the recovery closed it; `resolvedBy` is then only that source's owner.
    if (page.resolvedVia) return `Resolved by ${page.resolvedVia}`;
    return page.resolvedBy ? `Resolved by ${page.resolvedBy.name}` : "Resolved";
  }
  if (page.status === "acknowledged") {
    return page.acknowledgedBy ? `${page.acknowledgedBy.name} has it` : "Acknowledged";
  }
  return page.notified.length > 0 ? `Paging ${namesOf(page.notified)}` : "Paging";
}

/** What happens next to an open page, or `null` when nothing is scheduled. */
export function pageNext(page: OncallPageDto): string | null {
  if (page.status !== "triggered") return null;
  if (page.urgency === "low") return "low urgency, so it won't ring or page anyone else";
  if (page.nextEscalationAt) return `the next step starts ${relativeFuture(page.nextEscalationAt)}`;
  return null;
}

/** "Open for 12 min", "Acknowledged after 5 min", "Resolved in 1 h 2 min". */
export function pageTiming(page: OncallPageDto, now: number): string {
  const created = new Date(page.createdAt).getTime();
  if (page.status === "resolved" && page.resolvedAt) {
    return `Resolved in ${durationLabel(new Date(page.resolvedAt).getTime() - created)}`;
  }
  if (page.status === "acknowledged" && page.acknowledgedAt) {
    return `Acknowledged after ${durationLabel(new Date(page.acknowledgedAt).getTime() - created)}`;
  }
  return `Open for ${durationLabel(now - created)}`;
}

/** One line of a page's history: what happened, and the step it belongs to. */
export function timelineEntry(
  event: OncallPageEventDto,
  /** The page's `resolvedVia`: the source whose recovery report closed it, if one did. */
  resolvedVia?: string | null,
): { title: string; detail: string | null } {
  const who = namesOf(event.people);
  if (event.kind === "acknowledged") {
    return { title: who ? `${who} acknowledged` : "Acknowledged", detail: null };
  }
  if (event.kind === "resolved") {
    if (resolvedVia) {
      return {
        title: `${resolvedVia} reported that the problem is over`,
        detail: "That resolved the page.",
      };
    }
    return { title: who ? `${who} resolved it` : "Resolved", detail: null };
  }
  const step = event.level === null ? null : `Step ${event.level + 1}`;
  const round = event.loop ? `round ${event.loop + 1}` : null;
  const by = event.escalatedBy ? `${event.escalatedBy.name} escalated by hand` : null;
  return {
    title: who ? `Paged ${who}` : "Paged nobody",
    detail: [step, round, by].filter(Boolean).join(" · ") || null,
  };
}

/** `title` text for a time element: the full local date and time. */
export function fullTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

/**
 * An open page as a flat bordered card with its inline actions. Ringing pages
 * use a crisper edge and critical status badge without loud solid red fills.
 */
export function OpenPageCard({
  page,
  to,
  context,
  onAct,
}: {
  page: OncallPageDto;
  /** The page's own screen. */
  to: string;
  /** Shown before the group name, e.g. the team on the personal home. */
  context?: string;
  onAct: (action: PageAction) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState<PageAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const triggered = page.status === "triggered";
  const ringing = triggered && page.urgency !== "low";
  const next = pageNext(page);

  const act = async (action: PageAction) => {
    setBusy(action);
    setError(null);
    try {
      await onAct(action);
    } catch (err) {
      setError(errorMessage(err, `Could not ${action} this page`));
    } finally {
      setBusy(null);
    }
  };

  return (
    <li
      className={cn(
        "rounded-card border p-4 t-quick sm:p-5",
        ringing ? "border-edge-strong bg-band" : "border-edge bg-band/40",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-small">
        <PageStatusBadge status={page.status} />
        {page.urgency === "low" ? <Badge dot={false}>Low urgency</Badge> : null}
        <span className="min-w-0 truncate text-fg-muted">
          {[context, page.groupName, `from ${page.source}`].filter(Boolean).join(" · ")}
        </span>
        <time
          className="ml-auto shrink-0 text-fg-muted tabular-nums"
          dateTime={page.createdAt}
          title={fullTime(page.createdAt)}
        >
          {relativeTime(page.createdAt)}
        </time>
      </div>
      <h3 className="mt-2.5 text-[16px] leading-snug font-medium text-pretty text-fg">
        <Link className="t-quick hover:underline hover:underline-offset-4" to={to}>
          {page.title}
        </Link>
        {page.repeatCount > 0 ? (
          <span
            className="ml-2 text-small font-normal text-fg-muted tabular-nums"
            title={`Sent ${page.repeatCount + 1} times and merged into this page`}
          >
            ×{page.repeatCount + 1}
          </span>
        ) : null}
      </h3>
      {page.body ? <p className="mt-1 line-clamp-2 text-small text-fg-muted">{page.body}</p> : null}
      <p className="mt-2.5 text-small text-fg">
        {pageOwner(page)}
        {next ? <span className="text-fg-muted"> · {next}</span> : null}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {triggered ? (
          <Button
            disabled={busy !== null}
            loading={busy === "acknowledge"}
            onClick={() => void act("acknowledge")}
            size="sm"
            variant="primary"
          >
            Acknowledge
          </Button>
        ) : null}
        <Button
          disabled={busy !== null}
          loading={busy === "resolve"}
          onClick={() => void act("resolve")}
          size="sm"
          variant="secondary"
        >
          Resolve
        </Button>
        <Link className={buttonStyles({ variant: "ghost", size: "sm" })} to={to}>
          Details
        </Link>
      </div>
      <FormError className="mt-3" message={error} />
    </li>
  );
}
