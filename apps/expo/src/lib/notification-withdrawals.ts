import {
  alarmClearedPushDataSchema,
  HARK_PAGE_CATEGORY_ID,
  interactionClosedPushDataSchema,
  notificationWithdrawalPushDataSchema,
} from "@hark/contracts";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { emitAskClosed } from "./asks";
import { claimedPageId, emitPageClaimed } from "./teams";

export const NOTIFICATION_WITHDRAWAL_TASK = "hark-notification-withdrawal-v1";

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function parseObject(value: unknown): JsonObject | null {
  if (typeof value !== "string") return asObject(value);
  try {
    return asObject(JSON.parse(value));
  } catch {
    return null;
  }
}

function payloadCandidates(payload: unknown): JsonObject[] {
  const root = asObject(payload);
  if (!root) return [];
  const data = parseObject(root.data);
  return [root, data, data ? parseObject(data.dataString) : null, parseObject(root.body)].filter(
    (candidate): candidate is JsonObject => candidate !== null,
  );
}

/** Accept Expo task envelopes, notification content data, and direct commands. */
export function withdrawalEventId(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    const parsed = notificationWithdrawalPushDataSchema.safeParse(candidate);
    if (parsed.success) return parsed.data.eventId;
  }
  return null;
}

/**
 * Interaction ID from a silent `interaction.closed` command (SPEC 5.3): an
 * ask closed on the server (answered anywhere, withdrawn, replaced,
 * expired), in any envelope shape.
 */
export function closedInteractionId(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    const parsed = interactionClosedPushDataSchema.safeParse(candidate);
    if (parsed.success) return parsed.data.interactionId;
  }
  return null;
}

/** Alarm ID from a silent `alarm.cleared` command, in any envelope shape. */
export function clearedAlarmIdFromPayload(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    const parsed = alarmClearedPushDataSchema.safeParse(candidate);
    if (parsed.success) return parsed.data.alarmId;
  }
  return null;
}

function presentedAlarmId(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    if (typeof candidate.alarmId === "string" && candidate.alarmId.length > 0) {
      return candidate.alarmId;
    }
  }
  return null;
}

/** Clears an alarm's notifications from Notification Center after dismiss/snooze/cancel. */
export async function dismissNotificationsForAlarm(alarmId: string): Promise<number> {
  const presented = await Notifications.getPresentedNotificationsAsync();
  const matching = presented.filter(
    (notification) => presentedAlarmId(notification.request.content.data) === alarmId,
  );
  await Promise.all(
    matching.map((notification) =>
      Notifications.dismissNotificationAsync(notification.request.identifier),
    ),
  );
  return matching.length;
}

/** Page ID from a silent `page.claimed` command, in any envelope shape. */
export function claimedPageIdFromPayload(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    const pageId = claimedPageId(candidate);
    if (pageId) return pageId;
  }
  return null;
}

function presentedPageId(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    if (
      candidate.categoryId === HARK_PAGE_CATEGORY_ID &&
      typeof candidate.pageId === "string" &&
      candidate.pageId.length > 0
    ) {
      return candidate.pageId;
    }
  }
  return null;
}

/** Clears an on-call page from Notification Center once someone else claims it. */
export async function dismissNotificationsForPage(pageId: string): Promise<number> {
  const presented = await Notifications.getPresentedNotificationsAsync();
  const matching = presented.filter(
    (notification) => presentedPageId(notification.request.content.data) === pageId,
  );
  await Promise.all(
    matching.map((notification) =>
      Notifications.dismissNotificationAsync(notification.request.identifier),
    ),
  );
  return matching.length;
}

function presentedEventId(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    if (typeof candidate.eventId === "string" && candidate.eventId.length > 0) {
      return candidate.eventId;
    }
  }
  return null;
}

function presentedInteractionId(payload: unknown): string | null {
  for (const candidate of payloadCandidates(payload)) {
    if (typeof candidate.interactionId === "string" && candidate.interactionId.length > 0) {
      return candidate.interactionId;
    }
  }
  return null;
}

/** Clears a closed request's notifications, so none offers an answer that can't count. */
export async function dismissNotificationsForInteraction(interactionId: string): Promise<number> {
  const presented = await Notifications.getPresentedNotificationsAsync();
  const matching = presented.filter(
    (notification) => presentedInteractionId(notification.request.content.data) === interactionId,
  );
  await Promise.all(
    matching.map((notification) =>
      Notifications.dismissNotificationAsync(notification.request.identifier),
    ),
  );
  return matching.length;
}

export async function dismissNotificationsForEvent(eventId: string): Promise<number> {
  const presented = await Notifications.getPresentedNotificationsAsync();
  const matching = presented.filter(
    (notification) => presentedEventId(notification.request.content.data) === eventId,
  );
  await Promise.all(
    matching.map((notification) =>
      Notifications.dismissNotificationAsync(notification.request.identifier),
    ),
  );
  return matching.length;
}

export async function handleNotificationWithdrawalTask({
  data,
  error,
}: {
  data: unknown;
  error: unknown;
}): Promise<Notifications.BackgroundNotificationTaskResult> {
  if (error) return Notifications.BackgroundNotificationTaskResult.Failed;
  const alarmId = clearedAlarmIdFromPayload(data);
  if (alarmId) {
    try {
      const dismissed = await dismissNotificationsForAlarm(alarmId);
      return dismissed > 0
        ? Notifications.BackgroundNotificationTaskResult.NewData
        : Notifications.BackgroundNotificationTaskResult.NoData;
    } catch {
      return Notifications.BackgroundNotificationTaskResult.Failed;
    }
  }
  const pageId = claimedPageIdFromPayload(data);
  if (pageId) {
    emitPageClaimed(pageId);
    try {
      const dismissed = await dismissNotificationsForPage(pageId);
      return dismissed > 0
        ? Notifications.BackgroundNotificationTaskResult.NewData
        : Notifications.BackgroundNotificationTaskResult.NoData;
    } catch {
      return Notifications.BackgroundNotificationTaskResult.Failed;
    }
  }
  const interactionId = closedInteractionId(data);
  if (interactionId) {
    // The Inbox and an open ask sheet show what happened now, not on their next poll.
    emitAskClosed(interactionId);
    try {
      const dismissed = await dismissNotificationsForInteraction(interactionId);
      return dismissed > 0
        ? Notifications.BackgroundNotificationTaskResult.NewData
        : Notifications.BackgroundNotificationTaskResult.NoData;
    } catch {
      return Notifications.BackgroundNotificationTaskResult.Failed;
    }
  }
  const eventId = withdrawalEventId(data);
  if (!eventId) return Notifications.BackgroundNotificationTaskResult.NoData;
  try {
    const dismissed = await dismissNotificationsForEvent(eventId);
    return dismissed > 0
      ? Notifications.BackgroundNotificationTaskResult.NewData
      : Notifications.BackgroundNotificationTaskResult.NoData;
  } catch {
    return Notifications.BackgroundNotificationTaskResult.Failed;
  }
}

TaskManager.defineTask<Notifications.NotificationTaskPayload>(
  NOTIFICATION_WITHDRAWAL_TASK,
  handleNotificationWithdrawalTask,
);

void Notifications.registerTaskAsync(NOTIFICATION_WITHDRAWAL_TASK).catch((error) => {
  console.warn("Could not register notification withdrawal task", error);
});
