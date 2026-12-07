import { z } from "zod";

/** Version of the push `data` payload schema understood by the iOS extension. */
export const PUSH_SCHEMA_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// Notification body capacity and UTF-8 helpers
// ---------------------------------------------------------------------------

/** Maximum notification body length in UTF-16 code units (`String.length`). */
export const NOTIFICATION_BODY_MAX_CHARS = 8_000 as const;
/** Maximum notification body size in UTF-8 bytes (16 KiB). */
export const NOTIFICATION_BODY_MAX_BYTES = 16_384 as const;
/** Interactive prompts keep the original limit so approval UIs stay bounded. */
export const INTERACTIVE_BODY_MAX_CHARS = 2_000 as const;
/** Maximum summary length; summaries replace the body in pushes and lists. */
export const NOTIFICATION_SUMMARY_MAX_CHARS = 500 as const;
/** Maximum project display-name length. */
export const PROJECT_NAME_MAX_CHARS = 80 as const;
/** Hard cap on projects per account; deliveries above it degrade to Unfiled. */
export const MAX_PROJECTS_PER_ACCOUNT = 500 as const;

/**
 * UTF-8 byte length computed without TextEncoder so the same code runs in
 * Node, Hermes, and browsers. Lone surrogates count like replacement output.
 */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.codePointAt(index) as number;
    if (code > 0xffff) index += 1;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** Control characters that render as whitespace and become a plain space. */
function isWhitespaceControl(code: number): boolean {
  return (code >= 0x09 && code <= 0x0d) || code === 0x85;
}

/** C0/C1 controls, bidi embeddings/overrides/isolates, and zero-width characters. */
function isInvisibleOrControl(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * Makes user-chosen display text (team, project and account names) safe to show
 * in another person's UI or push title: strips C0/C1 controls, bidi controls
 * (U+202A–U+202E, U+2066–U+2069) and zero-width characters (U+200B–U+200F,
 * U+FEFF), collapses whitespace runs to one space, and trims.
 */
export function sanitizeDisplayText(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) as number;
    if (isWhitespaceControl(code)) result += " ";
    else if (!isInvisibleOrControl(code)) result += character;
  }
  return result.replace(/\s+/g, " ").trim();
}

/** Longest prefix of `value` that fits `maxBytes` without splitting a code point. */
export function truncateToUtf8Bytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(value) <= maxBytes) return value;
  let bytes = 0;
  let result = "";
  for (const character of value) {
    const size = utf8ByteLength(character);
    if (bytes + size > maxBytes) break;
    bytes += size;
    result += character;
  }
  return result;
}

export const NOTIFICATION_BODY_FORMATS = ["text", "markdown"] as const;
export const notificationBodyFormatSchema = z.enum(NOTIFICATION_BODY_FORMATS);
export type NotificationBodyFormat = z.infer<typeof notificationBodyFormatSchema>;

const notificationBodySchema = z
  .string()
  .trim()
  .min(1, "body is required")
  .max(NOTIFICATION_BODY_MAX_CHARS)
  .refine(
    (value) => utf8ByteLength(value) <= NOTIFICATION_BODY_MAX_BYTES,
    `body must be at most ${NOTIFICATION_BODY_MAX_BYTES} bytes of UTF-8`,
  );

const notificationSummarySchema = z.string().trim().min(1).max(NOTIFICATION_SUMMARY_MAX_CHARS);

/**
 * Lower-case NFC identity used to deduplicate project names per account.
 * Display names keep their original casing; identity is case-insensitive.
 */
export function normalizeProjectName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

export const projectNameSchema = z
  .string()
  .refine(
    (value) =>
      Array.from(value).every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      }),
    "Project names must be a single line",
  )
  .overwrite(sanitizeDisplayText)
  .min(1)
  .max(PROJECT_NAME_MAX_CHARS);

function isPublicHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;

    // A trailing dot (`localhost.`) names the same host as without it.
    const hostname = url.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.+$/, "");
    if (
      hostname === "" ||
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") ||
      hostname === "internal" ||
      hostname.endsWith(".internal")
    ) {
      return false;
    }

    const ipv4 = hostname.split(".").map(Number);
    if (
      ipv4.length === 4 &&
      ipv4.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ) {
      const [a, b] = ipv4;
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        // Carrier-grade NAT and IETF protocol assignments reach internal hosts too.
        (a === 100 && b !== undefined && b >= 64 && b <= 127) ||
        (a === 192 && b === 0) ||
        (a === 198 && b !== undefined && (b === 18 || b === 19)) ||
        a === 224 ||
        a === 255
      ) {
        return false;
      }
    }

    if (
      hostname.includes(":") &&
      // `::`, `::1`, IPv4-compatible and IPv4-mapped (::ffff:127.0.0.1) forms
      // all start with `::` once the URL parser has compressed them.
      (hostname.startsWith("::") ||
        hostname.startsWith("fc") ||
        hostname.startsWith("fd") ||
        hostname.startsWith("fe8") ||
        hostname.startsWith("fe9") ||
        hostname.startsWith("fea") ||
        hostname.startsWith("feb") ||
        hostname.startsWith("ff") ||
        // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48) translates to IPv4 hosts.
        hostname.startsWith("64:ff9b:"))
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

const publicHttpsUrlSchema = z
  .url()
  .max(2048)
  .refine(isPublicHttpsUrl, "Must be a public HTTPS URL");

const blockedTapDestinationProtocols = new Set([
  "about:",
  "blob:",
  "data:",
  "file:",
  "javascript:",
  // Hark's own schemes re-enter the app (and the dev launcher) from a push.
  "sidetone:",
  "hark:",
  "page.sidetone.app:",
  "ceo.ryan.hark:",
  "exp+hark:",
  "exp:",
  "exps:",
  // Install or settings schemes; `shortcuts:` stays supported (the app confirms).
  "itms-services:",
  "app-prefs:",
  "prefs:",
]);

/**
 * Tap destinations are opened only after an explicit notification tap.
 * Web URLs, universal links, and custom app schemes are supported, while
 * executable or local-content schemes never reach a device.
 */
export const tapDestinationUrlSchema = z
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const { protocol, hostname } = new URL(value);
      return (
        !blockedTapDestinationProtocols.has(protocol.toLowerCase()) &&
        hostname.toLowerCase() !== "expo-development-client"
      );
    } catch {
      return false;
    }
  }, "Must be a web URL or app deep link");

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Web app launch URLs are loaded only by the owner's own in-app web view and
 * are never fetched by the server, so private and tailnet hosts are allowed.
 * HTTPS is required because the signed sign-in pass is bound to the origin;
 * plain HTTP is accepted only for loopback development servers.
 */
export const appUrlSchema = z
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      if (url.username || url.password) return false;
      if (url.protocol === "https:") return true;
      return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
    } catch {
      return false;
    }
  }, "Must be an HTTPS URL (HTTP is allowed only for localhost)");

/** Canonical origin used as the sign-in pass audience, e.g. `https://app.example.com`. */
export function appOrigin(url: string): string {
  return new URL(url).origin;
}

export const appIdSchema = z
  .string()
  .trim()
  .regex(/^app_[A-Za-z0-9_-]{8,64}$/, "Must be a Hark app ID (app_…)");

export const teamIdSchema = z
  .string()
  .trim()
  .regex(/^team_[A-Za-z0-9_-]{8,64}$/, "Must be a Hark team ID (team_…)");

/**
 * `high`: rings until acknowledged and follows the escalation policy.
 * `low`: one quiet alert to whoever is on call; no repeats, no escalation
 * until a person escalates it (which makes it high).
 */
export const ONCALL_PAGE_URGENCIES = ["high", "low"] as const;
export type OncallPageUrgency = (typeof ONCALL_PAGE_URGENCIES)[number];

export const oncallGroupIdSchema = z
  .string()
  .trim()
  .regex(/^ocg_[A-Za-z0-9_-]{8,64}$/, "Must be a Hark on-call group ID (ocg_…)");

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

export const serviceCreateSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(80),
  imageUrl: publicHttpsUrlSchema.nullish(),
  url: tapDestinationUrlSchema.nullish(),
  /**
   * Makes the service page this on-call group instead of notifying its
   * owner's devices. The owner must belong to the group's team. `null`
   * (on update) goes back to notifying the owner.
   */
  oncallGroupId: oncallGroupIdSchema.nullish(),
});
export type ServiceCreateInput = z.infer<typeof serviceCreateSchema>;

export const serviceUpdateSchema = serviceCreateSchema
  .partial()
  .refine((input) => Object.keys(input).length > 0, "At least one field is required");
export type ServiceUpdateInput = z.infer<typeof serviceUpdateSchema>;

export interface ServiceDto {
  id: string;
  title: string;
  imageUrl: string | null;
  url: string | null;
  /** Available for tokens generated after encrypted token storage was enabled. */
  webhookUrl: string | null;
  createdAt: string;
  updatedAt: string;
  /** The on-call group this service pages; null when it notifies its owner. Absent on older servers. */
  oncallGroup?: ServiceOncallGroupDto | null;
  /** The latest request received on the webhook URL; null when none. Absent on older servers. */
  lastReceived?: ServiceReceivedDto | null;
  /** Who owns the service. Set on team listings only. */
  owner?: { userId: string; name: string };
  /** Whether the caller may edit, rotate or delete it. Set on team listings only. */
  manageable?: boolean;
}

/**
 * Service as returned to agent tokens by reads and updates. The webhook URL
 * embeds a credential, so it is only returned by create and rotate.
 */
export type AgentServiceDto = Omit<ServiceDto, "webhookUrl">;

/** Returned when a service is created or its token is rotated. */
export interface ServiceCreatedResponse {
  service: ServiceDto;
  /** Full webhook URL containing the plaintext token. */
  webhookUrl: string;
}

/**
 * Formats Hark recognises on a service's webhook URL. `hark` is Hark's own
 * JSON; `generic` is any other request, read on a best-effort basis.
 */
export const INBOUND_FORMATS = [
  "hark",
  "grafana",
  "alertmanager",
  "datadog",
  "sentry",
  "cloudwatch",
  "pagerduty",
  "generic",
] as const;
export type InboundFormat = (typeof INBOUND_FORMATS)[number];

/**
 * The custom payload to paste into Datadog's Webhooks integration, so Hark
 * can tell a recovery from a trigger and keep one page per monitor. The `$`
 * names are Datadog's template variables, filled in when it sends.
 */
export const DATADOG_PAYLOAD_TEMPLATE = `{
  "source": "datadog",
  "title": "$EVENT_TITLE",
  "body": "$EVENT_MSG",
  "alert_transition": "$ALERT_TRANSITION",
  "alert_type": "$ALERT_TYPE",
  "alert_id": "$ALERT_ID",
  "aggreg_key": "$AGGREG_KEY",
  "priority": "$ALERT_PRIORITY",
  "link": "$LINK",
  "event_type": "$EVENT_TYPE",
  "date": "$DATE",
  "id": "$ID",
  "org": {
    "id": "$ORG_ID",
    "name": "$ORG_NAME"
  }
}`;

/** `notify` reached the owner's devices; `trigger` and `resolve` acted on a page. */
export const SERVICE_RECEIVED_ACTIONS = ["notify", "trigger", "resolve"] as const;
export type ServiceReceivedAction = (typeof SERVICE_RECEIVED_ACTIONS)[number];

export const SERVICE_RECEIVED_OUTCOMES = [
  "delivered",
  "no_devices",
  "processing",
  "paged",
  "merged",
  "resolved",
  "ignored",
  "failed",
] as const;
export type ServiceReceivedOutcome = (typeof SERVICE_RECEIVED_OUTCOMES)[number];

/** One request Hark received on a service's webhook URL, and what it did with it. */
export interface ServiceReceivedDto {
  /** An event ID (`evt_…`) for notifications, an alert ID (`sal_…`) for paging requests. */
  id: string;
  at: string;
  format: InboundFormat;
  action: ServiceReceivedAction;
  title: string;
  outcome: ServiceReceivedOutcome;
  /** The page it opened, merged into or resolved; null for notifications. */
  pageId: string | null;
  /** `true` when the sending tool marked the request as a test. */
  test: boolean;
}

/** The on-call group a service pages, with its team. */
export interface ServiceOncallGroupDto {
  id: string;
  name: string;
  teamId: string;
  teamName: string;
}

// ---------------------------------------------------------------------------
// Webhook ingestion
// ---------------------------------------------------------------------------

const webhookCallbackSchema = z.object({
  url: publicHttpsUrlSchema,
  token: z.string().min(16).max(512),
});

const webhookResponseRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("approval"),
    expiresInSeconds: z.number().int().min(30).max(86_400).default(900),
    correlationId: z.string().trim().min(1).max(100).optional(),
    callback: webhookCallbackSchema.optional(),
  }),
  z.object({
    type: z.literal("yes_no"),
    expiresInSeconds: z.number().int().min(30).max(86_400).default(900),
    correlationId: z.string().trim().min(1).max(100).optional(),
    callback: webhookCallbackSchema.optional(),
  }),
  z.object({
    type: z.literal("text"),
    expiresInSeconds: z.number().int().min(30).max(86_400).default(900),
    correlationId: z.string().trim().min(1).max(100).optional(),
    callback: webhookCallbackSchema.optional(),
  }),
]);

