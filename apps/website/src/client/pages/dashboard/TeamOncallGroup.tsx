import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useConfirm } from "../../components/ConfirmDialog";
import {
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
import { api } from "../../lib/api";
import { useTeam } from "../../lib/teams";
import { Badge, Button, ChevronRightIcon, FormError, IconButton, StatusDot } from "../../ui";

const PANEL = "rounded-card border border-edge bg-band/40 p-4 sm:p-5";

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
    if (team.error) {
      return (
        <div>
          <PageHeader back={back} title="Could not load group" />
          <p className="text-small text-critical-fg" role="alert">
            {team.error}{" "}
            <button className="link" onClick={() => void team.refreshGroups()} type="button">
              Try again
            </button>
          </p>
        </div>
      );
    }
    return (
      <p className="py-3 text-small text-fg-muted" role="status">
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
            <Button loading={test.busy} onClick={() => void test.send(group)} variant="secondary">
              Page whoever is on call
            </Button>
            {team.manage ? (
              <Button onClick={() => setEditing(true)} variant="primary">
                Edit
              </Button>
            ) : null}
          </>
        }
        back={back}
        description={rotationSummary(group)}
        eyebrow={
          group.openPageCount > 0 ? (
            <Link to={`${team.base}/pages?group=${group.id}`}>
              <Badge tone="critical">
                {group.openPageCount} open {group.openPageCount === 1 ? "page" : "pages"}
              </Badge>
            </Link>
          ) : null
        }
        title={group.name}
      />

      {test.status ? (
        <p className="mb-4 flex items-center gap-2 text-small text-fg" role="status">
          <StatusDot tone="ok" />
          <span>{test.status}</span>
        </p>
      ) : null}
      <FormError className="mb-4" message={test.error ?? error} />

      <dl className="grid gap-3 sm:grid-cols-2">
        <ShiftCell className={PANEL} kind="now" shift={current} viewerId={team.viewer.id} />
        <ShiftCell className={PANEL} kind="next" shift={next ?? null} viewerId={team.viewer.id} />
      </dl>

      <section aria-labelledby="group-schedule-title" className={`${PANEL} mt-5`}>
        <SectionTitle
          action={
            <div className="flex items-center gap-1.5">
              <IconButton
                disabled={weeks === 0}
                icon={<ChevronRightIcon className="rotate-180" />}
                label="Earlier"
                onClick={() => setWeeks((value) => Math.max(0, value - 1))}
                size="sm"
                variant="secondary"
              />
              <Button
                disabled={weeks === 0}
                onClick={() => setWeeks(0)}
                size="sm"
                variant="secondary"
              >
                Today
              </Button>
              <IconButton
                disabled={weeks >= 26}
                icon={<ChevronRightIcon />}
                label="Later"
                onClick={() => setWeeks((value) => value + 1)}
                size="sm"
                variant="secondary"
              />
            </div>
          }
          hint={rangeLabel(from, days)}
          id="group-schedule-title"
          title="Schedule"
        />
        <div className="mt-4">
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
            <Overrides
              group={group}
              manage={team.manage}
              members={team.members}
              onUpdated={team.putGroup}
              viewerId={team.viewer.id}
            />
          </section>

          <section aria-labelledby="shifts-title" className={PANEL}>
            <SectionTitle id="shifts-title" title="Next shifts" />
            <UpcomingShifts group={group} />
          </section>
        </div>
      </div>

      <section aria-labelledby="page-group-title" className={`${PANEL} mt-5`}>
        <SectionTitle id="page-group-title" title="Page this group" />
        <p className="text-small text-fg-muted">
          Sources page this group by its ID, <InlineCode>{group.id}</InlineCode>.{" "}
          <Link
            className="link"
            to={`${team.base}/sources?new=1&group=${encodeURIComponent(group.id)}`}
          >
            See how to connect a source
          </Link>
          .
        </p>
      </section>

      {team.manage ? (
        <div className="mt-8 border-t border-edge pt-6">
          <Button loading={busy} onClick={() => void remove()} variant="danger">
            Delete group
          </Button>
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
