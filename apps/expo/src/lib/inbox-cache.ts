import type { InboxInteractionDto } from "@hark/contracts";
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { ANSWER_LABELS } from "../components/inbox/format";
import { ApiError, api } from "./api";
import { actionOfStatus, answeredOptions, answerText, isAsk } from "./asks";
import {
  DEVICE_ID_KEY,
  flushInteractionResponses,
  type InteractionAnswer,
  leaveAnswerToQueue,
  onQueuedResponseDone,
  removeQueuedAnswer,
  saveAnswerBeforeSending,
  visitQueuedAnswers,
} from "./interactions";

/**
 * Hands a request from the Inbox to the Reply sheet (DESIGN.md 5.5) and
 * remembers which requests stopped waiting while the Inbox showed them
 * (answered here, answered elsewhere, expired, withdrawn), so they stay in
 * place with what happened instead of vanishing under a finger. In memory
 * only: a relaunch starts empty (the sheet then shows "Request Unavailable").
 */

export interface CachedInteraction {
  interaction: InboxInteractionDto;
  /** The project the Inbox matched it to, for the sheet's context line. */
  projectName: string | null;
}

/**
 * The answers a request can get. Classic prompts take the first five; asks
 * also take a choice, Ask for More Context and Dismiss (SPEC 2.6).
 */
export type RequestAnswer =
  | "approve"
  | "deny"
  | "yes"
  | "no"
  | "reply"
  | "choose"
  | "more_context"
  | "dismiss";

/**
 * Why an answer waits in the retry queue: no response at all (no
 * connection), or none within `ANSWER_WAIT_MS` (a connection that hangs).
 */
export type QueueReason = "offline" | "slow";

/**
 * Why a request the Inbox shows stopped waiting: answered here, answered
 * here without a connection (the answer waits in the retry queue), answered
 * on another device (with History's word for the answer, "Approved", when
 * the server gave it), past its expiry, withdrawn by whoever asked (or, for
 * an ask, replaced by a newer version), or gone for a reason the app could
 * not learn. `text` is how an ask's row words its answer (the chosen
 * label, a custom "Merge Now"); classic rows use History's words.
 */
export type RequestOutcome =
  | { kind: "answered"; answer: RequestAnswer; text?: string }
  | { kind: "queued"; answer: RequestAnswer; reason: QueueReason; text?: string }
  | { kind: "answeredElsewhere"; result: string; answer?: RequestAnswer }
  | { kind: "expired" }
  | { kind: "withdrawn"; replaced?: { by: string | null } }
  | { kind: "gone" };

/** A request that stopped waiting while on screen, still shown in place in the Inbox. */
export interface SettledRequest {
  interaction: InboxInteractionDto;
  outcome: RequestOutcome;
}

/** An answer given here, as its row words it. */
interface GivenAnswer {
  interaction: InboxInteractionDto;
  answer: RequestAnswer;
  text?: string;
}

/**
 * An unsent answer in the ask sheet (SPEC 6.6): the typed note (or reply)
 * and the options selected with it. Kept only while it has text, like a
 * reply draft.
 */
export interface AskDraft {
  note: string;
  selected: string[];
  /**
   * The labels chosen on a version the agent replaced: the new version
   * selects those of its options with the same labels, nothing else.
   */
  labels?: string[];
}

const interactions = new Map<string, CachedInteraction>();
/** Answers given here that wait in the retry queue, until it sends or drops them. */
const queuedAnswers = new Map<string, GivenAnswer>();
const drafts = new Map<string, string>();
const askDrafts = new Map<string, AskDraft>();
let handled: ReadonlySet<string> = new Set();
let settled: ReadonlyMap<string, SettledRequest> = new Map();
let cacheGeneration = 0;
const listeners = new Set<() => void>();

/**
 * How long a row answered here keeps showing its answer ("Replied",
 * "Approve · Answer sent") before it leaves the Inbox: long enough to see
 * the answer counted, short enough that answered rows never pile up.
 */
export const SETTLED_DISPLAY_MS = 1_400;
/** The pending auto-dismiss of each answered row, by request ID. */
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();

function notify() {
  for (const listener of listeners) listener();
}

/**
 * Takes an answered row out of the Inbox after `SETTLED_DISPLAY_MS`. Its ID
 * stays in `handled`, so the server's list can't bring it back before it
 * catches up. A row that went back to waiting in the retry queue stays.
 */