export const webhookRequestSchema = z
  .object({
    body: notificationBodySchema,
    title: z.string().trim().min(1).max(80).optional(),
    imageUrl: publicHttpsUrlSchema.optional(),
    url: tapDestinationUrlSchema.optional(),
    deviceIds: z
      .array(z.string().trim().min(1).max(100))
      .min(1)
      .max(50)
      .transform((ids) => [...new Set(ids)].sort())
      .optional(),
    response: webhookResponseRequestSchema.optional(),
    // The fields below are additive and deliberately carry no defaults, so the
    // parsed output of a pre-existing request is byte-identical across deploys
    // and stored idempotency request hashes keep matching.
    project: projectNameSchema.optional(),
    summary: notificationSummarySchema.optional(),
    bodyFormat: notificationBodyFormatSchema.optional(),
    /** Opens this Hark web app on tap; `url`, when present, must share its origin. */
    appId: appIdSchema.optional(),
    /**
     * Pages this on-call group instead of notifying the owner's devices. The
     * service owner must belong to the group's team. Mutually exclusive with
     * `deviceIds` and `response`.
     */
    oncall: oncallGroupIdSchema.optional(),
    /** Page urgency with `oncall`: `high` (default) rings and escalates, `low` alerts once. */
    urgency: z.enum(ONCALL_PAGE_URGENCIES).optional(),
    /**
     * When the request pages a group: `resolve` closes the open page that has
     * the same `dedupKey` (or Idempotency-Key) instead of raising one.
     */
    action: z.enum(["trigger", "resolve"]).optional(),
    /** When the request pages a group: requests with the same key merge while a page is open. */
    dedupKey: z.string().trim().min(1).max(200).optional(),
  })
  .superRefine((value, context) => {
    // Interactive bodies become interaction prompts, whose limit is unchanged.
    if (value.response && value.body.length > INTERACTIVE_BODY_MAX_CHARS) {
      context.addIssue({
        code: "custom",
        path: ["body"],
        message: `Interactive notification bodies are limited to ${INTERACTIVE_BODY_MAX_CHARS} characters`,
      });
    }
  });
export type WebhookRequest = z.infer<typeof webhookRequestSchema>;

export type WebhookResponse =
  | {
      ok: true;
      eventId: string;
      delivered: number;
      response?: { status: "pending"; expiresAt: string };
      idempotent?: boolean;
      message?: string;
      /** Set when the request paged an on-call group (`eventId` then repeats it). */
      pageId?: string;
      /** `true` when the page merged into an open page with the same dedup key. */
      deduplicated?: boolean;
      /** The format Hark recognised; absent for Hark's own JSON on older servers. */
      format?: InboundFormat;
      /** What the request did. */
      action?: ServiceReceivedAction;
      /** With `action: "resolve"`: whether an open page was found and resolved. */
      resolved?: boolean;
    }
  | { ok: false; error: string; issues?: unknown; retryAfterSeconds?: number };

export interface EventDto {
  id: string;
  serviceId: string;
  serviceTitle: string;
  title: string;
  body: string;
  imageUrl: string | null;
  url: string | null;
  status: string;
  deliveredCount: number;
  error: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

/** Same prefixes as expo-server-sdk's `Expo.isExpoPushToken`, with a strict body. */
const expoPushTokenSchema = z
  .string()
  .max(400)
  .regex(/^(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/, "Must be an Expo push token");

/**
 * Critical Alerts permission as the app reports it. `unavailable` means the
 * build has no Critical Alerts entitlement (or the feature flag is off).
 */
export const CRITICAL_ALERT_STATES = [
  "authorized",
  "denied",
  "notDetermined",
  "unavailable",
] as const;
export const criticalAlertStateSchema = z.enum(CRITICAL_ALERT_STATES);
export type CriticalAlertState = z.infer<typeof criticalAlertStateSchema>;

export const deviceRegisterSchema = z.object({
  expoPushToken: expoPushTokenSchema,
  apnsToken: z.string().min(1).max(400).optional(),
  platform: z.literal("ios"),
  deviceName: z.string().trim().max(80).optional(),
  interactionSchemaVersion: z.literal(1).optional(),
  liveActivityInteractionVersion: z.literal(1).optional(),
  /** Critical Alerts permission; omitted by builds that predate it. */
  criticalAlerts: criticalAlertStateSchema.optional(),
  /** iOS app bundle identifier; omitted by legacy builds prior to dual-bundle support. */
  bundleId: z.string().trim().min(1).max(160).optional(),
});
export type DeviceRegisterInput = z.infer<typeof deviceRegisterSchema>;

export const deviceUnregisterSchema = z.object({
  expoPushToken: z.string().min(1).max(400),
});
export type DeviceUnregisterInput = z.infer<typeof deviceUnregisterSchema>;

/** The app reports permission changes (e.g. after the Critical Alerts prompt). */
export const deviceAlertSettingsSchema = z.strictObject({
  deviceId: z.string().min(1).max(100),
  criticalAlerts: criticalAlertStateSchema,
});
export type DeviceAlertSettingsInput = z.infer<typeof deviceAlertSettingsSchema>;

// ---------------------------------------------------------------------------
// Product analytics
// ---------------------------------------------------------------------------

export const CLIENT_ANALYTICS_EVENT_NAMES = [
  "page_view",
  "screen_view",
  "outbound_clicked",
  "auth_started",
  "auth_completed",
  "app_open",
  "notification_opened",
  "notification_permission_prompted",
  "notification_permission_resolved",
  "device_registration_started",
  "device_registration_completed",
  "onboarding_completed",
] as const;
export const clientAnalyticsEventNameSchema = z.enum(CLIENT_ANALYTICS_EVENT_NAMES);
export type ClientAnalyticsEventName = z.infer<typeof clientAnalyticsEventNameSchema>;

const analyticsIdentifierSchema = z.string().regex(/^[A-Za-z0-9_-]{16,80}$/);
const analyticsLabelSchema = z.string().trim().min(1).max(64);

export const clientAnalyticsEventSchema = z.object({
  eventId: analyticsIdentifierSchema,
  anonymousId: analyticsIdentifierSchema,
  sessionId: analyticsIdentifierSchema,
  surface: z.enum(["web", "ios"]),
  name: clientAnalyticsEventNameSchema,
  path: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/, "Path must not include a query or fragment")
    .optional(),
  outcome: z
    .enum(["granted", "denied", "undetermined", "registered", "failed", "cancelled", "success"])
    .optional(),
  properties: z
    .object({
      referrerHost: analyticsLabelSchema.optional(),
      source: analyticsLabelSchema.optional(),
      medium: analyticsLabelSchema.optional(),
      campaign: analyticsLabelSchema.optional(),
      content: analyticsLabelSchema.optional(),
      term: analyticsLabelSchema.optional(),
      destinationHost: analyticsLabelSchema.optional(),
      provider: z.enum(["apple", "google"]).optional(),
      appVersion: analyticsLabelSchema.optional(),
      appBuild: analyticsLabelSchema.optional(),
      permission: z.enum(["granted", "denied", "undetermined"]).optional(),
    })
    .strict()
    .optional(),
});
export type ClientAnalyticsEventInput = z.infer<typeof clientAnalyticsEventSchema>;

export const appleNativeTokenExchangeSchema = z.object({
  authorizationCode: z.string().min(1).max(4096),
  identityToken: z.string().min(1).max(8192),
  bundleId: z.string().trim().min(1).max(160).optional(),
});
export type AppleNativeTokenExchangeInput = z.infer<typeof appleNativeTokenExchangeSchema>;

export interface DeviceDto {
  id: string;
  platform: "ios";
  deviceName: string | null;
  active: boolean;
  liveActivitiesCapable: boolean;
  liveActivityTokenEnvironment: "sandbox" | "production" | null;
  liveActivityTokenUpdatedAt: string | null;
  interactiveLiveActivitiesCapable: boolean;
  /** Critical Alerts permission last reported by the app; null when unknown. */
  criticalAlerts?: CriticalAlertState | null;
  createdAt: string;
  lastSeenAt: string;
}

// ---------------------------------------------------------------------------
// Live Activities
// ---------------------------------------------------------------------------

export const LIVE_ACTIVITY_SCHEMA_VERSION = 1 as const;
export const LIVE_ACTIVITY_NAME = "HarkAgentActivity" as const;
export const LIVE_ACTIVITY_SYMBOLS = ["terminal", "code", "build", "success", "warning"] as const;
export const liveActivitySymbolSchema = z.enum(LIVE_ACTIVITY_SYMBOLS);
export type LiveActivitySymbol = z.infer<typeof liveActivitySymbolSchema>;
export const LIVE_ACTIVITY_PRIVACY_MODES = ["standard", "private"] as const;
export const liveActivityPrivacyModeSchema = z.enum(LIVE_ACTIVITY_PRIVACY_MODES);
export type LiveActivityPrivacyMode = z.infer<typeof liveActivityPrivacyModeSchema>;
/**
 * Widget layout variants. `style` stays optional in the props payload so
 * payloads written before the field existed keep validating, and app builds
 * that predate a value render their standard layout.
 */
export const LIVE_ACTIVITY_STYLES = [
  "standard",
  "ring",
  "hero",
  "terminal",
  "steps",
  "approval",
  "shell",
  "verdict",
  "signal",
] as const;
export const liveActivityStyleSchema = z.enum(LIVE_ACTIVITY_STYLES);
export type LiveActivityStyle = z.infer<typeof liveActivityStyleSchema>;
export const INTERACTIVE_LIVE_ACTIVITY_STYLES = ["approval", "shell", "verdict", "signal"] as const;
export const interactiveLiveActivityStyleSchema = z.enum(INTERACTIVE_LIVE_ACTIVITY_STYLES);
export type InteractiveLiveActivityStyle = z.infer<typeof interactiveLiveActivityStyleSchema>;
export const LIVE_ACTIVITY_DEFAULT_ACCENT_COLOR = "#5ED8B7" as const;
export const LIVE_ACTIVITY_DEFAULT_EXPIRES_IN_SECONDS = 28_800 as const;
export const LIVE_ACTIVITY_DEFAULT_STALE_AFTER_SECONDS = 14_400 as const;
export const liveActivityAccentColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Accent color must use #RRGGBB format");

export const liveActivityInteractionSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    kind: z.enum(["approval", "yes_no"]),
    prompt: z.string().trim().min(1).max(2000),
    primaryLabel: z.string().trim().min(1).max(24),
    secondaryLabel: z.string().trim().min(1).max(24),
    primaryAction: z.enum(["approve", "yes"]),
    secondaryAction: z.enum(["deny", "no"]),
    state: z.enum(["pending", "approved", "denied", "yes", "no", "expired", "canceled"]),
  })
  .superRefine((value, context) => {
    const valid =
      (value.kind === "approval" &&
        value.primaryAction === "approve" &&
        value.secondaryAction === "deny") ||
      (value.kind === "yes_no" && value.primaryAction === "yes" && value.secondaryAction === "no");
    if (!valid) {
      context.addIssue({
        code: "custom",
        path: ["primaryAction"],
        message: "Interaction actions must match the interaction kind",
      });
    }
  });
export type LiveActivityInteraction = z.infer<typeof liveActivityInteractionSchema>;

export const liveActivityPropsSchema = z
  .object({
    schemaVersion: z.literal(LIVE_ACTIVITY_SCHEMA_VERSION),
    activityId: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(80),
    status: z.string().trim().min(1).max(60),
    detail: z.string().trim().min(1).max(240).optional(),
    progress: z.number().min(0).max(1).optional(),
    updatedAt: z.iso.datetime(),
    symbol: liveActivitySymbolSchema,
    privacyMode: liveActivityPrivacyModeSchema,
    accentColor: liveActivityAccentColorSchema.optional(),
    style: liveActivityStyleSchema.optional(),
    interaction: liveActivityInteractionSchema.optional(),
  })
  .superRefine((value, context) => {
    if (
      (value.style === "approval" ||
        value.style === "shell" ||
        value.style === "verdict" ||
        value.style === "signal") &&
      !value.interaction
    ) {
      context.addIssue({
        code: "custom",
        path: ["interaction"],
        message: "Interactive Live Activity styles require an interaction",
      });
    }
  });
export type LiveActivityProps = z.infer<typeof liveActivityPropsSchema>;

const deviceIdsSchema = z
  .array(z.string().trim().min(1).max(100))
  .min(1)
  .max(50)
  .transform((ids) => [...new Set(ids)].sort())
  .optional();

export const liveActivityStartSchema = z
  .object({
    key: z.string().trim().min(1).max(100).optional(),
    /** End any Live Activity currently occupying a target device before starting. */
    replace: z.boolean().default(false),
    title: z.string().trim().min(1, "Title is required").max(80),
    status: z.string().trim().min(1, "Status is required").max(60),
    detail: z.string().trim().min(1).max(240).optional(),
    progress: z.number().min(0).max(1).optional(),
    symbol: liveActivitySymbolSchema.default("terminal"),
    privacyMode: liveActivityPrivacyModeSchema.default("standard"),
    accentColor: liveActivityAccentColorSchema.default(LIVE_ACTIVITY_DEFAULT_ACCENT_COLOR),
    style: liveActivityStyleSchema.default("standard"),
    deviceIds: deviceIdsSchema,
    expiresInSeconds: z
      .number()
      .int()
      .min(60)
      .max(28_800)
      .default(LIVE_ACTIVITY_DEFAULT_EXPIRES_IN_SECONDS),
    staleAfterSeconds: z
      .number()
      .int()
      .min(0)
      .max(28_800)
      .default(LIVE_ACTIVITY_DEFAULT_STALE_AFTER_SECONDS),
  })
  .superRefine((value, context) => {
    if (
      value.style === "approval" ||
      value.style === "shell" ||
      value.style === "verdict" ||
      value.style === "signal"
    ) {
      context.addIssue({
        code: "custom",
        path: ["style"],
        message: "Use an interaction with live_activity presentation for interactive styles",
      });
    }
  });
export type LiveActivityStartInput = z.infer<typeof liveActivityStartSchema>;

export const liveActivityUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    status: z.string().trim().min(1).max(60).optional(),
    detail: z.string().trim().min(1).max(240).nullable().optional(),
    progress: z.number().min(0).max(1).nullable().optional(),
    symbol: liveActivitySymbolSchema.optional(),
    privacyMode: liveActivityPrivacyModeSchema.optional(),
    accentColor: liveActivityAccentColorSchema.optional(),
    style: liveActivityStyleSchema.optional(),
    staleAfterSeconds: z.number().int().min(0).max(28_800).optional(),
    ifSequence: z.number().int().nonnegative().optional(),
  })
  .refine(
    (input) => Object.keys(input).some((key) => key !== "ifSequence"),
    "At least one activity field is required",
  )
  .superRefine((value, context) => {
    if (
      value.style === "approval" ||
      value.style === "shell" ||
      value.style === "verdict" ||
      value.style === "signal"
    ) {
      context.addIssue({
        code: "custom",
        path: ["style"],
        message: "Interactive styles are managed by interactive Live Activity requests",
      });
    }
  });
