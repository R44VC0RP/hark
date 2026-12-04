import type { DeviceDto, TeamInvitePreviewDto, TeamJoinResponse } from "@hark/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { AppleButton } from "../components/AppleButton";
import { TeamMark } from "../components/DashboardKit";
import {
  GetTheApp,
  isAppleMobile,
  Listening,
  useSignInProvider,
} from "../components/dashboard/GetTheApp";
import { CheckIcon } from "../components/dashboard/icons";
import { GoogleButton } from "../components/GoogleButton";
import { APP_STORE_URL, Brand } from "../components/SiteChrome";
import { primaryButton, secondaryButton, textLink } from "../components/ui";
import { ApiRequestError, api } from "../lib/api";
import { signInWithApple, signInWithGoogle, signOut, useSession } from "../lib/auth";
import { usePoll } from "../lib/dashboard";
import { withArticle } from "../lib/teams";

type Preview =
  | { kind: "loading" }
  | { kind: "invalid" }
  | { kind: "error" }
  | { kind: "ready"; invite: TeamInvitePreviewDto };

type Outcome =
  | { kind: "idle" }
  | { kind: "joined"; response: TeamJoinResponse }
  | { kind: "error"; message: string };

const TITLE = "text-[26px] leading-[1.15] font-medium tracking-[-0.015em] text-balance text-white";

/**
 * `/join/:code`: a team invite. On an iPhone or iPad it hands over to the
 * Hark app, where joining needs one sign-in instead of two. Anywhere else it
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: viewerId is a trigger; the request carries the session itself
  useEffect(() => {
    // `/join` without a code: nothing to look up.
    if (!code) {
      setPreview({ kind: "invalid" });
      return;
    }
    let cancelled = false;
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
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-6">
        <Brand />
        {session ? (
          <span className="max-w-56 truncate text-sm text-ink-faint">{session.user.email}</span>
        ) : null}
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 items-center px-4 pb-20 sm:px-6">
        <section aria-live="polite" className="hark-glass w-full rounded-3xl p-5 sm:p-8">
          {preview.kind === "loading" ? (
            <p className="text-[15px] text-ink-faint" role="status">
              Checking your invite…
            </p>
          ) : null}

          {preview.kind === "invalid" ? (
            <>
              <h1 className={TITLE}>This invite link doesn't work</h1>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
                It may have expired, been revoked or already been used. Ask the person who invited
                you for a new link.
              </p>
              <Link className={`${secondaryButton} mt-6 h-11`} to="/">
                Go to Hark
              </Link>
            </>
          ) : null}

          {preview.kind === "error" ? (
            <>
              <h1 className={TITLE}>Couldn't load this invite</h1>
              <p className="mt-3 text-[15px] leading-relaxed text-ink-muted">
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
                <div
                  className="mt-5 rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-danger"
                  role="alert"
                >
                  {outcome.message}
                </div>
              ) : null}

              {onAppleMobile ? (
                <OpenInApp code={code} email={session?.user.email ?? null} />
              ) : isPending ? (
                <p className="mt-6 text-[15px] text-ink-faint">Checking your session…</p>
              ) : !session ? (
                <div className="mt-6">
                  <p className="mb-1 text-[15px] text-white">Sign in to accept the invite.</p>
                  <p className="mb-4 text-sm text-pretty text-ink-muted">
                    {preview.invite.emailHint
                      ? `This invite is for ${preview.invite.emailHint}, so sign in with the Apple or Google account that has that address. Use the same one in the Hark app on your iPhone.`
                      : "Use the Apple or Google account you'll use in the Hark app on your iPhone. The team is added to that account."}
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <AppleButton onClick={() => void signInWithApple(callbackURL)} />
                    <GoogleButton onClick={() => void signInWithGoogle(callbackURL)} />
                  </div>
                </div>
              ) : viewer?.emailMatches === false ? (
                <WrongAccount
                  email={session.user.email}
                  hint={preview.invite.emailHint ?? "another address"}
                />
              ) : (
                <AcceptAs
                  busy={busy}
                  email={session.user.email}
                  onAccept={() => void accept()}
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

function InviteSummary({ invite }: { invite: TeamInvitePreviewDto }) {
  return (
    <>
      <div className="flex items-center gap-3.5">
        <TeamMark name={invite.teamName} size="lg" />
        <div className="min-w-0">
          <h1 className={TITLE}>Join {invite.teamName}</h1>
          <p className="mt-1 text-[15px] text-ink-muted">
            {invite.memberCount} {invite.memberCount === 1 ? "member" : "members"} on Hark
          </p>
        </div>
      </div>
      <p className="mt-5 text-[15px] leading-relaxed text-pretty text-ink-muted">
        {invite.invitedBy} invited you to join as {`${withArticle(invite.role)}.`} You'll get the
        team's apps in Hark and can take a turn on call.
      </p>
      <p className="mt-2 text-[13px] text-ink-faint">
        Invite expires {new Date(invite.expiresAt).toLocaleDateString()}.
      </p>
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
      <div className="flex flex-col gap-3">
        <a className={`${primaryButton} w-full`} href={`hark://join/${encodeURIComponent(code)}`}>
          Open in Hark
        </a>
        <a
          className={`${secondaryButton} h-11 w-full`}
          href={APP_STORE_URL}
          rel="noopener noreferrer"
        >
          Get Hark on the App Store
        </a>
      </div>
      <p className="mt-4 text-sm text-pretty text-ink-muted">
        You join in the Hark app, where you sign in once. Don't have it yet? Get it from the App
        Store, sign in, then open this link again.
      </p>
      {email ? (
        <p className="mt-2 text-sm text-pretty text-ink-muted">
          You're signed in on this site as <span className="text-white">{email}</span>. Use the same
          account in the app.
        </p>
      ) : null}
    </div>
  );
}

/** The invite was sent to one address and a different account is signed in. */
function WrongAccount({ email, hint }: { email: string; hint: string }) {
  const [switching, setSwitching] = useState(false);
  return (
    <div className="mt-6">
      <div className="rounded-2xl bg-warn/[0.07] px-4 py-3 ring-1 ring-warn/35 ring-inset">
        <p className="text-[15px] text-pretty text-white">This invite is for {hint}.</p>
        <p className="mt-1 text-sm text-pretty text-ink-muted">
          You're signed in as <span className="text-white">{email}</span>, so it can't be used from
          this account. Sign in with the account that has that address, or ask for an invite to this
          one.
        </p>
      </div>
      <button
        className={`${primaryButton} mt-4 w-full`}
        disabled={switching}
        onClick={() => {
          setSwitching(true);
          // Signing out leaves this page in place, now offering both sign-in buttons.
          void signOut().finally(() => setSwitching(false));
        }}
        type="button"
      >
        {switching ? "Signing out…" : "Use another account"}
      </button>
    </div>
  );
}

