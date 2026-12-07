import {
  ALARM_LIST_FILTERS,
  type AlarmListFilter,
  alarmCreateSchema,
  alarmResponseCredentialSchema,
  alarmSnoozeSchema,
  alarmUpdateSchema,
} from "@hark/contracts";
import { type Context, Hono } from "hono";
import {
  type AlarmOutcome,
  alarmByResponseToken,
  cancelAlarm,
  createAlarm,
  dismissAlarm,
  getAlarm,
  listAlarms,
  snoozeAlarm,
  updateAlarm,
} from "../lib/alarms";
import {
  type AgentEnv,
  type AuthedEnv,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";
import { readJson } from "./teams";

function parseListQuery(
  c: Context,
): { status: AlarmListFilter; limit: number } | { error: string } {
  const rawStatus = c.req.query("status");
  let status: AlarmListFilter = "upcoming";
  if (rawStatus !== undefined && rawStatus !== "") {
    if (!(ALARM_LIST_FILTERS as readonly string[]).includes(rawStatus)) {
      return { error: `status must be one of: ${ALARM_LIST_FILTERS.join(", ")}` };
    }
    status = rawStatus as AlarmListFilter;
  }

  const rawLimit = c.req.query("limit");
  let limit = 50;
  if (rawLimit !== undefined && rawLimit !== "") {
    if (!/^\d+$/.test(rawLimit)) return { error: "limit must be an integer from 1 to 100" };
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return { error: "limit must be an integer from 1 to 100" };
    }
  }

  return { status, limit };
}

function sendOutcome<T>(c: Context, outcome: AlarmOutcome<T>) {
  if (!outcome.ok) {
    return c.json(
      { error: outcome.error, ...(outcome.alarm ? { alarm: outcome.alarm } : {}) },
      outcome.status,
    );
  }
  return c.json(outcome.data as object, outcome.status);
}

/**
 * Agent-token routes mounted at `/api/agent/alarms`.
 * Agents can schedule, inspect, edit, and cancel future (`scheduled`/`snoozed`)
 * alarms. Dismissing or snoozing a ringing alarm is strictly human-only.
 */
export const alarmsAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/", requireScopes("inbox:read"), async (c) => {
    const query = parseListQuery(c);
    if ("error" in query) return c.json({ error: query.error }, 400);
    const alarms = await listAlarms(c.get("apiToken").userId, query);
    return c.json({ alarms });
  })
  .post("/", requireScopes("notifications:send"), async (c) => {
    const parsed = alarmCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid alarm", issues: parsed.error.issues }, 400);
    }
    const outcome = await createAlarm(c.get("apiToken").userId, parsed.data);
    return sendOutcome(c, outcome);
  })
  .get("/:id", requireScopes("inbox:read"), async (c) => {
    const found = await getAlarm(c.get("apiToken").userId, c.req.param("id"));
    if (!found) return c.json({ error: "Alarm not found" }, 404);
    return c.json({ alarm: found });
  })
  .patch("/:id", requireScopes("notifications:send"), async (c) => {
    const parsed = alarmUpdateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid alarm update", issues: parsed.error.issues }, 400);
    }
    const outcome = await updateAlarm(c.get("apiToken").userId, c.req.param("id"), parsed.data);
    return sendOutcome(c, outcome);
  })
  .delete("/:id", requireScopes("notifications:send"), async (c) => {
    const outcome = await cancelAlarm(c.get("apiToken").userId, c.req.param("id"), "agent");
    return sendOutcome(c, outcome);
  });

/** Signed-in user routes mounted at `/api/alarms` (full control including dismiss & snooze). */
export const alarmsSessionRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", async (c) => {
    const query = parseListQuery(c);
    if ("error" in query) return c.json({ error: query.error }, 400);
    const alarms = await listAlarms(c.get("user").id, query);
    return c.json({ alarms });
  })
  .post("/", async (c) => {
    const parsed = alarmCreateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid alarm", issues: parsed.error.issues }, 400);
    }
    const outcome = await createAlarm(c.get("user").id, parsed.data);
    return sendOutcome(c, outcome);
  })
  .get("/:id", async (c) => {
    const found = await getAlarm(c.get("user").id, c.req.param("id"));
    if (!found) return c.json({ error: "Alarm not found" }, 404);
    return c.json({ alarm: found });
  })
  .patch("/:id", async (c) => {
    const parsed = alarmUpdateSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid alarm update", issues: parsed.error.issues }, 400);
    }
    const outcome = await updateAlarm(c.get("user").id, c.req.param("id"), parsed.data);
    return sendOutcome(c, outcome);
  })
  .post("/:id/dismiss", async (c) => {
    const outcome = await dismissAlarm(c.get("user").id, c.req.param("id"));
    return sendOutcome(c, outcome);
  })
  .post("/:id/snooze", async (c) => {
    const raw = await readJson(c);
    const parsed = alarmSnoozeSchema.safeParse(raw === null ? {} : raw);
    if (!parsed.success) {
      return c.json({ error: "Invalid snooze request", issues: parsed.error.issues }, 400);
    }
    const outcome = await snoozeAlarm(c.get("user").id, c.req.param("id"), parsed.data.minutes);
    return sendOutcome(c, outcome);
  })
  .delete("/:id", async (c) => {
    const outcome = await cancelAlarm(c.get("user").id, c.req.param("id"), "human");
    return sendOutcome(c, outcome);
  });

/**
 * Unauthenticated lock-screen actions mounted at `/api/alarm-responses`.
 * Guarded by the per-ring SHA-256 `responseToken` checked with `timingSafeEqual`.
 */
export const alarmResponsesRoute = new Hono()
  .post("/:id/dismiss", async (c) => {
    const parsed = alarmResponseCredentialSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid alarm response" }, 400);
    const found = await alarmByResponseToken(c.req.param("id"), parsed.data.responseToken);
    if (!found) return c.json({ error: "Alarm not found" }, 404);
    const outcome = await dismissAlarm(found.userId, found.id);
    if (!outcome.ok) {
      return c.json(
        { error: outcome.error, status: outcome.alarm?.status ?? found.status },
        outcome.status,
      );
    }
    return c.json({ ok: true, status: outcome.data.alarm.status, alarm: outcome.data.alarm });
  })
  .post("/:id/snooze", async (c) => {
    const parsed = alarmResponseCredentialSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "Invalid alarm response" }, 400);
    const found = await alarmByResponseToken(c.req.param("id"), parsed.data.responseToken);
    if (!found) return c.json({ error: "Alarm not found" }, 404);
    const minutes = parsed.data.minutes ?? 5;
    const outcome = await snoozeAlarm(
      found.userId,
      found.id,
      minutes,
      Date.now(),
      found.responseTokenHash ?? undefined,
    );
    if (!outcome.ok) {
      return c.json(
        { error: outcome.error, status: outcome.alarm?.status ?? found.status },
        outcome.status,
      );
    }
    return c.json({ ok: true, status: outcome.data.alarm.status, alarm: outcome.data.alarm });
  });