export type LiveActivityUpdateInput = z.infer<typeof liveActivityUpdateSchema>;

export const liveActivityEndSchema = z.object({
  status: z.string().trim().min(1).max(60).default("Complete"),
  detail: z.string().trim().min(1).max(240).nullable().optional(),
  progress: z.number().min(0).max(1).nullable().optional(),
  symbol: liveActivitySymbolSchema.default("success"),
  accentColor: liveActivityAccentColorSchema.optional(),
  dismissAfterSeconds: z.number().int().min(0).max(14_400).default(0),
  ifSequence: z.number().int().nonnegative().optional(),
});
export type LiveActivityEndInput = z.infer<typeof liveActivityEndSchema>;

export const apnsEnvironmentSchema = z.enum(["sandbox", "production"]);
export type ApnsEnvironment = z.infer<typeof apnsEnvironmentSchema>;

export const liveActivityPushToStartTokenSchema = z.object({
  deviceId: z.string().trim().min(1).max(100),
  pushToStartToken: z.string().regex(/^[a-fA-F0-9]{32,512}$/),
  environment: apnsEnvironmentSchema,
  schemaVersion: z.literal(LIVE_ACTIVITY_SCHEMA_VERSION),
});
export type LiveActivityPushToStartTokenInput = z.infer<typeof liveActivityPushToStartTokenSchema>;

export const liveActivityUpdateTokenSchema = z.object({
  deviceId: z.string().trim().min(1).max(100),
  updateToken: z.string().regex(/^[a-fA-F0-9]{32,512}$/),
  nativeActivityId: z.string().trim().min(1).max(200).optional(),
  activityId: z.string().trim().min(1).max(100).optional(),
  environment: apnsEnvironmentSchema,
  schemaVersion: z.literal(LIVE_ACTIVITY_SCHEMA_VERSION),
});
export type LiveActivityUpdateTokenInput = z.infer<typeof liveActivityUpdateTokenSchema>;

export const liveActivityBackgroundTokenSchema = z.object({
  deliveryId: z.string().trim().min(1).max(100),
  registrationToken: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  nativeActivityId: z.string().trim().min(1).max(200),
  updateToken: z.string().regex(/^[a-fA-F0-9]{32,512}$/),
});
export type LiveActivityBackgroundTokenInput = z.infer<typeof liveActivityBackgroundTokenSchema>;

export const LIVE_ACTIVITY_STATUSES = [
  "starting",
  "active",
  "partial",
  "failed",
  "ended",
  "expired",
] as const;
export type LiveActivityStatus = (typeof LIVE_ACTIVITY_STATUSES)[number];

export interface LiveActivityDto {
  id: string;
  key: string | null;
  props: LiveActivityProps;
  status: LiveActivityStatus;
  sequence: number;
  accepted: number;
  failed: number;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface InboxLiveActivityDto extends LiveActivityDto {
  sourceName: string;
  sourceImageUrl: string | null;
  /** Present when the activity can be associated with a project. */
  projectId?: string | null;
}

export interface LiveActivityMutationResponse {
  activity: LiveActivityDto;
  accepted: number;
  failed: number;
  /** Distinct blocking activities ended because the start requested `replace`. */
  replaced?: number;
  idempotent?: boolean;
  message?: string;
}

export type LiveActivityWebhookResponse =
  | {
      ok: true;
      activityId: string;
      sequence: number;
      status: LiveActivityStatus;
      accepted: number;
      failed: number;
      state: LiveActivityProps;
      expiresAt: string;
      staleAt: string | null;
      endedAt: string | null;
      /** Distinct blocking activities ended because the start requested `replace`. */
      replaced?: number;
      idempotent?: boolean;
      message?: string;
    }
  | {
      ok: false;
      error: string;
      code?: "ACTIVE_ACTIVITY_CONFLICT";
      activityId?: string;
      issues?: unknown;
      retryAfterSeconds?: number;
    };

// ---------------------------------------------------------------------------
// Agent access and interactions
// ---------------------------------------------------------------------------

export const API_TOKEN_SCOPES = [
  "notifications:send",
  "interactions:create",
  "interactions:read",
  "activities:read",
  "activities:write",
  "services:read",
  "services:write",
  "devices:read",
  "events:read",
  "apps:read",
  "apps:write",
  "devices:write",
  "inbox:read",
  "inbox:write",
  "billing:read",
  /**
   * Lists and revokes the account's other tokens. Never grants token
   * creation: an agent token cannot mint credentials, so a leaked token can
   * never escalate its own scopes or outlive its revocation.
   */
  "tokens:manage",
  "teams:read",
  "teams:write",
  "oncall:read",
  "oncall:write",
] as const;
export const apiTokenScopeSchema = z.enum(API_TOKEN_SCOPES);
export type ApiTokenScope = z.infer<typeof apiTokenScopeSchema>;

export const apiTokenCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  scopes: z.array(apiTokenScopeSchema).min(1).max(API_TOKEN_SCOPES.length),
  expiresAt: z.iso.datetime().nullable().optional(),
});
export type ApiTokenCreateInput = z.infer<typeof apiTokenCreateSchema>;

export interface ApiTokenDto {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiTokenScope[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  /**
   * `oauth` marks the grant behind a connected MCP/OAuth client. Revoking it
   * signs that client out (access and refresh tokens). Omitted by older
   * servers, which only had `token`.
   */
  kind?: ApiTokenKind;
  /** The connected OAuth client, for `kind: "oauth"`. */
  oauthClient?: { clientId: string; name: string } | null;
}

export const API_TOKEN_KINDS = ["token", "oauth"] as const;
export type ApiTokenKind = (typeof API_TOKEN_KINDS)[number];

/** Plain-language labels for consent screens and token pickers. */
export const API_TOKEN_SCOPE_DESCRIPTIONS: Record<
  ApiTokenScope,
  { label: string; description: string }
> = {
  "notifications:send": {
    label: "Send notifications",
    description: "Push notifications to your devices and withdraw them.",
  },
  "interactions:create": {
    label: "Ask questions",
    description: "Send approvals, yes/no questions, and reply prompts, and cancel them.",
  },
  "interactions:read": {
    label: "Read answers",
    description: "See your pending prompts and wait for your answers.",
  },
  "activities:read": {
    label: "Read Live Activities",
    description: "See the Live Activities it started.",
  },
  "activities:write": {
    label: "Run Live Activities",
    description: "Start, update, and end Live Activities on your Lock Screen.",
  },
  "services:read": {
    label: "Read webhook services",
    description: "List your webhook services (without their URLs).",
  },
  "services:write": {
    label: "Manage webhook services",
    description: "Create, edit, rotate, and delete webhook services.",
  },
  "devices:read": { label: "Read devices", description: "List your registered devices." },
  "devices:write": { label: "Remove devices", description: "Remove registered devices." },
  "events:read": {
    label: "Read history",
    description: "See webhook deliveries and your activity history.",
  },
  "apps:read": { label: "Read web apps", description: "List your Hark web apps." },
  "apps:write": {
    label: "Manage web apps",
    description: "Add, edit, move, and remove web apps, and revoke their sign-in.",
  },
  "inbox:read": { label: "Read your inbox", description: "Read notifications in your inbox." },
  "inbox:write": { label: "Mark inbox read", description: "Mark notifications read or unread." },
  "billing:read": { label: "Read your limits", description: "See your rate limits." },
  "tokens:manage": {
    label: "Manage API tokens",
    description: "List and revoke your API tokens and connected clients. It can never create one.",
  },
  "teams:read": { label: "Read teams", description: "See your teams, members, and invites." },
  "teams:write": {
    label: "Manage teams",
    description: "Create and rename teams, invite and remove members, and change roles.",
  },
  "oncall:read": {
    label: "Read on-call",
    description: "See on-call schedules, your shifts, and pages.",
  },
  "oncall:write": {
    label: "Page and manage on-call",
    description: "Page people, edit schedules and overrides, and resolve pages.",
  },
};

// ---------------------------------------------------------------------------
// OAuth and the remote MCP server
// ---------------------------------------------------------------------------

/** The MCP endpoint path; its absolute URL is the OAuth resource/audience. */
export const MCP_PATH = "/mcp" as const;

/** Lets an OAuth client refresh its access without asking again. */
export const OAUTH_OFFLINE_ACCESS_SCOPE = "offline_access" as const;

/** Every OAuth scope Hark issues: the API token scopes 1:1 plus `offline_access`. */
export const OAUTH_SCOPES = [...API_TOKEN_SCOPES, OAUTH_OFFLINE_ACCESS_SCOPE] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/**
 * Requested when a client asks for no scope: everything except
 * `tokens:manage`, which a client must request explicitly.
 */
export const OAUTH_DEFAULT_SCOPES: readonly OAuthScope[] = OAUTH_SCOPES.filter(
  (scope) => scope !== "tokens:manage",
);

/** A connected MCP/OAuth client as shown in the dashboard. */
export interface OAuthClientGrantDto {
  clientId: string;
  name: string;
  iconUrl: string | null;
  clientUri: string | null;
  /** Hosts the client redirects to after sign-in (for example `localhost`). */
  redirectHosts: string[];
  /** The scopes you granted, excluding `offline_access`. */
  scopes: ApiTokenScope[];
  /** Whether the client may refresh its access without asking again. */
  offlineAccess: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  /** The `kind: "oauth"` API token row that represents this grant. */
  tokenId: string | null;
}

export interface OAuthClientGrantListResponse {
  clients: OAuthClientGrantDto[];
}

export interface ApiTokenCreatedResponse {
  token: ApiTokenDto;
  /** Plaintext secret. It is returned once and is never persisted by Hark. */
  secret: string;
}

export const deviceAuthorizationStartSchema = z.object({
  clientName: z.string().trim().min(1, "Client name is required").max(80),
  scopes: z
    .array(apiTokenScopeSchema)
    .min(1)
    .max(API_TOKEN_SCOPES.length)
    .transform((scopes) => [...new Set(scopes)].sort()),
  expiresInSeconds: z.number().int().min(3600).max(31_536_000).default(7_776_000),
});
export type DeviceAuthorizationStartInput = z.infer<typeof deviceAuthorizationStartSchema>;

export interface DeviceAuthorizationStartResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceAuthorizationRequestDto {
  clientName: string;
  scopes: ApiTokenScope[];
  status: "pending" | "approved" | "denied" | "expired" | "consumed";
  userCode: string;
  expiresAt: string;
  tokenExpiresAt: string;
  /** When the request was started, so the approval page can show its age. */
  startedAt: string;
  /** Requester's user agent (truncated) and client IP with the last part masked. */
  requesterUserAgent: string | null;
  requesterIp: string | null;
}

export interface DeviceAuthorizationTokenResponse {
  accessToken: string;
  token: ApiTokenDto;
}

/** Kinds the classic create schema and webhooks accept (unchanged values). */
export const CLASSIC_INTERACTION_KINDS = ["approval", "yes_no", "reply"] as const;
export type ClassicInteractionKind = (typeof CLASSIC_INTERACTION_KINDS)[number];
/** Every kind a stored interaction can have; `choice` exists only on asks. */
export const INTERACTION_KINDS = ["approval", "yes_no", "reply", "choice"] as const;
export const interactionKindSchema = z.enum(INTERACTION_KINDS);
export type InteractionKind = z.infer<typeof interactionKindSchema>;

export const INTERACTION_STATUSES = [
  "pending",
  "approved",
  "denied",
  "yes",
  "no",
  "replied",
  "canceled",
  "expired",
  /** Asks only: a choice was made. */
  "answered",
  /** Asks only: the person needs more context before answering. */
  "more_context",
  /** Asks only: the person dismissed it without answering. */
  "dismissed",
] as const;
export const interactionStatusSchema = z.enum(INTERACTION_STATUSES);
export type InteractionStatus = z.infer<typeof interactionStatusSchema>;
export const INTERACTION_PRESENTATIONS = ["notification", "live_activity"] as const;
export const interactionPresentationSchema = z.enum(INTERACTION_PRESENTATIONS);
export type InteractionPresentation = z.infer<typeof interactionPresentationSchema>;

export const HARK_APPROVAL_CATEGORY_ID = "HARK_APPROVAL_V1" as const;
export const HARK_REPLY_CATEGORY_ID = "HARK_REPLY_V1" as const;
export const HARK_YES_NO_CATEGORY_ID = "HARK_YES_NO_V1" as const;
/** On-call page with Acknowledge / Escalate actions. */
export const HARK_PAGE_CATEGORY_ID = "HARK_PAGE_V1" as const;
export const HARK_ACKNOWLEDGE_ACTION_ID = "HARK_ACKNOWLEDGE" as const;
export const HARK_ESCALATE_ACTION_ID = "HARK_ESCALATE" as const;
/**
 * Alarm sound bundled in the iOS app for on-call pages. Builds without the
 * file fall back to the default sound, so the name is safe to send to any build.
 */
export const HARK_PAGE_SOUND = "hark-page.caf" as const;

export const HARK_PAGE_SOUNDS = [
  "classic",
  "beacon",
  "pager",
  "sonar",
  "radar",
  "klaxon",
  "chime_rise",
  "wind_chimes",
] as const;
export const harkPageSoundSchema = z.enum(HARK_PAGE_SOUNDS);
export type HarkPageSound = z.infer<typeof harkPageSoundSchema>;

export interface HarkPageSoundMeta {
  readonly id: HarkPageSound;
  readonly label: string;
  readonly description: string;
  readonly file: string;
}

export const HARK_PAGE_SOUND_CATALOG: readonly HarkPageSoundMeta[] = [
  {
    id: "classic",
    label: "Classic",
    description: "Original Sidetone pager tone",
    file: HARK_PAGE_SOUND,
  },
  {
    id: "beacon",
    label: "Beacon",
    description: "Rising two-tone glassy bell, gently escalating",
    file: "hark-beacon.caf",
  },
  {
    id: "pager",
    label: "Classic Pager",
    description: "Retro quad-beep burst",
    file: "hark-pager.caf",
  },
  {
    id: "sonar",
    label: "Sonar",
    description: "Resonant submarine ping with soft echo",
    file: "hark-sonar.caf",
  },
  {
    id: "radar",
    label: "Radar",
    description: "Rapid triple-pulse staccato triad",
    file: "hark-radar.caf",
  },
  {
    id: "klaxon",
    label: "Klaxon",
    description: "Heavy-sleeper dual-tone industrial sweep",
    file: "hark-klaxon.caf",
  },
  {
    id: "chime_rise",
    label: "Chime Rise",
    description: "Warm ascending glass arpeggio",
    file: "hark-chime-rise.caf",
  },
  {
    id: "wind_chimes",
    label: "Wind Chimes",
    description: "Cascading metallic tubular chimes",
    file: "hark-wind-chimes.caf",
  },
] as const;

const HARK_PAGE_SOUND_FILES: Record<HarkPageSound, string> = {
  classic: HARK_PAGE_SOUND,
  beacon: "hark-beacon.caf",
  pager: "hark-pager.caf",
  sonar: "hark-sonar.caf",
  radar: "hark-radar.caf",
  klaxon: "hark-klaxon.caf",
  chime_rise: "hark-chime-rise.caf",
  wind_chimes: "hark-wind-chimes.caf",
};

/** Returns the bundled `.caf` filename for a page sound key, falling back to `HARK_PAGE_SOUND`. */
export function harkPageSoundFile(sound: string | null | undefined): string {
  if (sound && Object.hasOwn(HARK_PAGE_SOUND_FILES, sound)) {
    return HARK_PAGE_SOUND_FILES[sound as HarkPageSound];
  }
  return HARK_PAGE_SOUND;
}
export const HARK_APPROVE_ACTION_ID = "HARK_APPROVE" as const;
export const HARK_DENY_ACTION_ID = "HARK_DENY" as const;
export const HARK_REPLY_ACTION_ID = "HARK_REPLY" as const;
export const HARK_YES_ACTION_ID = "HARK_YES" as const;
export const HARK_NO_ACTION_ID = "HARK_NO" as const;

const interactionActionLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .refine(
    (value) =>
      Array.from(value).every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      }),
    "Action labels must be a single line",
  );

