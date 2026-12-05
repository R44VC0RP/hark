import type { InboxActivityKind, InboxProjectSummaryDto } from "@hark/contracts";
import type { SFSymbol } from "expo-symbols";
import type { RequestAnswer, RequestOutcome } from "../../lib/inbox-cache";

/**
 * A request's answer as History words it ("Approved", "Denied", "Yes",
 * "No", "Replied", and for asks "Asked for More Context", "Dismissed"), so
 * the Inbox and History say the same thing. A chosen option is worded by
 * its label (`answerText` in `src/lib/asks.ts`); "Answered" only stands in.
 */
export const ANSWER_LABELS = {
  approve: "Approved",
  deny: "Denied",
  yes: "Yes",
  no: "No",
  reply: "Replied",
  choose: "Answered",
  more_context: "Asked for More Context",
  dismiss: "Dismissed",
} as const satisfies Record<RequestAnswer, string>;

/** Denied and No read as a refusal, not a success: no green check (V-10). */
export function isRefusal(result: string): boolean {
  return result === ANSWER_LABELS.deny || result === ANSWER_LABELS.no;
}

/**
 * History's mark for a response (SPEC 6.7): ✓ in accent for answers; ✕ for
 * Denied and No, ? for Ask for More Context and – for Dismissed, in grey.
 */
export function resultMark(result: string): { symbol: SFSymbol; accent: boolean } {
  if (result === ANSWER_LABELS.more_context) return { symbol: "questionmark", accent: false };
  if (result === ANSWER_LABELS.dismiss) return { symbol: "minus", accent: false };
  if (isRefusal(result)) return { symbol: "xmark", accent: false };
  return { symbol: "checkmark", accent: true };
}

/**
 * How an answer looks where a request's buttons were (SPEC 6.1): accepting
 * answers get the accent check; a refusal (No, Deny, a custom "Wait"), Ask
 * for More Context and Dismiss are grey, each with its own mark.
 */
function answerMark(answer: RequestAnswer): { symbol: SFSymbol; done: boolean } {
  switch (answer) {
    case "deny":
    case "no":
      return { symbol: "xmark.circle.fill", done: false };
    case "more_context":
      return { symbol: "questionmark.circle.fill", done: false };
    case "dismiss":
      return { symbol: "minus.circle.fill", done: false };
    default:
      return { symbol: "checkmark.circle.fill", done: true };
  }
}

/** The note under an answer given here. */
function answeredNote(answer: RequestAnswer): string {
  if (answer === "reply") return "Reply sent";
  if (answer === "more_context") return "The agent will ask again";
  if (answer === "dismiss") return "The agent won’t wait for it";
  return "Answer sent";
}

/**
 * What a request that stopped waiting says where its countdown and buttons
 * were: the answer, worded as History words it ("Approved", "Yes"), or why
 * it closed ("Expired", "Withdrawn"), with a short note so the countdown's
 * line never stays empty (R3V-04). Answers keep the check (green) or cross
 * (grey) of V-10; closings are grey.
 */
export function outcomeLine(outcome: RequestOutcome): {
  text: string;
  symbol: SFSymbol;
  done: boolean;
  note: string;
} {
  const answer = (result: string, note: string) =>
    isRefusal(result)
      ? { text: result, symbol: "xmark.circle.fill" as const, done: false, note }
      : { text: result, symbol: "checkmark.circle.fill" as const, done: true, note };
  switch (outcome.kind) {
    case "answered":
      return {
        text: outcome.text ?? ANSWER_LABELS[outcome.answer],
        ...answerMark(outcome.answer),
        note: answeredNote(outcome.answer),
      };
    case "queued":
      return {
        text: outcome.text ?? ANSWER_LABELS[outcome.answer],
        symbol: "clock.arrow.circlepath",
        done: false,
        note:
          outcome.reason === "offline"
            ? "Will send when you’re back online"
            : "Will send when the connection responds",
      };
    case "answeredElsewhere":
      // An ask's outcome says which answer it was (a custom "Wait" is a
      // refusal); a classic prompt's is History's word.
      return outcome.answer
        ? {
            text: outcome.result,
            ...answerMark(outcome.answer),
            note: "Answered on another device",
          }
        : answer(outcome.result, "Answered on another device");
    case "expired":
      return {
        text: "Expired",
        symbol: "clock.badge.xmark.fill",
        done: false,
        note: "No answer was sent",
      };
    case "withdrawn":
      // The agent replaced it with a newer version, which is in the Inbox.
      return outcome.replaced
        ? {
            text: "Updated",
            symbol: "arrow.triangle.2.circlepath",
            done: false,
            note: "A newer version is in your Inbox",
          }
        : {
            text: "Withdrawn",
            symbol: "minus.circle.fill",
            done: false,
            note: "No answer is needed",
          };
    case "gone":
      return {
        text: "No longer waiting",
        symbol: "minus.circle.fill",
        done: false,
        note: "Answered or withdrawn elsewhere",
      };
  }
}

export function activityKindLabel(kind: InboxActivityKind): string {
  if (kind === "live_activity") return "Live Activity";
  if (kind === "response") return "Response";
  return "Notification";
}

/**
 * The project a request or Live Activity belongs to: its project ID, else a
 * project named like its source (case-insensitive). The server's unfiled
 * project is not a name worth showing.
 */
export function projectNameFor(
  item: { projectId?: string | null; sourceName: string },
  projects: InboxProjectSummaryDto[],
): string | null {
  const byId =
    item.projectId != null
      ? projects.find((project) => project.projectId === item.projectId)
      : undefined;
  const match =
    byId ??
    projects.find((project) => project.name.toLowerCase() === item.sourceName.toLowerCase());
  if (!match?.projectId) return null;
  // "Fieldnotes Shop · Fieldnotes Shop" says nothing twice.
  return match.name.toLowerCase() === item.sourceName.toLowerCase() ? null : match.name;
}
