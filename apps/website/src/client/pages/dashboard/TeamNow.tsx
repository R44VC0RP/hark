import type {
  OncallGroupDto,
  OncallPageDto,
  OncallPersonDto,
  TeamInviteDto,
} from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  formatDateTime,
  LIST_PANEL,
  nameList,
  relativeFuture,
  relativeTime,
  SectionTitle,
  useNow,
} from "../../components/DashboardKit";
import { LadderSummary } from "../../components/dashboard/EscalationLadder";
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import {
  fullTime,
  PAGE_STATUS,
  PageStatusBadge,
  pageNext,
  pageOwner,
  pageTiming,
} from "../../components/dashboard/pages";
import { api } from "../../lib/api";
import { useDashboard } from "../../lib/dashboard";
import { errorMessage, shortRelativeTime } from "../../lib/format";
import { type PageAction, useTeam } from "../../lib/teams";
import {
  Avatar,
  AvatarStack,
  Badge,
  Button,
  buttonStyles,
  EmptyState,
  FormError,
  PageHeader,
  StatusDot,
  Table,
  TableCell,
  type TableColumn,
  TableRow,
  TableSkeleton,
} from "../../ui";
import { OncallSetup, type OncallSetupData, oncallSetupState, openInvites } from "./setup/Oncall";

const OPEN_COLUMNS: TableColumn[] = [
  { key: "page", header: "Page" },
  { key: "status", header: "Status", width: 132, wide: true },
  { key: "who", header: "Who", width: 196, wide: true },
  { key: "sent", header: "Sent", width: 84, wide: true, align: "end" },
  { key: "action", header: "Action", align: "end", quiet: true },
];

const OPEN_TABLE_CLASS =
  "lg:max-xl:[&_table]:min-w-[632px] [&_col:last-child]:w-[124px] sm:[&_col:last-child]:w-[216px] max-xl:[&_col:nth-child(3)]:hidden max-xl:[&_th:nth-child(3)]:hidden max-xl:[&_td:nth-child(3)]:hidden";

/**
 * `/dashboard/teams/:teamId`: the team's home. Answers, top to bottom: is
 * anything open and who has it, am I on call, who is on call now and next in
 * each group. A new team sees its setup steps first.
 */