export const interactionCreateSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(80),
    prompt: z.string().trim().min(1, "Prompt is required").max(2000),
    kind: z.enum(CLASSIC_INTERACTION_KINDS),
    imageUrl: publicHttpsUrlSchema.optional(),
    url: tapDestinationUrlSchema.optional(),
    deviceIds: z
      .array(z.string().trim().min(1).max(100))
      .min(1)
      .max(50)
      .transform((ids) => [...new Set(ids)].sort())
      .optional(),
    expiresInSeconds: z.number().int().min(30).max(86_400).default(900),
    presentation: interactionPresentationSchema.optional(),
    style: interactiveLiveActivityStyleSchema.optional(),
    primaryLabel: interactionActionLabelSchema.optional(),
    secondaryLabel: interactionActionLabelSchema.optional(),
  })
  .superRefine((value, context) => {
    const presentation = value.presentation ?? "notification";
    if (presentation === "live_activity" && value.kind === "reply") {
      context.addIssue({
        code: "custom",
        path: ["kind"],
        message: "Live Activity interactions support approval or yes_no responses",
      });
    }
    if (presentation === "live_activity" && value.expiresInSeconds > 28_800) {
      context.addIssue({
        code: "custom",
        path: ["expiresInSeconds"],
        message: "Live Activity interactions expire within 8 hours",
      });
    }
    if (presentation === "live_activity" && value.prompt.length > 240) {
      context.addIssue({
        code: "custom",
        path: ["prompt"],
        message: "Live Activity interaction prompts are limited to 240 characters",
      });
    }
    if (
      presentation === "live_activity" &&
      (value.imageUrl !== undefined || value.url !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: [value.imageUrl !== undefined ? "imageUrl" : "url"],
        message: "Live Activity interactions do not support imageUrl or url",
      });
    }
    if (
      presentation !== "live_activity" &&
      (value.primaryLabel !== undefined || value.secondaryLabel !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["presentation"],
        message: "Custom action labels require live_activity presentation",
      });
    }
    if (presentation !== "live_activity" && value.style !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["style"],
        message: "Interactive Live Activity styles require live_activity presentation",
      });
    }
  });
export type InteractionCreateInput = z.infer<typeof interactionCreateSchema>;

const interactionResponseDeviceId = z.string().trim().min(1).max(100).optional();
const interactionResponseDigest = z.string().regex(/^[a-f0-9]{64}$/);
/** A note sent with an ask's answer; the server refuses notes on classic prompts. */
const interactionResponseNote = z.string().trim().min(1).max(2_000).optional();

/**
 * What a signed-in device sends to answer. Classic prompts accept approve/deny,
 * yes/no and reply without a note; asks also accept a note, `choose`,
 * `more_context` and `dismiss` (the server checks which fit the kind).
 */
export const interactionResponseSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["approve", "deny"]),
    deviceId: interactionResponseDeviceId,
    actionDigest: interactionResponseDigest,
    note: interactionResponseNote,
  }),
  z.object({
    action: z.enum(["yes", "no"]),
    deviceId: interactionResponseDeviceId,
    actionDigest: interactionResponseDigest,
    note: interactionResponseNote,
  }),
  z.object({
    action: z.literal("reply"),
    response: z.string().trim().min(1, "Reply is required").max(4000),
    deviceId: interactionResponseDeviceId,
    actionDigest: interactionResponseDigest,
  }),
  z.object({
    action: z.literal("choose"),
    options: z.array(z.string().trim().min(1).max(80)).min(1).max(8),
    deviceId: interactionResponseDeviceId,
    actionDigest: interactionResponseDigest,
    note: interactionResponseNote,
  }),
  z.object({
    action: z.literal("more_context"),
    deviceId: interactionResponseDeviceId,
    actionDigest: interactionResponseDigest,
    note: interactionResponseNote,
  }),
  z.object({
    action: z.literal("dismiss"),
    deviceId: interactionResponseDeviceId,
    actionDigest: interactionResponseDigest,
  }),
]);
export type InteractionResponseInput = z.infer<typeof interactionResponseSchema>;

export const interactionCredentialResponseSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["approve", "deny", "yes", "no"]),
    deviceId: z.string().trim().min(1).max(100),
    responseToken: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  }),
  z.object({
    action: z.literal("reply"),
    response: z.string().trim().min(1).max(4000),
    deviceId: z.string().trim().min(1).max(100),
    responseToken: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  }),
]);
export type InteractionCredentialResponseInput = z.infer<
  typeof interactionCredentialResponseSchema
>;

export const liveActivityInteractionResponseSchema = z.object({
  action: z.enum(["approve", "deny", "yes", "no"]),
  deviceId: z.string().trim().min(1).max(100),
  deliveryId: z.string().trim().min(1).max(100),
  credential: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
});
export type LiveActivityInteractionResponseInput = z.infer<
  typeof liveActivityInteractionResponseSchema
>;

export interface InteractionDto {
  id: string;
  title: string;
  prompt: string;
  kind: InteractionKind;
  presentation: InteractionPresentation;
  status: InteractionStatus;
  choices: string[];
  response: string | null;
  imageUrl: string | null;
  url: string | null;
  actionDigest: string;
  primaryLabel: string | null;
  secondaryLabel: string | null;
  accepted: number;
  respondingDeviceId: string | null;
  expiresAt: string;
  createdAt: string;
  respondedAt: string | null;
  canceledAt: string | null;
  /** Present on asks (`POST /api/agent/asks`); classic prompts and older servers omit it. */
  ask?: AskDetailsDto;
}

export interface InboxInteractionDto extends InteractionDto {
  sourceName: string;
  sourceImageUrl: string | null;
  /** Present for project asks and webhook interactions created from a project notification. */
  projectId?: string | null;
  /** Display name of the linked project when present. */
  projectName?: string | null;
}

export const INBOX_ACTIVITY_KINDS = ["notification", "live_activity", "response"] as const;
export type InboxActivityKind = (typeof INBOX_ACTIVITY_KINDS)[number];

export interface InboxActivityDto {
  id: string;
  kind: InboxActivityKind;
  sourceName: string;
  sourceImageUrl: string | null;
  title: string;
  detail: string | null;
  url: string | null;
  result: string | null;
  createdAt: string;
  /** The ask's interaction id on response rows of asks; absent elsewhere and on older servers. */
  askId?: string | null;
}

export interface InboxActivityPageDto {
  items: InboxActivityDto[];
  page: number;
  pageSize: number;
  total: number;
}

export interface InteractionCreateResponse {
  interaction: InteractionDto;
  /** Requests accepted by Expo or APNs, depending on presentation; not proof of device display. */
  accepted: number;
  idempotent?: boolean;
  liveActivityId?: string;
  message?: string;
}

// ---------------------------------------------------------------------------
// Asks: richer prompts created with `POST /api/agent/asks` (stored as
// interactions with format "ask"; classic prompts above are unchanged)
// ---------------------------------------------------------------------------

export const ASK_KINDS = ["choice", "yes_no", "approval", "reply"] as const;
export type AskKind = (typeof ASK_KINDS)[number];
export const ASK_PRIORITIES = ["now", "soon", "later"] as const;
export type AskPriority = (typeof ASK_PRIORITIES)[number];
export const ASK_CANCEL_REASONS = ["withdrawn", "replaced"] as const;
export type AskCancelReason = (typeof ASK_CANCEL_REASONS)[number];
export const ASK_ATTACHMENT_KINDS = ["image", "video", "pdf", "text", "file"] as const;
export type AskAttachmentKind = (typeof ASK_ATTACHMENT_KINDS)[number];

export const ASK_LIMITS = {
  promptChars: 500,
  bodyChars: 8_000,
  bodyBytes: 16_384,
  optionsMin: 2,
  optionsMax: 8,
  optionLabelChars: 80,
  optionDetailChars: 200,
  attachments: 10,
  captionChars: 200,
  links: 5,
  linkTitleChars: 80,
  noteChars: 2_000,
  replyChars: 4_000,
  withdrawReasonChars: 200,
  expiresInSecondsMin: 60,
  expiresInSecondsDefault: 86_400,
  expiresInSecondsMax: 604_800,
  fileBytes: 52_428_800, // 50 MiB
} as const;

/** Applied by the route when the request leaves it out (never a zod default). */
export const ASK_DEFAULT_PRIORITY: AskPriority = "soon";

export const ASK_EVENT_NAME = "ask.closed" as const;
export const MCP_EVENTS_EXTENSION = "io.modelcontextprotocol/events" as const;
export const MCP_EVENTS_SUBSCRIPTION_META = "io.modelcontextprotocol/subscriptionId" as const;
/** Prefix of the short-lived, upload-only credential `asks_upload_token` issues. */
export const ASK_UPLOAD_TOKEN_PREFIX = "hark_upl_" as const;

/** Every code point is printable: at least U+0020 and not U+007F. */
export function noControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) as number;
    if (code < 32 || code === 127) return false;
  }
  return true;
}

/** An http(s) URL without a user name or password. */
export function isPlainWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

/**
 * Multi-line agent text (an ask's prompt): what sanitizeDisplayText strips
 * (C0/C1 controls, bidi embeddings, overrides and isolates, zero-width
 * characters) except line breaks and tabs, which it keeps. Lines stay as they
 * are; the whole is trimmed.
 */
export function sanitizeMultilineText(value: string): string {
  let result = "";
  for (const character of value.replace(/\r\n?/g, "\n")) {
    const code = character.codePointAt(0) as number;
    if (code === 0x0a || code === 0x09) result += character;
    else if (code === 0x85) result += "\n";
    else if (!isInvisibleOrControl(code)) result += character;
  }
  return result.trim();
}

/** Bidi embeddings, overrides and isolates, and the BOM: they can make shown text differ from what it says. */
function isBidiControl(code: number): boolean {
  return (
    (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069) || code === 0xfeff
  );
}

/**
 * An ask's Markdown body: bidi controls removed everywhere (code included),
 * so what the person reads is the text's logical order. Zero-width joiners
 * stay: emoji sequences need them.
 */
export function stripBidiControls(value: string): string {
  let result = "";
  for (const character of value) {
    if (!isBidiControl(character.codePointAt(0) as number)) result += character;
  }
  return result;
}

/** One line of display text: no control characters; sanitized with sanitizeDisplayText. */
const askLine = (max: number) =>
  z
    .string()
    .refine(noControlCharacters, "Must be a single line")
    .overwrite(sanitizeDisplayText)
    .min(1)
    .max(max);

export const askOptionSchema = z.object({
  label: askLine(ASK_LIMITS.optionLabelChars),
  /** Shown under the label; cleaned like it (line breaks become spaces). */
  detail: z
    .string()
    .overwrite(sanitizeDisplayText)
    .min(1)
    .max(ASK_LIMITS.optionDetailChars)
    .optional(),
  recommended: z.boolean().optional(),
});
export type AskOption = z.infer<typeof askOptionSchema>;

export const askAttachmentRefSchema = z.object({
  uploadId: z.string().regex(/^upl_[A-Za-z0-9_-]{16}$/),
  /** Shown under the thumbnail or as the file row's title; cleaned like a label. */
  caption: z.string().overwrite(sanitizeDisplayText).min(1).max(ASK_LIMITS.captionChars).optional(),
});
export type AskAttachmentRef = z.infer<typeof askAttachmentRefSchema>;

