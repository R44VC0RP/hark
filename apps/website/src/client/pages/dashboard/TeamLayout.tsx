import type { OncallGroupDto, OncallPageDto, TeamDto, TeamMemberDto } from "@hark/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Outlet, useLocation, useParams } from "react-router";
import { errorMessage, PageHeader } from "../../components/DashboardKit";
import { sortOpenPages } from "../../components/dashboard/pages";
import { ApiRequestError, api } from "../../lib/api";
import { PERSONAL_WORKSPACE, useDashboard, writeWorkspace } from "../../lib/dashboard";
import { canManage, type PageAction, TeamContext, type TeamData } from "../../lib/teams";
import { buttonStyles } from "../../ui";
import { TeamPagesPlaceholder } from "./TeamPages";

type LoadState =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | { kind: "ready"; team: TeamDto; members: TeamMemberDto[] };

const POLL_MS = 10_000;

/** `/dashboard/teams/:teamId/*`: loads one team and shares it with its screens. */
export function TeamLayout() {
  const { teamId = "" } = useParams();
  // Keyed, so switching teams starts from a clean slate instead of showing the last team's data.
  return <TeamWorkspace key={teamId} teamId={teamId} />;
}

function TeamWorkspace({ teamId }: { teamId: string }) {
  const { user, refreshOncall, refreshTeams, reportTeamOpenPages } = useDashboard();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [groups, setGroups] = useState<OncallGroupDto[] | null>(null);
  const [openPages, setOpenPages] = useState<OncallPageDto[] | null>(null);
  const [recentPages, setRecentPages] = useState<OncallPageDto[] | null>(null);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [pagesError, setPagesError] = useState<string | null>(null);
  const error = groupsError ?? pagesError;
  const isPagesRoute = /^\/dashboard\/teams\/[^/]+\/pages\/?$/.test(useLocation().pathname);

  const loadTeam = useCallback(async () => {
    try {
      const { team, members } = await api.getTeam(teamId);
      setState({ kind: "ready", team, members });
    } catch (err) {
      if (err instanceof ApiRequestError && (err.status === 404 || err.status === 403)) {
        setState({ kind: "missing" });
        writeWorkspace(PERSONAL_WORKSPACE);
        void refreshTeams();
      } else {
        setState((current) =>
          current.kind === "ready"
            ? current
            : { kind: "error", message: errorMessage(err, "Could not load this team") },
        );
      }
    }
  }, [teamId, refreshTeams]);

  const refreshGroups = useCallback(async () => {
    try {
      setGroups((await api.listOncallGroups(teamId)).groups);
      setGroupsError(null);
    } catch (err) {
      setGroupsError(errorMessage(err, "Could not load on-call groups"));
    }
  }, [teamId]);

  const refreshPages = useCallback(async () => {
    try {
      const [open, recent] = await Promise.all([
        api.listTeamPages(teamId, { status: "open", limit: 50 }),
        api.listTeamPages(teamId, { status: "all", limit: 20 }),
      ]);
      setOpenPages(sortOpenPages(open.pages));
      setRecentPages(recent.pages);
      setPagesError(null);
    } catch (err) {
      setPagesError(errorMessage(err, "Could not load pages"));
    }
  }, [teamId]);

  const ready = state.kind === "ready";
  useEffect(() => {
    void loadTeam();
  }, [loadTeam]);

  // Membership, groups (who is on call), and pages change without the viewer acting, so poll them.
  useEffect(() => {
    if (!ready) return;
    void refreshGroups();
    void refreshPages();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void loadTeam();
      void refreshGroups();
      void refreshPages();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [ready, loadTeam, refreshGroups, refreshPages]);

  // The sidebar and the team switcher count every open page in the team, not only the viewer's.
  useEffect(() => {
    if (!openPages) return;
    reportTeamOpenPages(teamId, {
      open: openPages.length,
      triggered: openPages.filter((page) => page.status === "triggered").length,
    });
  }, [openPages, teamId, reportTeamOpenPages]);

  const refreshTeam = useCallback(async () => {
    await Promise.all([loadTeam(), refreshTeams()]);
  }, [loadTeam, refreshTeams]);

  const actOnPage = useCallback(
    async (pageId: string, action: PageAction) => {
      try {
        const { page } = await api.updatePage(pageId, action);
        setOpenPages((current) =>
          current
            ? sortOpenPages(
                current
                  .map((item) => (item.id === page.id ? page : item))
                  .filter((item) => item.status !== "resolved"),
              )
            : current,
        );
        setRecentPages(
          (current) => current?.map((item) => (item.id === page.id ? page : item)) ?? current,
        );
        return page;
      } finally {
        // Someone else may have acted first (a 409); either way show the server's state.
        void refreshPages();
        void refreshGroups();
        void refreshOncall();
      }
    },
    [refreshPages, refreshGroups, refreshOncall],
  );

  const team = ready ? state.team : null;
  const members = ready ? state.members : null;
  const value = useMemo<TeamData | null>(
    () =>
      team && members
        ? {
            team,
            members,
            viewer: { id: user.id, name: user.name || user.email },
            manage: canManage(team.role),
            base: `/dashboard/teams/${encodeURIComponent(team.id)}`,
            groups,
            openPages,
            recentPages,
            error,
            refreshTeam,
            refreshGroups,
            refreshPages,
            putGroup: (group) =>
              setGroups((current) =>
                current?.some((item) => item.id === group.id)
                  ? current.map((item) => (item.id === group.id ? group : item))
                  : [...(current ?? []), group].sort((a, b) => a.name.localeCompare(b.name)),
              ),
            dropGroup: (groupId) =>
              setGroups((current) => current?.filter((item) => item.id !== groupId) ?? current),
            actOnPage,
          }
        : null,
    [
      team,
      members,
      user,
      groups,
      openPages,
      recentPages,
      error,
      refreshTeam,
      refreshGroups,
      refreshPages,
      actOnPage,
    ],
  );

  if (state.kind === "loading") {
    if (isPagesRoute) return <TeamPagesPlaceholder />;
    return (
      <div className="space-y-4 pt-2" role="status">
        <div className="h-7 w-40 rounded-inner bg-track shimmer" />
        <div className="h-4 w-72 rounded-inner bg-track shimmer" />
        <div className="mt-6 h-48 w-full rounded-card border border-edge bg-band/40 shimmer" />
      </div>
    );
  }

  if (state.kind === "missing") {
    return (
      <div>
        <PageHeader
          description="It may have been deleted, or you're no longer a member. Ask a team admin for a new invite."
          title="Team not found"
        />
        <Link className={buttonStyles({ variant: "primary" })} to="/dashboard">
          Back to your dashboard
        </Link>
      </div>
    );
  }

  if (state.kind === "error" || !value) {
    return (
      <p className="py-4 text-small text-critical-fg" role="alert">
        {state.kind === "error" ? state.message : "Could not load this team"}{" "}
        <button className="link" onClick={() => void loadTeam()} type="button">
          Try again
        </button>
      </p>
    );
  }

  return (
    <TeamContext.Provider value={value}>
      <Outlet />
    </TeamContext.Provider>
  );
}
