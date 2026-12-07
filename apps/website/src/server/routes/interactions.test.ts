import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const authState = vi.hoisted(() => ({ userId: "user_1" as string | null }));
const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const liveActivityPushes = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const billingState = vi.hoisted(() => ({
  servicePerMinute: 10_000,
  accountPerMinute: 10_000,
  acceptPush: true,
}));

// The real billing payload with per-minute limits the tests control.
vi.mock("../lib/billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/billing")>();
  return {
    getBilling: () => {
      const billing = actual.getBilling();
      billing.limits.servicePerMinute = billingState.servicePerMinute;
      billing.limits.accountPerMinute = billingState.accountPerMinute;
      return billing;
    },
  };
});

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () =>
        authState.userId
          ? {
              user: {
                id: authState.userId,
                name: "Test User",
                email: "test@example.com",
                image: null,
              },
            }
          : null,
    },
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
        billingState.acceptPush
          ? { status: "ok", id: "ticket" }
          : { status: "error", message: "rejected" },
      );
    }
  }
  return { Expo, default: Expo };
});

vi.mock("../lib/apns", () => ({
  isInvalidApnsTokenReason: () => false,
  sendLiveActivityPush: async (
    token: string,
    environment: string,
    input: Record<string, unknown>,
  ) => {
    liveActivityPushes.push({ token, environment, input });
    return { status: 200, apnsId: "apns-id", reason: null, accepted: true };
  },
}));

