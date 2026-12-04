import type { AppDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  AppIcon,
  EmptyState,
  ErrorText,
  errorMessage,
  Field,
  INPUT,
  LIST_PANEL,
  PageHeader,
  SectionTitle,
} from "../../components/DashboardKit";
import { PhoneStrip } from "../../components/dashboard/GetTheApp";
import { LeaveOrDelete, MembersSection } from "../../components/team/Members";
import { PagingSettings } from "../../components/team/Oncall";
import { primaryButtonSmall } from "../../components/ui";
import { api } from "../../lib/api";
import { PERSONAL_WORKSPACE, useDashboard, writeWorkspace } from "../../lib/dashboard";
import { TEAM_NAME_MAX_CHARS, useTeam } from "../../lib/teams";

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
      <div className="mb-5 empty:hidden">
        <PhoneStrip
          quietWhenReady
          reason="No iPhone is signed in to your account, so a page has nowhere to ring."
          title="You can't be paged yet"
        />
      </div>
      <MembersSection
        groups={team.groups}
        hasPhone={(devices ?? []).some((device) => device.active)}
        members={team.members}
        onChanged={team.refreshTeam}
        startInviting={invite && team.manage}
        team={team.team}
        viewerId={team.viewer.id}
      />
      {team.members.length === 1 && team.manage ? (
        <p className="mt-4 rounded-3xl border border-line bg-white/[0.03] px-5 py-4 text-[15px] text-ink-muted">
          It's only you so far. Invite the people who share on-call with you, so a page has someone
          else to go to when you don't answer.
        </p>
      ) : null}
      <section aria-label="How pages reach you" className="mt-9">
        <PagingSettings />
      </section>
    </div>
  );
}

/** `/dashboard/teams/:teamId/apps`: the web apps everyone on the team can open in Hark. */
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
      <PageHeader
        description="Web apps everyone on the team can open in Hark, each signed in as themselves."
        title="Apps"
      />
      {apps === null ? <p className="py-4 text-ink-faint">Loading apps…</p> : null}
      {apps?.length === 0 && !error ? (
        <EmptyState title="No team apps yet">
          An agent can add one straight to the team, or share one of{" "}
          <Link className="hark-link" to="/dashboard/apps">
            your own apps
          </Link>{" "}
          with it.
        </EmptyState>
      ) : null}
      {apps && apps.length > 0 ? (
        <>
          <ul className={LIST_PANEL}>
            {apps.map((app) => (
              <li className="flex items-center gap-3 py-3.5" key={app.id}>
                <AppIcon app={app} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-white">{app.name}</p>
                  <p className="truncate text-[13px] text-ink-faint">
                    <span className="font-mono">{app.origin}</span>
                    {app.addedBy ? ` · added by ${app.addedBy}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-ink-faint">
            Share one of{" "}
            <Link className="hark-link" to="/dashboard/apps">
              your own apps
            </Link>{" "}
            to add it here. What each app learns about you is set under Personal › Apps.
          </p>
        </>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

/** `/dashboard/teams/:teamId/settings`: the team's name, and leaving or deleting it. */
export function TeamSettings() {
  const team = useTeam();
  const navigate = useNavigate();
  const { refreshTeams } = useDashboard();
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
          <form className="flex flex-wrap items-end gap-3" onSubmit={rename}>
            <div className="min-w-0 flex-1 basis-64">
              <Field label="Name">
                <input
                  className={INPUT}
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
            <button
              className={`${primaryButtonSmall} mb-0.5 h-11`}
              disabled={busy || trimmed.length === 0 || trimmed === team.team.name}
              type="submit"
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </form>
        ) : (
          <p className="text-ink-muted">{team.team.name}. An owner or admin can rename the team.</p>
        )}
        {saved ? (
          <p className="mt-2 text-sm text-ink-muted" role="status">
            Saved.
          </p>
        ) : null}
        <ErrorText>{error}</ErrorText>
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