function dismissAfterDisplay(id: string): void {
  const generation = cacheGeneration;
  const existing = dismissTimers.get(id);
  if (existing) clearTimeout(existing);
  dismissTimers.set(
    id,
    setTimeout(() => {
      dismissTimers.delete(id);
      if (generation !== cacheGeneration) return;
      const request = settled.get(id);
      if (!request || request.outcome.kind === "queued") return;
      settled = new Map([...settled].filter(([key]) => key !== id));
      notify();
    }, SETTLED_DISPLAY_MS),
  );
}

/** Clears all in-memory inbox state on sign-out or account deletion. */
export function resetInboxCache(): void {
  cacheGeneration += 1;
  interactions.clear();
  queuedAnswers.clear();
  drafts.clear();
  askDrafts.clear();
  lateAttempts.clear();
  for (const timer of dismissTimers.values()) clearTimeout(timer);
  dismissTimers.clear();
  handled = new Set();
  settled = new Map();
  notify();
}

/** Called by the Inbox right before it opens the Reply sheet. */
export function rememberInteraction(
  interaction: InboxInteractionDto,
  projectName: string | null,
): void {
  interactions.set(interaction.id, { interaction, projectName });
}

export function cachedInteraction(id: string): CachedInteraction | null {
  return interactions.get(id) ?? null;
}

/**
 * Called once a response was sent for this request. The Inbox keeps the
 * row where it is and shows the answer in place of its buttons for
 * `SETTLED_DISPLAY_MS` (or until `clearSettledRequests()`), then drops it. `text` words an ask's answer (the
 * chosen label); without it an ask's row says its default words.
 */
export function markInteractionHandled(
  interaction: InboxInteractionDto,
  answer: RequestAnswer,
  text: string | undefined = answerText(interaction, { action: answer }),
): void {
  const { id } = interaction;
  if (handled.has(id)) return;
  handled = new Set([...handled, id]);
  settled = new Map([
    ...settled,
    [id, { interaction, outcome: { kind: "answered", answer, ...(text ? { text } : {}) } }],
  ]);
  interactions.delete(id);
  drafts.delete(id);
  askDrafts.delete(id);
  notify();
  dismissAfterDisplay(id);
}

/**
 * Called when an answer given here got no response from the server and
 * waits in the retry queue: the row keeps its place and says it will be
 * sent; once the queue sends it (or the server refuses it) the row shows
 * what really happened (`onQueuedResponseDone` below).
 */
export function markInteractionQueued(
  interaction: InboxInteractionDto,
  answer: RequestAnswer,
  reason: QueueReason,
  text: string | undefined = answerText(interaction, { action: answer }),
): void {
  const { id } = interaction;
  if (handled.has(id)) return;
  handled = new Set([...handled, id]);
  settled = new Map([
    ...settled,
    [id, { interaction, outcome: { kind: "queued", answer, reason, ...(text ? { text } : {}) } }],
  ]);
  queuedAnswers.set(id, { interaction, answer, ...(text ? { text } : {}) });
  interactions.delete(id);
  drafts.delete(id);
  askDrafts.delete(id);
  notify();
}

/** An answer given here, settled as answered (sent, or delivered by the queue). */
function answered({ interaction, answer, text }: GivenAnswer): SettledRequest {
  return { interaction, outcome: { kind: "answered", answer, ...(text ? { text } : {}) } };
}

/**
 * A row still on screen takes its real outcome (a queued answer resolved),
 * shows it for `SETTLED_DISPLAY_MS`, then leaves the Inbox.
 */
function resettle(request: SettledRequest): void {
  const { id } = request.interaction;
  if (!settled.has(id)) return;
  settled = new Map([...settled, [id, request]]);
  notify();
  if (request.outcome.kind !== "queued") dismissAfterDisplay(id);
}

/**
 * The server refused a queued answer (or the queue no longer has it): if
 * the request still waits, the answer didn't count and its buttons come
 * back; else the row says how it closed (answered here or on another
 * device, expired, withdrawn).
 */
async function settleRefused(given: GivenAnswer, generation = cacheGeneration): Promise<void> {
  const { interaction } = given;
  const open = await api.listPendingInteractions().then(
    (result) => result.interactions,
    () => null,
  );
  if (generation !== cacheGeneration) return;
  if (open?.some((item) => item.id === interaction.id)) {
    handled = new Set([...handled].filter((id) => id !== interaction.id));
    settled = new Map([...settled].filter(([id]) => id !== interaction.id));
    notify();
    return;
  }
  const [closed] = await outcomesOf([interaction], Date.now());
  if (generation !== cacheGeneration || !closed) return;
  // An earlier attempt may have reached the server after all (one that
  // timed out, lost its response, or was out when the app was closed or
  // killed), and the queue's retry was then refused as already answered:
  // a request that closed with exactly this answer got this answer. An
  // ask's outcome already says so (the server records the device).
  const ours =
    !isAsk(interaction) &&
    closed.outcome.kind === "answeredElsewhere" &&
    closed.outcome.result === ANSWER_LABELS[given.answer];
  resettle(ours ? answered(given) : closed);
}

