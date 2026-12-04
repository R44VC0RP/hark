import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useConfirm } from "../../components/ConfirmDialog";
import {
  Badge,
  ErrorText,
  errorMessage,
  InlineCode,
  PageHeader,
  SectionTitle,
  useNarrowScreen,
  useNow,
} from "../../components/DashboardKit";
import { EscalationLadder } from "../../components/dashboard/EscalationLadder";
import {
  personTones,
  rangeLabel,
  ScheduleTimeline,
  TimelineLegend,
} from "../../components/dashboard/ScheduleTimeline";
import { ShiftCell } from "../../components/dashboard/ShiftCell";
import {
  addLocalDays,
  overridesBetween,
  shiftsBetween,
  startOfLocalDay,
} from "../../components/dashboard/schedule";
import {
  GroupModal,
  Overrides,
  rotationSummary,
  UpcomingShifts,
  usePageOnCall,
} from "../../components/team/Oncall";
import {
  primaryButtonSmall,
  rowButton,
  rowDangerButton,
  secondaryButton,
} from "../../components/ui";
import { api } from "../../lib/api";
import { useTeam } from "../../lib/teams";

const PANEL = "hark-glass rounded-3xl p-4 sm:p-5";

/**
 * `/dashboard/teams/:teamId/oncall/:groupId`: one group. Its schedule as a
 * timeline (who is on call, the plain rotation underneath, and overrides),
 * its escalation as a ladder, overrides, and the edit and delete flows.
 */
