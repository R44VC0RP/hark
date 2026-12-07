import type { AppDto, TeamDto } from "@hark/contracts";
import { useId, useState } from "react";
import { Link } from "react-router";
import { api } from "../lib/api";
import { addedByViewer, canManage } from "../lib/teams";
import { Badge, Button, DialogFooter } from "../ui";
import { useConfirm } from "./ConfirmDialog";
import {
  AppIcon,
  EmptyState,
  ErrorText,
  errorMessage,
  Field,
  LIST_PANEL,
  Modal,
  relativeTime,
  Select,
  Switch,
} from "./DashboardKit";

interface AppGroup {
  key: string;
  title: string;
  team: TeamDto | null;
  teamId: string | null;
  apps: AppDto[];
}

/**
 * Web apps, grouped into the viewer's own apps and one group per team.
 * Sharing switches and sign-in consent are always the viewer's own, even for
 * team apps.
 */
export function AppsSection({
  apps,
  teams,
  viewerName,
  onChanged,
  onRemoved,
}: {
  apps: AppDto[] | null;
  /** `null` while loading or when the server has no teams support. */
  teams: TeamDto[] | null;
  viewerName: string | null | undefined;
  onChanged: (app: AppDto) => void;
  onRemoved: (id: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState<AppDto | null>(null);
  const { confirm, dialog } = useConfirm();

  const run = async (id: string, action: () => Promise<void>, failure: string) => {
    setBusyId(id);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, failure));
    } finally {
      setBusyId(null);
    }
  };

  const share = (app: AppDto, field: "shareName" | "shareEmail", value: boolean) =>
    run(
      app.id,
      async () => onChanged((await api.updateAppSharing(app.id, { [field]: value })).app),
      "Could not update sharing",
    );

  const revoke = async (app: AppDto) => {
    const confirmed = await confirm({
      title: "Stop signing in",
      message: `${app.name} stops receiving Sidetone sign-in passes. You can approve it again the next time you open it.`,
      confirmLabel: "Stop signing in",
    });
    if (!confirmed) return;
    await run(app.id, async () => onChanged((await api.revokeApp(app.id)).app), "Could not revoke");
  };

  const remove = async (app: AppDto) => {
    const confirmed = await confirm({
      title: "Remove app",
      message: app.team
        ? `Remove ${app.name} from ${app.team.name}? It disappears for everyone on the team and stops receiving sign-in passes.`
        : `Remove ${app.name} from Sidetone? It disappears from your iPhone and stops receiving sign-in passes.`,
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!confirmed) return;
    await run(
      app.id,
      async () => {
        await api.deleteApp(app.id);
        onRemoved(app.id);
      },
      "Could not remove this app",
    );
  };

  const moveToMine = async (app: AppDto) => {
    const confirmed = await confirm({
      title: "Move to my apps",
      message: `Move ${app.name} out of ${app.team?.name ?? "the team"}? Other members lose access to it.`,
      confirmLabel: "Move",
    });
    if (!confirmed) return;
    await run(
      app.id,
      async () => onChanged((await api.shareApp(app.id, { teamId: null })).app),
      "Could not move this app",
    );
  };

  const teamById = new Map((teams ?? []).map((team) => [team.id, team]));
  const groups: AppGroup[] = [];
  if (apps) {
    const personal = apps.filter((app) => !app.team);
    groups.push({ key: "personal", title: "Yours", team: null, teamId: null, apps: personal });
    const byTeam = new Map<string, AppGroup>();
    for (const app of apps) {
      if (!app.team) continue;
      let group = byTeam.get(app.team.id);
      if (!group) {
        group = {
          key: app.team.id,
          title: app.team.name,
          team: teamById.get(app.team.id) ?? null,
          teamId: app.team.id,
          apps: [],
        };
        byTeam.set(app.team.id, group);
      }
      group.apps.push(app);
    }
    groups.push(...[...byTeam.values()].sort((a, b) => a.title.localeCompare(b.title)));
  }
  const grouped = groups.length > 1 || (teams?.length ?? 0) > 0;
  const shareTargets = teams ?? [];

  const renderApp = (app: AppDto, group: AppGroup) => {
    const busy = busyId === app.id;
    const mine = addedByViewer(app, viewerName);
    const teamRole = group.team?.role;
    const canRemove = !app.team || mine || (teamRole ? canManage(teamRole) : false);
    const meta = [
      app.lastOpenedAt ? `Opened ${relativeTime(app.lastOpenedAt)}` : "Never opened",
      app.projectName,
      app.team
        ? app.addedBy
          ? `added by ${mine ? "you" : app.addedBy}`
          : null
        : app.createdBy
          ? `added by ${app.createdBy}`
          : null,
    ].filter(Boolean);
    return (
      <li className="py-4" key={app.id}>
        <div className="flex items-center gap-3">
          <AppIcon app={app} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-table font-medium text-fg">{app.name}</p>
            <p className="truncate font-mono text-small text-fg-muted" title={app.url}>
              {app.origin}
            </p>
          </div>
          {app.consentedAt ? (
            <Badge tone="ok">Signed in</Badge>
          ) : (
            <Badge dot={false} tone="neutral">
              Not signed in
            </Badge>
          )}
        </div>
        <p className="mt-2 text-small text-fg-muted tabular-nums sm:pl-12">{meta.join(" · ")}</p>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-3 sm:pl-12">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Switch
              checked={app.shareName}
              disabled={busy}
              label="Share name"
              onChange={(value) => void share(app, "shareName", value)}
            />
            <Switch
              checked={app.shareEmail}
              disabled={busy}
              label="Share email"
              onChange={(value) => void share(app, "shareEmail", value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {!app.team && shareTargets.length > 0 ? (
              <Button disabled={busy} onClick={() => setSharing(app)} size="sm">
                Share with team
              </Button>
            ) : null}
            {app.team && mine ? (
              <Button disabled={busy} onClick={() => void moveToMine(app)} size="sm">
                Move to my apps
              </Button>
            ) : null}
            <Button
              disabled={busy || app.consentedAt === null}
              onClick={() => void revoke(app)}
              size="sm"
            >
              Stop signing in
            </Button>
            {canRemove ? (
              <Button disabled={busy} onClick={() => void remove(app)} size="sm" variant="danger">
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      </li>
    );
  };

  return (
    <section aria-label="Your apps">
      {apps === null ? <p className="py-4 text-small text-fg-muted">Loading apps…</p> : null}
      {apps?.length === 0 ? (
        <EmptyState title="No apps yet">
          Any web page can open in Sidetone, signed in as you.{" "}
          <Link className="link" to="/dashboard/setup/app">
            Add your first app
          </Link>
          .
        </EmptyState>
      ) : null}
      {apps && apps.length > 0 ? (
        <div className="space-y-7">
          {groups.map((group) =>
            group.apps.length === 0 && group.teamId === null ? (
              grouped ? (
                <div key={group.key}>
                  <AppGroupHeading group={group} />
                  <p className="rounded-card border border-edge bg-band/40 px-4 py-3.5 text-small text-fg-muted sm:px-5">
                    No personal apps. Apps your agents add without a team land here.
                  </p>
                </div>
              ) : null
            ) : (
              <div key={group.key}>
                {grouped ? <AppGroupHeading group={group} /> : null}
                <ul className={LIST_PANEL}>{group.apps.map((app) => renderApp(app, group))}</ul>
              </div>
            ),
          )}
        </div>
      ) : null}
      <ErrorText>{error}</ErrorText>
      {sharing ? (
        <ShareAppModal
          app={sharing}
          onClose={() => setSharing(null)}
          onShared={(app) => {
            setSharing(null);
            onChanged(app);
          }}
          teams={shareTargets}
        />
      ) : null}
      {dialog}
    </section>
  );
}

function AppGroupHeading({ group }: { group: AppGroup }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4">
      <div className="min-w-0">
        <h3 className="truncate text-[15px] leading-5 font-medium text-fg">{group.title}</h3>
        {group.teamId ? (
          <p className="mt-0.5 text-small text-fg-muted">
            Shared with the team. Sign-in and sharing choices below are yours alone.
          </p>
        ) : null}
      </div>
      {group.teamId ? (
        <Link
          className="link shrink-0 text-small"
          to={`/dashboard/teams/${encodeURIComponent(group.teamId)}`}
        >
          Open team <span aria-hidden="true">→</span>
        </Link>
      ) : null}
    </div>
  );
}

function ShareAppModal({
  app,
  teams,
  onClose,
  onShared,
}: {
  app: AppDto;
  teams: TeamDto[];
  onClose: () => void;
  onShared: (app: AppDto) => void;
}) {
  const teamSelectId = useId();
  const [teamId, setTeamId] = useState(teams[0]?.id ?? "");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const team = teams.find((candidate) => candidate.id === teamId);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!teamId) return;
    setBusy(true);
    setError(null);
    try {
      onShared((await api.shareApp(app.id, { teamId, notify })).app);
    } catch (err) {
      setError(errorMessage(err, "Could not share this app"));
      setBusy(false);
    }
  };

  return (
    <Modal
      busy={busy}
      description={`Everyone on the team can open ${app.name} in Sidetone, signed in as themselves.`}
      onClose={onClose}
      onSubmit={submit}
      title="Share with team"
    >
      <div className="space-y-4">
        <Field htmlFor={teamSelectId} label="Team">
          <Select
            data-autofocus
            id={teamSelectId}
            onChange={(event) => setTeamId(event.target.value)}
            value={teamId}
          >
            {teams.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </Select>
        </Field>
        <Switch
          checked={notify}
          label={`Notify ${team ? `${team.name} members` : "team members"}`}
          onChange={setNotify}
        />
        <p className="text-small text-fg-muted">
          Each member approves sign-in and chooses what to share for themselves. You can move it
          back to your apps later.
        </p>
      </div>
      <ErrorText>{error}</ErrorText>
      <DialogFooter className="mt-6">
        <Button disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!teamId} loading={busy} type="submit" variant="primary">
          Share
        </Button>
      </DialogFooter>
    </Modal>
  );
}