/**
 * Answers whose first attempt got no response within `ANSWER_WAIT_MS`: the
 * request is still out and may yet arrive; resolves true if it did.
 */
const lateAttempts = new Map<string, Promise<boolean>>();

/** How long a refused retry waits for a late first attempt to finish. */
const LATE_ATTEMPT_WAIT_MS = 30_000;

/** A late first attempt arrived: the answer counted, so the queued retry isn't needed. */
function lateAttemptArrived(id: string, generation: number): void {
  if (generation !== cacheGeneration) return;
  lateAttempts.delete(id);
  void removeQueuedAnswer(id).catch(() => {});
  const queued = queuedAnswers.get(id);
  if (!queued) return;
  queuedAnswers.delete(id);
  resettle(answered(queued));
}

onQueuedResponseDone((id, delivered) => {
  const generation = cacheGeneration;
  const queued = queuedAnswers.get(id);
  if (!queued) return;
  queuedAnswers.delete(id);
  if (delivered) {
    lateAttempts.delete(id);
    resettle(answered(queued));
    return;
  }
  // Refused (already answered, withdrawn, expired, changed). If the first
  // attempt is still out, it may be the answer the server already has.
  const late = lateAttempts.get(id);
  lateAttempts.delete(id);
  const arrived = late
    ? Promise.race([
        late,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), LATE_ATTEMPT_WAIT_MS)),
      ])
    : Promise.resolve(false);
  void arrived.then((yes) => {
    if (generation !== cacheGeneration) return;
    if (yes) resettle(answered(queued));
    else void settleRefused(queued, generation);
  });
});

/**
 * Open requests that already have an answer waiting in the retry queue
 * (given in the app before it was closed or killed, or from a notification
 * without a connection): their rows say it will be sent instead of offering
 * the buttons again, and settle when the queue sends it (R4-02). And a row
 * that says its answer waits when the queue no longer has it (sent or
 * dropped without word reaching this row) takes the server's real outcome,
 * so no row stays on "Will send" for ever. Called with each list the Inbox
 * loads.
 */
export async function showQueuedAnswers(open: readonly InboxInteractionDto[]): Promise<void> {
  const generation = cacheGeneration;
  const byId = new Map(open.map((item) => [item.id, item]));
  let found = false;
  const orphans: GivenAnswer[] = [];
  await visitQueuedAnswers((answers) => {
    if (generation !== cacheGeneration) return;
    const waiting = new Set(answers.map((item) => item.interactionId));
    for (const { interactionId, input } of answers) {
      const interaction = byId.get(interactionId);
      if (!interaction || handled.has(interactionId)) continue;
      markInteractionQueued(
        interaction,
        input.action,
        "slow",
        answerText(interaction, {
          action: input.action,
          options: input.action === "choose" ? input.options : undefined,
        }),
      );
      found = true;
    }
    for (const [id, queued] of queuedAnswers) {
      if (waiting.has(id)) continue;
      queuedAnswers.delete(id);
      orphans.push(queued);
    }
  });
  if (generation !== cacheGeneration) return;
  if (found) void flushInteractionResponses();
  for (const orphan of orphans) void settleRefused(orphan, generation);
}

/**
 * Requests that left the server's open list while the Inbox showed them
 * (answered on another device, expired, withdrawn): they stay in place like
 * the ones answered here, with what happened.
 */
export function settleRequests(requests: readonly SettledRequest[]): void {
  const fresh = requests.filter(({ interaction }) => !settled.has(interaction.id));
  if (fresh.length === 0) return;
  settled = new Map([
    ...settled,
    ...fresh.map((request) => [request.interaction.id, request] as const),
  ]);
  notify();
}

/**
 * Takes the settled rows out of the Inbox. Only while nobody can tap them:
 * the Inbox is out of sight, or after a pull to refresh.
 */
export function clearSettledRequests(): void {
  // An answer still waiting in the retry queue stays, so the person can
  // see it hasn't been sent yet; it settles once the queue sends it or the
  // server refuses it, and goes with the next tidy after that.
  const waiting = new Map([...settled].filter(([, request]) => request.outcome.kind === "queued"));
  if (waiting.size === settled.size) return;
  settled = waiting;
  notify();
}

