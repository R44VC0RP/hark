import type { DeviceDto, TeamInvitePreviewDto, TeamJoinResponse } from "@hark/contracts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { TeamMark } from "../components/DashboardKit";
import {
  GetTheApp,
  isAppleMobile,
  Listening,
  SignedOutPhoneHint,
  useSignInProvider,
} from "../components/dashboard/GetTheApp";
import { APP_STORE_URL } from "../components/SiteChrome";
import { ApiRequestError, api } from "../lib/api";
import { signInWithApple, signInWithGoogle, signOut, useSession } from "../lib/auth";
import { usePoll } from "../lib/dashboard";
import { ROLE_LABELS, withArticle } from "../lib/teams";
import {
  Button,
  buttonStyles,
  CheckIcon,
  FormError,
  KeyValueList,
  KeyValueRow,
  Spinner,
  StatusDot,
} from "../ui";

type Preview =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "error" }
  | { kind: "ready"; invite: TeamInvitePreviewDto };

type Outcome =
  | { kind: "idle" }
  | { kind: "joined"; response: TeamJoinResponse }
  | { kind: "error"; message: string };

/**
 * `/join/:code`: a team invite. On an iPhone or iPad it hands over to the
 * Sidetone app, where joining needs one sign-in instead of two. Anywhere else it
 * shows who is signed in, accepts the invite, and then says what is left
 * before that person can be paged. It knows who is looking: someone already
 * on the team, or who accepted this invite before, sees that instead of an
 * offer to join, and an invite sent to another address says so.
 * `/join` alone is an invalid link.
 */
