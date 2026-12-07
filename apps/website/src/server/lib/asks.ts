import { createHash, randomBytes } from "node:crypto";
import { Transform, type TransformCallback } from "node:stream";
import {
  ASK_EVENT_NAME,
  ASK_UPLOAD_TOKEN_PREFIX,
  type AskAnswer,
  type AskAttachmentDto,
  type AskAttachmentKind,
  type AskCancelReason,
  type AskClosedEventData,
  type AskContext,
  type AskContextDto,
  type AskDetailsDto,
  type AskDto,
  type AskEventAnswer,
  type AskKind,
  type AskPriority,
  askMessage,
  type InteractionResponseInput,
  type InteractionStatus,
  PROJECT_NAME_MAX_CHARS,
  projectNameSchema,
  sanitizeDisplayText,
  type UploadCreateInput,
  type UploadDto,
} from "@hark/contracts";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  apiToken,
  askAttachment,
  askUpload,
  askUploadGrant,
  device,
  interaction,
  project,
} from "../db/schema";
import { blobStore, S3_HTTP } from "./blob-store";
import { buildInteractionClosedPushMessages, sendPushMessages } from "./push";

export type InteractionRow = typeof interaction.$inferSelect;
export type AskUploadRow = typeof askUpload.$inferSelect;
export type AskUploadGrantRow = typeof askUploadGrant.$inferSelect;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Upload and stream limits (SPEC 2.5). Free and Pro get the same. Ryan's numbers to change. */
export const ASK_QUOTAS = {
  /** Ready (and in-progress) bytes stored per account. */
  storedBytes: 2 * 1024 ** 3,
  /** Bytes and files uploaded per account in any rolling 24 hours. */
  dailyBytes: 1024 ** 3,
  dailyFiles: 200,
  /** Upload tokens issued per account per hour. */
  uploadTokensPerHour: 30,
  /** What one upload token may upload, and for how long. */
  tokenFiles: 20,
  tokenBytes: 500 * 1024 ** 2,
  tokenLifetimeMs: 15 * MINUTE,
  /** Content uploads streaming at once. */
  concurrentPerAccount: 3,
  concurrentPerServer: 8,
  /** Content uploads from one client IP at once (when TRUSTED_CLIENT_IP_HEADER is set). */
  concurrentPerClientIp: 3,
  /**
   * Open ask.closed event streams. Each holds a stateless MCP server and its
   * SSE response for up to an hour: about 190 KB of heap and 420 KB of RSS
   * measured per stream (code review P2-4), so 400 cost about 165 MB of RSS
   * on the 2 GiB host. A person needs one watch per agent session with
   * open asks (watches end 5 minutes after the session's last ask closed),
   * so 16 per account covers a busy day and 12 per grant a busy machine. 25
   * accounts are needed to fill the pool, and a full pool still admits every
   * account holding fewer streams than the biggest holder: it ends a watch
   * in its post-close grace period first, else that holder's oldest stream
   * opened at least STREAM_EVICTION_MIN_AGE_MS ago (security review M1, N4).
   */
  streamsPerGrant: 12,
  streamsPerAccount: 16,
  streamsPerServer: 400,
  /**
   * Asks a day that reached no device (security review M2). A delivered ask
   * counts against the monthly notification allowance; one no phone accepted
   * never does, so without this an account with no (or a fake) device could
   * store about 20 KB asks at the per-minute rate limit forever. 50 a day is
   * plenty while a phone is being set up and bounds that to about 1 MB a day,
   * shrunk to the small columns 30 days after they close.
   */
  undeliveredAsksPerDay: 50,
} as const;

/**
 * Pace of a content upload (SPEC 2.5, spec review S2-5). A 50 MiB file needs
 * at least 64 KiB/s (about 0.5 Mbit/s) and then takes at most 13.3 minutes,
 * inside the 15-minute deadline; a client that stalls for 30 s, or moves less
 * than that over any minute after its first, is cut off, so a trickle cannot
 * hold a slot.
 * The Node server's requestTimeout is raised to 16 minutes to match
 * (index.ts); its 60-s headersTimeout is unchanged.
 */
export interface UploadPace {
  idleMs: number;
  minBytesPerSecond: number;
  graceMs: number;
  deadlineMs: number;
  checkEveryMs: number;
}

export const UPLOAD_PACE: UploadPace = {
  idleMs: 30_000,
  minBytesPerSecond: 64 * 1024,
  graceMs: 60_000,
  deadlineMs: 15 * MINUTE,
  checkEveryMs: 5_000,
};

/**
 * Attachment downloads (security review H1, N1). The real reader is the Hark
 * app: a strip of up to 10 image thumbnails at once, then a video or PDF,
 * each downloaded whole (no Range resume) and retried by the person. So:
 * - 12 at once per account (10 thumbnails and a file), 24 per client IP (two
 *   accounts behind one carrier NAT).
 * - 256 per server. A download costs a socket and a few hundred KB of
 *   buffers, not a process: 256 are about 64 MB, and 256 at the minimum
 *   rate are 8 MiB/s (67 Mbit/s), about half the t4g.small's 128 Mbit/s
 *   baseline, so a full pool can still be served at the rate the pace check
 *   demands. The S3 client holds twice as many sockets (S3_HTTP, checked
 *   below), so no S3 request waits for one.
 * - When the pool is full, a download from an account holding fewer than the
 *   biggest holder ends that holder's newest download (the least progress
 *   lost) instead of being refused. Only an account holding as many as every
 *   other holder is refused (503). 21 accounts at 12 fill the pool; to hold a
 *   person to fewer than 10 at once takes 26 accounts each holding 10 and
 *   reading at least 32 KiB/s per download.
 * A download is cut when the phone takes nothing for 30 s, gets under
 * 32 KiB/s (about 0.26 Mbit/s) over any minute after its first, or runs past
 * 30 minutes: a 50 MiB video still finishes at that rate, in 27 minutes. Each
 * account may download 8 GiB a day (four times its stored quota), counted by
 * bytes actually sent.
 */
export const DOWNLOAD_LIMITS = {
  concurrentPerAccount: 12,
  concurrentPerClientIp: 24,
  concurrentPerServer: 256,
  dailyEgressBytes: 8 * 1024 ** 3,
  retryAfterSeconds: 5,
} as const;

// Every download and upload holds one S3 socket while it streams; twice the
// download pool leaves the rest for uploads and deletes, so none queues for a
// socket behind the 30-s headers bound.
if (S3_HTTP.maxSockets < 2 * DOWNLOAD_LIMITS.concurrentPerServer) {
  throw new Error("The S3 socket pool must be at least twice the download pool");
}

// A PUT to S3 must be allowed to last as long as the slowest allowed upload,
// and a quiet S3 socket must outlast the pace checks (see S3_HTTP).
if (
  S3_HTTP.putTimeoutMs <= UPLOAD_PACE.deadlineMs ||
  S3_HTTP.socketIdleMs <= UPLOAD_PACE.idleMs + UPLOAD_PACE.checkEveryMs
) {
  throw new Error("S3 timeouts must outlast the upload pace rules");
}

export const DOWNLOAD_PACE: UploadPace = {
  idleMs: 30_000,
  minBytesPerSecond: 32 * 1024,
  graceMs: 60_000,
  deadlineMs: 30 * MINUTE,
  checkEveryMs: 5_000,
};

/** How long things are kept (SPEC 2.4). */
export const ASK_RETENTION = {
  /** Uploads whose bytes never arrived. */
  pendingUploadMs: HOUR,
  /** Uploads no ask attached. */
  unattachedUploadMs: DAY,
  /** Attachments after the last ask using them closed. */
  closedAskMs: 30 * DAY,
  /** Upload grant rows after they expired. */
  expiredGrantMs: DAY,
  /** A same-hash upload this recent is reused instead of stored again. */
  dedupMs: 7 * DAY,
  /** Closed asks an event stream can replay. */
  eventReplayMs: 30 * DAY,
  /** An ask may attach only uploads younger than this (keeps the S3 lifecycle bound true). */
  attachMaxAgeMs: 7 * DAY,
  /** Content requests end within UPLOAD_PACE.deadlineMs; rows still uploading after this are stale. */
  stuckUploadMs: 2 * HOUR,
  /** Deleted, unattached upload rows stay this long so the daily quota counts failed attempts. */
  deletedRowMs: 2 * DAY,
  /** Closed asks keep body, options, links and context this long after they expired (like their files). */
  closedAskDetailsMs: 30 * DAY,
} as const;

