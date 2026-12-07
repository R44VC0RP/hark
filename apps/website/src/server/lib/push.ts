import {
  type AlarmClearedPushData,
  type AlarmPushData,
  type AlarmUrgency,
  type AskKind,
  type AskPriority,
  HARK_APPROVAL_CATEGORY_ID,
  HARK_PAGE_CATEGORY_ID,
  HARK_PAGE_SOUND,
  HARK_REPLY_CATEGORY_ID,
  HARK_YES_NO_CATEGORY_ID,
  type InteractionClosedPushData,
  type InteractionKind,
  type InteractionPushData,
  type NotificationWithdrawalPushData,
  type OncallPagePushData,
  PUSH_SCHEMA_VERSION,
  type PushData,
  SIDETONE_ALARM_CATEGORY_ID,
  type WebhookRequest,
} from "@hark/contracts";
import { Expo, type ExpoPushMessage, type ExpoPushTicket } from "expo-server-sdk";
import { env } from "../env";
import { fitPushMessage } from "./push-preview";

export interface ServiceDefaults {
  title: string;
  imageUrl: string | null;
  url: string | null;
}

export interface ResolvedNotification {
  title: string;
  body: string;
  imageUrl?: string;
  url?: string;
  /** Sender-supplied digest; when present it replaces the body in push text. */
  summary?: string;
}

/** Webhook overrides win; otherwise fall back to the service defaults. */
export function resolveNotification(
  service: ServiceDefaults,
  request: WebhookRequest,
): ResolvedNotification {
  return {
    title: request.title ?? service.title,
    body: request.body,
    imageUrl: request.imageUrl ?? service.imageUrl ?? undefined,
    url: request.url ?? service.url ?? undefined,
    ...(request.summary !== undefined ? { summary: request.summary } : {}),
  };
}

export interface BuildPushInput {
  to: string[];
  eventId: string;
  serviceId: string;
  /** Overrides the thread grouping; defaults to the service so each service is one conversation. */
  conversationKey?: string;
  /** Optional project association carried as backward-compatible push metadata. */
  projectId?: string;
  /** Web app opened on tap; never dropped when the payload is byte-fit. */
  appId?: string;
  resolved: ResolvedNotification;
}

const WELCOME_AVATAR_URL =
  "https://pbs.twimg.com/profile_images/2070959207273082880/HZoVBuA2_400x400.jpg";
const WELCOME_MESSAGES = [
  {
    body: "hey! my name is ryan and I made sidetone!",
    url: "https://x.com/ryanvogel",
  },
  {
    body: "easily send notifications via a webhook",
    url: "https://sidetone.page",
  },
  {
    body: "get started here (click me)",
    url: "https://sidetone.page",
  },
] as const;

export function buildWelcomePushMessages(to: string): ExpoPushMessage[] {
  return WELCOME_MESSAGES.map((message, index) => {
    const data: PushData = {
      v: PUSH_SCHEMA_VERSION,
      eventId: `hark-welcome-${index + 1}`,
      serviceId: "hark-welcome",
      sourceId: "ryan",
      sourceName: "Ryan",
      avatarUrl: WELCOME_AVATAR_URL,
      url: message.url,
      conversationId: "hark-welcome-ryan",
    };
    return {
      to,
      title: "Ryan",
      body: message.body,
      priority: "high",
      mutableContent: true,
      richContent: { image: WELCOME_AVATAR_URL },
      data,
    };
  });
}

export function buildPushMessages(input: BuildPushInput): ExpoPushMessage[] {
  const { to, eventId, serviceId, conversationKey, projectId, appId, resolved } = input;
  const data: PushData = {
    v: PUSH_SCHEMA_VERSION,
    eventId,
    serviceId,
    sourceId: serviceId,
    sourceName: resolved.title,
    ...(resolved.imageUrl ? { avatarUrl: resolved.imageUrl } : {}),
    ...(resolved.url ? { url: resolved.url } : {}),
    conversationId: `hark-${conversationKey ?? serviceId}`,
    ...(projectId ? { projectId } : {}),
    ...(appId ? { appId } : {}),
  };

  // The full body never enters the push payload: the summary wins when the
  // sender provided one, and the whole message is byte-fit below the APNs
  // size cap (body first, then optional display metadata).
  return to.map((token) =>
    fitPushMessage({
      to: token,
      title: resolved.title,
      body: resolved.summary ?? resolved.body,
      priority: "high",
      mutableContent: true,
      ...(resolved.imageUrl ? { richContent: { image: resolved.imageUrl } } : {}),
      data,
    }),
  );
}

