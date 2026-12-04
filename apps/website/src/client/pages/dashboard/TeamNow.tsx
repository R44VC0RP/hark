import type { OncallGroupDto, OncallPageDto, OncallPersonDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  Badge,
  EmptyState,
  ErrorText,
  formatDateTime,
  LIST_PANEL,
  nameList,
  PageHeader,
  PersonAvatar,
  PersonStack,
  relativeFuture,
  relativeTime,
  SectionTitle,
  useNow,
} from "../../components/DashboardKit";
import { LadderSummary } from "../../components/dashboard/EscalationLadder";
import { CheckIcon } from "../../components/dashboard/icons";
import {
  fullTime,
  OpenPageCard,
  PageStatusBadge,
  pageOwner,
  pageTiming,
} from "../../components/dashboard/pages";
import { useSendTestPage } from "../../components/team/Oncall";
import { primaryButtonSmall, secondaryButton, textLink } from "../../components/ui";
import { api } from "../../lib/api";
import { useDashboard } from "../../lib/dashboard";
import { type TeamData, useTeam } from "../../lib/teams";

/**
 * `/dashboard/teams/:teamId`: the team's home. Answers, top to bottom: is
 * anything open and who has it, am I on call, who is on call now and next in
 * each group. A new team sees its setup steps first.
 */