/**
 * Days after which the bucket's lifecycle rule deletes any object
 * (infra/lib/hark-stack.ts). It must stay longer than the longest an object
 * can be needed: an upload is attached at most attachMaxAge after it was
 * created, the ask lives at most 7 days, and its files are kept 30 days
 * after it closes (7 + 7 + 30 = 44 days). Checked below at load.
 */
export const ATTACHMENTS_LIFECYCLE_DAYS = 50;
const LONGEST_OBJECT_NEED_MS =
  ASK_RETENTION.attachMaxAgeMs + 604_800 * 1000 + ASK_RETENTION.closedAskMs;
if (LONGEST_OBJECT_NEED_MS + DAY > ATTACHMENTS_LIFECYCLE_DAYS * DAY) {
  throw new Error("Attachment retention outlives the S3 lifecycle rule");
}

export const ASK_EXPIRY_SWEEP_MS = 30_000;
export const ASK_UPLOAD_SWEEP_MS = HOUR;

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

/**
 * Picks the project name for an ask: explicit `project` first, else derived
 * from `context.repo` (sanitized and clipped to PROJECT_NAME_MAX_CHARS).
 */
export function deriveAskProjectName(
  explicitProject: string | undefined,
  repo: string | undefined,
): string | null {
  if (explicitProject !== undefined) return explicitProject;
  if (!repo) return null;
  const clipped = sanitizeDisplayText(repo).slice(0, PROJECT_NAME_MAX_CHARS).trim();
  const parsed = projectNameSchema.safeParse(clipped);
  return parsed.success ? parsed.data : null;
}

/** Looks up display names for a set of project IDs in one query. */
export function projectNamesById(
  ids: ReadonlyArray<string | null | undefined>,
): Map<string, string> {
  const unique = [
    ...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0)),
  ];
  if (unique.length === 0) return new Map();
  const rows = db
    .select({ id: project.id, name: project.name })
    .from(project)
    .where(inArray(project.id, unique))
    .all();
  return new Map(rows.map((row) => [row.id, row.name]));
}

function contextDto(context: AskContext | null): AskContextDto | null {
  if (!context || Object.values(context).every((value) => value === undefined)) return null;
  return {
    sessionId: context.sessionId ?? null,
    sessionTitle: context.sessionTitle ?? null,
    client: context.client ?? null,
    repo: context.repo ?? null,
    branch: context.branch ?? null,
    model: context.model ?? null,
    machine: context.machine ?? null,
    directory: context.directory ?? null,
  };
}

export function attachmentPath(interactionId: string, attachmentId: string): string {
  return `/api/asks/${interactionId}/attachments/${attachmentId}`;
}

/** An ask's attachments in order; `path` is null once the bytes are deleted. */
export function askAttachmentsOf(interactionId: string): AskAttachmentDto[] {
  return db
    .select({ attachment: askAttachment, upload: askUpload })
    .from(askAttachment)
    .innerJoin(askUpload, eq(askUpload.id, askAttachment.uploadId))
    .where(eq(askAttachment.interactionId, interactionId))
    .orderBy(asc(askAttachment.position))
    .all()
    .map(({ attachment, upload }) => ({
      id: attachment.id,
      name: attachment.name,
      caption: attachment.caption,
      kind: (upload.kind ?? "file") as AskAttachmentKind,
      contentType: upload.contentType ?? "application/octet-stream",
      size: upload.size,
      path: upload.status === "ready" ? attachmentPath(interactionId, attachment.id) : null,
    }));
}

function priorityOf(row: InteractionRow): AskPriority {
  return row.priority === "now" || row.priority === "later" ? row.priority : "soon";
}

function cancelReasonOf(row: InteractionRow): AskCancelReason | null {
  return row.cancelReason === "withdrawn" || row.cancelReason === "replaced"
    ? row.cancelReason
    : null;
}

/** The `ask` object on an InteractionDto (format "ask" rows only). */
export function askDetailsOf(row: InteractionRow): AskDetailsDto {
  return {
    priority: priorityOf(row),
    body: row.body,
    options:
      row.kind === "choice"
        ? (row.options ?? []).map((option) => ({
            label: option.label,
            detail: option.detail ?? null,
            recommended: option.recommended === true,
          }))
        : [],
    multiple: row.multiple,
    attachments: askAttachmentsOf(row.id),
    links: (row.links ?? []).map((link) => ({ title: link.title, url: link.url })),
    context: contextDto(row.context),
    answer: row.answer ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
    cancelReason: cancelReasonOf(row),
    withdrawReason: row.withdrawReason,
    replacesId: row.replacesId,
    replacedById: row.replacedById,
  };
}

/** What agents read about an ask. */
export function toAskDto(row: InteractionRow, projectNames?: ReadonlyMap<string, string>): AskDto {
  const status = row.status as InteractionStatus;
  const expiresAt = row.expiresAt.toISOString();
  const projectId = row.projectId ?? null;
  const projectName = projectId
    ? ((projectNames
        ? projectNames.get(projectId)
        : projectNamesById([projectId]).get(projectId)) ?? null)
    : null;
  return {
    id: row.id,
    status,
    kind: row.kind as AskKind,
    title: row.title,
    priority: priorityOf(row),
    createdAt: row.createdAt.toISOString(),
    expiresAt,
    closedAt: row.closedAt?.toISOString() ?? null,
    answer: row.answer ?? null,
    message: askMessage({
      id: row.id,
      status,
      kind: row.kind as AskKind,
      expiresAt,
      answer: row.answer ?? null,
      cancelReason: cancelReasonOf(row),
      withdrawReason: row.withdrawReason,
      replacedById: row.replacedById,
    }),
    projectId,
    projectName,
    imageUrl: row.imageUrl ?? null,
    replacesId: row.replacesId,
    replacedById: row.replacedById,
    accepted: row.acceptedCount,
  };
}

// ---------------------------------------------------------------------------
// Answers (SPEC 2.6)
// ---------------------------------------------------------------------------

export type AnswerOutcome =
  | {
      ok: true;
      status: InteractionStatus;
      answer: AskAnswer | null;
      /** Plain text for readers that predate asks. */
      response: string | null;
    }
  | { ok: false; error: string };

const DEFAULT_LABELS = { yes: "Yes", no: "No", approve: "Approve", deny: "Deny" } as const;

/**
 * Checks a device's answer against a stored prompt and works out what to
 * store. Classic prompts keep today's rules (and refuse notes and the ask-only
 * actions); asks accept their kind's answer, a typed reply, more context and
 * dismiss on every kind.
 */