export const askLinkSchema = z.object({
  title: askLine(ASK_LIMITS.linkTitleChars),
  url: z
    .url()
    .max(2048)
    .refine(isPlainWebUrl, "Links must be http or https, without a user name or password"),
});
export type AskLink = z.infer<typeof askLinkSchema>;

export const ASK_SESSION_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

export const askContextSchema = z.object({
  sessionId: z.string().regex(ASK_SESSION_ID_PATTERN).optional(),
  sessionTitle: askLine(120).optional(),
  client: askLine(60).optional(),
  repo: askLine(100).optional(),
  branch: askLine(200).optional(),
  model: askLine(100).optional(),
  machine: askLine(64).optional(),
  directory: askLine(500).optional(),
});
export type AskContext = z.infer<typeof askContextSchema>;

/** The kind an ask resolves to: `kind`, else choice with options, else reply. */
export function resolveAskKind(value: {
  kind?: AskKind | undefined;
  options?: unknown[] | undefined;
}): AskKind {
  return value.kind ?? (value.options ? "choice" : "reply");
}

/**
 * Create input for `POST /api/agent/asks`. No field has a zod default: the
 * route applies defaults, so a request's parsed output (and its stored
 * idempotency hash) never changes when a default does.
 */
export const askCreateSchema = z
  .object({
    title: askLine(80),
    prompt: z.string().overwrite(sanitizeMultilineText).min(1).max(ASK_LIMITS.promptChars),
    body: z
      .string()
      .overwrite(stripBidiControls)
      .trim()
      .min(1)
      .max(ASK_LIMITS.bodyChars)
      .refine(
        (value) => utf8ByteLength(value) <= ASK_LIMITS.bodyBytes,
        `body must be at most ${ASK_LIMITS.bodyBytes} bytes of UTF-8`,
      )
      .optional(),
    kind: z.enum(ASK_KINDS).optional(),
    options: z
      .array(askOptionSchema)
      .min(ASK_LIMITS.optionsMin)
      .max(ASK_LIMITS.optionsMax)
      .optional(),
    multiple: z.boolean().optional(),
    /** Same 24-character limit as classic labels, but sanitized like every ask line. */
    primaryLabel: askLine(24).optional(),
    secondaryLabel: askLine(24).optional(),
    priority: z.enum(ASK_PRIORITIES).optional(),
    /** Optional project bucket; when omitted, derived from `context.repo` if present. */
    project: projectNameSchema.optional(),
    /** Optional public https icon URL shown on the push notification and ask card. */
    imageUrl: publicHttpsUrlSchema.optional(),
    attachments: z.array(askAttachmentRefSchema).max(ASK_LIMITS.attachments).optional(),
    links: z.array(askLinkSchema).max(ASK_LIMITS.links).optional(),
    context: askContextSchema.optional(),
    replaces: z
      .string()
      .regex(/^int_[A-Za-z0-9_-]{16}$/)
      .optional(),
    expiresInSeconds: z
      .number()
      .int()
      .min(ASK_LIMITS.expiresInSecondsMin)
      .max(ASK_LIMITS.expiresInSecondsMax)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const kind = resolveAskKind(value);
    if (kind === "choice" && !value.options) {
      context.addIssue({
        code: "custom",
        path: ["options"],
        message: "A choice needs 2 to 8 options",
      });
    }
    if (kind !== "choice" && value.options) {
      context.addIssue({
        code: "custom",
        path: ["options"],
        message: "options are only for kind choice",
      });
    }
    if (value.options) {
      // NFC first, so two labels that only differ in composition can't look identical.
      const labels = value.options.map((option) => option.label.normalize("NFC").toLowerCase());
      if (new Set(labels).size !== labels.length) {
        context.addIssue({
          code: "custom",
          path: ["options"],
          message: "Option labels must be different",
        });
      }
    }
    if (kind !== "choice" && value.multiple !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["multiple"],
        message: "multiple is only for kind choice",
      });
    }
    if (
      kind === "choice" &&
      value.multiple !== true &&
      (value.options ?? []).filter((option) => option.recommended === true).length > 1
    ) {
      context.addIssue({
        code: "custom",
        path: ["options"],
        message: "Recommend at most one option, or set multiple",
      });
    }
    if (kind !== "yes_no" && kind !== "approval") {
      for (const key of ["primaryLabel", "secondaryLabel"] as const) {
        if (value[key] !== undefined) {
          context.addIssue({
            code: "custom",
            path: [key],
            message: "Custom labels are only for yes_no and approval",
          });
        }
      }
    }
    if (value.attachments) {
      const ids = value.attachments.map((attachment) => attachment.uploadId);
      if (new Set(ids).size !== ids.length) {
        context.addIssue({
          code: "custom",
          path: ["attachments"],
          message: "Attach each upload once",
        });
      }
    }
  });
export type AskCreateInput = z.infer<typeof askCreateSchema>;

export const askWithdrawSchema = z.object({
  reason: askLine(ASK_LIMITS.withdrawReasonChars).optional(),
});
export type AskWithdrawInput = z.infer<typeof askWithdrawSchema>;

/** The answer an ask stored, as agents read it. */
export type AskAnswer =
  | { type: "options"; options: string[]; recommended: boolean; note?: string }
  | { type: "yes" | "no" | "approve" | "deny"; label: string; note?: string }
  | { type: "text"; text: string }
  | { type: "more_context"; note?: string }
  | { type: "dismissed" };

export interface AskOptionDto {
  label: string;
  detail: string | null;
  recommended: boolean;
}
export interface AskLinkDto {
  title: string;
  url: string;
}
export interface AskContextDto {
  sessionId: string | null;
  sessionTitle: string | null;
  client: string | null;
  repo: string | null;
  branch: string | null;
  model: string | null;
  machine: string | null;
  directory: string | null;
}
export interface AskAttachmentDto {
  /** att_… */
  id: string;
  name: string;
  caption: string | null;
  kind: AskAttachmentKind;
  /** As served. */
  contentType: string;
  /** Bytes. */
  size: number;
  /** API path to GET with the session cookie; null once deleted (30 days after the ask closed). */
  path: string | null;
}
export interface AskDetailsDto {
  priority: AskPriority;
  body: string | null;
  /** [] unless kind is choice. */
  options: AskOptionDto[];
  multiple: boolean;
  attachments: AskAttachmentDto[];
  links: AskLinkDto[];
  context: AskContextDto | null;
  answer: AskAnswer | null;
  closedAt: string | null;
  cancelReason: AskCancelReason | null;
  withdrawReason: string | null;
  replacesId: string | null;
  replacedById: string | null;
}

/** What agents read (GET/LIST/WAIT/WITHDRAW on /api/agent/asks). */
export interface AskDto {
  id: string;
  status: InteractionStatus;
  kind: AskKind;
  title: string;
  priority: AskPriority;
  createdAt: string;
  expiresAt: string;
  closedAt: string | null;
  answer: AskAnswer | null;
  message: string;
  projectId: string | null;
  projectName: string | null;
  imageUrl: string | null;
  replacesId: string | null;
  replacedById: string | null;
  accepted: number;
}

export interface AskProjectSummaryDto {
  /** Null represents asks not filed under any project. */
  projectId: string | null;
  name: string;
  openCount: number;
}

export interface AskSessionListDto {
  asks: InboxInteractionDto[];
  projects: AskProjectSummaryDto[];
}

export interface AskCreateResponse {
  ask: AskDto;
  accepted: number;
  idempotent?: boolean;
  /** Why nothing was pushed, e.g. "No active iOS devices are registered for this account." */
  delivery?: string;
  /** How to get the answer without blocking. */
  wake: { event: typeof ASK_EVENT_NAME; arguments: { askId: string } };
}

export interface AskWithdrawResponse {
  ask: AskDto;
  changed: boolean;
}

/** `answer` values in an `ask.closed` event's payload. */
export const ASK_EVENT_ANSWERS = [
  "options",
  "yes",
  "no",
  "approve",
  "deny",
  "text",
  "more_context",
  "dismissed",
  "none",
] as const;
export type AskEventAnswer = (typeof ASK_EVENT_ANSWERS)[number];

/**
 * The minimal `ask.closed` payload: no free text at all (no title, answer,
 * note or body); agents read those with asks_get.
 */
export interface AskClosedEventData {
  askId: string;
  status: Exclude<InteractionStatus, "pending">;
  answer: AskEventAnswer;
  /** Omitted when the ask has no session. */
  sessionId?: string;
  closedAt: string;
}

/** What `askMessage` needs from an ask. */
export interface AskMessageInput {
  id: string;
  status: InteractionStatus;
  /** Words a typed reply by what the ask asked for (a reply to an approval is not an approval). */
  kind?: AskKind;
  expiresAt: string;
  answer: AskAnswer | null;
  cancelReason: AskCancelReason | null;
  withdrawReason: string | null;
  replacedById: string | null;
}

const ASK_DEFAULT_ANSWER_LABELS = {
  yes: "Yes",
  no: "No",
  approve: "Approve",
  deny: "Deny",
} as const;

const ASK_STATUS_ANSWER_TYPES: Partial<
  Record<InteractionStatus, keyof typeof ASK_DEFAULT_ANSWER_LABELS>
> = { yes: "yes", no: "no", approved: "approve", denied: "deny" };

function quoted(value: string): string {
  return `"${value}"`;
}

function quotedList(values: readonly string[]): string {
  const items = values.map(quoted);
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function noteSentence(note: string | undefined): string {
  return note ? ` Their note: ${quoted(note)}` : "";
}

/**
 * The sentence an agent reads about an ask (`AskDto.message`): what happened
 * and what to do next. User text is inserted as is, in straight quotes.
 */
export function askMessage(ask: AskMessageInput): string {
  const answer = ask.answer;
  switch (ask.status) {
    case "pending":
      return `Waiting for the user's answer. It expires at ${ask.expiresAt}.`;
    case "answered": {
      const options = answer?.type === "options" ? answer.options : [];
      const recommended =
        answer?.type === "options" && answer.recommended
          ? options.length > 1
            ? " (your recommendations)"
            : " (your recommendation)"
          : "";
      const note = answer?.type === "options" ? answer.note : undefined;
      return `The user chose ${quotedList(options)}${recommended}.${noteSentence(note)}`;
    }
    case "yes":
    case "no":
    case "approved":
    case "denied": {
      const fallback = ASK_STATUS_ANSWER_TYPES[ask.status] ?? "yes";
      const type =
        answer &&
        (answer.type === "yes" ||
          answer.type === "no" ||
          answer.type === "approve" ||
          answer.type === "deny")
          ? answer
          : { type: fallback, label: ASK_DEFAULT_ANSWER_LABELS[fallback], note: undefined };
      const custom = type.label !== ASK_DEFAULT_ANSWER_LABELS[type.type] ? ` (${type.type})` : "";
      return `The user answered ${quoted(type.label)}${custom}.${noteSentence(type.note)}`;
    }
    case "replied": {
      // Any ask can be answered in words (the lock screen's Reply, older apps). That is never the
      // approval, yes or option the ask asked for, however it is worded.
      const text = quoted(answer?.type === "text" ? answer.text : "");
      if (ask.kind === "approval") {
        return `The user replied in words instead of approving: ${text}. A reply is not an approval, even if it sounds like one: don't do what you asked about on the strength of it. If you still need their approval, ask again with kind approval.`;
      }
      if (ask.kind === "yes_no") {
        return `The user replied in words instead of answering yes or no: ${text}. Treat it as their comment, not as a yes; if you need a yes, ask again.`;
      }
      if (ask.kind === "choice") {
        return `The user replied in words instead of picking an option: ${text}. Read it as their answer; no option was chosen.`;
      }
      return `The user replied: ${text}`;
    }
    case "more_context": {
      const note = answer?.type === "more_context" ? answer.note : undefined;
      return `The user needs more context before answering.${noteSentence(note)} Explain what this is about, what each option leads to and what you recommend, then ask again with replaces: ${quoted(ask.id)}.`;
    }
    case "dismissed":
      return "The user dismissed this ask without answering. Don't wait on it: use your judgment, or drop it.";
    case "expired":
      return `Nobody answered before it expired at ${ask.expiresAt}. Decide without it, or ask again if it still matters.`;
    case "canceled":
      if (ask.cancelReason === "replaced") {
        return ask.replacedById
          ? `You replaced this ask with ${ask.replacedById}.`
          : "You replaced this ask.";
      }
      return ask.withdrawReason
        ? `You withdrew this ask: ${quoted(ask.withdrawReason)}.`
        : "You withdrew this ask.";
  }
}

// ---------------------------------------------------------------------------
// Ask uploads (files the agent's sidetone streams to Hark before the ask)
// ---------------------------------------------------------------------------

/** Display name of an upload: the basename with slashes as "_" and controls removed. */
export function sanitizeUploadName(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) as number;
    if (character === "/" || character === "\\") result += "_";
    else if (!isInvisibleOrControl(code)) result += character;
  }
  return result.trim();
}

export const uploadCreateSchema = z.object({
  /** Basename; slashes become "_", controls are stripped. */
  name: z
    .string()
    .trim()
    .overwrite(sanitizeUploadName)
    .min(1)
    .max(255)
    .refine((value) => value !== "." && value !== "..", "Name the file, not a folder"),
  size: z.number().int().min(1).max(ASK_LIMITS.fileBytes),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  contentType: z.string().trim().max(255).optional(),
  context: askContextSchema.optional(),
});
export type UploadCreateInput = z.infer<typeof uploadCreateSchema>;

export interface UploadDto {
  id: string;
  name: string;
  size: number;
  sha256: string;
  status: "pending" | "ready";
  kind: AskAttachmentKind | null;
  contentType: string | null;
  /** Unattached uploads are deleted at this time. */
  expiresAt: string;
  reused: boolean;
}

export interface UploadCreateResponse {
  upload: UploadDto;
  needsContent: boolean;
}

export interface UploadTokenResponse {
  /** hark_upl_… */
  uploadToken: string;
  expiresAt: string;
  maxFiles: number;
  maxBytes: number;
  maxFileBytes: number;
  /** Exactly what to run, with the files appended. Always starts with HARK_API_URL=<this server's origin>. */
  command: string;
}

