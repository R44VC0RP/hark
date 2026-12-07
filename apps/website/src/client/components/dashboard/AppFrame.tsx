import type { TeamDto } from "@hark/contracts";
import { type ReactNode, useEffect } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { signOut } from "../../lib/auth";
import {
  type DashboardData,
  PERSONAL_WORKSPACE,
  TEAM_NAME_KEY,
  teamIdFromPath,
  teamOpenCount,
  writeWorkspace,
} from "../../lib/dashboard";
import { ROLE_LABELS } from "../../lib/teams";
import {
  AppShell,
  Avatar,
  avatarButtonStyles,
  BarSpacer,
  Breadcrumbs,
  buttonStyles,
  Card,
  CardText,
  CardTitle,
  CheckIcon,
  ChevronUpDownIcon,
  Count,
  cn,
  DropdownMenu,
  MenuDivider,
  menuItemStyles,
  SidebarDivider,
  SidebarItem,
  SidebarLabel,
  SidebarNav,
  SidebarSpacer,
  Skeleton,
  StatusDot,
  sidebarLinkStyles,
} from "../../ui";
import {
  AgentsIcon,
  AppsIcon,
  DevicesIcon,
  DocsIcon,
  HomeIcon,
  NotificationsIcon,
  NowIcon,
  OncallIcon,
  PagesIcon,
  PeopleIcon,
  PlusIcon,
  SettingsIcon,
  SourcesIcon,
} from "./icons";

/** Stacked review cards glyph matching the 16px sidebar icon set. */
function AsksIcon() {
  return (
    <svg
      aria-hidden="true"
      className="hi size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
      viewBox="0 0 16 16"
    >
      <path d="M4.2 2.6h7.6a1.4 1.4 0 0 1 1.4 1.4v.6H2.8V4a1.4 1.4 0 0 1 1.4-1.4Z" />
      <rect height="8.5" rx="1.6" width="12" x="2" y="5" />
      <path d="M5.5 9.2h5" />
    </svg>
  );
}

/** Alarm clock glyph matching the 16px sidebar icon set. */
export function AlarmsIcon({ className }: { className?: string } = {}) {
  return (
    <svg
      aria-hidden="true"
      className={cn("hi size-4 shrink-0", className)}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.4"
      viewBox="0 0 16 16"
    >
      <circle cx="8" cy="8.6" r="4.9" />
      <path d="M8 6.2v2.6l1.7 1.1" />
      <path d="M2.4 4.5 4.5 2.4" />
      <path d="M13.6 4.5 11.5 2.4" />
      <path d="M4.6 12.2 3.4 13.6" />
      <path d="M11.4 12.2l1.2 1.4" />
    </svg>
  );
}

const INLINE_PHONE_PERSONAL_ROUTES = new Set([
  "/dashboard",
  "/dashboard/setup",
  "/dashboard/setup/webhook",
  "/dashboard/setup/agent",
  "/dashboard/setup/app",
  "/dashboard/devices",
]);

function hasInlinePhoneStrip(path: string, isTeam: boolean, base: string): boolean {
  if (isTeam) return path === base || path === `${base}/people`;
  return INLINE_PHONE_PERSONAL_ROUTES.has(path);
}

function knownTeamName(teamId: string): string | null {
  try {
    const names = JSON.parse(window.localStorage.getItem(TEAM_NAME_KEY) ?? "{}") as Record<
      string,
      string
    >;
    return names[teamId] ?? null;
  } catch {
    return null;
  }
}

function rememberTeamNames(teams: TeamDto[]): void {
  try {
    window.localStorage.setItem(
      TEAM_NAME_KEY,
      JSON.stringify(Object.fromEntries(teams.map((team) => [team.id, team.name]))),
    );
  } catch {}
}

