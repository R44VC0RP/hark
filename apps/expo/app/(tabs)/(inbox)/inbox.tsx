import {
  type AlarmDto,
  HARK_APPROVE_ACTION_ID,
  HARK_DENY_ACTION_ID,
  HARK_NO_ACTION_ID,
  HARK_REPLY_ACTION_ID,
  HARK_YES_ACTION_ID,
  type InboxInteractionDto,
  type InboxLiveActivityDto,
  type InboxProjectSummaryDto,
} from "@hark/contracts";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import {
  type NativeStackNavigationProp,
  Stack,
  useFocusEffect,
  useNavigation,
  useRouter,
} from "expo-router";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, AppState, Pressable, StyleSheet, View } from "react-native";
import { AskRow } from "../../../src/components/inbox/ask-row";
import { ANSWER_LABELS, projectNameFor } from "../../../src/components/inbox/format";
import { LiveActivityRow } from "../../../src/components/inbox/live-activity-row";
import { ProjectRow } from "../../../src/components/inbox/project-row";
import { type RequestAction, RequestRow } from "../../../src/components/inbox/request-row";
import { NotificationsOffRow } from "../../../src/components/setup/notifications-off-row";
import { formatAlarmTime, listAlarms } from "../../../src/lib/alarms";
import { ApiError, api } from "../../../src/lib/api";
import {
  asksWaitingCount,
  promptsWaitingCount,
  publishInboxCounts,
  useDirectory,
  waitingCount,
} from "../../../src/lib/app-directory";
import {
  type AskInteraction,
  answerText,
  compareRequests,
  isAsk,
  isLater,
  onAskClosed,
  previewAsks,
} from "../../../src/lib/asks";
import { useSession } from "../../../src/lib/auth";
import { alertFailure, haptic } from "../../../src/lib/haptics";
import {
  answerFailure,
  clearSettledRequests,
  currentHandledIds,
  currentSettledRequests,
  markInteractionHandled,
  markInteractionQueued,
  outcomesOf,
  type RequestAnswer,
  type RequestOutcome,
  rememberInteraction,
  type SettledRequest,
  sendAnswer,
  settleRequests,
  showQueuedAnswers,
  useHandledInteractionIds,
  useSettledRequests,
} from "../../../src/lib/inbox-cache";
import { previewActive, previewPending, previewProjects } from "../../../src/lib/inbox-preview";
import { createFocusRefreshPolicy, createRefreshSequence } from "../../../src/lib/inbox-refresh";
import type { InteractionAnswer } from "../../../src/lib/interactions";
import { goTo } from "../../../src/lib/navigation";
import { noPagesMessage, pagingTeams } from "../../../src/lib/setup";
import { TabRootToolbar } from "../../../src/ui/account-button";
import { EmptyState, ErrorState, isNetworkError, LoadingState } from "../../../src/ui/empty-state";
import { List, Row, Section } from "../../../src/ui/list";
import { animateListChange } from "../../../src/ui/motion";
import { Text } from "../../../src/ui/text";
import { palette, space } from "../../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
/** The Inbox polls while it is mounted (the tabs keep it mounted). */
const POLL_MS = 15_000;
/** Relative times ("4 min ago", "13 min left") move on once a minute. */
const TICK_MS = 60_000;
/** Where a first-run Inbox points: how to send the first webhook or request. */
/**
 * A request that arrives while the Inbox is on screen ignores taps on its
 * answers until it has faded in (300 ms) and been on screen long enough to
 * be seen: a tap that lands sooner was aimed at what used to be there.
 * (At 700 ms a tap hammered at the spot got through 0.65 s after the row
 * began to fade in.)
 */
const ARRIVAL_GUARD_MS = 1_000;
/** The list's animated change (`animateListChange`): a moved row's second starts once it is in place. */
const LIST_CHANGE_MS = 300;
/** The notification actions that answer a request, as the Inbox words them. */
const PUSH_ANSWERS: Record<string, RequestAnswer> = {
  [HARK_APPROVE_ACTION_ID]: "approve",
  [HARK_DENY_ACTION_ID]: "deny",
  [HARK_YES_ACTION_ID]: "yes",
  [HARK_NO_ACTION_ID]: "no",
  [HARK_REPLY_ACTION_ID]: "reply",
};

