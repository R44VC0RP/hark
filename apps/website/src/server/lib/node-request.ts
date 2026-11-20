import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { Context } from "hono";

/**
 * The Node request under @hono/node-server; absent in tests (`app.request`).
 * Upload bytes are read from it directly: touching `c.req.raw.body` (or
 * `.signal`) makes the adapter wrap it with Readable.toWeb, whose queue holds
 * up to 16,384 chunks, so a fast client could fill memory with a 50 MB body.
 */
export function nodeIncoming(c: Context): IncomingMessage | undefined {
  const incoming = (c.env as { incoming?: unknown } | undefined)?.incoming;
  return incoming instanceof Readable ? (incoming as IncomingMessage) : undefined;
}

/** The Node response under @hono/node-server; absent in tests (`app.request`). */
export function nodeOutgoing(c: Context): ServerResponse | undefined {
  return (c.env as { outgoing?: ServerResponse } | undefined)?.outgoing;
}

/**
 * How long a request may take to arrive in full: Node's default
 * requestTimeout, which every route had before asks. index.ts raises the
 * server's own requestTimeout to 16 minutes, because Node can't scope it to
 * one route, so this deadline restores 5 minutes for everything except an
 * upload content request that has started streaming (it has its own idle,
 * minimum-rate and 15-minute rules, UPLOAD_PACE). Mutable for tests only.
 */
export const BODY_DEADLINE = { ms: 300_000 };

const RAW_408 = "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
const deadlines = new WeakMap<IncomingMessage, () => void>();

/**
 * Arms the receive deadline on a request whose body may still be arriving.
 * When it passes before the body is complete, the client gets what Node's own
 * timeout sends (408 and a closed connection), or a closed connection when a
 * response has already started.
 */
export function armBodyDeadline(c: Context): void {
  const incoming = nodeIncoming(c);
  if (!incoming || incoming.complete || c.req.method === "GET" || c.req.method === "HEAD") return;
  const timer = setTimeout(() => {
    deadlines.delete(incoming);
    if (incoming.complete || incoming.destroyed) return;
    const socket = incoming.socket;
    if (!socket || socket.destroyed) return;
    if (!nodeOutgoing(c)?.headersSent) socket.end(RAW_408);
    socket.destroySoon?.();
    setTimeout(() => socket.destroy(), 1_000).unref();
  }, BODY_DEADLINE.ms);
  timer.unref();
  const clear = () => {
    clearTimeout(timer);
    deadlines.delete(incoming);
  };
  incoming.once("end", clear);
  incoming.once("close", clear);
  deadlines.set(incoming, clear);
}

/** The upload content route, once streaming under its own pace rules, takes the request off the deadline. */
export function liftBodyDeadline(c: Context): void {
  const incoming = nodeIncoming(c);
  if (incoming) deadlines.get(incoming)?.();
}