afterEach(() => {
  authState.userId = "user_1";
  billingState.servicePerMinute = 10_000;
  billingState.accountPerMinute = 10_000;
  billingState.acceptPush = true;
  liveActivityPushes.length = 0;
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");
let hashApiToken: typeof import("../lib/token")["hashApiToken"];
let encryptLiveActivityToken: typeof import("../lib/token")["encryptLiveActivityToken"];
let createLiveActivityInteractionCredential: typeof import("../lib/live-activity-interaction")["createLiveActivityInteractionCredential"];

const SECRET = `hark_${"a".repeat(43)}`;
const READ_SECRET = `hark_${"b".repeat(43)}`;
const OTHER_SECRET = `hark_${"c".repeat(43)}`;
const EXPIRED_SECRET = `hark_${"d".repeat(43)}`;

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  ({ hashApiToken, encryptLiveActivityToken } = await import("../lib/token"));
  ({ createLiveActivityInteractionCredential } = await import("../lib/live-activity-interaction"));
  const { runMigrations } = await import("../db/migrate");
  runMigrations();

  const now = new Date();
  await db.insert(schema.user).values([
    {
      id: "user_1",
      name: "Test User",
      email: "test@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "user_2",
      name: "Other User",
      email: "other@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await db.insert(schema.device).values([
    {
      id: "dev_1",
      userId: "user_1",
      expoPushToken: "ExponentPushToken[a]",
      platform: "ios",
      active: true,
      liveActivityPushToStartTokenCiphertext: encryptLiveActivityToken("ab".repeat(32)),
      liveActivityTokenEnvironment: "sandbox",
      liveActivitySchemaVersion: 1,
      liveActivityInteractionVersion: 1,
      createdAt: now,
      lastSeenAt: now,
    },
    {
      id: "dev_2",
      userId: "user_1",
      expoPushToken: "ExponentPushToken[b]",
      platform: "ios",
      active: true,
      liveActivityPushToStartTokenCiphertext: encryptLiveActivityToken("cd".repeat(32)),
      liveActivityTokenEnvironment: "sandbox",
      liveActivitySchemaVersion: 1,
      liveActivityInteractionVersion: 1,
      createdAt: now,
      lastSeenAt: now,
    },
    {
      id: "dev_foreign",
      userId: "user_2",
      expoPushToken: "ExponentPushToken[foreign]",
      platform: "ios",
      active: true,
      createdAt: now,
      lastSeenAt: now,
    },
  ]);
  await db.insert(schema.apiToken).values([
    {
      id: "tok_full",
      userId: "user_1",
      name: "Full",
      tokenHash: hashApiToken(SECRET),
      prefix: SECRET.slice(0, 13),
      scopes: [
        "notifications:send",
        "interactions:create",
        "interactions:read",
        "services:read",
        "services:write",
      ],
      createdAt: now,
    },
    {
      id: "tok_read",
      userId: "user_1",
      name: "Read",
      tokenHash: hashApiToken(READ_SECRET),
      prefix: READ_SECRET.slice(0, 13),
      scopes: ["interactions:read"],
      createdAt: now,
    },
    {
      id: "tok_other",
      userId: "user_1",
      name: "Other",
      tokenHash: hashApiToken(OTHER_SECRET),
      prefix: OTHER_SECRET.slice(0, 13),
      scopes: ["interactions:read"],
      createdAt: now,
    },
    {
      id: "tok_expired",
      userId: "user_1",
      name: "Expired",
      tokenHash: hashApiToken(EXPIRED_SECRET),
      prefix: EXPIRED_SECRET.slice(0, 13),
      scopes: ["interactions:read"],
      expiresAt: new Date(now.getTime() - 1000),
      createdAt: now,
    },
  ]);
});

function agent(path: string, token = SECRET, init?: RequestInit) {
  return app.request(`/api/agent${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...init?.headers,
    },
  });
}

async function createInteraction(body: Record<string, unknown>, key?: string) {
  return agent("/interactions", SECRET, {
    method: "POST",
    headers: key ? { "Idempotency-Key": key } : undefined,
    body: JSON.stringify(body),
  });
}

describe("agent token authentication", () => {
  it("rejects missing, expired, and insufficiently scoped tokens", async () => {
    expect((await app.request("/api/agent/auth/status")).status).toBe(401);
    expect((await agent("/auth/status", EXPIRED_SECRET)).status).toBe(401);
    const scoped = await agent("/interactions", READ_SECRET, {
      method: "POST",
      body: JSON.stringify({ title: "T", prompt: "P", kind: "approval" }),
    });
    expect(scoped.status).toBe(403);
    expect(await scoped.json()).toMatchObject({ error: "Insufficient scope" });
  });

  it("accepts a case-insensitive Bearer scheme while keeping the token exact", async () => {
    const lowerScheme = await app.request("/api/agent/auth/status", {
      headers: { authorization: `bearer ${SECRET}` },
    });
    expect(lowerScheme.status).toBe(200);
    const changedToken = await app.request("/api/agent/auth/status", {
      headers: { authorization: `Bearer ${SECRET.toUpperCase()}` },
    });
    expect(changedToken.status).toBe(401);
  });

  it("creates session-managed secrets once and persists only the hash", async () => {
    const created = await app.request("/api/api-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Dashboard", scopes: ["devices:read"] }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { secret: string; token: { id: string } };
    expect(body.secret).toMatch(/^hark_/);

    const { eq } = await import("drizzle-orm");
    const [stored] = await db
      .select()
      .from(schema.apiToken)
      .where(eq(schema.apiToken.id, body.token.id));
    expect(stored?.tokenHash).toBe(hashApiToken(body.secret));
    expect(JSON.stringify(stored)).not.toContain(body.secret);

    const listed = await app.request("/api/api-tokens");
    expect(JSON.stringify(await listed.json())).not.toContain(body.secret);
  });

  it("caps active API tokens at 25 per user", async () => {
    const now = new Date();
    await db.insert(schema.apiToken).values(
      Array.from({ length: 25 }, (_, index) => ({
        id: `tok_cap_${index}`,
        userId: "user_2",
        name: `Cap ${index}`,
        tokenHash: `cap_hash_${index}`,
        prefix: `hark_cap_${index}`,
        scopes: ["devices:read"],
        createdAt: now,
      })),
    );
    authState.userId = "user_2";
    const response = await app.request("/api/api-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "One too many", scopes: ["devices:read"] }),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("25") });
  });

  it("lists token metadata needed by the dashboard agent connections section", async () => {
    const listed = await app.request("/api/api-tokens");
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { tokens: Array<Record<string, unknown>> };
    const token = body.tokens.find((candidate) => candidate.id === "tok_full");
    expect(token).toMatchObject({
      name: "Full",
      prefix: SECRET.slice(0, 13),
      scopes: [
        "notifications:send",
        "interactions:create",
        "interactions:read",
        "services:read",
        "services:write",
      ],
      revokedAt: null,
    });
    expect(typeof token?.createdAt).toBe("string");
    expect(token).toHaveProperty("lastUsedAt");
    expect(token).toHaveProperty("expiresAt");
  });

  it("returns token metadata from auth status for sidetone", async () => {
    const response = await agent("/auth/status");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      token: Record<string, unknown>;
    };
    expect(body).toMatchObject({
      authenticated: true,
      token: {
        id: "tok_full",
        name: "Full",
        prefix: SECRET.slice(0, 13),
        scopes: [
          "notifications:send",
          "interactions:create",
          "interactions:read",
          "services:read",
          "services:write",
        ],
        expiresAt: null,
      },
    });
    expect(typeof body.token.createdAt).toBe("string");
    expect(body.token).toHaveProperty("lastUsedAt");
  });

  it("updates token last-used timestamps at most once per minute", async () => {
    const recent = new Date(Date.now() - 10_000);
    const { eq } = await import("drizzle-orm");
    await db
      .update(schema.apiToken)
      .set({ lastUsedAt: recent })
      .where(eq(schema.apiToken.id, "tok_full"));
    expect((await agent("/auth/status")).status).toBe(200);
    const [token] = await db
      .select({ lastUsedAt: schema.apiToken.lastUsedAt })
      .from(schema.apiToken)
      .where(eq(schema.apiToken.id, "tok_full"));
    expect(token?.lastUsedAt?.getTime()).toBe(recent.getTime());
  });
});

describe("agent services", () => {
  it("creates a service with webhook defaults and requires write scope", async () => {
    sent.length = 0;
    const forbidden = await agent("/services", READ_SECRET, {
      method: "POST",
      body: JSON.stringify({ title: "Release bot" }),
    });
    expect(forbidden.status).toBe(403);

    const response = await agent("/services", SECRET, {
      method: "POST",
      body: JSON.stringify({
        title: "Release bot",
        imageUrl: "https://example.com/bot.png",
      }),
    });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toMatchObject({
      service: {
        title: "Release bot",
        imageUrl: "https://example.com/bot.png",
      },
    });
    expect(body.webhookUrl).toMatch(/^https?:\/\/.*\/hooks\/whk_/);
    expect(body.service.webhookUrl).toBe(body.webhookUrl);

    const webhook = await app.request(new URL(body.webhookUrl).pathname, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "Release shipped" }),
    });
    expect(webhook.status).toBe(200);
    expect(sent[0]).toMatchObject({
      title: "Release bot",
      body: "Release shipped",
      richContent: { image: "https://example.com/bot.png" },
      data: { avatarUrl: "https://example.com/bot.png" },
    });
  });
});

describe("interactions", () => {
  it("cascades interactions if an account and its token rows are deleted", async () => {
    const now = new Date();
    await db.insert(schema.user).values({
      id: "user_delete_regression",
      name: "Delete Me",
      email: "delete-regression@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.apiToken).values({
      id: "tok_delete_regression",
      userId: "user_delete_regression",
      name: "Delete Me",
      tokenHash: "delete_regression_hash",
      prefix: "hark_delete_",
      scopes: ["interactions:create"],
      createdAt: now,
    });
    await db.insert(schema.interaction).values({
      id: "int_delete_regression",
      userId: "user_delete_regression",
      requesterTokenId: "tok_delete_regression",
      title: "Delete Me",
      prompt: "Delete Me",
      kind: "approval",
      choices: ["approve", "deny"],
      actionDigest: "delete-regression",
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    });
    const { eq } = await import("drizzle-orm");
    await db.delete(schema.user).where(eq(schema.user.id, "user_delete_regression"));
    expect(
      await db
        .select()
        .from(schema.interaction)
        .where(eq(schema.interaction.id, "int_delete_regression")),
    ).toHaveLength(0);
  });

  it("creates an actionable notification with accepted-not-delivered semantics", async () => {
    sent.length = 0;
    const response = await createInteraction({
      title: "Release",
      prompt: "Deploy production?",
      kind: "approval",
      expiresInSeconds: 60,
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      accepted: 2,
      interaction: { status: "pending" },
    });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      categoryId: "HARK_APPROVAL_V1",
      data: { actionDigest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
  });

  it("creates and resolves a device-bound interactive Live Activity", async () => {
    sent.length = 0;
    liveActivityPushes.length = 0;
    const response = await createInteraction({
      title: "Approval needed",
      prompt: "Send the prepared release email?",
      kind: "approval",
      presentation: "live_activity",
      style: "verdict",
      expiresInSeconds: 900,
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      accepted: number;
      liveActivityId: string;
      interaction: { id: string; actionDigest: string; presentation: string };
    };
    expect(body).toMatchObject({
      accepted: 2,
      interaction: {
        presentation: "live_activity",
        primaryLabel: "Allow",
        secondaryLabel: "Don’t Allow",
      },
    });
    expect(sent).toHaveLength(0);
    expect(liveActivityPushes).toHaveLength(2);

    const { eq } = await import("drizzle-orm");
    const [activity] = await db
      .select()
      .from(schema.liveActivity)
      .where(eq(schema.liveActivity.id, body.liveActivityId));
    expect(activity).toBeDefined();
    expect(activity?.props).toMatchObject({ style: "verdict" });
    expect(JSON.stringify(activity?.props)).not.toContain("credential");
    const sessionActivities = (await (await app.request("/api/activities")).json()) as {
      activities: Array<{ id: string }>;
    };
    expect(sessionActivities.activities.some((item) => item.id === body.liveActivityId)).toBe(
      false,
    );
    const deliveries = await db
      .select()
      .from(schema.liveActivityDelivery)
      .where(eq(schema.liveActivityDelivery.activityId, body.liveActivityId));
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((delivery) => delivery.purpose === "interaction")).toBe(true);

    const firstDelivery = deliveries.find((delivery) => delivery.deviceId === "dev_1");
    expect(firstDelivery).toBeDefined();
    const attributes = (
      liveActivityPushes[0]?.input as { attributes?: Record<string, unknown> } | undefined
    )?.attributes;
    expect(attributes).toMatchObject({
      harkInteractionId: body.interaction.id,
      harkInteractionDeviceId: expect.any(String),
      harkInteractionCredential: expect.stringMatching(/^[a-zA-Z0-9_-]{43}$/),
    });
    expect(
      JSON.stringify((liveActivityPushes[0]?.input as { props?: unknown })?.props),
    ).not.toContain("credential");

    const [interactionRow] = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.id, body.interaction.id));
    const credential = createLiveActivityInteractionCredential({
      interactionId: body.interaction.id,
      deliveryId: firstDelivery?.id ?? "",
      deviceId: "dev_1",
      actionDigest: body.interaction.actionDigest,
      expiresAt: interactionRow?.expiresAt ?? new Date(0),
    });
    const wrongDevice = await app.request(
      `/api/live-activity-interactions/${body.interaction.id}/respond`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          credential,
          deliveryId: firstDelivery?.id,
          deviceId: "dev_2",
        }),
      },
    );
    expect(wrongDevice.status).toBe(404);

    const answer = () =>
      app.request(`/api/live-activity-interactions/${body.interaction.id}/respond`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          credential,
          deliveryId: firstDelivery?.id,
          deviceId: "dev_1",
        }),
      });
    const answered = await answer();
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({ ok: true, status: "approved" });
    expect(await (await answer()).json()).toMatchObject({
      ok: true,
      status: "approved",
      idempotent: true,
    });
    await vi.waitFor(async () => {
      const [resolved] = await db
        .select()
        .from(schema.liveActivity)
        .where(eq(schema.liveActivity.id, body.liveActivityId));
      expect(resolved?.status).toBe("ended");
    });
  });

  it("is idempotent per requester token and rejects changed payloads", async () => {
    sent.length = 0;
    const payload = { title: "Release", prompt: "Ship?", kind: "approval" };
    const first = await createInteraction(payload, "release-1");
    const firstBody = (await first.json()) as { interaction: { id: string } };
    const replay = await createInteraction(payload, "release-1");
    expect(await replay.json()).toMatchObject({
      idempotent: true,
      interaction: { id: firstBody.interaction.id },
    });
    expect(sent).toHaveLength(2);
    const conflict = await createInteraction({ ...payload, prompt: "Do not ship?" }, "release-1");
    expect(conflict.status).toBe(409);
  });

  it("returns 409 for concurrent idempotency inserts with different payloads", async () => {
    const [first, second] = await Promise.all([
      createInteraction({ title: "Release", prompt: "Ship A?", kind: "approval" }, "race-1"),
      createInteraction({ title: "Release", prompt: "Ship B?", kind: "approval" }, "race-1"),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
  });

  it("reaches every active device and routes deviceIds for everyone", async () => {
    sent.length = 0;
    const all = await createInteraction({ title: "All", prompt: "Every device", kind: "reply" });
    expect(await all.json()).toMatchObject({ accepted: 2 });
    expect(sent).toHaveLength(2);

    sent.length = 0;
    const targeted = await createInteraction({
      title: "Targeted",
      prompt: "Target device",
      kind: "reply",
      deviceIds: ["dev_2"],
    });
    expect(targeted.status).toBe(201);
    expect(await targeted.json()).toMatchObject({ accepted: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "ExponentPushToken[b]" });
  });

  it("enforces requester and combined account limits before creation", async () => {
    billingState.servicePerMinute = 0;
    const requesterLimited = await createInteraction({
      title: "Limited",
      prompt: "Requester",
      kind: "approval",
    });
    expect(requesterLimited.status).toBe(429);
    expect(requesterLimited.headers.get("Retry-After")).toBe("60");
    expect(await requesterLimited.json()).toMatchObject({ error: "Requester rate limit exceeded" });

    billingState.servicePerMinute = 10_000;
    billingState.accountPerMinute = 0;
    const accountLimited = await createInteraction({
      title: "Limited",
      prompt: "Account",
      kind: "approval",
    });
    expect(accountLimited.status).toBe(429);
    expect(await accountLimited.json()).toMatchObject({ error: "Account rate limit exceeded" });
  });

  it("counts webhook events toward the interaction account rate limit", async () => {
    const now = new Date();
    await db.insert(schema.service).values({
      id: "svc_interaction_rate",
      userId: "user_1",
      title: "Rate source",
      tokenHash: "rate_source_hash",
      createdAt: now,
      updatedAt: now,
    });
    const { and, count, eq, gte } = await import("drizzle-orm");
    const [recentInteractions] = await db
      .select({ value: count() })
      .from(schema.interaction)
      .where(
        and(
          eq(schema.interaction.userId, "user_1"),
          gte(schema.interaction.createdAt, new Date(Date.now() - 60_000)),
        ),
      );
    await db.insert(schema.event).values({
      id: "evt_interaction_rate",
      serviceId: "svc_interaction_rate",
      title: "Rate",
      body: "Count me",
      status: "accepted",
      createdAt: now,
    });
    billingState.accountPerMinute = (recentInteractions?.value ?? 0) + 1;
    const response = await createInteraction({
      title: "Limited",
      prompt: "Combined usage",
      kind: "approval",
    });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "Account rate limit exceeded" });
  });

  it("does not expose interactions to a different token and rejects foreign devices", async () => {
    const created = await createInteraction({ title: "T", prompt: "P", kind: "reply" });
    const body = (await created.json()) as {
      interaction: { id: string; actionDigest: string };
    };
    expect((await agent(`/interactions/${body.interaction.id}`, OTHER_SECRET)).status).toBe(404);
    const foreign = await createInteraction({
      title: "T",
      prompt: "P",
      kind: "reply",
      deviceIds: ["dev_foreign"],
    });
    expect(foreign.status).toBe(400);
  });

  it("validates response kind and atomically accepts only the first device", async () => {
    const created = await createInteraction({
      title: "Release",
      prompt: "Ship?",
      kind: "approval",
    });
    const body = (await created.json()) as {
      interaction: { id: string; actionDigest: string };
    };
    const invalid = await app.request(`/api/interactions/${body.interaction.id}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "reply",
        response: "yes",
        deviceId: "dev_1",
        actionDigest: body.interaction.actionDigest,
      }),
    });
    expect(invalid.status).toBe(400);

    const responses = await Promise.all(
      ["dev_1", "dev_2"].map((deviceId, index) =>
        app.request(`/api/interactions/${body.interaction.id}/respond`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: index === 0 ? "approve" : "deny",
            deviceId,
            actionDigest: body.interaction.actionDigest,
          }),
        }),
      ),
    );
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const winner = responses.find((response) => response.status === 200);
    expect(await winner?.json()).toMatchObject({
      interaction: { status: "approved", respondingDeviceId: "dev_1" },
    });
  });

  it("requires the exact action digest and an active responding device", async () => {
    const created = await createInteraction({
      title: "Release",
      prompt: "Ship?",
      kind: "approval",
    });
    const body = (await created.json()) as {
      interaction: { id: string; actionDigest: string };
    };
    const mismatch = await app.request(`/api/interactions/${body.interaction.id}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "approve",
        deviceId: "dev_1",
        actionDigest: "f".repeat(64),
      }),
    });
    expect(mismatch.status).toBe(409);

    const { eq } = await import("drizzle-orm");
    await db.update(schema.device).set({ active: false }).where(eq(schema.device.id, "dev_2"));
    const inactive = await app.request(`/api/interactions/${body.interaction.id}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "approve",
        deviceId: "dev_2",
        actionDigest: body.interaction.actionDigest,
      }),
    });
    await db.update(schema.device).set({ active: true }).where(eq(schema.device.id, "dev_2"));
    expect(inactive.status).toBe(404);
  });

  it("enforces account ownership and expires pending records", async () => {
    const now = new Date();
    await db.insert(schema.interaction).values({
      id: "int_expired",
      userId: "user_1",
      requesterTokenId: "tok_full",
      title: "Old",
      prompt: "Old prompt",
      kind: "reply",
      status: "pending",
      choices: ["reply"],
      actionDigest: "digest",
      expiresAt: new Date(now.getTime() - 1000),
      createdAt: new Date(now.getTime() - 2000),
    });
    const expired = await agent("/interactions/int_expired");
    expect(await expired.json()).toMatchObject({ interaction: { status: "expired" } });

    authState.userId = "user_2";
    const denied = await app.request("/api/interactions/int_expired/respond", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "reply",
        response: "late",
        deviceId: "dev_foreign",
        actionDigest: "d".repeat(64),
      }),
    });
    authState.userId = "user_1";
    expect(denied.status).toBe(404);
  });

  it("supports text replies, bounded waits, and cancellation", async () => {
    const replyCreated = await createInteraction({
      title: "Release",
      prompt: "Release note?",
      kind: "reply",
    });
    const replyBody = (await replyCreated.json()) as {
      interaction: { id: string; actionDigest: string };
    };
    const replied = await app.request(`/api/interactions/${replyBody.interaction.id}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "reply",
        response: "Ship it",
        deviceId: "dev_1",
        actionDigest: replyBody.interaction.actionDigest,
      }),
    });
    expect(await replied.json()).toMatchObject({
      interaction: { status: "replied", response: "Ship it" },
    });
    const waited = await agent(`/interactions/${replyBody.interaction.id}/wait?timeout=0`);
    expect(await waited.json()).toMatchObject({
      timedOut: false,
      interaction: { status: "replied" },
    });

    const pendingCreated = await createInteraction({
      title: "Release",
      prompt: "Cancel me",
      kind: "approval",
    });
    const pendingBody = (await pendingCreated.json()) as { interaction: { id: string } };
    const pendingWait = await agent(`/interactions/${pendingBody.interaction.id}/wait?timeout=0`);
    expect(await pendingWait.json()).toMatchObject({ timedOut: true });
    const canceled = await agent(`/interactions/${pendingBody.interaction.id}/cancel`, SECRET, {
      method: "POST",
    });
    expect(await canceled.json()).toMatchObject({ interaction: { status: "canceled" } });
    expect(
      (
        await agent(`/interactions/${pendingBody.interaction.id}/cancel`, SECRET, {
          method: "POST",
        })
      ).status,
    ).toBe(409);
  });

  it("stops a long poll when the request is aborted", async () => {
    const created = await createInteraction({
      title: "Release",
      prompt: "Wait for me",
      kind: "approval",
    });
    const body = (await created.json()) as { interaction: { id: string } };
    const controller = new AbortController();
    const waiting = agent(`/interactions/${body.interaction.id}/wait?timeout=25`, SECRET, {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    expect((await waiting).status).toBe(499);
  });

  it("stores an interaction image and forwards it to the DTO and push payload", async () => {
    sent.length = 0;
    const created = await createInteraction({
      title: "Release",
      prompt: "Ship with art?",
      kind: "approval",
      imageUrl: "https://example.com/avatar.png",
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { interaction: { id: string; imageUrl: string } };
    expect(body.interaction.imageUrl).toBe("https://example.com/avatar.png");

    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .select({ imageUrl: schema.interaction.imageUrl })
      .from(schema.interaction)
      .where(eq(schema.interaction.id, body.interaction.id));
    expect(row?.imageUrl).toBe("https://example.com/avatar.png");

    expect(sent[0]).toMatchObject({
      richContent: { image: "https://example.com/avatar.png" },
      data: { avatarUrl: "https://example.com/avatar.png" },
    });

    const fetched = await agent(`/interactions/${body.interaction.id}`);
    expect(await fetched.json()).toMatchObject({
      interaction: { imageUrl: "https://example.com/avatar.png" },
    });
  });

  it("rejects non-public interaction image URLs", async () => {
    const response = await createInteraction({
      title: "Release",
      prompt: "Ship?",
      kind: "approval",
      imageUrl: "https://192.168.0.10/avatar.png",
    });
    expect(response.status).toBe(400);
  });
});

describe("agent notifications", () => {
  async function createNotification(body: Record<string, unknown>, key?: string, token = SECRET) {
    return agent("/notifications", token, {
      method: "POST",
      headers: key ? { "Idempotency-Key": key } : undefined,
      body: JSON.stringify(body),
    });
  }

  it("sends a one-shot notification with the webhook-style push payload", async () => {
    sent.length = 0;
    const response = await createNotification({
      body: "Deploy finished",
      title: "Deploy bot",
      imageUrl: "https://example.com/bot.png",
      url: "https://example.com/runs/1",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      notification: Record<string, unknown>;
      accepted: number;
      message?: string;
    };
    expect(body).toMatchObject({
      accepted: 2,
      notification: {
        title: "Deploy bot",
        body: "Deploy finished",
        imageUrl: "https://example.com/bot.png",
        url: "https://example.com/runs/1",
      },
    });
    expect(body.message).toBeUndefined();
    expect(String(body.notification.id)).toMatch(/^anot_/);
    expect(typeof body.notification.createdAt).toBe("string");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      title: "Deploy bot",
      body: "Deploy finished",
      richContent: { image: "https://example.com/bot.png" },
      data: {
        sourceName: "Deploy bot",
        avatarUrl: "https://example.com/bot.png",
        url: "https://example.com/runs/1",
      },
    });
  });

  it("defaults the title to Sidetone and requires the notifications:send scope", async () => {
    const defaulted = await createNotification({ body: "Ping" });
    expect(await defaulted.json()).toMatchObject({ notification: { title: "Sidetone" } });

    const scoped = await createNotification({ body: "Ping" }, undefined, READ_SECRET);
    expect(scoped.status).toBe(403);
    expect(await scoped.json()).toMatchObject({ error: "Insufficient scope" });
  });

  it("routes deviceIds for everyone and otherwise reaches every active device", async () => {
    sent.length = 0;
    const targeted = await createNotification({ body: "Routed", deviceIds: ["dev_1"] });
    expect(targeted.status).toBe(201);
    expect(await targeted.json()).toMatchObject({ accepted: 1 });

    sent.length = 0;
    const all = await createNotification({ body: "Everyone" });
    expect(await all.json()).toMatchObject({ accepted: 2 });
    expect(sent).toHaveLength(2);

    sent.length = 0;
    const routed = await createNotification({ body: "Routed", deviceIds: ["dev_2"] });
    expect(await routed.json()).toMatchObject({ accepted: 1 });
    expect(sent[0]).toMatchObject({ to: "ExponentPushToken[b]" });
  });

  it("threads notifications per sender name and enforces the shared per-minute budget", async () => {
    await db.delete(schema.agentNotification);
    await db.delete(schema.liveActivityDeliveryAttempt);
    await db.delete(schema.liveActivityDelivery);
    await db.delete(schema.liveActivityOperation);
    await db.delete(schema.liveActivity);
    await db.delete(schema.interaction);

    sent.length = 0;
    const first = await createNotification({ body: "One", title: "Deploy bot" });
    expect(first.status).toBe(201);
    const conversationId = String(
      (sent[0] as { data: { conversationId: string } }).data.conversationId,
    );
    expect(conversationId).toMatch(/^hark-agent-tok_/);

    sent.length = 0;
    const sameTitle = await createNotification({ body: "Two", title: "Deploy bot" });
    expect(sameTitle.status).toBe(201);
    expect((sent[0] as { data: { conversationId: string } }).data.conversationId).toBe(
      conversationId,
    );

    sent.length = 0;
    const otherTitle = await createNotification({ body: "Three", title: "Build bot" });
    expect(otherTitle.status).toBe(201);
    expect((sent[0] as { data: { conversationId: string } }).data.conversationId).not.toBe(
      conversationId,
    );

    billingState.servicePerMinute = 3;
    const limited = await createNotification({ body: "Four" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(await limited.json()).toMatchObject({
      error: "Requester rate limit exceeded",
      retryAfterSeconds: 60,
    });

    billingState.servicePerMinute = 10_000;
    billingState.accountPerMinute = 3;
    const accountLimited = await createInteraction({
      title: "Ship it",
      prompt: "Ship it?",
      kind: "approval",
    });
    expect(accountLimited.status).toBe(429);
    expect(await accountLimited.json()).toMatchObject({ error: "Account rate limit exceeded" });
  });

  it("creates yes/no prompts with the matching choices and push kind", async () => {
    sent.length = 0;
    const response = await createInteraction({
      title: "Hark",
      prompt: "Keep the current color?",
      kind: "yes_no",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { interaction: Record<string, unknown> };
    expect(body.interaction).toMatchObject({ kind: "yes_no", choices: ["yes", "no"] });
    expect(sent[0]).toMatchObject({ data: { interactionKind: "yes_no" } });
  });

  it("replays idempotent requests without a second push and rejects changed payloads", async () => {
    sent.length = 0;
    const payload = { body: "Deploy finished", title: "Deploy bot" };
    const first = await createNotification(payload, "notify-1");
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { notification: { id: string } };
    expect(sent).toHaveLength(2);

    const replay = await createNotification(payload, "notify-1");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      idempotent: true,
      accepted: 2,
      notification: { id: firstBody.notification.id },
    });
    expect(sent).toHaveLength(2);

    const conflict = await createNotification({ ...payload, body: "Different" }, "notify-1");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: "Idempotency-Key was already used with a different payload",
    });
  });

  it("reports accepted 0 with a message when Expo rejects", async () => {
    billingState.acceptPush = false;
    const response = await createNotification({ body: "Rejected" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      accepted: 0,
      message: "No notifications were accepted by Expo.",
    });
  });

  it("stores project metadata, pushes the summary, and shares projects across surfaces", async () => {
    const { and, eq } = await import("drizzle-orm");
    sent.length = 0;
    const response = await createNotification({
      body: `long report ${"detail ".repeat(700)}`,
      title: "Deploy bot",
      project: "Acme App",
      summary: "3 services deployed",
      bodyFormat: "markdown",
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      notification: { id: string; projectId: string | null; summary: string | null };
      message?: string;
    };
    expect(body.message).toBeUndefined();
    expect(body.notification.summary).toBe("3 services deployed");
    expect(body.notification.projectId).toMatch(/^prj_/);

    const [row] = await db
      .select()
      .from(schema.agentNotification)
      .where(eq(schema.agentNotification.id, body.notification.id));
    expect(row).toMatchObject({
      summary: "3 services deployed",
      bodyFormat: "markdown",
      readAt: null,
      projectId: body.notification.projectId,
    });

    // Push text is the summary; the full body never enters the push payload.
    expect(sent[0]).toMatchObject({ body: "3 services deployed" });
    expect(((sent[0]?.data ?? {}) as Record<string, unknown>).projectId).toBe(
      body.notification.projectId,
    );
    expect(JSON.stringify(sent[0])).not.toContain("long report");

    // Reusing the same display name case-insensitively resolves to one project.
    const reuse = await createNotification({ body: "Two", project: "ACME APP" });
    const reuseBody = (await reuse.json()) as { notification: { projectId: string | null } };
    expect(reuseBody.notification.projectId).toBe(body.notification.projectId);
    const projects = await db
      .select()
      .from(schema.project)
      .where(
        and(eq(schema.project.userId, "user_1"), eq(schema.project.normalizedName, "acme app")),
      );
    expect(projects).toHaveLength(1);
  });

  it("keeps replays on their original project and old payload hashes stable", async () => {
    const { eq } = await import("drizzle-orm");
    const payload = { body: "Replayed", project: "Replay Project" };
    const first = await createNotification(payload, "notify-prj-1");
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { notification: { id: string } };

    const replay = await createNotification(payload, "notify-prj-1");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      idempotent: true,
      notification: { id: firstBody.notification.id },
    });

    // An old-schema request replayed against the new schema keeps matching
    // the stored request hash: same key + same legacy payload replays cleanly.
    const legacyPayload = { body: "Legacy payload", title: "Deploy bot" };
    const legacyFirst = await createNotification(legacyPayload, "notify-legacy-1");
    expect(legacyFirst.status).toBe(201);
    const legacyRow = await db
      .select({ requestHash: schema.agentNotification.requestHash })
      .from(schema.agentNotification)
      .where(eq(schema.agentNotification.idempotencyKey, "notify-legacy-1"));
    const { createHash } = await import("node:crypto");
    const { agentNotificationCreateSchema } = await import("@hark/contracts");
    const expectedHash = createHash("sha256")
      .update(JSON.stringify(agentNotificationCreateSchema.parse(legacyPayload)))
      .digest("hex");
    expect(legacyRow[0]?.requestHash).toBe(expectedHash);
    const legacyReplay = await createNotification(legacyPayload, "notify-legacy-1");
    expect(legacyReplay.status).toBe(200);
    expect(await legacyReplay.json()).toMatchObject({ idempotent: true });
  });
});

// ---------------------------------------------------------------------------
// Asks (format "ask"): create, replace, withdraw, answers, events, expiry
// ---------------------------------------------------------------------------

type AskJson = {
  id: string;
  status: string;
  kind: string;
  priority: string;
  projectId: string | null;
  projectName: string | null;
  answer: Record<string, unknown> | null;
  message: string;
  replacesId: string | null;
  replacedById: string | null;
  createdAt: string;
  expiresAt: string;
  closedAt: string | null;
};

async function createAsk(body: Record<string, unknown>, key?: string, token = SECRET) {
  return agent("/asks", token, {
    method: "POST",
    headers: key ? { "Idempotency-Key": key } : undefined,
    body: JSON.stringify(body),
  });
}

async function newAsk(body: Record<string, unknown>): Promise<AskJson> {
  const response = await createAsk(body);
  expect(response.status).toBe(201);
  return ((await response.json()) as { ask: AskJson }).ask;
}

async function sessionInteraction(id: string) {
  const response = await app.request(`/api/interactions/${id}`);
  return {
    status: response.status,
    body: (await response.json()) as {
      interaction: {
        id: string;
        status: string;
        actionDigest: string;
        response: string | null;
        ask?: Record<string, unknown>;
      };
      code?: string;
    },
  };
}

async function answerAsk(id: string, body: Record<string, unknown>) {
  const { body: current } = await sessionInteraction(id);
  return app.request(`/api/interactions/${id}/respond`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      deviceId: "dev_1",
      actionDigest: current.interaction.actionDigest,
      ...body,
    }),
  });
}

async function askFromAgent(id: string): Promise<AskJson> {
  return ((await (await agent(`/asks/${id}`)).json()) as { ask: AskJson }).ask;
}

describe("asks", () => {
  it("creates each kind and pushes it by priority, with no actions when there is more to see", async () => {
    sent.length = 0;
    const choice = await createAsk({
      title: "Merge #7012 now?",
      prompt: "The billing migration is still running.",
      options: [
        { label: "Merge now" },
        { label: "Wait", detail: "After the migration", recommended: true },
      ],
      priority: "now",
      context: { sessionId: "ses_abc123XYZ", repo: "hark", branch: "main" },
    });
    expect(choice.status).toBe(201);
    const choiceBody = (await choice.json()) as { ask: AskJson; accepted: number; wake: unknown };
    expect(choiceBody).toMatchObject({
      accepted: 2,
      ask: { kind: "choice", status: "pending", priority: "now", closedAt: null },
      wake: { event: "ask.closed", arguments: { askId: choiceBody.ask.id } },
    });
    expect(choiceBody.ask.message).toMatch(/^Waiting for the user's answer\. It expires at /);
    expect(Date.parse(choiceBody.ask.expiresAt) - Date.parse(choiceBody.ask.createdAt)).toBe(
      86_400_000,
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      title: "Merge #7012 now?",
      subtitle: "hark · main",
      body: "The billing migration is still running.",
      categoryId: "HARK_REPLY_V1",
      interruptionLevel: "time-sensitive",
      sound: "default",
      data: {
        interactionId: choiceBody.ask.id,
        interactionKind: "choice",
        format: "ask",
        priority: "now",
        conversationId: "hark-ask-session-ses_abc123XYZ",
        categoryId: "HARK_REPLY_V1",
      },
    });

    sent.length = 0;
    const later = await newAsk({
      title: "Rename it?",
      prompt: "Small thing.",
      kind: "yes_no",
      priority: "later",
    });
    expect(later).toMatchObject({ kind: "yes_no", priority: "later" });
    expect(sent[0]).toMatchObject({ categoryId: "HARK_YES_NO_V1", interruptionLevel: "passive" });
    expect(sent[0]).not.toHaveProperty("sound");

    sent.length = 0;
    await newAsk({ title: "Deploy?", prompt: "Prod.", kind: "approval" });
    expect(sent[0]).toMatchObject({ categoryId: "HARK_APPROVAL_V1", data: { priority: "soon" } });
    expect(sent[0]).not.toHaveProperty("interruptionLevel");

    sent.length = 0;
    await newAsk({ title: "Deploy?", prompt: "Prod.", kind: "approval", primaryLabel: "Ship" });
    expect(sent[0]).toMatchObject({ categoryId: "HARK_REPLY_V1" });

    sent.length = 0;
    await newAsk({
      title: "Deploy?",
      prompt: "Prod.",
      kind: "approval",
      body: "## What changes\n- a",
    });
    expect(sent[0]).not.toHaveProperty("categoryId");
    expect((sent[0] as { data: object }).data).not.toHaveProperty("categoryId");
    sent.length = 0;
    await newAsk({
      title: "Look?",
      prompt: "PR.",
      kind: "yes_no",
      links: [{ title: "PR", url: "https://github.com/a/b/pull/1" }],
    });
    expect(sent[0]).not.toHaveProperty("categoryId");

    const { eq } = await import("drizzle-orm");
    const [stored] = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.id, choiceBody.ask.id));
    expect(stored).toMatchObject({
      format: "ask",
      kind: "choice",
      choices: ["Merge now", "Wait"],
      presentation: "notification",
      sessionId: "ses_abc123XYZ",
      multiple: false,
    });
  });

  it("refuses invalid asks and missing scopes", async () => {
    const invalid = await createAsk({ prompt: "No title" });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "Invalid ask" });
    expect(
      (
        await createAsk({
          title: "T",
          prompt: "P",
          kind: "yes_no",
          options: [{ label: "A" }, { label: "B" }],
        })
      ).status,
    ).toBe(400);
    expect((await createAsk({ title: "T", prompt: "P" }, undefined, READ_SECRET)).status).toBe(403);
  });

  it("replays an idempotent create (context aside) and refuses a changed payload", async () => {
    const body = { title: "Ship?", prompt: "Ready.", kind: "yes_no", context: { branch: "a" } };
    const first = await createAsk(body, "ask-key-1");
    expect(first.status).toBe(201);
    const firstAsk = ((await first.json()) as { ask: AskJson }).ask;
    const replay = await createAsk({ ...body, context: { branch: "b", repo: "x" } }, "ask-key-1");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ idempotent: true, ask: { id: firstAsk.id } });
    const changed = await createAsk({ ...body, title: "Ship now?" }, "ask-key-1");
    expect(changed.status).toBe(409);
  });

  it("replaces a pending ask, links both ways once, and refuses answered ones", async () => {
    const { onAskClosed } = await import("../lib/asks");
    const closed: string[] = [];
    const stop = onAskClosed((event) => closed.push(event.row.id));
    sent.length = 0;
    const first = await newAsk({ title: "Ship?", prompt: "Ready.", kind: "yes_no" });
    sent.length = 0;
    const second = await newAsk({
      title: "Ship today?",
      prompt: "Ready.",
      kind: "yes_no",
      replaces: first.id,
    });
    expect(second.replacesId).toBe(first.id);
    const replaced = await askFromAgent(first.id);
    expect(replaced).toMatchObject({ status: "canceled", replacedById: second.id });
    expect(replaced.message).toBe(`You replaced this ask with ${second.id}.`);
    expect(closed).toContain(first.id);
    await vi.waitFor(() =>
      expect(
        sent.some(
          (message) => (message.data as { command?: string }).command === "interaction.closed",
        ),
      ).toBe(true),
    );

    // more_context stays as it is, linked once.
    expect((await answerAsk(second.id, { action: "more_context", note: "Which DB?" })).status).toBe(
      200,
    );
    const third = await newAsk({
      title: "Ship to staging?",
      prompt: "Ready.",
      kind: "yes_no",
      replaces: second.id,
    });
    expect(await askFromAgent(second.id)).toMatchObject({
      status: "more_context",
      replacedById: third.id,
    });
    await newAsk({ title: "Ship again?", prompt: "Ready.", kind: "yes_no", replaces: second.id });
    expect((await askFromAgent(second.id)).replacedById).toBe(third.id);

    // An answered ask can't be replaced.
    expect((await answerAsk(third.id, { action: "yes" })).status).toBe(200);
    const refused = await createAsk({ title: "Again?", prompt: "P", replaces: third.id });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "ask_answered" });
    const unknown = await createAsk({
      title: "Again?",
      prompt: "P",
      replaces: "int_AAAAAAAAAAAAAAAA",
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "ask_not_found" });
    stop();
  });

  it("withdraws a pending ask once and reports it afterwards", async () => {
    const ask = await newAsk({ title: "Ship?", prompt: "Ready." });
    const withdrawn = await agent(`/asks/${ask.id}/withdraw`, SECRET, {
      method: "POST",
      body: JSON.stringify({ reason: "Fixed it myself" }),
    });
    expect(withdrawn.status).toBe(200);
    expect(await withdrawn.json()).toMatchObject({
      changed: true,
      ask: { status: "canceled", message: 'You withdrew this ask: "Fixed it myself".' },
    });
    const again = await agent(`/asks/${ask.id}/withdraw`, SECRET, { method: "POST" });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ changed: false, ask: { status: "canceled" } });
    expect((await agent(`/asks/${ask.id}/withdraw`, READ_SECRET, { method: "POST" })).status).toBe(
      403,
    );

    // The classic cancel route withdraws an ask without a reason.
    const other = await newAsk({ title: "Ship?", prompt: "Ready." });
    expect(
      (await agent(`/interactions/${other.id}/cancel`, SECRET, { method: "POST" })).status,
    ).toBe(200);
    expect((await askFromAgent(other.id)).message).toBe("You withdrew this ask.");
  });

  it("answers every ask kind, keeps notes, and refuses answers that don't fit", async () => {
    const single = await newAsk({
      title: "Merge?",
      prompt: "P",
      options: [{ label: "Merge now" }, { label: "Wait", recommended: true }],
    });
    expect(
      (await answerAsk(single.id, { action: "choose", options: ["Merge now", "Wait"] })).status,
    ).toBe(400);
    expect((await answerAsk(single.id, { action: "choose", options: ["Later"] })).status).toBe(400);
    expect((await answerAsk(single.id, { action: "yes" })).status).toBe(400);
    const chosen = await answerAsk(single.id, {
      action: "choose",
      options: ["Wait"],
      note: "Ping me",
    });
    expect(chosen.status).toBe(200);
    expect(await chosen.json()).toMatchObject({
      interaction: { status: "answered", response: "Wait" },
    });
    const answered = await askFromAgent(single.id);
    expect(answered.answer).toEqual({
      type: "options",
      options: ["Wait"],
      recommended: true,
      note: "Ping me",
    });
    expect(answered.message).toBe(
      'The user chose "Wait" (your recommendation). Their note: "Ping me"',
    );
    expect(answered.closedAt).not.toBeNull();
    expect((await answerAsk(single.id, { action: "dismiss" })).status).toBe(409);

    const multiple = await newAsk({
      title: "Which?",
      prompt: "P",
      multiple: true,
      options: [
        { label: "A", recommended: true },
        { label: "B" },
        { label: "C", recommended: true },
      ],
    });
    expect((await answerAsk(multiple.id, { action: "choose", options: ["A", "A"] })).status).toBe(
      400,
    );
    expect((await answerAsk(multiple.id, { action: "choose", options: ["C", "A"] })).status).toBe(
      200,
    );
    expect((await askFromAgent(multiple.id)).answer).toEqual({
      type: "options",
      options: ["A", "C"],
      recommended: true,
    });

    const labelled = await newAsk({
      title: "Merge?",
      prompt: "P",
      kind: "yes_no",
      primaryLabel: "Merge Now",
      secondaryLabel: "Wait",
    });
    expect((await answerAsk(labelled.id, { action: "approve" })).status).toBe(400);
    expect((await answerAsk(labelled.id, { action: "no", note: "Tomorrow" })).status).toBe(200);
    expect(await askFromAgent(labelled.id)).toMatchObject({
      status: "no",
      answer: { type: "no", label: "Wait", note: "Tomorrow" },
      message: 'The user answered "Wait" (no). Their note: "Tomorrow"',
    });

    const approval = await newAsk({ title: "Deploy?", prompt: "P", kind: "approval" });
    expect((await answerAsk(approval.id, { action: "deny" })).status).toBe(200);
    expect(await askFromAgent(approval.id)).toMatchObject({
      status: "denied",
      answer: { type: "deny", label: "Deny" },
    });

    // A typed reply works on every kind, and the agent is told it isn't the approval, yes or
    // option it asked for.
    for (const [kind, message] of [
      [
        { options: [{ label: "A" }, { label: "B" }] },
        'The user replied in words instead of picking an option: "Use staging". Read it as their answer; no option was chosen.',
      ],
      [
        { kind: "yes_no" },
        'The user replied in words instead of answering yes or no: "Use staging". Treat it as their comment, not as a yes; if you need a yes, ask again.',
      ],
      [
        { kind: "approval" },
        'The user replied in words instead of approving: "Use staging". A reply is not an approval, even if it sounds like one: don\'t do what you asked about on the strength of it. If you still need their approval, ask again with kind approval.',
      ],
      [{}, 'The user replied: "Use staging"'],
    ] as const) {
      const ask = await newAsk({ title: "Q?", prompt: "P", ...kind });
      expect((await answerAsk(ask.id, { action: "reply", response: "Use staging" })).status).toBe(
        200,
      );
      expect(await askFromAgent(ask.id)).toMatchObject({
        status: "replied",
        answer: { type: "text", text: "Use staging" },
        message,
      });
    }

    const context = await newAsk({ title: "Q?", prompt: "P" });
    expect(
      (await answerAsk(context.id, { action: "more_context", note: "Which DB?" })).status,
    ).toBe(200);
    expect((await askFromAgent(context.id)).message).toContain('Their note: "Which DB?"');
    const dismissed = await newAsk({ title: "Q?", prompt: "P" });
    expect((await answerAsk(dismissed.id, { action: "dismiss" })).status).toBe(200);
    const dismissedAsk = await askFromAgent(dismissed.id);
    expect(dismissedAsk).toMatchObject({ status: "dismissed", answer: { type: "dismissed" } });
    const { body: dismissedRow } = await sessionInteraction(dismissed.id);
    expect(dismissedRow.interaction.response).toBeNull();
  });

  it("keeps classic prompts on their rules", async () => {
    const classic = await createInteraction({
      title: "Release",
      prompt: "Deploy?",
      kind: "approval",
    });
    const { interaction: created } = (await classic.json()) as { interaction: { id: string } };
    const note = await answerAsk(created.id, { action: "approve", note: "Go" });
    expect(note.status).toBe(400);
    expect(await note.json()).toMatchObject({ error: "Notes are only for asks" });
    for (const body of [
      { action: "choose", options: ["approve"] },
      { action: "more_context" },
      { action: "dismiss" },
    ]) {
      const refused = await answerAsk(created.id, body);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({
        error: "This interaction requires a approval response",
      });
    }
    const { body: before } = await sessionInteraction(created.id);
    expect(before.interaction).not.toHaveProperty("ask");
    expect((await answerAsk(created.id, { action: "approve" })).status).toBe(200);
    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.id, created.id));
    expect(row).toMatchObject({
      status: "approved",
      response: "approve",
      answer: null,
      format: null,
    });
    // Token-created classic prompts get a closed_at too, for ask.closed.
    expect(row?.closedAt).toBeInstanceOf(Date);
  });

  it("returns the owner's prompt in any status from GET /api/interactions/:id", async () => {
    const ask = await newAsk({
      title: "Q?",
      prompt: "P",
      body: "**Bold**",
      links: [{ title: "PR", url: "https://example.com/pr/1" }],
    });
    const found = await sessionInteraction(ask.id);
    expect(found.status).toBe(200);
    expect(found.body.interaction).toMatchObject({
      id: ask.id,
      status: "pending",
      ask: {
        body: "**Bold**",
        links: [{ title: "PR", url: "https://example.com/pr/1" }],
        priority: "soon",
      },
    });
    await answerAsk(ask.id, { action: "dismiss" });
    expect((await sessionInteraction(ask.id)).body.interaction.status).toBe("dismissed");
    authState.userId = "user_2";
    const hidden = await sessionInteraction(ask.id);
    expect(hidden.status).toBe(404);
    expect(hidden.body).toMatchObject({ code: "not_found" });
  });

  it("ranks Needs You: classic prompts and now asks, then soon, then later", async () => {
    const { eq } = await import("drizzle-orm");
    // Rows created in the same millisecond have no defined order.
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    await db
      .update(schema.interaction)
      .set({ status: "canceled" })
      .where(eq(schema.interaction.status, "pending"));
    const later = await newAsk({ title: "Later", prompt: "P", priority: "later" });
    await tick();
    const soon = await newAsk({ title: "Soon", prompt: "P" });
    await tick();
    const classic = (await (
      await createInteraction({ title: "Classic", prompt: "P", kind: "reply" })
    ).json()) as {
      interaction: { id: string };
    };
    await tick();
    const now = await newAsk({ title: "Now", prompt: "P", priority: "now" });
    const listed = (await (await app.request("/api/interactions")).json()) as {
      interactions: Array<{ id: string }>;
    };
    expect(listed.interactions.map((item) => item.id)).toEqual([
      now.id,
      classic.interaction.id,
      soon.id,
      later.id,
    ]);
  });

  it("shows an ask's details only to the token that created it", async () => {
    const ask = await newAsk({
      title: "Secretive",
      prompt: "P",
      body: "Machine details",
      context: { machine: "basebook" },
    });
    const own = (await (await agent("/interactions")).json()) as {
      interactions: Array<{ id: string; ask?: unknown }>;
    };
    expect(own.interactions.find((item) => item.id === ask.id)?.ask).toBeDefined();
    const other = (await (await agent("/interactions", OTHER_SECRET)).json()) as {
      interactions: Array<{ id: string; ask?: unknown }>;
    };
    const seen = other.interactions.find((item) => item.id === ask.id);
    expect(seen).toBeDefined();
    expect(seen?.ask).toBeUndefined();
    expect((await agent(`/asks/${ask.id}`, OTHER_SECRET)).status).toBe(404);
  });

  it("lists and waits on this token's asks", async () => {
    const open = await newAsk({ title: "Open", prompt: "P" });
    const listed = (await (await agent("/asks?status=open")).json()) as { asks: AskJson[] };
    expect(listed.asks.every((item) => item.status === "pending")).toBe(true);
    expect(listed.asks.map((item) => item.id)).toContain(open.id);
    const closed = (await (await agent("/asks?status=closed")).json()) as { asks: AskJson[] };
    expect(closed.asks.every((item) => item.status !== "pending")).toBe(true);
    expect((await agent("/asks?status=nope")).status).toBe(400);
    expect(
      ((await (await agent("/asks", OTHER_SECRET)).json()) as { asks: unknown[] }).asks,
    ).toEqual([]);

    const timedOut = await agent(`/asks/${open.id}/wait?timeout=0`);
    expect(await timedOut.json()).toMatchObject({ timedOut: true, ask: { status: "pending" } });
    const waiting = agent(`/asks/${open.id}/wait?timeout=5`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await answerAsk(open.id, { action: "dismiss" });
    expect(await (await waiting).json()).toMatchObject({
      timedOut: false,
      ask: { status: "dismissed" },
    });
  });

  it("orders ask.closed events by (closed_at, id), filters them, and carries no free text", async () => {
    const asks = await import("../lib/asks");
    const start = asks.newestAskCursor("tok_full");
    const a = await newAsk({ title: "A", prompt: "P", context: { sessionId: "ses_eventsA1" } });
    const b = await newAsk({ title: "B", prompt: "P" });
    await answerAsk(b.id, { action: "dismiss" });
    await answerAsk(a.id, { action: "reply", response: "Yes" });
    const events = asks.askEventsAfter("tok_full", start, {}, 100);
    expect(events.map((row) => row.id)).toEqual([b.id, a.id]);
    const closedAts = events.map((row) => row.closedAt?.getTime() ?? 0);
    expect(closedAts[1]).toBeGreaterThan(closedAts[0] ?? 0);
    expect(
      asks.askEventsAfter("tok_full", start, { askId: a.id }, 100).map((row) => row.id),
    ).toEqual([a.id]);
    expect(
      asks
        .askEventsAfter("tok_full", start, { sessionId: "ses_eventsA1" }, 100)
        .map((row) => row.id),
    ).toEqual([a.id]);
    expect(asks.askEventsAfter("tok_other", start, {}, 100)).toEqual([]);
    const after = asks.parseAskCursor(asks.askEventOf(events[0] as never).cursor);
    expect(after).not.toBeNull();
    expect(asks.askEventsAfter("tok_full", after as never, {}, 100).map((row) => row.id)).toEqual([
      a.id,
    ]);
    const event = asks.askEventOf(events[1] as never);
    expect(event).toMatchObject({
      eventId: `${a.id}.closed`,
      name: "ask.closed",
      data: { askId: a.id, status: "replied", answer: "text", sessionId: "ses_eventsA1" },
    });
    expect(event.data).not.toHaveProperty("title");
    expect(asks.newestAskCursor("tok_full")).toEqual({ closedAt: closedAts[1], id: a.id });
    expect(asks.parseAskCursor("ac1:12:")).toEqual({ closedAt: 12, id: "" });
    expect(asks.parseAskCursor("nope")).toBeNull();
    expect(asks.formatAskCursor({ closedAt: 5, id: "int_x" })).toBe("ac1:5:int_x");
    expect(asks.askForToken("tok_full", a.id)?.id).toBe(a.id);
    expect(asks.askForToken("tok_other", a.id)).toBeNull();
    expect(asks.grantIsActive("tok_full")).toBe(true);
    expect(asks.grantIsActive("tok_expired")).toBe(false);
  });

  it("expires token notification prompts proactively, leaving Live Activity and old ones", async () => {
    const asks = await import("../lib/asks");
    const { eq, inArray } = await import("drizzle-orm");
    const now = Date.now();
    const base = {
      userId: "user_1",
      requesterTokenId: "tok_full",
      title: "Expiring",
      prompt: "P",
      kind: "reply",
      choices: ["reply"],
      actionDigest: "digest",
      createdAt: new Date(now - 120_000),
    };
    await db.insert(schema.interaction).values([
      {
        ...base,
        id: "int_sweep_ask_b",
        format: "ask",
        priority: "soon",
        expiresAt: new Date(now - 1_000),
      },
      {
        ...base,
        id: "int_sweep_ask_a",
        format: "ask",
        priority: "soon",
        expiresAt: new Date(now - 2_000),
      },
      {
        ...base,
        id: "int_sweep_la",
        kind: "approval",
        presentation: "live_activity",
        expiresAt: new Date(now - 1_000),
      },
      { ...base, id: "int_sweep_old", expiresAt: new Date(now - 2 * 86_400_000) },
      { ...base, id: "int_sweep_open", expiresAt: new Date(now + 60_000) },
    ]);
    const emitted: string[] = [];
    const stop = asks.onAskClosed((event) => emitted.push(event.row.id));
    const swept = asks.sweepExpiredInteractions();
    stop();
    expect(swept.map((row) => row.id)).toEqual(["int_sweep_ask_a", "int_sweep_ask_b"]);
    expect(emitted).toEqual(["int_sweep_ask_a", "int_sweep_ask_b"]);
    const rows = await db
      .select({
        id: schema.interaction.id,
        status: schema.interaction.status,
        closedAt: schema.interaction.closedAt,
      })
      .from(schema.interaction)
      .where(
        inArray(schema.interaction.id, [
          "int_sweep_ask_a",
          "int_sweep_la",
          "int_sweep_old",
          "int_sweep_open",
        ]),
      );
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId.int_sweep_ask_a).toMatchObject({ status: "expired" });
    expect(byId.int_sweep_ask_a?.closedAt).toBeInstanceOf(Date);
    expect(byId.int_sweep_la?.status).toBe("pending");
    expect(byId.int_sweep_old?.status).toBe("pending");
    expect(byId.int_sweep_open?.status).toBe("pending");
    expect(asks.sweepExpiredInteractions()).toEqual([]);
    // A read still expires the old one lazily, and reports it.
    const lazily = await agent("/interactions/int_sweep_old");
    expect(await lazily.json()).toMatchObject({ interaction: { status: "expired" } });
    const [old] = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.id, "int_sweep_old"));
    expect(old?.closedAt).toBeInstanceOf(Date);
    expect((await askFromAgent("int_sweep_ask_a")).message).toMatch(
      /^Nobody answered before it expired at /,
    );
  });
});

describe("asks: races, guards and failures (code review)", () => {
  it("refuses to replace an ask whose answer lands while the replacement is being created", async () => {
    const first = await newAsk({ title: "Ship?", prompt: "Ready.", kind: "yes_no" });
    expect((await answerAsk(first.id, { action: "yes", note: "Go" })).status).toBe(200);
    const replaced = await createAsk({
      title: "Ship today?",
      prompt: "Ready.",
      kind: "yes_no",
      replaces: first.id,
    });
    expect(replaced.status).toBe(409);
    expect(await replaced.json()).toMatchObject({ code: "ask_answered" });
    expect(await askFromAgent(first.id)).toMatchObject({
      status: "yes",
      answer: { type: "yes", label: "Yes", note: "Go" },
      replacedById: null,
    });
    const { eq } = await import("drizzle-orm");
    const children = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.replacesId, first.id));
    expect(children).toEqual([]);
  });

  it("never answers an ask through the webhook-token or Live Activity routes", async () => {
    const { interactionDeviceResponseToken } = await import("./hooks");
    const ask = await newAsk({
      title: "Pick?",
      prompt: "P",
      options: [{ label: "A" }, { label: "B" }],
    });
    const viaToken = await app.request(`/api/interaction-responses/${ask.id}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "approve",
        deviceId: "dev_1",
        responseToken: interactionDeviceResponseToken(ask.id, "dev_1"),
      }),
    });
    expect(viaToken.status).toBe(404);
    expect((await askFromAgent(ask.id)).status).toBe("pending");

    // A Live Activity prompt whose row claims to be an ask (no route makes one).
    const created = await createInteraction({
      title: "Deploy",
      prompt: "Ship?",
      kind: "approval",
      presentation: "live_activity",
      expiresInSeconds: 600,
    });
    const body = (await created.json()) as { interaction: { id: string; actionDigest: string } };
    const { eq } = await import("drizzle-orm");
    await db
      .update(schema.interaction)
      .set({ format: "ask", kind: "choice" })
      .where(eq(schema.interaction.id, body.interaction.id));
    const [row] = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.id, body.interaction.id));
    const [delivery] = await db
      .select()
      .from(schema.liveActivityDelivery)
      .innerJoin(
        schema.liveActivity,
        eq(schema.liveActivity.id, schema.liveActivityDelivery.activityId),
      )
      .where(eq(schema.liveActivity.interactionId, body.interaction.id));
    const deliveryRow = delivery?.live_activity_delivery;
    const credential = createLiveActivityInteractionCredential({
      interactionId: body.interaction.id,
      deliveryId: deliveryRow?.id ?? "",
      deviceId: deliveryRow?.deviceId ?? "",
      actionDigest: body.interaction.actionDigest,
      expiresAt: row?.expiresAt ?? new Date(0),
    });
    const viaActivity = await app.request(
      `/api/live-activity-interactions/${body.interaction.id}/respond`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          credential,
          deliveryId: deliveryRow?.id,
          deviceId: deliveryRow?.deviceId,
        }),
      },
    );
    expect(viaActivity.status).toBe(404);
    const [after] = await db
      .select()
      .from(schema.interaction)
      .where(eq(schema.interaction.id, body.interaction.id));
    expect(after?.status).toBe("pending");
  });

  it("ends a grant's event streams instead of throwing when a database read fails", async () => {
    const asks = await import("../lib/asks");
    const closed: string[] = [];
    const unregisterOwn = asks.registerAskStream(() => closed.push("own"), {
      tokenId: "tok_full",
      userId: "user_1",
    });
    const unregisterOther = asks.registerAskStream(() => closed.push("other"), {
      tokenId: "tok_other",
      userId: "user_1",
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const select = vi.spyOn(db, "select").mockImplementation(() => {
      throw new Error("SQLITE_BUSY: database is locked");
    });
    try {
      expect(asks.askEventsAfter("tok_full", { closedAt: 0, id: "" }, {}, 10)).toEqual([]);
      expect(closed).toEqual(["own"]);
      // Not "revoked": that would end the client's watch for good.
      expect(asks.grantIsActive("tok_other")).toBe(true);
      expect(closed).toEqual(["own", "other"]);
      // Logged once for both failures (at most once a minute).
      expect(
        errors.mock.calls.filter((call) => String(call[0]).startsWith("ask.closed:")),
      ).toHaveLength(1);
    } finally {
      select.mockRestore();
      errors.mockRestore();
      unregisterOwn();
      unregisterOther();
    }
    expect(asks.countAskStreams({ tokenId: "tok_full", userId: "user_1" }).grant).toBe(0);
    expect(asks.grantIsActive("tok_full")).toBe(true);
  });
});