export function buildNotificationWithdrawalPushMessages(
  to: string[],
  eventId: string,
): ExpoPushMessage[] {
  const data: NotificationWithdrawalPushData = {
    v: PUSH_SCHEMA_VERSION,
    command: "notification.withdraw",
    eventId,
  };
  return to.map((token) => ({
    to: token,
    data,
    _contentAvailable: true,
  }));
}

export interface BuildInteractionPushInput {
  to: string[];
  interactionId: string;
  kind: InteractionKind;
  title: string;
  prompt: string;
  actionDigest: string;
  responseToken?: string;
  eventId?: string;
  imageUrl?: string;
  url?: string;
}

export function buildInteractionPushMessages(input: BuildInteractionPushInput): ExpoPushMessage[] {
  const categoryId =
    input.kind === "approval"
      ? HARK_APPROVAL_CATEGORY_ID
      : input.kind === "yes_no"
        ? HARK_YES_NO_CATEGORY_ID
        : HARK_REPLY_CATEGORY_ID;
  const data: InteractionPushData = {
    v: PUSH_SCHEMA_VERSION,
    interactionId: input.interactionId,
    ...(input.eventId ? { eventId: input.eventId } : {}),
    interactionKind: input.kind,
    sourceName: input.title,
    conversationId: `hark-interaction-${input.interactionId}`,
    categoryId,
    actionDigest: input.actionDigest,
    ...(input.responseToken ? { responseToken: input.responseToken } : {}),
    ...(input.imageUrl ? { avatarUrl: input.imageUrl } : {}),
    ...(input.url ? { url: input.url } : {}),
  };
  return input.to.map((to) =>
    fitPushMessage({
      to,
      title: input.title,
      body: input.prompt,
      categoryId,
      priority: "high",
      mutableContent: true,
      ...(input.imageUrl ? { richContent: { image: input.imageUrl } } : {}),
      data,
    }),
  );
}

export interface BuildAskPushInput {
  to: string[];
  interactionId: string;
  kind: AskKind;
  title: string;
  prompt: string;
  imageUrl?: string | null;
  actionDigest: string;
  priority: AskPriority;
  /** Custom yes/no or approval labels; with either, the lock screen offers Reply instead. */
  primaryLabel: string | null;
  secondaryLabel: string | null;
  sessionId: string | null;
  repo: string | null;
  branch: string | null;
  /** The ask has a body, attachments or links: things the lock screen can't show. */
  hasDetails: boolean;
}

/**
 * Lock-screen category for an ask, or none. An ask with a body, attachments
 * or links gets no actions, so nobody answers it from the lock screen without
 * seeing what the agent attached; a tap opens it (orchestrator decision on
 * spec review S3-14). Static Yes/No or Approve/Deny actions would contradict
 * custom labels, so labelled asks (and choices) get Reply.
 */
export function askCategoryId(input: {
  kind: AskKind;
  primaryLabel: string | null;
  secondaryLabel: string | null;
  hasDetails: boolean;
}):
  | typeof HARK_APPROVAL_CATEGORY_ID
  | typeof HARK_YES_NO_CATEGORY_ID
  | typeof HARK_REPLY_CATEGORY_ID
  | null {
  if (input.hasDetails) return null;
  const labelled = input.primaryLabel !== null || input.secondaryLabel !== null;
  if (input.kind === "approval" && !labelled) return HARK_APPROVAL_CATEGORY_ID;
  if (input.kind === "yes_no" && !labelled) return HARK_YES_NO_CATEGORY_ID;
  return HARK_REPLY_CATEGORY_ID;
}

/**
 * An ask: the agent's title and prompt only (never the body, attachments or an
 * answer). `now` breaks through Focus with a sound, `later` arrives quietly.
 */
