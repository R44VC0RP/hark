import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  ALARM_DEFAULT_MAX_RINGS,
  ALARM_MAX_ACTIVE_PER_USER,
  ALARM_REPEAT_MINUTES,
  type AlarmCreateInput,
  type AlarmCreateResult,
  type AlarmDto,
  type AlarmListFilter,
  type AlarmRepeatMinutes,
  type AlarmSnoozeMinutes,
  type AlarmStatus,
  type AlarmUpdateInput,
  type AlarmUrgency,
  alarmStatusSchema,
  alarmUrgencySchema,
  type HarkPageSound,
  harkPageSoundFile,
  harkPageSoundSchema,
} from "@hark/contracts";
import { and, asc, count, desc, eq, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import { db } from "../db";
import { alarm, device, oncallPreference } from "../db/schema";
import { newId } from "./id";
import { reportServerError } from "./ops";
import {
  buildAlarmClearedPushMessages,
  buildAlarmPushMessages,
  type PageTarget,
  sendPushMessages,
} from "./push";

export type AlarmRow = typeof alarm.$inferSelect;

const ACTIVE_STATUSES = ["scheduled", "ringing", "snoozed"] as const;
const EDITABLE_STATUSES = ["scheduled", "snoozed"] as const;
const DISMISSIBLE_STATUSES = ["ringing", "snoozed", "fired"] as const;
const TERMINAL_STATUSES = ["fired", "dismissed", "canceled"] as const;

const PAST_GRACE_MS = 10_000;
const MAX_FUTURE_MS = 365 * 24 * 60 * 60 * 1000;
const TERMINAL_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const WORKER_INTERVAL_MS = 5_000;
const WORKER_BATCH_LIMIT = 50;

export type AlarmOutcome<T> =
  | { ok: true; status: 200 | 201; data: T }
  | { ok: false; status: 400 | 404 | 409; error: string; alarm?: AlarmDto };

function generateAlarmResponseToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashAlarmResponseToken(token: string): string {
  return createHash("sha256")
    .update("hark:alarm-response:v1\0", "utf8")
    .update(token, "utf8")
    .digest("hex");
}

function verifyAlarmResponseToken(storedHash: string | null, candidate: string): boolean {
  if (!storedHash) return false;
  const candidateHash = hashAlarmResponseToken(candidate);
  const a = Buffer.from(storedHash, "utf8");
  const b = Buffer.from(candidateHash, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function resolvePageSound(value: string | null | undefined): HarkPageSound {
  const parsed = harkPageSoundSchema.safeParse(value);
  return parsed.success ? parsed.data : "classic";
}

function parseSoundOrNull(value: string | null | undefined): HarkPageSound | null {
  if (!value) return null;
  const parsed = harkPageSoundSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseRepeatOrNull(value: number | null | undefined): AlarmRepeatMinutes | null {
  if (value == null) return null;
  return (ALARM_REPEAT_MINUTES as readonly number[]).includes(value)
    ? (value as AlarmRepeatMinutes)
    : null;
}

function parseUrgency(value: string): AlarmUrgency {
  const parsed = alarmUrgencySchema.safeParse(value);
  return parsed.success ? parsed.data : "critical";
}

function parseStatus(value: string): AlarmStatus {
  const parsed = alarmStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : "scheduled";
}

function normalizeNullableText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function validateFireAt(
  iso: string,
  nowMs: number,
): { ok: true; fireAt: Date; nextRingAt: Date } | { ok: false; error: string } {
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) {
    return { ok: false, error: "Invalid fireAt timestamp" };
  }
  if (parsedMs < nowMs - PAST_GRACE_MS) {
    return { ok: false, error: "fireAt must not be in the past" };
  }
  if (parsedMs > nowMs + MAX_FUTURE_MS) {
    return { ok: false, error: "fireAt must be within 1 year" };
  }
  const clampedMs = Math.max(parsedMs, nowMs);
  return { ok: true, fireAt: new Date(clampedMs), nextRingAt: new Date(clampedMs) };
}

async function userPreference(userId: string) {
  const [pref] = await db
    .select({
      pageSound: oncallPreference.pageSound,
      criticalVolume: oncallPreference.criticalVolume,
    })
    .from(oncallPreference)
    .where(eq(oncallPreference.userId, userId))
    .limit(1);
  return pref;
}

async function activeDevicesOf(userId: string) {
  return db
    .select({
      token: device.expoPushToken,
      criticalAlerts: device.criticalAlerts,
    })
    .from(device)
    .where(and(eq(device.userId, userId), eq(device.active, true), eq(device.platform, "ios")));
}

async function deactivateStaleTokens(tokens: string[]): Promise<void> {
  if (tokens.length === 0) return;
  await db.update(device).set({ active: false }).where(inArray(device.expoPushToken, tokens));
}

async function clearAlarmOnDevices(userId: string, alarmId: string): Promise<void> {
  try {
    const targets = await activeDevicesOf(userId);
    if (targets.length === 0) return;
    const result = await sendPushMessages(
      buildAlarmClearedPushMessages(
        targets.map((target) => target.token),
        alarmId,
      ),
    );
    await deactivateStaleTokens(result.staleTokens);
  } catch (error) {
    console.error("[alarms] Failed to send alarm.cleared", error);
    reportServerError("Alarm clear push", error);
  }
}

export function toAlarmDto(row: AlarmRow, userPageSound: HarkPageSound): AlarmDto {
  const sound = parseSoundOrNull(row.sound);
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    url: row.url,
    fireAt: row.fireAt.toISOString(),
    nextRingAt: row.nextRingAt ? row.nextRingAt.toISOString() : null,
    sound,
    effectiveSound: sound ?? userPageSound,
    urgency: parseUrgency(row.urgency),
    volume: row.volume,
    repeatEveryMinutes: parseRepeatOrNull(row.repeatEveryMinutes),
    maxRings: row.maxRings,
    ringCount: row.ringCount,
    status: parseStatus(row.status),
    key: row.key,
    source: row.source,
    firedAt: row.firedAt ? row.firedAt.toISOString() : null,
    snoozedUntil: row.snoozedUntil ? row.snoozedUntil.toISOString() : null,
    dismissedAt: row.dismissedAt ? row.dismissedAt.toISOString() : null,
    canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAlarms(
  userId: string,
  options: { status?: AlarmListFilter; limit?: number } = {},
): Promise<AlarmDto[]> {
  const filter = options.status ?? "upcoming";
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)));
  const pref = await userPreference(userId);
  const defaultSound = resolvePageSound(pref?.pageSound);

  let rows: AlarmRow[];
  if (filter === "upcoming") {
    rows = await db
      .select()
      .from(alarm)
      .where(and(eq(alarm.userId, userId), inArray(alarm.status, [...ACTIVE_STATUSES])))
      .orderBy(asc(alarm.nextRingAt), asc(alarm.fireAt))
      .limit(limit);
  } else if (filter === "ringing") {
    rows = await db
      .select()
      .from(alarm)
      .where(and(eq(alarm.userId, userId), eq(alarm.status, "ringing")))
      .orderBy(asc(alarm.nextRingAt), desc(alarm.firedAt))
      .limit(limit);
  } else if (filter === "history") {
    rows = await db
      .select()
      .from(alarm)
      .where(and(eq(alarm.userId, userId), inArray(alarm.status, [...TERMINAL_STATUSES])))
      .orderBy(desc(alarm.updatedAt))
      .limit(limit);
  } else {
    rows = await db
      .select()
      .from(alarm)
      .where(eq(alarm.userId, userId))
      .orderBy(
        sql`case when ${alarm.status} in ('ringing', 'scheduled', 'snoozed') then 0 else 1 end`,
        asc(alarm.nextRingAt),
        desc(alarm.updatedAt),
      )
      .limit(limit);
  }

  return rows.map((row) => toAlarmDto(row, defaultSound));
}

export async function getAlarm(userId: string, alarmId: string): Promise<AlarmDto | null> {
  const [row] = await db
    .select()
    .from(alarm)
    .where(and(eq(alarm.id, alarmId), eq(alarm.userId, userId)))
    .limit(1);
  if (!row) return null;
  const pref = await userPreference(userId);
  return toAlarmDto(row, resolvePageSound(pref?.pageSound));
}

export async function createAlarm(
  userId: string,
  input: AlarmCreateInput,
  nowMs = Date.now(),
): Promise<AlarmOutcome<AlarmCreateResult>> {
  const checkedFireAt = validateFireAt(input.fireAt, nowMs);
  if (!checkedFireAt.ok) {
    return { ok: false, status: 400, error: checkedFireAt.error };
  }

  const [targets, pref] = await Promise.all([activeDevicesOf(userId), userPreference(userId)]);
  const defaultSound = resolvePageSound(pref?.pageSound);
  const deviceCount = targets.length;
  const criticalAlertsAuthorizedCount = targets.filter(
    (target) => target.criticalAlerts === "authorized",
  ).length;
  const now = new Date(nowMs);
  const key = normalizeNullableText(input.key);

  if (key !== null) {
    const [existing] = await db
      .select()
      .from(alarm)
      .where(
        and(
          eq(alarm.userId, userId),
          eq(alarm.key, key),
          inArray(alarm.status, [...ACTIVE_STATUSES]),
        ),
      )
      .limit(1);

    if (existing) {
      if (existing.status === "ringing") {
        return {
          ok: false,
          status: 409,
          error: "An alarm with that key is currently ringing",
          alarm: toAlarmDto(existing, defaultSound),
        };
      }
      const [updated] = await db
        .update(alarm)
        .set({
          title: input.title,
          body: input.body !== undefined ? normalizeNullableText(input.body) : existing.body,
          url: input.url !== undefined ? input.url : existing.url,
          fireAt: checkedFireAt.fireAt,
          nextRingAt: checkedFireAt.nextRingAt,
          sound: input.sound !== undefined ? input.sound : existing.sound,
          urgency: input.urgency !== undefined ? input.urgency : existing.urgency,
          volume: input.volume !== undefined ? input.volume : existing.volume,
          repeatEveryMinutes:
            input.repeatEveryMinutes !== undefined
              ? input.repeatEveryMinutes
              : existing.repeatEveryMinutes,
          maxRings: input.maxRings !== undefined ? input.maxRings : existing.maxRings,
          source:
            input.source !== undefined ? normalizeNullableText(input.source) : existing.source,
          status: "scheduled",
          snoozedUntil: null,
          ringCount: 0,
          updatedAt: now,
        })
        .where(
          and(
            eq(alarm.id, existing.id),
            eq(alarm.userId, userId),
            inArray(alarm.status, [...EDITABLE_STATUSES]),
          ),
        )
        .returning();

      if (!updated) {
        return {
          ok: false,
          status: 409,
          error: "An alarm with that key is currently ringing",
        };
      }
      return {
        ok: true,
        status: 200,
        data: {
          alarm: toAlarmDto(updated, defaultSound),
          upserted: true,
          deviceCount,
          criticalAlertsAuthorizedCount,
        },
      };
    }
  }

  const [activeRow] = await db
    .select({ value: count() })
    .from(alarm)
    .where(and(eq(alarm.userId, userId), inArray(alarm.status, [...ACTIVE_STATUSES])));
  if ((activeRow?.value ?? 0) >= ALARM_MAX_ACTIVE_PER_USER) {
    return {
      ok: false,
      status: 409,
      error: `Active alarm limit reached (${ALARM_MAX_ACTIVE_PER_USER} per account)`,
    };
  }

  const [created] = await db
    .insert(alarm)
    .values({
      id: newId("alm"),
      userId,
      title: input.title,
      body: normalizeNullableText(input.body),
      url: input.url ?? null,
      fireAt: checkedFireAt.fireAt,
      nextRingAt: checkedFireAt.nextRingAt,
      sound: input.sound ?? null,
      urgency: input.urgency ?? "critical",
      volume: input.volume ?? null,
      repeatEveryMinutes: input.repeatEveryMinutes ?? null,
      maxRings: input.maxRings ?? ALARM_DEFAULT_MAX_RINGS,
      ringCount: 0,
      status: "scheduled",
      key,
      source: normalizeNullableText(input.source),
      responseTokenHash: null,
      firedAt: null,
      snoozedUntil: null,
      dismissedAt: null,
      canceledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!created) {
    return { ok: false, status: 409, error: "Could not schedule alarm" };
  }

  return {
    ok: true,
    status: 201,
    data: {
      alarm: toAlarmDto(created, defaultSound),
      upserted: false,
      deviceCount,
      criticalAlertsAuthorizedCount,
    },
  };
}

export async function updateAlarm(
  userId: string,
  alarmId: string,
  input: AlarmUpdateInput,
  nowMs = Date.now(),
): Promise<AlarmOutcome<{ alarm: AlarmDto }>> {
  if (Object.keys(input).length === 0) {
    return { ok: false, status: 400, error: "At least one alarm field is required" };
  }

  const [existing] = await db
    .select()
    .from(alarm)
    .where(and(eq(alarm.id, alarmId), eq(alarm.userId, userId)))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Alarm not found" };

  const pref = await userPreference(userId);
  const defaultSound = resolvePageSound(pref?.pageSound);

  if (existing.status !== "scheduled" && existing.status !== "snoozed") {
    return {
      ok: false,
      status: 409,
      error:
        existing.status === "ringing"
          ? "Cannot edit an alarm while it is ringing"
          : `Cannot edit an alarm that is already ${existing.status}`,
      alarm: toAlarmDto(existing, defaultSound),
    };
  }

  let fireUpdate:
    | { fireAt: Date; nextRingAt: Date; status?: "scheduled"; snoozedUntil?: null }
    | undefined;
  if (input.fireAt !== undefined) {
    const checked = validateFireAt(input.fireAt, nowMs);
    if (!checked.ok) return { ok: false, status: 400, error: checked.error };
    fireUpdate = {
      fireAt: checked.fireAt,
      nextRingAt: checked.nextRingAt,
      ...(existing.status === "snoozed" ? { status: "scheduled", snoozedUntil: null } : {}),
    };
  }

  const [updated] = await db
    .update(alarm)
    .set({
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.body !== undefined ? { body: normalizeNullableText(input.body) } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
      ...(fireUpdate ?? {}),
      ...(input.sound !== undefined ? { sound: input.sound } : {}),
      ...(input.urgency !== undefined ? { urgency: input.urgency } : {}),
      ...(input.volume !== undefined ? { volume: input.volume } : {}),
      ...(input.repeatEveryMinutes !== undefined
        ? { repeatEveryMinutes: input.repeatEveryMinutes }
        : {}),
      ...(input.maxRings !== undefined ? { maxRings: input.maxRings } : {}),
      ...(input.source !== undefined ? { source: normalizeNullableText(input.source) } : {}),
      updatedAt: new Date(nowMs),
    })
    .where(
      and(
        eq(alarm.id, alarmId),
        eq(alarm.userId, userId),
        inArray(alarm.status, [...EDITABLE_STATUSES]),
      ),
    )
    .returning();

  if (!updated) {
    return { ok: false, status: 409, error: "Alarm changed state before it could be updated" };
  }

  return { ok: true, status: 200, data: { alarm: toAlarmDto(updated, defaultSound) } };
}

export async function cancelAlarm(
  userId: string,
  alarmId: string,
  actor: "agent" | "human",
  nowMs = Date.now(),
): Promise<AlarmOutcome<{ alarm: AlarmDto }>> {
  const [existing] = await db
    .select()
    .from(alarm)
    .where(and(eq(alarm.id, alarmId), eq(alarm.userId, userId)))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Alarm not found" };

  const pref = await userPreference(userId);
  const defaultSound = resolvePageSound(pref?.pageSound);

  if (existing.status === "ringing" && actor === "agent") {
    return {
      ok: false,
      status: 409,
      error: "This alarm is already ringing; only the user can dismiss it",
      alarm: toAlarmDto(existing, defaultSound),
    };
  }

  const allowed = actor === "human" ? [...ACTIVE_STATUSES] : [...EDITABLE_STATUSES];
  if (!allowed.includes(existing.status as (typeof ACTIVE_STATUSES)[number])) {
    return {
      ok: false,
      status: 409,
      error: `Alarm is already ${existing.status}`,
      alarm: toAlarmDto(existing, defaultSound),
    };
  }

  const now = new Date(nowMs);
  const [updated] = await db
    .update(alarm)
    .set({
      status: "canceled",
      canceledAt: now,
      nextRingAt: null,
      snoozedUntil: null,
      responseTokenHash: null,
      updatedAt: now,
    })
    .where(and(eq(alarm.id, alarmId), eq(alarm.userId, userId), inArray(alarm.status, allowed)))
    .returning();

  if (!updated) {
    return {
      ok: false,
      status: 409,
      error:
        actor === "agent"
          ? "This alarm is already ringing; only the user can dismiss it"
          : "Alarm changed state before it could be canceled",
    };
  }

  if (existing.status === "ringing") {
    await clearAlarmOnDevices(userId, alarmId);
  }

  return { ok: true, status: 200, data: { alarm: toAlarmDto(updated, defaultSound) } };
}

export async function dismissAlarm(
  userId: string,
  alarmId: string,
  nowMs = Date.now(),
): Promise<AlarmOutcome<{ alarm: AlarmDto }>> {
  const [existing] = await db
    .select()
    .from(alarm)
    .where(and(eq(alarm.id, alarmId), eq(alarm.userId, userId)))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Alarm not found" };

  const pref = await userPreference(userId);
  const defaultSound = resolvePageSound(pref?.pageSound);

  if (existing.status === "dismissed") {
    return { ok: true, status: 200, data: { alarm: toAlarmDto(existing, defaultSound) } };
  }

  if (!(DISMISSIBLE_STATUSES as readonly string[]).includes(existing.status)) {
    return {
      ok: false,
      status: 409,
      error: `Cannot dismiss an alarm with status ${existing.status}`,
      alarm: toAlarmDto(existing, defaultSound),
    };
  }

  const now = new Date(nowMs);
  const [updated] = await db
    .update(alarm)
    .set({
      status: "dismissed",
      dismissedAt: now,
      nextRingAt: null,
      snoozedUntil: null,
      responseTokenHash: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(alarm.id, alarmId),
        eq(alarm.userId, userId),
        inArray(alarm.status, [...DISMISSIBLE_STATUSES]),
      ),
    )
    .returning();

  if (!updated) {
    const [latest] = await db
      .select()
      .from(alarm)
      .where(and(eq(alarm.id, alarmId), eq(alarm.userId, userId)))
      .limit(1);
    if (latest?.status === "dismissed") {
      return { ok: true, status: 200, data: { alarm: toAlarmDto(latest, defaultSound) } };
    }
    return { ok: false, status: 409, error: "Alarm changed state before it could be dismissed" };
  }

  await clearAlarmOnDevices(userId, alarmId);
  return { ok: true, status: 200, data: { alarm: toAlarmDto(updated, defaultSound) } };
}

export async function snoozeAlarm(
  userId: string,
  alarmId: string,
  minutes: AlarmSnoozeMinutes,
  nowMs = Date.now(),
  expectedTokenHash?: string,
): Promise<AlarmOutcome<{ alarm: AlarmDto }>> {
  const [existing] = await db
    .select()
    .from(alarm)
    .where(and(eq(alarm.id, alarmId), eq(alarm.userId, userId)))
    .limit(1);
  if (!existing) return { ok: false, status: 404, error: "Alarm not found" };

  const pref = await userPreference(userId);
  const defaultSound = resolvePageSound(pref?.pageSound);

  if (!(DISMISSIBLE_STATUSES as readonly string[]).includes(existing.status)) {
    return {
      ok: false,
      status: 409,
      error: `Cannot snooze an alarm with status ${existing.status}`,
      alarm: toAlarmDto(existing, defaultSound),
    };
  }

  const now = new Date(nowMs);
  const snoozedUntil = new Date(nowMs + minutes * 60_000);
  const [updated] = await db
    .update(alarm)
    .set({
      status: "snoozed",
      snoozedUntil,
      nextRingAt: snoozedUntil,
      ringCount: 0,
      responseTokenHash: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(alarm.id, alarmId),
        eq(alarm.userId, userId),
        inArray(alarm.status, [...DISMISSIBLE_STATUSES]),
        ...(expectedTokenHash ? [eq(alarm.responseTokenHash, expectedTokenHash)] : []),
      ),
    )
    .returning();

  if (!updated) {
    return { ok: false, status: 409, error: "Alarm changed state before it could be snoozed" };
  }

  await clearAlarmOnDevices(userId, alarmId);
  return { ok: true, status: 200, data: { alarm: toAlarmDto(updated, defaultSound) } };
}

/** Verifies a lock-screen response token in constant time and returns the owning alarm row. */
export async function alarmByResponseToken(
  alarmId: string,
  responseToken: string,
): Promise<AlarmRow | null> {
  const [row] = await db.select().from(alarm).where(eq(alarm.id, alarmId)).limit(1);
  if (!row) return null;
  if (!verifyAlarmResponseToken(row.responseTokenHash, responseToken)) return null;
  return row;
}

/** Atomically claims up to 50 due alarms and sends their push notifications. */
export async function processAlarmWork(nowMs = Date.now()): Promise<number> {
  const nowDate = new Date(nowMs);
  const due = await db
    .select()
    .from(alarm)
    .where(
      and(
        inArray(alarm.status, [...ACTIVE_STATUSES]),
        isNotNull(alarm.nextRingAt),
        lte(alarm.nextRingAt, nowDate),
      ),
    )
    .orderBy(asc(alarm.nextRingAt))
    .limit(WORKER_BATCH_LIMIT);

  let processed = 0;

  for (const row of due) {
    const nextCount = row.ringCount + 1;
    const responseToken = generateAlarmResponseToken();
    const responseTokenHash = hashAlarmResponseToken(responseToken);
    const hasMoreRings = row.repeatEveryMinutes != null && nextCount < row.maxRings;
    const nextStatus: AlarmStatus = hasMoreRings ? "ringing" : "fired";
    const nextRingAt = hasMoreRings
      ? new Date(nowMs + (row.repeatEveryMinutes ?? 0) * 60_000)
      : null;

    const [claimed] = await db
      .update(alarm)
      .set({
        status: nextStatus,
        ringCount: nextCount,
        firedAt: row.firedAt ?? nowDate,
        snoozedUntil: null,
        nextRingAt,
        responseTokenHash,
        updatedAt: nowDate,
      })
      .where(
        and(
          eq(alarm.id, row.id),
          eq(alarm.status, row.status),
          eq(alarm.ringCount, row.ringCount),
          isNotNull(alarm.nextRingAt),
          lte(alarm.nextRingAt, nowDate),
        ),
      )
      .returning();

    if (!claimed) continue;
    processed += 1;

    try {
      const [targets, pref] = await Promise.all([
        activeDevicesOf(claimed.userId),
        userPreference(claimed.userId),
      ]);
      if (targets.length === 0) continue;

      const soundKey = parseSoundOrNull(claimed.sound) ?? resolvePageSound(pref?.pageSound);
      const soundFile = harkPageSoundFile(soundKey);
      const criticalVolume = claimed.volume ?? pref?.criticalVolume ?? 1;
      const body =
        claimed.body ?? (claimed.source ? `Alarm from ${claimed.source}` : "Scheduled alarm");

      const result = await sendPushMessages(
        buildAlarmPushMessages({
          to: targets.map(
            (target): PageTarget => ({
              token: target.token,
              critical: target.criticalAlerts === "authorized",
              sound: soundFile,
              criticalVolume,
            }),
          ),
          alarmId: claimed.id,
          title: claimed.title,
          body,
          urgency: parseUrgency(claimed.urgency),
          responseToken,
          ...(claimed.url ? { url: claimed.url } : {}),
          ring: nextCount,
          ...(claimed.source ? { source: claimed.source } : {}),
        }),
      );
      await deactivateStaleTokens(result.staleTokens);
    } catch (error) {
      console.error(`[alarms] Push delivery failed for ${claimed.id}`, error);
      reportServerError("Alarm delivery", error);
    }
  }

  return processed;
}

/** Deletes terminal alarms (`fired`, `dismissed`, `canceled`) older than 90 days. */
export function sweepExpiredAlarms(nowMs = Date.now()): void {
  const cutoff = new Date(nowMs - TERMINAL_RETENTION_MS);
  db.delete(alarm)
    .where(and(inArray(alarm.status, [...TERMINAL_STATUSES]), lt(alarm.updatedAt, cutoff)))
    .run();
}

let inFlight: Promise<void> | null = null;

function runWorkerTick(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = processAlarmWork()
    .then(() => undefined)
    .catch((error: unknown) => {
      console.error("[alarms] Worker tick failed", error);
      reportServerError("Alarm worker", error);
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Polls every 5 s with a re-entrancy guard; alarm state lives in SQLite so restarts resume. */
export function startAlarmWorker(): () => void {
  void runWorkerTick();
  const timer = setInterval(() => void runWorkerTick(), WORKER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