function teamBreadcrumbs(pathname: string, base: string, teamName: string | null): ReactNode[] {
  const root = teamName ? (
    <Link key="team" to={base}>
      {teamName}
    </Link>
  ) : (
    <Skeleton className="h-4 w-32" key="team" />
  );
  const rest = pathname.replace(/\/+$/, "").slice(base.length).replace(/^\/+/, "");
  if (!rest) return [root, "Now"];
  const [section, detail] = rest.split("/");
  const labels: Record<string, string> = {
    pages: "Pages",
    oncall: "On call",
    sources: "Sources",
    people: "People",
    apps: "Apps",
    settings: "Settings",
  };
  const label = (section && labels[section]) ?? "Overview";
  if (detail && section && labels[section]) {
    return [
      root,
      <Link key={section} to={`${base}/${section}`}>
        {label}
      </Link>,
      section === "pages" ? "Page" : section === "oncall" ? "Group" : "Source",
    ];
  }
  return [root, label];
}

function personalBreadcrumbs(pathname: string): ReactNode[] {
  const path = pathname.replace(/\/+$/, "");
  const root = (
    <Link key="personal" to="/dashboard">
      Personal
    </Link>
  );
  if (path === "/dashboard") return [root, "Home"];
  const rest = path.slice("/dashboard/".length);
  const [section, sub] = rest.split("/");
  if (section === "setup") {
    const setupLabels: Record<string, string> = {
      webhook: "Webhook",
      agent: "Agent",
      app: "App",
      oncall: "On-call paging",
    };
    if (sub && setupLabels[sub]) {
      return [
        root,
        <Link key="setup" to="/dashboard/setup">
          Set up
        </Link>,
        setupLabels[sub],
      ];
    }
    return [root, "Set up"];
  }
  const labels: Record<string, string> = {
    asks: "Asks",
    alarms: "Alarms",
    notifications: "Notifications",
    agents: "Agents",
    apps: "Apps",
    devices: "Devices",
  };
  return [root, (section && labels[section]) ?? "Dashboard"];
}

/**
 * The unified dashboard frame (sidebar shell + inset content well) for both
 * team workspaces and the personal workspace. `data` may be `null` while the
 * session loads so the frame lays out immediately with zero shift.
 */