/**
 * A request that leaves the open list within this long of its expiry
 * expired (the server's clock decides, and the two clocks differ a little).
 */
const EXPIRY_SLACK_MS = 60_000;

/**
 * What closed an ask, from the server's own record of it: which answer and
 * on which device, withdrawn or replaced by a newer version, or expired
 * (SPEC 6.1: "Updated" and "Withdrawn" are exact). Still open but no longer
 * listed (past the list's limit) reads as gone, so the row stays in place.
 */
export function askOutcome(latest: InboxInteractionDto, deviceId: string | null): RequestOutcome {
  const action = actionOfStatus(latest.status);
  if (action) {
    const text =
      answerText(latest, { action, options: answeredOptions(latest.ask?.answer ?? null) }) ??
      ANSWER_LABELS[action];
    return deviceId !== null && latest.respondingDeviceId === deviceId
      ? { kind: "answered", answer: action, text }
      : { kind: "answeredElsewhere", result: text, answer: action };
  }
  if (latest.status === "expired") return { kind: "expired" };
  if (latest.status === "canceled") {
    return latest.ask?.cancelReason === "replaced"
      ? { kind: "withdrawn", replaced: { by: latest.ask.replacedById } }
      : { kind: "withdrawn" };
  }
  return { kind: "gone" };
}

/**
 * What happened to requests that left the server's open list. Asks ask the
 * server (`GET /api/interactions/:id`). Classic prompts: past their expiry,
 * answered (History's response feed has the answer, but not where it was
 * given), else withdrawn by whoever asked; without the feed it can't tell
 * answered from withdrawn.
 */
export async function outcomesOf(
  vanished: readonly InboxInteractionDto[],
  now: number,
): Promise<SettledRequest[]> {
  const expired = (item: InboxInteractionDto) =>
    Date.parse(item.expiresAt) <= now + EXPIRY_SLACK_MS;
  const asks = vanished.filter(isAsk);
  const deviceId =
    asks.length > 0 ? await SecureStore.getItemAsync(DEVICE_ID_KEY).catch(() => null) : null;
  const askOutcomes = new Map(
    await Promise.all(
      asks.map(async (ask) => {
        const outcome = await api.getInteraction(ask.id).then(
          ({ interaction }) => askOutcome(interaction, deviceId),
          (error: unknown): RequestOutcome | null =>
            error instanceof ApiError && error.status === 404 ? { kind: "gone" } : null,
        );
        return [ask.id, outcome] as const;
      }),
    ),
  );
  let answers: Map<string, string | null> | null = new Map();
  if (vanished.some((item) => !expired(item) && !askOutcomes.get(item.id))) {
    answers = await api.listActivityFeed("response", 0).then(
      (page) => new Map(page.items.map((entry) => [entry.id, entry.result])),
      () => null,
    );
  }
  return vanished.map((interaction): SettledRequest => {
    const asked = askOutcomes.get(interaction.id);
    if (asked) return { interaction, outcome: asked };
    const result = answers?.get(`response:${interaction.id}`);
    if (result) return { interaction, outcome: { kind: "answeredElsewhere", result } };
    if (expired(interaction)) return { interaction, outcome: { kind: "expired" } };
    return { interaction, outcome: { kind: answers ? "withdrawn" : "gone" } };
  });
}

/**
 * How long an answer given in the app waits for the server before it goes
 * to the retry queue. The API answers in milliseconds and a slow but
 * working mobile link in a second or two; a connection that accepts the
 * request and never answers (common on a bad network) otherwise kept the
 * row on "Sending…" for over 86 s (R4). 10 s is several times a slow link's
 * worst case and still short enough that nobody keeps waiting on a spinner.
 */
export const ANSWER_WAIT_MS = 10_000;

/**
 * Sends an answer given in the app (the Inbox's buttons, the Reply sheet)
 * straight to the server: the person is looking at the request and should
 * learn at once whether the answer counted (R3-02). It is saved in the
 * retry queue that notification actions use first, as before the redesign,
 * so it survives the app being closed or killed while the request is out
 * (R4-02); the queue leaves it alone while this attempt is out. Resolves
 * "sent"; "taken" when the server says the request already closed (answered
 * on another device, withdrawn, expired: ask `outcomesOf` which); either
 * way, and when the server refuses it (thrown), it leaves the queue.
 * "offline" when no response came back at all (no connection) and "slow"
 * when none came within `ANSWER_WAIT_MS`: the saved answer is then the
 * queue's to send when the connection works. A slow first attempt may still
 * arrive; it can't count twice, because the server takes one answer per
 * request and refuses the other with a conflict, and the row ends up
 * showing whichever answer the server kept (`lateAttempts`,
 * `onQueuedResponseDone`).
 */
