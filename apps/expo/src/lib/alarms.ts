import {
  ALARM_DEFAULT_MAX_RINGS,
  type AlarmCreateInput,
  type AlarmCreateResult,
  type AlarmDto,
  type AlarmListFilter,
  type AlarmSnoozeMinutes,
  type AlarmStatus,
  type AlarmUpdateInput,
  type AlarmUrgency,
  HARK_PAGE_SOUND_CATALOG,
  type HarkPageSound,
} from "@hark/contracts";
import * as Notifications from "expo-notifications";
import { ApiError, apiErrorFromBody } from "./api-error";
import { API_URL, getCookie } from "./auth";
import { formatClock } from "./dates";

/**
 * Alarms (1.4.3): the session API, the lock-screen token routes and the few
 * pure helpers the Alarms screens and the Inbox banner share.
 */

async function request<T>(path: string, init?: RequestInit & { session?: boolean }): Promise<T> {
  const { session = true, ...rest } = init ?? {};
  const cookie = session ? getCookie() : undefined;
  const response = await fetch(`${API_URL}${path}`, {
    ...rest,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...rest.headers,
    },
  });
  const body = (await response.json().catch(() => null)) as T | null;
  if (!response.ok || body === null) throw apiErrorFromBody(response.status, body);
  return body;
}

const CREATE_KEYS = [
  "title",
  "body",
  "url",
  "fireAt",
  "sound",
  "urgency",
  "volume",
  "repeatEveryMinutes",
  "maxRings",
  "key",
  "source",
] as const satisfies readonly (keyof AlarmCreateInput)[];

const UPDATE_KEYS = [
  "title",
  "body",
  "url",
  "fireAt",
  "sound",
  "urgency",
  "volume",
  "repeatEveryMinutes",
  "maxRings",
  "source",
] as const satisfies readonly (keyof AlarmUpdateInput)[];

/** The server's write schemas are strict: only known keys, and never `undefined`. */
function pick<T extends object>(input: T, keys: readonly (keyof T)[]): Partial<T> {
  const out: Partial<T> = {};
  for (const key of keys) {
    if (input[key] !== undefined) out[key] = input[key];
  }
  return out;
}

function alarmPath(id: string, suffix = ""): string {
  return `/api/alarms/${encodeURIComponent(id)}${suffix}`;
}

export function listAlarms(
  status: AlarmListFilter = "upcoming",
  limit = 50,
  options?: Pick<RequestInit, "signal">,
): Promise<{ alarms: AlarmDto[] }> {
  const query = new URLSearchParams({ status, limit: String(limit) });
  return request(`/api/alarms?${query.toString()}`, options);
}

export function getAlarm(id: string): Promise<{ alarm: AlarmDto }> {
  return request(alarmPath(id));
}

export function createAlarm(input: AlarmCreateInput): Promise<AlarmCreateResult> {
  return request("/api/alarms", {
    method: "POST",
    body: JSON.stringify(pick(input, CREATE_KEYS)),
  });
}

export function updateAlarm(id: string, input: AlarmUpdateInput): Promise<{ alarm: AlarmDto }> {
  return request(alarmPath(id), {
    method: "PATCH",
    body: JSON.stringify(pick(input, UPDATE_KEYS)),
  });
}

export function dismissAlarm(
  id: string,
  options?: Pick<RequestInit, "signal">,
): Promise<{ alarm: AlarmDto }> {
  return request(alarmPath(id, "/dismiss"), {
    method: "POST",
    body: JSON.stringify({}),
    ...options,
  });
}

export function snoozeAlarm(
  id: string,
  minutes: AlarmSnoozeMinutes,
  options?: Pick<RequestInit, "signal">,
): Promise<{ alarm: AlarmDto }> {
  return request(alarmPath(id, "/snooze"), {
    method: "POST",
    body: JSON.stringify({ minutes }),
    ...options,
  });
}

/** Cancels a scheduled or snoozed alarm (the server keeps it in History). */
export function cancelAlarm(id: string): Promise<{ alarm: AlarmDto }> {
  return request(alarmPath(id), { method: "DELETE" });
}

export type AlarmResponseAction =
  | { action: "dismiss" }
  | { action: "snooze"; minutes: AlarmSnoozeMinutes };

/**
 * Lock-screen answer with the push's single-use token; needs no session.
 * The token goes only in the body, never in the path or a log.
 */
export function respondToAlarmByToken(
  id: string,
  responseToken: string,
  response: AlarmResponseAction,
  options?: Pick<RequestInit, "signal">,
): Promise<{ ok: true; status: AlarmStatus; alarm: AlarmDto }> {
  const body =
    response.action === "snooze" ? { responseToken, minutes: response.minutes } : { responseToken };
  return request(`/api/alarm-responses/${encodeURIComponent(id)}/${response.action}`, {
    method: "POST",
    body: JSON.stringify(body),
    session: false,
    ...options,
  });
}

/** A dismiss or snooze that can't apply any more (already dismissed, canceled, gone). */
export function isSettledAlarmError(error: unknown): boolean {
  return error instanceof ApiError && [400, 404, 409, 410].includes(error.status);
}