export function AppFrame({ data, children }: { data: DashboardData | null; children: ReactNode }) {
  const { pathname } = useLocation();
  const teamId = teamIdFromPath(pathname);
  const isTeam = Boolean(teamId);
  const teamList = data && Array.isArray(data.teams) ? data.teams : null;
  const teams = teamList ?? [];
  useEffect(() => {
    if (teamList && teamList.length > 0) rememberTeamNames(teamList);
  }, [teamList]);
  const team = teamId ? (teams.find((item) => item.id === teamId) ?? null) : null;
  const teamName = teamId ? (team?.name ?? knownTeamName(teamId)) : null;
  const base = teamId ? `/dashboard/teams/${encodeURIComponent(teamId)}` : "/dashboard";
  const count = data && teamId ? teamOpenCount(data, teamId) : { open: 0, triggered: 0 };
  const openAsks = data?.openAskCount ?? 0;
  const noPhone = data?.devices != null && !data.devices.some((device) => device.active);
  const signedOutPhone = noPhone && (data?.devices?.length ?? 0) > 0;
  const path = pathname.replace(/\/+$/, "");
  const showSidebarPhoneCard = noPhone && !hasInlinePhoneStrip(path, isTeam, base);

  const item = (to: string, label: string, icon: ReactNode, trailing?: ReactNode, end = false) => (
    <SidebarItem key={to}>
      <Link
        aria-current={
          (end ? path === to : path === to || path.startsWith(`${to}/`)) ? "page" : undefined
        }
        className={sidebarLinkStyles}
        to={to}
      >
        <SidebarLabel icon={icon} trailing={trailing}>
          {label}
        </SidebarLabel>
      </Link>
    </SidebarItem>
  );

  const sidebar = (
    <>
      <WorkspaceSwitcher
        data={data}
        isTeam={isTeam}
        team={team}
        teamName={teamName}
        teams={teams}
      />
      <div className="h-5" />
      {isTeam ? (
        <SidebarNav label={teamName ? `${teamName} screens` : "Team screens"}>
          {item(base, "Now", <NowIcon />, undefined, true)}
          {item(
            `${base}/pages`,
            "Pages",
            <PagesIcon />,
            count.open > 0 ? (
              <span className="flex items-center gap-2">
                {count.triggered > 0 ? <StatusDot tone="critical" /> : null}
                <Count value={count.open} />
                <span className="sr-only">
                  {count.triggered > 0
                    ? `${count.triggered} not acknowledged, ${count.open} open`
                    : `${count.open} open, all acknowledged`}
                </span>
              </span>
            ) : undefined,
          )}
          {item(`${base}/oncall`, "On call", <OncallIcon />)}
          <SidebarDivider />
          {item(`${base}/sources`, "Sources", <SourcesIcon />)}
          {item(`${base}/people`, "People", <PeopleIcon />)}
          {item(`${base}/apps`, "Apps", <AppsIcon />)}
        </SidebarNav>
      ) : (
        <SidebarNav label="Personal screens">
          {item("/dashboard", "Home", <HomeIcon />, undefined, true)}
          {item(
            "/dashboard/asks",
            "Asks",
            <AsksIcon />,
            openAsks > 0 ? (
              <span className="flex items-center gap-2">
                <Count value={openAsks} />
                <span className="sr-only">{`${openAsks} open`}</span>
              </span>
            ) : undefined,
          )}
          {item("/dashboard/alarms", "Alarms", <AlarmsIcon />)}
          {item("/dashboard/notifications", "Notifications", <NotificationsIcon />)}
          {item("/dashboard/agents", "Agents", <AgentsIcon />)}
          <SidebarDivider />
          {item("/dashboard/apps", "Apps", <AppsIcon />)}
          {item("/dashboard/devices", "Devices", <DevicesIcon />)}
        </SidebarNav>
      )}
      <SidebarSpacer />
      {showSidebarPhoneCard ? (
        <Card className="mb-3">
          <CardTitle>
            {signedOutPhone ? "Sign in on your iPhone" : "Get Sidetone on your iPhone"}
          </CardTitle>
          <CardText>
            {signedOutPhone
              ? "Your iPhone is signed out. Open Sidetone and sign in again."
              : isTeam
                ? "Pages ring your iPhone. None is signed in yet."
                : "Notifications arrive on your iPhone. None is signed in yet."}
          </CardText>
          <Link
            className={buttonStyles({ size: "sm" }, "mt-3")}
            to={signedOutPhone ? "/dashboard/devices" : "/dashboard/setup"}
          >
            {signedOutPhone ? "View devices" : "Get the app"}
          </Link>
        </Card>
      ) : null}
      <SidebarNav label="More">
        {item("/dashboard/setup", "Set up", <PlusIcon />)}
        {isTeam ? item(`${base}/settings`, "Settings", <SettingsIcon />) : null}
        <SidebarItem>
          <a className={sidebarLinkStyles} href="/docs">
            <SidebarLabel icon={<DocsIcon />}>Docs</SidebarLabel>
          </a>
        </SidebarItem>
      </SidebarNav>
      <div className="mt-3 flex items-center gap-2 border-t border-edge px-2.5 pt-3 text-micro text-fg-muted">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-brand" />
        <a className="font-medium text-fg-muted t-quick hover:text-fg" href="/">
          Sidetone
        </a>
      </div>
    </>
  );

  const crumbs = isTeam ? teamBreadcrumbs(pathname, base, teamName) : personalBreadcrumbs(pathname);

  const bar = (
    <>
      <Breadcrumbs items={crumbs} />
      <BarSpacer />
      <AccountMenu data={data} />
    </>
  );

  return (
    <AppShell bar={bar} sidebar={sidebar}>
      {children}
    </AppShell>
  );
}