// ---------------------------------------------------------------------------
// Agent notifications (one-shot pushes sent with an API token)
// ---------------------------------------------------------------------------

export const agentNotificationCreateSchema = z.object({
  body: notificationBodySchema,
  title: z.string().trim().min(1).max(80).default("Sidetone"),
  imageUrl: publicHttpsUrlSchema.optional(),
  url: tapDestinationUrlSchema.optional(),
  deviceIds: z
    .array(z.string().trim().min(1).max(100))
    .min(1)
    .max(50)
    .transform((ids) => [...new Set(ids)].sort())
    .optional(),
  // Additive fields without defaults: old request hashes must stay stable.
  project: projectNameSchema.optional(),
  summary: notificationSummarySchema.optional(),
  bodyFormat: notificationBodyFormatSchema.optional(),
  /** Opens this Hark web app on tap; `url`, when present, must share its origin. */
  appId: appIdSchema.optional(),
  /**
   * Pages this on-call group instead of notifying the token owner's devices.
   * The owner must belong to the group's team. Cannot be combined with
   * `deviceIds`; the response is then an `OncallPageCreateResponse`.
   */
  oncall: oncallGroupIdSchema.optional(),
  /** Page urgency with `oncall`: `high` (default) rings and escalates, `low` alerts once. */
  urgency: z.enum(ONCALL_PAGE_URGENCIES).optional(),
});
export type AgentNotificationCreateInput = z.infer<typeof agentNotificationCreateSchema>;

export interface AgentNotificationDto {
  id: string;
  title: string;
  body: string;
  imageUrl: string | null;
  url: string | null;
  createdAt: string;
  /** Present on servers with project support; older servers omit them. */
  projectId?: string | null;
  summary?: string | null;
  bodyFormat?: NotificationBodyFormat;
  appId?: string | null;
}

export interface AgentNotificationCreateResponse {
  notification: AgentNotificationDto;
  /** Number of notification requests accepted by Expo, not proof of device delivery. */
  accepted: number;
  idempotent?: boolean;
  message?: string;
}

/**
 * Result of withdrawing an agent notification: a silent background command
 * removes it from Notification Center and the inbox marks it read.
 */
export interface AgentNotificationWithdrawResponse {
  ok: true;
  notificationId: string;
  /** `withdraw_partial` when only some active devices accepted the command. */
  status: "withdrawn" | "withdraw_partial";
  /** Silent commands accepted by Expo, not proof of removal on a device. */
  accepted: number;
}

// ---------------------------------------------------------------------------
// Web apps (full-screen web views signed in with a Hark pass)
// ---------------------------------------------------------------------------

export const APP_NAME_MAX_CHARS = 40 as const;
export const MAX_APPS_PER_ACCOUNT = 100 as const;
/** Lifetime of a signed Hark pass. Apps exchange it for their own session. */
export const APP_PASS_TTL_SECONDS = 120 as const;
/** JWT `typ` header of a Hark pass, so it cannot be confused with other JWTs. */
export const APP_PASS_JWT_TYPE = "hark-pass+jwt" as const;
export const APP_PASS_ALGORITHM = "ES256" as const;
/** JWKS path served from the Hark origin (the pass `iss`). */
export const APP_PASS_JWKS_PATH = "/.well-known/jwks.json" as const;

export const appNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(APP_NAME_MAX_CHARS)
  .refine(
    (value) =>
      Array.from(value).every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && code !== 127;
      }),
    "App names must be a single line",
  );

export const appCreateSchema = z.object({
  name: appNameSchema,
  url: appUrlSchema,
  iconUrl: publicHttpsUrlSchema.optional(),
  project: projectNameSchema.optional(),
  /** Adds the app to this team (caller must be a member) instead of the caller's own apps. */
  teamId: teamIdSchema.optional(),
});

/** Moves a personal app into a team, or (`null`) back to the caller's own apps. */
export const appShareSchema = z.strictObject({
  teamId: teamIdSchema.nullable(),
  /** Notifies every other team member that the app was added. Defaults to true. */
  notify: z.boolean().optional(),
});
export type AppShareInput = z.infer<typeof appShareSchema>;
export type AppCreateInput = z.infer<typeof appCreateSchema>;

/** Looks a site up before it is added as an app. */
export const appPreviewSchema = z.strictObject({ url: appUrlSchema });
/** What Hark read from the site; either may be null when the site does not say. */
export interface AppPreviewDto {
  name: string | null;
  iconUrl: string | null;
}

/** Owner-controlled sharing preferences; the pairwise Hark ID is always shared. */
export const appSharingSchema = z.object({
  shareName: z.boolean().optional(),
  shareEmail: z.boolean().optional(),
});
export type AppSharingInput = z.infer<typeof appSharingSchema>;

/**
 * Agent-editable app metadata. Sharing preferences and sign-in consent are
 * deliberately absent: they are owner privacy decisions made on the phone.
 * Moving the URL to a different origin clears consent, so the owner approves
 * the new site before it receives a pass.
 */
