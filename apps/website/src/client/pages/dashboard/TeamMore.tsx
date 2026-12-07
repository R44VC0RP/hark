import type { AppDto } from "@hark/contracts";
import { useEffect, useId, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  errorMessage,
  PageHeader as KitPageHeader,
  SectionTitle,
} from "../../components/DashboardKit";
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import { LeaveOrDelete, MembersSection } from "../../components/team/Members";
import { PagingSettings } from "../../components/team/Oncall";
import { api } from "../../lib/api";
import { PERSONAL_WORKSPACE, useDashboard, writeWorkspace } from "../../lib/dashboard";
import { TEAM_NAME_MAX_CHARS, useTeam } from "../../lib/teams";
import {
  Avatar,
  Button,
  Divider,
  EmptyState,
  Field,
  FormError,
  Input,
  PageHeader,
  Table,
  TableCell,
  type TableColumn,
  TableRow,
  TableSkeleton,
} from "../../ui";

const APP_COLUMNS: TableColumn[] = [
  { key: "app", header: "App" },
  { key: "origin", header: "Origin", width: 260, wide: true },
  { key: "addedBy", header: "Added by", width: 180, wide: true },
];

/** `/dashboard/teams/:teamId/people`: members, roles and invites. `?invite=1` opens the invite dialog. */
export function TeamPeople() {
  const team = useTeam();
  const { devices } = useDashboard();
  const [params, setParams] = useSearchParams();
  const invite = params.get("invite") === "1";
  useEffect(() => {
    if (invite) setParams({}, { replace: true });
  }, [invite, setParams]);
  return (
    <div>
      <MembersSection
        banner={
          <div className="mb-5 empty:hidden">
            <PhoneStrip
              quietWhenReady
              reason="No iPhone is signed in to your account, so a page has nowhere to ring."
              title="You can't be paged yet"
            />
          </div>
        }
        groups={team.groups}
        hasPhone={(devices ?? []).some((device) => device.active)}
        members={team.members}
        onChanged={team.refreshTeam}
        startInviting={invite && team.manage}
        team={team.team}
        viewerId={team.viewer.id}
      />
      {team.members.length === 1 && team.manage ? (
        <p className="mt-4 text-small text-fg-muted">
          It's only you so far. Invite the people who share on-call with you, so a page has someone
          else to go to when you don't answer.
        </p>
      ) : null}
      <Divider className="my-8" />
      <section aria-label="How pages reach you">
        <PagingSettings />
      </section>
    </div>
  );
}

/** `/dashboard/teams/:teamId/apps`: the web apps everyone on the team can open in Sidetone. */
export function TeamApps() {
  const team = useTeam();
  const teamId = team.team.id;
  const [apps, setApps] = useState<AppDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listTeamApps(teamId)
      .then((response) => {
        if (!cancelled) setApps(response.apps);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(errorMessage(err, "Could not load team apps"));
          setApps([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [teamId]);

  return (
    <div>
      <KitPageHeader
        description="Web apps everyone on the team can open in Sidetone, each signed in as themselves."
        title="Apps"
      />
      {apps === null ? (
        <Table columns={APP_COLUMNS} label="Team apps" rows={3}>
          <TableSkeleton columns={APP_COLUMNS} rows={3} />
        </Table>
      ) : apps.length === 0 && !error ? (
        <EmptyState
          description={
            <>
              An agent can add one straight to the team, or share one of{" "}
              <Link className="link" to="/dashboard/apps">
                your own apps
              </Link>{" "}
              with it.
            </>
          }
          title="No team apps yet"
        />
      ) : apps.length > 0 ? (
        <>
          <Table columns={APP_COLUMNS} label="Team apps" rows={apps.length}>
            {apps.map((app) => (
              <TableRow key={app.id}>
                <TableCell>
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar image={app.iconUrl} name={app.name} shape="square" size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-fg">{app.name}</p>
                      <p className="truncate font-mono text-small text-fg-muted lg:hidden">
                        {app.origin}
                        {app.addedBy ? ` · added by ${app.addedBy}` : ""}
                      </p>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="font-mono text-small text-fg-muted" wide>
                  <span className="block truncate">{app.origin}</span>
                </TableCell>
                <TableCell className="text-fg-muted" wide>
                  <span className="block truncate">{app.addedBy ?? "—"}</span>
                </TableCell>
              </TableRow>
            ))}
          </Table>
          <p className="mt-3 text-small text-fg-muted">
            Share one of{" "}
            <Link className="link" to="/dashboard/apps">
              your own apps
            </Link>{" "}
            to add it here. What each app learns about you is set under Personal › Apps.
          </p>
        </>
      ) : null}
      <FormError className="mt-3" message={error} />
    </div>
  );
}

/** `/dashboard/teams/:teamId/settings`: the team's name, and leaving or deleting it. */
export function TeamSettings() {
  const team = useTeam();
  const navigate = useNavigate();
  const { refreshTeams } = useDashboard();
  const inputId = useId();
  const [name, setName] = useState(team.team.name);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();

  const rename = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api.updateTeam(team.team.id, { name: trimmed });
      await team.refreshTeam();
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err, "Could not rename the team"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-[40rem]">
      <PageHeader title="Settings" />
      <section aria-labelledby="team-name-title">
        <SectionTitle id="team-name-title" title="Team name" />
        {team.manage ? (
          <form className="flex flex-wrap items-end gap-2.5" onSubmit={rename}>
            <div className="min-w-0 flex-1 basis-64">
              <Field htmlFor={inputId} label="Name">
                <Input
                  id={inputId}
                  maxLength={TEAM_NAME_MAX_CHARS}
                  onChange={(event) => {
                    setName(event.target.value);
                    setSaved(false);
                  }}
                  required
                  value={name}
                />
              </Field>
            </div>
            <Button
              disabled={trimmed.length === 0 || trimmed === team.team.name}
              loading={busy}
              type="submit"
              variant="primary"
            >
              Save
            </Button>
          </form>
        ) : (
          <p className="text-body text-fg-muted">
            {team.team.name}. An owner or admin can rename the team.
          </p>
        )}
        {saved ? (
          <p className="mt-2 text-small text-ok-fg" role="status">
            Saved.
          </p>
        ) : null}
        <FormError className="mt-3" message={error} />
      </section>

      <LeaveOrDelete
        onLeft={() => {
          writeWorkspace(PERSONAL_WORKSPACE);
          void refreshTeams();
          navigate("/dashboard", { replace: true });
        }}
        team={team.team}
      />
    </div>
  );
}
