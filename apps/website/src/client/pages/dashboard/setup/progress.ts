import type { TeamDto } from "@hark/contracts";
import { useEffect, useState } from "react";
import { relativeTime } from "../../../components/DashboardKit";
import { api } from "../../../lib/api";
import type { DashboardData } from "../../../lib/dashboard";
import { personalWebhooks } from "../../../lib/dashboard";
import { canManage } from "../../../lib/teams";

/**
 * What each setup recipe has already achieved, read from the account's real
 * data. The Set up screen, the personal home and the recipes themselves all
 * use it, so "done" means the same thing everywhere.
 */

export type RecipeId = "webhook" | "agent" | "app" | "oncall";

export interface RecipeProgress {
  id: RecipeId;
  title: string;
  /** What the recipe gives you. */
  summary: string;
  to: string;
  done: number;
  total: number;
  /** What Hark already sees, e.g. "2 webhooks, last request 3 minutes ago". */
  status: string | null;
  /** The next thing to do, as a button label. */
  action: string;
}

/** Facts the dashboard's shared data doesn't hold; `null` while they load. */
export interface SetupFacts {
  /** An agent has sent the viewer a notification. */
  agentNotified: boolean | null;
  /**
   * Team IDs where on-call is proven: someone acknowledged or resolved a page,
   * or the viewer acknowledged a ring of their own.
   */
  provenTeams: Set<string> | null;
}

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/** Connected agents by name: MCP clients and CLI tokens. */
export function agentNames(data: Pick<DashboardData, "apiTokens" | "mcpClients">): string[] {
  return [
    ...(data.mcpClients ?? []).map((client) => client.name),
    ...(data.apiTokens ?? [])
      .filter((token) => token.revokedAt === null)
      .map((token) => token.name),
  ];
}

/** The team an owner or admin would continue setting up: one without a rotation, else none. */
export function teamToSetUp(teams: TeamDto[]): TeamDto | null {
  return teams.find((team) => canManage(team.role) && team.oncallGroupCount === 0) ?? null;
}

export function recipeProgress(data: DashboardData, facts: SetupFacts): RecipeProgress[] {
  const services = personalWebhooks(data.services);
  const serviceIds = new Set(services.map((service) => service.id));
  const events = (data.events ?? []).filter((event) => serviceIds.has(event.serviceId));
  const lastWebhookRequestAt =
    [events[0]?.createdAt ?? null, ...services.map((service) => service.lastReceived?.at ?? null)]
      .filter((value): value is string => value !== null)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const agents = agentNames(data);
  const ownApps = (data.apps ?? []).filter((app) => !app.team);
  const opened = ownApps.some((app) => app.consentedAt || app.lastOpenedAt);
  const teams = Array.isArray(data.teams) ? data.teams : [];
  const pending = teamToSetUp(teams);
  const focus = pending ?? teams[0] ?? null;
  const proven = focus ? (facts.provenTeams?.has(focus.id) ?? false) : false;
  // A team of one with a rotation started alone; that step isn't waiting for anyone.
  const oncallSteps = focus
    ? [
        true,
        focus.memberCount > 1 || focus.oncallGroupCount > 0,
        focus.oncallGroupCount > 0,
        proven,
      ]
    : [false, false, false, false];
  const oncallDone = oncallSteps.filter(Boolean).length;

  const recipes: RecipeProgress[] = [
    {
      id: "webhook",
      title: "Get notified from a webhook",
      summary:
        "A secret URL you can POST to from CI, a cron job, a monitoring tool or anything else.",
      to:
        services.length > 0 && lastWebhookRequestAt !== null
          ? "/dashboard/setup/webhook?new=1"
          : "/dashboard/setup/webhook",
      done: (services.length > 0 ? 1 : 0) + (lastWebhookRequestAt !== null ? 1 : 0),
      total: 2,
      status:
        services.length === 0
          ? null
          : `${count(services.length, "webhook", "webhooks")}, ${
              lastWebhookRequestAt
                ? `last request ${relativeTime(lastWebhookRequestAt)}`
                : "no request yet"
            }`,
      action:
        services.length === 0
          ? "Create a webhook"
          : lastWebhookRequestAt === null
            ? "Send the first request"
            : "Add another webhook",
    },
    {
      id: "agent",
      title: "Connect an agent",
      summary:
        "Claude Code, OpenCode, Cursor or any agent can notify you, ask for approval and show progress.",
      to: "/dashboard/setup/agent",
      done: (agents.length > 0 ? 1 : 0) + (agents.length > 0 && facts.agentNotified ? 1 : 0),
      total: 2,
      status:
        agents.length === 0
          ? null
          : `${count(agents.length, "agent", "agents")} connected${
              facts.agentNotified === false ? ", no notification yet" : ""
            }`,
      action:
        agents.length === 0
          ? "Connect an agent"
          : facts.agentNotified === false
            ? "Ask it to notify you"
            : "Connect another agent",
    },
    {
      id: "app",
      title: "Add an app",
      summary: "Put a small web app or dashboard on your iPhone, already signed in as you.",
      to: "/dashboard/setup/app",
      done: (ownApps.length > 0 ? 1 : 0) + (opened ? 1 : 0),
      total: 2,
      status:
        ownApps.length === 0
          ? null
          : `${count(ownApps.length, "app", "apps")}${opened ? "" : ", not opened on your iPhone yet"}`,
      action:
        ownApps.length === 0 ? "Add an app" : opened ? "Add another app" : "Open it on your iPhone",
    },
  ];
  if (data.teams !== "unsupported") {
    recipes.push({
      id: "oncall",
      title: "On-call for your team",
      summary:
        "One person is on call. Pages ring them until they acknowledge, then the next person is paged.",
      to: focus
        ? oncallDone === 4 || !canManage(focus.role)
          ? `/dashboard/teams/${encodeURIComponent(focus.id)}`
          : `/dashboard/setup/oncall?team=${encodeURIComponent(focus.id)}`
        : "/dashboard/setup/oncall",
      done: oncallDone,
      total: 4,
      status: focus
        ? `${focus.name}: ${count(focus.memberCount, "person", "people")}, ${
            focus.oncallGroupCount > 0 ? "rotation running" : "no rotation yet"
          }`
        : null,
      action: !focus
        ? "Start a team"
        : oncallDone === 4 || !canManage(focus.role)
          ? `Open ${focus.name}`
          : `Continue with ${focus.name}`,
    });
  }
  return recipes;
}

