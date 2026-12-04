import { alertmanager } from "./adapters/alertmanager";
import { cloudwatch } from "./adapters/cloudwatch";
import { datadog } from "./adapters/datadog";
import { generic } from "./adapters/generic";
import { grafana } from "./adapters/grafana";
import { pagerduty } from "./adapters/pagerduty";
import { sentry } from "./adapters/sentry";
import { isRecord } from "./text";
import type { InboundAdapter, InboundRequest, Recognized } from "./types";

/**
 * Tools Hark knows by their headers or payload shape, most specific first:
 * header-identified tools, then payload shapes. Grafana comes before
 * Alertmanager because its payload is a superset of Alertmanager's.
 */
const VENDORS: readonly InboundAdapter[] = [
  sentry,
  cloudwatch,
  pagerduty,
  grafana,
  alertmanager,
  datadog,
];

/** Fields only Hark's own webhook JSON uses, besides `body`. */
const NATIVE_KEYS = [
  "response",
  "deviceIds",
  "oncall",
  "appId",
  "project",
  "bodyFormat",
  "summary",
  "urgency",
  "action",
  "dedupKey",
] as const;

/** A request from a tool Hark knows; null when none matches. */
export function recognizeVendor(request: InboundRequest): Recognized | null {
  for (const adapter of VENDORS) {
    try {
      if (adapter.matches(request)) {
        return { format: adapter.format, result: adapter.parse(request) };
      }
    } catch (error) {
      console.error(`[inbound] ${adapter.format} adapter failed`, error);
    }
  }
  return null;
}

/** A best-effort reading of any other request. */
export function recognizeGeneric(request: InboundRequest): Recognized {
  try {
    return { format: "generic", result: generic.parse(request) };
  } catch (error) {
    console.error("[inbound] generic adapter failed", error);
    return {
      format: "generic",
      result: { kind: "ignored", reason: "The request could not be read." },
    };
  }
}

/**
 * Whether a body is an attempt at Hark's own JSON. Such a request is
 * validated strictly, so a mistake in it is reported instead of being
 * delivered as a best-effort notification.
 */
export function looksNative(body: unknown): boolean {
  if (!isRecord(body)) return false;
  return "body" in body || NATIVE_KEYS.some((key) => key in body);
}

/**
 * Builds what adapters read from a raw request: JSON when the body parses as
 * JSON (whatever the content type says: SNS posts JSON as text/plain), the
 * fields of a form post (unwrapping a JSON `payload` field), else no body.
 */
export function toInboundRequest(headers: Headers, rawBody: string): InboundRequest {
  const lowered: Record<string, string> = {};
  headers.forEach((value, name) => {
    lowered[name.toLowerCase()] = value;
  });
  const trimmed = rawBody.trim();
  let body: unknown;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      body = JSON.parse(trimmed);
    } catch {
      body = undefined;
    }
  } else if ((lowered["content-type"] ?? "").includes("application/x-www-form-urlencoded")) {
    const fields: Record<string, unknown> = Object.fromEntries(new URLSearchParams(trimmed));
    body = fields;
    if (typeof fields.payload === "string") {
      try {
        const payload: unknown = JSON.parse(fields.payload);
        if (isRecord(payload)) body = payload;
      } catch {
        // Not JSON: keep the form fields.
      }
    }
  }
  return { headers: lowered, body, rawBody };
}
