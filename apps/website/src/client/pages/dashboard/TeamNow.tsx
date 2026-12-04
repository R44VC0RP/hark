import type {
  OncallGroupDto,
  OncallPageDto,
  OncallPersonDto,
  TeamInviteDto,
} from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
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
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import { CheckIcon } from "../../components/dashboard/icons";
import {
  fullTime,
  OpenPageCard,
  PageStatusBadge,
  pageOwner,
  pageTiming,
} from "../../components/dashboard/pages";
import { primaryButtonSmall, textLink } from "../../components/ui";
import { api } from "../../lib/api";
import { useDashboard } from "../../lib/dashboard";
import { useTeam } from "../../lib/teams";
import { OncallSetup, type OncallSetupData, oncallSetupState, openInvites } from "./setup/Oncall";

/**
 * `/dashboard/teams/:teamId`: the team's home. Answers, top to bottom: is
 * anything open and who has it, am I on call, who is on call now and next in
 * each group. A new team sees its setup steps first.
 */
export function TeamNow() {
  const team = useTeam();
  const now = useNow();
  const { groups, openPages, recentPages } = team;
  const resolved = (recentPages ?? []).filter((page) => page.status === "resolved").slice(0, 3);

  return (
    <div>
      <PageHeader title="Now" />

      <div className="mb-5 empty:hidden">
        <PhoneStrip
          quietWhenReady
          reason="No iPhone is signed in to your account, so a page has nowhere to ring."
          title="You can't be paged yet"
        />
      </div>

      <Summary now={now} />

      <NowSetup />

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
    return <p className="mt-2 text-[13px] text-warn">No iPhone signed in: you can't be paged.</p>;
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
// Setup: the recipe's four steps, on the team's own home until they are done
// ---------------------------------------------------------------------------

/**
 * A team that is on call but has no source: nothing pages it unless a person
 * does. Shown to owners and admins until the first source exists.
 */
function SourceNudge() {
  const team = useTeam();
  const teamId = team.team.id;
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.listTeamServices(teamId).then(
      (response) => {
        if (!cancelled) setCount(response.services.length);
      },
      () => {
        // Without the answer, say nothing rather than nag wrongly.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [teamId]);
  if (!team.manage || count !== 0) return null;
  return (
    <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-3xl border border-line bg-white/[0.03] px-5 py-4">
      <div className="min-w-0 flex-1 basis-64">
        <p className="font-medium text-white">Nothing pages {team.team.name} by itself yet</p>
        <p className="text-sm text-pretty text-ink-muted">
          Connect a source and your monitoring tool pages whoever is on call. It takes one address.
        </p>
      </div>
      <Link className={primaryButtonSmall} to={`${team.base}/sources?new=1`}>
        Connect a source
      </Link>
    </div>
  );
}

function NowSetup() {
  const team = useTeam();
  const teamId = team.team.id;
  const [invites, setInvites] = useState<TeamInviteDto[] | null>(null);
  const { manage } = team;

  const reloadInvites = useCallback(async () => {
    if (!manage) {
      setInvites([]);
      return;
    }
    try {
      setInvites(openInvites((await api.listTeamInvites(teamId)).invites));
    } catch {
      setInvites((current) => current ?? []);
    }
  }, [manage, teamId]);

  useEffect(() => {
    void reloadInvites();
  }, [reloadInvites]);

  const data: OncallSetupData = {
    members: team.members,
    groups: team.groups,
    pages: team.recentPages,
    invites,
    reloadMembers: team.refreshTeam,
    reloadGroups: team.refreshGroups,
    reloadPages: team.refreshPages,
    reloadInvites,
  };
  const state = oncallSetupState(team.team, data, team.viewer.id);
  if (state.loading) return null;
  // Set up: the next thing is something to page the team, if nothing does yet.
  if (state.complete) return <SourceNudge />;
  const done = [true, state.invited || state.solo, state.rotation, state.rung].filter(
    Boolean,
  ).length;

  return (
    <section aria-labelledby="team-setup-title" className="mt-7">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-[17px] leading-6 font-medium text-white" id="team-setup-title">
          Finish setting up on-call
        </h2>
        <p className="text-sm text-ink-muted tabular-nums">
          {done} of 4 done ·{" "}
          <Link
            className="underline underline-offset-4 hover:text-white"
            to={`/dashboard/setup/oncall?team=${encodeURIComponent(teamId)}`}
          >
            or ask your agent
          </Link>
        </p>
      </div>
      <OncallSetup
        data={data}
        embedded
        onChanged={() => {
          void team.refreshTeam();
          void team.refreshGroups();
          void team.refreshPages();
        }}
        team={team.team}
      />
    </section>
  );
}