/** Started recipes first, then untouched ones, then finished ones. */
export function byWhatIsNext(recipes: RecipeProgress[]): RecipeProgress[] {
  const rank = (recipe: RecipeProgress) =>
    recipe.done === recipe.total ? 2 : recipe.done > 0 ? 0 : 1;
  return [...recipes].sort((a, b) => rank(a) - rank(b));
}

/** Loads the facts the shared dashboard data doesn't have, once per visit. */
export function useSetupFacts(data: DashboardData): SetupFacts {
  const [agentNotified, setAgentNotified] = useState<boolean | null>(null);
  const [provenTeams, setProvenTeams] = useState<Set<string> | null>(null);
  const viewerId = data.user.id;
  const hasAgent = agentNames(data).length > 0;
  const teamKey = Array.isArray(data.teams)
    ? data.teams
        .filter((team) => team.oncallGroupCount > 0)
        .map((team) => team.id)
        .join(",")
    : null;

  useEffect(() => {
    if (!hasAgent) return;
    let cancelled = false;
    api
      .listActivityFeed("notification")
      .then((feed) => {
        if (!cancelled) setAgentNotified(feed.items.some(isAgentNotification));
      })
      .catch(() => {
        if (!cancelled) setAgentNotified(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hasAgent]);

  useEffect(() => {
    if (teamKey === null) return;
    let cancelled = false;
    const ids = teamKey ? teamKey.split(",") : [];
    const first = ids[0];
    // A ring is remembered per person, not per team, so one team's member list answers it.
    const rang = first
      ? api
          .getTeam(first)
          .then((response) =>
            Boolean(
              response.members.find((member) => member.userId === viewerId)?.readiness
                ?.lastTestAcknowledgedAt,
            ),
          )
          .catch(() => false)
      : Promise.resolve(false);
    const paged = Promise.all(
      ids.map((id) =>
        api
          .listTeamPages(id, { status: "all", limit: 20 })
          .then((response) =>
            response.pages.some((page) => page.acknowledgedAt || page.resolvedAt) ? id : null,
          )
          .catch(() => null),
      ),
    );
    Promise.all([rang, paged]).then(([hasRung, found]) => {
      if (cancelled) return;
      setProvenTeams(new Set(hasRung ? ids : found.filter((id): id is string => id !== null)));
    });
    return () => {
      cancelled = true;
    };
  }, [teamKey, viewerId]);

  return { agentNotified, provenTeams };
}

/** Feed items whose id starts with `notification:` were sent by an agent, not a webhook. */
export function isAgentNotification(item: { id: string; kind: string }): boolean {
  return item.kind === "notification" && item.id.startsWith("notification:");
}