export function answerFor(row: InteractionRow, input: InteractionResponseInput): AnswerOutcome {
  const kindError = {
    ok: false as const,
    error: `This interaction requires a ${row.kind} response`,
  };
  if (row.format !== "ask") {
    if ("note" in input && input.note !== undefined) {
      return { ok: false, error: "Notes are only for asks" };
    }
    if (
      input.action === "choose" ||
      input.action === "more_context" ||
      input.action === "dismiss" ||
      (row.kind === "approval" && input.action !== "approve" && input.action !== "deny") ||
      (row.kind === "yes_no" && input.action !== "yes" && input.action !== "no") ||
      (row.kind === "reply" && input.action !== "reply")
    ) {
      return kindError;
    }
  }
  switch (input.action) {
    case "approve":
    case "deny":
    case "yes":
    case "no": {
      const kind = input.action === "approve" || input.action === "deny" ? "approval" : "yes_no";
      if (row.kind !== kind) return kindError;
      const primary = input.action === "approve" || input.action === "yes";
      const status = ({ approve: "approved", deny: "denied", yes: "yes", no: "no" } as const)[
        input.action
      ];
      if (row.format !== "ask") return { ok: true, status, answer: null, response: input.action };
      const label =
        (primary ? row.primaryLabel : row.secondaryLabel) ?? DEFAULT_LABELS[input.action];
      return {
        ok: true,
        status,
        answer: { type: input.action, label, ...(input.note ? { note: input.note } : {}) },
        response: input.action,
      };
    }
    case "reply":
      return {
        ok: true,
        status: "replied",
        answer: row.format === "ask" ? { type: "text", text: input.response } : null,
        response: input.response,
      };
    case "choose": {
      if (row.kind !== "choice") return kindError;
      const options = row.options ?? [];
      const labels = options.map((option) => option.label);
      const chosen = new Set(input.options);
      if (chosen.size !== input.options.length) {
        return { ok: false, error: "Choose each option once" };
      }
      if (input.options.some((label) => !labels.includes(label))) {
        return { ok: false, error: "Choose from the ask's options" };
      }
      if (!row.multiple && chosen.size !== 1) {
        return { ok: false, error: "Choose exactly one option" };
      }
      const ordered = labels.filter((label) => chosen.has(label));
      const recommended = options
        .filter((option) => option.recommended === true)
        .map((option) => option.label);
      const matchesRecommendation =
        recommended.length === ordered.length && recommended.every((label) => chosen.has(label));
      return {
        ok: true,
        status: "answered",
        answer: {
          type: "options",
          options: ordered,
          recommended: matchesRecommendation,
          ...(input.note ? { note: input.note } : {}),
        },
        response: ordered.join("\n"),
      };
    }
    case "more_context":
      return {
        ok: true,
        status: "more_context",
        answer: { type: "more_context", ...(input.note ? { note: input.note } : {}) },
        response: input.note ?? "",
      };
    case "dismiss":
      return { ok: true, status: "dismissed", answer: { type: "dismissed" }, response: null };
  }
}

// ---------------------------------------------------------------------------
// Closing interactions and the ask.closed event source (SPEC 3.4)
// ---------------------------------------------------------------------------

export interface AskClosed {
  userId: string;
  tokenId: string;
  row: InteractionRow;
}

const listeners = new Set<(event: AskClosed) => void>();

/** In-process fan-out; the DB is the source of truth (replay and heartbeat re-queries). */
export function onAskClosed(listener: (event: AskClosed) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Called by every path that moves a token-created interaction out of pending
 * (the winner of the conditional update only): emits ask.closed in process
 * and, for asks a device received, clears the notification from the owner's
 * devices (rate-limited per account).
 */
export function afterInteractionClosed(row: InteractionRow): void {
  if (!row.requesterTokenId || row.status === "pending") return;
  const event: AskClosed = { userId: row.userId, tokenId: row.requesterTokenId, row };
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch (error) {
      console.error("ask.closed listener failed", error);
    }
  }
  if (row.format === "ask" && row.acceptedCount > 0 && closePushAllowed(row.userId)) {
    void pushInteractionClosed(row.userId, row.id).catch((error: unknown) => {
      console.error("Failed to push interaction.closed", error);
    });
  }
}

/** Silent close pushes per account per minute; beyond that the Inbox refresh clears rows. */
export const CLOSE_PUSHES_PER_MINUTE = 30;
const closePushes = new Map<string, { windowStart: number; count: number }>();

/**
 * At most CLOSE_PUSHES_PER_MINUTE silent pushes a minute per account
 * (security review L3): a looping agent creating and withdrawing asks would
 * otherwise send one background push per close, and iOS throttles those per
 * app, dropping the clears that matter.
 */
function closePushAllowed(userId: string, now = Date.now()): boolean {
  let entry = closePushes.get(userId);
  if (!entry || now - entry.windowStart >= MINUTE) {
    if (closePushes.size >= 10_000) {
      for (const [key, value] of closePushes)
        if (now - value.windowStart >= MINUTE) closePushes.delete(key);
    }
    entry = { windowStart: now, count: 0 };
    closePushes.set(userId, entry);
  }
  if (entry.count >= CLOSE_PUSHES_PER_MINUTE) {
    reportLimit("Pushes: an account passed the close-push rate; skipping silent clears");
    return false;
  }
  entry.count += 1;
  return true;
}

/** Tests: forget every account's close-push window. */
export function resetClosePushesForTests(): void {
  closePushes.clear();
}

/** Best effort: iOS may delay or drop background pushes; the Inbox refresh covers that. */
async function pushInteractionClosed(userId: string, interactionId: string): Promise<void> {
  const devices = db
    .select({ token: device.expoPushToken })
    .from(device)
    .where(and(eq(device.userId, userId), eq(device.active, true), eq(device.platform, "ios")))
    .all();
  const messages = buildInteractionClosedPushMessages(
    devices.map((registered) => registered.token),
    interactionId,
  );
  if (messages.length === 0) return;
  const result = await sendPushMessages(messages);
  if (result.staleTokens.length > 0) {
    db.update(device)
      .set({ active: false })
      .where(inArray(device.expoPushToken, result.staleTokens))
      .run();
  }
}

let lastClosedAtMs: number | null = null;

/**
 * The time to store as closed_at: now, but always after the last one written
 * by this process (and the newest in the database at start), so ask.closed
 * cursors only move forward even if the wall clock steps back. Call it in the
 * same synchronous step as the update that writes it.
 */
export function closeTime(): Date {
  if (lastClosedAtMs === null) {
    const newest = db
      .select({ closedAt: sql<number | null>`max(${interaction.closedAt})` })
      .from(interaction)
      .get();
    lastClosedAtMs = newest?.closedAt ?? 0;
  }
  // Strictly increasing, so two closes never share a closed_at.
  lastClosedAtMs = Math.max(Date.now(), lastClosedAtMs + 1);
  return new Date(lastClosedAtMs);
}

/**
 * Moves a pending prompt past its expiry to expired (lazily, on read). Only
 * the caller whose update wins reports the close.
 */
export function expireInteractionIfNeeded(
  row: InteractionRow,
  onExpired?: (row: InteractionRow) => void,
): InteractionRow {
  const now = new Date();
  if (row.status !== "pending" || row.expiresAt > now) return row;
  const expired = db
    .update(interaction)
    .set({ status: "expired", closedAt: row.requesterTokenId ? closeTime() : null })
    .where(
      and(
        eq(interaction.id, row.id),
        eq(interaction.status, "pending"),
        lte(interaction.expiresAt, now),
      ),
    )
    .returning()
    .get();
  if (expired) {
    onExpired?.(expired);
    afterInteractionClosed(expired);
    return expired;
  }
  return db.select().from(interaction).where(eq(interaction.id, row.id)).get() ?? row;
}

/** The sweeper only looks this far back; older rows expire lazily when read. */
const SWEEP_LOOKBACK_MS = DAY;
const SWEEP_EXPIRY_BATCH = 500;

/**
 * Expires token-created notification prompts past their expiry (every 30 s)
 * and reports each close in (closed_at, id) order. Webhook prompts and Live
 * Activity prompts keep lazy expiry only, as before asks (spec review S3-13).
 */
export function sweepExpiredInteractions(now = new Date()): InteractionRow[] {
  const due = and(
    eq(interaction.status, "pending"),
    lte(interaction.expiresAt, now),
    gt(interaction.expiresAt, new Date(now.getTime() - SWEEP_LOOKBACK_MS)),
    isNotNull(interaction.requesterTokenId),
    eq(interaction.presentation, "notification"),
  );
  const rows = db
    .update(interaction)
    .set({ status: "expired", closedAt: closeTime() })
    .where(
      and(
        inArray(
          interaction.id,
          db.select({ id: interaction.id }).from(interaction).where(due).limit(SWEEP_EXPIRY_BATCH),
        ),
        eq(interaction.status, "pending"),
      ),
    )
    .returning()
    .all()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const row of rows) afterInteractionClosed(row);
  return rows;
}