export function Join() {
  const { code = "" } = useParams();
  const { data: session, isPending } = useSession();
  const [preview, setPreview] = useState<Preview>({ kind: "loading" });
  const [outcome, setOutcome] = useState<Outcome>({ kind: "idle" });
  const [busy, setBusy] = useState(false);
  const onAppleMobile = isAppleMobile();
  // The invite reads differently for each account, so it is looked up again when the account changes.
  const viewerId = session?.user.id ?? null;
  const loadedCode = useRef<string | null>(null);

  useLayoutEffect(() => {
    document.documentElement.dataset.ui = "dark";
    return () => {
      delete document.documentElement.dataset.ui;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: viewerId is a trigger; the request carries the session itself
  useEffect(() => {
    // `/join` without a code: nothing to look up.
    if (!code) {
      setPreview({ kind: "invalid" });
      return;
    }
    let cancelled = false;
    setOutcome({ kind: "idle" });
    if (loadedCode.current !== code) setPreview({ kind: "loading" });
    loadedCode.current = code;
    api
      .getTeamInvite(code)
      .then((invite) => {
        if (!cancelled) setPreview({ kind: "ready", invite });
      })
      .catch((err) => {
        if (cancelled) return;
        const gone = err instanceof ApiRequestError && [400, 404, 410].includes(err.status);
        setPreview({ kind: gone ? "invalid" : "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [code, viewerId]);

  const accept = async () => {
    setBusy(true);
    try {
      setOutcome({ kind: "joined", response: await api.acceptTeamInvite(code) });
    } catch (err) {
      if (err instanceof ApiRequestError && [404, 410].includes(err.status)) {
        setPreview({ kind: "invalid" });
      } else {
        setOutcome({
          kind: "error",
          message: err instanceof Error ? err.message : "Could not join the team",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const callbackURL = `/join/${encodeURIComponent(code)}`;
  const invite = preview.kind === "ready" ? preview.invite : null;
  // Signed in and already there: on the team, or the one who used this link.
  const viewer = session ? (invite?.viewer ?? null) : null;
  const alreadyIn = Boolean(viewer && (viewer.member || viewer.acceptedByViewer) && viewer.teamId);

  return (
    <div
      className="scroll-area flex h-dvh flex-col bg-shell font-ui text-body text-fg"
      data-ui="dark"
    >
      <main className="mx-auto flex w-full max-w-lg flex-1 items-center px-4 py-10 sm:px-6">
        <section
          aria-live="polite"
          className="sunk w-full rounded-well border border-edge-strong bg-well p-6 sm:p-8"
        >
          <header className="mb-6 flex items-center justify-between gap-4 border-b border-edge pb-4">
            <Link
              className="inline-flex shrink-0 items-center gap-2 text-body font-medium text-fg t-quick hover:text-primary-hover"
              to="/"
            >
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-brand" />
              Sidetone
            </Link>
            {session ? (
              <span className="min-w-0 max-w-56 truncate text-small text-fg-muted">
                {session.user.email}
              </span>
            ) : null}
          </header>

          {preview.kind === "loading" ? (
            <p className="inline-flex items-center gap-2.5 text-body text-fg-muted" role="status">
              <Spinner />
              Checking your invite…
            </p>
          ) : null}

          {preview.kind === "invalid" ? (
            <>
              <h1 className="text-title font-medium text-balance text-fg">
                This invite link doesn't work
              </h1>
              <p className="mt-2.5 text-body text-fg-muted">
                It may have expired, been revoked or already been used. Ask the person who invited
                you for a new link.
              </p>
              <Link className={buttonStyles({ variant: "secondary" }, "mt-6")} to="/">
                Go to Sidetone
              </Link>
            </>
          ) : null}

          {preview.kind === "error" ? (
            <>
              <h1 className="text-title font-medium text-balance text-fg">
                Couldn't load this invite
              </h1>
              <p className="mt-2.5 text-body text-fg-muted">
                Something went wrong on our side. Refresh the page to try again.
              </p>
            </>
          ) : null}

          {preview.kind === "ready" && outcome.kind === "joined" ? (
            <Joined
              email={session?.user.email ?? null}
              joined={outcome.response.joined}
              teamId={outcome.response.team.id}
              teamName={outcome.response.team.name}
            />
          ) : null}

          {invite && outcome.kind !== "joined" && alreadyIn && viewer?.teamId ? (
            <Joined
              email={session?.user.email ?? null}
              joined={viewer.acceptedByViewer}
              teamId={viewer.teamId}
              teamName={invite.teamName}
            />
          ) : null}

          {preview.kind === "ready" && outcome.kind !== "joined" && !alreadyIn ? (
            <>
              <InviteSummary invite={preview.invite} />

              {outcome.kind === "error" ? (
                <FormError className="mt-4" message={outcome.message} />
              ) : null}

              {onAppleMobile ? (
                <OpenInApp code={code} email={session?.user.email ?? null} />
              ) : isPending ? (
                <p className="mt-6 text-small text-fg-muted">Checking your session…</p>
              ) : !session ? (
                <div className="mt-6">
                  <p className="text-body font-medium text-fg">Sign in to accept the invite.</p>
                  <p className="mt-1 mb-4 text-small text-pretty text-fg-muted">
                    {preview.invite.emailHint
                      ? `This invite is for ${preview.invite.emailHint}, so sign in with the Apple or Google account that has that address. Use the same one in the Sidetone app on your iPhone.`
                      : "Use the Apple or Google account you'll use in the Sidetone app on your iPhone. The team is added to that account."}
                  </p>
                  <div className="flex flex-col gap-2.5 sm:flex-row">
                    <Button
                      className="h-10 w-full sm:flex-1"
                      onClick={() => void signInWithApple(callbackURL)}
                      variant="primary"
                    >
                      <AppleMark />
                      Sign in with Apple
                    </Button>
                    <Button
                      className="h-10 w-full sm:flex-1"
                      onClick={() => void signInWithGoogle(callbackURL)}
                      variant="secondary"
                    >
                      <GoogleMark />
                      Sign in with Google
                    </Button>
                  </div>
                </div>
              ) : viewer?.emailMatches === false ? (
                <WrongAccount
                  email={session.user.email}
                  hint={preview.invite.emailHint ?? "another address"}
                  onSwitchAccount={() => setOutcome({ kind: "idle" })}
                />
              ) : (
                <AcceptAs
                  busy={busy}
                  email={session.user.email}
                  onAccept={() => void accept()}
                  onSwitchAccount={() => setOutcome({ kind: "idle" })}
                  teamName={preview.invite.teamName}
                />
              )}
            </>
          ) : null}
        </section>
      </main>
    </div>
  );
}

function AppleMark() {
  return (
    <svg aria-hidden="true" fill="currentColor" height="16" viewBox="0 0 17 19" width="14">
      <path d="M13.97 10.08c-.02-2.23 1.82-3.32 1.9-3.37a4.08 4.08 0 0 0-3.2-1.73c-1.35-.14-2.66.81-3.35.81-.7 0-1.77-.8-2.92-.77a4.25 4.25 0 0 0-3.58 2.19c-1.55 2.68-.4 6.62 1.09 8.8.74 1.07 1.6 2.26 2.75 2.22 1.12-.05 1.54-.71 2.89-.71 1.34 0 1.74.71 2.9.68 1.2-.02 1.95-1.07 2.66-2.15a8.8 8.8 0 0 0 1.22-2.48 3.86 3.86 0 0 1-2.36-3.5ZM11.8 3.55A3.9 3.9 0 0 0 12.7.7a4 4 0 0 0-2.6 1.35 3.72 3.72 0 0 0-.92 2.74 3.3 3.3 0 0 0 2.62-1.24Z" />
    </svg>
  );
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" fill="currentColor" height="15" viewBox="0 0 18 18" width="15">
      <path d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92a8.78 8.78 0 0 0 2.68-6.62Z" />
      <path d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.32A9 9 0 0 0 9 18Z" />
      <path d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.96H.96a9 9 0 0 0 0 8.08l3.01-2.32Z" />
      <path d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59A9 9 0 0 0 .96 4.96l3.01 2.32C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}

function InviteSummary({ invite }: { invite: TeamInvitePreviewDto }) {
  return (
    <>
      <div className="flex items-center gap-3.5">
        <TeamMark name={invite.teamName} size="lg" />
        <div className="min-w-0">
          <h1 className="break-words text-title font-medium text-balance text-fg">
            Join {invite.teamName}
          </h1>
          <p className="mt-0.5 text-small text-fg-muted tabular-nums">
            {invite.memberCount} {invite.memberCount === 1 ? "member" : "members"} on Sidetone
          </p>
        </div>
      </div>
      <p className="mt-4 text-small text-pretty text-fg-muted">
        {invite.invitedBy} invited you to join as {`${withArticle(invite.role)}.`} You'll get the
        team's apps in Sidetone and can take a turn on call.
      </p>
      <KeyValueList className="mt-5">
        <KeyValueRow label="Invited by" value={invite.invitedBy} />
        <KeyValueRow label="Role" value={ROLE_LABELS[invite.role]} />
        {invite.emailHint ? <KeyValueRow label="For" mono value={invite.emailHint} /> : null}
        <KeyValueRow
          label="Expires"
          value={
            <span className="tabular-nums">{new Date(invite.expiresAt).toLocaleDateString()}</span>
          }
        />
      </KeyValueList>
    </>
  );
}

/**
 * iPhone and iPad: joining happens in the app, so there is one sign-in. The
 * page only opens the app or the App Store; it never asks to sign in here.
 */
function OpenInApp({ code, email }: { code: string; email: string | null }) {
  return (
    <div className="mt-6">
      <div className="flex flex-col gap-2.5">
        <a
          className={buttonStyles({ variant: "primary" }, "h-10 w-full min-w-0 max-w-full")}
          href={`hark://join/${encodeURIComponent(code)}`}
        >
          <span className="min-w-0 truncate">Open in Sidetone</span>
        </a>
        <a
          className={buttonStyles({ variant: "secondary" }, "h-10 w-full min-w-0 max-w-full")}
          href={APP_STORE_URL}
          rel="noopener noreferrer"
        >
          <span className="min-w-0 truncate">Get Sidetone on the App Store</span>
        </a>
      </div>
      <p className="mt-4 text-small text-pretty text-fg-muted">
        You join in the Sidetone app, where you sign in once. Don't have it yet? Get it from the App
        Store, sign in, then open this link again.
      </p>
      {email ? (
        <p className="mt-2 break-words text-small text-pretty text-fg-muted">
          You're signed in on this site as <span className="text-fg">{email}</span>. Use the same
          account in the app.
        </p>
      ) : null}
    </div>
  );
}

/** The invite was sent to one address and a different account is signed in. */
function WrongAccount({
  email,
  hint,
  onSwitchAccount,
}: {
  email: string;
  hint: string;
  onSwitchAccount: () => void;
}) {
  const [switching, setSwitching] = useState(false);
  return (
    <div className="mt-6">
      <div className="rounded-control border border-edge bg-band/60 px-4 py-3">
        <p className="flex items-center gap-2 text-body font-medium text-pretty text-fg">
          <StatusDot tone="warning" />
          <span className="min-w-0 break-words">This invite is for {hint}.</span>
        </p>
        <p className="mt-1 break-words text-small text-pretty text-fg-muted">
          You're signed in as <span className="text-fg">{email}</span>, so it can't be used from
          this account. Sign in with the account that has that address, or ask for an invite to this
          one.
        </p>
      </div>
      <Button
        className="mt-4 h-10 w-full"
        loading={switching}
        onClick={() => {
          setSwitching(true);
          onSwitchAccount();
          // Signing out leaves this page in place, now offering both sign-in buttons.
          void signOut().finally(() => setSwitching(false));
        }}
        variant="primary"
      >
        Use another account
      </Button>
    </div>
  );
}

/** Says which account is about to join, with a way to use another one first. */
function AcceptAs({
  email,
  teamName,
  busy,
  onAccept,
  onSwitchAccount,
}: {
  email: string;
  teamName: string;
  busy: boolean;
  onAccept: () => void;
  onSwitchAccount: () => void;
}) {
  const provider = useSignInProvider();
  const [switching, setSwitching] = useState(false);
  return (
    <div className="mt-6">
      <div className="rounded-control border border-edge bg-band/60 px-4 py-3">
        <p className="text-micro text-fg-muted">Joining as</p>
        <p className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 truncate font-medium text-fg">{email}</span>
          <button
            className="link text-small disabled:cursor-default disabled:text-fg-disabled"
            disabled={busy || switching}
            onClick={() => {
              setSwitching(true);
              onSwitchAccount();
              // Signing out leaves this page in place, now offering both sign-in buttons.
              void signOut().finally(() => setSwitching(false));
            }}
            type="button"
          >
            {switching ? "Signing out…" : "Use another account"}
          </button>
        </p>
        <p className="mt-1.5 text-micro text-pretty text-fg-muted">
          {provider ? `Signed in with ${provider}. ` : ""}Sign in to the Sidetone app on your iPhone
          with this same account, or the team won't be there.
        </p>
      </div>
      <Button
        className="mt-4 h-10 w-full min-w-0 max-w-full"
        disabled={switching}
        loading={busy}
        onClick={onAccept}
        variant="primary"
      >
        <span className="min-w-0 truncate">Join {teamName}</span>
      </Button>
    </div>
  );
}

/**
 * On the team: what is left before this person can be paged, watched live.
 * Shown after accepting, to someone who opens the link again, and to someone
 * who was on the team already.
 */
function Joined({
  teamName,
  teamId,
  joined,
  email,
}: {
  teamName: string;
  teamId: string;
  /** `false` when they were on the team before this invite. */
  joined: boolean;
  email: string | null;
}) {
  const [devices, setDevices] = useState<DeviceDto[] | null>(null);
  const load = useCallback(async () => {
    try {
      setDevices((await api.listDevices()).devices);
    } catch {
      setDevices((current) => current ?? []);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const phone = devices?.find((device) => device.active) ?? null;
  usePoll(load, devices !== null && !phone, 3000);

  return (
    <>
      <div className="flex items-center gap-3.5">
        <TeamMark name={teamName} size="lg" />
        <div className="min-w-0">
          <h1 className="break-words text-title font-medium text-balance text-fg">
            {joined ? `You're in ${teamName}` : `You're already in ${teamName}`}
          </h1>
          <p className="mt-0.5 text-small text-fg-muted">
            {phone ? "And you can be paged." : "One thing left before you can be paged."}
          </p>
        </div>
      </div>

      {devices === null ? (
        <p className="mt-6 inline-flex items-center gap-2.5 text-small text-fg-muted" role="status">
          <Spinner />
          Checking for your iPhone…
        </p>
      ) : phone ? (
        <div className="mt-6 flex items-center gap-3 border-y border-edge py-3.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-control border border-edge-strong bg-ok-wash text-ok-fg">
            <CheckIcon />
          </span>
          <p className="min-w-0 text-small text-fg-muted">
            <span className="font-medium text-fg">{phone.deviceName ?? "Your iPhone"}</span> is
            signed in. Pages and the team's apps arrive there.
          </p>
        </div>
      ) : devices.length > 0 ? (
        <div className="mt-6 border-t border-edge pt-5">
          <h2 className="text-body font-medium text-fg">Sign in on your iPhone</h2>
          <p className="mt-1 mb-4 text-small text-pretty text-fg-muted">
            Your iPhone is signed out. Open Sidetone and sign in again so the team can reach you.
          </p>
          <SignedOutPhoneHint email={email} />
          <Listening className="mt-4">Waiting for your iPhone to sign in…</Listening>
        </div>
      ) : (
        <div className="mt-6 border-t border-edge pt-5">
          <h2 className="text-body font-medium text-fg">Get Sidetone on your iPhone</h2>
          <p className="mt-1 mb-4 text-small text-pretty text-fg-muted">
            Pages ring your iPhone, so the team can't reach you until the app is signed in.
          </p>
          <GetTheApp email={email} />
          <p className="mt-4 text-small text-pretty text-fg-muted">
            When Sidetone asks, allow notifications, and Critical Alerts so pages ring through
            silent mode.
          </p>
          <Listening className="mt-4">Waiting for your iPhone to sign in…</Listening>
        </div>
      )}

      <Link
        className="link mt-6 inline-flex max-w-full items-center gap-1 text-small"
        to={`/dashboard/teams/${encodeURIComponent(teamId)}`}
      >
        <span className="min-w-0 truncate">Open {teamName}</span>{" "}
        <span aria-hidden="true" className="shrink-0">
          →
        </span>
      </Link>
    </>
  );
}