function WorkspaceSwitcher({
  data,
  isTeam,
  team,
  teamName,
  teams,
}: {
  data: DashboardData | null;
  isTeam: boolean;
  team: TeamDto | null;
  teamName: string | null;
  teams: TeamDto[];
}) {
  const user = data?.user ?? null;
  const userLabel = user ? user.name || user.email : "";
  const title = isTeam ? teamName : user ? "Personal" : null;
  const subtitle = isTeam ? (team ? ROLE_LABELS[team.role] : null) : user ? user.email : null;

  return (
    <DropdownMenu
      label="Workspaces"
      menuClassName="w-[248px]"
      trigger={(props) => (
        <button
          {...props}
          aria-label={`Workspace: ${title ?? "loading"}. Switch workspace`}
          className="flex h-14 w-full cursor-pointer items-center gap-3 rounded-control px-2 text-left t-quick hover:bg-control"
          type="button"
        >
          {isTeam ? (
            teamName ? (
              <Avatar name={teamName} shape="square" size="md" />
            ) : (
              <Skeleton className="size-9 rounded-control" />
            )
          ) : user ? (
            <Avatar image={user.image ?? null} name={userLabel} shape="square" size="md" />
          ) : (
            <Skeleton className="size-9 rounded-control" />
          )}
          <span className="min-w-0 flex-1">
            {title ? (
              <span className="block truncate text-body font-medium text-fg">{title}</span>
            ) : (
              <Skeleton className="my-1 h-3.5 w-28" />
            )}
            {subtitle ? (
              <span className="block truncate text-small text-fg-muted">{subtitle}</span>
            ) : (
              <Skeleton className="mt-1.5 h-3 w-20" />
            )}
          </span>
          <ChevronUpDownIcon className="shrink-0 text-fg-muted" />
        </button>
      )}
    >
      {(close) => (
        <>
          <Link
            aria-current={!isTeam ? "true" : undefined}
            className={menuItemStyles}
            onClick={() => {
              writeWorkspace(PERSONAL_WORKSPACE);
              close();
            }}
            role="menuitem"
            to="/dashboard"
          >
            <Avatar image={user?.image ?? null} name={userLabel || "P"} />
            <span className="min-w-0 flex-1 truncate">Personal</span>
            {!isTeam ? <CheckIcon className="shrink-0 text-fg-muted" /> : null}
          </Link>
          {teams.map((item) => {
            const open = data ? teamOpenCount(data, item.id) : { open: 0, triggered: 0 };
            return (
              <Link
                aria-current={item.id === team?.id ? "true" : undefined}
                className={menuItemStyles}
                key={item.id}
                onClick={() => {
                  writeWorkspace(item.id);
                  close();
                }}
                role="menuitem"
                to={`/dashboard/teams/${encodeURIComponent(item.id)}`}
              >
                <Avatar name={item.name} shape="square" />
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {open.triggered > 0 ? <StatusDot tone="critical" /> : null}
                {open.open > 0 ? <Count value={open.open} /> : null}
                {item.id === team?.id ? <CheckIcon className="shrink-0 text-fg-muted" /> : null}
              </Link>
            );
          })}
          <MenuDivider />
          <Link
            className={menuItemStyles}
            onClick={close}
            role="menuitem"
            to="/dashboard/setup/oncall?new=1"
          >
            <span className="grid size-6 shrink-0 place-items-center text-fg-muted">
              <PlusIcon />
            </span>
            New team
          </Link>
        </>
      )}
    </DropdownMenu>
  );
}

/** Who is signed in, and the way out. */
function AccountMenu({ data }: { data: DashboardData | null }) {
  const navigate = useNavigate();
  const user = data?.user ?? null;
  if (!user) return <Skeleton className="size-7" round />;
  const label = user.name || user.email;
  return (
    <DropdownMenu
      align="end"
      label="Account"
      menuClassName="w-60"
      trigger={(props) => (
        <button
          {...props}
          aria-label={`Account: ${user.email}`}
          className={cn(avatarButtonStyles, "size-7")}
          type="button"
        >
          <Avatar image={user.image ?? null} name={label} />
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="px-2.5 py-1.5">
            {user.name ? (
              <p className="truncate text-body font-medium text-fg">{user.name}</p>
            ) : null}
            <p className="truncate text-small text-fg-muted">{user.email}</p>
          </div>
          <MenuDivider />
          <button
            className={menuItemStyles}
            onClick={() => {
              close();
              void signOut().then(() => navigate("/"));
            }}
            role="menuitem"
            type="button"
          >
            Sign out
          </button>
        </>
      )}
    </DropdownMenu>
  );
}