export interface AskCursor {
  closedAt: number;
  id: string;
}

const CURSOR_PATTERN = /^ac1:(\d{1,15}):([A-Za-z0-9_-]{0,64})$/;

export function parseAskCursor(value: string | null | undefined): AskCursor | null {
  const match = value ? CURSOR_PATTERN.exec(value) : null;
  if (!match?.[1]) return null;
  const closedAt = Number(match[1]);
  return Number.isSafeInteger(closedAt) ? { closedAt, id: match[2] ?? "" } : null;
}

/** `ac1:<closedAtMs>:<interactionId>` */
export function formatAskCursor(cursor: AskCursor): string {
  return `ac1:${cursor.closedAt}:${cursor.id}`;
}

const STREAM_FAILURE_LOG_MS = 60_000;
let lastStreamFailureLog = 0;
let unreportedStreamFailures = 0;

/**
 * A database read an event stream depends on failed (SQLITE_BUSY past the
 * busy timeout, an I/O error): end this grant's streams with the final
 * result, so their clients reconnect from their saved cursor and lose
 * nothing, and log it, at most once a minute (spec review P2-2). The stream
 * code runs outside any request handler, so a throw here would be an
 * unhandled rejection and stop the whole server.
 */
function streamReadFailed(tokenId: string, error: unknown): void {
  const now = Date.now();
  if (now - lastStreamFailureLog >= STREAM_FAILURE_LOG_MS) {
    const more = unreportedStreamFailures
      ? ` (+${unreportedStreamFailures} since the last report)`
      : "";
    console.error(
      `ask.closed: a database read failed; ending this grant's event streams${more}`,
      error,
    );
    lastStreamFailureLog = now;
    unreportedStreamFailures = 0;
  } else {
    unreportedStreamFailures += 1;
  }
  for (const stream of [...streams]) {
    if (stream.owner?.tokenId !== tokenId) continue;
    streams.delete(stream);
    try {
      stream.close();
    } catch (closeError) {
      console.error("Failed to close an ask event stream", closeError);
    }
  }
}

/**
 * This token's closes strictly after `after`, ordered by (closed_at, id).
 * Never throws: on a database error it ends the grant's streams (see
 * streamReadFailed) and returns nothing.
 */
export function askEventsAfter(
  tokenId: string,
  after: AskCursor,
  filter: { askId?: string; sessionId?: string },
  limit: number,
): InteractionRow[] {
  try {
    return queryAskEventsAfter(tokenId, after, filter, limit);
  } catch (error) {
    streamReadFailed(tokenId, error);
    return [];
  }
}

function queryAskEventsAfter(
  tokenId: string,
  after: AskCursor,
  filter: { askId?: string; sessionId?: string },
  limit: number,
): InteractionRow[] {
  const at = new Date(after.closedAt);
  return db
    .select()
    .from(interaction)
    .where(
      and(
        eq(interaction.requesterTokenId, tokenId),
        isNotNull(interaction.closedAt),
        or(
          gt(interaction.closedAt, at),
          and(eq(interaction.closedAt, at), gt(interaction.id, after.id)),
        ),
        filter.askId !== undefined ? eq(interaction.id, filter.askId) : undefined,
        filter.sessionId !== undefined ? eq(interaction.sessionId, filter.sessionId) : undefined,
      ),
    )
    .orderBy(asc(interaction.closedAt), asc(interaction.id))
    .limit(limit)
    .all();
}

const EVENT_ANSWERS: Partial<Record<InteractionStatus, AskEventAnswer>> = {
  answered: "options",
  yes: "yes",
  no: "no",
  approved: "approve",
  denied: "deny",
  replied: "text",
  more_context: "more_context",
  dismissed: "dismissed",
};

/** The minimal ask.closed payload: no answer text, note or body. */
export function askEventOf(row: InteractionRow): {
  eventId: string;
  name: typeof ASK_EVENT_NAME;
  timestamp: string;
  data: AskClosedEventData;
  cursor: string;
} {
  const closedAt = row.closedAt ?? row.respondedAt ?? row.canceledAt ?? row.expiresAt;
  const status = row.status as AskClosedEventData["status"];
  return {
    eventId: `${row.id}.closed`,
    name: ASK_EVENT_NAME,
    timestamp: closedAt.toISOString(),
    data: {
      askId: row.id,
      status,
      answer: EVENT_ANSWERS[status] ?? "none",
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
      closedAt: closedAt.toISOString(),
    },
    cursor: formatAskCursor({ closedAt: closedAt.getTime(), id: row.id }),
  };
}

/** "Now" for a stream: the newest close of this token (nothing at all: the epoch). */
export function newestAskCursor(tokenId: string): AskCursor {
  const newest = db
    .select({ closedAt: interaction.closedAt, id: interaction.id })
    .from(interaction)
    .where(and(eq(interaction.requesterTokenId, tokenId), isNotNull(interaction.closedAt)))
    .orderBy(desc(interaction.closedAt), desc(interaction.id))
    .limit(1)
    .get();
  return newest?.closedAt
    ? { closedAt: newest.closedAt.getTime(), id: newest.id }
    : { closedAt: 0, id: "" };
}

/** The grant's own interaction (classic or ask), else null. */
export function askForToken(tokenId: string, askId: string): InteractionRow | null {
  return (
    db
      .select()
      .from(interaction)
      .where(and(eq(interaction.id, askId), eq(interaction.requesterTokenId, tokenId)))
      .get() ?? null
  );
}

/**
 * The api_token row exists, isn't revoked and hasn't expired. Never throws:
 * on a database error it ends the grant's streams (see streamReadFailed) and
 * answers true, because false would tell the client its access was revoked,
 * which ends its watch for good.
 */
export function grantIsActive(tokenId: string): boolean {
  try {
    const token = db
      .select({ revokedAt: apiToken.revokedAt, expiresAt: apiToken.expiresAt })
      .from(apiToken)
      .where(eq(apiToken.id, tokenId))
      .get();
    return Boolean(token && !token.revokedAt && (!token.expiresAt || token.expiresAt > new Date()));
  } catch (error) {
    streamReadFailed(tokenId, error);
    return true;
  }
}

interface AskStream {
  close: () => void;
  owner?: { tokenId: string; userId: string };
  openedAt: number;
  /** Ends the stream to free its slot for another account (fair eviction). */
  evict?: () => void;
}

const streams = new Set<AskStream>();

/**
 * Registers an open event stream so shutdown can end it cleanly. Pass the
 * owner to have it counted by {@link countAskStreams}. Returns the unregister.
 */
export function registerAskStream(
  close: () => void,
  owner?: { tokenId: string; userId: string },
  evict?: () => void,
): () => void {
  const entry: AskStream = {
    close,
    openedAt: Date.now(),
    ...(owner ? { owner } : {}),
    ...(evict ? { evict } : {}),
  };
  streams.add(entry);
  return () => {
    streams.delete(entry);
  };
}

/**
 * A stream younger than this is never evicted (security review N4): at a
 * saturated pool an evicted agent reconnects within seconds, and without it
 * each reconnect would evict the next account's watch, round and round.
 */
export const STREAM_EVICTION_MIN_AGE_MS = 60_000;

/**
 * The server-wide pool is full and `owner` wants a stream: end the oldest
 * evictable stream, opened at least STREAM_EVICTION_MIN_AGE_MS ago, of the
 * account holding the most streams, if it holds more than `owner`'s account
 * does (so a few accounts can never keep everyone else out). True when a slot
 * was freed; false means refuse the newcomer.
 */
