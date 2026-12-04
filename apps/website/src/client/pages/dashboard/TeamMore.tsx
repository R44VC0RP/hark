import type { AppDto } from "@hark/contracts";
import { useEffect, useRef, useState } from "react";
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
import { LeaveOrDelete, MembersSection } from "../../components/team/Members";
import { primaryButtonSmall } from "../../components/ui";
import { api } from "../../lib/api";
import { PERSONAL_WORKSPACE, useDashboard, writeWorkspace } from "../../lib/dashboard";
import { TEAM_NAME_MAX_CHARS, useTeam } from "../../lib/teams";

/** `/dashboard/teams/:teamId/people`: members, roles and invites. `?invite=1` opens the invite dialog. */
export function TeamPeople() {
  const team = useTeam();
  const [params, setParams] = useSearchParams();
  const invite = params.get("invite") === "1";
  useEffect(() => {
    if (invite) setParams({}, { replace: true });
  }, [invite, setParams]);
  return (
    <MembersSection
      members={team.members}
      onChanged={team.refreshTeam}
      startInviting={invite && team.manage}
      team={team.team}
      viewerId={team.viewer.id}
    />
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

const SETUP_STEPS = [
  "Create a team",
  "Invite the people who share on-call with you",
  "Set the rotation: who takes turns, and who is paged if they don't answer",
  "Connect a source: a monitoring tool, a script or an agent",
  "Send a test page and acknowledge it on your iPhone",
];

/** `/dashboard/teams/new`: step one of setting up on-call. */
export function NewTeam() {
  const { setTeams, teams } = useDashboard();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // The name is the only thing to do on this screen, so start there.
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { team } = await api.createTeam({ name: name.trim() });
      setTeams((current) =>
        [...(Array.isArray(current) ? current : []), team].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      navigate(`/dashboard/teams/${encodeURIComponent(team.id)}`);
    } catch (err) {
      setError(errorMessage(err, "Could not create the team"));
      setBusy(false);
    }
  };

  if (teams === "unsupported") {
    return <EmptyState title="Teams aren't available on this server." />;
  }

  return (
    <div className="max-w-[40rem]">
      <PageHeader
        description="A team shares an on-call rotation: one person is on call, pages ring them until they acknowledge, and the next person is paged if they don't."
        title="New team"
      />
      <form className="hark-glass rounded-3xl p-5 sm:p-6" onSubmit={submit}>
        <Field
          hint="Your company, or the group that shares on-call. You can rename it later."
          label="Team name"
        >
          <input
            className={INPUT}
            maxLength={TEAM_NAME_MAX_CHARS}
            onChange={(event) => setName(event.target.value)}
            placeholder="Platform"
            ref={nameRef}
            required
            value={name}
          />
        </Field>
        <ErrorText>{error}</ErrorText>
        <div className="mt-5">
          <button
            className={primaryButtonSmall}
            disabled={busy || name.trim().length === 0}
            type="submit"
          >
            {busy ? "Creating…" : "Create team"}
          </button>
        </div>
      </form>

      <section aria-labelledby="new-team-steps" className="mt-8">
        <h2 className="text-[15px] font-medium text-white" id="new-team-steps">
          From here to your first page
        </h2>
        <ol className="mt-3 space-y-2">
          {SETUP_STEPS.map((step, index) => (
            <li className="flex items-start gap-3 text-[15px] text-ink-muted" key={step}>
              <span
                aria-hidden="true"
                className={`grid size-6 shrink-0 place-items-center rounded-full text-[12px] font-medium tabular-nums ${
                  index === 0 ? "bg-white text-green" : "ring-1 ring-line-strong ring-inset"
                }`}
              >
                {index + 1}
              </span>
              <span className={index === 0 ? "text-white" : ""}>{step}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
