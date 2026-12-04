import type { TeamDto } from "@hark/contracts";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { api } from "./api";
import { ApiError } from "./api-error";
import { haptic } from "./haptics";
import { markTested, pendingTestPage, setPendingTestPage, testedAt } from "./setup";

/** How often a ringing test page is checked while the app is open. */
const POLL_MS = 3000;

export type TestPageStatus =
  | { kind: "idle"; error: string | null }
  | { kind: "sending" }
  | { kind: "ringing" }
  | { kind: "done"; at: string };

/**
 * The group a test page goes to: the first on-call group whose rotation
 * has this person, else the first group of their first paging team.
 */
async function testGroupId(teams: TeamDto[], userId: string): Promise<string | null> {
  let fallback: string | null = null;
  for (const team of teams) {
    const { groups } = await api.listOncallGroups(team.id);
    const mine = groups.find((group) =>
      group.rotation.members.some((member) => member.userId === userId),
    );
    if (mine) return mine.id;
    fallback ??= groups[0]?.id ?? null;
  }
  return fallback;
}

function initialStatus(): TestPageStatus {
  const at = testedAt();
  if (at) return { kind: "done", at };
  return pendingTestPage() ? { kind: "ringing" } : { kind: "idle", error: null };
}

/**
 * Set Up's last paging step: a test page that rings only this person, with
 * the real page push, so they hear a page before a real one comes. The page
 * it sent is kept across launches; while it rings it is checked every few
 * seconds and whenever the app comes back (acknowledged from the lock
 * screen while the app was in the background). Once acknowledged, this
 * device counts as proven, per install (`markTested`).
 */
export function useTestPage(
  teams: TeamDto[],
  userId: string | undefined,
): [TestPageStatus, () => Promise<void>] {
  const [status, setStatus] = useState<TestPageStatus>(initialStatus);

  const check = useCallback(async () => {
    const pageId = pendingTestPage();
    if (!pageId) return;
    try {
      const { page } = await api.getPage(pageId);
      if (page.acknowledgedAt) {
        markTested(page.acknowledgedAt);
        haptic.success();
        setStatus({ kind: "done", at: page.acknowledgedAt });
      } else if (page.status !== "triggered") {
        // Closed unanswered (after 15 minutes) or replaced by a newer test.
        setPendingTestPage(null);
        setStatus({
          kind: "idle",
          error: "The test page ended before it was acknowledged. Send another.",
        });
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) {
        setPendingTestPage(null);
        setStatus({ kind: "idle", error: null });
      }
      // Offline: it keeps ringing and is checked again.
    }
  }, []);

  const ringing = status.kind === "ringing";
  useFocusEffect(
    useCallback(() => {
      if (ringing) void check();
    }, [ringing, check]),
  );
  useEffect(() => {
    if (!ringing) return;
    const interval = setInterval(() => void check(), POLL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void check();
    });
    return () => {
      clearInterval(interval);
      subscription.remove();
    };
  }, [ringing, check]);

  const send = useCallback(async () => {
    if (!userId) return;
    setStatus({ kind: "sending" });
    try {
      const groupId = await testGroupId(teams, userId);
      if (!groupId) {
        setStatus({ kind: "idle", error: "There’s no on-call group to page yet." });
        return;
      }
      const { page } = await api.sendTestPage(groupId);
      setPendingTestPage(page.id);
      setStatus({ kind: "ringing" });
    } catch (cause) {
      setStatus({
        kind: "idle",
        error:
          cause instanceof ApiError && cause.status === 429
            ? "Too many pages just now. Try again in a minute."
            : cause instanceof Error && cause.message
              ? cause.message
              : "Couldn’t send the test page. Check your connection, then try again.",
      });
    }
  }, [teams, userId]);

  return [status, send];
}
