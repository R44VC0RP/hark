import { httpUrl, isRecord, makeAlert, severityOf, stableKey, text } from "../text";
import type { InboundAdapter, InboundAlert } from "../types";

const FALLBACK_TITLE = "PagerDuty event";
const DETAILS_MAX = 8;

type PagerDutyAction = "trigger" | "acknowledge" | "resolve";

/** An object value, or an empty one to read the absent fields from. */
function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** The event action, when the value is one of the three PagerDuty defines. */
function actionOf(value: unknown): PagerDutyAction | null {
  switch (value) {
    case "trigger":
    case "acknowledge":
    case "resolve":
      return value;
    default:
      return null;
  }
}

/**
 * The Events API version and action the body was written for, or null when it
 * is neither: v2 carries `event_action` and a routing key, dedup key or
 * summary; v1 carries `event_type` and `service_key`.
 */
function eventOf(
  body: Record<string, unknown>,
): { version: "v2" | "v1"; action: PagerDutyAction } | null {
  const v2 = actionOf(body.event_action);
  if (
    v2 !== null &&
    (typeof body.routing_key === "string" ||
      typeof body.dedup_key === "string" ||
      (isRecord(body.payload) && typeof body.payload.summary === "string"))
  ) {
    return { version: "v2", action: v2 };
  }
  const v1 = actionOf(body.event_type);
  if (v1 !== null && typeof body.service_key === "string") return { version: "v1", action: v1 };
  return null;
}

/** `details` as `name: value` lines, first eight entries with a printable value. */
function detailLines(details: unknown): string[] {
  if (!isRecord(details)) return [];
  const lines: string[] = [];
  for (const [name, value] of Object.entries(details)) {
    if (lines.length >= DETAILS_MAX) break;
    const shown = text(value);
    if (shown !== null) lines.push(`${name}: ${shown}`);
  }
  return lines;
}

/** The first of `values` that is an absolute http(s) URL. */
function firstUrl(...values: unknown[]): string | null {
  for (const value of values) {
    const found = httpUrl(value);
    if (found !== null) return found;
  }
  return null;
}

/** The `href` of the first v2 `links` entry, when there is one. */
function firstLinkHref(links: unknown): unknown {
  if (!Array.isArray(links)) return undefined;
  const first: unknown = links[0];
  return isRecord(first) ? first.href : undefined;
}

/** The v2 source, component, group and class, then `custom_details`, as body lines. */
function v2Body(payload: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [label, key] of [
    ["Source", "source"],
    ["Component", "component"],
    ["Group", "group"],
    ["Class", "class"],
  ] as const) {
    const shown = text(payload[key]);
    if (shown !== null) lines.push(`${label}: ${shown}`);
  }
  lines.push(...detailLines(payload.custom_details));
  return lines.join("\n");
}

/** A v2 trigger or resolve, as a Hark alert. */
function v2Alert(body: Record<string, unknown>, action: "trigger" | "resolve"): InboundAlert {
  const payload = recordOf(body.payload);
  const summary = text(payload.summary);
  const source = text(payload.source);
  return makeAlert({
    action,
    key: text(body.dedup_key) ?? stableKey(summary ?? "", source ?? ""),
    title: summary,
    fallbackTitle: FALLBACK_TITLE,
    body: v2Body(payload),
    severity: severityOf(payload.severity, "error"),
    url: firstUrl(body.client_url, firstLinkHref(body.links)),
  });
}

/** A v1 generic event trigger or resolve, as a Hark alert. */
function v1Alert(body: Record<string, unknown>, action: "trigger" | "resolve"): InboundAlert {
  const description = text(body.description);
  return makeAlert({
    action,
    key: text(body.incident_key) ?? stableKey(description ?? ""),
    title: description,
    fallbackTitle: FALLBACK_TITLE,
    body: detailLines(body.details).join("\n"),
    severity: "error",
    url: body.client_url,
  });
}

/**
 * PagerDuty's Events API v2 and the older generic events of v1: a trigger
 * opens a page and a resolve closes it, while an acknowledge is ignored
 * because Hark pages are acknowledged by the person paged.
 */
export const pagerduty: InboundAdapter = {
  format: "pagerduty",
  matches(request) {
    return isRecord(request.body) && eventOf(request.body) !== null;
  },
  parse(request) {
    const body = recordOf(request.body);
    const event = eventOf(body);
    if (event === null) return { kind: "ignored", reason: "The request could not be read." };
    if (event.action === "acknowledge") {
      return {
        kind: "ignored",
        reason: "Sidetone pages are acknowledged by a person, not by an event.",
      };
    }
    const alert =
      event.version === "v2" ? v2Alert(body, event.action) : v1Alert(body, event.action);
    return { kind: "alerts", alerts: [alert] };
  },
};
