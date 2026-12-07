import { firstText, httpUrl, isRecord, makeAlert, severityOf, stableKey, text } from "../text";
import type { InboundAdapter, InboundAlert, InboundResult } from "../types";

/** Fields that can name the problem, most specific first. */
const TITLE_KEYS = [
  "title",
  "subject",
  "summary",
  "name",
  "alertname",
  "alert_name",
  "description",
  "message",
  "msg",
  "text",
] as const;

/** Fields that can add detail once the title has taken its value. */
const BODY_KEYS = [
  "body",
  "message",
  "msg",
  "text",
  "description",
  "details",
  "detail",
  "content",
  "error",
  "reason",
] as const;

/** Objects some tools wrap their fields in. */
const WRAPPER_KEYS = ["data", "payload", "event", "alert", "incident", "attributes"] as const;

/** Fields that say whether the problem opened or recovered. */
const ACTION_KEYS = [
  "status",
  "state",
  "event_action",
  "action",
  "alert_transition",
  "event_type",
] as const;

/** Action words that mean the problem is over. */
const RESOLVE_WORDS: readonly string[] = [
  "resolved",
  "resolve",
  "recovered",
  "recovery",
  "ok",
  "okay",
  "up",
  "closed",
  "close",
  "cleared",
  "clear",
  "normal",
  "healthy",
  "success",
  "fixed",
];

const KEY_KEYS = [
  "dedup_key",
  "dedupKey",
  "incident_key",
  "alert_id",
  "incident_id",
  "monitor_id",
  "monitorID",
  "check_id",
  "fingerprint",
  "groupKey",
  "key",
] as const;

const SEVERITY_KEYS = ["severity", "priority", "level", "urgency"] as const;

/** Fields a tool might link back to itself with. */
const URL_KEYS = [
  "url",
  "link",
  "html_url",
  "permalink",
  "web_url",
  "client_url",
  "dashboard_url",
] as const;

/** At most this many scalar fields stand in for a body. */
const FIELD_LINES_MAX = 8;

/** A value read from one field of the record. */
interface TextField {
  key: string;
  value: string;
}

/**
 * The last resort: any request from a tool Hark has no adapter for, read for
 * the title, state and link it happens to carry.
 */
export const generic: InboundAdapter = {
  format: "generic",
  matches: () => true,
  parse(request) {
    const body = request.body;
    if (isRecord(body) || Array.isArray(body)) return fromRecord(body);
    return fromRawBody(request.rawBody);
  },
};

/** Reads the record a structured body holds, or reports that there is none. */
function fromRecord(body: Record<string, unknown> | unknown[]): InboundResult {
  const outer = Array.isArray(body) ? body.find(isRecord) : body;
  if (!isRecord(outer)) return nothingToRead();
  const record = readRecord(outer);
  const titleEntry = firstEntry(record, TITLE_KEYS);
  const keyEntry = firstEntry(record, KEY_KEYS);
  const actionEntry = firstEntry(record, ACTION_KEYS);
  const severityEntry = firstEntry(record, SEVERITY_KEYS);
  const urlEntry = firstUrlEntry(record);
  const used = usedFields(titleEntry, keyEntry, actionEntry, severityEntry, urlEntry);
  const titleValue = titleEntry?.value ?? null;
  const title = titleValue === null ? null : firstLine(titleValue);
  const rest = titleValue === null ? "" : remainingLines(titleValue);
  const extra = bodyField(record, titleValue) ?? fieldLines(record, used);
  const bodyText = [rest, extra].filter((part) => part.length > 0).join("\n");
  if (title === null && bodyText.length === 0) return nothingToRead();
  return {
    kind: "alerts",
    alerts: [
      makeAlert({
        action: actionOf(actionEntry?.value ?? null),
        key: keyEntry?.value ?? stableKey(title ?? "Alert"),
        title,
        fallbackTitle: "Alert",
        body: bodyText,
        severity: severityOf(severityEntry?.value ?? null, "error"),
        url: urlEntry?.value ?? null,
        test: false,
      }),
    ],
  };
}

/** Reads a request with no structured body: its first line is the title, the rest the body. */
function fromRawBody(rawBody: string): InboundResult {
  const title = firstLine(rawBody);
  if (title === null) return nothingToRead();
  return {
    kind: "alerts",
    alerts: [
      makeAlert({
        action: "trigger",
        key: stableKey(title),
        title,
        fallbackTitle: "Alert",
        body: remainingLines(rawBody),
        severity: "error",
        test: false,
      }),
    ],
  };
}

/**
 * The record to read: a wrapper object that names the problem, over the fields
 * the outer record adds.
 */
function readRecord(outer: Record<string, unknown>): Record<string, unknown> {
  if (firstText(outer, TITLE_KEYS) !== null) return outer;
  for (const key of WRAPPER_KEYS) {
    const nested = outer[key];
    if (isRecord(nested) && firstText(nested, TITLE_KEYS) !== null) {
      return { ...outer, ...nested };
    }
  }
  return outer;
}

/** The first of `keys` that holds usable text, with the key it came from. */
function firstEntry(record: Record<string, unknown>, keys: readonly string[]): TextField | null {
  for (const key of keys) {
    const value = text(record[key]);
    if (value !== null) return { key, value };
  }
  return null;
}

/** The fields the alert has already taken a value from. */
function usedFields(...entries: readonly (TextField | null)[]): string[] {
  return entries.flatMap((entry) => (entry === null ? [] : [entry.key]));
}

/** The first line of `value` that has text in it, trimmed. */
function firstLine(value: string): string | null {
  for (const line of value.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

/** Everything after the first line with text in it. */
function remainingLines(value: string): string {
  const lines = value.split(/\r\n|\r|\n/);
  const start = lines.findIndex((line) => line.trim().length > 0);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  return rest.join("\n").trim();
}

/** The first body field that says something other than the title. */
function bodyField(record: Record<string, unknown>, titleValue: string | null): string | null {
  for (const key of BODY_KEYS) {
    const found = text(record[key]);
    if (found !== null && found !== titleValue) return found;
  }
  return null;
}

/** Up to eight scalar fields as "name: value" lines, leaving out the ones the alert used. */
function fieldLines(record: Record<string, unknown>, used: readonly string[]): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (used.includes(key)) continue;
    const found = text(value);
    if (found === null) continue;
    lines.push(`${key}: ${found}`);
    if (lines.length === FIELD_LINES_MAX) break;
  }
  return lines.join("\n");
}

/** The first field holding an absolute http(s) URL, with the key it came from. */
function firstUrlEntry(record: Record<string, unknown>): TextField | null {
  for (const key of URL_KEYS) {
    const found = httpUrl(record[key]);
    if (found !== null) return { key, value: found };
  }
  return null;
}

/** `resolve` for an action word that says the problem is over, else `trigger`. */
function actionOf(value: string | null): InboundAlert["action"] {
  return RESOLVE_WORDS.includes(value?.toLowerCase() ?? "") ? "resolve" : "trigger";
}

function nothingToRead(): InboundResult {
  return { kind: "ignored", reason: "The request had no content Sidetone could read." };
}
