import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { cn } from "./cn";
import { useModalFocus } from "./focus";
import { IconButton } from "./IconButton";
import { SidebarIcon } from "./icons";

const COLLAPSED_KEY = "hark.ui.sidebar";
const DESKTOP_QUERY = "(min-width: 1024px)";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "closed";
  } catch {
    return false;
  }
}

function readIsDesktop(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia(DESKTOP_QUERY).matches;
}

/**
 * The frame of every screen: the sidebar on the shell, and the content well
 * pressed into it. The well is the only thing that scrolls, and it keeps its
 * scrollbar gutter, so nothing moves sideways as content comes and goes.
 *
 * From 1024px up the sidebar sits beside the well and the top bar's button
 * folds it away. Below that the well goes edge to edge and the same button
 * opens the sidebar as a sheet over it.
 */
export function AppShell({
  sidebar,
  bar,
  children,
}: {
  /** Sidebar contents: see the Sidebar* parts. */
  sidebar: ReactNode;
  /** What sits in the top bar after the sidebar button: breadcrumbs, then anything pushed right. */
  bar: ReactNode;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [sheet, setSheet] = useState(false);
  const [isDesktop, setIsDesktop] = useState(readIsDesktop);
  const { pathname, hash } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const prevPathRef = useRef(pathname);
  const closeSheet = useCallback(() => setSheet(false), []);

  // The document takes the shell's colour, font and focus ring while a screen of this system is on it.
  useLayoutEffect(() => {
    const element = document.documentElement;
    element.dataset.ui = "dark";
    return () => {
      delete element.dataset.ui;
    };
  }, []);

  // Close the mobile sheet automatically when resizing up to desktop so focus is never trapped.
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    const sync = () => {
      setIsDesktop(mq.matches);
      if (mq.matches) setSheet(false);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // Close the mobile drawer and reset main scroll position on route changes (including Back/Forward).
  useEffect(() => {
    if (prevPathRef.current === pathname) return;
    prevPathRef.current = pathname;
    setSheet(false);
    if (mainRef.current && !hash) {
      mainRef.current.scrollTop = 0;
    }
  }, [pathname, hash]);

  const toggle = useCallback(() => {
    if (window.matchMedia(DESKTOP_QUERY).matches) {
      setCollapsed((value) => {
        try {
          window.localStorage.setItem(COLLAPSED_KEY, value ? "open" : "closed");
        } catch {
          // Without storage the choice lasts for this visit.
        }
        return !value;
      });
    } else {
      setSheet((value) => !value);
    }
  }, []);

  const sidebarExpanded = isDesktop ? !collapsed : sheet;

  return (
    <div
      className={cn(
        "grid h-dvh grid-cols-[minmax(0,1fr)] bg-shell font-ui text-body text-fg t-move lg:[transition-property:grid-template-columns]",
        collapsed ? "lg:grid-cols-[0px_minmax(0,1fr)]" : "lg:grid-cols-[280px_minmax(0,1fr)]",
      )}
      data-ui="dark"
    >
      <a
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-control focus:bg-primary focus:px-3 focus:py-2 focus:text-small focus:font-medium focus:text-primary-fg"
        href="#app-main"
      >
        Skip to content
      </a>

      <aside
        aria-label="Sidebar"
        className={cn("hidden min-h-0 min-w-0 overflow-hidden lg:block", collapsed && "invisible")}
      >
        <div className="flex h-full w-[280px] flex-col overflow-y-auto overscroll-contain px-4 pt-4 pb-3 [scrollbar-width:thin] [scrollbar-color:var(--ui-edge-strong)_transparent]">
          {sidebar}
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-col lg:py-2 lg:pr-2">
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col bg-well lg:rounded-well lg:sunk",
            collapsed && "lg:ml-2",
          )}
        >
          <header className="flex h-14 shrink-0 items-center gap-2 px-4 lg:px-6">
            <IconButton
              aria-expanded={sidebarExpanded}
              icon={<SidebarIcon />}
              label={sidebarExpanded ? "Hide the sidebar" : "Show the sidebar"}
              onClick={toggle}
              size="sm"
            />
            {bar}
          </header>
          <main
            className="scroll-area min-h-0 flex-1 px-4 pb-8 lg:px-8"
            data-focus="container"
            id="app-main"
            ref={mainRef}
            tabIndex={-1}
          >
            {children}
          </main>
        </div>
      </div>

      {sheet ? <SidebarSheet onClose={closeSheet}>{sidebar}</SidebarSheet> : null}
    </div>
  );
}

