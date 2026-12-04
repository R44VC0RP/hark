import type { TeamDto } from "@hark/contracts";
import type { ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { signOut } from "../../lib/auth";
import {
  type DashboardData,
  PERSONAL_WORKSPACE,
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
  AppsIcon,
  DocsIcon,
  NowIcon,
  OncallIcon,
  PagesIcon,
  PeopleIcon,
  PlusIcon,
  SettingsIcon,
  SourcesIcon,
} from "./icons";

/**
 * Screens that have moved to the new interface. Everything else under
 * `/dashboard` still renders in the old shell until it is converted.
 */
export function usesAppFrame(pathname: string): boolean {
  return /^\/dashboard\/teams\/[^/]+\/pages\/?$/.test(pathname);
}

const TEAM_NAME_KEY = "hark.ui.team-names";

/** Team names seen in this browser, so a screen can name its team before the team has loaded. */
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
  } catch {
    // Without storage the name shows once the team has loaded.
  }
}

/**
 * The app's frame for a team's screens, built from the UI system's shell:
 * the team switcher, the team's screens, and the account. `data` is `null`
 * while the account loads; the frame already has its final shape then, so
 * nothing moves when the data arrives.
 */
export function AppFrame({
  data,
  current,
  children,
}: {
  data: DashboardData | null;
  /** The screen's own name, the last breadcrumb. */
  current: string;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const teamId = teamIdFromPath(pathname) ?? "";
  const teams = data && Array.isArray(data.teams) ? data.teams : [];
  if (teams.length > 0) rememberTeamNames(teams);
  const team = teams.find((item) => item.id === teamId) ?? null;
  const teamName = team?.name ?? knownTeamName(teamId);
  const base = `/dashboard/teams/${encodeURIComponent(teamId)}`;
  const count = data ? teamOpenCount(data, teamId) : { open: 0, triggered: 0 };
  const noPhone = data?.devices != null && !data.devices.some((device) => device.active);
  const path = pathname.replace(/\/+$/, "");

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
      <TeamSwitcher data={data} team={team} teamName={teamName} teams={teams} />
      <div className="h-5" />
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
      <SidebarSpacer />
      {noPhone ? (
        <Card className="mb-3">
          <CardTitle>Get Hark on your iPhone</CardTitle>
          <CardText>Pages ring your iPhone. None is signed in yet.</CardText>
          <Link className={buttonStyles({ size: "sm" }, "mt-3")} to="/dashboard/setup">
            Get the app
          </Link>
        </Card>
      ) : null}
      <SidebarNav label="More">
        {item("/dashboard/setup", "Set up", <PlusIcon />)}
        {item(`${base}/settings`, "Settings", <SettingsIcon />)}
        <SidebarItem>
          <a className={sidebarLinkStyles} href="/docs">
            <SidebarLabel icon={<DocsIcon />}>Docs</SidebarLabel>
          </a>
        </SidebarItem>
      </SidebarNav>
    </>
  );

  const bar = (
    <>
      <Breadcrumbs
        items={[
          teamName ? (
            <Link key="team" to={base}>
              {teamName}
            </Link>
          ) : (
            <Skeleton className="h-4 w-32" key="team" />
          ),
          current,
        ]}
      />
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

/** The team on screen, and the way to another workspace. Rows are links, so they open in a new tab too. */
function TeamSwitcher({
  data,
  team,
  teamName,
  teams,
}: {
  data: DashboardData | null;
  team: TeamDto | null;
  teamName: string | null;
  teams: TeamDto[];
}) {
  const user = data?.user ?? null;
  const userLabel = user ? user.name || user.email : "";
  return (
    <DropdownMenu
      label="Workspaces"
      menuClassName="w-[248px]"
      trigger={(props) => (
        <button
          {...props}
          aria-label={`Workspace: ${teamName ?? "team"}. Switch workspace`}
          className="flex h-14 w-full cursor-pointer items-center gap-3 rounded-control px-2 text-left t-quick hover:bg-control"
          type="button"
        >
          {teamName ? (
            <Avatar name={teamName} shape="square" size="md" />
          ) : (
            <Skeleton className="size-9 rounded-control" />
          )}
          <span className="min-w-0 flex-1">
            {teamName ? (
              <span className="block truncate text-body font-medium text-fg">{teamName}</span>
            ) : (
              <Skeleton className="my-1 h-3.5 w-28" />
            )}
            {team ? (
              <span className="block truncate text-small text-fg-muted">
                {ROLE_LABELS[team.role]}
              </span>
            ) : (
              <Skeleton className="mt-1.5 h-3 w-14" />
            )}
          </span>
          <ChevronUpDownIcon className="shrink-0 text-fg-muted" />
        </button>
      )}
    >
      {(close) => (
        <>
          <Link
            className={menuItemStyles}
            onClick={() => {
              writeWorkspace(PERSONAL_WORKSPACE);
              close();
            }}
            role="menuitem"
            to="/dashboard"
          >
            <Avatar image={user?.image ?? null} name={userLabel} />
            <span className="min-w-0 flex-1 truncate">Personal</span>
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