export async function sendAnswer(
  interaction: InboxInteractionDto,
  answer: InteractionAnswer,
): Promise<"sent" | "taken" | QueueReason> {
  const deviceId = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (!deviceId) throw new Error("This device isn’t registered with Sidetone.");
  const input = { ...answer, actionDigest: interaction.actionDigest };
  await saveAnswerBeforeSending(interaction.id, input);
  const generation = cacheGeneration;
  const attempt = api.respondToInteraction(interaction.id, { ...input, deviceId });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<"slow">((resolve) => {
    timer = setTimeout(() => resolve("slow"), ANSWER_WAIT_MS);
  });
  try {
    const first = await Promise.race([attempt.then(() => "sent" as const), wait]);
    if (first === "sent") {
      await removeQueuedAnswer(interaction.id).catch(() => {});
      return "sent";
    }
    lateAttempts.set(
      interaction.id,
      attempt.then(
        () => true,
        () => false,
      ),
    );
    attempt.then(
      () => lateAttemptArrived(interaction.id, generation),
      () => {},
    );
    leaveAnswerToQueue(interaction.id);
    return "slow";
  } catch (error) {
    // No HTTP response (an ApiError always has one): keep the answer.
    if (!(error instanceof ApiError)) {
      leaveAnswerToQueue(interaction.id);
      return "offline";
    }
    // Any response settles it here; the queue must not send it again.
    await removeQueuedAnswer(interaction.id).catch(() => {});
    // 409 "already terminal" (the other 409 is a changed request, an error).
    const taken = error.status === 404 || (error.status === 409 && /terminal/i.test(error.message));
    if (taken) return "taken";
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why an answer wasn't sent, in words for an alert: a request that changed
 * since it appeared (a conflict that isn't "already answered") gets a plain
 * sentence instead of the server's "Interaction action digest mismatch".
 */
export function answerFailure(error: unknown): unknown {
  if (error instanceof ApiError && error.status === 409) {
    return new Error(
      "The request changed after it appeared, so your answer wasn’t sent. Check the new version and answer again.",
    );
  }
  return error;
}

/** An unsent reply, kept per request so closing the sheet never loses it. */
export function replyDraft(id: string): string {
  return drafts.get(id) ?? "";
}

/** An ask's unsent note (or reply) and the options selected with it. */
export function askDraft(id: string): AskDraft | null {
  return askDrafts.get(id) ?? null;
}

/** Keeps the draft while it has text; without text there is nothing to keep. */
export function saveAskDraft(id: string, draft: AskDraft): void {
  const had = askDrafts.has(id);
  const labels = draft.labels && draft.labels.length > 0 ? [...draft.labels] : undefined;
  if (draft.note.trim() || labels) {
    askDrafts.set(id, {
      note: draft.note,
      selected: [...draft.selected],
      ...(labels ? { labels } : {}),
    });
  } else askDrafts.delete(id);
  // The Inbox row says when a draft waits ("Edit Draft…"); only its presence matters.
  if (had !== askDrafts.has(id)) notify();
}

export function saveReplyDraft(id: string, text: string): void {
  const had = drafts.has(id);
  if (text.trim()) drafts.set(id, text);
  else drafts.delete(id);
  // The Inbox row says when a draft waits (P2-07); only its presence matters.
  if (had !== drafts.has(id)) notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The current sets, for callbacks that run outside a render (the Inbox's refresh). */
export function currentHandledIds(): ReadonlySet<string> {
  return handled;
}

export function currentSettledRequests(): ReadonlyMap<string, SettledRequest> {
  return settled;
}

/** IDs answered in this session; the Inbox leaves them out of the server's list. */
export function useHandledInteractionIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => handled);
}

/** Whether an unsent reply is saved for this request. */
export function useHasReplyDraft(id: string): boolean {
  return useSyncExternalStore(subscribe, () => drafts.has(id));
}

/** Whether an unsent note or reply is saved for this ask. */
export function useHasAskDraft(id: string): boolean {
  return useSyncExternalStore(subscribe, () => askDrafts.has(id));
}

/** Requests that stopped waiting while on screen and still show in place, with what happened. */
export function useSettledRequests(): ReadonlyMap<string, SettledRequest> {
  return useSyncExternalStore(subscribe, () => settled);
}
