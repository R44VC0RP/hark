import type { OncallGroupDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { SectionTitle, useNarrowScreen, useNow } from "../../components/DashboardKit";
import { LadderSummary } from "../../components/dashboard/EscalationLadder";
import {
  personTones,
  rangeLabel,
  ScheduleTimeline,
  TimelineLegend,
} from "../../components/dashboard/ScheduleTimeline";
import { ShiftCell } from "../../components/dashboard/ShiftCell";
import { addLocalDays, shiftsBetween, startOfLocalDay } from "../../components/dashboard/schedule";
import { GroupModal, rotationSummary, usePageOnCall } from "../../components/team/Oncall";
import { useTeam } from "../../lib/teams";
import {
  Badge,
  Button,
  buttonStyles,
  EmptyState,
  FormError,
  PageHeader,
  StatusDot,
} from "../../ui";

const PANEL = "rounded-card border border-edge bg-band/40 p-4 sm:p-5";

/**
 * `/dashboard/teams/:teamId/oncall`: every group on one timeline, then each
 * group with who is on call and its escalation in one line. `?new=1` opens
 * the new-group dialog (the setup steps link here).
 */
export function TeamOncall() {
  const team = useTeam();
  const now = useNow();
  const navigate = useNavigate();
  const narrow = useNarrowScreen();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const { groups, members, viewer } = team;
  const wantsNew = params.get("new") === "1";

  useEffect(() => {
    if (!wantsNew) return;
    if (team.manage) setCreating(true);
    setParams({}, { replace: true });
  }, [wantsNew, team.manage, setParams]);

  const days = narrow ? 7 : 14;
  const from = startOfLocalDay(now);
  const to = addLocalDays(from, days);
  const tones = personTones(members.map((member) => member.userId));
  const hasOverrides = (groups ?? []).some((group) => (group.overrides?.length ?? 0) > 0);

  return (
    <div>
      <PageHeader
        actions={
          team.manage && (groups?.length ?? 0) > 0 ? (
            <Button onClick={() => setCreating(true)} variant="primary">
              New group
            </Button>
          ) : null
        }
        description="Who is on call, and who gets paged when they don't answer."
        title="On call"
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
          action={
            team.manage ? (
              <div className="flex flex-col items-center gap-3">
                <Button onClick={() => setCreating(true)} variant="primary">
                  Set up a rotation
                </Button>
                {members.length === 1 ? (
                  <p className="text-small text-fg-muted">
                    It's only you for now.{" "}
                    <Link className="link" to={`${team.base}/people?invite=1`}>
                      Invite people
                    </Link>{" "}
                    first, or start alone and add them later.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-small text-fg-muted">A team owner or admin sets this up.</p>
            )
          }
          description="A group is the people who take turns being on call. Pages go to whoever's turn it is, then to the next person if they don't answer."
          title="Nobody is on call yet"
        />
      ) : null}

      {groups && groups.length > 0 ? (
        <>
          <section aria-labelledby="schedule-title" className={PANEL}>
            <SectionTitle
              hint={rangeLabel(from, days)}
              id="schedule-title"
              title={`The next ${days} days`}
            />
            <div className="mt-4">
              <ScheduleTimeline
                days={days}
                from={from}
                now={now}
                rows={groups.map((group) => ({
                  id: group.id,
                  name: group.name,
                  label: (
                    <Link
                      className="t-quick hover:underline hover:underline-offset-4"
                      to={`${team.base}/oncall/${group.id}`}
                    >
                      {group.name}
                    </Link>
                  ),
                  hint: group.rotation.period === "daily" ? "Changes daily" : "Changes weekly",
                  segments: shiftsBetween(group, from, to),
                  empty: "Nobody scheduled",
                }))}
                tones={tones}
                viewerId={viewer.id}
              />
            </div>
            <TimelineLegend overrides={hasOverrides} />
          </section>

          <section aria-labelledby="groups-title" className="mt-8">
            <SectionTitle id="groups-title" title="Groups" />
            <ul className="grid gap-4 xl:grid-cols-2">
              {groups.map((group) => (
                <GroupCard group={group} key={group.id} now={now} />
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <FormError className="mt-3" message={team.error} />

      <p className="mt-7 text-small text-fg-muted">
        How pages reach you (ringing, Critical Alerts) is under{" "}
        <Link className="link" to={`${team.base}/people`}>
          People
        </Link>
        .
      </p>

      {creating ? (
        <GroupModal
          group={null}
          groups={groups ?? []}
          members={members}
          onClose={() => setCreating(false)}
          onSaved={(group) => {
            setCreating(false);
            team.putGroup(group);
            void team.refreshTeam();
            navigate(`${team.base}/oncall/${group.id}`);
          }}
          teamId={team.team.id}
        />
      ) : null}
    </div>
  );
}

function GroupCard({ group, now }: { group: OncallGroupDto; now: number }) {
  const team = useTeam();
  const test = usePageOnCall({
    viewerName: team.viewer.name,
    onSent: () => Promise.all([team.refreshPages(), team.refreshGroups()]),
  });
  const current = group.current;
  const next = group.upcoming.find((shift) => shift.startsAt !== current?.startsAt);
  const to = `${team.base}/oncall/${group.id}`;
  return (
    <li className={`flex flex-col ${PANEL}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[16px] leading-6 font-medium text-fg">
            <Link className="truncate t-quick hover:underline hover:underline-offset-4" to={to}>
              {group.name}
            </Link>
            {group.openPageCount > 0 ? (
              <Badge tone="critical">{group.openPageCount} open</Badge>
            ) : null}
          </h3>
          <p className="mt-0.5 text-small text-fg-muted">{rotationSummary(group)}</p>
        </div>
      </div>

      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        <ShiftCell
          className="sunk rounded-control bg-pit p-3.5"
          kind="now"
          shift={current}
          viewerId={team.viewer.id}
        />
        <ShiftCell
          className="sunk rounded-control bg-pit p-3.5"
          kind="next"
          shift={next ?? null}
          viewerId={team.viewer.id}
        />
      </dl>

      <div className="mt-4">
        <p className="mb-2 text-small text-fg-muted">If nobody acknowledges</p>
        <LadderSummary group={group} groups={team.groups ?? []} members={team.members} now={now} />
      </div>

      <div className="mt-auto flex flex-wrap gap-2 pt-5">
        <Link className={buttonStyles({ variant: "secondary" })} to={to}>
          Schedule and steps
        </Link>
        <Button loading={test.busy} onClick={() => void test.send(group)} variant="ghost">
          Page whoever is on call
        </Button>
      </div>
      {test.status ? (
        <p className="mt-3 flex items-center gap-2 text-small text-fg" role="status">
          <StatusDot tone="ok" />
          <span>{test.status}</span>
        </p>
      ) : null}
      <FormError className="mt-3" message={test.error} />
      {test.dialog}
    </li>
  );
}
