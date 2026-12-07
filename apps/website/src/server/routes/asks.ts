import { createHash } from "node:crypto";
import { pipeline, Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import {
  ASK_DEFAULT_PRIORITY,
  ASK_EVENT_NAME,
  ASK_LIMITS,
  type AskContext,
  type AskCreateResponse,
  type AskDto,
  type AskProjectSummaryDto,
  type AskSessionListDto,
  type AskWithdrawResponse,
  askContextSchema,
  askCreateSchema,
  askWithdrawSchema,
  INBOX_UNFILED_PROJECT_NAME,
  type InboxInteractionDto,
  resolveAskKind,
  type UploadCreateResponse,
  type UploadTokenResponse,
  uploadCreateSchema,
} from "@hark/contracts";
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { db } from "../db";
import {
  apiToken,
  askAttachment,
  askUpload,
  device,
  interaction,
  project,
  user as userTable,
} from "../db/schema";
import { env } from "../env";
import { failureBucket, track } from "../lib/analytics";
import {
  ASK_QUOTAS,
  ASK_RETENTION,
  acquireDownloadSlot,
  acquireUploadSlot,
  acquireWaitSlot,
  afterInteractionClosed,
  claimUpload,
  classifyUpload,
  closeTime,
  contentDisposition,
  createUpload,
  DOWNLOAD_LIMITS,
  DOWNLOAD_PACE,
  deriveAskProjectName,
  egressAllowance,
  expireInteractionIfNeeded,
  type InteractionRow,
  issueUploadToken,
  markUploadReady,
  onAskClosed,
  projectNamesById,
  recordEgress,
  releaseUploadClaim,
  reportLimit,
  resolveUploadToken,
  toAskDto,
  toUploadDto,
  UPLOAD_SNIFF_BYTES,
  UPLOAD_TOKEN_PATTERN,
  type UploadOwner,
  UploadPaceError,
  UploadPaceMonitor,
  undeliveredAsks,
} from "../lib/asks";
import { getBilling } from "../lib/billing";
import {
  BlobAccessDeniedError,
  BlobMismatchError,
  blobStore,
  VerifyingStream,
} from "../lib/blob-store";
import { newId } from "../lib/id";
import { liftBodyDeadline, nodeIncoming, nodeOutgoing } from "../lib/node-request";
import { canonicalOrigin } from "../lib/origins";
import { resolveProjectForDelivery } from "../lib/projects";
import { buildAskPushMessages, sendPushMessages } from "../lib/push";
import {
  type AgentEnv,
  type AuthedEnv,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";
import { agentRateLimited, resolveInteractionLiveActivity } from "./activities";
import { requestKey } from "./device-authorization";
import { inboxInteraction, matchesProjectFilter, toInteractionDto } from "./interactions";

const DAY_MS = 24 * 60 * 60 * 1000;
const ASK_LIST_LIMIT = 50;
const CLOSED_LIST_WINDOW_MS = 7 * DAY_MS;

const UPLOADS_UNAVAILABLE = {
  error: "Attachments aren't available on this server yet.",
  code: "uploads_unavailable",
} as const;
const ASK_NOT_FOUND = { error: "Ask not found", code: "ask_not_found" } as const;
/** Retry-After for 503 storage_unavailable: S3 throttling and resets clear within seconds. */
const STORAGE_RETRY_AFTER_SECONDS = 5;
const UPLOAD_IN_PROGRESS = {
  error: "Another request is sending this upload's content. Start a new upload to retry.",
  code: "upload_in_progress",
} as const;
/** Statuses that carry the person's answer; such an ask cannot be replaced. */
const ANSWERED_STATUSES = new Set(["answered", "yes", "no", "approved", "denied", "replied"]);
const CONTEXT_FIELDS = Object.keys(askContextSchema.shape) as Array<keyof AskContext>;

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function idempotencyKeyFrom(value: string | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  const normalized = value.trim();
  return normalized && normalized.length <= 200 ? normalized : null;
}

function wakeFor(askId: string): AskCreateResponse["wake"] {
  return { event: ASK_EVENT_NAME, arguments: { askId } };
}

function expire(row: InteractionRow): InteractionRow {
  return expireInteractionIfNeeded(row, (expired) => {
    void resolveInteractionLiveActivity(expired);
  });
}

/** An ask this token created, lazily expired; null for other tokens' rows and classic prompts. */
function ownedAsk(tokenId: string, id: string): InteractionRow | null {
  const row = db
    .select()
    .from(interaction)
    .where(
      and(
        eq(interaction.id, id),
        eq(interaction.requesterTokenId, tokenId),
        eq(interaction.format, "ask"),
      ),
    )
    .get();
  return row ? expire(row) : null;
}

/** Rolls the create back if the replaced ask closed under it (one immediate transaction prevents it). */
class ReplaceRaceError extends Error {}

type CreateOutcome =
  | { kind: "created"; row: InteractionRow; closed: InteractionRow | null }
  | { kind: "error"; status: 400 | 404 | 409 | 410; body: Record<string, unknown> }
  | { kind: "limited"; body: Record<string, unknown>; retryAfterSeconds?: number };

/** Reads an optional JSON body: empty is {}, anything unparsable is null. */
async function optionalJson(request: Request): Promise<unknown> {
  const text = await request.text().catch(() => null);
  if (text === null) return null;
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export const asksAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .post("/upload-token", requireScopes("interactions:create"), async (c) => {
    if (!blobStore()) return c.json(UPLOADS_UNAVAILABLE, 503);
    const body = await optionalJson(c.req.raw);
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      return c.json({ error: "Send an empty JSON object" }, 400);
    }
    const token = c.get("apiToken");
    const issued = issueUploadToken({ userId: token.userId, tokenId: token.id });
    if (!issued.ok) {
      c.header("Retry-After", String(issued.retryAfterSeconds));
      return c.json(
        {
          error: `At most ${ASK_QUOTAS.uploadTokensPerHour} upload tokens an hour. Reuse the one you have.`,
          code: "quota_exceeded",
          limit: "tokens",
          retryAfterSeconds: issued.retryAfterSeconds,
        },
        429,
      );
    }
    // Always name the issuing server, so a shell with another HARK_API_URL
    // can't send this token elsewhere.
    const apiUrl = `HARK_API_URL=${canonicalOrigin()} `;
    return c.json<UploadTokenResponse>(
      {
        uploadToken: issued.token,
        expiresAt: issued.grant.expiresAt.toISOString(),
        maxFiles: issued.grant.maxFiles,
        maxBytes: issued.grant.maxBytes,
        maxFileBytes: ASK_LIMITS.fileBytes,
        command: `${apiUrl}HARK_UPLOAD_TOKEN=${issued.token} sidetone ask upload`,
      },
      201,
    );
  })
  .post("/", requireScopes("interactions:create", "notifications:send"), async (c) => {
    const token = c.get("apiToken");
    const parsed = askCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid ask", issues: parsed.error.issues }, 400);
    const input = parsed.data;
    const idempotencyKey = idempotencyKeyFrom(c.req.header("Idempotency-Key"));
    if (idempotencyKey === null) {
      return c.json({ error: "Idempotency-Key must contain between 1 and 200 characters" }, 400);
    }
    // Context is display-only and best effort (sidetone may see a new session
    // title or miss a git call on a retry), so it is not part of the hash.
    const { context: _context, ...hashed } = input;
    const requestHash = digest(hashed);
    const replay = (existing: InteractionRow) => {
      if (existing.requestHash !== requestHash || existing.format !== "ask") {
        return c.json({ error: "Idempotency-Key was already used with a different payload" }, 409);
      }
      const current = expire(existing);
      return c.json<AskCreateResponse>({
        ask: toAskDto(current),
        accepted: current.acceptedCount,
        idempotent: true,
        wake: wakeFor(current.id),
      });
    };
    const existingWithKey = () =>
      idempotencyKey
        ? db
            .select()
            .from(interaction)
            .where(
              and(
                eq(interaction.requesterTokenId, token.id),
                eq(interaction.idempotencyKey, idempotencyKey),
              ),
            )
            .get()
        : undefined;
    const existing = existingWithKey();
    if (existing) return replay(existing);

    const [owner] = await db
      .select()
      .from(userTable)
      .where(eq(userTable.id, token.userId))
      .limit(1);
    if (!owner) return c.json({ error: "Account not found" }, 404);
    const billing = getBilling();
    const devices = await db
      .select()
      .from(device)
      .where(
        and(eq(device.userId, token.userId), eq(device.active, true), eq(device.platform, "ios")),
      )
      .orderBy(desc(device.lastSeenAt));

    // A replaced ask that is pending but past its expiry expires first.
    if (input.replaces) {
      const earlier = ownedAsk(token.id, input.replaces);
      if (!earlier) return c.json(ASK_NOT_FOUND, 404);
    }

    const now = new Date();
    const id = newId("int");
    const kind = resolveAskKind(input);
    const priority = input.priority ?? ASK_DEFAULT_PRIORITY;
    const choices =
      kind === "choice"
        ? (input.options ?? []).map((option) => option.label)
        : kind === "yes_no"
          ? ["yes", "no"]
          : kind === "approval"
            ? ["approve", "deny"]
            : ["reply"];
    const refs = input.attachments ?? [];
    const firstUploadRepo =
      input.project === undefined && input.context?.repo === undefined && refs[0]
        ? db
            .select({ context: askUpload.context })
            .from(askUpload)
            .where(and(eq(askUpload.id, refs[0].uploadId), eq(askUpload.userId, token.userId)))
            .get()?.context?.repo
        : undefined;
    const desiredProject = deriveAskProjectName(
      input.project,
      input.context?.repo ?? firstUploadRepo,
    );
    const resolvedProject = desiredProject
      ? await resolveProjectForDelivery(token.userId, desiredProject)
      : { projectId: null };

    let outcome: CreateOutcome;
    try {
      outcome = db.transaction((tx): CreateOutcome => {
        // 5. Attachments: this user's uploads, ready.
        const uploads = refs.length
          ? tx
              .select()
              .from(askUpload)
              .where(
                and(
                  eq(askUpload.userId, token.userId),
                  inArray(
                    askUpload.id,
                    refs.map((ref) => ref.uploadId),
                  ),
                ),
              )
              .all()
          : [];
        const byId = new Map(uploads.map((upload) => [upload.id, upload]));
        for (const ref of refs) {
          const upload = byId.get(ref.uploadId);
          if (!upload) {
            return {
              kind: "error",
              status: 400,
              body: {
                error: `Upload ${ref.uploadId} isn't yours or doesn't exist. Upload it again with sidetone.`,
                code: "upload_not_found",
              },
            };
          }
          if (upload.status === "pending") {
            return {
              kind: "error",
              status: 409,
              body: {
                error: `Upload ${ref.uploadId} hasn't finished. Run the sidetone command again.`,
                code: "upload_not_ready",
              },
            };
          }
          if (
            upload.status !== "ready" ||
            upload.createdAt.getTime() < now.getTime() - ASK_RETENTION.attachMaxAgeMs
          ) {
            return {
              kind: "error",
              status: 410,
              body: {
                error: `Upload ${ref.uploadId} was deleted. Upload it again.`,
                code: "upload_expired",
              },
            };
          }
        }

        // 6. The ask this one replaces.
        const earlier = input.replaces
          ? tx
              .select()
              .from(interaction)
              .where(
                and(
                  eq(interaction.id, input.replaces),
                  eq(interaction.requesterTokenId, token.id),
                  eq(interaction.format, "ask"),
                ),
              )
              .get()
          : undefined;
        if (input.replaces && !earlier) return { kind: "error", status: 404, body: ASK_NOT_FOUND };
        if (earlier && ANSWERED_STATUSES.has(earlier.status)) {
          return {
            kind: "error",
            status: 409,
            body: {
              error:
                "This ask was already answered. Read the answer with asks_get; ask a new question without replaces if you need more.",
              code: "ask_answered",
            },
          };
        }

        // 7. Context: explicit fields, then the first attachment's upload context.
        const firstUpload = refs[0] ? byId.get(refs[0].uploadId) : undefined;
        const context: AskContext = {};
        for (const field of CONTEXT_FIELDS) {
          const value = input.context?.[field] ?? firstUpload?.context?.[field];
          if (value !== undefined) context[field] = value;
        }
        const hasContext = Object.keys(context).length > 0;

        // 8. Rate limits, then the rows.
        const limited = agentRateLimited(tx, token, billing);
        if (limited) return { kind: "limited", body: limited };
        // Asks no phone received don't count against the monthly allowance, so
        // they get their own small daily cap (security review M2).
        const undelivered = undeliveredAsks(tx, token.userId, now);
        if (undelivered.count >= ASK_QUOTAS.undeliveredAsksPerDay) {
          return {
            kind: "limited",
            retryAfterSeconds: undelivered.retryAfterSeconds,
            body: {
              error: `None of this account's last ${ASK_QUOTAS.undeliveredAsksPerDay} asks reached an iPhone, so new asks are paused for now. Ask the user to open Sidetone on their iPhone, sign in and allow notifications; meanwhile ask in the chat.`,
              code: "no_device_reached",
              retryAfterSeconds: undelivered.retryAfterSeconds,
            },
          };
        }
        const attachments = refs.map((ref, position) => ({
          id: newId("att"),
          interactionId: id,
          uploadId: ref.uploadId,
          position,
          name: byId.get(ref.uploadId)?.name ?? "file",
          caption: ref.caption ?? null,
        }));
        const actionDigest = digest({
          interactionId: id,
          format: "ask.v1",
          title: input.title,
          prompt: input.prompt,
          kind,
          choices,
          body: input.body ?? null,
          options: input.options ?? [],
          multiple: input.multiple === true,
          primaryLabel: input.primaryLabel ?? null,
          secondaryLabel: input.secondaryLabel ?? null,
          attachments: attachments.map((attachment) => ({
            id: attachment.id,
            name: attachment.name,
            caption: attachment.caption,
          })),
          links: input.links ?? [],
          priority,
        });
        const row = tx
          .insert(interaction)
          .values({
            id,
            userId: token.userId,
            requesterTokenId: token.id,
            title: input.title,
            prompt: input.prompt,
            imageUrl: input.imageUrl ?? null,
            kind,
            presentation: "notification",
            status: "pending",
            choices,
            actionDigest,
            primaryLabel: input.primaryLabel ?? null,
            secondaryLabel: input.secondaryLabel ?? null,
            idempotencyKey: idempotencyKey ?? null,
            requestHash: idempotencyKey ? requestHash : null,
            expiresAt: new Date(
              now.getTime() + (input.expiresInSeconds ?? ASK_LIMITS.expiresInSecondsDefault) * 1000,
            ),
            createdAt: now,
            format: "ask",
            priority,
            body: input.body ?? null,
            options: kind === "choice" ? (input.options ?? null) : null,
            multiple: input.multiple === true,
            links: input.links ?? null,
            context: hasContext ? context : null,
            sessionId: context.sessionId ?? null,
            projectId: resolvedProject.projectId,
            replacesId: input.replaces ?? null,
          })
          .returning()
          .get();
        if (attachments.length > 0) tx.insert(askAttachment).values(attachments).run();
        let closed: InteractionRow | null = null;
        if (earlier) {
          // Read and written inside this immediate transaction, so no answer
          // can land in between; the conditions are re-checked anyway.
          if (earlier.status === "pending" && earlier.expiresAt > now) {
            closed =
              tx
                .update(interaction)
                .set({
                  status: "canceled",
                  cancelReason: "replaced",
                  canceledAt: now,
                  closedAt: closeTime(),
                  replacedById: id,
                })
                .where(
                  and(
                    eq(interaction.id, earlier.id),
                    eq(interaction.status, "pending"),
                    gt(interaction.expiresAt, now),
                    isNull(interaction.replacedById),
                  ),
                )
                .returning()
                .get() ?? null;
            if (!closed) throw new ReplaceRaceError();
          } else {
            tx.update(interaction)
              .set({ replacedById: id })
              .where(and(eq(interaction.id, earlier.id), isNull(interaction.replacedById)))
              .run();
          }
        }
        return { kind: "created", row, closed };
      });
    } catch (error) {
      if (error instanceof ReplaceRaceError) {
        return c.json(
          {
            error: "The ask you're replacing just changed. Read it with asks_get and try again.",
            code: "ask_changed",
          },
          409,
        );
      }
      // Two requests with one Idempotency-Key: the loser replays the winner.
      const raced = existingWithKey();
      if (raced) return replay(raced);
      throw error;
    }
    if (outcome.kind === "error") return c.json(outcome.body, outcome.status);
    if (outcome.kind === "limited") {
      c.header("Retry-After", String(outcome.retryAfterSeconds ?? 60));
      return c.json(outcome.body, 429);
    }
    let row = outcome.row;
    if (outcome.closed) afterInteractionClosed(outcome.closed);
    const metadata = { format: "ask", kind, priority, attachments: refs.length };

    if (devices.length === 0) {
      track({
        name: "interaction_created",
        userId: token.userId,
        plan: billing.plan,
        outcome: "no_devices",
        metadata,
      });
      return c.json<AskCreateResponse>(
        {
          ask: toAskDto(row),
          accepted: 0,
          delivery: "No active iOS devices are registered for this account.",
          wake: wakeFor(row.id),
        },
        201,
      );
    }

    const messages = buildAskPushMessages({
      to: devices.map((registered) => registered.expoPushToken),
      interactionId: row.id,
      kind,
      title: row.title,
      prompt: row.prompt,
      imageUrl: row.imageUrl,
      actionDigest: row.actionDigest,
      priority,
      primaryLabel: row.primaryLabel,
      secondaryLabel: row.secondaryLabel,
      sessionId: row.sessionId,
      repo: row.context?.repo ?? null,
      branch: row.context?.branch ?? null,
      hasDetails: Boolean(row.body) || refs.length > 0 || (row.links?.length ?? 0) > 0,
    });
    const result = await sendPushMessages(messages);
    if (result.staleTokens.length > 0) {
      await db
        .update(device)
        .set({ active: false })
        .where(inArray(device.expoPushToken, result.staleTokens));
      track({
        name: "device_deactivated_stale",
        userId: token.userId,
        plan: billing.plan,
        outcome: "interaction",
        value: result.staleTokens.length,
      });
    }
    row =
      db
        .update(interaction)
        .set({ acceptedCount: result.accepted })
        .where(eq(interaction.id, row.id))
        .returning()
        .get() ?? row;
    track({
      name: "interaction_created",
      userId: token.userId,
      plan: billing.plan,
      outcome: result.accepted > 0 ? "accepted" : failureBucket(result.errors[0]),
      value: result.accepted,
      metadata,
    });
    if (result.accepted > 0) {
      track({
        name: "notification_sent",
        userId: token.userId,
        plan: billing.plan,
        outcome: "interaction",
        value: result.accepted,
      });
    }
    return c.json<AskCreateResponse>(
      {
        ask: toAskDto(row),
        accepted: result.accepted,
        // Provider errors can embed push tokens, so the reason is deliberately coarse.
        ...(result.accepted === 0 ? { delivery: "No notifications were accepted by Expo." } : {}),
        wake: wakeFor(row.id),
      },
      201,
    );
  })
  .get("/", requireScopes("interactions:read"), (c) => {
    const filter = c.req.query("status") ?? "all";
    if (filter !== "open" && filter !== "closed" && filter !== "all") {
      return c.json({ error: "status must be open, closed or all" }, 400);
    }
    const tokenId = c.get("apiToken").id;
    const mine = and(eq(interaction.requesterTokenId, tokenId), eq(interaction.format, "ask"));
    // Expire first, so an ask past its expiry is listed as closed.
    const open = db
      .select()
      .from(interaction)
      .where(and(mine, eq(interaction.status, "pending")))
      .orderBy(desc(interaction.createdAt))
      .limit(ASK_LIST_LIMIT)
      .all()
      .map(expire)
      .filter((row) => row.status === "pending");
    const closed =
      filter === "open"
        ? []
        : db
            .select()
            .from(interaction)
            .where(
              and(
                mine,
                isNotNull(interaction.closedAt),
                gte(interaction.closedAt, new Date(Date.now() - CLOSED_LIST_WINDOW_MS)),
              ),
            )
            .orderBy(desc(interaction.closedAt), desc(interaction.id))
            .limit(ASK_LIST_LIMIT)
            .all();
    const rows = [...(filter === "closed" ? [] : open), ...closed].slice(0, ASK_LIST_LIMIT);
    const names = projectNamesById(rows.map((row) => row.projectId));
    return c.json<{ asks: AskDto[] }>({ asks: rows.map((row) => toAskDto(row, names)) });
  })
  .get("/:id", requireScopes("interactions:read"), (c) => {
    const row = ownedAsk(c.get("apiToken").id, c.req.param("id"));
    if (!row) return c.json(ASK_NOT_FOUND, 404);
    return c.json<{ ask: AskDto }>({ ask: toAskDto(row) });
  })
  .get("/:id/wait", requireScopes("interactions:read"), async (c) => {
    const requested = Number.parseFloat(c.req.query("timeout") ?? "20");
    const timeoutMs = Math.min(Math.max(Number.isFinite(requested) ? requested : 20, 0), 25) * 1000;
    const deadline = Date.now() + timeoutMs;
    const signal = c.req.raw.signal;
    const tokenId = c.get("apiToken").id;
    const id = c.req.param("id");
    const release = acquireWaitSlot(tokenId);
    if (!release) {
      c.header("Retry-After", "1");
      return c.json({ error: "Too many concurrent waits for this token" }, 429);
    }
    let wake: (() => void) | null = null;
    const unsubscribe = onAskClosed((event) => {
      if (event.row.id === id) wake?.();
    });
    try {
      while (true) {
        if (signal.aborted) return new Response(null, { status: 499 });
        const row = ownedAsk(tokenId, id);
        if (!row) return c.json(ASK_NOT_FOUND, 404);
        if (row.status !== "pending" || Date.now() >= deadline) {
          return c.json<{ ask: AskDto; timedOut: boolean }>({
            ask: toAskDto(row),
            timedOut: row.status === "pending",
          });
        }
        const delay = Math.min(250, deadline - Date.now());
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timeout);
            signal.removeEventListener("abort", done);
            wake = null;
            resolve();
          };
          const timeout = setTimeout(done, delay);
          wake = done;
          signal.addEventListener("abort", done, { once: true });
        });
      }
    } finally {
      unsubscribe();
      release();
    }
  })
  .post("/:id/withdraw", requireScopes("interactions:create"), async (c) => {
    const parsed = askWithdrawSchema.safeParse(await optionalJson(c.req.raw));
    if (!parsed.success) {
      return c.json({ error: "Invalid withdrawal", issues: parsed.error.issues }, 400);
    }
    const tokenId = c.get("apiToken").id;
    const id = c.req.param("id");
    const now = new Date();
    const withdrawn = db
      .update(interaction)
      .set({
        status: "canceled",
        cancelReason: "withdrawn",
        withdrawReason: parsed.data.reason ?? null,
        canceledAt: now,
        closedAt: closeTime(),
      })
      .where(
        and(
          eq(interaction.id, id),
          eq(interaction.requesterTokenId, tokenId),
          eq(interaction.format, "ask"),
          eq(interaction.status, "pending"),
          gt(interaction.expiresAt, now),
        ),
      )
      .returning()
      .get();
    if (withdrawn) {
      afterInteractionClosed(withdrawn);
      return c.json<AskWithdrawResponse>({ ask: toAskDto(withdrawn), changed: true });
    }
    const current = ownedAsk(tokenId, id);
    if (!current) return c.json(ASK_NOT_FOUND, 404);
    return c.json<AskWithdrawResponse>({ ask: toAskDto(current), changed: false });
  });

