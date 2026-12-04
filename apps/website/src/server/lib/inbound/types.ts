import type { InboundFormat } from "@hark/contracts";

/**
 * What an adapter is given. Adapters are pure: no I/O, no clock, no
 * environment, no randomness, so the same request always reads the same way.
 */
export interface InboundRequest {
  /** Request headers with lower-cased names. */
  headers: Record<string, string>;
  /**
   * The parsed body: a JSON value, the fields of a form post as an object, or
   * `undefined` when the body is neither.
   */
  body: unknown;
  /** The raw body text. The server has already limited its size. */
  rawBody: string;
}

export type InboundSeverity = "critical" | "error" | "warning" | "info";

/** One problem a tool reported, in the shape every tool is reduced to. */
export interface InboundAlert {
  /** `trigger` opens (or re-reports) the problem; `resolve` says it recovered. */
  action: "trigger" | "resolve";
  /**
   * Identifies the problem for the sending tool: the same key on the first
   * report, on repeats and on recovery. 1 to 160 characters.
   */
  key: string;
  /** One line of plain text, 1 to 120 characters. */
  title: string;
  /** Plain text, at most 2,000 characters; empty when there is nothing to add. */
  body: string;
  severity: InboundSeverity;
  /** Absolute http(s) link back to the tool, or null. */
  url: string | null;
  /** `true` when the tool marks the request as a test notification. */
  test: boolean;
}

export type InboundResult =
  /** One or more problems to act on (never empty). */
  | { kind: "alerts"; alerts: InboundAlert[] }
  /** The tool asks the receiver to confirm the subscription by fetching a URL. */
  | { kind: "handshake"; confirmUrl: string }
  /** Recognised, with nothing to act on; `reason` is one plain sentence for the sender. */
  | { kind: "ignored"; reason: string };

export interface InboundAdapter {
  format: Exclude<InboundFormat, "hark">;
  /**
   * `true` only on unambiguous signs of this tool (its headers or its payload
   * shape). Must never throw, and must be `false` for Hark's own JSON
   * (`{ "body": "...", "title": "..." }`).
   */
  matches(request: InboundRequest): boolean;
  /**
   * Called only when `matches` returned `true`. Must never throw: a missing or
   * malformed part falls back to a safe default. Build alerts with
   * `makeAlert` so the limits above always hold.
   */
  parse(request: InboundRequest): InboundResult;
}

/** A recognised request: which format it was, and what it says. */
export interface Recognized {
  format: InboundFormat;
  result: InboundResult;
}