describe("asks: security review fixes", () => {
  it("clears a closed ask from devices only when a device got it, at most 30 times a minute (L3)", async () => {
    const asks = await import("../lib/asks");
    asks.resetClosePushesForTests();
    const closePushes = () =>
      sent.filter(
        (message) =>
          (message.data as { command?: string } | undefined)?.command === "interaction.closed",
      );
    const withdraw = (id: string) => agent(`/asks/${id}/withdraw`, SECRET, { method: "POST" });

    billingState.acceptPush = false;
    const unseen = await newAsk({ title: "Unseen?", prompt: "P" });
    billingState.acceptPush = true;
    sent.length = 0;
    expect((await withdraw(unseen.id)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closePushes()).toEqual([]);

    const seen = await newAsk({ title: "Seen?", prompt: "P" });
    sent.length = 0;
    await withdraw(seen.id);
    await vi.waitFor(() => expect(closePushes().length).toBe(2)); // both devices

    const errors = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const many = [];
      for (let i = 0; i < asks.CLOSE_PUSHES_PER_MINUTE + 3; i += 1)
        many.push(await newAsk({ title: `Loop ${i}?`, prompt: "P" }));
      sent.length = 0;
      for (const ask of many) await withdraw(ask.id);
      await new Promise((resolve) => setTimeout(resolve, 50));
      // The window already holds the "Seen?" clear: 29 more, two devices each.
      expect(closePushes().length).toBe((asks.CLOSE_PUSHES_PER_MINUTE - 1) * 2);
    } finally {
      errors.mockRestore();
      asks.resetClosePushesForTests();
    }
  });

  it("caps asks that reached no device at 50 a day, leaving classic prompts alone (M2)", async () => {
    const asks = await import("../lib/asks");
    const { eq, and, gte } = await import("drizzle-orm");
    const since = new Date(Date.now() - 1_000);
    const created: string[] = [];
    // Earlier tests may have left undelivered asks of this account in the window.
    const already = asks.undeliveredAsks(db, "user_1", new Date()).count;
    billingState.acceptPush = false;
    try {
      for (let i = already; i < asks.ASK_QUOTAS.undeliveredAsksPerDay; i += 1) {
        created.push((await newAsk({ title: `Nobody ${i}?`, prompt: "P" })).id);
      }
      const refused = await createAsk({ title: "One more?", prompt: "P" });
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await refused.json()).toMatchObject({ code: "no_device_reached" });
      // Classic prompts keep their behaviour.
      expect(
        (await createInteraction({ title: "Classic", prompt: "P", kind: "approval" })).status,
      ).toBe(201);
    } finally {
      billingState.acceptPush = true;
      // Leave the account's later tests unaffected.
      await db
        .update(schema.interaction)
        .set({ acceptedCount: 1 })
        .where(
          and(
            eq(schema.interaction.userId, "user_1"),
            eq(schema.interaction.acceptedCount, 0),
            gte(schema.interaction.createdAt, new Date(since.getTime() - 86_400_000)),
          ),
        );
    }
    expect(created.length).toBeGreaterThan(0);
    // A delivered ask doesn't count.
    expect((await createAsk({ title: "Delivered?", prompt: "P" })).status).toBe(201);
  });

  it("drops a closed ask's bulky columns 30 days after it expired (M2)", async () => {
    const asks = await import("../lib/asks");
    const { inArray } = await import("drizzle-orm");
    const now = Date.now();
    const days = (n: number) => new Date(now - n * 86_400_000);
    const row = (id: string, values: Record<string, unknown>) => ({
      id,
      userId: "user_1",
      requesterTokenId: "tok_full",
      title: "Old",
      prompt: "P",
      kind: "choice",
      choices: ["A", "B"],
      actionDigest: "d",
      format: "ask",
      body: "x".repeat(1000),
      options: [{ label: "A" }, { label: "B" }],
      links: [{ title: "PR", url: "https://example.com/1" }],
      context: { repo: "hark" },
      createdAt: days(40),
      ...values,
    });
    await db.insert(schema.interaction).values([
      row("int_retain_old", {
        status: "answered",
        expiresAt: days(31),
        closedAt: days(38),
        answer: { type: "options", options: ["A"], recommended: false },
      }),
      row("int_retain_new", { status: "dismissed", expiresAt: days(29), closedAt: days(30) }),
      row("int_retain_open", { status: "pending", expiresAt: days(31) }),
      row("int_retain_classic", {
        status: "approved",
        kind: "approval",
        format: null,
        choices: ["approve", "deny"],
        expiresAt: days(31),
        options: null,
        links: null,
        context: null,
      }),
    ] as Array<typeof schema.interaction.$inferInsert>);
    expect(asks.sweepClosedAskDetails()).toBeGreaterThanOrEqual(1);
    const rows = await db
      .select()
      .from(schema.interaction)
      .where(
        inArray(schema.interaction.id, [
          "int_retain_old",
          "int_retain_new",
          "int_retain_open",
          "int_retain_classic",
        ]),
      );
    const byId = Object.fromEntries(rows.map((item) => [item.id, item]));
    expect(byId.int_retain_old).toMatchObject({
      body: null,
      options: null,
      links: null,
      context: null,
      title: "Old",
      choices: ["A", "B"],
    });
    expect(byId.int_retain_old?.answer).toEqual({
      type: "options",
      options: ["A"],
      recommended: false,
    });
    expect(byId.int_retain_new?.body).toBe("x".repeat(1000));
    expect(byId.int_retain_open?.body).toBe("x".repeat(1000));
    expect(byId.int_retain_classic?.body).toBe("x".repeat(1000));
  });
});

