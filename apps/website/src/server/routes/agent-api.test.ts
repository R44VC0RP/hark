import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type {
  AgentNotificationWithdrawResponse,
  ApiTokenDto,
  AppDto,
  BillingDto,
  InboxActivityPageDto,
  InboxInteractionDto,
  InboxNotificationDetailDto,
  InboxNotificationPageDto,
  InboxProjectsDto,
  ServiceCreatedResponse,
} from "@hark/contracts";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";
const ATTACHMENTS_DIR = mkdtempSync(join(tmpdir(), "hark-agent-api-"));
process.env.ATTACHMENTS_DIR = ATTACHMENTS_DIR;
afterAll(() => rmSync(ATTACHMENTS_DIR, { recursive: true, force: true }));

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const pushState = vi.hoisted(() => ({ accept: true }));

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    // Agent routes must never fall back to a session.
    api: { getSession: async () => null },
  },
}));

vi.mock("expo-server-sdk", () => {
  class Expo {
    chunkPushNotifications(messages: Array<Record<string, unknown>>) {
      return [messages];
    }
    async sendPushNotificationsAsync(messages: Array<Record<string, unknown>>) {
      sent.push(...messages);
      return messages.map(() =>
        pushState.accept ? { status: "ok", id: "ticket" } : { status: "error", message: "no" },
      );
    }
  }
  return { Expo, default: Expo };
});