export function TeamNow() {
  const team = useTeam();
  const navigate = useNavigate();
  const now = useNow();
  const { groups, openPages, recentPages } = team;
  const resolved = (recentPages ?? [])
    .filter((page) => page.status === "resolved")
    .sort(
      (a, b) => Date.parse(b.resolvedAt ?? b.createdAt) - Date.parse(a.resolvedAt ?? a.createdAt),
    )
    .slice(0, 3);
  const [busy, setBusy] = useState<Record<string, PageAction>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  const act = async (page: OncallPageDto, action: PageAction) => {
    setBusy((current) => ({ ...current, [page.id]: action }));
    setActionError(null);
    try {
      await team.actOnPage(page.id, action);
    } catch (err) {
      setActionError(errorMessage(err, `Could not ${action} “${page.title}”`));
    } finally {
      setBusy((current) => {
        if (!(page.id in current)) return current;
        const { [page.id]: _done, ...rest } = current;
        return rest;
      });
    }
  };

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

      <section aria-labelledby="open-pages-title" className="mt-8">
        <SectionTitle
          action={
            <Link className="link text-small" to={`${team.base}/pages`}>
              All pages <span aria-hidden="true">→</span>
            </Link>
          }
          id="open-pages-title"
          title="Open pages"
        />
        {openPages === null ? (
          team.error ? (
            <p className="py-3 text-small text-fg-muted">
              Open pages couldn't be loaded.{" "}
              <button className="link" onClick={() => void team.refreshPages()} type="button">
                Try again
              </button>
            </p>
          ) : (
            <Table className={OPEN_TABLE_CLASS} columns={OPEN_COLUMNS} label="Open pages" rows={2}>
              <TableSkeleton columns={OPEN_COLUMNS} rows={2} />
            </Table>
          )
        ) : openPages.length === 0 ? (
          <div className="flex items-center gap-3 rounded-card border border-edge bg-band/40 px-4 py-3.5 sm:px-5">
            <StatusDot className="size-2" tone="ok" />
            <div className="min-w-0">
              <p className="text-body font-medium text-fg">All quiet</p>
              <p className="text-small text-fg-muted">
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
        ) : (
          <Table
            className={OPEN_TABLE_CLASS}
            columns={OPEN_COLUMNS}
            label="Open pages"
            rows={openPages.length}
          >
            {openPages.map((page) => (
              <OpenPageRow
                busyAction={busy[page.id] ?? null}
                key={page.id}
                onAct={(action) => void act(page, action)}
                onOpen={() => navigate(`${team.base}/pages/${page.id}`)}
                page={page}
                to={`${team.base}/pages/${page.id}`}
              />
            ))}
          </Table>
        )}
        <FormError className="mt-3" message={actionError} />
      </section>

      <section aria-labelledby="oncall-title" className="mt-8">
        <SectionTitle
          action={
            <Link className="link text-small" to={`${team.base}/oncall`}>
              Schedules <span aria-hidden="true">→</span>
            </Link>
          }
          id="oncall-title"
          title="Who's on call"
        />
        {groups === null ? (
          team.error ? (
            <p className="py-3 text-small text-fg-muted">
              On-call groups couldn't be loaded.{" "}
              <button className="link" onClick={() => void team.refreshGroups()} type="button">
                Try again
              </button>
            </p>
          ) : (
            <p className="py-3 text-small text-fg-muted">Loading on-call groups…</p>
          )
        ) : null}
        {groups?.length === 0 ? (
          <EmptyState
            description={
              team.manage ? (
                <>
                  <Link className="link" to={`${team.base}/oncall?new=1`}>
                    Set up a rotation
                  </Link>{" "}
                  to decide who gets paged and what happens when they don't answer.
                </>
              ) : (
                "A team admin sets up the rotation that decides who gets paged."
              )
            }
            title="Nobody is on call yet"
          />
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
        <section aria-labelledby="resolved-title" className="mt-8">
          <SectionTitle id="resolved-title" title="Recently resolved" />
          <ul className="divide-y divide-edge overflow-hidden rounded-card border border-edge bg-band/40">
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

      <FormError className="mt-4" message={team.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Open page row inside Now's table
// ---------------------------------------------------------------------------

function OpenPageRow({
  page,
  to,
  busyAction,
  onOpen,
  onAct,
}: {
  page: OncallPageDto;
  to: string;
  busyAction: PageAction | null;
  onOpen: () => void;
  onAct: (action: PageAction) => void;
}) {
  const state = PAGE_STATUS[page.status];
  const triggered = page.status === "triggered";
  const next = pageNext(page);
  const people: OncallPersonDto[] =
    page.status === "acknowledged"
      ? page.acknowledgedBy
        ? [page.acknowledgedBy]
        : []
      : page.notified;

  return (
    <TableRow onOpen={onOpen}>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2">
          <Link className="min-w-0 truncate font-medium text-fg" to={to}>
            {page.title}
          </Link>
          {page.urgency === "low" ? (
            <Badge className="hidden sm:inline-flex" dot={false}>
              Low
            </Badge>
          ) : null}
          {page.repeatCount > 0 ? (
            <span
              className="shrink-0 text-small text-fg-muted tabular-nums"
              title={`Sent ${page.repeatCount + 1} times and merged into this page`}
            >
              ×{page.repeatCount + 1}
            </span>
          ) : null}
        </div>
        <p className="flex min-w-0 items-center gap-1.5 text-small text-fg-muted">
          <span className="flex shrink-0 items-center gap-1.5 lg:hidden">
            <StatusDot tone={state.tone} />
            {state.label} ·
          </span>
          <span className="truncate">
            {page.groupName} · from {page.source}
            {next ? ` · ${next}` : ""}
          </span>
        </p>
      </TableCell>
      <TableCell wide>
        <Badge tone={state.tone}>{state.label}</Badge>
      </TableCell>
      <TableCell className="text-fg-muted" wide>
        <span className="flex min-w-0 items-center gap-2">
          <AvatarStack max={2} people={people} size="xs" />
          <span className="truncate">{pageOwner(page)}</span>
        </span>
      </TableCell>
      <TableCell align="end" className="text-fg-muted" wide>
        <time
          className="whitespace-nowrap tabular-nums"
          dateTime={page.createdAt}
          title={fullTime(page.createdAt)}
        >
          {shortRelativeTime(page.createdAt)}
        </time>
      </TableCell>
      <TableCell align="end">
        <div className="inline-flex items-center justify-end gap-1.5">
          {triggered ? (
            <Button
              disabled={busyAction !== null}
              loading={busyAction === "acknowledge"}
              onClick={() => onAct("acknowledge")}
              size="sm"
              variant="primary"
            >
              Acknowledge
            </Button>
          ) : null}
          <span className={triggered ? "hidden sm:inline-flex" : "inline-flex"}>
            <Button
              disabled={busyAction !== null}
              loading={busyAction === "resolve"}
              onClick={() => onAct("resolve")}
              size="sm"
              variant="secondary"
            >
              Resolve
            </Button>
          </span>
        </div>
      </TableCell>
    </TableRow>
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
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1);
  const inRotation = (groups ?? []).some((group) =>
    group.rotation.members.some((person) => person.userId === viewer.id),
  );

  const cell = "min-w-0 px-4 py-3.5 sm:px-5 sm:py-4";
  const label = "text-small text-fg-muted";
  const value = "mt-1 text-title font-medium tracking-[-0.01em] text-fg";
  const note = "mt-0.5 truncate text-small text-fg-muted";

  return (
    <section
      aria-label="Right now"
      className="grid divide-y divide-edge rounded-card border border-edge bg-band sm:grid-cols-3 sm:divide-x sm:divide-y-0"
    >
      <div className={cell}>
        <p className={label}>Open pages</p>
        <p className={`${value} tabular-nums`}>
          {openPages === null ? (team.error ? "—" : "…") : open}
        </p>
        <p
          className={`mt-0.5 flex items-center gap-1.5 text-small ${
            triggered > 0 ? "text-critical-fg" : "text-fg-muted"
          }`}
        >
          {triggered > 0 ? <StatusDot tone="critical" /> : null}
          {openPages === null
            ? team.error
              ? "Unavailable"
              : "Loading…"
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
          <p className={value}>{team.error ? "—" : "…"}</p>
        ) : onCallNow.length === 0 ? (
          <>
            <p className={value}>Nobody</p>
            <p className={note}>
              {groups.length === 0 ? "No rotation yet" : "No shift covers this moment"}
            </p>
          </>
        ) : (
          <>
            <div className={`${value} flex min-w-0 items-center gap-2`}>
              <AvatarStack max={3} people={onCallNow} size="sm" />
              <span className="min-w-0 truncate">
                {nameList(
                  onCallNow.map((person) =>
                    person.userId === viewer.id
                      ? "You"
                      : (person.name.split(/\s+/)[0] ?? person.name),
                  ),
                  2,
                )}
              </span>
            </div>
            <p className={note}>
              {groups.length === 1 ? groups[0]?.name : `Across ${groups.length} groups`}
            </p>
          </>
        )}
      </div>

      <div className={cell}>
        <p className={label}>You</p>
        {groups === null ? (
          <p className={value}>{team.error ? "—" : "…"}</p>
        ) : myGroups.length > 0 ? (
          <>
            <p className={`${value} flex items-center gap-2`}>
              <StatusDot className="size-2" tone="ok" />
              On call
            </p>
            <p className={`${note} tabular-nums`}>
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
            <p className={`${note} tabular-nums`}>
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
      <p className="mt-1.5 text-micro text-warning">No iPhone signed in: you can't be paged.</p>
    );
  }
  const device =
    settings.devices.find((item) => item.criticalAlerts === "authorized") ?? settings.devices[0];
  return (
    <p className="mt-1.5 truncate text-micro text-fg-muted">
      {device?.deviceName ?? "iPhone"} ready ·{" "}
      {device?.criticalAlerts === "authorized"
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
          <p className="flex min-w-0 items-center gap-2">
            <Link
              className="truncate text-table font-medium text-fg t-quick hover:underline hover:underline-offset-4"
              to={to}
            >
              {group.name}
            </Link>
            {group.openPageCount > 0 ? (
              <Badge tone="critical">{group.openPageCount} open</Badge>
            ) : null}
          </p>
          <p className="mt-0.5 text-small text-fg-muted tabular-nums">
            {group.rotation.period === "daily" ? "Daily" : "Weekly"} rotation ·{" "}
            {group.rotation.members.length}{" "}
            {group.rotation.members.length === 1 ? "person" : "people"}
          </p>
        </div>
        <ShiftCell
          empty="Nobody"
          label="Now"
          override={current?.override ?? false}
          person={current?.person ?? null}
          viewerId={team.viewer.id}
          when={current ? `until ${formatDateTime(current.endsAt)}` : "the whole group is paged"}
        />
        <ShiftCell
          empty="Nobody scheduled"
          label="Next"
          override={next?.override ?? false}
          person={next?.person ?? null}
          viewerId={team.viewer.id}
          when={
            next
              ? (() => {
                  const formatted = formatDateTime(next.startsAt);
                  const relative = relativeFuture(next.startsAt);
                  return relative === formatted ? formatted : `${formatted} · ${relative}`;
                })()
              : ""
          }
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
      <span className="w-9 shrink-0 text-small text-fg-muted">{label}</span>
      {person ? <Avatar image={person.image} name={person.name} size="sm" /> : null}
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-table text-fg">
          <span className="truncate">{person ? person.name : empty}</span>
          {person?.userId === viewerId ? <Badge tone="info">You</Badge> : null}
          {override ? <Badge dot={false}>Override</Badge> : null}
        </p>
        {when ? <p className="truncate text-small text-fg-muted tabular-nums">{when}</p> : null}
      </div>
    </div>
  );
}

function ResolvedRow({ page, to, now }: { page: OncallPageDto; to: string; now: number }) {
  return (
    <li className="relative flex items-center gap-x-3 px-4 py-3 t-quick hover:bg-hover sm:px-5">
      <span className="hidden shrink-0 sm:block">
        <PageStatusBadge status={page.status} />
      </span>
      <p className="min-w-0 flex-1">
        <Link
          className="block truncate text-table font-medium text-fg after:absolute after:inset-0"
          to={to}
        >
          {page.title}
        </Link>
        <span className="block truncate text-small text-fg-muted tabular-nums">
          {page.groupName} · {pageOwner(page)} · {pageTiming(page, now).toLowerCase()}
          <span className="sm:hidden"> · {relativeTime(page.resolvedAt ?? page.createdAt)}</span>
        </span>
      </p>
      <time
        className="hidden shrink-0 text-small text-fg-muted tabular-nums sm:block"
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
    <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-y border-edge py-3">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-table font-medium text-fg">
          Nothing pages {team.team.name} by itself yet
        </p>
        <p className="text-small text-pretty text-fg-muted">
          Connect a source and your monitoring tool pages whoever is on call. It takes one address.
        </p>
      </div>
      <Link
        className={buttonStyles({ variant: "secondary", size: "sm" })}
        to={`${team.base}/sources?new=1`}
      >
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
        <h2 className="text-[15px] leading-5 font-medium text-fg" id="team-setup-title">
          Finish setting up on-call
        </h2>
        <p className="text-small text-fg-muted tabular-nums">
          {done} of 4 done ·{" "}
          <Link className="link" to={`/dashboard/setup/oncall?team=${encodeURIComponent(teamId)}`}>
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
