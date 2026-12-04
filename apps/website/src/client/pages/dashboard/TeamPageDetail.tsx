import type { OncallPageDto, OncallPersonDto } from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import {
  Badge,
  durationLabel,
  ErrorText,
  errorMessage,
  formatDateTime,
  formatTimeOrDate,
  InlineCode,
  PageHeader,
  PersonAvatar,
  PersonStack,
  SectionTitle,
  useNow,
} from "../../components/DashboardKit";
import { EscalationLadder } from "../../components/dashboard/EscalationLadder";
import { CheckIcon, ExternalIcon } from "../../components/dashboard/icons";
import { fullTime, PageStatusBadge, timelineEntry } from "../../components/dashboard/pages";
import { primaryButtonSmall, secondaryButton } from "../../components/ui";
import { ApiRequestError, api } from "../../lib/api";
import { type PageAction, useTeam } from "../../lib/teams";

const PANEL = "hark-glass rounded-3xl p-4 sm:p-5";

/**
 * `/dashboard/teams/:teamId/pages/:pageId`: one page. What it is, where it
 * stands (triggered, acknowledged, resolved), who was paged when, and what
 * happens next on its group's ladder.
 */
export function TeamPageDetail() {
  const team = useTeam();
  const { pageId = "" } = useParams();
  const now = useNow(15_000);
  const known =
    team.openPages?.find((item) => item.id === pageId) ??
    team.recentPages?.find((item) => item.id === pageId) ??
    null;
  const [fetched, setFetched] = useState<OncallPageDto | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState<PageAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setFetched((await api.getPage(pageId)).page);
      setMissing(false);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) setMissing(true);
    }
  }, [pageId]);

  // The team's polled lists move first; refetch whenever they show this page changing.
  const knownKey = known ? `${known.status}:${known.escalationStep}:${known.repeatCount}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: knownKey refetches when the page changes
  useEffect(() => {
    void load();
  }, [load, knownKey]);

  const page = fetched?.id === pageId ? fetched : known;
  const open = page ? page.status !== "resolved" : false;
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [open, load]);

  const back = { to: `${team.base}/pages`, label: "Pages" };

  if (!page) {
    return missing ? (
      <PageHeader
        back={back}
        description="It may belong to another team, or its group was deleted."
        title="Page not found"
      />
    ) : (
      <p className="text-ink-faint" role="status">
        Loading page…
      </p>
    );
  }

  const act = async (action: PageAction) => {
    setBusy(action);
    setError(null);
    try {
      setFetched(await team.actOnPage(page.id, action));
    } catch (err) {
      setError(errorMessage(err, `Could not ${action} this page`));
      void load();
    } finally {
      setBusy(null);
    }
  };

  const group = team.groups?.find((item) => item.id === page.groupId) ?? null;
  const groupLink = `${team.base}/oncall/${page.groupId}`;

  return (
    <div>
      <PageHeader
        actions={
          open ? (
            <>
              {page.status === "triggered" ? (
                <button
                  className={primaryButtonSmall}
                  disabled={busy !== null}
                  onClick={() => void act("acknowledge")}
                  type="button"
                >
                  {busy === "acknowledge" ? "Acknowledging…" : "Acknowledge"}
                </button>
              ) : null}
              <button
                className={secondaryButton}
                disabled={busy !== null}
                onClick={() => void act("escalate")}
                title="Page the next step now instead of waiting"
                type="button"
              >
                {busy === "escalate" ? "Escalating…" : "Escalate now"}
              </button>
              <button
                className={secondaryButton}
                disabled={busy !== null}
                onClick={() => void act("resolve")}
                type="button"
              >
                {busy === "resolve" ? "Resolving…" : "Resolve"}
              </button>
            </>
          ) : null
        }
        back={back}
        description={
          <>
            <Link className="hark-link" to={groupLink}>
              {page.groupName}
            </Link>{" "}
            · from {page.source} ·{" "}
            <time dateTime={page.createdAt} title={fullTime(page.createdAt)}>
              {formatDateTime(page.createdAt)}
            </time>
          </>
        }
        eyebrow={
          <>
            <PageStatusBadge status={page.status} />
            <Badge tone="outline">{page.urgency === "low" ? "Low urgency" : "High urgency"}</Badge>
            {page.repeatCount > 0 ? (
              <Badge tone="outline">Sent {page.repeatCount + 1} times</Badge>
            ) : null}
          </>
        }
        title={page.title}
      />
      <ErrorText>{error}</ErrorText>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_21rem] xl:items-start">
        <div className="min-w-0 space-y-5">
          {page.body || page.url || page.app ? (
            <section className={PANEL}>
              {page.body ? (
                <p className="text-[15px] leading-relaxed whitespace-pre-wrap text-ink">
                  {page.body}
                </p>
              ) : null}
              {page.url || page.app ? (
                <div className={`flex flex-wrap gap-2 ${page.body ? "mt-4" : ""}`}>
                  {page.url ? (
                    <a
                      className={secondaryButton}
                      href={page.url}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      {linkLabel(page)}
                      <ExternalIcon />
                    </a>
                  ) : null}
                  {page.app && !page.url ? (
                    <span className="text-sm text-ink-muted">
                      Opens {page.app.name} in the Hark app.
                    </span>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          <section aria-label="Status" className={PANEL}>
            <StatusSteps now={now} page={page} />
          </section>

          <section aria-labelledby="timeline-title" className={PANEL}>
            <SectionTitle id="timeline-title" title="Timeline" />
            <Timeline page={page} />
          </section>
        </div>

        <aside className="min-w-0 space-y-5">
          <section aria-labelledby="next-title" className={PANEL}>
            <SectionTitle
              id="next-title"
              title={page.status === "triggered" ? "What happens next" : "Where it stands"}
            />
            {page.status === "resolved" ? (
              <p className="text-sm text-ink-muted">
                {page.resolvedVia
                  ? `${page.resolvedVia} reported that the problem is over, which resolved this`
                  : page.resolvedBy
                    ? `${page.resolvedBy.name} resolved this`
                    : "Resolved"}
                {page.resolvedAt
                  ? `, ${durationLabel(
                      new Date(page.resolvedAt).getTime() - new Date(page.createdAt).getTime(),
                    )} after it was sent`
                  : ""}
                . Nobody is being paged.
              </p>
            ) : page.status === "acknowledged" ? (
              <p className="text-sm text-ink-muted">
                {page.acknowledgedBy ? `${page.acknowledgedBy.name} has this` : "Someone has this"}.
                Ringing has stopped and nobody else will be paged. It stays open until someone
                resolves it.
              </p>
            ) : page.urgency === "low" ? (
              <p className="text-sm text-ink-muted">
                Low urgency pages alert whoever is on call once. They don't ring and don't move on
                to anyone else. <span className="text-ink">Escalate now</span> turns this into a
                high urgency page.
              </p>
            ) : group ? (
              <EscalationLadder
                activeStep={page.escalationStep}
                group={group}
                groups={team.groups ?? []}
                members={team.members}
                nextAt={page.nextEscalationAt}
                now={now}
              />
            ) : (
              <p className="text-sm text-ink-muted">
                Unacknowledged pages move through the group's steps until someone answers.
              </p>
            )}
            {page.status === "triggered" && page.ringing && page.ringing.length > 0 ? (
              <ul className="mt-4 space-y-2 border-t border-line pt-4">
                {page.ringing.map((ring) => (
                  <li className="flex items-center gap-2.5 text-sm" key={ring.person.userId}>
                    <PersonAvatar person={ring.person} size="sm" />
                    <span className="min-w-0 flex-1 truncate text-white">{ring.person.name}</span>
                    <span className="shrink-0 text-[13px] text-warn tabular-nums">
                      rings again {formatTimeOrDate(ring.nextRingAt)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section aria-labelledby="details-title" className={PANEL}>
            <SectionTitle id="details-title" title="Details" />
            <dl className="space-y-2.5 text-sm">
              <Detail label="Group">
                <Link className="hark-link" to={groupLink}>
                  {page.groupName}
                </Link>
              </Detail>
              <Detail label="Source">{page.source}</Detail>
              <Detail label="People paged">
                {page.notified.length > 0 ? (
                  <span className="flex items-center gap-2">
                    <PersonStack people={page.notified} />
                    {page.notified.length}
                  </span>
                ) : (
                  "Nobody yet"
                )}
              </Detail>
              {page.dedupKey ? (
                <Detail label="Dedup key">
                  <InlineCode>{page.dedupKey}</InlineCode>
                </Detail>
              ) : null}
              <Detail label="Page ID">
                <InlineCode>{page.id}</InlineCode>
              </Detail>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}

function linkLabel(page: OncallPageDto): string {
  if (page.app) return `Open ${page.app.name}`;
  try {
    return `Open ${new URL(page.url ?? "").hostname}`;
  } catch {
    return "Open link";
  }
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-ink-faint">{label}</dt>
      <dd className="min-w-0 truncate text-right text-ink">{children}</dd>
    </div>
  );
}

/** Triggered → Acknowledged → Resolved, with when each happened and who did it. */
function StatusSteps({ page, now }: { page: OncallPageDto; now: number }) {
  const created = new Date(page.createdAt).getTime();
  const acknowledged = page.acknowledgedAt ? new Date(page.acknowledgedAt).getTime() : null;
  const resolved = page.resolvedAt ? new Date(page.resolvedAt).getTime() : null;
  const steps: {
    key: string;
    label: string;
    done: boolean;
    at: string | null;
    note: string;
    person: OncallPersonDto | null;
  }[] = [
    {
      key: "triggered",
      label: "Triggered",
      done: true,
      at: page.createdAt,
      note: `from ${page.source}`,
      person: null,
    },
    {
      key: "acknowledged",
      label: "Acknowledged",
      done: acknowledged !== null,
      at: page.acknowledgedAt,
      note:
        acknowledged !== null
          ? `after ${durationLabel(acknowledged - created)}`
          : resolved !== null
            ? "Skipped"
            : `Waiting for ${durationLabel(now - created)}`,
      person: page.acknowledgedBy,
    },
    {
      key: "resolved",
      label: "Resolved",
      done: resolved !== null,
      at: page.resolvedAt,
      note:
        resolved !== null
          ? `${page.resolvedVia ? `by ${page.resolvedVia}, ` : ""}after ${durationLabel(resolved - created)}`
          : acknowledged !== null
            ? "Being worked on"
            : "Not yet",
      person: page.resolvedVia ? null : page.resolvedBy,
    },
  ];
  return (
    <ol className="grid grid-cols-3">
      {steps.map((step, index) => {
        const nextDone = steps[index + 1]?.done ?? false;
        return (
          <li className="relative min-w-0 pr-3" key={step.key}>
            {index < steps.length - 1 ? (
              <span
                aria-hidden="true"
                className={`absolute top-[13px] right-1 left-9 h-px ${nextDone ? "bg-white" : "bg-line-strong"}`}
              />
            ) : null}
            <span
              aria-hidden="true"
              className={`relative grid size-7 place-items-center rounded-full ${
                step.done
                  ? "bg-white text-green"
                  : "text-ink-faint ring-1 ring-line-strong ring-inset"
              }`}
            >
              {step.done ? <CheckIcon /> : <span className="size-1.5 rounded-full bg-current" />}
            </span>
            <p
              className={`mt-2 text-[15px] leading-5 font-medium ${step.done ? "text-white" : "text-ink-muted"}`}
            >
              {step.label}
              <span className="sr-only">{step.done ? "" : " (not yet)"}</span>
            </p>
            {step.at ? (
              <p className="text-[13px] text-ink-muted tabular-nums">
                <time dateTime={step.at} title={fullTime(step.at)}>
                  {formatTimeOrDate(step.at)}
                </time>
              </p>
            ) : null}
            <p className="text-[13px] text-ink-faint">
              {step.person && step.done ? `${step.person.name}, ` : ""}
              {step.note}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function Timeline({ page }: { page: OncallPageDto }) {
  const events = page.timeline ?? [];
  if (events.length === 0) {
    return (
      <p className="text-sm text-ink-muted">
        {page.notified.length > 0
          ? `Paged ${page.notified.map((person) => person.name).join(", ")}.`
          : "Nobody has been paged yet."}
      </p>
    );
  }
  return (
    <ol>
      {events.map((event, index) => {
        const bySource = event.kind === "resolved" && Boolean(page.resolvedVia);
        const entry = timelineEntry(event, page.resolvedVia);
        const last = index === events.length - 1;
        return (
          <li
            className="relative grid grid-cols-[4.75rem_1rem_minmax(0,1fr)] gap-x-2.5 sm:grid-cols-[8.5rem_1rem_minmax(0,1fr)]"
            // biome-ignore lint/suspicious/noArrayIndexKey: events are append-only and can share a timestamp
            key={`${event.at}-${index}`}
          >
            <time
              className="pt-0.5 text-right text-[13px] text-ink-faint tabular-nums"
              dateTime={event.at}
              title={fullTime(event.at)}
            >
              {formatTimeOrDate(event.at)}
            </time>
            <span aria-hidden="true" className="relative flex justify-center">
              {last ? null : <span className="absolute top-4 bottom-0 w-px bg-line-strong" />}
              <span
                className={`mt-[7px] size-2 rounded-full ${
                  event.kind === "paged"
                    ? "bg-white/45"
                    : event.kind === "resolved"
                      ? "bg-mint"
                      : "bg-warn"
                }`}
              />
            </span>
            <div className={`min-w-0 ${last ? "" : "pb-4"}`}>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] leading-6 text-white">
                {entry.title}
                {bySource ? null : <PersonStack people={event.people} />}
              </p>
              {entry.detail ? <p className="text-[13px] text-ink-faint">{entry.detail}</p> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
