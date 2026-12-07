import { firstText, isRecord, makeAlert, severityOf, stableKey, text } from "../text";
import type { InboundAdapter, InboundResult, InboundSeverity } from "../types";

const RESOURCE_HEADER = "sentry-hook-resource";
const FALLBACK_TITLE = "Sentry alert";

/** An object value, or an empty one to read the absent fields from. */
function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** The legacy WebHooks plugin's payload, or null when `body` is not one. */
function legacyBody(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body)) return null;
  if (!Array.isArray(body.triggering_rules) || !isRecord(body.event)) return null;
  return typeof body.culprit === "string" ? body : null;
}

/** The key an issue's event alerts and issue webhooks share; the title when there is no ID. */
function issueKey(id: unknown, title: string | null): string | null {
  const value = text(id);
  if (value !== null) return `issue:${value}`;
  return title === null ? null : stableKey(title);
}

/** The parts that are present, one per line. */
function bodyLines(...parts: (string | null)[]): string {
  return parts.filter((part): part is string => part !== null).join("\n");
}

/** A metric alert's action names its severity; a resolution is informational. */
function metricSeverity(action: string | undefined): InboundSeverity {
  if (action === "critical") return "critical";
  if (action === "warning") return "warning";
  return "info";
}

function metricAlert(body: unknown): InboundResult {
  const payload = recordOf(body);
  const data = recordOf(payload.data);
  const incident = recordOf(data.metric_alert);
  const rule = recordOf(incident.alert_rule);
  const action = text(payload.action)?.toLowerCase();
  const id = firstText(incident, ["id", "identifier"]) ?? firstText(rule, ["id"]);
  return {
    kind: "alerts",
    alerts: [
      makeAlert({
        action: action === "resolved" ? "resolve" : "trigger",
        key: id === null ? null : `metric:${id}`,
        title:
          firstText(data, ["description_title"]) ??
          firstText(incident, ["title"]) ??
          firstText(rule, ["name"]),
        fallbackTitle: FALLBACK_TITLE,
        body: firstText(data, ["description_text"]),
        severity: metricSeverity(action),
        url: data.web_url,
      }),
    ],
  };
}

function eventAlert(body: unknown): InboundResult {
  const data = recordOf(recordOf(body).data);
  const event = recordOf(data.event);
  const rule = text(data.triggered_rule);
  const title = text(event.title);
  return {
    kind: "alerts",
    alerts: [
      makeAlert({
        action: "trigger",
        key: issueKey(event.issue_id, title),
        title,
        fallbackTitle: FALLBACK_TITLE,
        body: bodyLines(text(event.culprit), rule === null ? null : `Rule: ${rule}`),
        severity: severityOf(event.level, "error"),
        url: event.web_url,
      }),
    ],
  };
}

function issueAlert(body: unknown): InboundResult {
  const payload = recordOf(body);
  const issue = recordOf(recordOf(payload.data).issue);
  const action = text(payload.action)?.toLowerCase() ?? "unknown";
  if (action !== "created" && action !== "unresolved" && action !== "resolved") {
    return { kind: "ignored", reason: `Sidetone does not act on Sentry issue ${action} events.` };
  }
  const title = text(issue.title);
  return {
    kind: "alerts",
    alerts: [
      makeAlert({
        action: action === "resolved" ? "resolve" : "trigger",
        key: issueKey(issue.id, title),
        title,
        fallbackTitle: FALLBACK_TITLE,
        body: bodyLines(text(issue.culprit), firstText(recordOf(issue.project), ["name"])),
        severity: severityOf(issue.level, "error"),
        url: firstText(issue, ["web_url", "permalink"]),
      }),
    ],
  };
}

function legacyAlert(body: unknown): InboundResult {
  const payload = legacyBody(body);
  if (payload === null) {
    return { kind: "ignored", reason: "The request is not a Sentry webhook." };
  }
  const event = recordOf(payload.event);
  const title = firstText(payload, ["message"]) ?? firstText(event, ["title"]);
  return {
    kind: "alerts",
    alerts: [
      makeAlert({
        action: "trigger",
        key: issueKey(payload.id, title),
        title,
        fallbackTitle: FALLBACK_TITLE,
        body: bodyLines(firstText(payload, ["culprit"]), firstText(payload, ["project_name"])),
        severity: severityOf(payload.level, "error"),
        url: payload.url,
      }),
    ],
  };
}

export const sentry: InboundAdapter = {
  format: "sentry",
  matches(request) {
    if (typeof request.headers?.[RESOURCE_HEADER] === "string") return true;
    return legacyBody(request.body) !== null;
  },
  parse(request) {
    const resource = text(request.headers?.[RESOURCE_HEADER])?.toLowerCase();
    switch (resource) {
      case "metric_alert":
        return metricAlert(request.body);
      case "event_alert":
        return eventAlert(request.body);
      case "issue":
        return issueAlert(request.body);
      case undefined:
        return legacyAlert(request.body);
      default:
        return {
          kind: "ignored",
          reason: `Sidetone does not act on Sentry ${resource} webhooks.`,
        };
    }
  },
};
