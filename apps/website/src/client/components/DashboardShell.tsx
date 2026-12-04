import type { TeamDto } from "@hark/contracts";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { signOut } from "../lib/auth";
import {
  type DashboardData,
  PERSONAL_WORKSPACE,
  readWorkspace,
  teamIdFromPath,
  teamOpenCount,
  useDashboard,
  writeWorkspace,
} from "../lib/dashboard";
import { ROLE_LABELS } from "../lib/teams";
import { PersonAvatar, TeamMark } from "./DashboardKit";
import {
  AgentsIcon,
  AppsIcon,
  CheckIcon,
  ChevronUpDownIcon,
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
} from "./dashboard/icons";
import { Brand } from "./SiteChrome";

/**
 * The signed-in app shell for `/dashboard/*`: a sidebar with a workspace
 * switcher (Personal, or one team) and that workspace's screens. Below `lg`
 * the sidebar becomes a sticky header with the switcher and a scrolling strip
 * of the same screens.
 */

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
  /** Match the path exactly (for a workspace's home). */
  end?: boolean;
  badge?: { label: string; tone: "danger" | "quiet"; title: string };
}

/** Screens that belong to neither workspace; the shell keeps showing the one used last. */
const NEUTRAL_PATHS = ["/dashboard/setup", "/dashboard/teams/new"];
const SETUP_PATH = "/dashboard/setup";

function personalNav(): NavItem[] {
  return [
    { to: "/dashboard", label: "Home", icon: <HomeIcon />, end: true },
    { to: "/dashboard/notifications", label: "Notifications", icon: <NotificationsIcon /> },
    { to: "/dashboard/agents", label: "Agents", icon: <AgentsIcon /> },
    { to: "/dashboard/apps", label: "Apps", icon: <AppsIcon /> },
    { to: "/dashboard/devices", label: "Devices", icon: <DevicesIcon /> },
  ];
}

function teamNav(teamId: string, data: DashboardData): NavItem[] {
  const base = `/dashboard/teams/${encodeURIComponent(teamId)}`;
  const count = teamOpenCount(data, teamId);
  return [
    { to: base, label: "Now", icon: <NowIcon />, end: true },
    {
      to: `${base}/pages`,
      label: "Pages",
      icon: <PagesIcon />,
      ...(count.open > 0
        ? {
            badge: {
              label: String(count.open),
              tone: count.triggered > 0 ? ("danger" as const) : ("quiet" as const),
              title:
                count.triggered > 0
                  ? `${count.triggered} not acknowledged, ${count.open} open`
                  : `${count.open} open, all acknowledged`,
            },
          }
        : {}),
    },
    { to: `${base}/oncall`, label: "On call", icon: <OncallIcon /> },
    { to: `${base}/sources`, label: "Sources", icon: <SourcesIcon /> },
    { to: `${base}/people`, label: "People", icon: <PeopleIcon /> },
    { to: `${base}/apps`, label: "Apps", icon: <AppsIcon /> },
    { to: `${base}/settings`, label: "Settings", icon: <SettingsIcon /> },
  ];
}

