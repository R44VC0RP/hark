import {
  type InboundFormat,
  type OncallPageCreateInput,
  tapDestinationUrlSchema,
  type WebhookRequest,
  type WebhookResponse,
} from "@hark/contracts";
import { and, count, eq, gte } from "drizzle-orm";
import { db } from "../db";
import { type service, serviceAlert } from "../db/schema";
import { env } from "../env";
import { track } from "../lib/analytics";
import { newId } from "../lib/id";
import { clip } from "../lib/inbound/text";
import type { InboundAlert, Recognized } from "../lib/inbound/types";
import { memberGroup, resolvePageByKey } from "../lib/oncall";
import { raisePageFor } from "./oncall";

export type ServiceRow = typeof service.$inferSelect;

/** What to answer the sender, or what to notify the service owner's devices with. */
export type IngestOutcome =
  | { kind: "response"; status: 200 | 201 | 400 | 404 | 429 | 502; body: WebhookResponse }
  | { kind: "notify"; request: WebhookRequest; format: InboundFormat };

type IngestResponse = Extract<IngestOutcome, { kind: "response" }>;

/** One handled alert of a paging request, for the answer that summarises it. */
interface HandledAlert {
  action: "trigger" | "resolve";
  outcome: "paged" | "merged" | "resolved" | "ignored" | "failed";
  pageId: string | null;
  accepted: number;
  id: string;
}

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** The title as it opens a notification or page: test and recovery prefixed, then clipped. */
function alertTitle(alert: InboundAlert, max: number): string {
  const prefix = alert.test ? "Test: " : alert.action === "resolve" ? "Resolved: " : "";
  return clip(`${prefix}${alert.title}`, max);
}

