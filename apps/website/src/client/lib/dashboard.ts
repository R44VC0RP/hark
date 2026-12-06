import type {
  ApiTokenDto,
  AppDto,
  DeviceDto,
  EventDto,
  LiveActivityDto,
  OAuthClientGrantDto,
  ServiceCreatedResponse,
  ServiceDto,
  TeamDto,
} from "@hark/contracts";
import { createContext, useContext, useEffect, useRef } from "react";
import type { OncallMeResponse } from "./api";

/** Open pages in one team: every open one, and how many nobody has acknowledged. */
export interface OpenPageCount {
  open: number;
  triggered: number;
}

/**
 * Everything the dashboard screens share. The layout loads it once and keeps
 * it fresh, so moving between screens never refetches or flashes "Loading…".
 */
export interface DashboardData {
  user: { id: string; name: string; email: string; image?: string | null };
  services: ServiceDto[] | null;
  events: EventDto[] | null;
  liveActivities: LiveActivityDto[] | null;
  devices: DeviceDto[] | null;
  apiTokens: ApiTokenDto[] | null;
  apps: AppDto[] | null;
  /** `"unsupported"` when the server predates teams; team navigation stays hidden. */
  teams: TeamDto[] | "unsupported" | null;
  teamsError: string | null;
  /** `null` until loaded, or when the viewer is in no team. */
  oncall: OncallMeResponse | null;
  mcpClients: OAuthClientGrantDto[] | null;
  /** Open asks waiting across all projects (`null` until loaded or unavailable). */
  openAskCount: number | null;
  reportOpenAskCount: (count: number) => void;
  /**
   * Open pages per team as the team's own screens last saw them (every page,
   * not only the ones that paged the viewer). Teams that haven't been opened
   * in this visit fall back to `oncall.pages`.
   */
  teamOpenPages: Record<string, OpenPageCount>;
  reportTeamOpenPages: (teamId: string, count: OpenPageCount) => void;
  refresh: () => Promise<void>;
  refreshActivity: () => Promise<void>;
  refreshOncall: () => Promise<void>;
  refreshTeams: () => Promise<void>;
  /** Devices only: cheap enough to poll while a setup step waits for the iPhone. */
  refreshDevices: () => Promise<void>;
  refreshApps: () => Promise<void>;
  /** Agent tokens and MCP clients: polled while a setup step waits for an agent to connect. */
  refreshAgents: () => Promise<void>;
  refreshAsks: () => Promise<void>;
  setApps: React.Dispatch<React.SetStateAction<AppDto[] | null>>;
  setTeams: React.Dispatch<React.SetStateAction<TeamDto[] | "unsupported" | null>>;
  setApiTokens: React.Dispatch<React.SetStateAction<ApiTokenDto[] | null>>;
  setMcpClients: React.Dispatch<React.SetStateAction<OAuthClientGrantDto[] | null>>;
  /** Opens the new-service dialog; the created webhook is revealed above the screen. */
  createService: () => void;
  editService: (service: ServiceDto) => void;
  /** Shows a rotated webhook URL above the screen. */
  revealRotated: (response: ServiceCreatedResponse) => void;
}

/**
 * The viewer's own webhooks: services that notify them. A service that pages
 * a team's on-call group is that team's source and is listed there instead.
 */
export function personalWebhooks(services: ServiceDto[] | null): ServiceDto[] {
  return (services ?? []).filter((service) => !service.oncallGroup);
}

export const DashboardContext = createContext<DashboardData | null>(null);

export function useDashboard(): DashboardData {
  const value = useContext(DashboardContext);
  if (!value) throw new Error("useDashboard must be used inside the dashboard layout");
  return value;
}

/** Open pages for the viewer, unacknowledged first. */
export function openPages(oncall: OncallMeResponse | null) {
  if (!oncall) return [];
  return oncall.pages
    .filter((page) => page.status !== "resolved")
    .sort((a, b) =>
      a.status === b.status
        ? b.createdAt.localeCompare(a.createdAt)
        : a.status === "triggered"
          ? -1
          : 1,
    );
}

/** Open pages in a team: the team screens' own count when known, else the viewer's pages. */
export function teamOpenCount(
  data: Pick<DashboardData, "teamOpenPages" | "oncall">,
  teamId: string,
): OpenPageCount {
  const reported = data.teamOpenPages[teamId];
  if (reported) return reported;
  const mine = openPages(data.oncall).filter((page) => page.teamId === teamId);
  return {
    open: mine.length,
    triggered: mine.filter((page) => page.status === "triggered").length,
  };
}

// ---------------------------------------------------------------------------
// Workspace: Personal, or one team. `/dashboard` opens the one used last.
// ---------------------------------------------------------------------------

const WORKSPACE_KEY = "hark.dashboard.workspace";
export const TEAM_NAME_KEY = "hark.ui.team-names";
export const PERSONAL_WORKSPACE = "personal";

/** Drops cached team names so a prior user's team never flashes in shared browsers. */
export function clearTeamNames(): void {
  try {
    window.localStorage.removeItem(TEAM_NAME_KEY);
  } catch {
    // Ignore storage errors in private or restricted windows.
  }
}

/** The team in a dashboard path, or `null` on personal screens. */
export function teamIdFromPath(pathname: string): string | null {
  const match = /^\/dashboard\/teams\/([^/]+)/.exec(pathname);
  const id = match?.[1];
  if (!id || id === "new") return null;
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** `"personal"`, a team id, or `null` when nothing was chosen yet. */
export function readWorkspace(): string | null {
  try {
    return window.localStorage.getItem(WORKSPACE_KEY);
  } catch {
    return null;
  }
}

export function writeWorkspace(value: string): void {
  try {
    window.localStorage.setItem(WORKSPACE_KEY, value);
  } catch {
    // Private windows can refuse storage; the dashboard then opens the first team.
  }
}

/**
 * Calls `callback` every `intervalMs` while `active`, skipping hidden tabs.
 * Setup steps use it to watch for the real thing (a device, a request, a
 * join) more often than the dashboard's own 10 second refresh.
 */
export function usePoll(callback: () => unknown, active: boolean, intervalMs = 3000): void {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void latest.current();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
}
