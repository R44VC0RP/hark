import type { OncallPageDto } from "@hark/contracts";
import { useCallback, useRef, useState } from "react";
import { api } from "../../lib/api";
import { usePoll } from "../../lib/dashboard";
import { Button, Spinner, StatusDot } from "../../ui";
import { durationLabel, errorMessage } from "../DashboardKit";

/**
 * "Ring me": a test page that rings only the person who asked for it, to
 * prove Sidetone reaches their iPhone. It is not one of the team's pages, pages
 * nobody else and never moves on to another step; acknowledging it on the
 * iPhone finishes it, and Sidetone remembers when that last happened.
 */

export type Ring =
  | { stage: "idle" }
  /** `reached` is whether Sidetone had an iPhone to ring; `null` when it can't tell. */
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

  const start = useCallback(
    async (groupId: string) => {
      setBusy(true);
      setError(null);
      stoppedHere.current = false;
      try {
        const response = await api.ringMe(groupId);
        if (response.page.acknowledgedAt || response.page.status !== "triggered") {
          settle(response.page);
          return;
        }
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
    },
    [settle],
  );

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
      <div className="sunk min-h-10 rounded-control bg-pit p-4 t-quick">
        <p className="flex items-center gap-2 text-body font-medium text-fg">
          <StatusDot tone="warning" />
          Your iPhone is ringing
        </p>
        <p className="mt-1 text-small text-pretty text-fg-muted">
          It's a test page from {groupName}, and only you get it. Acknowledge it on the iPhone to
          finish.
        </p>
        {ring.reached === false ? (
          <p className="mt-2 text-small text-pretty text-warning" role="alert">
            Sidetone had no iPhone it could ring for your account. Open Sidetone on your iPhone,
            check that you're signed in and that notifications are allowed, then ring again.
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-small text-fg-muted" role="status">
            <Spinner className="size-3.5 text-fg-muted" />
            Waiting for you to acknowledge it…
          </p>
          <Button
            className="min-w-[7.25rem]"
            loading={busy}
            onClick={onStop}
            size="sm"
            variant="secondary"
          >
            Stop ringing
          </Button>
        </div>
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
        className="flex min-h-10 items-center gap-2.5 rounded-control border border-edge bg-ok-wash px-3.5 py-2.5 text-small text-fg t-quick"
        role="status"
      >
        <StatusDot tone="ok" />
        <span>You acknowledged it{took ? ` after ${took}` : ""}. Sidetone reaches you.</span>
      </p>
    );
  }
  return (
    <p
      className="flex min-h-10 items-center gap-2 text-small text-pretty text-fg-muted t-quick"
      role="status"
    >
      <StatusDot tone="neutral" />
      <span>
        {ring.here
          ? "Stopped. It counts once you acknowledge a ring on your iPhone."
          : "That test page closed before you acknowledged it. Ring again when your iPhone is with you."}
      </span>
    </p>
  );
}