/** The alert's link when a device may open it, otherwise nothing. */
function tapUrl(value: string | null): string | undefined {
  const parsed = tapDestinationUrlSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The notification an owner's devices get for a request that does not page a group. */
function notificationFor(alert: InboundAlert, more: number): WebhookRequest {
  const body = alert.body.length > 0 ? alert.body : alert.title;
  const url = tapUrl(alert.url);
  return {
    title: alertTitle(alert, 80),
    body: more > 0 ? `${body}\n+${more} more in this request` : body,
    ...(url ? { url } : {}),
  };
}

/** The page a trigger opens; a test should not ring or escalate. */
function pageInput(alert: InboundAlert, dedupKey: string): OncallPageCreateInput {
  const url = tapUrl(alert.url);
  return {
    title: alertTitle(alert, 120),
    ...(alert.body ? { body: alert.body } : {}),
    ...(url ? { url } : {}),
    dedupKey,
    urgency:
      alert.test || alert.severity === "warning" || alert.severity === "info" ? "low" : "high",
  };
}

function isSnsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && SNS_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

/** Fetches the URL an SNS subscription confirmation points at, and nothing else. */
async function confirmSubscription(
  format: InboundFormat,
  confirmUrl: string,
): Promise<IngestResponse> {
  if (!isSnsUrl(confirmUrl)) {
    return {
      kind: "response",
      status: 400,
      body: { ok: false, error: "The subscription confirmation URL is not an Amazon SNS address" },
    };
  }
  try {
    const answer = await fetch(confirmUrl, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (answer.ok) {
      return {
        kind: "response",
        status: 200,
        body: { ok: true, eventId: "", delivered: 0, format, message: "Subscription confirmed." },
      };
    }
  } catch {
    // A refused, redirected or timed-out fetch is answered like any other failure.
  }
  return {
    kind: "response",
    status: 502,
    body: { ok: false, error: "Could not confirm the subscription" },
  };
}

/** Logs one alert a paging service handled, and returns its ID. */
export async function recordServiceAlert(values: {
  serviceId: string;
  format: InboundFormat;
  action: "trigger" | "resolve";
  key: string;
  title: string;
  severity: string | null;
  outcome: "paged" | "merged" | "resolved" | "ignored" | "failed";
  pageId: string | null;
  test: boolean;
}): Promise<string> {
  const id = newId("sal");
  await db.insert(serviceAlert).values({
    id,
    serviceId: values.serviceId,
    format: values.format,
    action: values.action,
    key: values.key,
    title: values.title,
    severity: values.severity,
    outcome: values.outcome,
    pageId: values.pageId,
    test: values.test,
    createdAt: new Date(),
  });
  return id;
}

/**
 * Acts on what an inbound adapter recognised: confirms a subscription, reports
 * that there was nothing to do, notifies the owner's devices, or pages the
 * service's on-call group.
 */
export async function ingestRecognized(
  svc: ServiceRow,
  recognized: Recognized,
): Promise<IngestOutcome> {
  const { format, result } = recognized;

  if (result.kind === "handshake") return confirmSubscription(format, result.confirmUrl);

  if (result.kind === "ignored") {
    return {
      kind: "response",
      status: 200,
      body: { ok: true, eventId: "", delivered: 0, format, message: result.reason },
    };
  }

  const [first, ...rest] = result.alerts;
  if (!first) {
    return { kind: "response", status: 200, body: { ok: true, eventId: "", delivered: 0, format } };
  }

  if (!svc.oncallGroupId) {
    return { kind: "notify", request: notificationFor(first, rest.length), format };
  }

  const groupId = svc.oncallGroupId;

  const since = new Date(Date.now() - 60_000);
  const [usage] = await db
    .select({ value: count() })
    .from(serviceAlert)
    .where(and(eq(serviceAlert.serviceId, svc.id), gte(serviceAlert.createdAt, since)));
  if ((usage?.value ?? 0) >= env.SERVICE_RATE_LIMIT_PER_MINUTE) {
    return {
      kind: "response",
      status: 429,
      body: { ok: false, error: "Service rate limit exceeded", retryAfterSeconds: 60 },
    };
  }

  // The owner may have left the group's team since the service was pointed at it.
  if (!(await memberGroup(groupId, svc.userId))) {
    await recordServiceAlert({
      serviceId: svc.id,
      format,
      action: first.action,
      key: first.key,
      title: first.title,
      severity: first.severity,
      outcome: "failed",
      pageId: null,
      test: first.test,
    });
    return { kind: "response", status: 404, body: { ok: false, error: "On-call group not found" } };
  }

  const handled: HandledAlert[] = [];
  const failures: Array<{ status: 400 | 404; error: string; issues?: unknown }> = [];
  let triggers = 0;

  for (const alert of result.alerts.slice(0, 20)) {
    const pageKey = `${svc.id}:${alert.key}`;
    if (alert.action === "resolve") {
      const page = await resolvePageByKey({
        groupId,
        dedupKey: pageKey,
        actorUserId: svc.userId,
        via: svc.title,
      });
      const id = await recordServiceAlert({
        serviceId: svc.id,
        format,
        action: "resolve",
        key: alert.key,
        title: alert.title,
        severity: alert.severity,
        outcome: page ? "resolved" : "ignored",
        pageId: page?.id ?? null,
        test: alert.test,
      });
      handled.push({
        action: "resolve",
        outcome: page ? "resolved" : "ignored",
        pageId: page?.id ?? null,
        accepted: 0,
        id,
      });
      continue;
    }

    triggers += 1;
    const paged = await raisePageFor(svc.userId, groupId, pageInput(alert, pageKey), svc.title);
    if (!paged.ok) {
      const id = await recordServiceAlert({
        serviceId: svc.id,
        format,
        action: "trigger",
        key: alert.key,
        title: alert.title,
        severity: alert.severity,
        outcome: "failed",
        pageId: null,
        test: alert.test,
      });
      if (paged.status === 429) {
        // The group is over its own limit; later alerts would fail the same way.
        return {
          kind: "response",
          status: 429,
          body: {
            ok: false,
            error: paged.error,
            ...(paged.retryAfterSeconds ? { retryAfterSeconds: paged.retryAfterSeconds } : {}),
          },
        };
      }
      failures.push({
        status: paged.status,
        error: paged.error,
        ...("issues" in paged ? { issues: paged.issues } : {}),
      });
      handled.push({ action: "trigger", outcome: "failed", pageId: null, accepted: 0, id });
      continue;
    }

    const pageId = paged.body.page.id;
    const merged = paged.body.deduplicated;
    const id = await recordServiceAlert({
      serviceId: svc.id,
      format,
      action: "trigger",
      key: alert.key,
      title: alert.title,
      severity: alert.severity,
      outcome: merged ? "merged" : "paged",
      pageId,
      test: alert.test,
    });
    handled.push({
      action: "trigger",
      outcome: merged ? "merged" : "paged",
      pageId,
      accepted: paged.body.accepted,
      id,
    });
  }

  const [firstHandled] = handled;
  if (!firstHandled) {
    return { kind: "response", status: 200, body: { ok: true, eventId: "", delivered: 0, format } };
  }

  // Every trigger failed: report the first failure rather than a success the
  // sender cannot act on.
  if (triggers > 0 && failures.length === triggers) {
    const [failure] = failures;
    if (failure) {
      return {
        kind: "response",
        status: failure.status,
        body: {
          ok: false,
          error: failure.error,
          ...(failure.issues !== undefined ? { issues: failure.issues } : {}),
        },
      };
    }
  }

  const created = handled.filter((item) => item.outcome === "paged");
  const page = handled.find((item) => item.pageId !== null);
  track({
    name: "webhook_received",
    userId: svc.userId,
    serviceId: svc.id,
    outcome: "oncall",
  });
  return {
    kind: "response",
    status: created.length > 0 ? 201 : 200,
    body: {
      ok: true,
      eventId: firstHandled.id,
      delivered: created.reduce((sum, item) => sum + item.accepted, 0),
      format,
      action: firstHandled.action,
      ...(page?.pageId ? { pageId: page.pageId } : {}),
      ...(firstHandled.action === "trigger" && firstHandled.outcome === "merged"
        ? { deduplicated: true }
        : {}),
      ...(firstHandled.action === "resolve"
        ? { resolved: firstHandled.outcome === "resolved" }
        : {}),
    },
  };
}

/**
 * Resolves the open page a service reported recovered. The caller has already
 * checked the service's rate limit and that the page's group is the owner's.
 */
export async function resolveFromService(
  svc: ServiceRow,
  groupId: string,
  alert: { key: string; dedupKey: string; title: string; format: InboundFormat },
): Promise<IngestResponse> {
  const page = await resolvePageByKey({
    groupId,
    dedupKey: alert.dedupKey,
    actorUserId: svc.userId,
    via: svc.title,
  });
  const eventId = await recordServiceAlert({
    serviceId: svc.id,
    format: alert.format,
    action: "resolve",
    key: alert.key,
    title: alert.title,
    severity: null,
    outcome: page ? "resolved" : "ignored",
    pageId: page?.id ?? null,
    test: false,
  });
  return {
    kind: "response",
    status: 200,
    body: {
      ok: true,
      eventId,
      delivered: 0,
      format: alert.format,
      action: "resolve",
      resolved: page !== null,
      ...(page ? { pageId: page.id } : {}),
    },
  };
}
