import { useEffect, useId, useState } from "react";
import { authClient } from "../../lib/auth";
import { useDashboard, usePoll } from "../../lib/dashboard";
import { buttonStyles, CheckIcon, cn, StatusDot } from "../../ui";
import { APP_STORE_URL } from "../SiteChrome";
import { DevicesIcon } from "./icons";
import { QrCode } from "./QrCode";

/**
 * Getting Sidetone onto an iPhone, wherever the dashboard needs it. At a desk the
 * App Store link is a QR code to scan with the phone (with the plain link
 * beside it); on an iPhone or iPad it is a button. Either way it names the
 * account to sign in with, because a different one lands in another account.
 */

/** True on an iPhone or iPad, where the App Store link opens the store directly. */
export function isAppleMobile(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    // iPadOS reports itself as a Mac; a Mac has no touch points.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

const PROVIDER_NAMES: Record<string, string> = { apple: "Apple", google: "Google" };

/** "Apple" or "Google" when the signed-in account uses exactly one of them, else `null`. */
export function useSignInProvider(enabled = true): string | null {
  const [provider, setProvider] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    authClient
      .listAccounts()
      .then((result) => {
        if (cancelled) return;
        const names = new Set(
          (result.data ?? [])
            .map((account) => PROVIDER_NAMES[account.providerId])
            .filter((name): name is string => Boolean(name)),
        );
        setProvider(names.size === 1 ? ([...names][0] ?? null) : null);
      })
      .catch(() => {
        // Without the answer the copy says "the same Apple or Google account".
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return provider;
}

/** "Sign in there with Google, as jordan@example.com." */
export function sameAccountSentence(email: string | null, provider: string | null): string {
  const how = provider ? `with ${provider}` : "with the same Apple or Google account";
  return email
    ? `Sign in there ${how}, as ${email}. A different account won't have your teams or webhooks.`
    : `Sign in there ${how} you use on this site.`;
}

/** The App Store link as a QR code (desk) or a button (iPhone), with the account to sign in with. */
export function GetTheApp({ email }: { email: string | null }) {
  const provider = useSignInProvider(email !== null);
  const onPhone = isAppleMobile();
  if (onPhone) {
    return (
      <div>
        <a
          className={buttonStyles({ variant: "primary" }, "max-w-full min-w-0")}
          href={APP_STORE_URL}
          rel="noopener noreferrer"
        >
          <span className="min-w-0 truncate">Get Sidetone on the App Store</span>
        </a>
        <p className="mt-2.5 text-small text-pretty text-fg-muted">
          {sameAccountSentence(email, provider)}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
      <QrCode label="QR code for Sidetone on the App Store" size={124} value={APP_STORE_URL} />
      <div className="min-w-0 flex-1 basis-56 text-small text-fg-muted">
        <p className="text-body font-medium text-fg">Point your iPhone's camera at the code.</p>
        <p className="mt-1.5 text-pretty">
          Or open{" "}
          <a
            className="link break-all"
            href={APP_STORE_URL}
            rel="noopener noreferrer"
            target="_blank"
          >
            {APP_STORE_URL.replace("https://", "")}
          </a>{" "}
          on the phone.
        </p>
        <p className="mt-1.5 text-pretty">{sameAccountSentence(email, provider)}</p>
      </div>
    </div>
  );
}

/** Reminder shown when a previously registered iPhone is signed out (no App Store QR). */
export function SignedOutPhoneHint({ email }: { email: string | null }) {
  const provider = useSignInProvider(email !== null);
  return (
    <div className="space-y-1.5 text-small text-pretty text-fg-muted">
      <p className="break-words">{sameAccountSentence(email, provider)}</p>
      <p>
        Reinstalling on a new phone?{" "}
        <a className="link" href={APP_STORE_URL} rel="noopener noreferrer" target="_blank">
          Get Sidetone on the App Store
        </a>
        .
      </p>
    </div>
  );
}

const DEFAULT_PHONE_STRIP_TITLE = "Get Sidetone on your iPhone";

/**
 * The iPhone every setup ends on. While none is signed in it shows how to get
 * the app and watches for the phone; once one is, it says which.
 */
export function PhoneStrip({
  quietWhenReady = false,
  title = DEFAULT_PHONE_STRIP_TITLE,
  reason = "Sidetone delivers to your iPhone, so every setup ends there.",
}: {
  /** Render nothing once an iPhone is signed in. */
  quietWhenReady?: boolean;
  title?: string;
  /** Why the phone matters on this screen. */
  reason?: string;
}) {
  const titleId = useId();
  const { devices, user, refreshDevices } = useDashboard();
  const phone = devices?.find((device) => device.active) ?? null;
  const signedOut = devices !== null && devices.length > 0 && !phone;
  const waiting = devices !== null && !phone;
  usePoll(refreshDevices, waiting, 3000);

  if (devices === null) return null;
  if (phone) {
    if (quietWhenReady) return null;
    return (
      <div className="flex items-center gap-3 rounded-card border border-edge bg-band px-4 py-3 sm:px-5">
        <span className="grid size-7 shrink-0 place-items-center rounded-full border border-ok/30 bg-ok-wash text-ok-fg">
          <CheckIcon className="size-3.5" />
        </span>
        <p className="min-w-0 text-table text-fg-muted">
          <span className="font-medium text-fg">{phone.deviceName ?? "Your iPhone"}</span> is signed
          in. Everything you set up is delivered to it.
        </p>
      </div>
    );
  }
  const heading =
    signedOut && title === DEFAULT_PHONE_STRIP_TITLE ? "Sign in on your iPhone" : title;
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-card border border-edge bg-band p-4 sm:p-5"
    >
      <div className="flex items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-control border border-edge-strong bg-control text-fg-muted">
          <DevicesIcon />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-body font-medium text-fg" id={titleId}>
            <span className="truncate">{heading}</span>
            <StatusDot tone="warning" />
          </h2>
          <p className="text-small text-fg-muted">
            {signedOut ? "Your iPhone is signed out. Open Sidetone and sign in again." : reason}
          </p>
        </div>
      </div>
      <div className="mt-4 border-t border-edge pt-4">
        {signedOut ? <SignedOutPhoneHint email={user.email} /> : <GetTheApp email={user.email} />}
      </div>
      <Listening className="mt-4">Waiting for your iPhone to sign in…</Listening>
    </section>
  );
}

/** A status line with a soft pulse: Sidetone is watching for the real thing to happen. */
export function Listening({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p
      className={cn("flex items-center gap-2.5 text-small text-fg-muted", className)}
      role="status"
    >
      <span aria-hidden="true" className="relative flex size-2 shrink-0">
        <span className="absolute inset-0 animate-ping rounded-full bg-ok opacity-60 motion-reduce:animate-none" />
        <span className="relative size-2 rounded-full bg-ok" />
      </span>
      {children}
    </p>
  );
}