interface Summary {
  pending: InboxInteractionDto[];
  active: InboxLiveActivityDto[];
  /** Empty on servers without the project inbox (legacy layout). */
  projects: InboxProjectSummaryDto[];
}

type LoadFailure = "network" | "other";

/** A Needs You row: an open request, or one that stopped waiting while on screen. */
interface RequestEntry {
  item: InboxInteractionDto;
  outcome: RequestOutcome | null;
}

/**
 * Open requests plus the settled ones, each once, in the order at rest
 * (SPEC 1.11): classic prompts and `now` asks, then `soon` asks, then
 * `later` asks, newest first inside each.
 */
function requestEntries(
  pending: readonly InboxInteractionDto[],
  settled: ReadonlyMap<string, SettledRequest>,
  handled: ReadonlySet<string>,
): RequestEntry[] {
  return [
    ...pending
      .filter((item) => !handled.has(item.id) && !settled.has(item.id))
      .map((item) => ({ item, outcome: null })),
    ...[...settled.values()].map(({ interaction, outcome }) => ({ item: interaction, outcome })),
  ].sort((a, b) => compareRequests(a.item, b.item));
}

/**
 * The request rows as shown: rest order, or the order pinned while the
 * Inbox is in sight, then split into Needs You and Later.
 */
function shownRequests(
  pending: readonly InboxInteractionDto[],
  settled: ReadonlyMap<string, SettledRequest>,
  handled: ReadonlySet<string>,
  order: readonly string[] | null,
): RequestEntry[] {
  const entries = requestEntries(pending, settled, handled);
  if (!order) return entries;
  const byId = new Map(entries.map((entry) => [entry.item.id, entry]));
  // One row per id, whatever the pinned order holds: two rows with one
  // key could let React reuse the wrong row's buttons.
  const pinned = new Set(order);
  return [
    ...[...pinned].flatMap((id) => byId.get(id) ?? []),
    ...entries.filter((entry) => !pinned.has(entry.item.id)),
  ];
}

/** Row ids top to bottom: Needs You, then Later. */
function shownIds(entries: readonly RequestEntry[]): string[] {
  return [
    ...entries.filter((entry) => !isLater(entry.item)),
    ...entries.filter((entry) => isLater(entry.item)),
  ].map((entry) => entry.item.id);
}

/** A section's count: how many still wait, in words once settled rows share it (V2-02). */
function waitingDetail(entries: readonly RequestEntry[]): string {
  const waiting = entries.filter((entry) => entry.outcome === null).length;
  return waiting === entries.length
    ? String(waiting)
    : waiting > 0
      ? `${waiting} waiting`
      : "None waiting";
}

/**
 * Inbox (DESIGN.md 5.3), the first tab and the reference screen: what needs
 * you (requests that expire), what is running (Live Activities), and what
 * arrived (projects), then History. `List` is the first child so the
 * scroll-edge glass and tab-bar minimise work. The bar holds one line: a bold
 * "Inbox" in its leading slot and the glass Account button trailing, both
 * centred on the bar by UIKit (no large-title row with the button alone).
 */