export function TeamOncallGroup() {
  const team = useTeam();
  const { groupId = "" } = useParams();
  const navigate = useNavigate();
  const now = useNow();
  const narrow = useNarrowScreen();
  const test = usePageOnCall({
    viewerName: team.viewer.name,
    onSent: () => Promise.all([team.refreshPages(), team.refreshGroups()]),
  });
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [weeks, setWeeks] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const back = { to: `${team.base}/oncall`, label: "On call" };
  const group = team.groups?.find((item) => item.id === groupId) ?? null;

  if (team.groups === null) {
    return (
      <p className="text-ink-faint" role="status">
        Loading group…
      </p>
    );
  }
  if (!group) {
    return (
      <PageHeader
        back={back}
        description="It may have been deleted. Pick another group from On call."
        title="Group not found"
      />
    );
  }

  const days = narrow ? 7 : 14;
  const from = addLocalDays(startOfLocalDay(now), weeks * 7);
  const to = addLocalDays(from, days);
  const tones = personTones(team.members.map((member) => member.userId));
  const overrides = overridesBetween(group, from, to);
  const current = group.current;
  const next = group.upcoming.find((shift) => shift.startsAt !== current?.startsAt);

  const remove = async () => {
    const confirmed = await confirm({
      title: "Delete on-call group",
      message: `Delete ${group.name}? Its rotation, overrides and page history are removed. Anything that pages this group starts getting errors.`,
      confirmLabel: "Delete group",
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteOncallGroup(group.id);
      team.dropGroup(group.id);
      void team.refreshTeam();
      navigate(`${team.base}/oncall`, { replace: true });
    } catch (err) {
      setError(errorMessage(err, "Could not delete this group"));
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        actions={
          <>
            <button
              className={secondaryButton}
              disabled={test.busy}
              onClick={() => void test.send(group)}
              type="button"
            >
              {test.busy ? "Sending…" : "Page whoever is on call"}
            </button>
            {team.manage ? (
              <button className={primaryButtonSmall} onClick={() => setEditing(true)} type="button">
                Edit
              </button>
            ) : null}
          </>
        }
        back={back}
        description={rotationSummary(group)}
        eyebrow={
          group.openPageCount > 0 ? (
            <Link to={`${team.base}/pages?group=${group.id}`}>
              <Badge tone="danger">
                {group.openPageCount} open {group.openPageCount === 1 ? "page" : "pages"}
              </Badge>
            </Link>
          ) : null
        }
        title={group.name}
      />

      {test.status ? (
        <p className="mb-5 rounded-2xl bg-white/12 px-4 py-2.5 text-sm text-white" role="status">
          {test.status}
        </p>
      ) : null}
      <ErrorText>{test.error ?? error}</ErrorText>

      <dl className="grid gap-3 sm:grid-cols-2">
        <ShiftCell className={PANEL} kind="now" shift={current} viewerId={team.viewer.id} />
        <ShiftCell className={PANEL} kind="next" shift={next ?? null} viewerId={team.viewer.id} />
      </dl>

      <section aria-labelledby="group-schedule-title" className={`${PANEL} mt-5`}>
        <SectionTitle
          action={
            <div className="flex items-center gap-1.5">
              <button
                aria-label="Earlier"
                className={`${rowButton} px-2.5`}
                disabled={weeks === 0}
                onClick={() => setWeeks((value) => Math.max(0, value - 1))}
                type="button"
              >
                <span aria-hidden="true">←</span>
              </button>
              <button
                className={rowButton}
                disabled={weeks === 0}
                onClick={() => setWeeks(0)}
                type="button"
              >
                Today
              </button>
              <button
                aria-label="Later"
                className={`${rowButton} px-2.5`}
                disabled={weeks >= 26}
                onClick={() => setWeeks((value) => value + 1)}
                type="button"
              >
                <span aria-hidden="true">→</span>
              </button>
            </div>
          }
          hint={rangeLabel(from, days)}
          id="group-schedule-title"
          title="Schedule"
        />
        <div className="mt-6">
          <ScheduleTimeline
            days={days}
            from={from}
            now={now}
            rows={[
              {
                id: "final",
                name: "On call",
                label: "On call",
                hint: "Who gets paged",
                segments: shiftsBetween(group, from, to),
                empty: "Nobody scheduled",
              },
              {
                id: "rotation",
                name: "Rotation",
                label: "Rotation",
                hint: group.rotation.period === "daily" ? "Changes daily" : "Changes weekly",
                segments: shiftsBetween(group, from, to, { overrides: false }),
                quiet: true,
                empty: "Nobody in the rotation",
              },
              {
                id: "overrides",
                name: "Overrides",
                label: "Overrides",
                hint: "Someone covering",
                segments: overrides,
                quiet: true,
                empty: "None in these days",
              },
            ]}
            tones={tones}
            viewerId={team.viewer.id}
          />
        </div>
        <TimelineLegend overrides={overrides.length > 0} />
      </section>

      <div className="mt-5 grid gap-5 xl:grid-cols-2 xl:items-start">
        <section aria-labelledby="ladder-title" className={PANEL}>
          <SectionTitle
            hint="Who is paged, in order, until someone answers."
            id="ladder-title"
            title="If nobody acknowledges"
          />
          <div className="mt-4">
            <EscalationLadder group={group} groups={team.groups} members={team.members} now={now} />
          </div>
        </section>

        <div className="space-y-5">
          <section aria-labelledby="overrides-title" className={PANEL}>
            <SectionTitle
              hint="Put someone on call for a stretch of time, like covering a shift."
              id="overrides-title"
              title="Overrides"
            />
            <Overrides group={group} members={team.members} onUpdated={team.putGroup} />
          </section>

          <section aria-labelledby="shifts-title" className={PANEL}>
            <SectionTitle id="shifts-title" title="Next shifts" />
            <UpcomingShifts group={group} />
          </section>
        </div>
      </div>

      <section aria-labelledby="page-group-title" className={`${PANEL} mt-5`}>
        <SectionTitle id="page-group-title" title="Page this group" />
        <p className="text-sm text-ink-muted">
          Sources page this group by its ID, <InlineCode>{group.id}</InlineCode>.{" "}
          <Link className="hark-link" to={`${team.base}/sources?group=${group.id}`}>
            See how to connect a source
          </Link>
          .
        </p>
      </section>

      {team.manage ? (
        <div className="mt-9 border-t border-line pt-6">
          <button
            className={`${rowDangerButton} h-9 px-4 text-sm`}
            disabled={busy}
            onClick={() => void remove()}
            type="button"
          >
            Delete group
          </button>
        </div>
      ) : null}

      {editing ? (
        <GroupModal
          group={group}
          groups={team.groups}
          members={team.members}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            team.putGroup(saved);
          }}
          teamId={team.team.id}
        />
      ) : null}
      {test.dialog}
      {dialog}
    </div>
  );
}