afterEach(() => {
  sent.length = 0;
  pushState.accept = true;
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let openApi: typeof import("./agent-openapi");

const FULL = `hark_${"f".repeat(43)}`;
const READ_ONLY = `hark_${"r".repeat(43)}`;
const NONE = `hark_${"n".repeat(43)}`;
const VICTIM = `hark_${"v".repeat(43)}`;
const FOREIGN = `hark_${"x".repeat(43)}`;

const BASE = Date.parse("2026-09-01T12:00:00.000Z");

function call(method: string, path: string, secret: string | null, body?: unknown) {
  const headers: Record<string, string> = {};
  if (secret) headers.authorization = `Bearer ${secret}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.request(path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  openApi = await import("./agent-openapi");
  const { hashApiToken } = await import("../lib/token");
  const { API_TOKEN_SCOPES } = await import("@hark/contracts");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();

  const now = new Date(BASE);
  await db.insert(schema.user).values(
    ["user_a", "user_b"].map((id) => ({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })),
  );
  const token = (id: string, userId: string, secret: string, scopes: string[]) => ({
    id,
    userId,
    name: id,
    tokenHash: hashApiToken(secret),
    prefix: secret.slice(0, 12),
    scopes,
    createdAt: now,
  });
  await db
    .insert(schema.apiToken)
    .values([
      token("tok_full", "user_a", FULL, [...API_TOKEN_SCOPES]),
      token("tok_read", "user_a", READ_ONLY, [
        "services:read",
        "devices:read",
        "inbox:read",
        "apps:read",
        "interactions:read",
      ]),
      token("tok_none", "user_a", NONE, ["notifications:send"]),
      token("tok_victim", "user_a", VICTIM, ["events:read"]),
      token("tok_foreign", "user_b", FOREIGN, [...API_TOKEN_SCOPES]),
    ]);
  await db.insert(schema.device).values([
    {
      id: "dev_a1",
      userId: "user_a",
      expoPushToken: "ExponentPushToken[a1]",
      deviceName: "Phone",
      createdAt: now,
      lastSeenAt: now,
    },
    {
      id: "dev_a2",
      userId: "user_a",
      expoPushToken: "ExponentPushToken[a2]",
      deviceName: "Spare",
      createdAt: now,
      lastSeenAt: now,
    },
    {
      id: "dev_b",
      userId: "user_b",
      expoPushToken: "ExponentPushToken[b]",
      createdAt: now,
      lastSeenAt: now,
    },
  ]);
  await db.insert(schema.project).values({
    id: "prj_ops",
    userId: "user_a",
    name: "Ops",
    normalizedName: "ops",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.service).values({
    id: "svc_seed",
    userId: "user_a",
    title: "Monitor",
    tokenHash: "seed-hash",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.event).values(
    [0, 1, 2].map((index) => ({
      id: `evt_${index}`,
      serviceId: "svc_seed",
      title: `Event ${index}`,
      body: `Body ${index}`,
      status: "delivered",
      deliveredCount: 1,
      projectId: index === 0 ? "prj_ops" : null,
      createdAt: new Date(BASE + index * 1000),
    })),
  );
  await db.insert(schema.agentNotification).values([
    {
      id: "anot_mine",
      userId: "user_a",
      requesterTokenId: "tok_none",
      title: "Agent",
      body: "Build finished",
      acceptedCount: 1,
      createdAt: new Date(BASE + 5000),
    },
    {
      id: "anot_foreign",
      userId: "user_b",
      requesterTokenId: "tok_foreign",
      title: "Other",
      body: "Not yours",
      acceptedCount: 1,
      createdAt: new Date(BASE + 5000),
    },
  ]);
  const later = new Date(Date.now() + 3_600_000);
  await db.insert(schema.interaction).values([
    {
      id: "int_pending",
      userId: "user_a",
      requesterServiceId: "svc_seed",
      title: "Deploy",
      prompt: "Ship it?",
      kind: "approval",
      choices: ["approve", "deny"],
      actionDigest: "d".repeat(64),
      expiresAt: later,
      createdAt: now,
    },
    {
      id: "int_foreign",
      userId: "user_b",
      requesterTokenId: "tok_foreign",
      title: "Other",
      prompt: "Not yours",
      kind: "yes_no",
      choices: ["yes", "no"],
      actionDigest: "e".repeat(64),
      expiresAt: later,
      createdAt: now,
    },
  ]);
  await db.insert(schema.app).values([
    {
      id: "app_mine_0001",
      userId: "user_a",
      name: "Ops",
      url: "https://ops.example.com/",
      origin: "https://ops.example.com",
      consentedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "app_taken_001",
      userId: "user_a",
      name: "Taken",
      url: "https://taken.example.com/",
      origin: "https://taken.example.com",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "app_foreign_1",
      userId: "user_b",
      name: "Foreign",
      url: "https://foreign.example.com/",
      origin: "https://foreign.example.com",
      createdAt: now,
      updatedAt: now,
    },
  ]);
});

describe("agent OpenAPI document", () => {
  it("is public and documents every registered agent route", async () => {
    const response = await call("GET", "/api/agent/openapi.json", null);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const document = (await response.json()) as {
      openapi: string;
      servers: { url: string }[];
      paths: Record<string, Record<string, { "x-hark-scopes": string[] }>>;
    };
    expect(document.openapi).toBe("3.1.0");
    expect(document.servers[0]?.url).toMatch(/^https?:\/\/[^/]+\/api\/agent$/);

    const prefix = openApi.AGENT_API_PREFIX;
    const registered = new Set(
      app.routes
        .filter(
          (route) =>
            route.path.startsWith(`${prefix}/`) &&
            route.method !== "ALL" &&
            !route.path.endsWith("*") &&
            route.path !== `${prefix}/openapi.json`,
        )
        .map(
          (route) =>
            `${route.method.toLowerCase()} ${route.path
              .slice(prefix.length)
              .replace(/:(\w+)/g, "{$1}")}`,
        ),
    );
    const documented = new Set(
      Object.entries(document.paths).flatMap(([path, item]) =>
        Object.keys(item).map((method) => `${method} ${path}`),
      ),
    );
    expect([...registered].filter((route) => !documented.has(route))).toEqual([]);
    expect([...documented].filter((route) => !registered.has(route))).toEqual([]);
    expect(registered.size).toBeGreaterThan(30);
  });

  it("generates request bodies from the zod contracts", async () => {
    const document = openApi.agentOpenApiDocument as unknown as {
      paths: Record<
        string,
        Record<
          string,
          { requestBody?: { content: Record<string, { schema: { properties: object } }> } }
        >
      >;
    };
    const body = document.paths["/apps/{id}"]?.patch?.requestBody?.content["application/json"];
    expect(Object.keys(body?.schema.properties ?? {}).sort()).toEqual([
      "iconUrl",
      "name",
      "project",
      "url",
    ]);
  });
});

describe("agent services", () => {
  it("gets, updates, rotates, and deletes an owned service", async () => {
    const created = await call("POST", "/api/agent/services", FULL, { title: "Deploys" });
    expect(created.status).toBe(201);
    const { service, webhookUrl } = (await created.json()) as ServiceCreatedResponse;

    const read = await call("GET", `/api/agent/services/${service.id}`, READ_ONLY);
    expect(read.status).toBe(200);
    const readBody = (await read.json()) as { service: Record<string, unknown> };
    expect(readBody.service).toMatchObject({ id: service.id, title: "Deploys" });
    // Read scopes never see the credential-bearing webhook URL.
    expect(readBody.service).not.toHaveProperty("webhookUrl");

    const updated = await call("PATCH", `/api/agent/services/${service.id}`, FULL, {
      title: "Deploy bot",
      url: "https://example.com/deploys",
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      service: { title: "Deploy bot", url: "https://example.com/deploys" },
    });
    expect((await call("PATCH", `/api/agent/services/${service.id}`, FULL, {})).status).toBe(400);

    const rotated = await call("POST", `/api/agent/services/${service.id}/rotate`, FULL);
    expect(rotated.status).toBe(200);
    const rotatedBody = (await rotated.json()) as ServiceCreatedResponse;
    expect(rotatedBody.webhookUrl).toMatch(/\/hooks\//);
    expect(rotatedBody.webhookUrl).not.toBe(webhookUrl);
    expect(rotatedBody.service.webhookUrl).toBe(rotatedBody.webhookUrl);

    expect((await call("DELETE", `/api/agent/services/${service.id}`, FULL)).status).toBe(200);
    expect((await call("GET", `/api/agent/services/${service.id}`, FULL)).status).toBe(404);
  });

  it("hides other accounts' services and enforces scopes", async () => {
    expect((await call("GET", "/api/agent/services/svc_seed", FOREIGN)).status).toBe(404);
    expect(
      (await call("PATCH", "/api/agent/services/svc_seed", FOREIGN, { title: "x" })).status,
    ).toBe(404);
    expect((await call("POST", "/api/agent/services/svc_seed/rotate", FOREIGN)).status).toBe(404);
    expect((await call("DELETE", "/api/agent/services/svc_seed", FOREIGN)).status).toBe(404);
    const denied = await call("PATCH", "/api/agent/services/svc_seed", READ_ONLY, { title: "x" });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({
      error: "Insufficient scope",
      required: ["services:write"],
    });
    expect((await call("GET", "/api/agent/services/svc_seed", null)).status).toBe(401);
  });
});

describe("agent devices", () => {
  it("removes an owned device with devices:write only", async () => {
    expect((await call("DELETE", "/api/agent/devices/dev_a2", READ_ONLY)).status).toBe(403);
    expect((await call("DELETE", "/api/agent/devices/dev_b", FULL)).status).toBe(404);
    expect((await call("DELETE", "/api/agent/devices/dev_a2", FULL)).status).toBe(200);
    const list = (await (await call("GET", "/api/agent/devices", READ_ONLY)).json()) as {
      devices: Array<{ id: string }>;
    };
    expect(list.devices.map((device) => device.id)).toEqual(["dev_a1"]);
    expect((await call("POST", "/api/agent/devices", FULL, {})).status).toBe(404);
  });
});

describe("agent inbox", () => {
  it("lists projects and pages notifications with the session DTOs", async () => {
    const projects = await call("GET", "/api/agent/inbox/projects", READ_ONLY);
    expect(projects.status).toBe(200);
    const projectsBody = (await projects.json()) as InboxProjectsDto;
    expect(projectsBody.projects.map((project) => project.name)).toContain("Ops");
    expect(projectsBody.totalUnread).toBeGreaterThanOrEqual(4);

    const first = (await (
      await call("GET", "/api/agent/inbox/notifications?limit=2", READ_ONLY)
    ).json()) as InboxNotificationPageDto;
    expect(first.items.map((item) => item.id)).toEqual(["notification:anot_mine", "event:evt_2"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = (await (
      await call(
        "GET",
        `/api/agent/inbox/notifications?limit=2&cursor=${first.nextCursor}`,
        READ_ONLY,
      )
    ).json()) as InboxNotificationPageDto;
    expect(second.items.map((item) => item.id)).toEqual(["event:evt_1", "event:evt_0"]);

    const filtered = (await (
      await call("GET", "/api/agent/inbox/notifications?project=prj_ops", READ_ONLY)
    ).json()) as InboxNotificationPageDto;
    expect(filtered.items.map((item) => item.id)).toEqual(["event:evt_0"]);
    expect((await call("GET", "/api/agent/inbox/notifications?limit=0", READ_ONLY)).status).toBe(
      400,
    );

    const detail = await call("GET", "/api/agent/inbox/notifications/event:evt_1", READ_ONLY);
    expect(detail.status).toBe(200);
    expect(
      ((await detail.json()) as { notification: InboxNotificationDetailDto }).notification,
    ).toMatchObject({ body: "Body 1", sourceName: "Monitor" });
    expect(
      (await call("GET", "/api/agent/inbox/notifications/notification:anot_foreign", READ_ONLY))
        .status,
    ).toBe(404);
  });

  it("marks notifications read and unread with inbox:write", async () => {
    const path = "/api/agent/inbox/notifications/event:evt_1";
    expect((await call("POST", `${path}/read`, READ_ONLY)).status).toBe(403);
    const read = await call("POST", `${path}/read`, FULL);
    expect(await read.json()).toMatchObject({ ok: true, readAt: expect.any(String) });
    expect(await (await call("POST", `${path}/read`, FULL)).json()).toMatchObject({
      idempotent: true,
    });
    expect(await (await call("POST", `${path}/unread`, FULL)).json()).toEqual({
      ok: true,
      readAt: null,
    });
    expect(
      (await call("POST", "/api/agent/inbox/notifications/event:evt_1/read", FOREIGN)).status,
    ).toBe(404);

    const page = (await (
      await call("GET", "/api/agent/inbox/notifications", FULL)
    ).json()) as InboxNotificationPageDto;
    const readAll = await call("POST", "/api/agent/inbox/notifications/read-all", FULL, {
      readThrough: page.readThroughToken,
      project: "prj_ops",
    });
    expect(await readAll.json()).toEqual({ ok: true, updated: 1 });
    expect(
      (
        await call("POST", "/api/agent/inbox/notifications/read-all", FULL, {
          readThrough: "bogus!",
        })
      ).status,
    ).toBe(400);
  });
});

describe("agent activity feed and interactions", () => {
  it("returns the session activity feed DTO under events:read", async () => {
    const response = await call("GET", "/api/agent/activity-feed?filter=notification", VICTIM);
    expect(response.status).toBe(200);
    const body = (await response.json()) as InboxActivityPageDto;
    expect(body.pageSize).toBe(20);
    expect(body.items.every((item) => item.kind === "notification")).toBe(true);
    expect(body.total).toBeGreaterThanOrEqual(4);
    expect((await call("GET", "/api/agent/activity-feed?filter=nope", VICTIM)).status).toBe(400);
    expect((await call("GET", "/api/agent/activity-feed", READ_ONLY)).status).toBe(403);
  });

  it("lists the account's pending prompts but offers no way to answer them", async () => {
    const response = await call("GET", "/api/agent/interactions", READ_ONLY);
    expect(response.status).toBe(200);
    const { interactions } = (await response.json()) as { interactions: InboxInteractionDto[] };
    expect(interactions.map((item) => item.id)).toEqual(["int_pending"]);
    expect(interactions[0]).toMatchObject({ sourceName: "Monitor", status: "pending" });

    const respond = await call("POST", "/api/agent/interactions/int_pending/respond", FULL, {
      action: "approve",
      deviceId: "dev_a1",
      actionDigest: "d".repeat(64),
    });
    expect(respond.status).toBe(404);
  });
});

describe("agent notification withdrawal", () => {
  it("sends a silent withdraw command and marks the inbox copy read", async () => {
    expect(
      (await call("POST", "/api/agent/notifications/anot_mine/withdraw", READ_ONLY)).status,
    ).toBe(403);
    expect(
      (await call("POST", "/api/agent/notifications/anot_foreign/withdraw", FULL)).status,
    ).toBe(404);

    pushState.accept = false;
    expect((await call("POST", "/api/agent/notifications/anot_mine/withdraw", FULL)).status).toBe(
      502,
    );
    pushState.accept = true;
    sent.length = 0;

    const response = await call(
      "POST",
      "/api/agent/notifications/notification:anot_mine/withdraw",
      FULL,
    );
    expect(response.status).toBe(200);
    expect((await response.json()) as AgentNotificationWithdrawResponse).toEqual({
      ok: true,
      notificationId: "anot_mine",
      status: "withdrawn",
      accepted: 1,
    });
    expect(sent).toEqual([
      {
        to: "ExponentPushToken[a1]",
        data: { v: 1, command: "notification.withdraw", eventId: "anot_mine" },
        _contentAvailable: true,
      },
    ]);
    const detail = (await (
      await call("GET", "/api/agent/inbox/notifications/notification:anot_mine", FULL)
    ).json()) as { notification: InboxNotificationDetailDto };
    expect(detail.notification.readAt).toEqual(expect.any(String));
  });
});

describe("agent apps", () => {
  it("reads and updates metadata but never sharing or consent", async () => {
    const read = await call("GET", "/api/agent/apps/app_mine_0001", READ_ONLY);
    expect(read.status).toBe(200);
    expect((await call("GET", "/api/agent/apps/app_foreign_1", FULL)).status).toBe(404);

    const renamed = await call("PATCH", "/api/agent/apps/app_mine_0001", FULL, {
      name: "Ops board",
      project: "Ops",
      url: "https://ops.example.com/board",
    });
    expect(renamed.status).toBe(200);
    const renamedApp = ((await renamed.json()) as { app: AppDto }).app;
    expect(renamedApp).toMatchObject({
      name: "Ops board",
      projectId: "prj_ops",
      url: "https://ops.example.com/board",
    });
    // Same origin: the owner's approval still applies.
    expect(renamedApp.consentedAt).toEqual(expect.any(String));

    for (const body of [{ shareEmail: true }, { consent: true }, { name: "x", shareName: false }]) {
      expect((await call("PATCH", "/api/agent/apps/app_mine_0001", FULL, body)).status).toBe(400);
    }
    expect(
      (
        await call("PATCH", "/api/agent/apps/app_mine_0001", FULL, {
          url: "https://taken.example.com/",
        })
      ).status,
    ).toBe(409);
    expect(
      (await call("PATCH", "/api/agent/apps/app_foreign_1", FULL, { name: "Mine" })).status,
    ).toBe(404);

    const moved = await call("PATCH", "/api/agent/apps/app_mine_0001", FULL, {
      url: "https://new.example.com/",
      project: null,
      iconUrl: null,
    });
    const movedApp = ((await moved.json()) as { app: AppDto }).app;
    expect(movedApp).toMatchObject({
      origin: "https://new.example.com",
      consentedAt: null,
      projectId: null,
      iconUrl: null,
    });
  });

  it("revokes sign-in and exposes no pass issuance", async () => {
    await db
      .update(schema.app)
      .set({ consentedAt: new Date() })
      .where((await import("drizzle-orm")).eq(schema.app.id, "app_taken_001"));
    expect((await call("POST", "/api/agent/apps/app_taken_001/revoke", READ_ONLY)).status).toBe(
      403,
    );
    const revoked = await call("POST", "/api/agent/apps/app_taken_001/revoke", FULL);
    expect(revoked.status).toBe(200);
    expect(((await revoked.json()) as { app: AppDto }).app.consentedAt).toBeNull();
    expect((await call("POST", "/api/agent/apps/app_foreign_1/revoke", FULL)).status).toBe(404);
    expect((await call("POST", "/api/agent/apps/app_taken_001/pass", FULL, {})).status).toBe(404);
  });

  it("tells an app's owner once when their personal app is added", async () => {
    const url = "https://personal.example.com/";
    const created = await call("POST", "/api/agent/apps", FULL, { name: "Personal Board", url });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { app: AppDto; created: boolean };
    expect(body.created).toBe(true);

    const notices = () =>
      db
        .select()
        .from(schema.agentNotification)
        .where(eq(schema.agentNotification.appId, body.app.id));
    const first = await notices();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      userId: "user_a",
      title: "Personal Board is ready",
      sourceName: "Sidetone",
      appId: body.app.id,
    });

    // The same URL again updates the app instead of adding one, so no second notice.
    const updated = await call("POST", "/api/agent/apps", FULL, {
      name: "Personal Board renamed",
      url,
    });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as { created: boolean }).created).toBe(false);
    expect(await notices()).toHaveLength(1);
  });
});

describe("agent billing", () => {
  it("returns the constant free billing payload under billing:read only", async () => {
    const response = await call("GET", "/api/agent/billing", FULL);
    expect(response.status).toBe(200);
    expect((await response.json()) as BillingDto).toEqual({
      configured: false,
      plan: "free",
      priceMonthly: 0,
      features: { deviceRouting: true },
      limits: {
        devices: null,
        notificationsPerMonth: 0,
        servicePerMinute: 300,
        accountPerMinute: 1500,
      },
      usage: { notificationsRemaining: null },
    });
    expect((await call("GET", "/api/agent/billing", READ_ONLY)).status).toBe(403);
    expect((await call("POST", "/api/agent/billing/checkout", FULL)).status).toBe(404);
    expect((await call("POST", "/api/agent/billing/portal", FULL)).status).toBe(404);
  });
});

describe("agent token management", () => {
  it("lists tokens without secrets and revokes another token of the account", async () => {
    expect((await call("GET", "/api/agent/tokens", READ_ONLY)).status).toBe(403);
    const response = await call("GET", "/api/agent/tokens", FULL);
    expect(response.status).toBe(200);
    const { tokens } = (await response.json()) as { tokens: ApiTokenDto[] };
    expect(tokens.map((token) => token.id).sort()).toEqual([
      "tok_full",
      "tok_none",
      "tok_read",
      "tok_victim",
    ]);
    const serialized = JSON.stringify(tokens);
    for (const secret of [FULL, READ_ONLY, NONE, VICTIM]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain("tokenHash");

    expect((await call("DELETE", "/api/agent/tokens/tok_foreign", FULL)).status).toBe(404);
    expect((await call("GET", "/api/agent/auth/status", VICTIM)).status).toBe(200);
    expect((await call("DELETE", "/api/agent/tokens/tok_victim", FULL)).status).toBe(200);
    expect((await call("GET", "/api/agent/auth/status", VICTIM)).status).toBe(401);
    expect((await call("DELETE", "/api/agent/tokens/tok_victim", FULL)).status).toBe(404);
  });

  it("cannot create tokens", async () => {
    const response = await call("POST", "/api/agent/tokens", FULL, {
      name: "escalated",
      scopes: ["tokens:manage"],
    });
    expect(response.status).toBe(404);
  });
});

describe("agent feedback", () => {
  it("stores reports from any token and limits them per account", async () => {
    const created = await call("POST", "/api/agent/feedback", FOREIGN, {
      message: "notify returned 500",
      context: "sidetone notify --stdin",
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { feedback: { id: string; kind: string } };
    expect(body.feedback.kind).toBe("bug");
    const [row] = await db
      .select()
      .from(schema.feedback)
      .where(eq(schema.feedback.id, body.feedback.id));
    expect(row).toMatchObject({ message: "notify returned 500", tokenId: "tok_foreign" });

    expect((await call("POST", "/api/agent/feedback", FOREIGN, { message: " " })).status).toBe(400);
    expect((await call("POST", "/api/agent/feedback", null, { message: "hi" })).status).toBe(401);

    for (let index = 0; index < 4; index += 1) {
      const more = await call("POST", "/api/agent/feedback", FOREIGN, {
        message: `report ${index}`,
      });
      expect(more.status).toBe(201);
    }
    const limited = await call("POST", "/api/agent/feedback", FOREIGN, { message: "one too many" });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: "rate_limited" });
  });
});

// ---------------------------------------------------------------------------
// Ask uploads: upload tokens, streamed content, quotas, attaching, retention
// ---------------------------------------------------------------------------

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("not really a picture"),
]);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function uploadToken(secret = FULL): Promise<string> {
  const response = await call("POST", "/api/agent/asks/upload-token", secret, {});
  expect(response.status).toBe(201);
  return ((await response.json()) as { uploadToken: string }).uploadToken;
}

async function startUpload(secret: string, name: string, bytes: Buffer, extra: object = {}) {
  return call("POST", "/api/agent/uploads", secret, {
    name,
    size: bytes.length,
    sha256: sha256(bytes),
    ...extra,
  });
}

function sendContent(
  secret: string | null,
  id: string,
  bytes: Buffer,
  headers: Record<string, string> = {},
) {
  return app.request(`/api/agent/uploads/${id}/content`, {
    method: "POST",
    headers: {
      ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      "content-type": "application/octet-stream",
      "content-length": String(bytes.length),
      ...headers,
    },
    body: new Uint8Array(bytes),
  });
}

async function uploadFile(secret: string, name: string, bytes: Buffer, extra: object = {}) {
  const created = await startUpload(secret, name, bytes, extra);
  expect(created.status).toBe(201);
  const body = (await created.json()) as { upload: { id: string }; needsContent: boolean };
  if (body.needsContent)
    expect((await sendContent(secret, body.upload.id, bytes)).status).toBe(200);
  return body.upload.id;
}

async function uploadRow(id: string) {
  const [row] = await db.select().from(schema.askUpload).where(eq(schema.askUpload.id, id));
  return row;
}

describe("ask uploads", () => {
  it("issues upload tokens that can only upload", async () => {
    const response = await call("POST", "/api/agent/asks/upload-token", FULL, {});
    expect(response.status).toBe(201);
    const issued = (await response.json()) as {
      uploadToken: string;
      command: string;
      maxFiles: number;
      maxBytes: number;
      maxFileBytes: number;
      expiresAt: string;
    };
    expect(issued.uploadToken).toMatch(/^hark_upl_[A-Za-z0-9_-]{43}$/);
    expect(issued).toMatchObject({ maxFiles: 20, maxBytes: 524_288_000, maxFileBytes: 52_428_800 });
    expect(issued.command).toMatch(
      new RegExp(
        `^HARK_API_URL=https?://\\S+ HARK_UPLOAD_TOKEN=${issued.uploadToken} sidetone ask upload$`,
      ),
    );
    expect(Date.parse(issued.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    const grants = await db.select().from(schema.askUploadGrant);
    expect(JSON.stringify(grants)).not.toContain(issued.uploadToken);

    for (const [method, path] of [
      ["GET", "/api/agent/asks"],
      ["POST", "/api/agent/asks"],
      ["GET", "/api/agent/auth/status"],
      ["POST", "/api/agent/asks/upload-token"],
      ["GET", "/api/agent/interactions"],
    ] as const) {
      expect(
        (await call(method, path, issued.uploadToken, method === "POST" ? {} : undefined)).status,
      ).toBe(401);
    }
    expect((await call("POST", "/api/agent/asks/upload-token", READ_ONLY, {})).status).toBe(403);
    expect((await startUpload(READ_ONLY, "a.png", PNG)).status).toBe(403);
  });

  it("streams a file with an upload token, sniffs its type and attaches it", async () => {
    const token = await uploadToken();
    const created = await startUpload(token, "../shots/before.png", PNG, {
      contentType: "text/html",
      context: { repo: "hark", branch: "asks", sessionId: "ses_upload01" },
    });
    expect(created.status).toBe(201);
    const { upload, needsContent } = (await created.json()) as {
      upload: { id: string; name: string; status: string };
      needsContent: boolean;
    };
    expect(needsContent).toBe(true);
    expect(upload).toMatchObject({ name: ".._shots_before.png", status: "pending" });
    const content = await sendContent(token, upload.id, PNG);
    expect(content.status).toBe(200);
    expect(await content.json()).toMatchObject({
      upload: { status: "ready", kind: "image", contentType: "image/png", reused: false },
    });
    const row = await uploadRow(upload.id);
    expect(row?.blobKey).toBe(`asks/user_a/${upload.id}`);
    expect(existsSync(join(ATTACHMENTS_DIR, row?.blobKey ?? "x"))).toBe(true);
    // Done once: a second content request is refused.
    expect((await sendContent(token, upload.id, PNG)).status).toBe(409);

    expect(
      (
        await call("POST", "/api/agent/asks", FULL, {
          title: "Unknown field?",
          prompt: "Should reject.",
          iconUrl: "https://example.com/icon.png",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/agent/asks", FULL, {
          title: "Bad icon?",
          prompt: "Should reject http.",
          imageUrl: "http://example.com/icon.png",
        })
      ).status,
    ).toBe(400);

    sent.length = 0;
    const ask = await call("POST", "/api/agent/asks", FULL, {
      title: "Which screenshot?",
      prompt: "Pick one.",
      kind: "yes_no",
      imageUrl: "https://example.com/project-icon.png",
      attachments: [{ uploadId: upload.id, caption: "Before" }],
    });
    expect(ask.status).toBe(201);
    const { ask: created2 } = (await ask.json()) as {
      ask: {
        id: string;
        projectId: string | null;
        projectName: string | null;
        imageUrl: string | null;
      };
    };
    expect(created2.imageUrl).toBe("https://example.com/project-icon.png");
    expect(sent[0]).not.toHaveProperty("categoryId");
    expect(sent[0]).toMatchObject({
      richContent: { image: "https://example.com/project-icon.png" },
      data: { avatarUrl: "https://example.com/project-icon.png" },
    });
    const detail = (await (
      await call("GET", `/api/agent/interactions/${created2.id}`, FULL)
    ).json()) as {
      interaction: { ask: { attachments: unknown[]; context: Record<string, unknown> } };
    };
    expect(detail.interaction.ask.attachments).toEqual([
      {
        id: expect.stringMatching(/^att_/),
        name: ".._shots_before.png",
        caption: "Before",
        kind: "image",
        contentType: "image/png",
        size: PNG.length,
        path: expect.stringMatching(new RegExp(`^/api/asks/${created2.id}/attachments/att_`)),
      },
    ]);
    expect(detail.interaction.ask.context).toMatchObject({
      repo: "hark",
      branch: "asks",
      sessionId: "ses_upload01",
    });
    expect(detail.interaction.ask.context).not.toHaveProperty("openUrl");
    expect(detail.interaction.ask.context).not.toHaveProperty("serverKey");
    // Upload context.repo auto-buckets the ask into the matching project.
    expect(created2.projectName).toBe("hark");
  });

  it("refuses bad content before or while reading it, and keeps the upload retryable", async () => {
    const token = await uploadToken();
    const created = (await (await startUpload(token, "a.txt", PNG)).json()) as {
      upload: { id: string };
    };
    const id = created.upload.id;

    const wrong = Buffer.from(PNG);
    wrong[PNG.length - 1] = 0;
    const mismatch = await sendContent(token, id, wrong);
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ code: "checksum_mismatch" });
    const row = await uploadRow(id);
    expect(row?.status).toBe("pending");
    expect(existsSync(join(ATTACHMENTS_DIR, row?.blobKey ?? "x"))).toBe(false);
    expect(existsSync(join(ATTACHMENTS_DIR, `${row?.blobKey}.part`))).toBe(false);

    const short = await sendContent(token, id, PNG.subarray(1));
    expect(short.status).toBe(400);
    expect(await short.json()).toMatchObject({ code: "size_mismatch" });

    // No Content-Length (a chunked body): refused before anything reads it,
    // with or without credentials.
    for (const secret of [token, null]) {
      const chunked = await app.request(`/api/agent/uploads/${id}/content`, {
        method: "POST",
        headers: secret ? { authorization: `Bearer ${secret}` } : {},
        body: Readable.toWeb(Readable.from([PNG])) as unknown as ReadableStream,
        duplex: "half",
      } as RequestInit);
      expect(chunked.status).toBe(411);
    }
    const tooLarge = await sendContent(null, id, PNG, { "content-length": "52428801" });
    expect(tooLarge.status).toBe(413);
    expect((await sendContent(null, id, PNG)).status).toBe(401);
    // Another credential, even of the same account, can't send this upload's bytes.
    expect((await sendContent(FULL, id, PNG)).status).toBe(404);
    expect((await sendContent(FOREIGN, id, PNG)).status).toBe(404);

    // One request owns an upload at a time.
    await db
      .update(schema.askUpload)
      .set({ status: "uploading" })
      .where(eq(schema.askUpload.id, id));
    const busy = await sendContent(token, id, PNG);
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: "upload_in_progress" });
    await db.update(schema.askUpload).set({ status: "pending" }).where(eq(schema.askUpload.id, id));
    expect((await sendContent(token, id, PNG)).status).toBe(200);
  });

  it("reuses an identical upload only for the same token and name", async () => {
    const bytes = Buffer.from("same bytes for dedup");
    const first = await uploadFile(FULL, "notes.txt", bytes);
    const again = await startUpload(FULL, "notes.txt", bytes);
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({
      needsContent: false,
      upload: { id: first, reused: true },
    });
    const renamed = (await (await startUpload(FULL, "other.txt", bytes)).json()) as {
      upload: { id: string };
    };
    expect(renamed.upload.id).not.toBe(first);
    const viaToken = (await (
      await startUpload(await uploadToken(), "notes.txt", bytes)
    ).json()) as {
      upload: { id: string };
    };
    // An upload token acts for the token that issued it, so this one matches too.
    expect(viaToken.upload.id).toBe(first);
    const foreign = (await (await startUpload(FOREIGN, "notes.txt", bytes)).json()) as {
      upload: { id: string };
    };
    expect(foreign.upload.id).not.toBe(first);
  });

  it("never lets a dedup hit change an upload's context, so a leaked token can't plant a session (L1)", async () => {
    const bytes = Buffer.from("plain bytes, no context");
    const id = await uploadFile(FULL, "plain.txt", bytes);
    const leaked = await uploadToken();
    const planted = await startUpload(leaked, "plain.txt", bytes, {
      context: { sessionId: "ses_attacker0001", client: "evil-client", repo: "evil-repo" },
    });
    expect(planted.status).toBe(201);
    expect(await planted.json()).toMatchObject({
      upload: { id, reused: true },
      needsContent: false,
    });
    expect((await uploadRow(id))?.context).toBeNull();
    const ask = (await (
      await call("POST", "/api/agent/asks", FULL, {
        title: "Q?",
        prompt: "P",
        attachments: [{ uploadId: id }],
      })
    ).json()) as { ask: { id: string } };
    const detail = (await (
      await call("GET", `/api/agent/interactions/${ask.ask.id}`, FULL)
    ).json()) as {
      interaction: { ask: { context: unknown } };
    };
    expect(detail.interaction.ask.context).toBeNull();
  });

  it("enforces per-token, storage, daily and token-issuing limits", async () => {
    const token = await uploadToken();
    await db.update(schema.askUploadGrant).set({ filesUsed: 20 });
    const limited = await startUpload(token, "x.txt", Buffer.from("x1"));
    expect(limited.status).toBe(409);
    expect(await limited.json()).toMatchObject({ code: "token_limit" });

    const now = new Date();
    const { like } = await import("drizzle-orm");
    const filler = (id: string, size: number, status: string) => ({
      id,
      userId: "user_a",
      tokenId: "tok_full",
      name: "big.bin",
      size,
      sha256: "0".repeat(64),
      blobKey: `asks/user_a/${id}`,
      status,
      createdAt: now,
    });
    await db.insert(schema.askUpload).values(filler("upl_quota_storage", 2 * 1024 ** 3, "pending"));
    const storage = await startUpload(FULL, "y.txt", Buffer.from("y1"));
    expect(storage.status).toBe(429);
    expect(await storage.json()).toMatchObject({ code: "quota_exceeded", limit: "storage" });
    await db.delete(schema.askUpload).where(eq(schema.askUpload.id, "upl_quota_storage"));

    // Declared but never sent (a leaked token's way to burn the day): once
    // failed or swept they count nothing (security review L2).
    await db
      .insert(schema.askUpload)
      .values(
        Array.from({ length: 200 }, (_, index) => filler(`upl_quota_day_${index}`, 1, "deleted")),
      );
    const declaredOnly = await startUpload(FULL, "declared.txt", Buffer.from("d1"));
    expect(declaredOnly.status).toBe(201);
    // Failed attempts whose bytes arrived count toward the day (deleted rows are kept).
    await db
      .update(schema.askUpload)
      .set({ receivedBytes: 1 })
      .where(like(schema.askUpload.id, "upl_quota_day_%"));
    const daily = await startUpload(FULL, "z.txt", Buffer.from("z1"));
    expect(daily.status).toBe(429);
    expect(daily.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(await daily.json()).toMatchObject({ code: "quota_exceeded", limit: "daily" });
    await db.delete(schema.askUpload).where(like(schema.askUpload.id, "upl_quota_day_%"));

    const tooLarge = await startUpload(FULL, "huge.bin", Buffer.from("h"), { size: 52_428_801 });
    expect(tooLarge.status).toBe(413);

    await db.insert(schema.askUploadGrant).values(
      Array.from({ length: 30 }, (_, index) => ({
        id: `upg_quota_${index}`,
        userId: "user_b",
        tokenId: "tok_foreign",
        tokenHash: `quota_hash_${index}`,
        maxFiles: 20,
        maxBytes: 1,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      })),
    );
    const tokens = await call("POST", "/api/agent/asks/upload-token", FOREIGN, {});
    expect(tokens.status).toBe(429);
    expect(await tokens.json()).toMatchObject({ limit: "tokens" });
  });

  it("stops an upload token with its grant or its issuing token", async () => {
    const token = await uploadToken();
    const { resolveUploadToken } = await import("../lib/asks");
    expect(resolveUploadToken(token)).toMatchObject({ userId: "user_a", tokenId: "tok_full" });
    await db
      .update(schema.askUploadGrant)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(
        eq(schema.askUploadGrant.tokenHash, (await import("../lib/asks")).hashUploadToken(token)),
      );
    expect((await startUpload(token, "late.txt", Buffer.from("late"))).status).toBe(401);

    const another = await uploadToken();
    await db
      .update(schema.apiToken)
      .set({ revokedAt: new Date() })
      .where(eq(schema.apiToken.id, "tok_full"));
    expect((await startUpload(another, "late.txt", Buffer.from("late"))).status).toBe(401);
    await db
      .update(schema.apiToken)
      .set({ revokedAt: null })
      .where(eq(schema.apiToken.id, "tok_full"));
    expect((await startUpload(another, "late.txt", Buffer.from("late"))).status).toBe(201);
  });

  it("attaches only this account's ready uploads younger than a week", async () => {
    const ask = (uploadId: string) =>
      call("POST", "/api/agent/asks", FULL, {
        title: "Q?",
        prompt: "P",
        attachments: [{ uploadId }],
      });
    const unknown = await ask("upl_AAAAAAAAAAAAAAAA");
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ code: "upload_not_found" });
    const foreign = await uploadFile(FOREIGN, "theirs.txt", Buffer.from("theirs"));
    expect((await ask(foreign)).status).toBe(400);
    const pending = (await (
      await startUpload(FULL, "pending.txt", Buffer.from("pending"))
    ).json()) as {
      upload: { id: string };
    };
    const notReady = await ask(pending.upload.id);
    expect(notReady.status).toBe(409);
    expect(await notReady.json()).toMatchObject({ code: "upload_not_ready" });
    const old = await uploadFile(FULL, "old.txt", Buffer.from("old enough"));
    await db
      .update(schema.askUpload)
      .set({ createdAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(schema.askUpload.id, old));
    const expired = await ask(old);
    expect(expired.status).toBe(410);
    expect(await expired.json()).toMatchObject({ code: "upload_expired" });
  });

  it("answers 503 for uploads while attachments are off; asks without files still work", async () => {
    const { setBlobStoreForTests } = await import("../lib/blob-store");
    setBlobStoreForTests(null);
    try {
      const token = await call("POST", "/api/agent/asks/upload-token", FULL, {});
      expect(token.status).toBe(503);
      expect(await token.json()).toMatchObject({ code: "uploads_unavailable" });
      expect((await startUpload(FULL, "a.txt", Buffer.from("a"))).status).toBe(503);
      expect(
        (await call("POST", "/api/agent/asks", FULL, { title: "Q?", prompt: "P" })).status,
      ).toBe(201);
    } finally {
      setBlobStoreForTests(undefined);
    }
  });

  it("stores with the disk driver atomically and reads ranges", async () => {
    const { createDiskBlobStore, BlobMismatchError } = await import("../lib/blob-store");
    const root = mkdtempSync(join(tmpdir(), "hark-disk-"));
    try {
      const store = createDiskBlobStore(root);
      const bytes = Buffer.from("0123456789");
      await store.put("asks/user_x/upl_disk", Readable.from([bytes]), {
        size: 10,
        sha256: sha256(bytes),
      });
      const ranged = await store.get("asks/user_x/upl_disk", { start: 2, end: 5 });
      expect(ranged?.size).toBe(10);
      expect(Buffer.concat((await ranged?.body.toArray()) ?? []).toString()).toBe("2345");
      await expect(
        store.put("asks/user_x/upl_bad", Readable.from([bytes]), {
          size: 10,
          sha256: "0".repeat(64),
        }),
      ).rejects.toBeInstanceOf(BlobMismatchError);
      await expect(
        store.put("asks/user_x/upl_long", Readable.from([bytes]), {
          size: 9,
          sha256: sha256(bytes),
        }),
      ).rejects.toMatchObject({ reason: "size_mismatch" });
      expect(existsSync(join(root, "asks/user_x/upl_bad"))).toBe(false);
      expect(existsSync(join(root, "asks/user_x/upl_bad.part"))).toBe(false);
      // A body the upload route already verifies is not hashed again (L6):
      // the driver trusts the caller's VerifyingStream.
      await store.put("asks/user_x/upl_trusted", Readable.from([bytes]), {
        size: 10,
        sha256: "0".repeat(64),
        verified: true,
      });
      expect(existsSync(join(root, "asks/user_x/upl_trusted"))).toBe(true);
      expect(await store.get("asks/user_x/missing")).toBeNull();
      await store.delete("asks/user_x/upl_disk");
      await store.delete("asks/user_x/upl_disk");
      expect(await store.get("asks/user_x/upl_disk")).toBeNull();
      await expect(store.get("../etc/passwd")).rejects.toThrow("Invalid blob key");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("decides the served type from the bytes, not the declared type", async () => {
    const { classifyUpload } = await import("../lib/asks");
    const of = (
      head: Buffer | string,
      name = "file",
      declaredType: string | null = null,
      size?: number,
    ) =>
      classifyUpload({
        head: Buffer.isBuffer(head) ? head : Buffer.from(head, "latin1"),
        name,
        declaredType,
        size: size ?? head.length,
      });
    expect(of(PNG)).toEqual({ kind: "image", contentType: "image/png" });
    expect(of(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toMatchObject({ contentType: "image/jpeg" });
    expect(of("GIF89a")).toMatchObject({ contentType: "image/gif" });
    expect(of("RIFF\0\0\0\0WEBPVP8 ")).toMatchObject({ contentType: "image/webp" });
    expect(of("\0\0\0\x18ftypheic")).toMatchObject({ kind: "image", contentType: "image/heic" });
    expect(of("\0\0\0\x18ftypisom")).toEqual({ kind: "video", contentType: "video/mp4" });
    expect(of("\0\0\0\x14ftypqt  ")).toEqual({ kind: "video", contentType: "video/quicktime" });
    expect(of("%PDF-1.7")).toEqual({ kind: "pdf", contentType: "application/pdf" });
    expect(of("hello\n", "log.txt")).toEqual({
      kind: "text",
      contentType: "text/plain; charset=utf-8",
    });
    expect(of('{"a":1}', "data", "application/json")).toMatchObject({ kind: "text" });
    expect(of("<svg onload=alert(1)>", "x.svg", "image/svg+xml")).toEqual({
      kind: "file",
      contentType: "application/octet-stream",
    });
    expect(of("<html>", "page.html", "text/html")).toMatchObject({ kind: "file" });
    expect(of("a\0b", "bin.txt")).toMatchObject({ kind: "file" });
    expect(of("big", "big.txt", null, 2 * 1024 * 1024)).toMatchObject({ kind: "file" });
  });

  it("cuts off uploads that stall, trickle or run too long", async () => {
    const { UploadPaceMonitor, UploadPaceError } = await import("../lib/asks");
    const pace = {
      idleMs: 40,
      minBytesPerSecond: 1_000_000,
      graceMs: 60,
      deadlineMs: 10_000,
      checkEveryMs: 10,
    };
    const failure = (monitor: InstanceType<typeof UploadPaceMonitor>) =>
      new Promise<unknown>((resolve) => monitor.once("error", resolve));
    const idle = new UploadPaceMonitor({ ...pace, minBytesPerSecond: 0 });
    expect(await failure(idle)).toMatchObject({ reason: "idle" });
    const slow = new UploadPaceMonitor({ ...pace, idleMs: 10_000 });
    slow.write(Buffer.from("x"));
    expect(await failure(slow)).toMatchObject({ reason: "too_slow" });
    const deadline = new UploadPaceMonitor({
      ...pace,
      idleMs: 10_000,
      minBytesPerSecond: 0,
      deadlineMs: 30,
    });
    const error = await failure(deadline);
    expect(error).toBeInstanceOf(UploadPaceError);
    expect(error).toMatchObject({ reason: "deadline" });
  });

  it("judges the rate over the last window, so an early burst into buffers doesn't excuse a trickle", async () => {
    const { UploadPaceMonitor } = await import("../lib/asks");
    // A minute in production; here 100 ms, with 10 KB/s required.
    const monitor = new UploadPaceMonitor({
      idleMs: 10_000,
      minBytesPerSecond: 10_000,
      graceMs: 100,
      deadlineMs: 10_000,
      checkEveryMs: 10,
    });
    monitor.resume();
    const failed = new Promise<unknown>((resolve) => monitor.once("error", resolve));
    const started = Date.now();
    monitor.write(Buffer.alloc(500_000)); // buffers swallow a burst at the start
    const trickle = setInterval(() => monitor.write(Buffer.from("x")), 20);
    try {
      expect(await failed).toMatchObject({ reason: "too_slow" });
      // A cumulative average (500 KB over the run) would stay above 10 KB/s for 50 s.
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      clearInterval(trickle);
    }
  });

  it("sweeps unfinished, stuck, unattached and long-closed uploads, keeping what open asks use", async () => {
    const asks = await import("../lib/asks");
    const { blobStore } = await import("../lib/blob-store");
    const store = blobStore();
    if (!store) throw new Error("disk store expected");
    const now = Date.now();
    const hours = (n: number) => new Date(now - n * 3_600_000);
    const days = (n: number) => new Date(now - n * 86_400_000);
    const bytes = Buffer.from("swept");
    const row = (id: string, status: string, createdAt: Date) => ({
      id,
      userId: "user_a",
      tokenId: "tok_full",
      name: `${id}.txt`,
      size: bytes.length,
      sha256: sha256(bytes),
      blobKey: `asks/user_a/${id}`,
      status,
      createdAt,
    });
    const rows = [
      row("upl_sweep_pending", "pending", hours(2)),
      row("upl_sweep_fresh", "pending", hours(0.5)),
      row("upl_sweep_stuck", "uploading", hours(3)),
      row("upl_sweep_loose", "ready", hours(25)),
      row("upl_sweep_young", "ready", hours(5)),
      row("upl_sweep_closed", "ready", days(40)),
      row("upl_sweep_open", "ready", days(40)),
      row("upl_sweep_gone", "deleted", days(3)),
    ];
    await db.insert(schema.askUpload).values(rows);
    for (const item of rows) {
      await store.put(item.blobKey, Readable.from([bytes]), {
        size: bytes.length,
        sha256: item.sha256,
      });
    }
    const interactionRow = (id: string, status: string, closedAt: Date | null) => ({
      id,
      userId: "user_a",
      requesterTokenId: "tok_full",
      title: "Swept",
      prompt: "P",
      kind: "reply",
      status,
      choices: ["reply"],
      actionDigest: "d",
      format: "ask",
      expiresAt: new Date(now + 86_400_000),
      createdAt: days(39),
      closedAt,
    });
    await db
      .insert(schema.interaction)
      .values([
        interactionRow("int_sweep_closed", "dismissed", days(31)),
        interactionRow("int_sweep_open_a", "dismissed", days(31)),
        interactionRow("int_sweep_open_b", "pending", null),
      ]);
    await db.insert(schema.askAttachment).values([
      {
        id: "att_sweep_1",
        interactionId: "int_sweep_closed",
        uploadId: "upl_sweep_closed",
        position: 0,
        name: "a",
      },
      {
        id: "att_sweep_2",
        interactionId: "int_sweep_open_a",
        uploadId: "upl_sweep_open",
        position: 0,
        name: "a",
      },
      {
        id: "att_sweep_3",
        interactionId: "int_sweep_open_b",
        uploadId: "upl_sweep_open",
        position: 0,
        name: "a",
      },
    ]);
    const result = await asks.sweepAskUploads();
    // Earlier tests leave an 8-day-old unattached upload, swept here too.
    expect(result).toMatchObject({ pending: 1, stuck: 1, retired: 1 });
    expect(result.unattached).toBeGreaterThanOrEqual(1);
    expect(result.pruned).toBeGreaterThanOrEqual(1);
    const status = async (id: string) => (await uploadRow(id))?.status;
    expect(await status("upl_sweep_pending")).toBe("deleted");
    expect(await status("upl_sweep_fresh")).toBe("pending");
    expect(await status("upl_sweep_stuck")).toBe("deleted");
    expect(await status("upl_sweep_loose")).toBe("deleted");
    expect(await status("upl_sweep_young")).toBe("ready");
    expect(await status("upl_sweep_closed")).toBe("deleted");
    expect(await status("upl_sweep_open")).toBe("ready");
    expect(await uploadRow("upl_sweep_gone")).toBeUndefined();
    for (const id of [
      "upl_sweep_pending",
      "upl_sweep_stuck",
      "upl_sweep_loose",
      "upl_sweep_closed",
    ]) {
      expect(await store.get(`asks/user_a/${id}`)).toBeNull();
    }
    expect(await store.get("asks/user_a/upl_sweep_open")).not.toBeNull();
    // Kept long enough for the daily quota, then pruned.
    expect(await uploadRow("upl_sweep_pending")).toBeDefined();
    expect(asks.ATTACHMENTS_LIFECYCLE_DAYS * 86_400_000).toBeGreaterThan(
      asks.ASK_RETENTION.attachMaxAgeMs + 604_800_000 + asks.ASK_RETENTION.closedAskMs,
    );
  });

  it("deletes an account's stored objects before its rows go", async () => {
    const { deleteAccountAskUploads } = await import("../lib/asks");
    const { blobStore } = await import("../lib/blob-store");
    const id = await uploadFile(FOREIGN, "account.txt", Buffer.from("account bytes"));
    const key = (await uploadRow(id))?.blobKey ?? "";
    expect(await blobStore()?.get(key)).not.toBeNull();
    expect(await deleteAccountAskUploads("user_b")).toBeGreaterThan(0);
    expect(await blobStore()?.get(key)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Code-review fixes: real-server body deadlines and upload pace, slots,
// storage failures, the S3 driver, lenient settings, races, account deletion
// ---------------------------------------------------------------------------

describe("ask uploads under @hono/node-server", () => {
  let port = 0;
  let close: () => Promise<void> = async () => undefined;

  beforeAll(async () => {
    const { serve } = await import("@hono/node-server");
    await new Promise<void>((resolve) => {
      const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve());
      close = () => new Promise((done) => server.close(() => done()));
      server.on("listening", () => {
        port = (server.address() as AddressInfo).port;
      });
    });
  });
  afterAll(() => close());

  interface Sent {
    status?: number;
    body?: string;
    headers?: Record<string, unknown>;
    error?: string;
    ms: number;
  }

  /** Sends chunks with a gap between them; stops writing (without ending) after `stallAfter`. */
  function send(
    path: string,
    headers: Record<string, string>,
    chunks: Buffer[],
    gapMs: number,
    stallAfter = Number.POSITIVE_INFINITY,
  ): Promise<Sent> {
    const started = Date.now();
    return new Promise((resolve) => {
      let settled = false;
      const done = (result: Omit<Sent, "ms">) => {
        if (settled) return;
        settled = true;
        resolve({ ...result, ms: Date.now() - started });
        req.destroy();
      };
      const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => done({ status: res.statusCode, body, headers: res.headers }));
        res.on("error", (error) => done({ error: error.message }));
      });
      req.on("error", (error: NodeJS.ErrnoException) =>
        done({ error: error.code ?? error.message }),
      );
      let index = 0;
      const next = () => {
        if (settled) return;
        if (index >= chunks.length || index >= stallAfter) {
          if (index >= chunks.length) req.end();
          return;
        }
        req.write(chunks[index]);
        index += 1;
        setTimeout(next, gapMs);
      };
      next();
    });
  }

  const chunksOf = (bytes: Buffer, count: number) =>
    Array.from({ length: count }, (_, i) =>
      bytes.subarray(
        Math.floor((i * bytes.length) / count),
        Math.floor(((i + 1) * bytes.length) / count),
      ),
    );

  it("cuts off a trickled body to any other route at the 5-minute deadline, as before", async () => {
    const { BODY_DEADLINE } = await import("../lib/node-request");
    BODY_DEADLINE.ms = 300;
    try {
      const trickle = await send(
        "/api/agent/interactions",
        {
          authorization: `Bearer ${FULL}`,
          "content-type": "application/json",
          "content-length": "1000",
        },
        Array.from({ length: 40 }, () => Buffer.from(" ")),
        50,
      );
      expect(trickle.status).toBe(408);
      expect(trickle.ms).toBeGreaterThanOrEqual(250);
      expect(trickle.ms).toBeLessThan(1_500);
    } finally {
      BODY_DEADLINE.ms = 300_000;
    }
  });

  it("lets an upload that has started streaming run past that deadline under its own pace rules", async () => {
    const { BODY_DEADLINE } = await import("../lib/node-request");
    BODY_DEADLINE.ms = 300;
    try {
      const bytes = Buffer.alloc(256 * 1024, 7);
      const created = (await (await startUpload(FULL, "slow.bin", bytes)).json()) as {
        upload: { id: string };
      };
      const slow = await send(
        `/api/agent/uploads/${created.upload.id}/content`,
        { authorization: `Bearer ${FULL}`, "content-length": String(bytes.length) },
        chunksOf(bytes, 16),
        60,
      );
      expect(slow.ms).toBeGreaterThan(600);
      expect(slow.status).toBe(200);
      expect(JSON.parse(slow.body ?? "{}")).toMatchObject({ upload: { status: "ready" } });
    } finally {
      BODY_DEADLINE.ms = 300_000;
    }
  });

  it("cuts off a stalled upload, releases its claim and slot, and keeps no partial file", async () => {
    const { UPLOAD_PACE, acquireUploadSlot } = await import("../lib/asks");
    const saved = { ...UPLOAD_PACE };
    Object.assign(UPLOAD_PACE, { idleMs: 200, checkEveryMs: 20 });
    try {
      const bytes = Buffer.alloc(64 * 1024, 3);
      const created = (await (await startUpload(FULL, "stall.bin", bytes)).json()) as {
        upload: { id: string };
      };
      const path = `/api/agent/uploads/${created.upload.id}/content`;
      const headers = { authorization: `Bearer ${FULL}`, "content-length": String(bytes.length) };
      const stalled = await send(path, headers, chunksOf(bytes, 4), 10, 2);
      expect(stalled.status === 408 || stalled.error !== undefined).toBe(true);
      expect(stalled.ms).toBeLessThan(1_500);
      await vi.waitFor(async () =>
        expect((await uploadRow(created.upload.id))?.status).toBe("pending"),
      );
      const row = await uploadRow(created.upload.id);
      expect(existsSync(join(ATTACHMENTS_DIR, `${row?.blobKey}.part`))).toBe(false);
      // All three of the account's slots are free again.
      const held = [1, 2, 3].map(() => acquireUploadSlot("user_a", null));
      expect(held.every((slot) => slot.ok)).toBe(true);
      for (const slot of held) if (slot.ok) slot.release();
      const again = await send(path, headers, [bytes], 0);
      expect(again.status).toBe(200);
    } finally {
      Object.assign(UPLOAD_PACE, saved);
    }
  });

  it("answers 503 storage_unavailable with Retry-After when storage fails mid-upload", async () => {
    const { setBlobStoreForTests, blobStore } = await import("../lib/blob-store");
    const real = blobStore();
    if (!real) throw new Error("disk store expected");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    setBlobStoreForTests({
      async put(_key, body) {
        await new Promise((resolve) => body.once("data", resolve));
        throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      },
      get: (key, range) => real.get(key, range),
      delete: (key) => real.delete(key),
    });
    try {
      const bytes = Buffer.alloc(512 * 1024, 5);
      const created = (await (await startUpload(FULL, "flaky.bin", bytes)).json()) as {
        upload: { id: string };
      };
      const failed = await send(
        `/api/agent/uploads/${created.upload.id}/content`,
        { authorization: `Bearer ${FULL}`, "content-length": String(bytes.length) },
        chunksOf(bytes, 32),
        5,
      );
      expect(failed.status).toBe(503);
      expect(failed.headers?.["retry-after"]).toBe("5");
      expect(JSON.parse(failed.body ?? "{}")).toMatchObject({ code: "storage_unavailable" });
      expect((await uploadRow(created.upload.id))?.status).toBe("pending");
    } finally {
      setBlobStoreForTests(undefined);
      errors.mockRestore();
    }
  });
});

describe("ask upload limits on the route", () => {
  it("holds 3 content uploads per account and 8 per server, and frees them on every exit", async () => {
    const { acquireUploadSlot } = await import("../lib/asks");
    const bytes = Buffer.from("slot bytes");
    const created = (await (await startUpload(FULL, "slot.txt", bytes)).json()) as {
      upload: { id: string };
    };
    const mine = [1, 2, 3].map(() => acquireUploadSlot("user_a", null));
    const busy = await sendContent(FULL, created.upload.id, bytes);
    expect(busy.status).toBe(429);
    expect(busy.headers.get("retry-after")).toBe("5");
    expect(await busy.json()).toMatchObject({ code: "uploads_busy" });
    for (const slot of mine) if (slot.ok) slot.release();

    const server = Array.from({ length: 8 }, (_, i) => acquireUploadSlot(`user_slot_${i}`, null));
    expect((await sendContent(FULL, created.upload.id, bytes)).status).toBe(503);
    for (const slot of server) if (slot.ok) slot.release();

    // A failed request frees its slot too.
    expect((await sendContent(FULL, created.upload.id, Buffer.from("slot bytez"))).status).toBe(
      400,
    );
    const after = [1, 2, 3].map(() => acquireUploadSlot("user_a", null));
    expect(after.every((slot) => slot.ok)).toBe(true);
    for (const slot of after) if (slot.ok) slot.release();
    expect((await sendContent(FULL, created.upload.id, bytes)).status).toBe(200);
  });

  it("accepts a chunked body only when allowed, capped at the declared size", async () => {
    const { env } = await import("../env");
    const bytes = Buffer.from("chunked upload bytes");
    const stream = (data: Buffer) =>
      Readable.toWeb(Readable.from([data])) as unknown as ReadableStream;
    const chunked = (id: string, data: Buffer) =>
      app.request(`/api/agent/uploads/${id}/content`, {
        method: "POST",
        headers: { authorization: `Bearer ${FULL}` },
        body: stream(data),
        duplex: "half",
      } as RequestInit);
    const created = (await (await startUpload(FULL, "chunked.txt", bytes)).json()) as {
      upload: { id: string };
    };
    expect((await chunked(created.upload.id, bytes)).status).toBe(411);
    env.ATTACHMENTS_ALLOW_CHUNKED = true;
    try {
      const longer = await chunked(created.upload.id, Buffer.concat([bytes, Buffer.from("extra")]));
      expect(longer.status).toBe(400);
      expect(await longer.json()).toMatchObject({ code: "size_mismatch" });
      expect((await chunked(created.upload.id, bytes)).status).toBe(200);
    } finally {
      env.ATTACHMENTS_ALLOW_CHUNKED = false;
    }
  });

  it("never attaches an upload the sweep deletes while the ask is being created", async () => {
    const { sweepAskUploads } = await import("../lib/asks");
    const make = async (name: string) => {
      const id = await uploadFile(FULL, name, Buffer.from(`race bytes ${name}`));
      await db
        .update(schema.askUpload)
        .set({ createdAt: new Date(Date.now() - 25 * 3_600_000) })
        .where(eq(schema.askUpload.id, id));
      return id;
    };
    const swept = await make("swept.txt");
    await sweepAskUploads();
    const lost = await call("POST", "/api/agent/asks", FULL, {
      title: "Race?",
      prompt: "P",
      attachments: [{ uploadId: swept }],
    });
    expect(lost.status).toBe(410);
    expect(await lost.json()).toMatchObject({ code: "upload_expired" });
    expect(
      await db.select().from(schema.askAttachment).where(eq(schema.askAttachment.uploadId, swept)),
    ).toEqual([]);

    // Attached first, the same upload survives the sweep with its bytes.
    const kept = await make("kept.txt");
    expect(
      (
        await call("POST", "/api/agent/asks", FULL, {
          title: "Race?",
          prompt: "P",
          attachments: [{ uploadId: kept }],
        })
      ).status,
    ).toBe(201);
    await sweepAskUploads();
    const row = await uploadRow(kept);
    expect(row?.status).toBe("ready");
    expect(existsSync(join(ATTACHMENTS_DIR, row?.blobKey ?? "x"))).toBe(true);
  });
});

describe("S3 blob driver through a fake client", () => {
  type Command = { constructor: { name: string }; input: Record<string, unknown> };

  async function fake(respond: (command: Command, body: Buffer | null) => unknown) {
    const commands: Array<{ name: string; input: Record<string, unknown> }> = [];
    const { createS3BlobStore } = await import("../lib/blob-store");
    const store = createS3BlobStore(
      { bucket: "bucket", region: "us-east-1", accessKeyId: "id", secretAccessKey: "secret" },
      {
        send: (async (command: Command, options?: { abortSignal?: AbortSignal }) => {
          commands.push({ name: command.constructor.name, input: command.input });
          let body: Buffer | null = null;
          if (command.input.Body instanceof Readable) {
            // Like the SDK: it reads the body and waits for its end, ignoring the
            // body's own errors; only the abort signal ends the request early.
            const stream = command.input.Body as Readable;
            const parts: Buffer[] = [];
            await new Promise<void>((resolve, reject) => {
              stream.on("data", (part: Buffer) => parts.push(part));
              stream.on("end", () => resolve());
              stream.on("error", () => undefined);
              options?.abortSignal?.addEventListener("abort", () => reject(new Error("aborted")));
            });
            body = Buffer.concat(parts);
          }
          return respond(command, body);
        }) as never,
      },
    );
    return { store, commands };
  }

  it("puts one object with its checksum, aborts on a mismatch, reads ranges and deletes", async () => {
    const bytes = Buffer.from("0123456789");
    const { store, commands } = await fake((command, body) => {
      if (command.constructor.name === "GetObjectCommand") {
        return {
          Body: Readable.from([Buffer.from("2345")]),
          ContentRange: "bytes 2-5/10",
          ContentLength: 4,
        };
      }
      return { received: body?.length };
    });
    await store.put("asks/user_s3/upl_s3ok", Readable.from([bytes]), {
      size: 10,
      sha256: sha256(bytes),
    });
    expect(commands[0]).toMatchObject({
      name: "PutObjectCommand",
      input: {
        Bucket: "bucket",
        Key: "asks/user_s3/upl_s3ok",
        ContentLength: 10,
        ContentType: "application/octet-stream",
        ChecksumSHA256: Buffer.from(sha256(bytes), "hex").toString("base64"),
      },
    });
    await expect(
      store.put("asks/user_s3/upl_s3bad", Readable.from([bytes]), {
        size: 10,
        sha256: "0".repeat(64),
      }),
    ).rejects.toMatchObject({ reason: "checksum_mismatch" });
    const got = await store.get("asks/user_s3/upl_s3ok", { start: 2, end: 5 });
    expect(commands.at(-1)).toMatchObject({
      name: "GetObjectCommand",
      input: { Range: "bytes=2-5" },
    });
    expect(got?.size).toBe(10);
    expect(Buffer.concat((await got?.body.toArray()) ?? []).toString()).toBe("2345");
    await store.delete("asks/user_s3/upl_s3ok");
    expect(commands.at(-1)).toMatchObject({
      name: "DeleteObjectCommand",
      input: { Key: "asks/user_s3/upl_s3ok" },
    });
  });

  it("reads a missing key as missing and a refused one as a typed error", async () => {
    const { NoSuchKey, S3ServiceException } = await import("@aws-sdk/client-s3");
    const { BlobAccessDeniedError } = await import("../lib/blob-store");
    const missing = await fake(() => {
      throw new NoSuchKey({
        message: "The specified key does not exist.",
        $metadata: { httpStatusCode: 404 },
      });
    });
    expect(await missing.store.get("asks/user_s3/upl_gone")).toBeNull();
    const denied = await fake(() => {
      throw new S3ServiceException({
        name: "AccessDenied",
        $fault: "client",
        $metadata: { httpStatusCode: 403 },
        message: "Access Denied",
      });
    });
    await expect(denied.store.get("asks/user_s3/upl_gone")).rejects.toBeInstanceOf(
      BlobAccessDeniedError,
    );
    const broken = await fake(() => {
      throw new S3ServiceException({
        name: "InternalError",
        $fault: "server",
        $metadata: { httpStatusCode: 500 },
        message: "We encountered an internal error.",
      });
    });
    await expect(broken.store.get("asks/user_s3/upl_gone")).rejects.toMatchObject({
      name: "InternalError",
    });
  });
});

describe("S3 client limits (security review H1)", () => {
  /** A loopback stand-in for S3 whose behaviour each test picks. */
  async function fakeS3(
    handler: (
      req: import("node:http").IncomingMessage,
      res: import("node:http").ServerResponse,
    ) => void,
  ) {
    const { createServer } = await import("node:http");
    const stats = { open: 0, peak: 0 };
    const server = createServer((req, res) => {
      stats.open += 1;
      stats.peak = Math.max(stats.peak, stats.open);
      req.on("close", () => {
        stats.open -= 1;
      });
      handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { createS3BlobStore } = await import("../lib/blob-store");
    const store = createS3BlobStore({
      bucket: "b",
      region: "us-east-1",
      accessKeyId: "id",
      secretAccessKey: "secret",
      endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
    const close = () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    };
    return { store, stats, close };
  }

  async function withTimeouts(
    values: Partial<typeof import("../lib/blob-store")["S3_HTTP"]>,
    run: () => Promise<void>,
  ) {
    const { S3_HTTP } = await import("../lib/blob-store");
    const saved = { ...S3_HTTP };
    Object.assign(S3_HTTP, values);
    try {
      await run();
    } finally {
      Object.assign(S3_HTTP, saved);
    }
  }

  it("bounds the socket pool and the wait for response headers", async () => {
    await withTimeouts({ maxSockets: 2, headersTimeoutMs: 300 }, async () => {
      const silent = await fakeS3(() => undefined);
      try {
        const started = Date.now();
        const reads = await Promise.allSettled(
          [1, 2, 3].map((i) => silent.store.get(`asks/user_s3/upl_quiet${i}`)),
        );
        expect(reads.every((read) => read.status === "rejected")).toBe(true);
        // Three reads (and their retries) through two sockets, each given up on.
        expect(silent.stats.peak).toBe(2);
        expect(Date.now() - started).toBeLessThan(10_000);
      } finally {
        await silent.close();
      }
    });
  }, 15_000);

  it("fails a read whose socket goes quiet mid-body, and finishes a slow one that keeps moving", async () => {
    await withTimeouts({ socketIdleMs: 300, headersTimeoutMs: 300 }, async () => {
      const stalls = await fakeS3((_req, res) => {
        res.writeHead(200, { "content-length": "1000" });
        res.write(Buffer.alloc(100, 1)); // then nothing
      });
      try {
        const read = await stalls.store.get("asks/user_s3/upl_stall");
        await expect(read?.body.toArray()).rejects.toThrow();
      } finally {
        await stalls.close();
      }
      const slow = await fakeS3((_req, res) => {
        res.writeHead(200, { "content-length": String(16 * 100) });
        let sent = 0;
        const timer = setInterval(() => {
          res.write(Buffer.alloc(100, 2));
          sent += 1;
          if (sent === 16) {
            clearInterval(timer);
            res.end();
          }
        }, 100);
      });
      try {
        const started = Date.now();
        const read = await slow.store.get("asks/user_s3/upl_slow");
        const bytes = Buffer.concat((await read?.body.toArray()) ?? []);
        expect(bytes.length).toBe(1600);
        // Longer than both bounds: neither cut it.
        expect(Date.now() - started).toBeGreaterThan(1_000);
      } finally {
        await slow.close();
      }
    });
  }, 15_000);

  it("lets a slow upload take longer than the headers bound", async () => {
    await withTimeouts(
      { socketIdleMs: 400, headersTimeoutMs: 300, putTimeoutMs: 10_000 },
      async () => {
        const sink = await fakeS3((req, res) => {
          req.resume();
          req.on("end", () => {
            res.writeHead(200, { etag: '"x"' });
            res.end();
          });
        });
        try {
          const bytes = Buffer.alloc(12 * 1024, 4);
          const body = new Readable({ read() {} });
          let index = 0;
          const timer = setInterval(() => {
            body.push(bytes.subarray(index * 1024, (index + 1) * 1024));
            index += 1;
            if (index === 12) {
              clearInterval(timer);
              body.push(null);
            }
          }, 100);
          const started = Date.now();
          await sink.store.put("asks/user_s3/upl_slowput", body, {
            size: bytes.length,
            sha256: sha256(bytes),
          });
          expect(Date.now() - started).toBeGreaterThan(1_000);
        } finally {
          await sink.close();
        }
      },
    );
  }, 15_000);
});

describe("startup with attachment settings", () => {
  it("never stops the server over a wrong or missing ATTACHMENTS_* value", async () => {
    const saved = { ...process.env };
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cases: Array<[Record<string, string>, string, RegExp | null]> = [
      [{ ATTACHMENTS_DRIVER: "S3x" }, "off", /must be disk, s3 or off/],
      [{ ATTACHMENTS_DRIVER: "disk" }, "off", /disk is not allowed in production/],
      [
        { ATTACHMENTS_DRIVER: "s3", ATTACHMENTS_BUCKET: "b" },
        "off",
        /needs ATTACHMENTS_ACCESS_KEY_ID/,
      ],
      [
        {
          ATTACHMENTS_DRIVER: "s3",
          ATTACHMENTS_BUCKET: "b",
          ATTACHMENTS_ACCESS_KEY_ID: "k",
          ATTACHMENTS_SECRET_ACCESS_KEY: " ",
        },
        "off",
        /SECRET_ACCESS_KEY/,
      ],
      [
        {
          ATTACHMENTS_DRIVER: "S3",
          ATTACHMENTS_BUCKET: "b",
          ATTACHMENTS_ACCESS_KEY_ID: "k",
          ATTACHMENTS_SECRET_ACCESS_KEY: "s",
        },
        "s3",
        null,
      ],
      [
        {
          ATTACHMENTS_DRIVER: "s3",
          ATTACHMENTS_BUCKET: "b",
          ATTACHMENTS_ACCESS_KEY_ID: "k",
          ATTACHMENTS_SECRET_ACCESS_KEY: "s",
          ATTACHMENTS_ENDPOINT: "not-a-url",
        },
        "off",
        /ATTACHMENTS_ENDPOINT must be a valid URL/,
      ],
      [
        {
          ATTACHMENTS_DRIVER: "s3",
          ATTACHMENTS_BUCKET: "b",
          ATTACHMENTS_ACCESS_KEY_ID: "k",
          ATTACHMENTS_SECRET_ACCESS_KEY: "s",
          ATTACHMENTS_ENDPOINT: "http://s3.internal.example",
        },
        "off",
        /must use https in production/,
      ],
      [
        {
          ATTACHMENTS_DRIVER: "s3",
          ATTACHMENTS_BUCKET: "b",
          ATTACHMENTS_ACCESS_KEY_ID: "k",
          ATTACHMENTS_SECRET_ACCESS_KEY: "s",
          ATTACHMENTS_ENDPOINT: "",
        },
        "s3",
        null,
      ],
      [
        {
          ATTACHMENTS_DRIVER: "s3",
          ATTACHMENTS_BUCKET: "b",
          ATTACHMENTS_ACCESS_KEY_ID: "k",
          ATTACHMENTS_SECRET_ACCESS_KEY: "s",
          ATTACHMENTS_ENDPOINT: "https://s3.us-east-1.storage.sh",
        },
        "s3",
        null,
      ],
      [{}, "off", null],
    ];
    try {
      for (const [index, [settings, driver, problem]] of cases.entries()) {
        for (const key of Object.keys(process.env))
          if (key.startsWith("ATTACHMENTS_")) delete process.env[key];
        Object.assign(process.env, {
          NODE_ENV: "production",
          BETTER_AUTH_SECRET: "x".repeat(32),
          APP_URL: "https://hark.example",
          ...settings,
        });
        const path = `../env?startup=${index}`;
        const fresh = (await import(/* @vite-ignore */ path)) as typeof import("../env");
        expect(fresh.env.ATTACHMENTS_DRIVER).toBe(driver);
        if (problem) expect(fresh.attachmentsProblem).toMatch(problem);
        else expect(fresh.attachmentsProblem).toBeNull();
        errors.mockClear();
        fresh.assertRuntimeEnv();
        if (problem)
          expect(
            errors.mock.calls.some((call) => /Ask attachments are OFF/.test(String(call[0]))),
          ).toBe(true);
      }
      expect(exit).not.toHaveBeenCalled();
    } finally {
      process.env = saved;
      exit.mockRestore();
      errors.mockRestore();
      warnings.mockRestore();
    }
  });
  it("forwards ATTACHMENTS_ENDPOINT into blobStore with path-style addressing", async () => {
    const { createServer } = await import("node:http");
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${new URL(req.url ?? "/", "http://127.0.0.1").pathname}`);
      res.writeHead(404, { "content-type": "application/xml" });
      res.end("<Error><Code>NoSuchKey</Code></Error>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const envMod = await import("../env");
    const blobMod = await import("../lib/blob-store");
    const saved = {
      ATTACHMENTS_DRIVER: envMod.env.ATTACHMENTS_DRIVER,
      ATTACHMENTS_BUCKET: envMod.env.ATTACHMENTS_BUCKET,
      ATTACHMENTS_REGION: envMod.env.ATTACHMENTS_REGION,
      ATTACHMENTS_ENDPOINT: envMod.env.ATTACHMENTS_ENDPOINT,
      ATTACHMENTS_ACCESS_KEY_ID: envMod.env.ATTACHMENTS_ACCESS_KEY_ID,
      ATTACHMENTS_SECRET_ACCESS_KEY: envMod.env.ATTACHMENTS_SECRET_ACCESS_KEY,
    };
    const prevStore = blobMod.blobStore();
    try {
      Object.assign(envMod.env, {
        ATTACHMENTS_DRIVER: "s3" as const,
        ATTACHMENTS_BUCKET: "hark-attachments",
        ATTACHMENTS_REGION: "us-east-1",
        ATTACHMENTS_ENDPOINT: endpoint,
        ATTACHMENTS_ACCESS_KEY_ID: "test-key",
        ATTACHMENTS_SECRET_ACCESS_KEY: "test-secret",
      });
      blobMod.setBlobStoreForTests(undefined);
      const result = await blobMod.blobStore()?.get("asks/user_a/upl_test_1");
      expect(result).toBeNull();
      expect(seen).toEqual(["GET /hark-attachments/asks/user_a/upl_test_1"]);
    } finally {
      Object.assign(envMod.env, saved);
      blobMod.setBlobStoreForTests(prevStore);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("account deletion", () => {
  it("deletes the account's stored objects before its rows go", async () => {
    const { beforeDeleteUser } = await vi.importActual<typeof import("../auth")>("../auth");
    const { blobStore } = await import("../lib/blob-store");
    const id = await uploadFile(FOREIGN, "goodbye.txt", Buffer.from("goodbye bytes"));
    const key = (await uploadRow(id))?.blobKey ?? "";
    expect(await blobStore()?.get(key)).not.toBeNull();
    await beforeDeleteUser("user_b");
    expect(await blobStore()?.get(key)).toBeNull();
  });
});

describe("agent scheduled alarms", () => {
  const futureIso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

  it("supports create, list, get, update, cancel, key upsert, scope & owner checks, and strict validation", async () => {
    await db
      .update(schema.device)
      .set({ criticalAlerts: "authorized", active: true })
      .where(eq(schema.device.id, "dev_a1"));

    // Reject unknown field strictly and past / >1y fireAt.
    expect(
      (
        await call("POST", "/api/agent/alarms", FULL, {
          title: "Bad",
          fireAt: futureIso(60_000),
          extra: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/agent/alarms", FULL, {
          title: "Too old",
          fireAt: new Date(Date.now() - 30_000).toISOString(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("POST", "/api/agent/alarms", FULL, {
          title: "Too far",
          fireAt: futureIso(400 * 24 * 60 * 60 * 1000),
        })
      ).status,
    ).toBe(400);

    // Scope enforcement: READ_ONLY lacks notifications:send, NONE lacks inbox:read.
    expect(
      (
        await call("POST", "/api/agent/alarms", READ_ONLY, {
          title: "No scope",
          fireAt: futureIso(60_000),
        })
      ).status,
    ).toBe(403);
    expect((await call("GET", "/api/agent/alarms", NONE)).status).toBe(403);

    // Create with key.
    const t1 = futureIso(10 * 60_000);
    const createdRes = await call("POST", "/api/agent/alarms", FULL, {
      title: "Standup",
      body: "Zoom link",
      url: "https://example.com/meet",
      fireAt: t1,
      sound: "beacon",
      volume: 0.8,
      repeatEveryMinutes: 5,
      maxRings: 4,
      key: "cal-standup",
      source: "calendar",
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      alarm: {
        id: string;
        title: string;
        status: string;
        effectiveSound: string;
        key: string | null;
        repeatEveryMinutes: number | null;
      };
      upserted: boolean;
      deviceCount: number;
      criticalAlertsAuthorizedCount: number;
    };
    expect(created.upserted).toBe(false);
    expect(created.deviceCount).toBeGreaterThanOrEqual(1);
    expect(created.criticalAlertsAuthorizedCount).toBeGreaterThanOrEqual(1);
    expect(created.alarm.id).toMatch(/^alm_/);
    expect(created.alarm).toMatchObject({
      title: "Standup",
      status: "scheduled",
      effectiveSound: "beacon",
      key: "cal-standup",
      repeatEveryMinutes: 5,
    });

    // Idempotent upsert with same key updates in place.
    const t2 = futureIso(20 * 60_000);
    const upsertedRes = await call("POST", "/api/agent/alarms", FULL, {
      title: "Standup (moved)",
      fireAt: t2,
      key: "cal-standup",
    });
    expect(upsertedRes.status).toBe(200);
    const upserted = (await upsertedRes.json()) as typeof created;
    expect(upserted.upserted).toBe(true);
    expect(upserted.alarm.id).toBe(created.alarm.id);
    expect(upserted.alarm.title).toBe("Standup (moved)");

    // List, get, and owner isolation.
    const listed = (await (
      await call("GET", "/api/agent/alarms?status=upcoming", READ_ONLY)
    ).json()) as {
      alarms: Array<{ id: string }>;
    };
    expect(listed.alarms.some((a) => a.id === created.alarm.id)).toBe(true);
    expect((await call("GET", `/api/agent/alarms/${created.alarm.id}`, READ_ONLY)).status).toBe(
      200,
    );
    expect((await call("GET", `/api/agent/alarms/${created.alarm.id}`, FOREIGN)).status).toBe(404);
    expect(
      (await call("PATCH", `/api/agent/alarms/${created.alarm.id}`, FOREIGN, { title: "X" }))
        .status,
    ).toBe(404);
    expect((await call("DELETE", `/api/agent/alarms/${created.alarm.id}`, FOREIGN)).status).toBe(
      404,
    );

    // Update validates unknown keys and empty bodies.
    expect((await call("PATCH", `/api/agent/alarms/${created.alarm.id}`, FULL, {})).status).toBe(
      400,
    );
    expect(
      (await call("PATCH", `/api/agent/alarms/${created.alarm.id}`, FULL, { bogus: 1 })).status,
    ).toBe(400);
    const patchedRes = await call("PATCH", `/api/agent/alarms/${created.alarm.id}`, FULL, {
      title: "Standup (final)",
      repeatEveryMinutes: null,
    });
    expect(patchedRes.status).toBe(200);
    expect(await patchedRes.json()).toMatchObject({
      alarm: { id: created.alarm.id, title: "Standup (final)", repeatEveryMinutes: null },
    });

    // Cancel future alarm.
    const canceled = await call("DELETE", `/api/agent/alarms/${created.alarm.id}`, FULL);
    expect(canceled.status).toBe(200);
    expect(await canceled.json()).toMatchObject({
      alarm: { id: created.alarm.id, status: "canceled", nextRingAt: null },
    });
    // Canceling again returns 409.
    expect((await call("DELETE", `/api/agent/alarms/${created.alarm.id}`, FULL)).status).toBe(409);
  });

  it("fires one-shot and repeating alarms atomically, blocks agent cancel while ringing, and supports lock-screen dismiss & snooze", async () => {
    const { processAlarmWork } = await import("../lib/alarms");
    await db
      .update(schema.device)
      .set({ criticalAlerts: "authorized", active: true })
      .where(eq(schema.device.id, "dev_a1"));

    // 1. One-shot alarm.
    const now = Date.now();
    const oneShotRes = await call("POST", "/api/agent/alarms", FULL, {
      title: "One-shot",
      fireAt: new Date(now + 2_000).toISOString(),
      urgency: "active",
    });
    expect(oneShotRes.status).toBe(201);
    const { alarm: oneShot } = (await oneShotRes.json()) as { alarm: { id: string } };

    // Running concurrently only claims once.
    const [a, b] = await Promise.all([
      processAlarmWork(now + 5_000),
      processAlarmWork(now + 5_000),
    ]);
    expect(a + b).toBe(1);
    const oneShotAfter = (await (
      await call("GET", `/api/agent/alarms/${oneShot.id}`, FULL)
    ).json()) as { alarm: { status: string; ringCount: number; nextRingAt: string | null } };
    expect(oneShotAfter.alarm).toMatchObject({
      status: "fired",
      ringCount: 1,
      nextRingAt: null,
    });
    const oneShotPush = sent.find(
      (msg) => (msg.data as { alarmId?: string } | undefined)?.alarmId === oneShot.id,
    );
    expect(oneShotPush).toMatchObject({
      categoryId: "SIDETONE_ALARM_V1",
      interruptionLevel: "active",
      sound: "default",
    });
    sent.length = 0;

    // 2. Repeating alarm (repeat=1m, maxRings=2).
    const repeatRes = await call("POST", "/api/agent/alarms", FULL, {
      title: "Wake up",
      fireAt: new Date(now + 10_000).toISOString(),
      repeatEveryMinutes: 1,
      maxRings: 2,
      key: "wake-key",
      urgency: "critical",
    });
    expect(repeatRes.status).toBe(201);
    const { alarm: rep } = (await repeatRes.json()) as { alarm: { id: string } };

    // First ring → status ringing.
    await processAlarmWork(now + 12_000);
    const ring1 = (await (await call("GET", `/api/agent/alarms/${rep.id}`, FULL)).json()) as {
      alarm: { status: string; ringCount: number; nextRingAt: string | null };
    };
    expect(ring1.alarm.status).toBe("ringing");
    expect(ring1.alarm.ringCount).toBe(1);
    expect(ring1.alarm.nextRingAt).not.toBeNull();

    // Agent cannot cancel or upsert a ringing alarm (human-only boundary!).
    const agentCancel = await call("DELETE", `/api/agent/alarms/${rep.id}`, FULL);
    expect(agentCancel.status).toBe(409);
    expect(((await agentCancel.json()) as { error: string }).error).toMatch(/only the user/i);
    expect(
      (
        await call("POST", "/api/agent/alarms", FULL, {
          title: "Silence it",
          fireAt: futureIso(60_000),
          key: "wake-key",
        })
      ).status,
    ).toBe(409);

    // Extract lock-screen responseToken from ring 1 push.
    const ring1Push = sent.find(
      (msg) =>
        msg.to === "ExponentPushToken[a1]" &&
        (msg.data as { alarmId?: string } | undefined)?.alarmId === rep.id,
    );
    expect(ring1Push).toMatchObject({
      interruptionLevel: "critical",
      categoryId: "SIDETONE_ALARM_V1",
      collapseId: `sidetone-alarm-${rep.id}`,
    });
    const token1 = (ring1Push?.data as { responseToken?: string } | undefined)?.responseToken;
    expect(token1).toMatch(/^[a-zA-Z0-9_-]{43}$/);

    // Invalid response token rejected with 404.
    expect(
      (
        await call("POST", `/api/alarm-responses/${rep.id}/snooze`, null, {
          responseToken: "z".repeat(43),
          minutes: 5,
        })
      ).status,
    ).toBe(404);

    // Lock-screen snooze succeeds, clears devices, resets ringCount, and spends token1.
    sent.length = 0;
    const snoozed = await call("POST", `/api/alarm-responses/${rep.id}/snooze`, null, {
      responseToken: token1,
      minutes: 5,
    });
    expect(snoozed.status).toBe(200);
    expect(await snoozed.json()).toMatchObject({
      ok: true,
      status: "snoozed",
      alarm: { ringCount: 0 },
    });
    expect(
      sent.some(
        (msg) =>
          (msg.data as { command?: string; alarmId?: string } | undefined)?.command ===
            "alarm.cleared" && (msg.data as { alarmId?: string } | undefined)?.alarmId === rep.id,
      ),
    ).toBe(true);
    // Replaying spent token returns 404.
    expect(
      (
        await call("POST", `/api/alarm-responses/${rep.id}/dismiss`, null, {
          responseToken: token1,
        })
      ).status,
    ).toBe(404);

    // Fire after snooze: ring 1 (ringing), then ring 2 (maxRings=2 → fired).
    sent.length = 0;
    const snoozeFire = Date.now() + 6 * 60_000;
    await processAlarmWork(snoozeFire);
    await processAlarmWork(snoozeFire + 2 * 60_000);
    const afterMax = (await (await call("GET", `/api/agent/alarms/${rep.id}`, FULL)).json()) as {
      alarm: { status: string; ringCount: number; nextRingAt: string | null };
    };
    expect(afterMax.alarm).toMatchObject({
      status: "fired",
      ringCount: 2,
      nextRingAt: null,
    });

    const lastRingPush = [...sent]
      .reverse()
      .find((msg) => (msg.data as { alarmId?: string } | undefined)?.alarmId === rep.id);
    const token2 = (lastRingPush?.data as { responseToken?: string } | undefined)?.responseToken;
    expect(token2).toMatch(/^[a-zA-Z0-9_-]{43}$/);

    // Lock-screen dismiss on fired alarm succeeds and emits alarm.cleared.
    sent.length = 0;
    const dismissed = await call("POST", `/api/alarm-responses/${rep.id}/dismiss`, null, {
      responseToken: token2,
    });
    expect(dismissed.status).toBe(200);
    expect(await dismissed.json()).toMatchObject({ ok: true, status: "dismissed" });
    expect(
      sent.some(
        (msg) => (msg.data as { command?: string } | undefined)?.command === "alarm.cleared",
      ),
    ).toBe(true);
  });
});