export default function InboxScreen() {
  const { data: session } = useSession();
  const router = useRouter();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const ready = Boolean(session || simulatorPreview);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // The requests whose answer is on its way: only their own buttons wait,
  // every other request stays answerable (R4: one hung answer disabled all).
  const [sendingIds, setSendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const directory = useDirectory();
  const teamsThatPage = pagingTeams(directory?.teams);
  const handled = useHandledInteractionIds();
  const settled = useSettledRequests();
  // While the Inbox is in sight, Needs You keeps every row where it is
  // (I2-01): requests that stop waiting stay with what happened, and new
  // ones join the end. `order` pins that order; null is newest first.
  const [order, setOrder] = useState<readonly string[] | null>(null);
  // What the screen shows, for the refresh and notification callbacks:
  // written with each change of `summary` and `order` (answered and settled
  // requests come from their store, which is always current).
  const shown = useRef<{ summary: Summary | null; order: readonly string[] | null }>({
    summary: null,
    order: null,
  });
  // A push or another tab has fully covered the Inbox (`transitionEnd`),
  // until it is focused again. A sheet only blurs it: the rows stay in view.
  const covered = useRef(false);
  // The first refresh once the Inbox is back in sight (after a push,
  // another tab or the background) shows rest order: newest first, not
  // arrivals pinned at the end below the fold (R3-P2-1).
  const restNext = useRef(false);
  // A pull to refresh is a drag, not a tap: its result arrives in rest
  // order, in one animated change (R3V-06).
  const pulling = useRef(false);
  // When each request that arrived in sight appeared (ARRIVAL_GUARD_MS).
  const arrivedAt = useRef(new Map<string, number>());
  const arrivedJustNow = useCallback((id: string) => {
    const arrived = arrivedAt.current.get(id);
    return arrived !== undefined && Date.now() - arrived < ARRIVAL_GUARD_MS;
  }, []);
  /** Back to rest: settled rows go, and arrivals take their place by age. */
  const restOrder = useCallback(() => {
    arrivedAt.current.clear();
    clearSettledRequests();
    shown.current = { ...shown.current, order: null };
    setOrder(null);
  }, []);
  const summaryJson = useRef("");
  const sending = useRef(new Set<string>());
  // Older/self-hosted servers without /api/inbox keep the legacy layout.
  const projectInboxSupported = useRef(true);
  // Orders overlapping refreshes (timer, focus, push, pull to refresh) so a
  // slow stale response never overwrites fresher state or the badge.
  const refreshSequence = useRef(createRefreshSequence()).current;
  // Alarms ringing right now: fetched softly with every refresh, and shown
  // only while one rings (no footprint otherwise; older servers 404).
  const [ringing, setRinging] = useState<AlarmDto[]>([]);
  const ringingJson = useRef("[]");
  const alarmsSupported = useRef(true);
  const refreshRinging = useCallback(() => {
    if (simulatorPreview || !alarmsSupported.current) return;
    void listAlarms("ringing", 5)
      .then(({ alarms }) => {
        const next = alarms.filter((alarm) => alarm.status === "ringing");
        const json = JSON.stringify(next.map((alarm) => [alarm.id, alarm.title, alarm.firedAt]));
        if (json === ringingJson.current) return;
        ringingJson.current = json;
        setRinging(next);
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 404) alarmsSupported.current = false;
      });
  }, []);

  const refresh = useCallback(async () => {
    refreshRinging();
    const token = refreshSequence.begin();
    let next: Summary;
    let totalUnread: number;
    if (simulatorPreview) {
      next = {
        pending: [...previewPending, ...previewAsks],
        active: previewActive,
        projects: previewProjects.projects,
      };
      totalUnread = previewProjects.totalUnread;
    } else {
      const [interactionResult, activityResult, projectResult] = await Promise.all([
        api.listPendingInteractions(),
        api.listActiveActivities(),
        projectInboxSupported.current
          ? api.listInboxProjects().catch((error: unknown) => {
              if (error instanceof ApiError && error.status === 404) {
                // The latch records a fact about the server, so it applies
                // even when a newer refresh supersedes this one.
                projectInboxSupported.current = false;
                return null;
              }
              throw error;
            })
          : Promise.resolve(null),
      ]);
      if (!refreshSequence.isCurrent(token)) return;
      // A request whose answer already waits in the retry queue (the app was
      // closed or killed while sending it) says so instead of offering its
      // buttons again (R4-02).
      await showQueuedAnswers(interactionResult.interactions);
      if (!refreshSequence.isCurrent(token)) return;
      next = {
        pending: interactionResult.interactions,
        active: activityResult.activities,
        projects: projectResult?.projects ?? [],
      };
      totalUnread = projectResult?.totalUnread ?? 0;
    }
    // Also sets the app icon badge (pending requests plus unread
    // notifications; the server never sends badge values itself). Later
    // asks don't count: the badges count Needs You (SPEC 6.1).
    publishInboxCounts({
      unread: totalUnread,
      waiting: waitingCount(next.pending),
      asksWaiting: asksWaitingCount(next.pending),
      promptsWaiting: promptsWaitingCount(next.pending),
    });
    setLoadFailure(null);
    const visible = !covered.current && AppState.currentState === "active";
    const atRest = pulling.current || restNext.current;
    if (visible) restNext.current = false;
    // Polling only re-renders when something changed.
    const json = JSON.stringify(next);
    if (json === summaryJson.current) return;
    const before = shown.current;
    if (visible && atRest) {
      // Where each row was on screen, before rest order lets them move.
      const was = before.summary
        ? shownIds(
            shownRequests(
              before.summary.pending,
              currentSettledRequests(),
              currentHandledIds(),
              before.order,
            ),
          )
        : null;
      // Settled rows fade out and arrivals fade in at their place by age in
      // the same animated change as the new data, not in two commits that
      // swapped rows in one frame (R3V-06).
      animateListChange();
      restOrder();
      if (was) {
        // Every row that moved or appeared ignores taps for a second once it
        // is in place, at any text size: on return to the app an ask that
        // arrived while away took the place of the row under the finger
        // (AR1-03, orchestrator ruling 3).
        const arrived = Date.now() + LIST_CHANGE_MS;
        const placed = shownIds(
          shownRequests(next.pending, currentSettledRequests(), currentHandledIds(), null),
        );
        for (const [index, id] of placed.entries()) {
          if (was[index] !== id) arrivedAt.current.set(id, arrived);
        }
      }
    } else if (before.summary && visible) {
      // In sight, a request that left the open list (answered on another
      // device, expired, withdrawn) stays where it is and says so, like one
      // answered here; one that arrived joins the end of Needs You, so no
      // answer button already on screen moves under a finger.
      const open = new Set(next.pending.map((item) => item.id));
      const vanished = before.summary.pending.filter(
        (item) =>
          !open.has(item.id) &&
          !currentHandledIds().has(item.id) &&
          !currentSettledRequests().has(item.id),
      );
      const outcomes = vanished.length > 0 ? await outcomesOf(vanished, Date.now()) : [];
      if (!refreshSequence.isCurrent(token)) return;
      const current = shown.current;
      const known = new Set(current.summary?.pending.map((item) => item.id));
      const arrivals = next.pending
        .filter((item) => !known.has(item.id) && !currentHandledIds().has(item.id))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      if (arrivals.length > 0) {
        const base =
          current.order ??
          requestEntries(
            current.summary?.pending ?? [],
            currentSettledRequests(),
            currentHandledIds(),
          ).map((entry) => entry.item.id);
        const arrived = Date.now() + LIST_CHANGE_MS;
        for (const item of arrivals) arrivedAt.current.set(item.id, arrived);
        // An arrival in Needs You pushes Later down: its rows ignore taps
        // as an arrival does, so a tap aimed at one of their buttons can't
        // land on the row that slid under the finger.
        if (arrivals.some((item) => !isLater(item))) {
          for (const entry of requestEntries(
            current.summary?.pending ?? [],
            currentSettledRequests(),
            currentHandledIds(),
          )) {
            if (isLater(entry.item)) arrivedAt.current.set(entry.item.id, arrived);
          }
        }
        const placed = new Set(base);
        const nextOrder = [
          ...base,
          ...arrivals.filter((item) => !placed.has(item.id)).map((item) => item.id),
        ];
        shown.current = { ...shown.current, order: nextOrder };
        // The new row fades in; only what is below Needs You slides down.
        animateListChange();
        setOrder(nextOrder);
      }
      settleRequests(outcomes);
    }
    summaryJson.current = json;
    shown.current = { ...shown.current, summary: next };
    setSummary(next);
  }, [refreshRinging, refreshSequence, restOrder]);

  const load = useCallback(() => {
    void refresh().catch((error: unknown) => {
      setLoadFailure(isNetworkError(error) ? "network" : "other");
    });
  }, [refresh]);

  useEffect(() => {
    if (!ready) return;
    load();
    const quiet = () => void refresh().catch(() => {});
    const timer = setInterval(quiet, POLL_MS);
    const received = Notifications.addNotificationReceivedListener(quiet);
    // An ask closed on the server (silent `interaction.closed`): it settles now.
    const closed = onAskClosed(quiet);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") quiet();
      else if (state === "background") {
        restOrder();
        restNext.current = true;
      }
    });
    return () => {
      clearInterval(timer);
      received.remove();
      closed();
      appState.remove();
    };
  }, [load, ready, refresh, restOrder]);

  // Settled requests stay in place and leave, and arrivals take their place
  // by age, only while nobody can be tapping them: once a pushed screen or
  // another tab has fully covered the Inbox, in the background, or on pull
  // to refresh. A row that left under a finger let a tap answer the next
  // request.
  useEffect(() => {
    // Fires once the Inbox is fully covered: a push or another tab (checked).
    // A sheet only blurs it, and the rows stay in view behind the sheet.
    const unsubscribeEnd = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) return;
      covered.current = true;
      restNext.current = true;
      restOrder();
    });
    const unsubscribeFocus = navigation.addListener("focus", () => {
      covered.current = false;
    });
    return () => {
      unsubscribeEnd();
      unsubscribeFocus();
      clearSettledRequests();
    };
  }, [navigation, restOrder]);

  // A request answered from its notification while the Inbox shows it was
  // answered here: it settles in place with that answer (the root layout
  // sends it), not as an answer from another device on the next refresh.
  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const answer = PUSH_ANSWERS[response.actionIdentifier];
      const data = response.notification.request.content.data as { interactionId?: unknown };
      if (!answer || typeof data?.interactionId !== "string") return;
      if (answer === "reply" && !response.userText?.trim()) return;
      if (covered.current || AppState.currentState !== "active") return;
      const item = shown.current.summary?.pending.find((entry) => entry.id === data.interactionId);
      if (item) markInteractionHandled(item, answer);
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  // Refresh when the Inbox regains focus (back from a project, a
  // notification or a sheet, where read state changes) instead of waiting for
  // the timer. The policy skips the mount focus, which the load above owns.
  const focusRefreshPolicy = useRef(createFocusRefreshPolicy()).current;
  const refreshRef = useRef(refresh);
  const readyRef = useRef(ready);
  useEffect(() => {
    refreshRef.current = refresh;
    readyRef.current = ready;
  }, [ready, refresh]);
  useFocusEffect(
    useCallback(() => {
      if (focusRefreshPolicy.onFocus(readyRef.current)) {
        void refreshRef.current().catch(() => {});
      }
      return () => focusRefreshPolicy.onBlur();
    }, [focusRefreshPolicy]),
  );

  // A pull whose data didn't change still clears settled rows: once the
  // refresh control has let go, they fade out and arrivals move to their
  // place by age. In the same commit as the control's end they left in one
  // frame (P2-02). A pull that brought new data did this already.
  const tidyAfterRefresh = useRef(false);
  useEffect(() => {
    if (refreshing || !tidyAfterRefresh.current) return;
    tidyAfterRefresh.current = false;
    if (currentSettledRequests().size === 0 && shown.current.order === null) return;
    animateListChange();
    restOrder();
  }, [refreshing, restOrder]);

  const onRefresh = async () => {
    setRefreshing(true);
    pulling.current = true;
    try {
      await refresh();
    } catch (error) {
      // Keep showing the last data; only an empty screen shows the failure.
      if (!summaryJson.current) setLoadFailure(isNetworkError(error) ? "network" : "other");
    } finally {
      pulling.current = false;
      tidyAfterRefresh.current = true;
      setRefreshing(false);
    }
  };

  /**
   * Sends an answer from a row (classic buttons, an ask's one-tap answers):
   * only that row waits, and it settles in place with what happened.
   */
  const answerWith = useCallback(
    async (item: InboxInteractionDto, answer: InteractionAnswer) => {
      if (sending.current.has(item.id) || arrivedJustNow(item.id)) return;
      sending.current.add(item.id);
      setSendingIds(new Set(sending.current));
      const { action } = answer;
      const text = answerText(item, {
        action,
        options: answer.action === "choose" ? answer.options : undefined,
      });
      // Asks are announced as answers ("Answer sent"); classic prompts by
      // their word, as before.
      const words = text ? "Answer sent" : ANSWER_LABELS[action];
      try {
        const sent = simulatorPreview ? "sent" : await sendAnswer(item, answer);
        if (sent === "sent") {
          haptic.success();
          // No list animation: the row stays and shows the answer where its
          // buttons were, so nothing moves under the finger that tapped.
          markInteractionHandled(item, action, text);
          // A second tap on the settled row is ignored for a moment (AR1-02).
          arrivedAt.current.set(item.id, Date.now());
          AccessibilityInfo.announceForAccessibility(words);
        } else if (sent === "offline" || sent === "slow") {
          // No response (no connection) or none in time (a hung
          // connection): the answer waits in the retry queue and goes out
          // when the connection works; the row says so, then shows what
          // really happened.
          haptic.warning();
          markInteractionQueued(item, action, sent, text);
          arrivedAt.current.set(item.id, Date.now());
          AccessibilityInfo.announceForAccessibility(
            `${words}, ${sent === "offline" ? "will send when you’re back online" : "will send when the connection responds"}`,
          );
        } else {
          // Already closed on the server (a stale tap after an answer on
          // another device): the row settles with what really happened,
          // never with the answer tapped here (R3-02).
          const [settledHere] = await outcomesOf([item], Date.now());
          haptic.warning();
          if (settledHere) {
            settleRequests([settledHere]);
            const { outcome } = settledHere;
            AccessibilityInfo.announceForAccessibility(
              outcome.kind === "answeredElsewhere"
                ? `${outcome.result}, answered on another device`
                : outcome.kind === "expired"
                  ? "Expired"
                  : outcome.kind === "withdrawn"
                    ? outcome.replaced
                      ? "Updated by the agent"
                      : "Withdrawn"
                    : "No longer waiting",
            );
          }
        }
        void refresh().catch(() => {});
      } catch (error) {
        // Not sent: the buttons come back (nothing settled) and it says so;
        // a request that changed shows its new version.
        alertFailure("Couldn’t Send Response", answerFailure(error));
        void refresh().catch(() => {});
      } finally {
        sending.current.delete(item.id);
        setSendingIds(new Set(sending.current));
      }
    },
    [arrivedJustNow, refresh],
  );

  /** A classic request's Approve/Deny or Yes/No. */
  const respond = useCallback(
    (item: InboxInteractionDto, action: RequestAction) => {
      if (action === "approve" || action === "deny" || action === "yes" || action === "no") {
        void answerWith(item, { action });
      }
    },
    [answerWith],
  );

  const answerAsk = useCallback(
    (item: AskInteraction, answer: InteractionAnswer) => void answerWith(item, answer),
    [answerWith],
  );

  const reply = useCallback(
    (item: InboxInteractionDto, projectName: string | null) => {
      if (arrivedJustNow(item.id)) return;
      rememberInteraction(item, projectName);
      router.push({ pathname: "/reply/[id]", params: { id: item.id } });
    },
    [arrivedJustNow, router],
  );

  /** Opens an ask's sheet (Choose…, Reply…, the row's text); `replyField` focuses its reply field. */
  const openAsk = useCallback(
    (item: AskInteraction, replyField: boolean) => {
      if (sending.current.has(item.id) || arrivedJustNow(item.id)) return;
      // A settled row's copy is the open request it was: its sheet loads
      // what the server has now and shows it closed (AR1-02).
      const settledHere = currentHandledIds().has(item.id) || currentSettledRequests().has(item.id);
      if (!settledHere) rememberInteraction(item, null);
      // Swipe first: an open ask opens the card deck at that ask; the deck
      // has its reply field and every answer. A settled row opens its sheet,
      // which shows it closed.
      router.push(
        settledHere
          ? { pathname: "/asks/[id]", params: { id: item.id } }
          : {
              pathname: "/asks/deck",
              params: replyField ? { askId: item.id, focus: "reply" } : { askId: item.id },
            },
      );
    },
    [arrivedJustNow, router],
  );

  const projects = summary?.projects ?? [];
  const active = summary?.active ?? [];
  // Open requests plus the settled ones, each in its own place: newest
  // first at rest, in the pinned order while the Inbox is in sight.
  const requests = useMemo(
    () => shownRequests(summary?.pending ?? [], settled, handled, order),
    [handled, order, settled, summary],
  );
  // Needs You holds classic prompts and `now` and `soon` asks; Later the
  // `later` asks, with the same rows (SPEC 6.1). Each keeps the pinned order.
  // A settled row the cache lets go of on its own (a moment after its
  // answer shows) fades out and its neighbours slide up, instead of the list
  // snapping. LayoutAnimation must be configured before the commit that
  // removes the row, so this runs in render; configuring twice is harmless.
  // Only while the Inbox itself is focused and in the foreground: under a
  // sheet that is closing, Fabric aborts on an animated commit.
  const previousIds = useRef<ReadonlySet<string> | null>(null);
  const requestIds = new Set(requests.map((request) => request.item.id));
  if (
    previousIds.current &&
    navigation.isFocused() &&
    !covered.current &&
    AppState.currentState === "active" &&
    [...previousIds.current].some((id) => !requestIds.has(id))
  ) {
    animateListChange();
  }
  previousIds.current = requestIds;
  const needsYou = requests.filter((request) => !isLater(request.item));
  const later = requests.filter((request) => isLater(request.item));
  const { openAskCount, openAskProjectCount } = useMemo(() => {
    const keys = new Set<string>();
    let count = 0;
    for (const request of requests) {
      if (request.outcome !== null || !isAsk(request.item)) continue;
      count += 1;
      keys.add(request.item.projectId ?? "__unfiled__");
    }
    return { openAskCount: count, openAskProjectCount: keys.size };
  }, [requests]);
  const reviewAsksRow =
    openAskCount > 0 ? (
      <Row
        accessibilityHint="Opens the card-by-card review deck for open asks"
        chevron
        onPress={() => router.push("/asks/deck")}
        subtitle={
          openAskProjectCount > 1
            ? `Swipe through questions across ${openAskProjectCount} projects`
            : "Swipe through open agent questions"
        }
        symbol="rectangle.stack.fill"
        symbolColor="accent"
        testID="inbox-review-asks"
        title={openAskCount === 1 ? "Review 1 Ask" : `Review ${openAskCount} Asks`}
        titleVariant="headline"
      />
    ) : null;
  const empty = requests.length === 0 && active.length === 0 && projects.length === 0;
  const row = ({ item, outcome }: RequestEntry) =>
    isAsk(item) ? (
      <AskRow
        busy={sendingIds.has(item.id)}
        item={item}
        key={item.id}
        now={now}
        onAnswer={answerAsk}
        onOpen={openAsk}
        outcome={outcome}
        projectName={projectNameFor(item, projects)}
        sending={sendingIds.has(item.id)}
      />
    ) : (
      <RequestRow
        busy={sendingIds.has(item.id)}
        item={item}
        key={item.id}
        now={now}
        outcome={outcome}
        onRespond={respond}
        onReply={reply}
        projectName={projectNameFor(item, projects)}
        sending={sendingIds.has(item.id)}
      />
    );

  return (
    <>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.View hidesSharedBackground>
          <Text
            accessibilityRole="header"
            allowFontScaling={false}
            style={styles.title}
            variant="title1"
          >
            Inbox
          </Text>
        </Stack.Toolbar.View>
      </Stack.Toolbar>
      <TabRootToolbar />
      <List onRefresh={summary || loadFailure ? onRefresh : undefined} refreshing={refreshing}>
        {ringing[0] ? (
          <RingingBanner
            alarm={ringing[0]}
            more={ringing.length - 1}
            onPress={(id) => router.push({ pathname: "/alarms/[id]", params: { id } })}
          />
        ) : null}
        {summary === null ? (
          loadFailure ? (
            <ErrorState
              network={loadFailure === "network"}
              onRetry={() => {
                setLoadFailure(null);
                load();
              }}
              title="Couldn’t Load Inbox"
            />
          ) : (
            <LoadingState />
          )
        ) : (
          <>
            <NotificationsOffRow />
            {needsYou.length > 0 ? (
              <Section detail={waitingDetail(needsYou)} prominent title="Needs You">
                {reviewAsksRow}
                {needsYou.map(row)}
              </Section>
            ) : null}
            {later.length > 0 ? (
              <Section detail={waitingDetail(later)} prominent title="Later">
                {needsYou.length === 0 ? reviewAsksRow : null}
                {later.map(row)}
              </Section>
            ) : null}
            {active.length > 0 ? (
              <Section prominent title="In Progress">
                {active.map((item) => (
                  <LiveActivityRow item={item} key={item.id} />
                ))}
              </Section>
            ) : null}
            {projects.length > 0 ? (
              <Section prominent title="Projects">
                {projects.map((item) => (
                  <ProjectRow item={item} key={item.projectId ?? "unfiled"} now={now} />
                ))}
              </Section>
            ) : null}
            {/*
              Someone a team can page learns when a page will reach them; a
              developer gets the webhook URL in the app (no trip to Safari).
            */}
            {empty ? (
              teamsThatPage.length > 0 ? (
                <EmptyState
                  actionTitle="See On Call"
                  message={noPagesMessage(teamsThatPage, directory?.oncall, now)}
                  onAction={() => goTo("/oncall")}
                  symbol="bell.badge"
                  title="No Pages Right Now"
                />
              ) : (
                <EmptyState
                  actionTitle="Connect a Service"
                  message="Requests, progress and notifications from your agents and scripts show up here."
                  onAction={() => router.push("/connect")}
                  symbol="tray"
                  title="Your Inbox Is Empty"
                />
              )
            ) : null}
            <Section>
              <Row
                accessibilityHint="Shows past notifications, Live Activities and responses"
                chevron
                onPress={() => router.push("/history")}
                symbol="clock.arrow.circlepath"
                title="History"
              />
            </Section>
          </>
        )}
      </List>
    </>
  );
}