describe("asks: agent-agnostic sessions, project grouping and web session endpoints", () => {
  it("accepts generic sessionIds, omits openUrl/serverKey, and groups asks by explicit project or context.repo", async () => {
    // Explicit project overrides context.repo.
    const explicit = await newAsk({
      title: "Explicit project?",
      prompt: "P",
      kind: "yes_no",
      project: "Payments API",
      context: {
        sessionId: "claude:thread-9001",
        client: "claude-code",
        repo: "acme/billing-service",
        branch: "main",
      },
    });
    expect(explicit.projectId).toMatch(/^prj_/);
    expect(explicit.projectName).toBe("Payments API");

    // Case-insensitive match reuses the same project.
    const reused = await newAsk({
      title: "Same project?",
      prompt: "P",
      kind: "yes_no",
      project: "payments api",
      context: { sessionId: "cursor.run_42", client: "cursor" },
    });
    expect(reused.projectId).toBe(explicit.projectId);
    expect(reused.projectName).toBe("Payments API");

    // Omitting project auto-buckets from context.repo.
    const fromRepo = await newAsk({
      title: "From repo?",
      prompt: "P",
      kind: "yes_no",
      context: {
        sessionId: "550e8400-e29b-41d4-a716-446655440000",
        repo: "acme/ios-app",
        branch: "feat/deck",
      },
    });
    expect(fromRepo.projectId).toMatch(/^prj_/);
    expect(fromRepo.projectName).toBe("acme/ios-app");

    // Long context.repo (81..100 chars) is clipped cleanly to 80 chars.
    const longRepo = "r".repeat(95);
    const clipped = await newAsk({
      title: "Long repo?",
      prompt: "P",
      kind: "yes_no",
      context: { repo: longRepo },
    });
    expect(clipped.projectId).toMatch(/^prj_/);
    expect(clipped.projectName).toBe("r".repeat(80));

    // No project and no context.repo stays unfiled (null).
    const unfiled = await newAsk({
      title: "Unfiled ask?",
      prompt: "P",
      kind: "yes_no",
    });
    expect(unfiled.projectId).toBeNull();
    expect(unfiled.projectName).toBeNull();

    // GET /api/asks returns full AskDetailsDto without openUrl + per-project open counts.
    const allRes = await app.request("/api/asks");
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      asks: Array<{
        id: string;
        projectId: string | null;
        projectName: string | null;
        actionDigest: string;
        ask?: { context: Record<string, unknown> | null };
      }>;
      projects: Array<{ projectId: string | null; name: string; openCount: number }>;
    };
    const explicitRow = allBody.asks.find((item) => item.id === explicit.id);
    expect(explicitRow?.projectId).toBe(explicit.projectId);
    expect(explicitRow?.projectName).toBe("Payments API");
    expect(explicitRow?.ask?.context).toEqual({
      sessionId: "claude:thread-9001",
      sessionTitle: null,
      client: "claude-code",
      repo: "acme/billing-service",
      branch: "main",
      model: null,
      machine: null,
      directory: null,
    });
    expect(explicitRow?.ask?.context).not.toHaveProperty("openUrl");
    expect(explicitRow?.ask?.context).not.toHaveProperty("serverKey");
    expect(allBody.projects).toEqual(
      expect.arrayContaining([
        { projectId: explicit.projectId, name: "Payments API", openCount: 2 },
        { projectId: fromRepo.projectId, name: "acme/ios-app", openCount: 1 },
      ]),
    );

    // Filter by project id, project name (case-insensitive), and unfiled on GET /api/asks & GET /api/interactions.
    const byId = (await (await app.request(`/api/asks?project=${explicit.projectId}`)).json()) as {
      asks: Array<{ id: string }>;
      projects: Array<{ projectId: string | null; openCount: number }>;
    };
    expect(byId.asks.map((item) => item.id).sort()).toEqual([explicit.id, reused.id].sort());
    // projects summary stays global across all open asks so filter pills keep their counts.
    expect(byId.projects.some((p) => p.projectId === fromRepo.projectId)).toBe(true);

    const byName = (await (await app.request("/api/asks?project=ACME%2FIOS-APP")).json()) as {
      asks: Array<{ id: string }>;
    };
    expect(byName.asks.map((item) => item.id)).toEqual([fromRepo.id]);

    const onlyUnfiled = (await (await app.request("/api/interactions?project=unfiled")).json()) as {
      interactions: Array<{ id: string; projectId: string | null }>;
    };
    expect(onlyUnfiled.interactions.some((item) => item.id === unfiled.id)).toBe(true);
    expect(onlyUnfiled.interactions.every((item) => item.projectId === null)).toBe(true);

    // GET /api/asks/:id returns the single ask with project metadata.
    const single = await app.request(`/api/asks/${fromRepo.id}`);
    expect(single.status).toBe(200);
    expect(await single.json()).toMatchObject({
      ask: { id: fromRepo.id, projectId: fromRepo.projectId, projectName: "acme/ios-app" },
    });

    // POST /api/interactions/:id/respond works without deviceId (web dashboard session response).
    const webAnswer = await app.request(`/api/interactions/${explicit.id}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "yes",
        actionDigest: explicitRow?.actionDigest,
        note: "Answered from web",
      }),
    });
    expect(webAnswer.status).toBe(200);
    expect(await webAnswer.json()).toMatchObject({
      interaction: { id: explicit.id, status: "yes", respondingDeviceId: null },
    });

    // Closed ask shows up under GET /api/asks?status=closed with its project intact.
    const closedBody = (await (
      await app.request(`/api/asks?status=closed&project=${explicit.projectId}`)
    ).json()) as { asks: Array<{ id: string; status: string; projectName: string | null }> };
    expect(closedBody.asks.map((item) => item.id)).toContain(explicit.id);
    expect(closedBody.asks.find((item) => item.id === explicit.id)?.projectName).toBe(
      "Payments API",
    );
  });
});