export function TeamNow() {
  const team = useTeam();
  const now = useNow();
  const { groups, openPages, recentPages } = team;
  const setup = useTeamSetup(team);
  const resolved = (recentPages ?? []).filter((page) => page.status === "resolved").slice(0, 3);

  return (
    <div>
      <PageHeader title="Now" />

      <Summary now={now} />

      {setup && !setup.complete ? <SetupSteps setup={setup} /> : null}

      <section aria-labelledby="open-pages-title" className="mt-9">
        <SectionTitle
          action={
            <Link className={`${textLink} text-sm`} to={`${team.base}/pages`}>
              All pages <span aria-hidden="true">→</span>
            </Link>
          }
          id="open-pages-title"
          title="Open pages"
        />
        {openPages === null ? <p className="py-3 text-ink-faint">Loading pages…</p> : null}
        {openPages?.length === 0 ? (
          <div className="flex items-center gap-3.5 rounded-3xl border border-line bg-white/[0.03] px-5 py-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-mint text-green">
              <CheckIcon />
            </span>
            <div className="min-w-0">
              <p className="font-medium text-white">All quiet</p>
              <p className="text-sm text-ink-muted">
                {resolved[0]
                  ? `Nothing is open. The last page was resolved ${relativeTime(
                      resolved[0].resolvedAt ?? resolved[0].createdAt,
                    )}.`
                  : (groups?.length ?? 0) > 0
                    ? "Nothing is open. Pages show up here the moment they're sent."
                    : "Nothing is open. Set up a rotation and pages will show up here."}
              </p>
            </div>
          </div>
        ) : null}
        {openPages && openPages.length > 0 ? (
          <ul className="space-y-3">
            {openPages.map((page) => (
              <OpenPageCard
                key={page.id}
                onAct={(action) => team.actOnPage(page.id, action)}
                page={page}
                to={`${team.base}/pages/${page.id}`}
              />
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby="oncall-title" className="mt-9">
        <SectionTitle
          action={
            <Link className={`${textLink} text-sm`} to={`${team.base}/oncall`}>
              Schedules <span aria-hidden="true">→</span>
            </Link>
          }
          id="oncall-title"
          title="Who's on call"
        />
        {groups === null ? <p className="py-3 text-ink-faint">Loading on-call groups…</p> : null}
        {groups?.length === 0 ? (
          <EmptyState title="Nobody is on call yet">
            {team.manage ? (
              <>
                <Link className="hark-link" to={`${team.base}/oncall?new=1`}>
                  Set up a rotation
                </Link>{" "}
                to decide who gets paged and what happens when they don't answer.
              </>
            ) : (
              "A team admin sets up the rotation that decides who gets paged."
            )}
          </EmptyState>
        ) : null}
        {groups && groups.length > 0 ? (
          <ul className={LIST_PANEL}>
            {groups.map((group) => (
              <GroupRow group={group} key={group.id} now={now} />
            ))}
          </ul>
        ) : null}
      </section>

      {resolved.length > 0 ? (
        <section aria-labelledby="resolved-title" className="mt-9">
          <SectionTitle id="resolved-title" title="Recently resolved" />
          <ul className={LIST_PANEL}>
            {resolved.map((page) => (
              <ResolvedRow
                key={page.id}
                now={now}
                page={page}
                to={`${team.base}/pages/${page.id}`}
              />
            ))}
          </ul>
        </section>
      ) : null}

      <ErrorText>{team.error}</ErrorText>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The three answers at the top
// ---------------------------------------------------------------------------

function Summary({ now }: { now: number }) {
  const team = useTeam();
  const { oncall } = useDashboard();
  const { groups, openPages, viewer } = team;
  const open = openPages?.length ?? 0;
  const triggered = openPages?.filter((page) => page.status === "triggered").length ?? 0;

  const onCallNow: OncallPersonDto[] = [];
  for (const group of groups ?? []) {
    const person = group.current?.person;
    if (person && !onCallNow.some((item) => item.userId === person.userId)) onCallNow.push(person);
  }
  const myGroups = (groups ?? []).filter((group) => group.current?.person.userId === viewer.id);
  const myNext = (oncall?.shifts ?? []).find(
    (shift) => shift.teamId === team.team.id && new Date(shift.startsAt).getTime() > now,
  );
  const myEnd = myGroups
    .map((group) => group.current?.endsAt)
    .filter((value): value is string => Boolean(value))
    .sort()[0];
  const inRotation = (groups ?? []).some((group) =>
    group.rotation.members.some((person) => person.userId === viewer.id),
  );

  const cell = "min-w-0 px-5 py-4 sm:py-5";
  const label = "text-[13px] text-ink-faint";
  const value = "mt-1 text-[22px] leading-7 font-medium tracking-[-0.01em] text-white";
  const note = "mt-0.5 text-sm text-ink-muted";

  return (
    <section
      aria-label="Right now"
      className="hark-glass grid divide-y divide-line rounded-3xl sm:grid-cols-3 sm:divide-x sm:divide-y-0"
    >
      <div className={cell}>
        <p className={label}>Open pages</p>
        <p className={`${value} tabular-nums`}>{openPages === null ? "…" : open}</p>
        <p className={`mt-0.5 text-sm ${triggered > 0 ? "text-danger" : "text-ink-muted"}`}>
          {openPages === null
            ? "Loading…"
            : triggered > 0
              ? `${triggered} not acknowledged yet`
              : open > 0
                ? "All acknowledged"
                : "All quiet"}
        </p>
      </div>

      <div className={cell}>
        <p className={label}>On call now</p>
        {groups === null ? (
          <p className={value}>…</p>
        ) : onCallNow.length === 0 ? (
          <>
            <p className={value}>Nobody</p>
            <p className={note}>
              {groups.length === 0 ? "No rotation yet" : "No shift covers this moment"}
            </p>
          </>
        ) : (
          <>
            <p className={`${value} flex flex-wrap items-center gap-x-2`}>
              <PersonStack people={onCallNow} />
              <span className="min-w-0">
                {nameList(
                  onCallNow.map((person) =>
                    person.userId === viewer.id
                      ? "You"
                      : (person.name.split(/\s+/)[0] ?? person.name),
                  ),
                  2,
                )}
              </span>
            </p>
            <p className={note}>
              {groups.length === 1 ? groups[0]?.name : `Across ${groups.length} groups`}
            </p>
          </>
        )}
      </div>

      <div className={cell}>
        <p className={label}>You</p>
        {groups === null ? (
          <p className={value}>…</p>
        ) : myGroups.length > 0 ? (
          <>
            <p className={`${value} flex items-center gap-2`}>
              <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-mint" />
              On call
            </p>
            <p className={note}>
              {nameList(
                myGroups.map((group) => group.name),
                2,
              )}
              {myEnd ? `, until ${formatDateTime(myEnd)}` : ""}
            </p>
          </>
        ) : (
          <>
            <p className={value}>Not on call</p>
            <p className={note}>
              {myNext
                ? `Next: ${myNext.groupName}, ${formatDateTime(myNext.startsAt)}`
                : inRotation
                  ? "No shift coming up"
                  : "You're not in a rotation"}
            </p>
          </>
        )}
        <Readiness />
      </div>
    </section>
  );
}

/** Whether Hark can reach the viewer's own iPhone. Other people's readiness needs an API. */
function Readiness() {
  const { oncall } = useDashboard();
  const settings = oncall?.settings;
  if (!settings) return null;
  if (settings.devices.length === 0) {
    return (
      <p className="mt-2 text-[13px] text-warn">
        No iPhone signed in, so pages can't reach you.{" "}
        <Link className="underline underline-offset-2" to="/dashboard/setup">
          Get the app
        </Link>
      </p>
    );
  }
  return (
    <p className="mt-2 text-[13px] text-ink-faint">
      {settings.devices[0]?.deviceName ?? "iPhone"} ready ·{" "}
      {settings.criticalAlerts === "authorized"
        ? "rings through silent mode"
        : "won't ring through silent mode"}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Who's on call, per group
// ---------------------------------------------------------------------------

function GroupRow({ group, now }: { group: OncallGroupDto; now: number }) {
  const team = useTeam();
  const current = group.current;
  const next = group.upcoming.find((shift) => shift.startsAt !== current?.startsAt);
  const to = `${team.base}/oncall/${group.id}`;
  return (
    <li className="py-4">
      <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
        <div className="min-w-0 sm:col-span-2 xl:col-span-1">
          <p className="flex items-center gap-2">
            <Link
              className="truncate font-medium text-white hover:underline hover:underline-offset-4"
              to={to}
            >
              {group.name}
            </Link>
            {group.openPageCount > 0 ? (
              <Badge tone="danger">{group.openPageCount} open</Badge>
            ) : null}
          </p>
          <p className="mt-0.5 text-[13px] text-ink-faint">
            {group.rotation.period === "daily" ? "Daily" : "Weekly"} rotation ·{" "}
            {group.rotation.members.length}{" "}
            {group.rotation.members.length === 1 ? "person" : "people"}
          </p>
        </div>
        <ShiftCell
          label="Now"
          person={current?.person ?? null}
          empty="Nobody"
          override={current?.override ?? false}
          viewerId={team.viewer.id}
          when={current ? `until ${formatDateTime(current.endsAt)}` : "the whole group is paged"}
        />
        <ShiftCell
          label="Next"
          person={next?.person ?? null}
          empty="Nobody scheduled"
          override={next?.override ?? false}
          viewerId={team.viewer.id}
          when={next ? `${formatDateTime(next.startsAt)} · ${relativeFuture(next.startsAt)}` : ""}
        />
      </div>
      <div className="mt-3">
        <LadderSummary group={group} groups={team.groups ?? []} members={team.members} now={now} />
      </div>
    </li>
  );
}

function ShiftCell({
  label,
  person,
  empty,
  when,
  override,
  viewerId,
}: {
  label: string;
  person: OncallPersonDto | null;
  empty: string;
  when: string;
  override: boolean;
  viewerId: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="w-9 shrink-0 text-[13px] text-ink-faint">{label}</span>
      {person ? <PersonAvatar person={person} /> : null}
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-[15px] leading-5 text-white">
          <span className="truncate">{person ? person.name : empty}</span>
          {person?.userId === viewerId ? <Badge tone="strong">You</Badge> : null}
          {override ? <Badge tone="outline">Override</Badge> : null}
        </p>
        {when ? <p className="truncate text-[13px] text-ink-faint tabular-nums">{when}</p> : null}
      </div>
    </div>
  );
}

function ResolvedRow({ page, to, now }: { page: OncallPageDto; to: string; now: number }) {
  return (
    <li className="relative flex items-center gap-x-3 py-3">
      <span className="hidden sm:block">
        <PageStatusBadge status={page.status} />
      </span>
      <p className="min-w-0 flex-1">
        <Link className="font-medium text-white after:absolute after:inset-0" to={to}>
          {page.title}
        </Link>
        <span className="block truncate text-[13px] text-ink-faint">
          {page.groupName} · {pageOwner(page)} · {pageTiming(page, now).toLowerCase()}
          <span className="sm:hidden"> · {relativeTime(page.resolvedAt ?? page.createdAt)}</span>
        </span>
      </p>
      <time
        className="hidden shrink-0 text-[13px] text-ink-faint tabular-nums sm:block"
        dateTime={page.resolvedAt ?? page.createdAt}
        title={fullTime(page.resolvedAt ?? page.createdAt)}
      >
        {relativeTime(page.resolvedAt ?? page.createdAt)}
      </time>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Setup: the five steps from a new team to its first page
// ---------------------------------------------------------------------------

interface TeamSetup {
  invited: boolean;
  /** Invites sent but not accepted yet (managers only; `null` when unknown). */
  pendingInvites: number | null;
  rotation: boolean;
  source: boolean;
  tested: boolean;
  complete: boolean;
}

/**
 * Works the steps out from what the team already has. "A source is connected"
 * is read from the pages themselves (one that didn't come from a team member),
 * until the API lists a team's sources.
 */
function useTeamSetup(team: TeamData): TeamSetup | null {
  const { groups, recentPages, members, manage } = team;
  const [pendingInvites, setPendingInvites] = useState<number | null>(null);
  const alone = team.team.memberCount <= 1;
  const teamId = team.team.id;

  useEffect(() => {
    if (!manage || !alone) return;
    let cancelled = false;
    api
      .listTeamInvites(teamId)
      .then(({ invites }) => {
        if (cancelled) return;
        const open = invites.filter(
          (invite) =>
            !invite.acceptedAt && !invite.revokedAt && new Date(invite.expiresAt) > new Date(),
        );
        setPendingInvites(open.length);
      })
      .catch(() => {
        if (!cancelled) setPendingInvites(null);
      });
    return () => {
      cancelled = true;
    };
  }, [manage, alone, teamId]);

  if (groups === null || recentPages === null) return null;
  const names = new Set(members.map((member) => member.name));
  const invited = !alone;
  const rotation = groups.length > 0;
  const source = recentPages.some((page) => !names.has(page.source));
  const tested = recentPages.length > 0;
  return {
    invited,
    pendingInvites,
    rotation,
    source,
    tested,
    complete: invited && rotation && source && tested,
  };
}

function SetupSteps({ setup }: { setup: TeamSetup }) {
  const team = useTeam();
  const test = useSendTestPage();
  const firstGroup = team.groups?.[0] ?? null;
  const waitingOnInvite = !setup.invited && (setup.pendingInvites ?? 0) > 0;
  const steps = [
    {
      key: "team",
      title: "Create a team",
      done: true,
      summary: `${team.team.name} exists.`,
      action: null,
    },
    {
      key: "invite",
      title: "Invite people",
      done: setup.invited,
      summary: waitingOnInvite
        ? `${setup.pendingInvites} ${setup.pendingInvites === 1 ? "invite is" : "invites are"} out. This ticks itself off when someone joins.`
        : "Send a join link to the people who share on-call with you.",
      action: team.manage ? (
        <Link
          className={waitingOnInvite ? secondaryButton : primaryButtonSmall}
          to={`${team.base}/people?invite=1`}
        >
          {waitingOnInvite ? "Invite someone else" : "Invite people"}
        </Link>
      ) : null,
    },
    {
      key: "rotation",
      title: "Set the rotation",
      done: setup.rotation,
      summary: "Choose who takes turns being on call and who is paged if they don't answer.",
      action: team.manage ? (
        <Link className={primaryButtonSmall} to={`${team.base}/oncall?new=1`}>
          Set the rotation
        </Link>
      ) : null,
    },
    {
      key: "source",
      title: "Connect a source",
      done: setup.source,
      summary: "Point a monitoring tool, a script or an agent at the group so real alerts page it.",
      action: (
        <Link className={primaryButtonSmall} to={`${team.base}/sources`}>
          Connect a source
        </Link>
      ),
    },
    {
      key: "test",
      title: "Send a test page",
      done: setup.tested,
      summary: firstGroup
        ? `Page whoever is on call in ${firstGroup.name} and acknowledge it from the iPhone.`
        : "Once there's a rotation, page whoever is on call to prove it rings.",
      action: firstGroup ? (
        <button
          className={primaryButtonSmall}
          disabled={test.busy}
          onClick={() => void test.send(firstGroup)}
          type="button"
        >
          {test.busy ? "Sending…" : "Send a test page"}
        </button>
      ) : null,
    },
  ];
  const done = steps.filter((step) => step.done).length;
  // Without a rotation nothing later can be done, so that step leads even before anyone joins.
  const currentKey = steps.find((step) => !step.done)?.key;

  return (
    <section aria-labelledby="team-setup-title" className="hark-glass mt-5 rounded-3xl p-4 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-[20px] leading-7 font-medium text-white" id="team-setup-title">
          Finish setting up on-call
        </h2>
        <p className="text-sm text-ink-muted tabular-nums">
          {done} of {steps.length} done
        </p>
      </div>
      {team.manage ? null : (
        <p className="mt-1 text-sm text-ink-muted">A team owner or admin does the steps below.</p>
      )}
      <ol className="mt-4 space-y-1">
        {steps.map((step, index) => {
          const current = step.key === currentKey;
          return (
            <li
              className={`flex gap-3 rounded-2xl px-3 py-3 ${current ? "bg-white/[0.06]" : ""}`}
              key={step.key}
            >
              <span
                aria-hidden="true"
                className={`grid size-7 shrink-0 place-items-center rounded-full text-[13px] font-medium tabular-nums ${
                  step.done
                    ? "bg-mint text-green"
                    : current
                      ? "bg-white text-green"
                      : "text-ink-muted ring-1 ring-line-strong ring-inset"
                }`}
              >
                {step.done ? <CheckIcon /> : index + 1}
              </span>
              <div className="min-w-0 flex-1 sm:flex sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <h3
                    className={`leading-7 font-medium ${step.done ? "text-ink-muted" : "text-white"}`}
                  >
                    {step.title}
                    <span className="sr-only">{step.done ? " (done)" : ""}</span>
                  </h3>
                  {step.done ? null : (
                    <p className="text-sm text-pretty text-ink-muted">{step.summary}</p>
                  )}
                </div>
                {!step.done && current && step.action ? (
                  <div className="mt-3 shrink-0 sm:mt-0">{step.action}</div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {test.status ? (
        <p className="mt-3 rounded-2xl bg-white/12 px-4 py-2.5 text-sm text-white" role="status">
          {test.status}
        </p>
      ) : null}
      <ErrorText>{test.error}</ErrorText>
      {test.dialog}
    </section>
  );
}