export const appUpdateSchema = z
  .strictObject({
    name: appNameSchema.optional(),
    url: appUrlSchema.optional(),
    /** `null` clears the icon. */
    iconUrl: publicHttpsUrlSchema.nullable().optional(),
    /** Project name; `null` moves the app out of its project. */
    project: projectNameSchema.nullable().optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required");
export type AppUpdateInput = z.infer<typeof appUpdateSchema>;

export const appLaunchSchema = appSharingSchema.extend({
  /** Required (true) before the first pass is issued, and again after revoke. */
  consent: z.boolean().optional(),
});
export type AppLaunchInput = z.infer<typeof appLaunchSchema>;

export interface AppSummaryDto {
  id: string;
  name: string;
  origin: string;
  iconUrl: string | null;
}

export interface AppDto extends AppSummaryDto {
  /** Launch URL opened in the Hark web view. */
  url: string;
  projectId: string | null;
  projectName: string | null;
  shareName: boolean;
  shareEmail: boolean;
  /** `null` until the owner approves sign-in; passes are refused until then. */
  consentedAt: string | null;
  lastOpenedAt: string | null;
  /** Name of the agent token that registered the app, when known. */
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Team that owns the app; `null` for personal apps. For team apps the
   * sharing, consent and last-opened fields describe the viewing member only:
   * every member approves sign-in and chooses what to share for themselves.
   */
  team?: TeamSummaryDto | null;
  /** Display name of the person who added the app; absent on older servers. */
  addedBy?: string | null;
}

export interface AppCreateResponse {
  app: AppDto;
  /** `false` when an app with the same URL already existed and was updated. */
  created: boolean;
}

export interface AppPassResponse {
  /** Compact ES256 JWT. Verify it with the Hark JWKS; never trust it unverified. */
  token: string;
  expiresAt: string;
  app: AppDto;
}

/** Claims of a Hark pass, as verified by a web app's server. */
export interface AppPassClaims {
  iss: string;
  /** The app origin, e.g. `https://app.example.com`. */
  aud: string;
  /** Pairwise user ID: stable for this origin and different for every other app. */
  sub: string;
  iat: number;
  exp: number;
  jti: string;
  app_id: string;
  name?: string;
  email?: string;
  /** Present for team apps: the team the viewer belongs to and their role in it. */
  team_id?: string;
  team_role?: TeamRole;
}

/** `code` returned when a pass needs owner consent first. */
export const API_ERROR_CODE_CONSENT_REQUIRED = "consent_required" as const;

// ---------------------------------------------------------------------------
// Teams (shared apps and on-call groups)
// ---------------------------------------------------------------------------

export const TEAM_ROLES = ["owner", "admin", "member"] as const;
export const teamRoleSchema = z.enum(TEAM_ROLES);
export type TeamRole = z.infer<typeof teamRoleSchema>;

export const TEAM_NAME_MAX_CHARS = 60 as const;
export const MAX_TEAMS_PER_ACCOUNT = 20 as const;
export const MAX_MEMBERS_PER_TEAM = 500 as const;
export const TEAM_INVITE_TTL_SECONDS = 604_800 as const;
/** Open (unaccepted, unrevoked, unexpired) invites a team may hold at once. */
export const MAX_PENDING_INVITES_PER_TEAM = 50 as const;
/** Account display names (Better Auth `update-user`). */
export const USER_NAME_MAX_CHARS = 80 as const;

const singleLine = (value: string) =>
  Array.from(value).every((character) => {
    const code = character.charCodeAt(0);
    return code >= 32 && code !== 127;
  });

export const teamNameSchema = z
  .string()
  .refine(singleLine, "Team names must be a single line")
  .overwrite(sanitizeDisplayText)
  .min(1, "Name is required")
  .max(TEAM_NAME_MAX_CHARS);

export const teamCreateSchema = z.strictObject({ name: teamNameSchema });
export type TeamCreateInput = z.infer<typeof teamCreateSchema>;

export const teamUpdateSchema = z.strictObject({ name: teamNameSchema });
export type TeamUpdateInput = z.infer<typeof teamUpdateSchema>;

export interface TeamSummaryDto {
  id: string;
  name: string;
}

export interface TeamDto extends TeamSummaryDto {
  /** The viewer's role in this team. */
  role: TeamRole;
  memberCount: number;
  appCount: number;
  oncallGroupCount: number;
  /**
   * Hark is free: `used` is the member count, `available` is always null
   * (no limit) and `billable` always 0. Kept for shipped clients, which show
   * a seat-limit notice whenever `available` is a number.
   */
  seats: {
    used: number;
    available: number | null;
    billable: number;
  };
  /** Always `free`. Kept for shipped clients. */
  plan: "free" | "team";
  createdAt: string;
}

/** Whether Hark can reach a team member, for the People list. */
export interface MemberReadinessDto {
  /** Active iPhones and iPads registered for push. */
  devices: number;
  /** Best Critical Alerts state across those devices; null when none reported. */
  criticalAlerts: CriticalAlertState | null;
  /** When the person last acknowledged their own test page; null when never. */
  lastTestAcknowledgedAt: string | null;
}

export interface TeamMemberDto {
  userId: string;
  name: string;
  email: string;
  image: string | null;
  role: TeamRole;
  joinedAt: string;
  /** Absent on older servers. */
  readiness?: MemberReadinessDto;
}

export const teamMemberUpdateSchema = z.strictObject({ role: teamRoleSchema });
export type TeamMemberUpdateInput = z.infer<typeof teamMemberUpdateSchema>;

export const teamInviteCreateSchema = z.strictObject({
  /**
   * Optional: binds the invite to this email, so only the account with it can
   * accept; an existing Hark user with this email also gets a push notification.
   */
  email: z.email().max(254).optional(),
  role: z.enum(["admin", "member"]).default("member"),
});
export type TeamInviteCreateInput = z.infer<typeof teamInviteCreateSchema>;

export interface TeamInviteDto {
  id: string;
  teamId: string;
  email: string | null;
  role: TeamRole;
  invitedBy: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface TeamInviteCreateResponse {
  invite: TeamInviteDto;
  /** Plaintext join code, returned once. */
  code: string;
  /** `https://<origin>/join/<code>`; opens the iPhone app when installed. */
  url: string;
}

/** Public preview shown before accepting an invite. */
export interface TeamInvitePreviewDto {
  teamName: string;
  invitedBy: string;
  role: TeamRole;
  memberCount: number;
  expiresAt: string;
  /**
   * The address the invite is bound to, masked (`s•••@example.com`). Absent
   * when anyone holding the link may accept it, and on older servers.
   */
  emailHint?: string;
  /** How the invite relates to the signed-in viewer. Absent when signed out, and on older servers. */
  viewer?: TeamInviteViewerDto;
}

export interface TeamInviteViewerDto {
  /** Already on the team: there is nothing to join. */
  member: boolean;
  /** This person accepted this invite; it stays viewable by them afterwards. */
  acceptedByViewer: boolean;
  /** Whether the viewer's address is the one the invite is bound to; null when it is not bound. */
  emailMatches: boolean | null;
  /** The team's ID, for a viewer who is on the team. */
  teamId?: string;
}

/**
 * An invite addressed to the signed-in person's email. They can accept it by
 * its ID, without the link (join codes are stored hashed and cannot be shown
 * again).
 */
export interface PendingTeamInviteDto {
  id: string;
  teamName: string;
  invitedBy: string;
  role: TeamRole;
  memberCount: number;
  expiresAt: string;
}

export interface TeamJoinResponse {
  team: TeamDto;
  /** `false` when the viewer was already a member. */
  joined: boolean;
}

/**
 * @deprecated Hark is free and teams have no seat limit, so the server no
 * longer returns this code. Kept for shipped clients that still check it.
 */
export const API_ERROR_CODE_SEAT_LIMIT = "seat_limit" as const;

// ---------------------------------------------------------------------------
// On-call groups and pages
// ---------------------------------------------------------------------------

export const ONCALL_ROTATION_PERIODS = ["daily", "weekly"] as const;
export const oncallRotationPeriodSchema = z.enum(ONCALL_ROTATION_PERIODS);
/**
 * Who an escalation level pages:
 * - `next`: the next person in the group's rotation;
 * - `oncall`: whoever is on call now in this group, or in `groupId`;
 * - `people`: the people in `userIds`, all at once;
 * - `group`: every member of the group;
 * - `team`: every member of the team.
 */
export const ONCALL_ESCALATION_TARGETS = ["next", "oncall", "people", "group", "team"] as const;
/** `fan_out`: earlier levels keep ringing. `hand_off`: a new level silences earlier ones. */
export const ONCALL_ESCALATION_MODES = ["fan_out", "hand_off"] as const;
/** Paged once after the last level (and any loops): nobody more, the group, or the team. */
export const ONCALL_ESCALATION_FINALS = ["none", "group", "team"] as const;
export const MAX_ESCALATION_LOOPS = 3 as const;
export const MAX_ESCALATION_PEOPLE = 20 as const;
export const MAX_ONCALL_GROUPS_PER_TEAM = 50 as const;
/** Active (not yet ended) overrides per on-call group, and per member within it. */
export const MAX_ACTIVE_OVERRIDES_PER_GROUP = 100 as const;
export const MAX_ACTIVE_OVERRIDES_PER_MEMBER = 20 as const;
export const MAX_ESCALATION_STEPS = 5 as const;
/** Repeat alerts ("ring until acknowledged") while a page is unacknowledged. */
export const ONCALL_RING_INTERVAL_MIN_SECONDS = 30 as const;
export const ONCALL_RING_INTERVAL_MAX_SECONDS = 300 as const;
export const ONCALL_RING_INTERVAL_DEFAULT_SECONDS = 60 as const;
export const ONCALL_RING_MAX_REPEATS_LIMIT = 30 as const;
export const ONCALL_RING_MAX_REPEATS_DEFAULT = 10 as const;
export const oncallRingIntervalSchema = z
  .number()
  .int()
  .min(ONCALL_RING_INTERVAL_MIN_SECONDS)
  .max(ONCALL_RING_INTERVAL_MAX_SECONDS);
export const oncallRingMaxRepeatsSchema = z
  .number()
  .int()
  .min(0)
  .max(ONCALL_RING_MAX_REPEATS_LIMIT);

export const oncallEscalationStepSchema = z
  .strictObject({
    /**
     * Minutes the previous level (or the first page) has to acknowledge
     * before this level starts ringing: the previous level's ack timeout.
     */
    afterMinutes: z.number().int().min(1).max(1440),
    target: z.enum(ONCALL_ESCALATION_TARGETS),
    /** For `people`: who to page at once. Every ID must be a team member. */
    userIds: z.array(z.string().min(1).max(100)).min(1).max(MAX_ESCALATION_PEOPLE).optional(),
    /** For `oncall`: another on-call group in the same team (defaults to this group). */
    groupId: oncallGroupIdSchema.optional(),
  })
  .superRefine((step, context) => {
    if (step.target === "people" && !step.userIds) {
      context.addIssue({ code: "custom", path: ["userIds"], message: "people needs userIds" });
    }
    if (step.target !== "people" && step.userIds) {
      context.addIssue({ code: "custom", path: ["userIds"], message: "Only people takes userIds" });
    }
    if (step.target !== "oncall" && step.groupId) {
      context.addIssue({ code: "custom", path: ["groupId"], message: "Only oncall takes groupId" });
    }
  });
export type OncallEscalationStep = z.infer<typeof oncallEscalationStepSchema>;

export const oncallRotationSchema = z.strictObject({
  /** Rotation order; every ID must be a team member. */
  memberIds: z.array(z.string().min(1).max(100)).min(1).max(100),
  period: oncallRotationPeriodSchema,
  /** Local handoff time `HH:MM` in `timezone`. */
  handoffAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM"),
  /** IANA time zone, e.g. `America/New_York`. */
  timezone: z.string().min(1).max(64),
  /**
   * First handoff. Its local date in `timezone` is kept and the time is
   * normalized to `handoffAt`. Defaults to the latest handoff at or before
   * now, so the first member in `memberIds` is on call immediately.
   */
  startsAt: z.iso.datetime().optional(),
});
export type OncallRotationInput = z.infer<typeof oncallRotationSchema>;

export const oncallGroupCreateSchema = z.strictObject({
  name: teamNameSchema,
  rotation: oncallRotationSchema,
  escalation: z
    .array(oncallEscalationStepSchema)
    .max(MAX_ESCALATION_STEPS)
    .default([
      { afterMinutes: 5, target: "next" },
      { afterMinutes: 10, target: "group" },
    ]),
  /** Seconds between repeat alerts to whoever is being paged (30–300, default 60). */
  ringIntervalSeconds: oncallRingIntervalSchema.default(ONCALL_RING_INTERVAL_DEFAULT_SECONDS),
  /** Repeat alerts per person after the first (0–30, default 10); 0 alerts once. */
  ringMaxRepeats: oncallRingMaxRepeatsSchema.default(ONCALL_RING_MAX_REPEATS_DEFAULT),
  /** `fan_out` (default) keeps earlier levels ringing; `hand_off` silences them. */
  escalationMode: z.enum(ONCALL_ESCALATION_MODES).default("fan_out"),
  /**
   * Times to run the whole policy again after the last level (0–3). Each
   * loop restarts at whoever is on call; the last level waits as long as the
   * first before a loop starts.
   */
  escalationLoops: z.number().int().min(0).max(MAX_ESCALATION_LOOPS).default(0),
  /** Who to page after the last level and loops (default `none`). */
  escalationFinal: z.enum(ONCALL_ESCALATION_FINALS).default("none"),
});
/** Request body; the escalation and ringing fields fall back to their defaults. */
export type OncallGroupCreateInput = z.input<typeof oncallGroupCreateSchema>;

export const oncallGroupUpdateSchema = z
  .strictObject({
    name: teamNameSchema.optional(),
    rotation: oncallRotationSchema.optional(),
    escalation: z.array(oncallEscalationStepSchema).max(MAX_ESCALATION_STEPS).optional(),
    ringIntervalSeconds: oncallRingIntervalSchema.optional(),
    ringMaxRepeats: oncallRingMaxRepeatsSchema.optional(),
    escalationMode: z.enum(ONCALL_ESCALATION_MODES).optional(),
    escalationLoops: z.number().int().min(0).max(MAX_ESCALATION_LOOPS).optional(),
    escalationFinal: z.enum(ONCALL_ESCALATION_FINALS).optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required");
export type OncallGroupUpdateInput = z.infer<typeof oncallGroupUpdateSchema>;

/** Temporarily puts someone on call (e.g. covering a shift). */
export const oncallOverrideCreateSchema = z.strictObject({
  userId: z.string().min(1).max(100),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
});
export type OncallOverrideCreateInput = z.infer<typeof oncallOverrideCreateSchema>;

export interface OncallPersonDto {
  userId: string;
  name: string;
  image: string | null;
}

export interface OncallShiftDto {
  person: OncallPersonDto;
  startsAt: string;
  endsAt: string;
  /** `true` when an override replaces the rotation for this shift. */
  override: boolean;
  /** The override behind this shift, for removal; absent on rotation shifts. */
  overrideId?: string;
}

/** A scheduled override; ended overrides are not listed. */
export interface OncallOverrideDto {
  id: string;
  person: OncallPersonDto;
  startsAt: string;
  endsAt: string;
}

export interface OncallGroupDto {
  id: string;
  teamId: string;
  name: string;
  rotation: {
    members: OncallPersonDto[];
    period: (typeof ONCALL_ROTATION_PERIODS)[number];
    handoffAt: string;
    timezone: string;
    startsAt: string;
  };
  escalation: OncallEscalationStep[];
  /** Seconds between repeat alerts; absent on older servers. */
  ringIntervalSeconds?: number;
  /** Repeat alerts per person after the first; absent on older servers. */
  ringMaxRepeats?: number;
  /** Absent on older servers, which hand off on `next` and never loop. */
  escalationMode?: (typeof ONCALL_ESCALATION_MODES)[number];
  escalationLoops?: number;
  escalationFinal?: (typeof ONCALL_ESCALATION_FINALS)[number];
  current: OncallShiftDto | null;
  /** The next few shifts, current first. */
  upcoming: OncallShiftDto[];
  /** Current and future overrides, soonest first; absent on older servers. */
  overrides?: OncallOverrideDto[];
  openPageCount: number;
  createdAt: string;
  updatedAt: string;
}

export const ONCALL_PAGE_STATUSES = ["triggered", "acknowledged", "resolved"] as const;
export type OncallPageStatus = (typeof ONCALL_PAGE_STATUSES)[number];

export const oncallPageCreateSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().max(INTERACTIVE_BODY_MAX_CHARS).optional(),
  url: tapDestinationUrlSchema.optional(),
  /** Team app opened when the page is tapped; must belong to the group's team. */
  appId: appIdSchema.optional(),
  /** Pages with an open page of the same key are merged instead of re-paging. */
  dedupKey: z.string().trim().min(1).max(200).optional(),
  /** `high` (default) rings until acknowledged and escalates; `low` alerts once. */
  urgency: z.enum(ONCALL_PAGE_URGENCIES).optional(),
});
export type OncallPageCreateInput = z.infer<typeof oncallPageCreateSchema>;

export interface OncallPageDto {
  id: string;
  groupId: string;
  groupName: string;
  teamId: string;
  title: string;
  body: string | null;
  url: string | null;
  app: AppSummaryDto | null;
  status: OncallPageStatus;
  /** Absent on older servers, where every page is high urgency. */
  urgency?: OncallPageUrgency;
  dedupKey: string | null;
  /** How many times a duplicate page was merged into this one. */
  repeatCount: number;
  /** People notified so far, in order. */
  notified: OncallPersonDto[];
  /**
   * People whose phones are still being re-alerted, with the repeats sent so
   * far and when the next one goes out. Empty once acknowledged or resolved;
   * absent on older servers.
   */
  ringing?: OncallRingingDto[];
  /** Who was paged and when, and who claimed or resolved it; absent on older servers. */
  timeline?: OncallPageEventDto[];
  escalationStep: number;
  nextEscalationAt: string | null;
  acknowledgedBy: OncallPersonDto | null;
  acknowledgedAt: string | null;
  resolvedBy: OncallPersonDto | null;
  resolvedAt: string | null;
  /**
   * Service name when a service's recovery report resolved the page
   * (`resolvedBy` is then that service's owner). Absent on older servers.
   */
  resolvedVia?: string | null;
  /** `true` for a person's own test page. Absent on older servers. */
  test?: boolean;
  /** Service or token name that raised the page. */
  source: string;
  createdAt: string;
}

export const ONCALL_PAGE_EVENT_KINDS = ["paged", "acknowledged", "resolved"] as const;

export interface OncallPageEventDto {
  at: string;
  kind: (typeof ONCALL_PAGE_EVENT_KINDS)[number];
  /** Escalation level paged (0 = whoever was on call first); null for other kinds. */
  level: number | null;
  /** Policy loop (0 = first pass); null for other kinds. */
  loop: number | null;
  /** People paged; for `acknowledged` / `resolved`, the person who did it. */
  people: OncallPersonDto[];
  /** Set when a person escalated by hand. */
  escalatedBy: OncallPersonDto | null;
}

export interface OncallRingingDto {
  person: OncallPersonDto;
  ringCount: number;
  nextRingAt: string;
}

export interface OncallPageCreateResponse {
  page: OncallPageDto;
  /** `true` when merged into an open page with the same `dedupKey`. */
  deduplicated: boolean;
  /** Push requests accepted for the first notified person. */
  accepted: number;
}

export const oncallPageResolveSchema = z.strictObject({
  note: z.string().trim().max(500).optional(),
});

/** Rings the caller's own devices with a test page on a group of one of their teams. */
export const oncallTestPageSchema = z.strictObject({ groupId: oncallGroupIdSchema });

/** A person's own paging preferences; they apply in every group. */
export interface OncallSettingsDto {
  /** Repeat page alerts until someone acknowledges (default true). */
  ringUntilAcknowledged: boolean;
  /** Personal repeat interval in seconds; null uses each group's interval. */
  ringIntervalSeconds: number | null;
  /** Bundled alarm sound key for on-call pages (default `"classic"`). */
  pageSound?: HarkPageSound;
  /** Volume (`0.2`–`1`) used for iOS Critical Alerts when ringing through silent mode (default `1`). */
  criticalVolume?: number;
  /**
   * Best Critical Alerts state across the person's active iPhones:
   * `authorized` when any device allows them, null when no device reported.
   */
  criticalAlerts: CriticalAlertState | null;
  devices: Array<{
    id: string;
    deviceName: string | null;
    criticalAlerts: CriticalAlertState | null;
  }>;
}

export const oncallSettingsUpdateSchema = z
  .strictObject({
    ringUntilAcknowledged: z.boolean().optional(),
    ringIntervalSeconds: oncallRingIntervalSchema.nullable().optional(),
    pageSound: harkPageSoundSchema.optional(),
    criticalVolume: z.number().min(0.2).max(1).optional(),
  })
  .refine((input) => Object.keys(input).length > 0, "At least one field is required");
export type OncallSettingsUpdateInput = z.infer<typeof oncallSettingsUpdateSchema>;

// ---------------------------------------------------------------------------
// Project inbox (session-authenticated mobile API)
// ---------------------------------------------------------------------------

export interface ProjectDto {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/** Reserved project filter naming the synthetic bucket of unfiled notifications. */
export const INBOX_UNFILED_PROJECT = "unfiled" as const;
/** Display name of the synthetic bucket. */
export const INBOX_UNFILED_PROJECT_NAME = "Other" as const;
/** Character bound applied to previews returned by inbox list endpoints. */
export const INBOX_PREVIEW_MAX_CHARS = 240 as const;
/** Maximum page size accepted by the inbox notification list. */
export const INBOX_PAGE_MAX_LIMIT = 50 as const;

export interface InboxProjectSummaryDto {
  /** `null` identifies the synthetic Unfiled bucket. */
  projectId: string | null;
  name: string;
  unreadCount: number;
  totalCount: number;
  latestTitle: string | null;
  latestPreview: string | null;
  /** Resolved image from the latest notification; older servers omit it. */
  latestImageUrl?: string | null;
  latestAt: string | null;
}

export interface InboxProjectsDto {
  projects: InboxProjectSummaryDto[];
  totalUnread: number;
}

/** Origin half of the stable composite notification ID. */
export const INBOX_NOTIFICATION_ORIGINS = ["event", "notification"] as const;
export type InboxNotificationOrigin = (typeof INBOX_NOTIFICATION_ORIGINS)[number];

export interface InboxNotificationSummaryDto {
  /** Stable composite ID: `event:<id>` (webhook) or `notification:<id>` (agent). */
  id: string;
  origin: InboxNotificationOrigin;
  projectId: string | null;
  projectName: string | null;
  sourceName: string;
  sourceImageUrl: string | null;
  title: string;
  /** Bounded preview; the full body is only returned by the detail route. */
  preview: string;
  url: string | null;
  bodyFormat: NotificationBodyFormat;
  readAt: string | null;
  createdAt: string;
  /** Web app opened by this notification; older servers omit it. */
  app?: AppSummaryDto | null;
}

export interface InboxNotificationPageDto {
  items: InboxNotificationSummaryDto[];
  /** Opaque keyset cursor; `null` when the page is the last one. */
  nextCursor: string | null;
  /**
   * Opaque server-issued high-water snapshot of the requested scope, taken
   * before the page was read. Submitting it as `readThrough` to read-all
   * marks only rows that existed at snapshot time, so notifications arriving
   * afterwards stay unread even when their `createdAt` collides at
   * millisecond precision with the newest returned row.
   */
  readThroughToken: string;
}

export interface InboxNotificationDetailDto extends InboxNotificationSummaryDto {
  body: string;
  summary: string | null;
  /** Delivery status for webhook events; `null` for agent notifications. */
  status: string | null;
}

export const inboxMarkAllReadSchema = z.object({
  /**
   * Opaque `readThroughToken` from a list response. It bounds read-all to
   * rows the client observed, so notifications arriving during the tap stay
   * unread; the server never trusts it for ownership or project scope.
   */
  readThrough: z.string().min(1).max(200),
  /** Project ID, or `unfiled` for the synthetic bucket. Omit for the account. */
  project: z.string().trim().min(1).max(100).optional(),
});
export type InboxMarkAllReadInput = z.infer<typeof inboxMarkAllReadSchema>;

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

/**
 * Hark is free, so this is the same for everyone: `plan: "free"`,
 * `configured: false`, `priceMonthly: 0`, device routing on, no device
 * limit (`devices: null`) and no monthly quota (`notificationsPerMonth: 0`,
 * `notificationsRemaining: null`). Only the per-minute rate limits apply.
 * Kept for shipped clients (`GET /api/billing`, the agent route, MCP
 * `billing_get`, `sidetone billing`).
 */
export interface BillingDto {
  configured: boolean;
  plan: "free" | "pro";
  priceMonthly: number;
  features: {
    deviceRouting: boolean;
  };
  limits: {
    devices: number | null;
    notificationsPerMonth: number;
    servicePerMinute: number;
    accountPerMinute: number;
  };
  usage: {
    notificationsRemaining: number | null;
  };
}

/** @deprecated Checkout and the billing portal are gone; nothing returns this. */
export interface BillingRedirectResponse {
  url: string;
}

/** @deprecated The pricing page and `/api/billing/plans` are gone; nothing returns this. */
export interface PricingPlanDto {
  id: string;
  name: string;
  description: string | null;
  /** USD per month; 0 for the free plan. */
  priceMonthly: number;
  /** null means unlimited. */
  notificationsPerMonth: number | null;
  /** null means unlimited. */
  devices: number | null;
  deviceRouting: boolean;
  servicePerMinute: number;
  accountPerMinute: number;
}

/** @deprecated The pricing page and `/api/billing/plans` are gone; nothing returns this. */
export interface PricingPlansDto {
  /** Whether the plans were loaded live from the billing provider. */
  source: "autumn" | "static";
  plans: PricingPlanDto[];
}

// ---------------------------------------------------------------------------
// Push data payload (delivered to the iOS app + notification service extension)
// ---------------------------------------------------------------------------

export const webhookPushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  eventId: z.string(),
  serviceId: z.string(),
  /** Alias of serviceId kept for forwards compatibility with multi-source plans. */
  sourceId: z.string(),
  /** Display name shown as the notification sender. */
  sourceName: z.string(),
  avatarUrl: z.url().optional(),
  /** Destination URL to open when the notification is tapped. */
  url: tapDestinationUrlSchema.optional(),
  conversationId: z.string(),
  /** Project association; optional and ignored by builds that predate it. */
  projectId: z.string().optional(),
  /** Web app opened in Hark on tap, at `url` when present; ignored by older builds. */
  appId: z.string().optional(),
});
export const interactionPushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  interactionId: z.string(),
  eventId: z.string().optional(),
  interactionKind: interactionKindSchema,
  sourceName: z.string(),
  conversationId: z.string(),
  /**
   * The lock-screen category. Absent on asks with a body, attachments or links:
   * those offer no actions, so a tap opens the ask and the person sees it all.
   */
  categoryId: z
    .enum([HARK_APPROVAL_CATEGORY_ID, HARK_YES_NO_CATEGORY_ID, HARK_REPLY_CATEGORY_ID])
    .optional(),
  actionDigest: z.string().regex(/^[a-f0-9]{64}$/),
  responseToken: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{43}$/)
    .optional(),
  avatarUrl: z.url().optional(),
  url: tapDestinationUrlSchema.optional(),
  /** "ask" on asks; absent on classic prompts. Ignored by builds that predate it. */
  format: z.literal("ask").optional(),
  /** The ask's priority; absent on classic prompts. */
  priority: z.enum(ASK_PRIORITIES).optional(),
});
export const notificationWithdrawalPushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  command: z.literal("notification.withdraw"),
  eventId: z.string().min(1),
});
export const oncallPagePushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  pageId: z.string(),
  teamId: z.string(),
  groupName: z.string(),
  categoryId: z.literal(HARK_PAGE_CATEGORY_ID),
  /** One-shot credential for acknowledging from the lock screen. */
  responseToken: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{43}$/)
    .optional(),
  url: tapDestinationUrlSchema.optional(),
  appId: z.string().optional(),
  /** Repeat alert number; 0 or absent for the first alert. */
  ring: z.number().int().min(0).optional(),
});
/** Silent command clearing a page from devices once someone acknowledges it. */
export const oncallPageClaimedPushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  command: z.literal("page.claimed"),
  pageId: z.string().min(1),
  claimedBy: z.string(),
});
/** Scheduled alarm push payload with lock-screen Dismiss / Snooze actions. */
export const SIDETONE_ALARM_CATEGORY_ID = "SIDETONE_ALARM_V1" as const;
export const SIDETONE_ALARM_DISMISS_ACTION_ID = "SIDETONE_ALARM_DISMISS" as const;
export const SIDETONE_ALARM_SNOOZE_5_ACTION_ID = "SIDETONE_ALARM_SNOOZE_5" as const;
export const SIDETONE_ALARM_SNOOZE_15_ACTION_ID = "SIDETONE_ALARM_SNOOZE_15" as const;

