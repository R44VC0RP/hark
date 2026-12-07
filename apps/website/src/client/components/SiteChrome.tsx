import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { signInWithApple, signInWithGoogle, useSession } from "../lib/auth";
import { toggleSiteTheme } from "../lib/theme";
import { AppleButton } from "./AppleButton";
import { GoogleButton } from "./GoogleButton";

export const APP_STORE_URL =
  "https://apps.apple.com/us/app/hark-developer-notifications/id6794121509";

/** Public TestFlight beta, for builds still waiting on App Store review. */
export const TESTFLIGHT_URL = "https://testflight.apple.com/join/PjCnKETB";

/**
 * Where download links point. Switch to TESTFLIGHT_URL while a new build
 * waits for App Store review.
 */
export const IOS_DOWNLOAD_URL = APP_STORE_URL;

/** Shared page column: left-aligned content in a 48rem measure. */
export const PAGE_COLUMN = "mx-auto w-full max-w-3xl px-6";

/**
 * The public site's header frame. Every public page uses the same one, so
 * the logo and links stay exactly in place when moving between pages.
 */
export const SITE_FRAME = "mx-auto w-full max-w-6xl px-6";

const navLink = "text-ink-muted transition-colors duration-150 hover:text-white";

/**
 * The Sidetone mark, linking home. On the homepage itself (where the link would
 * go nowhere) it flips the Halloween theme instead, with a bat swarm.
 */
export function Brand() {
  const { pathname } = useLocation();
  const onHome = pathname === "/";
  return (
    <Link
      className="flex items-center gap-[9px] text-[17px] font-medium text-white"
      onClick={(event) => {
        if (!onHome || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) {
          return;
        }
        event.preventDefault();
        toggleSiteTheme();
      }}
      to="/"
    >
      {/* The app icon's mark: a white tile with a mint notification badge. */}
      <span aria-hidden="true" className="relative size-[18px] rounded-[5px] bg-white">
        <span className="absolute -top-[3px] -right-[3px] size-[8px] rounded-full bg-mint ring-2 ring-paper" />
      </span>
      Sidetone
    </Link>
  );
}

type NavPage = "docs";

/**
 * Site header: the Sidetone mark, Docs, and a session-aware action (Open
 * dashboard when signed in, a Sign in menu otherwise). Narrow screens keep
 * both, a little smaller and closer together.
 */
export function SiteHeader({
  current,
  signInCallbackURL,
}: {
  current?: NavPage;
  signInCallbackURL?: string;
}) {
  const { data: session } = useSession();
  return (
    <header className={`${SITE_FRAME} flex h-16 items-center justify-between`}>
      <Brand />
      <nav
        aria-label="Primary"
        className="flex items-center gap-4 text-[14px] sm:gap-[22px] sm:text-[15px]"
      >
        <NavItem current={current === "docs"} to="/docs">
          Docs
        </NavItem>
        {session ? (
          <Link className="text-white" to="/dashboard">
            <span className="hidden sm:inline">Open dashboard</span>
            <span className="sm:hidden">Dashboard</span>
          </Link>
        ) : (
          <SignInMenu callbackURL={signInCallbackURL} />
        )}
      </nav>
    </header>
  );
}

function NavItem({
  to,
  current,
  children,
}: {
  to: string;
  current: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      aria-current={current ? "page" : undefined}
      className={current ? "text-white" : navLink}
      to={to}
    >
      {children}
    </Link>
  );
}

/** "Sign in" opens a small glass menu with the two providers. */
export function SignInMenu({ callbackURL }: { callbackURL?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"apple" | "google" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { isPending } = useSession();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setError(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setError(null);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const startSignIn = async (provider: "apple" | "google") => {
    setBusy(provider);
    setError(null);
    try {
      const result = (await (provider === "apple"
        ? signInWithApple(callbackURL)
        : signInWithGoogle(callbackURL))) as { error?: { message?: string } | null } | undefined;
      if (result?.error) {
        setError(result.error.message || "Could not start sign-in. Please try again.");
        setBusy(null);
      }
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : "Could not start sign-in. Please try again.",
      );
      setBusy(null);
    }
  };

  const disabled = isPending || busy !== null;

  return (
    <div className="relative" ref={rootRef}>
      <button
        aria-controls={menuId}
        aria-expanded={open}
        className="text-white"
        onClick={() =>
          setOpen((value) => {
            if (value) setError(null);
            return !value;
          })
        }
        type="button"
      >
        Sign in
      </button>
      {open ? (
        <div
          className="hark-glass hark-glass-strong absolute top-[calc(100%+12px)] right-0 z-40 flex w-64 flex-col gap-2.5 rounded-3xl p-3"
          id={menuId}
        >
          <AppleButton disabled={disabled} onClick={() => void startSignIn("apple")} />
          <GoogleButton disabled={disabled} onClick={() => void startSignIn("google")} />
          {busy ? (
            <p aria-live="polite" className="px-1 text-center text-xs text-ink-muted">
              Continuing to {busy === "apple" ? "Apple" : "Google"}…
            </p>
          ) : error ? (
            <p className="px-1 text-center text-xs text-danger" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function SiteFooter({ className = PAGE_COLUMN }: { className?: string }) {
  return (
    <footer className={className}>
      <div className="flex flex-wrap justify-between gap-4 border-t border-line pt-6 pb-9 text-sm text-ink-faint">
        <span>© 2026 Sidetone</span>
        <nav aria-label="Footer" className="flex flex-wrap gap-[22px]">
          <Link className="transition-colors hover:text-white" to="/docs">
            Docs
          </Link>
          <Link className="transition-colors hover:text-white" to="/privacy">
            Privacy
          </Link>
          <Link className="transition-colors hover:text-white" to="/terms">
            Terms
          </Link>
          <a className="transition-colors hover:text-white" href="/oss">
            GitHub
          </a>
        </nav>
      </div>
    </footer>
  );
}