function isCurrent(item: NavItem, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return item.end ? path === item.to : path === item.to || path.startsWith(`${item.to}/`);
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const data = useDashboard();
  const { pathname } = useLocation();
  const teams = Array.isArray(data.teams) ? data.teams : [];
  const routeTeamId = teamIdFromPath(pathname);
  const neutral = NEUTRAL_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
  const home = pathname.replace(/\/+$/, "") === "/dashboard";

  // `/dashboard` reopens the workspace used last. The home path itself decides
  // from that value, so it never overwrites it.
  useEffect(() => {
    if (routeTeamId) writeWorkspace(routeTeamId);
    else if (!neutral && !home) writeWorkspace(PERSONAL_WORKSPACE);
  }, [routeTeamId, neutral, home]);

  const workspaceId = routeTeamId ?? (neutral ? readWorkspace() : null);
  const team =
    workspaceId && workspaceId !== PERSONAL_WORKSPACE
      ? (teams.find((item) => item.id === workspaceId) ?? null)
      : null;
  // A team path whose team hasn't loaded (or no longer exists) still gets the team's screens.
  const teamId = team?.id ?? routeTeamId;
  const items = teamId ? teamNav(teamId, data) : personalNav();
  const navLabel = team ? `${team.name} screens` : teamId ? "Team screens" : "Personal screens";

  return (
    <div className="flex min-h-dvh flex-col lg:flex-row">
      <a
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-full focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-green"
        href="#dashboard-main"
      >
        Skip to content
      </a>

      <aside className="sticky top-0 z-30 hidden h-dvh w-[15.5rem] shrink-0 flex-col border-r border-line bg-paper/55 px-3 pt-4 pb-3 backdrop-blur-xl lg:flex">
        <div className="flex h-9 items-center px-2">
          <Brand />
        </div>
        <div className="mt-4">
          <WorkspaceSwitcher data={data} team={team} teams={teams} />
        </div>
        <nav aria-label={navLabel} className="mt-4 flex min-h-0 flex-1 flex-col overflow-y-auto">
          <ul className="space-y-0.5">
            {items.map((item) => {
              const current = isCurrent(item, pathname);
              return (
                <li key={item.to}>
                  <Link
                    aria-current={current ? "page" : undefined}
                    className={`flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-[15px] transition-colors duration-150 ${
                      current
                        ? "bg-white/12 font-medium text-white"
                        : "text-ink-muted hover:bg-white/6 hover:text-white"
                    }`}
                    to={item.to}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.badge ? <NavBadge badge={item.badge} /> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="mt-3 space-y-0.5 border-t border-line pt-3">
          <Link
            aria-current={pathname.startsWith(SETUP_PATH) ? "page" : undefined}
            className={`flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-[15px] transition-colors duration-150 ${
              pathname.startsWith(SETUP_PATH)
                ? "bg-white/12 font-medium text-white"
                : "text-ink-muted hover:bg-white/6 hover:text-white"
            }`}
            to={SETUP_PATH}
          >
            <PlusIcon />
            Set up something new
          </Link>
          <Link
            className="flex h-9 items-center gap-2.5 rounded-xl px-2.5 text-[15px] text-ink-muted transition-colors duration-150 hover:bg-white/6 hover:text-white"
            to="/docs"
          >
            <DocsIcon />
            Docs
          </Link>
          <AccountMenu placement="sidebar" />
        </div>
      </aside>

      <div className="sticky top-0 z-40 border-b border-line bg-paper/80 backdrop-blur-xl backdrop-saturate-150 lg:hidden">
        <div className="flex h-14 items-center gap-2.5 px-4 sm:px-6">
          <Brand />
          <div className="ml-1 min-w-0 flex-1">
            <WorkspaceSwitcher compact data={data} team={team} teams={teams} />
          </div>
          <Link
            aria-label="Set up something new"
            className="grid size-9 shrink-0 place-items-center rounded-full text-ink-muted transition-colors hover:bg-surface-hover hover:text-white"
            title="Set up something new"
            to={SETUP_PATH}
          >
            <PlusIcon />
          </Link>
          <AccountMenu placement="header" />
        </div>
        <NavStrip items={items} label={navLabel} pathname={pathname} />
      </div>

      <main
        className="mx-auto w-full max-w-[70rem] min-w-0 flex-1 px-4 pt-7 pb-24 sm:px-6 lg:px-10 lg:pt-10"
        id="dashboard-main"
      >
        {children}
      </main>
    </div>
  );
}

function NavBadge({ badge }: { badge: NonNullable<NavItem["badge"]> }) {
  return (
    <span
      className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[12px] leading-none font-medium tabular-nums ${
        badge.tone === "danger" ? "bg-danger-strong text-white" : "bg-white/14 text-ink"
      }`}
      title={badge.title}
    >
      {badge.label}
      <span className="sr-only"> ({badge.title})</span>
    </span>
  );
}

/** Closes a popover on outside press or Escape, returning focus to its button on Escape. */
function useDismiss(
  open: boolean,
  close: () => void,
  rootRef: React.RefObject<HTMLElement | null>,
  buttonRef: React.RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close, rootRef, buttonRef]);
}

const menuRow =
  "flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-2.5 py-1.5 text-left text-[15px] text-ink transition-colors hover:bg-surface-hover hover:text-white";

/**
 * Switches between Personal and each team. Rows are plain links, so the
 * browser's own link behaviour (new tab, copy address) keeps working.
 */
function WorkspaceSwitcher({
  data,
  team,
  teams,
  compact = false,
}: {
  data: DashboardData;
  team: TeamDto | null;
  teams: TeamDto[];
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef, buttonRef);

  const { user } = data;
  const userLabel = user.name || user.email;
  // Pages nobody has acknowledged in a workspace other than the one on screen.
  const elsewhere = teams.some(
    (item) => item.id !== team?.id && teamOpenCount(data, item.id).triggered > 0,
  );

  return (
    <div className="relative" ref={rootRef}>
      <button
        aria-controls={menuId}
        aria-expanded={open}
        aria-label={`Workspace: ${team ? team.name : "Personal"}. Switch workspace`}
        className={`flex w-full items-center gap-2.5 rounded-2xl border border-line bg-white/[0.05] text-left transition-colors hover:bg-white/[0.09] ${
          compact ? "h-10 px-2" : "h-[3.25rem] px-2.5"
        }`}
        onClick={() => setOpen((value) => !value)}
        ref={buttonRef}
        type="button"
      >
        {team ? (
          <TeamMark name={team.name} size="sm" />
        ) : (
          <PersonAvatar person={{ name: userLabel, image: user.image ?? null }} size="sm" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] leading-5 font-medium text-white">
            {team ? team.name : compact ? "Personal" : userLabel}
          </span>
          {compact ? null : (
            <span className="block truncate text-[12px] leading-4 text-ink-faint">
              {team ? ROLE_LABELS[team.role] : "Personal"}
            </span>
          )}
        </span>
        {elsewhere ? (
          <span className="size-2 shrink-0 rounded-full bg-danger-strong ring-2 ring-paper">
            <span className="sr-only">Pages not acknowledged in another team</span>
          </span>
        ) : null}
        <span className="text-ink-faint">
          <ChevronUpDownIcon />
        </span>
      </button>
      {open ? (
        <div
          className="hark-glass hark-glass-strong absolute top-[calc(100%+8px)] left-0 z-50 w-[min(19rem,calc(100vw-2rem))] rounded-3xl bg-[rgb(7_54_45/0.97)] p-2"
          id={menuId}
        >
          <ul>
            <li>
              <Link
                aria-current={team ? undefined : "true"}
                className={menuRow}
                onClick={() => {
                  writeWorkspace(PERSONAL_WORKSPACE);
                  close();
                }}
                to="/dashboard"
              >
                <PersonAvatar person={{ name: userLabel, image: user.image ?? null }} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate leading-5 font-medium text-white">Personal</span>
                  <span className="block truncate text-[12px] leading-4 text-ink-faint">
                    Your notifications, agents, apps and iPhone
                  </span>
                </span>
                {team ? null : <CheckIcon />}
              </Link>
            </li>
            {teams.map((item) => {
              const count = teamOpenCount(data, item.id);
              return (
                <li key={item.id}>
                  <Link
                    aria-current={item.id === team?.id ? "true" : undefined}
                    className={menuRow}
                    onClick={() => {
                      writeWorkspace(item.id);
                      close();
                    }}
                    to={`/dashboard/teams/${encodeURIComponent(item.id)}`}
                  >
                    <TeamMark name={item.name} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate leading-5 font-medium text-white">
                        {item.name}
                      </span>
                      <span className="block truncate text-[12px] leading-4 text-ink-faint">
                        {ROLE_LABELS[item.role]} · {item.memberCount}{" "}
                        {item.memberCount === 1 ? "person" : "people"}
                      </span>
                    </span>
                    {count.open > 0 ? (
                      <NavBadge
                        badge={{
                          label: String(count.open),
                          tone: count.triggered > 0 ? "danger" : "quiet",
                          title:
                            count.triggered > 0
                              ? `${count.triggered} not acknowledged`
                              : `${count.open} open, all acknowledged`,
                        }}
                      />
                    ) : null}
                    {item.id === team?.id ? <CheckIcon /> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
          {data.teams === "unsupported" ? null : (
            <div className="mt-1.5 border-t border-line pt-1.5">
              <Link
                className={`${menuRow} text-ink-muted`}
                onClick={close}
                to="/dashboard/teams/new"
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-dashed border-line-strong">
                  <PlusIcon />
                </span>
                New team
              </Link>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** The signed-in person, with Docs (on phones) and Sign out. */
function AccountMenu({ placement }: { placement: "sidebar" | "header" }) {
  const { user } = useDashboard();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef, buttonRef);
  const label = user.name || user.email;
  const avatar = <PersonAvatar person={{ name: label, image: user.image ?? null }} size="sm" />;

  return (
    <div className="relative" ref={rootRef}>
      {placement === "sidebar" ? (
        <button
          aria-controls={menuId}
          aria-expanded={open}
          aria-label={`Account: ${user.email}`}
          className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-left transition-colors hover:bg-white/6"
          onClick={() => setOpen((value) => !value)}
          ref={buttonRef}
          type="button"
        >
          {avatar}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] leading-[18px] text-white">{label}</span>
            {user.name ? (
              <span className="block truncate text-[12px] leading-4 text-ink-faint">
                {user.email}
              </span>
            ) : null}
          </span>
        </button>
      ) : (
        <button
          aria-controls={menuId}
          aria-expanded={open}
          aria-label={`Account: ${user.email}`}
          className="grid size-9 shrink-0 place-items-center rounded-full transition-colors hover:bg-surface-hover"
          onClick={() => setOpen((value) => !value)}
          ref={buttonRef}
          type="button"
        >
          {avatar}
        </button>
      )}
      {open ? (
        <div
          className={`hark-glass hark-glass-strong absolute z-50 w-64 rounded-3xl bg-[rgb(7_54_45/0.97)] p-2 ${
            placement === "sidebar"
              ? "bottom-[calc(100%+8px)] left-0"
              : "top-[calc(100%+10px)] right-0"
          }`}
          id={menuId}
        >
          <div className="px-2.5 pt-2 pb-2.5">
            {user.name ? <p className="truncate font-medium text-white">{user.name}</p> : null}
            <p className="truncate text-sm text-ink-faint">{user.email}</p>
          </div>
          <div className="border-t border-line pt-1.5">
            {placement === "header" ? (
              <Link className={menuRow} onClick={close} to="/docs">
                Docs
              </Link>
            ) : null}
            <button
              className={menuRow}
              onClick={() => void signOut().then(() => navigate("/"))}
              type="button"
            >
              Sign out
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The current workspace's screens as a scrolling strip, for widths without
 * the sidebar. The underline slides between screens (instantly under reduced
 * motion) and the current one is kept in view.
 */
function NavStrip({
  items,
  label,
  pathname,
}: {
  items: NavItem[];
  label: string;
  pathname: string;
}) {
  const current = items.find((item) => isCurrent(item, pathname))?.to ?? null;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const linkRefs = useRef(new Map<string, HTMLAnchorElement>());
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);
  // Fade an edge only while more screens are hidden past it.
  const [edges, setEdges] = useState({ start: false, end: false });
  const updateEdges = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const max = scroller.scrollWidth - scroller.clientWidth;
    setEdges({ start: scroller.scrollLeft > 2, end: scroller.scrollLeft < max - 2 });
  }, []);
  const itemKey = items.map((item) => `${item.to}:${item.badge?.label ?? ""}`).join("|");

  // biome-ignore lint/correctness/useExhaustiveDependencies: itemKey re-measures when the screens or their badges change
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const measure = () => {
      const link = current ? linkRefs.current.get(current) : undefined;
      setIndicator(link ? { left: link.offsetLeft, width: link.offsetWidth } : null);
      updateEdges();
    };
    measure();
    const link = current ? linkRefs.current.get(current) : undefined;
    if (scroller && link) {
      const target = link.offsetLeft - (scroller.clientWidth - link.offsetWidth) / 2;
      scroller.scrollTo({ left: Math.max(0, target) });
      updateEdges();
    }
    const observer = new ResizeObserver(measure);
    if (scroller) observer.observe(scroller);
    // Inter Tight loads after first paint and changes the link widths.
    void document.fonts?.ready.then(measure);
    return () => observer.disconnect();
  }, [current, itemKey, updateEdges]);

  return (
    <div
      className="overflow-x-auto px-2 [scrollbar-width:none] sm:px-4 [&::-webkit-scrollbar]:hidden"
      onScroll={updateEdges}
      ref={scrollerRef}
      style={
        edges.start || edges.end
          ? {
              maskImage: `linear-gradient(to right, ${edges.start ? "transparent, #000 32px" : "#000"}, ${edges.end ? "#000 calc(100% - 32px), transparent" : "#000"})`,
            }
          : undefined
      }
    >
      <nav aria-label={label} className="relative flex w-max gap-0.5">
        {items.map((item) => {
          const isCurrentItem = item.to === current;
          return (
            <Link
              aria-current={isCurrentItem ? "page" : undefined}
              className={`relative flex h-11 items-center gap-1.5 rounded-lg px-2.5 text-[15px] whitespace-nowrap transition-colors duration-150 focus-visible:-outline-offset-2 ${
                isCurrentItem ? "font-medium text-white" : "text-ink-muted hover:text-white"
              }`}
              key={item.to}
              ref={(element) => {
                if (element) linkRefs.current.set(item.to, element);
                else linkRefs.current.delete(item.to);
              }}
              to={item.to}
            >
              {item.label}
              {item.badge ? <NavBadge badge={item.badge} /> : null}
            </Link>
          );
        })}
        {indicator ? (
          <span
            aria-hidden="true"
            className="absolute bottom-0 left-0 h-0.5 rounded-full bg-white transition-[transform,width] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
            style={{
              width: indicator.width - 16,
              transform: `translateX(${indicator.left + 8}px)`,
            }}
          />
        ) : null}
      </nav>
    </div>
  );
}