export function evictForFairness(owner: { tokenId: string; userId: string }): boolean {
  const byAccount = new Map<string, AskStream[]>();
  for (const stream of streams) {
    if (!stream.owner) continue;
    const list = byAccount.get(stream.owner.userId) ?? [];
    list.push(stream);
    byAccount.set(stream.owner.userId, list);
  }
  const own = byAccount.get(owner.userId)?.length ?? 0;
  const openedBefore = Date.now() - STREAM_EVICTION_MIN_AGE_MS;
  let victim: AskStream | undefined;
  let most = own;
  for (const list of byAccount.values()) {
    const evictable = list
      .filter((stream) => stream.evict && stream.openedAt <= openedBefore)
      .sort((a, b) => a.openedAt - b.openedAt);
    if (list.length > most && evictable[0]) {
      most = list.length;
      victim = evictable[0];
    }
  }
  if (!victim?.evict) return false;
  reportLimit(
    "Event streams: the server-wide pool is full; ended the oldest watch of the biggest holder",
  );
  streams.delete(victim);
  victim.evict();
  return true;
}

/** Open streams of one grant, of its account and of the whole server. */
export function countAskStreams(owner: { tokenId: string; userId: string }): {
  grant: number;
  account: number;
  server: number;
} {
  let grant = 0;
  let account = 0;
  for (const stream of streams) {
    if (stream.owner?.tokenId === owner.tokenId) grant += 1;
    if (stream.owner?.userId === owner.userId) account += 1;
  }
  return { grant, account, server: streams.size };
}

/**
 * Which stream limit a new stream for this owner would pass, or null when it
 * fits (ASK_QUOTAS.streamsPerGrant / streamsPerAccount / streamsPerServer).
 * Check and register in the same synchronous step.
 */
export function askStreamLimitHit(owner: {
  tokenId: string;
  userId: string;
}): "grant" | "account" | "server" | null {
  const open = countAskStreams(owner);
  // The caller's own caps first: "server" only when the caller is within its
  // own, so eviction is tried only for callers that deserve the slot (N5).
  if (open.grant >= ASK_QUOTAS.streamsPerGrant) return "grant";
  if (open.account >= ASK_QUOTAS.streamsPerAccount) return "account";
  if (open.server >= ASK_QUOTAS.streamsPerServer) return "server";
  return null;
}

/** Ends every open stream (shutdown); clients reconnect to the next process. */
export function closeAskStreams(): void {
  for (const stream of [...streams]) {
    try {
      stream.close();
    } catch (error) {
      console.error("Failed to close an ask event stream", error);
    }
  }
  streams.clear();
}

// ---------------------------------------------------------------------------
// Long-poll waits (shared by /interactions/:id/wait and /asks/:id/wait)
// ---------------------------------------------------------------------------

const MAX_OPEN_WAITS_PER_TOKEN = 20;
const openWaits = new Map<string, number>();

/** Takes one of the token's 20 wait slots; null when all are in use. */
export function acquireWaitSlot(tokenId: string): (() => void) | null {
  const open = openWaits.get(tokenId) ?? 0;
  if (open >= MAX_OPEN_WAITS_PER_TOKEN) return null;
  openWaits.set(tokenId, open + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (openWaits.get(tokenId) ?? 1) - 1;
    if (remaining > 0) openWaits.set(tokenId, remaining);
    else openWaits.delete(tokenId);
  };
}

// ---------------------------------------------------------------------------
// Upload tokens (SPEC 2.4)
// ---------------------------------------------------------------------------