/** Clears an alarm's rings from Notification Center; returns how many it removed. */
export async function dismissAlarmNotifications(alarmId: string): Promise<number> {
  const presented = await Notifications.getPresentedNotificationsAsync();
  const matching = presented.filter((notification) => {
    const data = notification.request.content.data as { alarmId?: unknown } | null | undefined;
    return data?.alarmId === alarmId;
  });
  await Promise.all(
    matching.map((notification) =>
      Notifications.dismissNotificationAsync(notification.request.identifier),
    ),
  );
  return matching.length;
}

// --- Pure helpers -----------------------------------------------------------

const MINUTE_MS = 60_000;

export const UPCOMING_STATUSES: readonly AlarmStatus[] = ["scheduled", "ringing", "snoozed"];
export const HISTORY_STATUSES: readonly AlarmStatus[] = ["fired", "dismissed", "canceled"];

/** "3:00 PM" (or "15:00") on this device's clock and 12/24-hour setting. */
export function formatAlarmTime(value: string | number | Date, locale?: string): string {
  return formatClock(value, locale);
}

/** "now", "in 42 min", "in 2 hr 5 min", "in 3 days"; past: "42 min ago", "2 hr ago". */
export function formatCountdown(value: string | number | Date, now = Date.now()): string {
  const delta = new Date(value).getTime() - now;
  const minutes = Math.round(Math.abs(delta) / MINUTE_MS);
  if (minutes < 1) return "now";
  let span: string;
  if (minutes < 60) span = `${minutes} min`;
  else if (minutes < 48 * 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    span = rest > 0 && hours < 10 ? `${hours} hr ${rest} min` : `${hours} hr`;
  } else span = `${Math.round(minutes / (24 * 60))} days`;
  return delta > 0 ? `in ${span}` : `${span} ago`;
}

/** "Today", "Tomorrow", "Yesterday", or "Mon, Dec 8". */
export function formatAlarmDay(value: string | number | Date, now = Date.now()): string {
  const day = new Date(value);
  const today = new Date(now);
  const startOf = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const offset = Math.round((startOf(day) - startOf(today)) / (24 * 60 * MINUTE_MS));
  if (offset === 0) return "Today";
  if (offset === 1) return "Tomorrow";
  if (offset === -1) return "Yesterday";
  return day.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

/**
 * The time an alarm shows: when it rings (scheduled), rings again (snoozed),
 * or first rang (ringing, fired, dismissed). Canceled ones show the time
 * they were set for.
 */
export function alarmMoment(alarm: AlarmDto): string {
  switch (alarm.status) {
    case "scheduled":
      return alarm.nextRingAt ?? alarm.fireAt;
    case "snoozed":
      return alarm.snoozedUntil ?? alarm.nextRingAt ?? alarm.fireAt;
    case "ringing":
    case "fired":
    case "dismissed":
      return alarm.firedAt ?? alarm.fireAt;
    case "canceled":
      return alarm.fireAt;
  }
}

/** "Ring 2 of 6" for a repeating alarm that has rung; null otherwise. */
export function ringBadge(alarm: AlarmDto): string | null {
  if (!alarm.repeatEveryMinutes || alarm.ringCount < 1) return null;
  if (alarm.status === "scheduled" || alarm.status === "canceled") return null;
  return `Ring ${Math.min(alarm.ringCount, alarm.maxRings)} of ${alarm.maxRings}`;
}

export function soundLabel(sound: HarkPageSound | null | undefined): string {
  if (!sound) return "Default";
  return HARK_PAGE_SOUND_CATALOG.find((entry) => entry.id === sound)?.label ?? "Default";
}

export const URGENCY_LABELS: Record<AlarmUrgency, string> = {
  critical: "Critical",
  time_sensitive: "Time-sensitive",
  active: "Standard",
};

export const URGENCY_SYMBOLS: Record<AlarmUrgency, string> = {
  critical: "exclamationmark.triangle.fill",
  time_sensitive: "clock.badge.exclamationmark",
  active: "bell",
};

/** "Every 2 min · up to 6×", or "Rings once". */
export function repeatLabel(alarm: Pick<AlarmDto, "repeatEveryMinutes" | "maxRings">): string {
  if (!alarm.repeatEveryMinutes) return "Rings once";
  return `Every ${alarm.repeatEveryMinutes} min · up to ${alarm.maxRings ?? ALARM_DEFAULT_MAX_RINGS}×`;
}

export const STATUS_LABELS: Record<AlarmStatus, string> = {
  scheduled: "Scheduled",
  ringing: "Ringing",
  snoozed: "Snoozed",
  fired: "Fired",
  dismissed: "Dismissed",
  canceled: "Canceled",
};
/** Pill colours per status (tokens' hex values; this module stays React-Native-free). */
export const STATUS_TONES: Record<AlarmStatus, { fg: string; bg: string }> = {
  ringing: { fg: "#C93B2C", bg: "#FBEAE7" },
  snoozed: { fg: "#9A6209", bg: "#FBF1DF" },
  scheduled: { fg: "#035B49", bg: "#E7F0ED" },
  fired: { fg: "#6B6A63", bg: "#F0EEE9" },
  dismissed: { fg: "#6B6A63", bg: "#F0EEE9" },
  canceled: { fg: "#6B6A63", bg: "#F0EEE9" },
};
