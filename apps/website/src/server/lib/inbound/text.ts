import { createHash } from "node:crypto";
import type { InboundAlert, InboundSeverity } from "./types";

export const INBOUND_KEY_MAX = 160;
export const INBOUND_TITLE_MAX = 120;
export const INBOUND_BODY_MAX = 2_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A trimmed, non-empty string; finite numbers and booleans are stringified. Otherwise null. */
export function text(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

/** The first of `keys` that holds usable text in `record`. */
export function firstText(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const found = text(record[key]);
    if (found !== null) return found;
  }
  return null;
}

/** Cuts to `max` characters, ending in an ellipsis when something was cut. */
export function clip(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** Collapses all whitespace to single spaces, then clips. */
export function oneLine(value: string, max: number): string {
  return clip(value.replace(/\s+/g, " "), max);
}

/** An absolute http(s) URL of at most 2,048 characters, or null. */
export function httpUrl(value: unknown): string | null {
  const candidate = text(value);
  if (candidate === null || candidate.length > 2048) return null;
  try {
    const { protocol } = new URL(candidate);
    return protocol === "https:" || protocol === "http:" ? candidate : null;
  } catch {
    return null;
  }
}

/** A short stable digest of the parts, for keys that would be too long or have no ID. */
export function stableKey(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\n"), "utf8").digest("hex").slice(0, 32);
}

const SEVERITY_WORDS: Record<InboundSeverity, readonly string[]> = {
  critical: ["critical", "crit", "fatal", "emergency", "disaster", "page", "p1", "sev1", "sev-1"],
  error: ["error", "err", "high", "major", "alert", "alarm", "p2", "sev2", "sev-2"],
  warning: ["warning", "warn", "medium", "minor", "p3", "sev3", "sev-3"],
  info: [
    "info",
    "informational",
    "notice",
    "low",
    "debug",
    "ok",
    "none",
    "p4",
    "p5",
    "sev4",
    "sev5",
  ],
};

/** Reads a tool's severity or priority word; `fallback` when it has none Hark knows. */
export function severityOf(value: unknown, fallback: InboundSeverity): InboundSeverity {
  const word = text(value)?.toLowerCase();
  if (!word) return fallback;
  for (const severity of ["critical", "error", "warning", "info"] as const) {
    if (SEVERITY_WORDS[severity].includes(word)) return severity;
  }
  return fallback;
}

/**
 * Builds an alert that satisfies the `InboundAlert` limits: the title is one
 * clipped line (`fallbackTitle` when empty), the body is clipped, the key is
 * hashed when it is empty or too long, and the URL is dropped unless it is
 * absolute http(s).
 */
export function makeAlert(fields: {
  action: InboundAlert["action"];
  key: string | null;
  title: string | null;
  fallbackTitle: string;
  body?: string | null;
  severity: InboundSeverity;
  url?: unknown;
  test?: boolean;
}): InboundAlert {
  const title = oneLine(fields.title ?? "", INBOUND_TITLE_MAX) || fields.fallbackTitle;
  const key = fields.key?.trim() ?? "";
  return {
    action: fields.action,
    key: key.length > 0 && key.length <= INBOUND_KEY_MAX ? key : stableKey(key || title),
    title,
    body: clip(fields.body ?? "", INBOUND_BODY_MAX),
    severity: fields.severity,
    url: httpUrl(fields.url),
    test: fields.test ?? false,
  };
}