/** The sidebar over the page, below 1024px. It closes on Escape, on a press outside and on navigation. */
function SidebarSheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, { onEscape: onClose });
  useEffect(() => {
    panel.current?.focus();
  }, []);

  return (
    <div className="fixed inset-0 z-40 lg:hidden">
      <button
        aria-hidden="true"
        className="fade-in absolute inset-0 cursor-default bg-scrim"
        onClick={onClose}
        tabIndex={-1}
        type="button"
      />
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: following a link inside closes the sheet; keys reach the links themselves */}
      <div
        aria-label="Sidebar"
        aria-modal="true"
        className="sheet-in absolute inset-y-0 left-0 flex w-[280px] max-w-[85vw] flex-col overflow-y-auto overscroll-contain border-r border-edge-strong bg-shell px-4 pt-4 pb-3 shadow-float outline-none [scrollbar-width:thin] [scrollbar-color:var(--ui-edge-strong)_transparent]"
        data-focus="container"
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a")) onClose();
        }}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}

/** A thin line between groups of items inside a `SidebarNav`. */
export function SidebarDivider() {
  return <li aria-hidden="true" className="my-3 border-t border-edge" />;
}

/** Pushes what follows to the bottom of the sidebar. */
export function SidebarSpacer() {
  return <div className="min-h-3 flex-1" />;
}

/**
 * A group of navigation items with one highlight that slides to the current
 * one. Items are links supplied by the caller (`SidebarItem`), so the browser's
 * own link behaviour keeps working.
 */
export function SidebarNav({ label, children }: { label: string; children: ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  const [mark, setMark] = useState<{ top: number; height: number } | null>(null);
  const [placed, setPlaced] = useState(false);

  // Runs after every render: the current item is whichever link says so.
  useLayoutEffect(() => {
    const current = list.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const item = current?.closest("li");
    const next = item ? { top: item.offsetTop, height: item.offsetHeight } : null;
    setMark((previous) =>
      previous?.top === next?.top && previous?.height === next?.height ? previous : next,
    );
  });
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <nav aria-label={label}>
      <ul className="relative flex flex-col gap-0.5" ref={list}>
        {mark ? (
          <li
            aria-hidden="true"
            className={cn(
              "raised pointer-events-none absolute inset-x-0 top-0 rounded-control",
              placed && "t-move",
            )}
            style={{ height: mark.height, translate: `0 ${mark.top}px` }}
          />
        ) : null}
        {children}
      </ul>
    </nav>
  );
}

/** Classes for the link inside a `SidebarItem`. */
export const sidebarLinkStyles =
  "relative flex h-10 items-center gap-3 rounded-control px-3 text-body font-medium text-fg-muted t-quick hover:text-fg aria-[current=page]:text-fg";

/** One navigation row. `children` is the caller's link, styled with `sidebarLinkStyles`. */
export function SidebarItem({ children }: { children: ReactNode }) {
  return <li className="relative">{children}</li>;
}

/** The inside of a sidebar link: an icon, the label, and whatever trails it (a count). */
export function SidebarLabel({
  icon,
  children,
  trailing,
}: {
  icon: ReactNode;
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <>
      <span className="grid size-5 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing}
    </>
  );
}

/** Pushes the rest of the top bar to the right. */
export function BarSpacer() {
  return <div className="min-w-2 flex-1" />;
}
