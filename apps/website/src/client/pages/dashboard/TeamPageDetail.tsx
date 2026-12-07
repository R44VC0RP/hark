import type { OncallPageDto, OncallPersonDto } from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import {
  durationLabel,
  errorMessage,
  formatDateTime,
  formatTimeOrDate,
  PageHeader,
  SectionTitle,
  useNow,
} from "../../components/DashboardKit";
import { EscalationLadder } from "../../components/dashboard/EscalationLadder";
import { fullTime, PageStatusBadge, timelineEntry } from "../../components/dashboard/pages";
import { ApiRequestError, api } from "../../lib/api";
import { type PageAction, useTeam } from "../../lib/teams";
import {
  ArrowUpRightIcon,
  Avatar,
  AvatarStack,
  Badge,
  Button,
  buttonStyles,
  CheckIcon,
  FormError,
  KeyValueList,
  KeyValueRow,
  Timeline,
  TimelineItem,
  type Tone,
} from "../../ui";

const PANEL = "rounded-card border border-edge bg-band/40 p-4 sm:p-5";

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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<PageAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setFetched((await api.getPage(pageId)).page);
      setMissing(false);
      setLoadError(null);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) {
        setMissing(true);
        setLoadError(null);
      } else {
        setLoadError(errorMessage(err, "Could not load this page"));
      }
    }
  }, [pageId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset page-scoped errors when pageId changes
  useEffect(() => {
    setMissing(false);
    setLoadError(null);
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
    if (missing) {
      return (
        <PageHeader
          back={back}
          description="It may belong to another team, or its group was deleted."
          title="Page not found"
        />
      );
    }
    if (loadError) {
      return (
        <div>
          <PageHeader back={back} title="Could not load page" />
          <p className="text-small text-critical-fg" role="alert">
            {loadError}{" "}
            <button className="link" onClick={() => void load()} type="button">
              Try again
            </button>
          </p>
        </div>
      );
    }
    return (
      <p className="py-4 text-small text-fg-muted" role="status">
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
  const ringing = page.status === "triggered" && page.urgency !== "low";

  return (
    <div>
      <PageHeader
        actions={
          open ? (
            <>
              {page.status === "triggered" ? (
                <Button
                  disabled={busy !== null}
                  loading={busy === "acknowledge"}
                  onClick={() => void act("acknowledge")}
                  variant="primary"
                >
                  Acknowledge
                </Button>
              ) : null}
              {page.status === "triggered" && !page.test ? (
                <Button
                  disabled={busy !== null}
                  loading={busy === "escalate"}
                  onClick={() => void act("escalate")}
                  title="Page the next step now instead of waiting"
                  variant="secondary"
                >
                  Escalate now
                </Button>
              ) : null}
              <Button
                disabled={busy !== null}
                loading={busy === "resolve"}
                onClick={() => void act("resolve")}
                variant="secondary"
              >
                Resolve
              </Button>
            </>
          ) : null
        }
        back={back}
        description={
          <>
            <Link className="link" to={groupLink}>
              {page.groupName}
            </Link>{" "}
            · from {page.source} ·{" "}
            <time
              className="tabular-nums"
              dateTime={page.createdAt}
              title={fullTime(page.createdAt)}
            >
              {formatDateTime(page.createdAt)}
            </time>
          </>
        }
        eyebrow={
          <>
            <PageStatusBadge status={page.status} />
            <Badge dot={false}>{page.urgency === "low" ? "Low urgency" : "High urgency"}</Badge>
            {page.repeatCount > 0 ? (
              <Badge dot={false}>Sent {page.repeatCount + 1} times</Badge>
            ) : null}
          </>
        }
        title={page.title}
      />
      <FormError className="mb-4" message={error} />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_21rem] xl:items-start">
        <div className="min-w-0 space-y-5">
          {page.body || page.url || page.app ? (
            <section
              className={`sunk rounded-card bg-pit p-4 sm:p-5 ${ringing ? "border-edge-strong" : ""}`}
            >
              {page.body ? (
                <p className="text-body leading-relaxed break-words whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
                  {page.body}
                </p>
              ) : null}
              {page.url || page.app ? (
                <div className={`flex flex-wrap items-center gap-2 ${page.body ? "mt-4" : ""}`}>
                  {page.url ? (
                    <a
                      className={buttonStyles({ variant: "secondary", size: "sm" })}
                      href={page.url}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      {linkLabel(page)}
                      <ArrowUpRightIcon />
                    </a>
                  ) : null}
                  {page.app && !page.url ? (
                    <span className="text-small text-fg-muted">
                      Opens {page.app.name} in the Sidetone app.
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
            <PageTimeline page={page} />
          </section>
        </div>

        <aside className="min-w-0 space-y-5">
          <section
            aria-labelledby="next-title"
            className={`rounded-card border p-4 sm:p-5 ${
              ringing ? "border-edge-strong bg-band" : "border-edge bg-band/40"
            }`}
          >
            <SectionTitle
              id="next-title"
              title={page.status === "triggered" ? "What happens next" : "Where it stands"}
            />
            {page.status === "resolved" ? (
              <p className="text-small text-fg-muted">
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
              <p className="text-small text-fg-muted">
                {page.acknowledgedBy ? `${page.acknowledgedBy.name} has this` : "Someone has this"}.
                Ringing has stopped and nobody else will be paged. It stays open until someone
                resolves it.
              </p>
            ) : page.test ? (
              <p className="text-small text-fg-muted">
                Test pages never escalate. Only you get this page, and it won't move on to anyone
                else.
              </p>
            ) : page.urgency === "low" ? (
              <p className="text-small text-fg-muted">
                Low urgency pages alert whoever is on call once. They don't ring and don't move on
                to anyone else. <span className="text-fg">Escalate now</span> turns this into a high
                urgency page.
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
              <p className="text-small text-fg-muted">
                Unacknowledged pages move through the group's steps until someone answers.
              </p>
            )}
            {page.status === "triggered" && page.ringing && page.ringing.length > 0 ? (
              <ul className="mt-4 space-y-2 border-t border-edge pt-4">
                {page.ringing.map((ring) => (
                  <li className="flex items-center gap-2.5 text-small" key={ring.person.userId}>
                    <Avatar image={ring.person.image} name={ring.person.name} size="sm" />
                    <span className="min-w-0 flex-1 truncate text-fg">{ring.person.name}</span>
                    <span className="shrink-0 text-micro text-warning tabular-nums">
                      rings again {formatTimeOrDate(ring.nextRingAt)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section aria-labelledby="details-title" className={PANEL}>
            <SectionTitle id="details-title" title="Details" />
            <KeyValueList className="border-b-0">
              <KeyValueRow
                className="sm:grid-cols-[104px_minmax(0,1fr)]"
                label="Group"
                value={
                  <Link className="link block truncate" to={groupLink}>
                    {page.groupName}
                  </Link>
                }
              />
              <KeyValueRow
                className="sm:grid-cols-[104px_minmax(0,1fr)]"
                label="Source"
                value={<span className="block truncate">{page.source}</span>}
              />
              <KeyValueRow
                className="sm:grid-cols-[104px_minmax(0,1fr)]"
                label="People paged"
                value={
                  page.notified.length > 0 ? (
                    <span className="inline-flex items-center gap-2 tabular-nums">
                      <AvatarStack max={4} people={page.notified} size="xs" />
                      {page.notified.length}
                    </span>
                  ) : (
                    <span className="text-fg-muted">Nobody yet</span>
                  )
                }
              />
              {page.dedupKey ? (
                <KeyValueRow
                  className="sm:grid-cols-[104px_minmax(0,1fr)]"
                  label="Dedup key"
                  mono
                  value={
                    <span className="block truncate" title={page.dedupKey}>
                      {page.dedupKey}
                    </span>
                  }
                />
              ) : null}
              <KeyValueRow
                className="sm:grid-cols-[104px_minmax(0,1fr)]"
                label="Page ID"
                mono
                value={
                  <span className="block truncate" title={page.id}>
                    {page.id}
                  </span>
                }
              />
            </KeyValueList>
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
                className={`absolute top-[11px] right-1 left-7 h-px ${
                  nextDone ? "bg-edge-focus" : "bg-edge"
                }`}
              />
            ) : null}
            <span
              aria-hidden="true"
              className={`relative grid size-6 place-items-center rounded-full border ${
                step.done
                  ? "border-primary bg-primary text-primary-fg"
                  : "border-edge-strong bg-pit text-fg-disabled"
              }`}
            >
              {step.done ? (
                <CheckIcon className="size-3.5" />
              ) : (
                <span className="size-1.5 rounded-full bg-current" />
              )}
            </span>
            <p
              className={`mt-2 truncate text-small font-medium sm:text-table ${
                step.done ? "text-fg" : "text-fg-muted"
              }`}
            >
              {step.label}
              <span className="sr-only">{step.done ? "" : " (not yet)"}</span>
            </p>
            {step.at ? (
              <p className="text-micro text-fg-muted tabular-nums sm:text-small">
                <time dateTime={step.at} title={fullTime(step.at)}>
                  {formatTimeOrDate(step.at)}
                </time>
              </p>
            ) : null}
            <p className="text-micro text-fg-muted">
              {step.person && step.done ? `${step.person.name}, ` : ""}
              {step.note}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function eventTone(kind: NonNullable<OncallPageDto["timeline"]>[number]["kind"]): Tone {
  if (kind === "resolved") return "ok";
  if (kind === "acknowledged") return "warning";
  return "neutral";
}

function PageTimeline({ page }: { page: OncallPageDto }) {
  const events = page.timeline ?? [];
  if (events.length === 0) {
    return (
      <p className="text-small text-fg-muted">
        {page.notified.length > 0
          ? `Paged ${page.notified.map((person) => person.name).join(", ")}.`
          : "Nobody has been paged yet."}
      </p>
    );
  }
  return (
    <Timeline>
      {events.map((event, index) => {
        const bySource = event.kind === "resolved" && Boolean(page.resolvedVia);
        const entry = timelineEntry(event, page.resolvedVia);
        return (
          <TimelineItem
            detail={entry.detail}
            // biome-ignore lint/suspicious/noArrayIndexKey: events are append-only and can share a timestamp
            key={`${event.at}-${index}`}
            last={index === events.length - 1}
            meta={
              <time dateTime={event.at} title={fullTime(event.at)}>
                {formatTimeOrDate(event.at)}
              </time>
            }
            title={
              <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>{entry.title}</span>
                {bySource ? null : <AvatarStack max={4} people={event.people} size="xs" />}
              </span>
            }
            tone={eventTone(event.kind)}
          />
        );
      })}
    </Timeline>
  );
}