// ---------------------------------------------------------------------------
// Uploads: an upload token (or an API token with interactions:create)
// ---------------------------------------------------------------------------

type UploadEnv = AgentEnv & { Variables: { upload: UploadOwner } };

/**
 * `Bearer hark_upl_…` (an upload grant), else a normal agent token with
 * interactions:create. An upload token works nowhere else: every other
 * route hashes it as an API token and finds nothing.
 */
const requireUploadCredential = createMiddleware<UploadEnv>(async (c, next) => {
  const match = c.req.header("authorization")?.match(/^Bearer (\S+)$/);
  const presented = match?.[1];
  if (presented && UPLOAD_TOKEN_PATTERN.test(presented)) {
    const owner = resolveUploadToken(presented);
    if (!owner) return c.json({ error: "Unauthorized" }, 401);
    c.set("upload", owner);
    await next();
    return;
  }
  return requireApiToken(c as unknown as Context<AgentEnv>, async () => {
    const token = c.get("apiToken");
    if (!token.scopes.includes("interactions:create")) {
      c.res = c.json({ error: "Insufficient scope", required: ["interactions:create"] }, 403);
      return;
    }
    c.set("upload", { userId: token.userId, tokenId: token.id, grantId: null });
    await next();
  });
});

export const uploadsAgentRoute = new Hono<UploadEnv>()
  .use("*", requireUploadCredential)
  .post("/", async (c) => {
    if (!blobStore()) return c.json(UPLOADS_UNAVAILABLE, 503);
    const raw = (await c.req.json().catch(() => null)) as { size?: unknown } | null;
    if (typeof raw?.size === "number" && raw.size > ASK_LIMITS.fileBytes) {
      return c.json(
        {
          error: "Files can be at most 50 MB.",
          code: "file_too_large",
          limit: ASK_LIMITS.fileBytes,
        },
        413,
      );
    }
    const parsed = uploadCreateSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "Invalid upload", issues: parsed.error.issues }, 400);
    }
    const outcome = createUpload(c.get("upload"), parsed.data, newId("upl"));
    if (outcome.kind === "quota") {
      if (outcome.retryAfterSeconds) c.header("Retry-After", String(outcome.retryAfterSeconds));
      return c.json(
        {
          error:
            outcome.limit === "storage"
              ? "This account's attachment storage is full. Older attachments are deleted 30 days after their asks close."
              : "This account uploaded its daily allowance of files. Try again later.",
          code: "quota_exceeded",
          limit: outcome.limit,
          ...(outcome.retryAfterSeconds ? { retryAfterSeconds: outcome.retryAfterSeconds } : {}),
        },
        429,
      );
    }
    if (outcome.kind === "token_limit") {
      return c.json(
        {
          error: `This upload token is used up (${ASK_QUOTAS.tokenFiles} files or 500 MB). Get a new one with asks_upload_token.`,
          code: "token_limit",
        },
        409,
      );
    }
    return c.json<UploadCreateResponse>(
      {
        upload: toUploadDto(outcome.upload, outcome.kind === "reused"),
        needsContent: outcome.kind === "created",
      },
      201,
    );
  })
  .post("/:id/content", async (c) => {
    // The credential was checked by requireUploadCredential and app.ts checked
    // the declared length; nothing has read the body yet.
    const store = blobStore();
    if (!store) return c.json(UPLOADS_UNAVAILABLE, 503);
    const owner = c.get("upload");
    const row = db
      .select()
      .from(askUpload)
      .where(and(eq(askUpload.id, c.req.param("id")), eq(askUpload.userId, owner.userId)))
      .get();
    const sameCredential =
      row &&
      (owner.grantId
        ? row.grantId === owner.grantId
        : row.grantId === null && row.tokenId === owner.tokenId);
    if (!row || !sameCredential || row.status === "deleted") {
      return c.json({ error: "Upload not found", code: "not_found" }, 404);
    }
    if (row.status === "uploading") return c.json(UPLOAD_IN_PROGRESS, 409);
    if (row.status !== "pending") {
      return c.json(
        { error: "This upload already has its content", code: "upload_not_pending" },
        409,
      );
    }
    const length = c.req.header("content-length");
    const chunked = length === undefined || c.req.header("transfer-encoding") !== undefined;
    if (chunked && !env.ATTACHMENTS_ALLOW_CHUNKED) {
      return c.json({ error: "Content-Length is required", code: "length_required" }, 411);
    }
    const incoming = nodeIncoming(c);
    if ((!incoming && !c.req.raw.body) || (!chunked && Number(length) !== row.size)) {
      return c.json(
        { error: `Content-Length must be the declared size, ${row.size}`, code: "size_mismatch" },
        400,
      );
    }
    const slot = acquireUploadSlot(owner.userId, requestKey(c));
    if (!slot.ok) {
      c.header("Retry-After", "5");
      return c.json(
        { error: "Too many uploads at once. Try again shortly.", code: "uploads_busy" },
        slot.scope === "server" ? 503 : 429,
      );
    }
    // One request owns the upload from here; only it may store or delete the object.
    if (!claimUpload(row.id)) {
      slot.release();
      return c.json(UPLOAD_IN_PROGRESS, 409);
    }
    // Streaming under its own pace rules from here, not the 5-minute deadline.
    liftBodyDeadline(c);
    const pace = new UploadPaceMonitor();
    const verified = new VerifyingStream(
      { size: row.size, sha256: row.sha256 },
      UPLOAD_SNIFF_BYTES,
    );
    const source = incoming ?? Readable.fromWeb(c.req.raw.body as unknown as NodeReadableStream);
    try {
      // Streams the request straight to storage through the pace and size
      // checks; nothing is buffered, and a body longer than declared fails at
      // its first extra byte (also when it arrives chunked). Errors travel
      // downstream only: a client abort or a pace failure ends everything
      // (the pace failure also cuts the client off), while a storage failure
      // just stops reading, so the client can still be told to retry.
      source.once("error", (error) => pace.destroy(error));
      pace.once("error", (error) => {
        verified.destroy(error);
        if (error instanceof UploadPaceError) source.destroy();
      });
      verified.once("error", () => {
        source.unpipe(pace);
        pace.unpipe(verified);
        source.pause();
      });
      source.pipe(pace).pipe(verified);
      await store.put(row.blobKey, verified, {
        size: row.size,
        sha256: row.sha256,
        verified: true,
      });
    } catch (error) {
      await store.delete(row.blobKey).catch(() => undefined);
      releaseUploadClaim(row.id, verified.bytes);
      // Whatever is still arriving is discarded with the connection, never drained.
      c.header("Connection", "close");
      if (error instanceof BlobMismatchError) {
        return c.json(
          {
            error:
              error.reason === "size_mismatch"
                ? `The content wasn't ${row.size} bytes`
                : "The content doesn't match the declared SHA-256",
            code: error.reason,
          },
          400,
        );
      }
      if (error instanceof UploadPaceError) {
        reportLimit(`Uploads: cut a sender that stopped or slowed (${error.reason})`);
        return c.json({ error: error.message, code: "upload_too_slow", reason: error.reason }, 408);
      }
      // The client went away: nobody is left to answer (logged as 499).
      if (incoming ? incoming.destroyed : c.req.raw.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      // Storage failed (S3 reset or throttled, disk full): the client is still
      // there and can send the file again (spec review P2-5).
      console.error("Ask upload: storage failed", error);
      c.header("Retry-After", String(STORAGE_RETRY_AFTER_SECONDS));
      return c.json(
        {
          error: "Storing the file failed on Sidetone's side. Upload it again in a few seconds.",
          code: "storage_unavailable",
        },
        503,
      );
    } finally {
      slot.release();
    }
    const ready = markUploadReady(
      row.id,
      classifyUpload({
        head: verified.head,
        size: row.size,
        name: row.name,
        declaredType: row.declaredType,
      }),
    );
    if (!ready) {
      // The stuck-upload sweep took it while the bytes were arriving.
      await store.delete(row.blobKey).catch(() => undefined);
      return c.json({ error: "Upload expired. Upload it again.", code: "upload_expired" }, 410);
    }
    return c.json({ upload: toUploadDto(ready, false) });
  });

// ---------------------------------------------------------------------------
// Attachment bytes for the owner's signed-in devices
// ---------------------------------------------------------------------------

let lastDeniedReport = 0;
let deniedSinceReport = 0;

/** At most one log line a minute for objects S3 refused to read. */
function reportDeniedRead(): void {
  deniedSinceReport += 1;
  const now = Date.now();
  if (now - lastDeniedReport < 60_000) return;
  console.error(
    `Ask attachments: storage refused to read ${deniedSinceReport} object(s) the database lists; served as 404. If every attachment does this, check ATTACHMENTS_* and the bucket policy.`,
  );
  lastDeniedReport = now;
  deniedSinceReport = 0;
}

/** Policy for attachment responses; app.ts keeps secureHeaders from replacing it. */
export const ATTACHMENT_CSP = "default-src 'none'; sandbox";

type ByteRange = { start: number; end: number };

/** A single `bytes=a-b`, `bytes=a-` or `bytes=-n` range; "invalid" for anything else. */
export function parseByteRange(
  header: string | undefined,
  size: number,
): ByteRange | null | "invalid" {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "") || size === 0) return "invalid";
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix === 0) return "invalid";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) {
    return "invalid";
  }
  return { start, end };
}

