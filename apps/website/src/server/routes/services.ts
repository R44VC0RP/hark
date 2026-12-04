import {
  type AgentServiceDto,
  type InboundFormat,
  type ServiceCreatedResponse,
  type ServiceCreateInput,
  type ServiceDto,
  type ServiceOncallGroupDto,
  type ServiceReceivedAction,
  type ServiceReceivedDto,
  type ServiceReceivedOutcome,
  type ServiceUpdateInput,
  serviceCreateSchema,
  serviceUpdateSchema,
  type TeamRole,
} from "@hark/contracts";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db";
import { event, oncallGroup, service, serviceAlert, team, user as userTable } from "../db/schema";
import { env } from "../env";
import { track } from "../lib/analytics";
import { newId } from "../lib/id";
import { memberGroup } from "../lib/oncall";
import { hasRole, membership } from "../lib/teams";
import {
  decryptWebhookToken,
  encryptWebhookToken,
  generateWebhookToken,
  hashWebhookToken,
} from "../lib/token";
import {
  type AgentEnv,
  type AuthedEnv,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";

export function serviceToDto(row: typeof service.$inferSelect): ServiceDto {
  let webhookUrl: string | null = null;
  if (row.tokenCiphertext) {
    try {
      webhookUrl = webhookUrlFor(decryptWebhookToken(row.tokenCiphertext));
    } catch (error) {
      console.error(`[services] Could not decrypt token for ${row.id}`, error);
    }
  }
  return {
    id: row.id,
    title: row.title,
    imageUrl: row.imageUrl,
    url: row.url,
    webhookUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function createServiceForUser(
  userId: string,
  input: ServiceCreateInput,
): Promise<ServiceCreatedResponse> {
  const token = generateWebhookToken();
  const now = new Date();
  const [row] = await db
    .insert(service)
    .values({
      id: newId("svc"),
      userId,
      title: input.title,
      imageUrl: input.imageUrl ?? null,
      url: input.url ?? null,
      oncallGroupId: input.oncallGroupId ?? null,
      tokenHash: hashWebhookToken(token),
      tokenCiphertext: encryptWebhookToken(token),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("Failed to create service");
  track({ name: "service_created", userId, serviceId: row.id });
  const details = await serviceDetails([row]);
  return {
    service: { ...serviceToDto(row), ...details.get(row.id) },
    webhookUrl: webhookUrlFor(token),
  };
}

export function webhookUrlFor(token: string): string {
  return `${env.APP_URL.replace(/\/$/, "")}/hooks/${token}`;
}

type ServiceRow = typeof service.$inferSelect;

/** Agent reads never decrypt the webhook token; see {@link AgentServiceDto}. */
function toAgentServiceDto(row: ServiceRow): AgentServiceDto {
  return {
    id: row.id,
    title: row.title,
    imageUrl: row.imageUrl,
    url: row.url,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type ReceivedAlertRow = Pick<
  typeof serviceAlert.$inferSelect,
  "id" | "createdAt" | "format" | "action" | "title" | "outcome" | "pageId" | "test"
>;
type ReceivedEventRow = Pick<
  typeof event.$inferSelect,
  "id" | "createdAt" | "format" | "title" | "status"
>;

function eventOutcome(status: string): ServiceReceivedOutcome {
  if (status === "no_devices" || status === "processing" || status === "failed") return status;
  return "delivered";
}

function toReceivedFromAlert(row: ReceivedAlertRow): ServiceReceivedDto {
  return {
    id: row.id,
    at: row.createdAt.toISOString(),
    format: row.format as InboundFormat,
    action: row.action as ServiceReceivedAction,
    title: row.title,
    outcome: row.outcome as ServiceReceivedOutcome,
    pageId: row.pageId,
    test: row.test,
  };
}

function toReceivedFromEvent(row: ReceivedEventRow): ServiceReceivedDto {
  return {
    id: row.id,
    at: row.createdAt.toISOString(),
    format: (row.format ?? "hark") as InboundFormat,
    action: "notify",
    title: row.title,
    outcome: eventOutcome(row.status),
    pageId: null,
    test: false,
  };
}

/** The newer of the service's latest alert and latest event; a tie keeps the alert. */
function newestReceived(
  alert: ReceivedAlertRow | undefined,
  latestEvent: ReceivedEventRow | undefined,
): ServiceReceivedDto | null {
  if (!alert) return latestEvent ? toReceivedFromEvent(latestEvent) : null;
  if (!latestEvent) return toReceivedFromAlert(alert);
  return alert.createdAt >= latestEvent.createdAt
    ? toReceivedFromAlert(alert)
    : toReceivedFromEvent(latestEvent);
}

interface ServiceDetails {
  oncallGroup: ServiceOncallGroupDto | null;
  lastReceived: ServiceReceivedDto | null;
}

/**
 * `oncallGroup` and `lastReceived` for each row. One query loads the groups
 * with their teams, one the latest alert per service and one the latest event,
 * so a list does not fan out per service.
 */
async function serviceDetails(rows: ServiceRow[]): Promise<Map<string, ServiceDetails>> {
  const details = new Map<string, ServiceDetails>();
  if (rows.length === 0) return details;

  const groups = new Map<string, ServiceOncallGroupDto>();
  const groupIds = [
    ...new Set(rows.flatMap((row) => (row.oncallGroupId === null ? [] : [row.oncallGroupId]))),
  ];
  if (groupIds.length > 0) {
    const groupRows = await db
      .select({ group: oncallGroup, teamName: team.name })
      .from(oncallGroup)
      .innerJoin(team, eq(team.id, oncallGroup.teamId))
      .where(inArray(oncallGroup.id, groupIds));
    for (const { group, teamName } of groupRows) {
      groups.set(group.id, {
        id: group.id,
        name: group.name,
        teamId: group.teamId,
        teamName,
      });
    }
  }

  const serviceIds = rows.map((row) => row.id);
  const latestAlerts = db
    .select({
      id: serviceAlert.id,
      serviceId: serviceAlert.serviceId,
      format: serviceAlert.format,
      action: serviceAlert.action,
      title: serviceAlert.title,
      outcome: serviceAlert.outcome,
      pageId: serviceAlert.pageId,
      test: serviceAlert.test,
      createdAt: serviceAlert.createdAt,
      rank: sql<number>`row_number() over (partition by ${serviceAlert.serviceId} order by ${serviceAlert.createdAt} desc, ${serviceAlert.id} desc)`.as(
        "rank",
      ),
    })
    .from(serviceAlert)
    .where(inArray(serviceAlert.serviceId, serviceIds))
    .as("latest_alerts");
  const latestEvents = db
    .select({
      id: event.id,
      serviceId: event.serviceId,
      format: event.format,
      title: event.title,
      status: event.status,
      createdAt: event.createdAt,
      rank: sql<number>`row_number() over (partition by ${event.serviceId} order by ${event.createdAt} desc, ${event.id} desc)`.as(
        "rank",
      ),
    })
    .from(event)
    .where(inArray(event.serviceId, serviceIds))
    .as("latest_events");
  const [alerts, events] = await Promise.all([
    db.select().from(latestAlerts).where(eq(latestAlerts.rank, 1)),
    db.select().from(latestEvents).where(eq(latestEvents.rank, 1)),
  ]);

  const alertsByService = new Map<string, ReceivedAlertRow>();
  for (const row of alerts) alertsByService.set(row.serviceId, row);
  const eventsByService = new Map<string, ReceivedEventRow>();
  for (const row of events) eventsByService.set(row.serviceId, row);

  for (const row of rows) {
    details.set(row.id, {
      oncallGroup: row.oncallGroupId === null ? null : (groups.get(row.oncallGroupId) ?? null),
      lastReceived: newestReceived(alertsByService.get(row.id), eventsByService.get(row.id)),
    });
  }
  return details;
}

const SERVICE_NOT_FOUND = { error: "Service not found" } as const;
const ONCALL_GROUP_INVALID = {
  error: "oncallGroupId must be an on-call group of one of your teams",
} as const;
const RECEIVED_LIMIT_INVALID = { error: "limit must be between 1 and 50" } as const;
const RECEIVED_DEFAULT_LIMIT = 20;
const RECEIVED_MAX_LIMIT = 50;

/** Null clears the group; a non-null ID must belong to one of the actor's teams. */
async function canUseOncallGroup(
  userId: string,
  groupId: string | null | undefined,
): Promise<boolean> {
  return groupId == null || (await memberGroup(groupId, userId)) !== undefined;
}

/** Strict integer parse: a trailing character or a sign is not a limit. */
function receivedLimit(value: string | undefined): number | undefined {
  if (value === undefined) return RECEIVED_DEFAULT_LIMIT;
  if (!/^\d+$/.test(value)) return undefined;
  const limit = Number(value);
  return limit >= 1 && limit <= RECEIVED_MAX_LIMIT ? limit : undefined;
}

async function receivedFor(serviceId: string, limit: number): Promise<ServiceReceivedDto[]> {
  const [alerts, events] = await Promise.all([
    db
      .select()
      .from(serviceAlert)
      .where(eq(serviceAlert.serviceId, serviceId))
      .orderBy(desc(serviceAlert.createdAt), desc(serviceAlert.id))
      .limit(limit),
    db
      .select()
      .from(event)
      .where(eq(event.serviceId, serviceId))
      .orderBy(desc(event.createdAt), desc(event.id))
      .limit(limit),
  ]);
  const received = [...alerts.map(toReceivedFromAlert), ...events.map(toReceivedFromEvent)];
  received.sort((a, b) => b.at.localeCompare(a.at));
  return received.slice(0, limit);
}

async function listServices(userId: string): Promise<ServiceRow[]> {
  return db
    .select()
    .from(service)
    .where(eq(service.userId, userId))
    .orderBy(desc(service.createdAt));
}

/** The service, when the actor owns it or administers the team its on-call group belongs to. */
async function manageableService(userId: string, id: string): Promise<ServiceRow | undefined> {
  const [row] = await db.select().from(service).where(eq(service.id, id)).limit(1);
  if (!row) return undefined;
  if (row.userId === userId) return row;
  if (row.oncallGroupId === null) return undefined;
  const [group] = await db
    .select({ teamId: oncallGroup.teamId })
    .from(oncallGroup)
    .where(eq(oncallGroup.id, row.oncallGroupId))
    .limit(1);
  if (!group) return undefined;
  const current = await membership(group.teamId, userId);
  return current && hasRole(current.role, "admin") ? row : undefined;
}

async function updateServiceForUser(
  userId: string,
  id: string,
  input: ServiceUpdateInput,
): Promise<ServiceRow | undefined> {
  if (!(await manageableService(userId, id))) return undefined;
  const [row] = await db
    .update(service)
    .set({
      ...input,
      imageUrl: input.imageUrl === undefined ? undefined : (input.imageUrl ?? null),
      url: input.url === undefined ? undefined : (input.url ?? null),
      updatedAt: new Date(),
    })
    .where(eq(service.id, id))
    .returning();
  if (row) track({ name: "service_updated", userId, serviceId: row.id });
  return row;
}

/** Replaces the webhook token; the plaintext URL is returned exactly once. */
async function rotateServiceForUser(
  userId: string,
  id: string,
): Promise<ServiceCreatedResponse | undefined> {
  if (!(await manageableService(userId, id))) return undefined;
  const token = generateWebhookToken();
  const [row] = await db
    .update(service)
    .set({
      tokenHash: hashWebhookToken(token),
      tokenCiphertext: encryptWebhookToken(token),
      updatedAt: new Date(),
    })
    .where(eq(service.id, id))
    .returning();
  if (!row) return undefined;
  track({ name: "service_token_rotated", userId, serviceId: row.id });
  const details = await serviceDetails([row]);
  return {
    service: { ...serviceToDto(row), ...details.get(row.id) },
    webhookUrl: webhookUrlFor(token),
  };
}

async function deleteServiceForUser(userId: string, id: string): Promise<boolean> {
  if (!(await manageableService(userId, id))) return false;
  const deleted = await db.delete(service).where(eq(service.id, id)).returning({ id: service.id });
  if (deleted.length === 0) return false;
  track({ name: "service_deleted", userId, serviceId: deleted[0]?.id });
  return true;
}

/** Every service that pages one of the team's on-call groups, newest first. */
export async function listTeamServices(
  teamId: string,
  viewer: { userId: string; role: TeamRole },
): Promise<ServiceDto[]> {
  const rows = await db
    .select({ service, ownerName: userTable.name })
    .from(service)
    .innerJoin(oncallGroup, eq(oncallGroup.id, service.oncallGroupId))
    .innerJoin(userTable, eq(userTable.id, service.userId))
    .where(eq(oncallGroup.teamId, teamId))
    .orderBy(desc(service.createdAt), desc(service.id));
  const details = await serviceDetails(rows.map((row) => row.service));
  return rows.map(({ service: row, ownerName }) => {
    const dto = serviceToDto(row);
    const manageable = row.userId === viewer.userId || hasRole(viewer.role, "admin");
    return {
      ...dto,
      ...details.get(row.id),
      owner: { userId: row.userId, name: ownerName },
      manageable,
      webhookUrl: manageable ? dto.webhookUrl : null,
    };
  });
}

export const servicesRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", async (c) => {
    const rows = await listServices(c.get("user").id);
    const details = await serviceDetails(rows);
    return c.json({
      services: rows.map((row) => ({ ...serviceToDto(row), ...details.get(row.id) })),
    });
  })
  .post("/", async (c) => {
    const user = c.get("user");
    const parsed = serviceCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid service", issues: parsed.error.issues }, 400);
    }
    if (!(await canUseOncallGroup(user.id, parsed.data.oncallGroupId))) {
      return c.json(ONCALL_GROUP_INVALID, 400);
    }

    const response = await createServiceForUser(user.id, parsed.data);
    return c.json(response, 201);
  })
  .get("/:id", async (c) => {
    const row = await manageableService(c.get("user").id, c.req.param("id"));
    if (!row) return c.json(SERVICE_NOT_FOUND, 404);
    const details = await serviceDetails([row]);
    return c.json({ service: { ...serviceToDto(row), ...details.get(row.id) } });
  })
  .get("/:id/received", async (c) => {
    const limit = receivedLimit(c.req.query("limit"));
    if (limit === undefined) return c.json(RECEIVED_LIMIT_INVALID, 400);
    const row = await manageableService(c.get("user").id, c.req.param("id"));
    if (!row) return c.json(SERVICE_NOT_FOUND, 404);
    return c.json({ received: await receivedFor(row.id, limit) });
  })
  .patch("/:id", async (c) => {
    const user = c.get("user");
    const parsed = serviceUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid service", issues: parsed.error.issues }, 400);
    }
    if (!(await canUseOncallGroup(user.id, parsed.data.oncallGroupId))) {
      return c.json(ONCALL_GROUP_INVALID, 400);
    }
    const row = await updateServiceForUser(user.id, c.req.param("id"), parsed.data);
    if (!row) return c.json(SERVICE_NOT_FOUND, 404);
    const details = await serviceDetails([row]);
    return c.json({ service: { ...serviceToDto(row), ...details.get(row.id) } });
  })
  .post("/:id/rotate", async (c) => {
    const response = await rotateServiceForUser(c.get("user").id, c.req.param("id"));
    if (!response) return c.json(SERVICE_NOT_FOUND, 404);
    return c.json(response);
  })
  .delete("/:id", async (c) => {
    const removed = await deleteServiceForUser(c.get("user").id, c.req.param("id"));
    if (!removed) return c.json(SERVICE_NOT_FOUND, 404);
    return c.json({ ok: true });
  });

/** Agent-token twin of {@link servicesRoute}, mounted at `/api/agent/services`. */
export const servicesAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/", requireScopes("services:read"), async (c) => {
    const rows = await listServices(c.get("apiToken").userId);
    const details = await serviceDetails(rows);
    return c.json({
      services: rows.map((row) => ({ ...toAgentServiceDto(row), ...details.get(row.id) })),
    });
  })
  .post("/", requireScopes("services:write"), async (c) => {
    const userId = c.get("apiToken").userId;
    const parsed = serviceCreateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid service", issues: parsed.error.issues }, 400);
    }
    if (!(await canUseOncallGroup(userId, parsed.data.oncallGroupId))) {
      return c.json(ONCALL_GROUP_INVALID, 400);
    }
    const response = await createServiceForUser(userId, parsed.data);
    return c.json(response, 201);
  })
  .get("/:id", requireScopes("services:read"), async (c) => {
    const row = await manageableService(c.get("apiToken").userId, c.req.param("id"));
    if (!row) return c.json(SERVICE_NOT_FOUND, 404);
    const details = await serviceDetails([row]);
    return c.json({ service: { ...toAgentServiceDto(row), ...details.get(row.id) } });
  })
  .get("/:id/received", requireScopes("services:read"), async (c) => {
    const limit = receivedLimit(c.req.query("limit"));
    if (limit === undefined) return c.json(RECEIVED_LIMIT_INVALID, 400);
    const row = await manageableService(c.get("apiToken").userId, c.req.param("id"));
    if (!row) return c.json(SERVICE_NOT_FOUND, 404);
    return c.json({ received: await receivedFor(row.id, limit) });
  })
  .patch("/:id", requireScopes("services:write"), async (c) => {
    const userId = c.get("apiToken").userId;
    const parsed = serviceUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid service", issues: parsed.error.issues }, 400);
    }
    if (!(await canUseOncallGroup(userId, parsed.data.oncallGroupId))) {
      return c.json(ONCALL_GROUP_INVALID, 400);
    }
    const row = await updateServiceForUser(userId, c.req.param("id"), parsed.data);
    if (!row) return c.json(SERVICE_NOT_FOUND, 404);
    const details = await serviceDetails([row]);
    return c.json({ service: { ...toAgentServiceDto(row), ...details.get(row.id) } });
  })
  .post("/:id/rotate", requireScopes("services:write"), async (c) => {
    const response = await rotateServiceForUser(c.get("apiToken").userId, c.req.param("id"));
    if (!response) return c.json(SERVICE_NOT_FOUND, 404);
    return c.json(response);
  })
  .delete("/:id", requireScopes("services:write"), async (c) => {
    const removed = await deleteServiceForUser(c.get("apiToken").userId, c.req.param("id"));
    if (!removed) return c.json(SERVICE_NOT_FOUND, 404);
    return c.json({ ok: true });
  });
