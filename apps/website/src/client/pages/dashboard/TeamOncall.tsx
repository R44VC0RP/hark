import type { OncallGroupDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  Badge,
  ErrorText,
  PageHeader,
  SectionTitle,
  useNarrowScreen,
  useNow,
} from "../../components/DashboardKit";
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
import { primaryButtonSmall, rowButton, secondaryButton } from "../../components/ui";
import { useTeam } from "../../lib/teams";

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
            <button className={primaryButtonSmall} onClick={() => setCreating(true)} type="button">
              New group
            </button>
          ) : null
        }
        description="Who is on call, and who gets paged when they don't answer."
        title="On call"
      />

      {groups === null ? <p className="py-3 text-ink-faint">Loading on-call groups…</p> : null}

      {groups?.length === 0 ? (
        <div className="rounded-3xl border border-line bg-white/[0.03] px-6 py-9">
          <div className="mx-auto max-w-md text-center">
            <p className="text-[19px] font-medium text-white">Nobody is on call yet</p>
            <p className="mt-2 text-pretty text-ink-muted">
              A group is the people who take turns being on call. Pages go to whoever's turn it is,
              then to the next person if they don't answer.
            </p>
            {team.manage ? (
              <button
                className={`${primaryButtonSmall} mt-5`}
                onClick={() => setCreating(true)}
                type="button"
              >
                Set up a rotation
              </button>
            ) : (
              <p className="mt-4 text-sm text-ink-faint">A team owner or admin sets this up.</p>
            )}
            {team.manage && members.length === 1 ? (
              <p className="mt-4 text-sm text-ink-faint">
                It's only you for now.{" "}
                <Link className="hark-link" to={`${team.base}/people?invite=1`}>
                  Invite people
                </Link>{" "}
                first, or start alone and add them later.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {groups && groups.length > 0 ? (
        <>
          <section aria-labelledby="schedule-title" className="hark-glass rounded-3xl p-4 sm:p-5">
            <SectionTitle
              hint={rangeLabel(from, days)}
              id="schedule-title"
              title={`The next ${days} days`}
            />
            <div className="mt-6">
              <ScheduleTimeline
                days={days}
                from={from}
                now={now}
                rows={groups.map((group) => ({
                  id: group.id,
                  name: group.name,
                  label: (
                    <Link
                      className="hover:underline hover:underline-offset-4"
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

          <section aria-labelledby="groups-title" className="mt-9">
            <SectionTitle id="groups-title" title="Groups" />
            <ul className="grid gap-4 xl:grid-cols-2">
              {groups.map((group) => (
                <GroupCard group={group} key={group.id} now={now} />
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <ErrorText>{team.error}</ErrorText>

      <p className="mt-7 text-sm text-ink-faint">
        How pages reach you (ringing, Critical Alerts) is under{" "}
        <Link className="hark-link" to={`${team.base}/people`}>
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
    <li className="hark-glass flex flex-col rounded-3xl p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[17px] font-medium text-white">
            <Link className="truncate hover:underline hover:underline-offset-4" to={to}>
              {group.name}
            </Link>
            {group.openPageCount > 0 ? (
              <Badge tone="danger">{group.openPageCount} open</Badge>
            ) : null}
          </h3>
          <p className="mt-0.5 text-[13px] text-ink-faint">{rotationSummary(group)}</p>
        </div>
      </div>

      <dl className="mt-4 grid gap-3 sm:grid-cols-2">
        <ShiftCell
          className="rounded-2xl bg-panel p-3.5"
          kind="now"
          shift={current}
          viewerId={team.viewer.id}
        />
        <ShiftCell
          className="rounded-2xl bg-panel p-3.5"
          kind="next"
          shift={next ?? null}
          viewerId={team.viewer.id}
        />
      </dl>

      <div className="mt-4">
        <p className="mb-2 text-[13px] text-ink-faint">If nobody acknowledges</p>
        <LadderSummary group={group} groups={team.groups ?? []} members={team.members} now={now} />
      </div>

      <div className="mt-auto flex flex-wrap gap-2 pt-5">
        <Link className={secondaryButton} to={to}>
          Schedule and steps
        </Link>
        <button
          className={`${rowButton} h-9 px-4 text-sm`}
          disabled={test.busy}
          onClick={() => void test.send(group)}
          type="button"
        >
          {test.busy ? "Sending…" : "Page whoever is on call"}
        </button>
      </div>
      {test.status ? (
        <p className="mt-3 rounded-2xl bg-white/12 px-4 py-2.5 text-sm text-white" role="status">
          {test.status}
        </p>
      ) : null}
      <ErrorText>{test.error}</ErrorText>
      {test.dialog}
    </li>
  );
}