export const asksSessionRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", (c) => {
    const statusParam = c.req.query("status") ?? "pending";
    if (statusParam !== "pending" && statusParam !== "closed" && statusParam !== "all") {
      return c.json({ error: "status must be pending, closed or all" }, 400);
    }
    const projectFilter = c.req.query("project");
    const rawLimit = c.req.query("limit");
    const defaultLimit = statusParam === "pending" ? 100 : ASK_LIST_LIMIT;
    let limit = defaultLimit;
    if (rawLimit !== undefined) {
      const parsedLimit = Number.parseInt(rawLimit, 10);
      if (!/^\d+$/.test(rawLimit) || parsedLimit < 1 || parsedLimit > 100) {
        return c.json({ error: "limit must be an integer between 1 and 100" }, 400);
      }
      limit = parsedLimit;
    }

    const userId = c.get("user").id;
    const now = new Date();
    const baseWhere = and(eq(interaction.userId, userId), eq(interaction.format, "ask"));
    const priorityOrder = sql`case when ${interaction.priority} = 'later' then 2 when ${interaction.priority} = 'soon' then 1 else 0 end`;

    // Lazily expire overdue pending asks so open counts and status lists stay consistent.
    const openCandidates = db
      .select({
        row: interaction,
        tokenName: apiToken.name,
        projectName: project.name,
      })
      .from(interaction)
      .leftJoin(apiToken, eq(interaction.requesterTokenId, apiToken.id))
      .leftJoin(project, eq(interaction.projectId, project.id))
      .where(and(baseWhere, eq(interaction.status, "pending")))
      .orderBy(priorityOrder, desc(interaction.createdAt))
      .limit(200)
      .all()
      .map((entry) => ({ ...entry, row: expire(entry.row) }));

    const openRows = openCandidates.filter((entry) => entry.row.status === "pending");

    // Per-project open counts across all pending asks (independent of ?project filter).
    const projectCounts = new Map<string, AskProjectSummaryDto>();
    for (const entry of openRows) {
      const pid = entry.row.projectId ?? null;
      const key = pid ?? "__unfiled__";
      const existing = projectCounts.get(key);
      if (existing) {
        existing.openCount += 1;
      } else {
        projectCounts.set(key, {
          projectId: pid,
          name: pid
            ? (entry.projectName ?? INBOX_UNFILED_PROJECT_NAME)
            : INBOX_UNFILED_PROJECT_NAME,
          openCount: 1,
        });
      }
    }
    const projects = [...projectCounts.values()].sort((a, b) => {
      if (a.projectId === null) return 1;
      if (b.projectId === null) return -1;
      return b.openCount - a.openCount || a.name.localeCompare(b.name);
    });

    const toSessionAsk = (entry: {
      row: InteractionRow;
      tokenName: string | null;
      projectName: string | null;
    }): InboxInteractionDto => ({
      ...toInteractionDto(entry.row),
      sourceName: entry.tokenName ?? entry.row.title,
      sourceImageUrl: entry.row.imageUrl,
      projectId: entry.row.projectId ?? null,
      projectName: entry.row.projectId ? (entry.projectName ?? null) : null,
    });

    const filteredOpen =
      statusParam === "closed"
        ? []
        : openRows.filter((entry) =>
            matchesProjectFilter(projectFilter, entry.row.projectId ?? null, entry.projectName),
          );

    const closedRows =
      statusParam === "pending"
        ? []
        : db
            .select({
              row: interaction,
              tokenName: apiToken.name,
              projectName: project.name,
            })
            .from(interaction)
            .leftJoin(apiToken, eq(interaction.requesterTokenId, apiToken.id))
            .leftJoin(project, eq(interaction.projectId, project.id))
            .where(
              and(
                baseWhere,
                or(ne(interaction.status, "pending"), lte(interaction.expiresAt, now)),
              ),
            )
            .orderBy(
              desc(
                sql`coalesce(${interaction.closedAt}, ${interaction.expiresAt}, ${interaction.createdAt})`,
              ),
              desc(interaction.id),
            )
            .limit(200)
            .all()
            .map((entry) => ({ ...entry, row: expire(entry.row) }))
            .filter((entry) =>
              matchesProjectFilter(projectFilter, entry.row.projectId ?? null, entry.projectName),
            );

    const combined = [...filteredOpen, ...closedRows].slice(0, limit).map(toSessionAsk);
    return c.json<AskSessionListDto>({ asks: combined, projects });
  })
  .get("/:id", async (c) => {
    const found = await inboxInteraction(c.get("user").id, c.req.param("id"));
    if (!found?.ask) return c.json(ASK_NOT_FOUND, 404);
    return c.json<{ ask: InboxInteractionDto }>({ ask: found });
  })
  .get("/:id/attachments/:attachmentId", async (c) => {
    const user = c.get("user");
    const found = db
      .select({ attachment: askAttachment, upload: askUpload })
      .from(askAttachment)
      .innerJoin(askUpload, eq(askUpload.id, askAttachment.uploadId))
      .innerJoin(interaction, eq(interaction.id, askAttachment.interactionId))
      .where(
        and(
          eq(askAttachment.id, c.req.param("attachmentId")),
          eq(askAttachment.interactionId, c.req.param("id")),
          eq(interaction.userId, user.id),
          eq(askUpload.userId, user.id),
        ),
      )
      .get();
    if (!found || found.upload.status === "pending") {
      return c.json({ error: "Attachment not found", code: "not_found" }, 404);
    }
    if (found.upload.status !== "ready") {
      return c.json({ error: "Attachment expired", code: "attachment_expired" }, 410);
    }
    const store = blobStore();
    if (!store) return c.json(UPLOADS_UNAVAILABLE, 503);
    const { upload, attachment } = found;
    const kind = (upload.kind ?? "file") as Parameters<typeof contentDisposition>[0];
    const etag = `"${upload.sha256}"`;
    const headers = new Headers({
      "Content-Type": upload.contentType ?? "application/octet-stream",
      "Content-Disposition": contentDisposition(kind, attachment.name),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": ATTACHMENT_CSP,
      "Cross-Origin-Resource-Policy": "same-origin",
      // The bytes behind an attachment never change.
      "Cache-Control": "private, max-age=86400",
      ETag: etag,
      "Accept-Ranges": "bytes",
    });
    const ifNoneMatch = c.req.header("if-none-match");
    if (ifNoneMatch?.split(",").some((value) => value.trim() === etag || value.trim() === "*")) {
      return new Response(null, { status: 304, headers });
    }
    const range = parseByteRange(c.req.header("range"), upload.size);
    if (range === "invalid") {
      headers.set("Content-Range", `bytes */${upload.size}`);
      headers.set("Content-Type", "application/json");
      headers.delete("Content-Disposition");
      return new Response(JSON.stringify({ error: "Range not satisfiable" }), {
        status: 416,
        headers,
      });
    }
    // Daily egress budget (security review H1), checked before any byte.
    const allowance = egressAllowance(user.id);
    if (!allowance.ok) {
      c.header("Retry-After", String(allowance.retryAfterSeconds));
      return c.json(
        {
          error: "This account downloaded its daily allowance of attachments. Try again later.",
          code: "quota_exceeded",
          limit: "egress",
          retryAfterSeconds: allowance.retryAfterSeconds,
        },
        429,
      );
    }
    if (range) {
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${upload.size}`);
      headers.set("Content-Length", String(range.end - range.start + 1));
    } else {
      headers.set("Content-Length", String(upload.size));
    }
    // HEAD is answered from the row: no storage read, no slot (security review N6).
    if (c.req.method === "HEAD") {
      return new Response(null, { status: range ? 206 : 200, headers });
    }
    const busy = () => {
      c.header("Retry-After", String(DOWNLOAD_LIMITS.retryAfterSeconds));
      return c.json(
        { error: "Too many downloads at once. Try again shortly.", code: "downloads_busy" },
        503,
      );
    };
    // One of the account's (and the server's) download slots, held until the
    // response body ends, fails or is abandoned. A fairer newcomer may take it
    // (security review N1): then the download is cut, or refused if it hasn't
    // started yet.
    const outgoing = nodeOutgoing(c);
    let evicted = false;
    let cut: (() => void) | undefined;
    const slot = acquireDownloadSlot(user.id, requestKey(c), () => {
      evicted = true;
      cut?.();
    });
    if (!slot.ok) {
      if (slot.scope === "server") return busy();
      c.header("Retry-After", String(DOWNLOAD_LIMITS.retryAfterSeconds));
      return c.json(
        { error: "Too many downloads at once. Try again shortly.", code: "downloads_busy" },
        429,
      );
    }
    let blob: Awaited<ReturnType<typeof store.get>>;
    try {
      blob = await store.get(upload.blobKey, range ?? undefined);
    } catch (error) {
      slot.release();
      if (!(error instanceof BlobAccessDeniedError)) throw error;
      // The database lists the object, S3 won't show it: without ListBucket a
      // missing key reads as 403, so it is treated as gone. Logged, because a
      // wrong key or endpoint policy looks the same (code review P2-6).
      reportDeniedRead();
      blob = null;
    }
    if (!blob) {
      slot.release();
      return c.json({ error: "Attachment not found", code: "not_found" }, 404);
    }
    if (evicted) {
      blob.body.destroy();
      return busy();
    }
    // Cut a reader that takes nothing for 30 s or trickles (DOWNLOAD_PACE), and
    // count what was actually sent toward the account's egress budget.
    const meter = new UploadPaceMonitor(DOWNLOAD_PACE, (bytes) => recordEgress(user.id, bytes));
    meter.once("close", () => slot.release());
    // A reader that stopped reading leaves the adapter waiting for "drain", so
    // it would never see the stream fail: close the connection directly.
    cut = () => {
      meter.destroy();
      outgoing?.destroy();
    };
    meter.once("error", (error) => {
      if (!(error instanceof UploadPaceError)) return;
      reportLimit(`Downloads: cut a reader that stopped or slowed (${error.reason})`);
      outgoing?.destroy();
    });
    pipeline(blob.body, meter, () => undefined);
    return new Response(Readable.toWeb(meter) as unknown as ReadableStream, {
      status: range ? 206 : 200,
      headers,
    });
  });