export function buildAskPushMessages(input: BuildAskPushInput): ExpoPushMessage[] {
  const categoryId = askCategoryId(input);
  // Agent text beside the title on the lock screen: only repo and branch, both
  // one line and sanitized (askLine). Don't add directory, sessionTitle or other
  // context here without the same care (security review L7).
  const subtitle = input.repo
    ? input.branch
      ? `${input.repo} · ${input.branch}`
      : input.repo
    : null;
  const data: InteractionPushData = {
    v: PUSH_SCHEMA_VERSION,
    interactionId: input.interactionId,
    interactionKind: input.kind,
    sourceName: input.title,
    conversationId: input.sessionId
      ? `hark-ask-session-${input.sessionId}`
      : `hark-interaction-${input.interactionId}`,
    ...(categoryId ? { categoryId } : {}),
    actionDigest: input.actionDigest,
    ...(input.imageUrl ? { avatarUrl: input.imageUrl } : {}),
    format: "ask",
    priority: input.priority,
  };
  return input.to.map((to) =>
    fitPushMessage({
      to,
      title: input.title,
      ...(subtitle ? { subtitle } : {}),
      body: input.prompt,
      ...(categoryId ? { categoryId } : {}),
      priority: "high",
      mutableContent: true,
      ...(input.imageUrl ? { richContent: { image: input.imageUrl } } : {}),
      ...(input.priority === "now"
        ? { interruptionLevel: "time-sensitive" as const, sound: "default" as const }
        : {}),
      ...(input.priority === "later" ? { interruptionLevel: "passive" as const } : {}),
      data,
    }),
  );
}

/** Silent command that clears a closed ask's notifications from every device. */
export function buildInteractionClosedPushMessages(
  to: string[],
  interactionId: string,
): ExpoPushMessage[] {
  const data: InteractionClosedPushData = {
    v: PUSH_SCHEMA_VERSION,
    command: "interaction.closed",
    interactionId,
  };
  return to.map((token) => ({ to: token, data, _contentAvailable: true }));
}

export interface PageTarget {
  token: string;
  /** The device reported that its user allowed Critical Alerts. */
  critical: boolean;
  /** Bundled `.caf` filename for high-urgency alerts (defaults to `HARK_PAGE_SOUND`). */
  sound?: string;
  /** Volume (`0.2`–`1`) for iOS Critical Alerts (defaults to `1`). */
  criticalVolume?: number;
}

export interface BuildPagePushInput {
  to: PageTarget[];
  pageId: string;
  teamId: string;
  groupName: string;
  title: string;
  body: string;
  responseToken?: string;
  url?: string;
  appId?: string;
  /** Repeat alert number; 0 for the first alert. */
  ring?: number;
  /** `low` sends one ordinary alert: default sound, no critical or time-sensitive level. */
  urgency?: "high" | "low";
}

/**
 * APNs collapse ID shared by every alert for one page, so a repeat replaces
 * the alert on screen instead of stacking. A replaced alert still plays its
 * sound. Kept well under the 64-byte APNs limit.
 */
export function pageCollapseId(pageId: string): string {
  return `hark-page-${pageId}`.slice(0, 64);
}

/**
 * An on-call page, with Acknowledge / Escalate actions and the bundled alarm
 * sound. Devices whose user allowed Critical Alerts get a critical alert at
 * full volume, which plays through the silent switch and Focus; everyone else
 * gets a time-sensitive alert, which breaks through Focus but not silent mode.
 */
export function buildPagePushMessages(input: BuildPagePushInput): ExpoPushMessage[] {
  const data: OncallPagePushData = {
    v: PUSH_SCHEMA_VERSION,
    pageId: input.pageId,
    teamId: input.teamId,
    groupName: input.groupName,
    categoryId: HARK_PAGE_CATEGORY_ID,
    ...(input.responseToken ? { responseToken: input.responseToken } : {}),
    ...(input.url ? { url: input.url } : {}),
    ...(input.appId ? { appId: input.appId } : {}),
    ...(input.ring ? { ring: input.ring } : {}),
  };
  return input.to.map((target) => {
    const soundName = target.sound || HARK_PAGE_SOUND;
    const volume = Math.min(1, Math.max(0.2, target.criticalVolume ?? 1));
    return fitPushMessage({
      to: target.token,
      title: input.title,
      body: input.body,
      categoryId: HARK_PAGE_CATEGORY_ID,
      priority: "high",
      ...(input.urgency === "low"
        ? { sound: "default", interruptionLevel: "active" as const }
        : target.critical
          ? {
              sound: { critical: true, name: soundName, volume },
              interruptionLevel: "critical" as const,
            }
          : { sound: soundName, interruptionLevel: "time-sensitive" as const }),
      collapseId: pageCollapseId(input.pageId),
      mutableContent: true,
      data,
    });
  });
}

/**
 * Clears a page from devices once someone claims it. With `notice`, the push
 * also replaces the ringing alert (same collapse ID) with a quiet, passive
 * "Claimed by <name>" notification instead of just withdrawing it.
 */