/**
 * An alarm ringing now: one compact, high-contrast line at the top of the
 * Inbox that opens it. Nothing at all when no alarm rings.
 */
function RingingBanner({
  alarm,
  more,
  onPress,
}: {
  alarm: AlarmDto;
  more: number;
  onPress: (id: string) => void;
}) {
  const time = formatAlarmTime(alarm.firedAt ?? alarm.fireAt);
  const detail = more > 0 ? `Ringing · ${time} · +${more} more` : `Ringing · ${time}`;
  return (
    <Pressable
      accessibilityHint="Opens the alarm to dismiss or snooze it"
      accessibilityLabel={`Alarm ringing: ${alarm.title}. ${detail}`}
      accessibilityRole="button"
      onPress={() => onPress(alarm.id)}
      style={({ pressed }) => [styles.ringing, pressed && styles.ringingPressed]}
      testID="inbox-ringing-alarm"
    >
      <SymbolView
        name="alarm.waves.left.and.right.fill"
        size={22}
        tintColor={palette.onAccent}
        type="monochrome"
      />
      <View style={styles.ringingCopy}>
        <Text color="onAccent" numberOfLines={1} variant="headline">
          {alarm.title}
        </Text>
        <Text
          color="onAccent"
          numberOfLines={1}
          style={styles.ringingDetail}
          tabular
          variant="footnote"
        >
          {detail}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={14} tintColor={palette.onAccent} weight="semibold" />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  ringing: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    marginTop: space.xs,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    minHeight: 56,
    borderRadius: 18,
    borderCurve: "continuous",
    backgroundColor: palette.danger,
  },
  ringingPressed: {
    opacity: 0.85,
  },
  ringingCopy: {
    flex: 1,
    minWidth: 0,
  },
  ringingDetail: {
    opacity: 0.9,
  },
  /** 28-pt bold, sized to the 44-pt bar so it centres on the Account button's line. */
  title: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "700",
    letterSpacing: 0.36,
  },
});
