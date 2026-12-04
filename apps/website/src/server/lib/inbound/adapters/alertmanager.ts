import { firstText, httpUrl, isRecord, makeAlert, severityOf, text } from "../text";
import type { InboundAdapter, InboundAlert, InboundRequest } from "../types";

/** The group fields Grafana and Alertmanager both send. */
export interface AlertGroup {
  /** The whole payload, whose `common*` fields describe every alert. */
  payload: Record<string, unknown>;
  alerts: unknown[];
  status: "firing" | "resolved";
  groupKey: string;
}

/** Reads the fields both webhook formats carry; null when the body is not a group. */
export function toAlertGroup(body: unknown): AlertGroup | null {
  if (!isRecord(body)) return null;
  const { status, groupKey, alerts } = body;
  if (status !== "firing" && status !== "resolved") return null;
  if (typeof groupKey !== "string") return null;
  if (!Array.isArray(alerts)) return null;
  return { payload: body, alerts, status, groupKey };
}

/**
 * Whether the request carries Grafana's extra fields or headers. Grafana's
 * payload is a superset of Alertmanager's, so Alertmanager refuses it.
 */
export function isGrafana(request: InboundRequest): boolean {
  const body = request.body;
  if (isRecord(body) && (typeof body.orgId === "number" || typeof body.state === "string")) {
    return true;
  }
  const agent = request.headers["user-agent"];
  return typeof agent === "string" && agent.startsWith("Grafana");
}

/** The first alert of the group, or an empty record when it is missing or malformed. */
export function firstAlert(group: AlertGroup): Record<string, unknown> {
  const alert = group.alerts[0];
  return isRecord(alert) ? alert : {};
}

/** The first of `values` that is an absolute http(s) URL. */
export function firstUrl(...values: unknown[]): string | null {
  for (const value of values) {
    const found = httpUrl(value);
    if (found !== null) return found;
  }
  return null;
}

function labelsOf(
  record: Record<string, unknown>,
  field: "labels" | "annotations",
): Record<string, unknown> {
  const value = record[field];
  return isRecord(value) ? value : {};
}

function commonOf(group: AlertGroup, field: "labels" | "annotations"): Record<string, unknown> {
  const value = group.payload[field === "labels" ? "commonLabels" : "commonAnnotations"];
  return isRecord(value) ? value : {};
}

/** `common<field>[key]` when it has text, else the same field on the first alert. */
function shared(group: AlertGroup, field: "labels" | "annotations", key: string): string | null {
  return (
    firstText(commonOf(group, field), [key]) ?? firstText(labelsOf(firstAlert(group), field), [key])
  );
}

/** The alert name with the summary when both exist, else whichever exists. */
function alertTitle(group: AlertGroup): string | null {
  const groupLabels = isRecord(group.payload.groupLabels) ? group.payload.groupLabels : {};
  const name =
    firstText(commonOf(group, "labels"), ["alertname"]) ??
    firstText(groupLabels, ["alertname"]) ??
    firstText(labelsOf(firstAlert(group), "labels"), ["alertname"]);
  const summary = shared(group, "annotations", "summary");
  if (name !== null && summary !== null) return `${name}: ${summary}`;
  return name ?? summary;
}

function alertSeverity(group: AlertGroup): InboundAlert["severity"] {
  const severity =
    firstText(commonOf(group, "labels"), ["severity"]) ??
    firstText(labelsOf(firstAlert(group), "labels"), ["severity"]);
  return severityOf(severity, "error");
}

function alertBody(group: AlertGroup): string {
  const lines: string[] = [];

  const description = shared(group, "annotations", "description");
  if (description !== null) lines.push(description);

  const counts = { firing: 0, resolved: 0 };
  for (const alert of group.alerts) {
    const status = isRecord(alert) ? alert.status : undefined;
    if (status === "firing" || status === "resolved") counts[status] += 1;
  }
  const parts: string[] = [];
  if (counts.firing > 0) parts.push(`${counts.firing} firing`);
  if (counts.resolved > 0) parts.push(`${counts.resolved} resolved`);
  if (parts.length > 0) {
    const truncated = group.payload.truncatedAlerts;
    const more =
      typeof truncated === "number" && Number.isInteger(truncated) && truncated > 0
        ? ` (+${truncated} more)`
        : "";
    lines.push(`${parts.join(", ")}${more}`);
  }

  const labels: string[] = [];
  const common = commonOf(group, "labels");
  for (const name of Object.keys(common).sort()) {
    if (name === "alertname" || name === "severity") continue;
    if (labels.length === 6) break;
    const value = text(common[name]);
    if (value !== null) labels.push(`${name}=${value}`);
  }
  if (labels.length > 0) lines.push(labels.join(", "));

  const runbook = httpUrl(shared(group, "annotations", "runbook_url"));
  if (runbook !== null) lines.push(`Runbook: ${runbook}`);

  return lines.join("\n");
}

/** One alert for the whole group, as `makeAlert` builds it. */
export function makeGroupAlert(
  group: AlertGroup,
  fields: { fallbackTitle: string; test?: boolean; url?: string | null },
): InboundAlert {
  return makeAlert({
    action: group.status === "firing" ? "trigger" : "resolve",
    key: group.groupKey,
    title: alertTitle(group),
    fallbackTitle: fields.fallbackTitle,
    body: alertBody(group),
    severity: alertSeverity(group),
    url: fields.url,
    test: fields.test,
  });
}

export const alertmanager: InboundAdapter = {
  format: "alertmanager",
  matches(request) {
    return toAlertGroup(request.body) !== null && !isGrafana(request);
  },
  parse(request) {
    const group = toAlertGroup(request.body);
    if (group === null) return { kind: "ignored", reason: "The request is not a group of alerts." };
    const url = firstUrl(firstAlert(group).generatorURL, group.payload.externalURL);
    return {
      kind: "alerts",
      alerts: [makeGroupAlert(group, { fallbackTitle: "Alertmanager alert", url })],
    };
  },
};