/** Says which account is about to join, with a way to use another one first. */
function AcceptAs({
  email,
  teamName,
  busy,
  onAccept,
}: {
  email: string;
  teamName: string;
  busy: boolean;
  onAccept: () => void;
}) {
  const provider = useSignInProvider();
  const [switching, setSwitching] = useState(false);
  return (
    <div className="mt-6">
      <div className="rounded-2xl bg-panel px-4 py-3">
        <p className="text-[13px] text-ink-faint">Joining as</p>
        <p className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 truncate font-medium text-white">{email}</span>
          <button
            className="text-sm text-ink-muted underline underline-offset-4 hover:text-white disabled:opacity-50"
            disabled={busy || switching}
            onClick={() => {
              setSwitching(true);
              // Signing out leaves this page in place, now offering both sign-in buttons.
              void signOut().finally(() => setSwitching(false));
            }}
            type="button"
          >
            {switching ? "Signing out…" : "Use another account"}
          </button>
        </p>
        <p className="mt-1.5 text-[13px] text-pretty text-ink-faint">
          {provider ? `Signed in with ${provider}. ` : ""}Sign in to the Hark app on your iPhone
          with this same account, or the team won't be there.
        </p>
      </div>
      <button
        className={`${primaryButton} mt-4 w-full`}
        disabled={busy || switching}
        onClick={onAccept}
        type="button"
      >
        {busy ? "Joining…" : `Join ${teamName}`}
      </button>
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
          <h1 className={TITLE}>
            {joined ? `You're in ${teamName}` : `You're already in ${teamName}`}
          </h1>
          <p className="mt-1 text-[15px] text-ink-muted">
            {phone ? "And you can be paged." : "One thing left before you can be paged."}
          </p>
        </div>
      </div>

      {devices === null ? (
        <p className="mt-6 text-[15px] text-ink-faint" role="status">
          Checking for your iPhone…
        </p>
      ) : phone ? (
        <div className="mt-6 flex items-center gap-3 rounded-2xl bg-mint/10 px-4 py-3 ring-1 ring-mint/35 ring-inset">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-mint text-green">
            <CheckIcon />
          </span>
          <p className="min-w-0 text-[15px] text-ink">
            <span className="font-medium text-white">{phone.deviceName ?? "Your iPhone"}</span> is
            signed in. Pages and the team's apps arrive there.
          </p>
        </div>
      ) : (
        <div className="mt-6">
          <h2 className="text-[17px] font-medium text-white">Get Hark on your iPhone</h2>
          <p className="mt-1 mb-4 text-sm text-pretty text-ink-muted">
            Pages ring your iPhone, so the team can't reach you until the app is signed in.
          </p>
          <GetTheApp email={email} />
          <p className="mt-4 text-sm text-pretty text-ink-muted">
            When Hark asks, allow notifications, and Critical Alerts so pages ring through silent
            mode.
          </p>
          <Listening className="mt-4">Waiting for your iPhone to sign in…</Listening>
        </div>
      )}

      <Link className={`${textLink} mt-6`} to={`/dashboard/teams/${encodeURIComponent(teamId)}`}>
        Open {teamName} <span aria-hidden="true">→</span>
      </Link>
    </>
  );
}