export function buildPageClaimedPushMessages(
  to: string[],
  pageId: string,
  claimedBy: string,
  notice?: { title: string; body: string },
): ExpoPushMessage[] {
  const data: PushData = { v: PUSH_SCHEMA_VERSION, command: "page.claimed", pageId, claimedBy };
  return to.map((token) => ({
    to: token,
    data,
    _contentAvailable: true,
    ...(notice
      ? {
          title: notice.title,
          body: notice.body,
          sound: null,
          interruptionLevel: "passive" as const,
          collapseId: pageCollapseId(pageId),
        }
      : {}),
  }));
}

export interface BuildAlarmPushInput {
  to: PageTarget[];
  alarmId: string;
  title: string;
  body: string;
  urgency: AlarmUrgency;
  responseToken?: string;
  url?: string;
  /** 1-based ring counter for this delivery. */
  ring?: number;
  source?: string;
}

/**
 * APNs collapse ID shared by every ring of one alarm, so repeat rings replace
 * the alert on screen instead of stacking. Kept under the 64-byte APNs cap.
 */
export function alarmCollapseId(alarmId: string): string {
  return `sidetone-alarm-${alarmId}`.slice(0, 64);
}

/**
 * Scheduled personal alarm with Dismiss / Snooze lock-screen actions.
 * `critical` rings through Silent & Focus on devices with Critical Alerts
 * authorized, falling back to `time-sensitive` with the bundled tone elsewhere.
 */
export function buildAlarmPushMessages(input: BuildAlarmPushInput): ExpoPushMessage[] {
  const data: AlarmPushData = {
    v: PUSH_SCHEMA_VERSION,
    alarmId: input.alarmId,
    categoryId: SIDETONE_ALARM_CATEGORY_ID,
    ...(input.responseToken ? { responseToken: input.responseToken } : {}),
    ...(input.url ? { url: input.url } : {}),
    ...(input.ring !== undefined ? { ring: input.ring } : {}),
    ...(input.source ? { source: input.source } : {}),
    title: input.title,
    urgency: input.urgency,
  };
  return input.to.map((target) => {
    const soundName = target.sound || HARK_PAGE_SOUND;
    const volume = Math.min(1, Math.max(0.2, target.criticalVolume ?? 1));
    const delivery =
      input.urgency === "active"
        ? { sound: "default", interruptionLevel: "active" as const }
        : input.urgency === "time_sensitive"
          ? { sound: soundName, interruptionLevel: "time-sensitive" as const }
          : target.critical
            ? {
                sound: { critical: true, name: soundName, volume },
                interruptionLevel: "critical" as const,
              }
            : { sound: soundName, interruptionLevel: "time-sensitive" as const };
    return fitPushMessage({
      to: target.token,
      title: input.title,
      body: input.body,
      categoryId: SIDETONE_ALARM_CATEGORY_ID,
      priority: "high",
      ...delivery,
      collapseId: alarmCollapseId(input.alarmId),
      mutableContent: true,
      data,
    });
  });
}

/** Silent command that clears a ringing or fired alarm's notifications on every device. */
export function buildAlarmClearedPushMessages(to: string[], alarmId: string): ExpoPushMessage[] {
  const data: AlarmClearedPushData = {
    v: PUSH_SCHEMA_VERSION,
    command: "alarm.cleared",
    alarmId,
  };
  return to.map((token) => ({
    to: token,
    data,
    _contentAvailable: true,
  }));
}

let expoClient: Expo | undefined;
function getExpo(): Expo {
  if (!expoClient) {
    expoClient = new Expo(env.EXPO_ACCESS_TOKEN ? { accessToken: env.EXPO_ACCESS_TOKEN } : {});
  }
  return expoClient;
}

export interface SendResult {
  /** Requests accepted by Expo. This is not a device-delivery receipt. */
  accepted: number;
  errors: string[];
  /** Expo push tokens that Expo reported as no longer registered. */
  staleTokens: string[];
}

export async function sendPushMessages(messages: ExpoPushMessage[]): Promise<SendResult> {
  const expo = getExpo();
  const result: SendResult = { accepted: 0, errors: [], staleTokens: [] };

  for (const chunk of expo.chunkPushNotifications(messages)) {
    let tickets: ExpoPushTicket[];
    try {
      tickets = await expo.sendPushNotificationsAsync(chunk);
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : "Expo push request failed");
      continue;
    }
    tickets.forEach((ticket, index) => {
      if (ticket.status === "ok") {
        result.accepted += 1;
        return;
      }
      result.errors.push(ticket.message ?? "Unknown push error");
      const to = chunk[index]?.to;
      if (ticket.details?.error === "DeviceNotRegistered" && typeof to === "string") {
        result.staleTokens.push(to);
      }
    });
  }

  return result;
}
