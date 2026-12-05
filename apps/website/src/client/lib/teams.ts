import type * as Contracts from "@hark/contracts";
import type {
  AppDto,
  OncallGroupDto,
  OncallPageDto,
  TeamDto,
  TeamMemberDto,
  TeamRole,
} from "@hark/contracts";
import { createContext, useContext } from "react";

// Contract constants mirrored as typed literals; importing the values would
// bundle zod into the client.
export const TEAM_NAME_MAX_CHARS: typeof Contracts.TEAM_NAME_MAX_CHARS = 60;
export const MAX_ESCALATION_STEPS: typeof Contracts.MAX_ESCALATION_STEPS = 5;
export const MAX_ESCALATION_LOOPS: typeof Contracts.MAX_ESCALATION_LOOPS = 3;
export const MAX_ESCALATION_PEOPLE: typeof Contracts.MAX_ESCALATION_PEOPLE = 20;
export const ONCALL_RING_INTERVAL_MIN_SECONDS: typeof Contracts.ONCALL_RING_INTERVAL_MIN_SECONDS = 30;
export const ONCALL_RING_INTERVAL_MAX_SECONDS: typeof Contracts.ONCALL_RING_INTERVAL_MAX_SECONDS = 300;
export const ONCALL_RING_INTERVAL_DEFAULT_SECONDS: typeof Contracts.ONCALL_RING_INTERVAL_DEFAULT_SECONDS = 60;
export const ONCALL_RING_MAX_REPEATS_LIMIT: typeof Contracts.ONCALL_RING_MAX_REPEATS_LIMIT = 30;
export const ONCALL_RING_MAX_REPEATS_DEFAULT: typeof Contracts.ONCALL_RING_MAX_REPEATS_DEFAULT = 10;

export const ROLE_LABELS: Record<TeamRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

/** "a member", "an admin", "an owner". */
export function withArticle(role: TeamRole): string {
  const label = ROLE_LABELS[role].toLowerCase();
  return `${/^[aeiou]/.test(label) ? "an" : "a"} ${label}`;
}

/** Owners and admins manage members, invites and on-call groups. */
export function canManage(role: TeamRole): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Whether the viewer added this team app. The contract only carries the
 * adder's display name, so this compares names; the server still decides.
 */
export function addedByViewer(app: AppDto, viewerName: string | null | undefined): boolean {
  return Boolean(app.addedBy && viewerName && app.addedBy === viewerName);
}

export type PageAction = "acknowledge" | "escalate" | "resolve";

/**
 * One team's data, loaded by the team layout and shared by its screens (Now,
 * Pages, On call, Sources, People, Apps, Settings). Groups and open pages are
 * polled, so every screen shows the same live state.
 */
export interface TeamData {
  team: TeamDto;
  members: TeamMemberDto[];
  /** The signed-in person. */
  viewer: { id: string; name: string };
  /** The viewer is an owner or admin. */
  manage: boolean;
  /** Dashboard path of this team, e.g. `/dashboard/teams/team_abc`. */
  base: string;
  /** `null` while loading. */
  groups: OncallGroupDto[] | null;
  /** Triggered and acknowledged pages, unacknowledged first. `null` while loading. */
  openPages: OncallPageDto[] | null;
  /** The newest pages of any status (one API page). `null` while loading. */
  recentPages: OncallPageDto[] | null;
  /** Why groups or pages could not be loaded, when they couldn't. */
  error: string | null;
  refreshTeam: () => Promise<void>;
  refreshGroups: () => Promise<void>;
  refreshPages: () => Promise<void>;
  /** Puts a created or edited group into the list without waiting for a poll. */
  putGroup: (group: OncallGroupDto) => void;
  dropGroup: (groupId: string) => void;
  /** Acknowledge, escalate or resolve; resolves with the updated page, rejects with the API error. */
  actOnPage: (pageId: string, action: PageAction) => Promise<OncallPageDto>;
}

export const TeamContext = createContext<TeamData | null>(null);

export function useTeam(): TeamData {
  const value = useContext(TeamContext);
  if (!value) throw new Error("useTeam must be used inside a team screen");
  return value;
}

/** Mail hosts that say nothing about where someone works. */
const PERSONAL_MAIL =
  /^(gmail|googlemail|icloud|me|mac|outlook|hotmail|live|msn|yahoo|ymail|proton|protonmail|pm|hey|fastmail|aol|gmx|duck|example)\./i;

/**
 * A first guess at a team's name, so the field is never empty: the company
 * in a work email's domain ("northwind.dev" gives "Northwind"), otherwise
 * "Casey's team".
 */
export function suggestTeamName(user: { name?: string | null; email: string }): string {
  const domain = user.email.split("@")[1] ?? "";
  const label = domain.split(".")[0] ?? "";
  if (label && !PERSONAL_MAIL.test(domain)) {
    return `${label.charAt(0).toUpperCase()}${label.slice(1)}`.slice(0, TEAM_NAME_MAX_CHARS);
  }
  const first = (user.name ?? "").trim().split(/\s+/)[0];
  return first ? `${first}'s team` : "My team";
}