export function generateUploadToken(): string {
  return `${ASK_UPLOAD_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function hashUploadToken(token: string): string {
  return createHash("sha256").update("hark:upload-token:v1\0", "utf8").update(token).digest("hex");
}

export const UPLOAD_TOKEN_PATTERN = /^hark_upl_[A-Za-z0-9_-]{43}$/;

/** Who an upload request acts for: an upload grant, or an API token (grantId null). */
export interface UploadOwner {
  userId: string;
  tokenId: string;
  grantId: string | null;
}

export type IssueUploadTokenOutcome =
  | { ok: true; token: string; grant: AskUploadGrantRow }
  | { ok: false; retryAfterSeconds: number };

/** Issues a 15-minute upload-only credential; at most 30 per account per hour. */
export function issueUploadToken(
  owner: { userId: string; tokenId: string },
  now = new Date(),
): IssueUploadTokenOutcome {
  return db.transaction((tx): IssueUploadTokenOutcome => {
    const since = new Date(now.getTime() - HOUR);
    const recent = tx
      .select({ createdAt: askUploadGrant.createdAt })
      .from(askUploadGrant)
      .where(and(eq(askUploadGrant.userId, owner.userId), gte(askUploadGrant.createdAt, since)))
      .orderBy(asc(askUploadGrant.createdAt))
      .all();
    if (recent.length >= ASK_QUOTAS.uploadTokensPerHour) {
      const oldest = recent[0]?.createdAt.getTime() ?? now.getTime();
      return {
        ok: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + HOUR - now.getTime()) / 1000)),
      };
    }
    const token = generateUploadToken();
    const grant = tx
      .insert(askUploadGrant)
      .values({
        id: newGrantId(),
        userId: owner.userId,
        tokenId: owner.tokenId,
        tokenHash: hashUploadToken(token),
        maxFiles: ASK_QUOTAS.tokenFiles,
        maxBytes: ASK_QUOTAS.tokenBytes,
        createdAt: now,
        expiresAt: new Date(now.getTime() + ASK_QUOTAS.tokenLifetimeMs),
      })
      .returning()
      .get();
    return { ok: true, token, grant };
  });
}

function newGrantId(): string {
  return `upg_${randomBytes(12).toString("base64url")}`;
}

/**
 * The owner behind an upload token, or null. Dies early with its issuing
 * token (revoked or expired), checked on every use.
 */
export function resolveUploadToken(token: string, now = new Date()): UploadOwner | null {
  if (!UPLOAD_TOKEN_PATTERN.test(token)) return null;
  const found = db
    .select({ grant: askUploadGrant, issuer: apiToken })
    .from(askUploadGrant)
    .innerJoin(apiToken, eq(apiToken.id, askUploadGrant.tokenId))
    .where(eq(askUploadGrant.tokenHash, hashUploadToken(token)))
    .get();
  if (
    !found ||
    found.grant.expiresAt <= now ||
    found.issuer.revokedAt ||
    (found.issuer.expiresAt && found.issuer.expiresAt <= now)
  ) {
    return null;
  }
  return { userId: found.grant.userId, tokenId: found.grant.tokenId, grantId: found.grant.id };
}

// ---------------------------------------------------------------------------
// Uploads: create with quotas and dedup, sniff the type, serve
// ---------------------------------------------------------------------------

export function uploadBlobKey(userId: string, uploadId: string): string {
  return `asks/${userId}/${uploadId}`;
}

export function toUploadDto(row: AskUploadRow, reused: boolean): UploadDto {
  return {
    id: row.id,
    name: row.name,
    size: row.size,
    sha256: row.sha256,
    status: row.status === "ready" ? "ready" : "pending",
    kind: (row.kind as AskAttachmentKind | null) ?? null,
    contentType: row.contentType,
    expiresAt: new Date(row.createdAt.getTime() + ASK_RETENTION.unattachedUploadMs).toISOString(),
    reused,
  };
}

export type UploadCreateOutcome =
  | { kind: "reused"; upload: AskUploadRow }
  | { kind: "created"; upload: AskUploadRow }
  | { kind: "quota"; limit: "storage" | "daily"; retryAfterSeconds?: number }
  | { kind: "token_limit" };

/**
 * Reuses a recent identical upload (free), else checks the account quotas and
 * the upload token's allowance and records a pending upload, all in one
 * transaction so concurrent requests cannot both pass a limit.
 */
export function createUpload(
  owner: UploadOwner,
  input: UploadCreateInput,
  uploadId: string,
  now = new Date(),
): UploadCreateOutcome {
  return db.transaction((tx): UploadCreateOutcome => {
    // A same-hash upload of the same token and name is reused, unless the
    // unattached-upload sweep may remove it before the agent attaches it.
    const reusable = tx
      .select()
      .from(askUpload)
      .where(
        and(
          eq(askUpload.userId, owner.userId),
          eq(askUpload.tokenId, owner.tokenId),
          eq(askUpload.name, input.name),
          eq(askUpload.sha256, input.sha256),
          eq(askUpload.size, input.size),
          eq(askUpload.status, "ready"),
          gte(askUpload.createdAt, new Date(now.getTime() - ASK_RETENTION.dedupMs)),
          or(
            gte(askUpload.createdAt, new Date(now.getTime() - 23 * HOUR)),
            sql`exists (select 1 from ask_attachment a where a.upload_id = ${askUpload.id})`,
          ),
        ),
      )
      .orderBy(desc(askUpload.createdAt))
      .limit(1)
      .get();
    // A reuse never changes the stored row: its context comes only from the
    // request that created it, so a leaked upload token can't plant session
    // metadata on the agent's own upload (security review L1).
    if (reusable) return { kind: "reused", upload: reusable };

    const stored = tx
      .select({ bytes: sql<number>`coalesce(sum(${askUpload.size}), 0)` })
      .from(askUpload)
      .where(
        and(
          eq(askUpload.userId, owner.userId),
          inArray(askUpload.status, ["pending", "uploading", "ready"]),
        ),
      )
      .get();
    if ((stored?.bytes ?? 0) + input.size > ASK_QUOTAS.storedBytes) {
      return { kind: "quota", limit: "storage" };
    }
    // Every attempt in the last day counts, failed ones too: deleted rows are
    // kept for ASK_RETENTION.deletedRowMs.
    const since = new Date(now.getTime() - DAY);
    // A row still pending or uploading counts its declared size; a finished one
    // its size; a failed or abandoned one only the bytes that arrived, so a
    // leaked token's declared-but-never-sent files stop counting once they
    // fail or are swept (security review L2).
    const live = sql`${askUpload.status} in ('ready', 'pending', 'uploading')`;
    const daily = tx
      .select({
        bytes: sql<number>`coalesce(sum(case when ${live} then ${askUpload.size} else coalesce(${askUpload.receivedBytes}, 0) end), 0)`,
        files: sql<number>`coalesce(sum(case when ${live} or coalesce(${askUpload.receivedBytes}, 0) > 0 then 1 else 0 end), 0)`,
        oldest: sql<number | null>`min(${askUpload.createdAt})`,
      })
      .from(askUpload)
      .where(and(eq(askUpload.userId, owner.userId), gte(askUpload.createdAt, since)))
      .get();
    if (
      (daily?.files ?? 0) + 1 > ASK_QUOTAS.dailyFiles ||
      (daily?.bytes ?? 0) + input.size > ASK_QUOTAS.dailyBytes
    ) {
      const oldest = daily?.oldest ?? now.getTime();
      return {
        kind: "quota",
        limit: "daily",
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + DAY - now.getTime()) / 1000)),
      };
    }
    if (owner.grantId) {
      const counted = tx
        .update(askUploadGrant)
        .set({
          filesUsed: sql`${askUploadGrant.filesUsed} + 1`,
          bytesUsed: sql`${askUploadGrant.bytesUsed} + ${input.size}`,
        })
        .where(
          and(
            eq(askUploadGrant.id, owner.grantId),
            sql`${askUploadGrant.filesUsed} + 1 <= ${askUploadGrant.maxFiles}`,
            sql`${askUploadGrant.bytesUsed} + ${input.size} <= ${askUploadGrant.maxBytes}`,
          ),
        )
        .returning({ id: askUploadGrant.id })
        .get();
      if (!counted) return { kind: "token_limit" };
    }
    const upload = tx
      .insert(askUpload)
      .values({
        id: uploadId,
        userId: owner.userId,
        tokenId: owner.tokenId,
        grantId: owner.grantId,
        name: input.name,
        size: input.size,
        sha256: input.sha256,
        declaredType: input.contentType ?? null,
        blobKey: uploadBlobKey(owner.userId, uploadId),
        status: "pending",
        context: input.context ?? null,
        createdAt: now,
      })
      .returning()
      .get();
    return { kind: "created", upload };
  });
}

/** Bytes kept from the start of an upload for sniffing (the text check reads 64 KiB). */
export const UPLOAD_SNIFF_BYTES = 64 * 1024;
const TEXT_MAX_BYTES = 1024 * 1024;
const TEXT_TYPES = new Set(["text/plain", "text/markdown", "text/csv", "application/json"]);
const TEXT_EXTENSIONS = new Set([".txt", ".log", ".md", ".csv", ".json", ".diff", ".patch"]);

export interface UploadClassification {
  kind: AskAttachmentKind;
  contentType: string;
}

function startsWith(head: Buffer, bytes: number[] | string, offset = 0): boolean {
  const expected = typeof bytes === "string" ? Buffer.from(bytes, "latin1") : Buffer.from(bytes);
  return (
    head.length >= offset + expected.length &&
    head.subarray(offset, offset + expected.length).equals(expected)
  );
}

function isUtf8Text(head: Buffer, complete: boolean): boolean {
  if (head.includes(0)) return false;
  try {
    // Mid-file, a code point may be cut at the end of the sniffed bytes.
    new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: !complete });
    return true;
  } catch {
    return false;
  }
}

/**
 * The served type comes from the first bytes, never from what the agent
 * declared (SPEC 2.4); unknown types are served as downloads.
 */
export function classifyUpload(input: {
  head: Buffer;
  size: number;
  name: string;
  declaredType: string | null;
}): UploadClassification {
  const { head } = input;
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47]))
    return { kind: "image", contentType: "image/png" };
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: "image", contentType: "image/jpeg" };
  if (startsWith(head, "GIF8")) return { kind: "image", contentType: "image/gif" };
  if (startsWith(head, "RIFF") && startsWith(head, "WEBP", 8)) {
    return { kind: "image", contentType: "image/webp" };
  }
  if (startsWith(head, "ftyp", 4)) {
    const brand = head.subarray(8, 12).toString("latin1");
    if (["heic", "heix", "mif1"].includes(brand)) {
      return { kind: "image", contentType: "image/heic" };
    }
    if (["isom", "iso2", "mp41", "mp42", "avc1", "M4V "].includes(brand)) {
      return { kind: "video", contentType: "video/mp4" };
    }
    if (brand === "qt  ") return { kind: "video", contentType: "video/quicktime" };
  }
  if (startsWith(head, "%PDF-")) return { kind: "pdf", contentType: "application/pdf" };
  const declared = input.declaredType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const dot = input.name.lastIndexOf(".");
  const extension = dot >= 0 ? input.name.slice(dot).toLowerCase() : "";
  if (
    (TEXT_TYPES.has(declared) || TEXT_EXTENSIONS.has(extension)) &&
    input.size <= TEXT_MAX_BYTES &&
    isUtf8Text(head, head.length >= input.size)
  ) {
    return { kind: "text", contentType: "text/plain; charset=utf-8" };
  }
  return { kind: "file", contentType: "application/octet-stream" };
}

export type UploadSlot =
  | { ok: true; release: () => void }
  | { ok: false; scope: "account" | "client" | "server" };

function bump(map: Map<string, number>, key: string, delta: number): void {
  const next = (map.get(key) ?? 0) + delta;
  if (next > 0) map.set(key, next);
  else map.delete(key);
}

interface HeldSlot {
  userId: string;
  release: () => void;
  /** Ends the request holding it (the route's cut); the pool has already freed the slot. */
  evict?: () => void;
}

/**
 * In-flight request slots: per account, per client IP (when the edge supplies
 * a trusted one) and per server. The caller's own caps are checked before the
 * server's, so a caller over its own cap never ends anyone else's request.
 * With `fair` (downloads, security review N1), a full pool admits an account
 * holding fewer slots than the biggest holder by ending that holder's newest
 * evictable request.
 */
function slotPool(
  name: string,
  limits: {
    concurrentPerAccount: number;
    concurrentPerClientIp: number;
    concurrentPerServer: number;
  },
  fair = false,
) {
  const byAccount = new Map<string, number>();
  const byClient = new Map<string, number>();
  /** Held slots in admission order, per account (only when fair). */
  const held = new Map<string, HeldSlot[]>();
  let total = 0;

  const evictFor = (userId: string): boolean => {
    let most = byAccount.get(userId) ?? 0;
    let victim: HeldSlot | undefined;
    for (const [account, slots] of held) {
      const count = byAccount.get(account) ?? 0;
      if (count <= most) continue;
      let newest: HeldSlot | undefined;
      for (let i = slots.length - 1; i >= 0 && !newest; i -= 1) {
        if (slots[i]?.evict) newest = slots[i];
      }
      if (!newest) continue;
      most = count;
      victim = newest;
    }
    if (!victim) return false;
    victim.release();
    victim.evict?.();
    return true;
  };

  return (userId: string, clientIp: string | null, evict?: () => void): UploadSlot => {
    if ((byAccount.get(userId) ?? 0) >= limits.concurrentPerAccount) {
      return { ok: false, scope: "account" };
    }
    if (clientIp && (byClient.get(clientIp) ?? 0) >= limits.concurrentPerClientIp) {
      return { ok: false, scope: "client" };
    }
    if (total >= limits.concurrentPerServer) {
      if (!fair || !evictFor(userId)) {
        reportLimit(`${name} slots: the server-wide limit (${limits.concurrentPerServer}) is full`);
        return { ok: false, scope: "server" };
      }
      reportLimit(
        `${name} slots: the server-wide limit (${limits.concurrentPerServer}) is full; ended the newest one of the account holding the most`,
      );
    }
    total += 1;
    bump(byAccount, userId, 1);
    if (clientIp) bump(byClient, clientIp, 1);
    let released = false;
    const slot: HeldSlot = {
      userId,
      release: () => {
        if (released) return;
        released = true;
        total -= 1;
        bump(byAccount, userId, -1);
        if (clientIp) bump(byClient, clientIp, -1);
        const list = held.get(userId);
        if (!list) return;
        const index = list.indexOf(slot);
        if (index >= 0) list.splice(index, 1);
        if (list.length === 0) held.delete(userId);
      },
      ...(evict ? { evict } : {}),
    };
    if (fair) {
      const list = held.get(userId) ?? [];
      list.push(slot);
      held.set(userId, list);
    }
    return { ok: true, release: slot.release };
  };
}

/** Holds an in-flight content upload slot: at most 3 per account, 3 per client IP and 8 per server. */
export const acquireUploadSlot = slotPool("Upload", ASK_QUOTAS);

/**
 * Holds an attachment download slot (DOWNLOAD_LIMITS). `evict` cuts the
 * download when a fairer newcomer takes its slot.
 */
export const acquireDownloadSlot = slotPool("Download", DOWNLOAD_LIMITS, true);

const LIMIT_LOG_MS = 60_000;
const limitReports = new Map<string, { at: number; missed: number }>();

/**
 * One log line a minute per kind of limit hit (a shared pool full, an egress
 * budget used up), with how many more happened in between: the signal to
 * watch before and after attachments go on.
 */
export function reportLimit(message: string): void {
  const now = Date.now();
  const last = limitReports.get(message);
  if (last && now - last.at < LIMIT_LOG_MS) {
    last.missed += 1;
    return;
  }
  const more = last?.missed ? ` (+${last.missed} more in the last minute)` : "";
  console.warn(`[limits] ${message}${more}`);
  limitReports.set(message, { at: now, missed: 0 });
}

const egress = new Map<string, { windowStart: number; bytes: number }>();

function egressWindow(userId: string, now: number): { windowStart: number; bytes: number } {
  let entry = egress.get(userId);
  if (!entry || now - entry.windowStart >= DAY) {
    if (egress.size >= 10_000) {
      for (const [key, value] of egress) if (now - value.windowStart >= DAY) egress.delete(key);
    }
    entry = { windowStart: now, bytes: 0 };
    egress.set(userId, entry);
  }
  return entry;
}

/**
 * Whether the account may start another attachment download: at most
 * DOWNLOAD_LIMITS.dailyEgressBytes in its current 24-hour window (it opens
 * with the first byte sent). Counted in memory: a restart forgives the day.
 */
export function egressAllowance(
  userId: string,
  now = Date.now(),
): { ok: true } | { ok: false; retryAfterSeconds: number } {
  const entry = egressWindow(userId, now);
  if (entry.bytes < DOWNLOAD_LIMITS.dailyEgressBytes) return { ok: true };
  reportLimit("Downloads: an account used its daily egress budget");
  return {
    ok: false,
    retryAfterSeconds: Math.max(1, Math.ceil((entry.windowStart + DAY - now) / 1000)),
  };
}

/** Bytes actually sent to an account's device (ranged responses count what was sent). */
export function recordEgress(userId: string, bytes: number, now = Date.now()): void {
  egressWindow(userId, now).bytes += bytes;
}

/** Tests: forget every account's egress. */
export function resetEgressForTests(): void {
  egress.clear();
}

/**
 * Takes the upload for one content request (pending → uploading). Only the
 * holder may store, delete or finish its object, so a stalled or retried
 * request can never remove bytes another request stored.
 */
export function claimUpload(uploadId: string): AskUploadRow | null {
  return (
    db
      .update(askUpload)
      .set({ status: "uploading" })
      .where(and(eq(askUpload.id, uploadId), eq(askUpload.status, "pending")))
      .returning()
      .get() ?? null
  );
}

/**
 * Gives a failed claim back (uploading → pending), after its object was
 * deleted, and records the bytes that arrived (they count toward the day).
 */
export function releaseUploadClaim(uploadId: string, receivedBytes = 0): void {
  db.update(askUpload)
    .set({
      status: "pending",
      receivedBytes: sql`coalesce(${askUpload.receivedBytes}, 0) + ${receivedBytes}`,
    })
    .where(and(eq(askUpload.id, uploadId), eq(askUpload.status, "uploading")))
    .run();
}

/** Finishes a claimed upload (uploading → ready); null when the sweep took it. */
export function markUploadReady(
  uploadId: string,
  classification: UploadClassification,
): AskUploadRow | null {
  return (
    db
      .update(askUpload)
      .set({
        status: "ready",
        readyAt: new Date(),
        kind: classification.kind,
        contentType: classification.contentType,
        receivedBytes: askUpload.size,
      })
      .where(and(eq(askUpload.id, uploadId), eq(askUpload.status, "uploading")))
      .returning()
      .get() ?? null
  );
}

/** Why a content request was cut off. */
export class UploadPaceError extends Error {
  constructor(readonly reason: "idle" | "too_slow" | "deadline") {
    super(
      reason === "idle"
        ? "No bytes arrived for 30 seconds"
        : reason === "too_slow"
          ? "The upload is too slow"
          : "The upload took longer than 15 minutes",
    );
    this.name = "UploadPaceError";
  }
}

/**
 * Pass-through that fails when bytes stop arriving, arrive too slowly, or the
 * request outlives its deadline (UPLOAD_PACE). Never buffers.
 */
export class UploadPaceMonitor extends Transform {
  readonly #started = Date.now();
  #lastByteAt = Date.now();
  #bytes = 0;
  /** Byte totals at each check, oldest first: the minimum rate is over the last graceMs. */
  readonly #samples: Array<{ at: number; bytes: number }> = [{ at: Date.now(), bytes: 0 }];
  readonly #timer: NodeJS.Timeout;

  constructor(
    readonly pace: UploadPace = UPLOAD_PACE,
    /** Sees every chunk's size as it passes (the download egress meter). */
    private readonly onBytes?: (bytes: number) => void,
  ) {
    super();
    this.#timer = setInterval(() => this.#check(), pace.checkEveryMs);
    this.#timer.unref();
    const stop = () => clearInterval(this.#timer);
    this.once("close", stop);
    this.once("end", stop);
    this.once("error", stop);
  }

  /**
   * The rate over the last graceMs (a rolling window), not since the start:
   * socket and proxy buffers swallow megabytes in the first second, which
   * would keep a cumulative average high for minutes after the reader slowed
   * to a trickle.
   */
  #windowRate(now: number): number {
    while (this.#samples.length > 1 && (this.#samples[1]?.at ?? now) <= now - this.pace.graceMs) {
      this.#samples.shift();
    }
    const from = this.#samples[0] ?? { at: this.#started, bytes: 0 };
    const span = Math.max(1, now - from.at);
    return ((this.#bytes - from.bytes) * 1000) / span;
  }

  #check(): void {
    const now = Date.now();
    const elapsed = now - this.#started;
    let reason: UploadPaceError["reason"] | null = null;
    if (elapsed >= this.pace.deadlineMs) reason = "deadline";
    else if (now - this.#lastByteAt >= this.pace.idleMs) reason = "idle";
    else if (elapsed >= this.pace.graceMs && this.#windowRate(now) < this.pace.minBytesPerSecond) {
      reason = "too_slow";
    }
    this.#samples.push({ at: now, bytes: this.#bytes });
    if (reason) {
      clearInterval(this.#timer);
      this.destroy(new UploadPaceError(reason));
    }
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.#bytes += chunk.length;
    this.#lastByteAt = Date.now();
    this.onBytes?.(chunk.length);
    done(null, chunk);
  }
}

/**
 * Deletes every stored object of an account before its rows go (account
 * deletion cascades the rows, which the sweeps rely on). Failures are logged;
 * the bucket's lifecycle rule is the backstop.
 */
export async function deleteAccountAskUploads(userId: string): Promise<number> {
  const rows = db
    .select({ blobKey: askUpload.blobKey })
    .from(askUpload)
    .where(eq(askUpload.userId, userId))
    .all();
  await deleteBlobs(rows.map((row) => row.blobKey));
  return rows.length;
}

/** RFC 5987 filename for Content-Disposition, with CR, LF and quotes removed. */
export function contentDisposition(kind: AskAttachmentKind, name: string): string {
  const clean = name.replace(/[\r\n"]/g, "");
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/[\\;]/g, "_");
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const type = kind === "file" ? "attachment" : "inline";
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

// ---------------------------------------------------------------------------
// Retention sweep (hourly, SPEC 2.4)
// ---------------------------------------------------------------------------

const SWEEP_BATCH = 500;

export interface UploadSweepResult {
  pending: number;
  stuck: number;
  unattached: number;
  retired: number;
  pruned: number;
  grants: number;
}

/** Deletes blobs whose rows are already marked deleted; S3's lifecycle rule is the backstop. */
async function deleteBlobs(keys: string[]): Promise<void> {
  const store = blobStore();
  if (!store) return;
  for (const key of keys) {
    try {
      await store.delete(key);
    } catch (error) {
      console.error("Failed to delete an ask attachment blob", error);
    }
  }
}

const notAttached = sql`not exists (select 1 from ask_attachment a where a.upload_id = ${askUpload.id})`;
const attached = sql`exists (select 1 from ask_attachment a where a.upload_id = ${askUpload.id})`;

/** Marks matching uploads deleted (a claim re-checked in the same statement) and returns their keys. */
function claimForDeletion(
  status: "pending" | "uploading" | "ready",
  condition: ReturnType<typeof and>,
  now: Date,
  recheck?: ReturnType<typeof and>,
): string[] {
  return db
    .update(askUpload)
    .set({ status: "deleted", deletedAt: now })
    .where(
      and(
        inArray(
          askUpload.id,
          db
            .select({ id: askUpload.id })
            .from(askUpload)
            .where(and(eq(askUpload.status, status), condition))
            .limit(SWEEP_BATCH),
        ),
        eq(askUpload.status, status),
        recheck,
      ),
    )
    .returning({ blobKey: askUpload.blobKey })
    .all()
    .map((row) => row.blobKey);
}

/**
 * Hourly retention (SPEC 2.4): unfinished uploads after an hour, stuck
 * content requests after two, unattached uploads after a day, attached ones
 * 30 days after the last ask using them closed; grants a day after they
 * expired. Each row is claimed with a conditional update first, re-checking
 * that no ask attached it meanwhile, and only then is its blob deleted.
 * Deleted rows stay two days so the daily quota counts failed attempts.
 */
export async function sweepAskUploads(now = new Date()): Promise<UploadSweepResult> {
  const before = (ms: number) => lte(askUpload.createdAt, new Date(now.getTime() - ms));
  const pending = claimForDeletion("pending", before(ASK_RETENTION.pendingUploadMs), now);
  const stuck = claimForDeletion("uploading", before(ASK_RETENTION.stuckUploadMs), now);
  const unattached = claimForDeletion(
    "ready",
    and(before(ASK_RETENTION.unattachedUploadMs), notAttached),
    now,
    and(notAttached),
  );
  const cutoff = now.getTime() - ASK_RETENTION.closedAskMs;
  const allAsksClosedLongAgo = sql`not exists (
    select 1 from ask_attachment a
    inner join interaction i on i.id = a.interaction_id
    where a.upload_id = ${askUpload.id}
      and (i.status = 'pending' or coalesce(i.closed_at, i.expires_at) > ${cutoff})
  )`;
  const retired = claimForDeletion(
    "ready",
    and(attached, allAsksClosedLongAgo),
    now,
    and(allAsksClosedLongAgo),
  );

  await deleteBlobs([...pending, ...stuck, ...unattached, ...retired]);

  const pruned = db
    .delete(askUpload)
    .where(and(eq(askUpload.status, "deleted"), before(ASK_RETENTION.deletedRowMs), notAttached))
    .run().changes;
  const grants = db
    .delete(askUploadGrant)
    .where(lte(askUploadGrant.expiresAt, new Date(now.getTime() - ASK_RETENTION.expiredGrantMs)))
    .run().changes;
  return {
    pending: pending.length,
    stuck: stuck.length,
    unattached: unattached.length,
    retired: retired.length,
    pruned,
    grants,
  };
}

const CLOSED_STATUSES = [
  "approved",
  "denied",
  "yes",
  "no",
  "replied",
  "canceled",
  "expired",
  "answered",
  "more_context",
  "dismissed",
];

/**
 * Retention for closed asks (security review M2): 30 days after an ask
 * expired (so at least 30 days after it closed, and its attachments are gone),
 * the bulky columns go: body, options, links and context. Title, prompt,
 * choices and the answer stay for History and the agent. Up to 500 a run.
 */
export function sweepClosedAskDetails(now = new Date()): number {
  const before = new Date(now.getTime() - ASK_RETENTION.closedAskDetailsMs);
  return db
    .update(interaction)
    .set({ body: null, options: null, links: null, context: null })
    .where(
      inArray(
        interaction.id,
        db
          .select({ id: interaction.id })
          .from(interaction)
          .where(
            and(
              inArray(interaction.status, CLOSED_STATUSES),
              lte(interaction.expiresAt, before),
              eq(interaction.format, "ask"),
              or(
                isNotNull(interaction.body),
                isNotNull(interaction.options),
                isNotNull(interaction.links),
                isNotNull(interaction.context),
              ),
            ),
          )
          .limit(SWEEP_BATCH),
      ),
    )
    .run().changes;
}

/**
 * Asks of this account in the last day that no device accepted, and when the
 * oldest of them leaves that window (M2). Run inside the create transaction.
 */
export function undeliveredAsks(
  tx: Pick<typeof db, "select">,
  userId: string,
  now: Date,
): { count: number; retryAfterSeconds: number } {
  const row = tx
    .select({ count: count(), oldest: sql<number | null>`min(${interaction.createdAt})` })
    .from(interaction)
    .where(
      and(
        eq(interaction.userId, userId),
        gte(interaction.createdAt, new Date(now.getTime() - DAY)),
        eq(interaction.format, "ask"),
        eq(interaction.acceptedCount, 0),
      ),
    )
    .get();
  const oldest = row?.oldest ?? now.getTime();
  return {
    count: row?.count ?? 0,
    retryAfterSeconds: Math.max(1, Math.ceil((oldest + DAY - now.getTime()) / 1000)),
  };
}