export const ALARM_STATUSES = [
  "scheduled",
  "ringing",
  "snoozed",
  "fired",
  "dismissed",
  "canceled",
] as const;
export type AlarmStatus = (typeof ALARM_STATUSES)[number];
export const alarmStatusSchema = z.enum(ALARM_STATUSES);

export const ALARM_LIST_FILTERS = ["upcoming", "ringing", "history", "all"] as const;
export type AlarmListFilter = (typeof ALARM_LIST_FILTERS)[number];

export const ALARM_URGENCIES = ["critical", "time_sensitive", "active"] as const;
export type AlarmUrgency = (typeof ALARM_URGENCIES)[number];
export const alarmUrgencySchema = z.enum(ALARM_URGENCIES);

export const ALARM_REPEAT_MINUTES = [1, 2, 3, 5, 10, 15] as const;
export type AlarmRepeatMinutes = (typeof ALARM_REPEAT_MINUTES)[number];
export const alarmRepeatMinutesSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(5),
  z.literal(10),
  z.literal(15),
]);

export const ALARM_SNOOZE_MINUTES = [5, 10, 15, 30, 60] as const;
export type AlarmSnoozeMinutes = (typeof ALARM_SNOOZE_MINUTES)[number];
export const alarmSnoozeMinutesSchema = z.union([
  z.literal(5),
  z.literal(10),
  z.literal(15),
  z.literal(30),
  z.literal(60),
]);

export const ALARM_MAX_ACTIVE_PER_USER = 100;
export const ALARM_MAX_RINGS_LIMIT = 12;
export const ALARM_DEFAULT_MAX_RINGS = 6;

export const alarmCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().max(500).nullable().optional(),
    url: publicHttpsUrlSchema.nullable().optional(),
    fireAt: z.iso.datetime({ offset: true }),
    sound: harkPageSoundSchema.nullable().optional(),
    urgency: alarmUrgencySchema.optional(),
    volume: z.number().min(0.2).max(1).nullable().optional(),
    repeatEveryMinutes: alarmRepeatMinutesSchema.nullable().optional(),
    maxRings: z.number().int().min(1).max(ALARM_MAX_RINGS_LIMIT).optional(),
    key: z.string().trim().min(1).max(120).nullable().optional(),
    source: z.string().trim().min(1).max(60).nullable().optional(),
  })
  .strict();
export type AlarmCreateInput = z.infer<typeof alarmCreateSchema>;

export const alarmUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    body: z.string().trim().max(500).nullable().optional(),
    url: publicHttpsUrlSchema.nullable().optional(),
    fireAt: z.iso.datetime({ offset: true }).optional(),
    sound: harkPageSoundSchema.nullable().optional(),
    urgency: alarmUrgencySchema.optional(),
    volume: z.number().min(0.2).max(1).nullable().optional(),
    repeatEveryMinutes: alarmRepeatMinutesSchema.nullable().optional(),
    maxRings: z.number().int().min(1).max(ALARM_MAX_RINGS_LIMIT).optional(),
    source: z.string().trim().min(1).max(60).nullable().optional(),
  })
  .strict();
export type AlarmUpdateInput = z.infer<typeof alarmUpdateSchema>;

export const alarmSnoozeSchema = z
  .object({
    minutes: alarmSnoozeMinutesSchema.default(5),
  })
  .strict();
export type AlarmSnoozeInput = z.infer<typeof alarmSnoozeSchema>;

export const alarmResponseCredentialSchema = z
  .object({
    responseToken: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
    minutes: alarmSnoozeMinutesSchema.optional(),
  })
  .strict();
export type AlarmResponseCredentialInput = z.infer<typeof alarmResponseCredentialSchema>;

export interface AlarmDto {
  id: string;
  title: string;
  body: string | null;
  url: string | null;
  fireAt: string;
  nextRingAt: string | null;
  sound: HarkPageSound | null;
  effectiveSound: HarkPageSound;
  urgency: AlarmUrgency;
  volume: number | null;
  repeatEveryMinutes: AlarmRepeatMinutes | null;
  maxRings: number;
  ringCount: number;
  status: AlarmStatus;
  key: string | null;
  source: string | null;
  firedAt: string | null;
  snoozedUntil: string | null;
  dismissedAt: string | null;
  canceledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AlarmCreateResult {
  alarm: AlarmDto;
  upserted: boolean;
  deviceCount: number;
  criticalAlertsAuthorizedCount: number;
}

/** Silent command clearing an ask's notifications once it closes (answered anywhere, withdrawn, expired). */
export const interactionClosedPushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  command: z.literal("interaction.closed"),
  interactionId: z.string().min(1),
});
export const alarmPushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  alarmId: z.string(),
  categoryId: z.literal(SIDETONE_ALARM_CATEGORY_ID),
  /** Lock-screen credential for dismissing or snoozing this alarm. */
  responseToken: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{43}$/)
    .optional(),
  url: tapDestinationUrlSchema.optional(),
  /** Ring counter (1-based) for this delivery. */
  ring: z.number().int().min(0).optional(),
  source: z.string().optional(),
  title: z.string().optional(),
  urgency: alarmUrgencySchema.optional(),
});
/** Silent command clearing a ringing or fired alarm from every device once dismissed, snoozed, or canceled. */
export const alarmClearedPushDataSchema = z.object({
  v: z.literal(PUSH_SCHEMA_VERSION),
  command: z.literal("alarm.cleared"),
  alarmId: z.string().min(1),
});
export const pushDataSchema = z.union([
  webhookPushDataSchema,
  interactionPushDataSchema,
  notificationWithdrawalPushDataSchema,
  oncallPagePushDataSchema,
  oncallPageClaimedPushDataSchema,
  interactionClosedPushDataSchema,
  alarmPushDataSchema,
  alarmClearedPushDataSchema,
]);
export type OncallPagePushData = z.infer<typeof oncallPagePushDataSchema>;
export type AlarmPushData = z.infer<typeof alarmPushDataSchema>;
export type AlarmClearedPushData = z.infer<typeof alarmClearedPushDataSchema>;
export type PushData = z.infer<typeof pushDataSchema>;
export type InteractionPushData = z.infer<typeof interactionPushDataSchema>;
export type NotificationWithdrawalPushData = z.infer<typeof notificationWithdrawalPushDataSchema>;
export type InteractionClosedPushData = z.infer<typeof interactionClosedPushDataSchema>;

// ---------------------------------------------------------------------------
// Generic API envelope
// ---------------------------------------------------------------------------

export interface ApiError {
  error: string;
  /**
   * Machine-readable discriminator carried alongside the human-readable
   * message. Older servers omit it, which lets clients distinguish "this
   * server answered and the resource is gone" from "this server does not
   * implement the route at all" (a bare 404).
   */
  code?: string;
  issues?: unknown;
}

/** `code` sent when an inbox resource is confirmed absent for this account. */
export const API_ERROR_CODE_NOT_FOUND = "not_found" as const;

// ---------------------------------------------------------------------------
// Feedback to the Hark team (bug reports and requests from agents)
// ---------------------------------------------------------------------------

export const FEEDBACK_KINDS = ["bug", "feature", "question", "other"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

/** Per account: at most this many reports an hour and a day. */
export const FEEDBACK_LIMIT_PER_HOUR = 5;
export const FEEDBACK_LIMIT_PER_DAY = 20;

export const feedbackCreateSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS).default("bug"),
  /** What happened, or what is wanted, in plain words. */
  message: z.string().trim().min(1).max(4000),
  /** The tool or command, request, error text and anything else that helps reproduce it. */
  context: z.string().trim().min(1).max(4000).optional(),
});
export type FeedbackCreate = z.infer<typeof feedbackCreateSchema>;
