import { isRecord, makeAlert, severityOf, text } from "../text";
import type { InboundAdapter, InboundSeverity } from "../types";

/** `$ALERT_TRANSITION` values, lower-cased; a title bracket holds one of these. */
const TRANSITIONS = new Set([
  "triggered",
  "re-triggered",
  "recovered",
  "warn",
  "re-warn",
  "no data",
  "re-no data",
  "renotify",
]);

/** Transitions that leave the monitor in a warning state. */
const WARNING_TRANSITIONS = new Set(["warn", "re-warn", "no data", "re-no data"]);

const LEADING_GROUP = /^\[([^\]]*)\]\s*/;

/** A field's text; null when absent or left as an unresolved `$VARIABLE`. */
function fieldText(record: Record<string, unknown>, key: string): string | null {
  const found = text(record[key]);
  return found !== null && !found.startsWith("$") ? found : null;
}

interface TitleParts {
  /** The title with its leading `[...]` groups removed. */
  title: string;
  /** The transition bracket's word, when the title has one. */
  transition: string | null;
  /** What followed " on " inside the transition bracket, when anything did. */
  scope: string | null;
  /** Whether a `[TEST]` group marks a test notification. */
  test: boolean;
}

/**
 * Reads a monitor title: leading groups carry the transition, a scope as in
 * `[Triggered on {host:web-1}]`, and markers such as `[TEST]` and `[P2]`.
 */
function readTitle(raw: string): TitleParts {
  let rest = raw;
  let transition: string | null = null;
  let scope: string | null = null;
  let test = false;
  for (;;) {
    const group = LEADING_GROUP.exec(rest);
    if (group === null) break;
    const content = (group[1] ?? "").trim();
    const lowered = content.toLowerCase();
    if (lowered === "test") test = true;
    const on = content.indexOf(" on ");
    const word = on === -1 ? content : content.slice(0, on).trim();
    if (transition === null && TRANSITIONS.has(word.toLowerCase())) {
      transition = word;
      const found = on === -1 ? "" : content.slice(on + 4).trim();
      scope = found.length > 0 ? found : null;
    }
    rest = rest.slice(group[0].length);
  }
  return { title: rest.trim(), transition, scope, test };
}

/** The event message, without the `%%%` lines Datadog fences Markdown in. */
function messageOf(raw: string): string {
  const lines = raw.split(/\r?\n/);
  if (lines[0]?.trim() === "%%%") lines.shift();
  if (lines[lines.length - 1]?.trim() === "%%%") lines.pop();
  return lines.join("\n").trim();
}

/**
 * A warning transition outranks the monitor's priority; `success` is
 * Datadog's OK state and is no severity word `severityOf` knows.
 */
function severityOfAlert(
  transition: string,
  priority: string | null,
  alertType: string | null,
): InboundSeverity {
  if (WARNING_TRANSITIONS.has(transition)) return "warning";
  if (priority !== null) return severityOf(priority, "error");
  if (alertType?.toLowerCase() === "success") return "info";
  return severityOf(alertType, "error");
}

export const datadog: InboundAdapter = {
  format: "datadog",
  matches(request) {
    const body = isRecord(request.body) ? request.body : null;
    if (body === null) return false;
    if (body.source === "datadog") return true;
    if (!isRecord(body.org) || !("id" in body.org) || !("name" in body.org)) return false;
    if (fieldText(body, "event_type") === null) return false;
    return fieldText(body, "last_updated") !== null || fieldText(body, "alert_transition") !== null;
  },
  parse(request) {
    const body = isRecord(request.body) ? request.body : {};
    const rawTitle = fieldText(body, "title") ?? "";
    const parts = readTitle(rawTitle);
    const transition = (
      fieldText(body, "alert_transition") ??
      parts.transition ??
      ""
    ).toLowerCase();
    const key = [
      fieldText(body, "aggreg_key") ?? fieldText(body, "alert_id") ?? parts.title,
      parts.scope,
    ]
      .filter((part): part is string => part !== null && part.length > 0)
      .join("|");
    return {
      kind: "alerts",
      alerts: [
        makeAlert({
          action: transition === "recovered" ? "resolve" : "trigger",
          key,
          title: parts.title,
          fallbackTitle: "Datadog alert",
          body: messageOf(fieldText(body, "body") ?? ""),
          severity: severityOfAlert(
            transition,
            fieldText(body, "priority"),
            fieldText(body, "alert_type"),
          ),
          url: body.link,
          test: parts.test,
        }),
      ],
    };
  },
};
