import type { OncallPageDto } from "@hark/contracts";
import { useCallback, useRef, useState } from "react";
import { api } from "../../lib/api";
import { usePoll } from "../../lib/dashboard";
import { durationLabel, errorMessage } from "../DashboardKit";
import { secondaryButton } from "../ui";
import { Listening } from "./GetTheApp";
import { CheckIcon } from "./icons";

/**
 * "Ring me": a test page that rings only the person who asked for it, to
 * prove Hark reaches their iPhone. It is not one of the team's pages, pages
 * nobody else and never moves on to another step; acknowledging it on the
 * iPhone finishes it, and Hark remembers when that last happened.
 */

export type Ring =
  | { stage: "idle" }
  /** `reached` is whether Hark had an iPhone to ring; `null` when it can't tell. */
  | { stage: "ringing"; page: OncallPageDto; reached: boolean | null }
  | { stage: "acknowledged"; page: OncallPageDto }
  /** Closed without being acknowledged; `here` when this screen stopped it. */
  | { stage: "stopped"; here: boolean };

/** Starts a ring, watches it until it is acknowledged or stopped, and can stop it. */
export function useRingMe(onProven?: () => void) {
  const [ring, setRing] = useState<Ring>({ stage: "idle" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const proven = useRef(onProven);
  proven.current = onProven;
  const stoppedHere = useRef(false);

  const settle = useCallback((page: OncallPageDto) => {
    if (page.acknowledgedAt) {
      setRing({ stage: "acknowledged", page });
      proven.current?.();
    } else if (page.status !== "triggered") {
      setRing({ stage: "stopped", here: stoppedHere.current });
    }
  }, []);

  const ringingId = ring.stage === "ringing" ? ring.page.id : null;
  usePoll(
    async () => {
      if (!ringingId) return;
      try {
        settle((await api.getPage(ringingId)).page);
      } catch {
        // Keep waiting: the next check asks again.
      }
    },
    ringingId !== null,
    2000,
  );

  const start = useCallback(async (groupId: string) => {
    setBusy(true);
    setError(null);
    stoppedHere.current = false;
    try {
      const response = await api.ringMe(groupId);
      setRing((current) => ({
        stage: "ringing",
        page: response.page,
        // A second request within ten seconds answers with the same page and sends nothing new.
        reached: response.deduplicated
          ? current.stage === "ringing"
            ? current.reached
            : null
          : response.accepted > 0,
      }));
    } catch (err) {
      setError(errorMessage(err, "Could not ring your iPhone"));
    } finally {
      setBusy(false);
    }
  }, []);

  const stop = useCallback(async () => {
    if (!ringingId) return;
    setBusy(true);
    setError(null);
    stoppedHere.current = true;
    try {
      settle((await api.updatePage(ringingId, "resolve")).page);
    } catch (err) {
      setError(errorMessage(err, "Could not stop the ringing"));
    } finally {
      setBusy(false);
    }
  }, [ringingId, settle]);

  return { ring, busy, error, start, stop };
}

/** What a ring is doing: ringing (with a way to stop it), acknowledged, or stopped. */
export function RingStatus({
  ring,
  busy,
  groupName,
  onStop,
}: {
  ring: Ring;
  busy: boolean;
  groupName: string;
  onStop: () => void;
}) {
  if (ring.stage === "idle") return null;
  if (ring.stage === "ringing") {
    return (
      <div className="rounded-2xl bg-white/[0.06] p-4 ring-1 ring-line-strong ring-inset">
        <p className="font-medium text-white">Your iPhone is ringing</p>
        <p className="mt-0.5 text-sm text-pretty text-ink-muted">
          It's a test page from {groupName}, and only you get it. Acknowledge it on the iPhone to
          finish.
        </p>
        {ring.reached === false ? (
          <p className="mt-2 text-sm text-pretty text-warn" role="alert">
            Hark had no iPhone it could ring for your account. Open Hark on your iPhone, check that
            you're signed in and that notifications are allowed, then ring again.
          </p>
        ) : null}
        <Listening className="mt-3">Waiting for you to acknowledge it…</Listening>
        <button
          className={`${secondaryButton} mt-3`}
          disabled={busy}
          onClick={onStop}
          type="button"
        >
          {busy ? "Stopping…" : "Stop ringing"}
        </button>
      </div>
    );
  }
  if (ring.stage === "acknowledged") {
    const { page } = ring;
    const elapsed = page.acknowledgedAt
      ? new Date(page.acknowledgedAt).getTime() - new Date(page.createdAt).getTime()
      : 0;
    // "after 0 s" says nothing; under a second the time is left out.
    const took = elapsed >= 1000 ? durationLabel(elapsed) : null;
    return (
      <p
        className="flex items-center gap-2.5 rounded-2xl bg-mint/10 px-4 py-3 text-[15px] text-white ring-1 ring-mint/35 ring-inset"
        role="status"
      >
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-mint text-green">
          <CheckIcon />
        </span>
        You acknowledged it{took ? ` after ${took}` : ""}. Hark reaches you.
      </p>
    );
  }
  return (
    <p className="text-sm text-pretty text-ink-muted" role="status">
      {ring.here
        ? "Stopped. It counts once you acknowledge a ring on your iPhone."
        : "That test page closed before you acknowledged it. Ring again when your iPhone is with you."}
    </p>
  );
}
