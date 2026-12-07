import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () => ({
        user: {
          id: "welcome_user",
          name: "Welcome User",
          email: "welcome@example.com",
          image: null,
        },
      }),
    },
  },
}));

vi.mock("expo-server-sdk", () => {
  class Expo {
    // biome-ignore lint/complexity/noUselessConstructor: mock parity with the SDK
    constructor(_options?: unknown) {}
    chunkPushNotifications(messages: Array<Record<string, unknown>>) {
      return [messages];
    }
    async sendPushNotificationsAsync(chunk: Array<Record<string, unknown>>) {
      sent.push(...chunk);
      return chunk.map(() => ({ status: "ok", id: "ticket" }));
    }
  }
  return { Expo, default: Expo };
});

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();
  const now = new Date();
  await db.insert(schema.user).values({
    id: "welcome_user",
    name: "Welcome User",
    email: "welcome@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.user).values({
    id: "other_user",
    name: "Other User",
    email: "other@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
});

beforeEach(async () => {
  vi.useFakeTimers();
  sent.length = 0;
  await db.delete(schema.device);
  await db
    .update(schema.user)
    .set({ welcomeNotificationSentAt: null })
    .where(eq(schema.user.id, "welcome_user"));
});

afterEach(() => {
  vi.useRealTimers();
});

async function register(expoPushToken: string, apnsToken?: string) {
  return app.request("/api/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      expoPushToken,
      platform: "ios",
      deviceName: "iPhone",
      ...(apnsToken ? { apnsToken } : {}),
    }),
  });
}

describe("POST /api/devices onboarding", () => {
  it("sends the welcome once for the account's first registered phone", async () => {
    const firstRequest = register("ExponentPushToken[welcome-a]");
    await vi.advanceTimersByTimeAsync(4_000);
    const first = await firstRequest;
    expect(first.status).toBe(201);
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({
      to: "ExponentPushToken[welcome-a]",
      title: "Ryan",
      body: "hey! my name is ryan and I made sidetone!",
      data: {
        sourceName: "Ryan",
        url: "https://x.com/ryanvogel",
      },
    });
    expect(sent[1]).toMatchObject({
      body: "easily send notifications via a webhook",
      data: { url: "https://sidetone.page" },
    });
    expect(sent[2]).toMatchObject({
      body: "get started here (click me)",
      data: { url: "https://sidetone.page" },
    });

    const refresh = await register("ExponentPushToken[welcome-a]");
    const secondPhone = await register("ExponentPushToken[welcome-b]");
    expect(refresh.status).toBe(201);
    expect(secondPhone.status).toBe(201);
    expect(sent).toHaveLength(3);

    const [account] = await db.select().from(schema.user);
    expect(account?.welcomeNotificationSentAt).toBeInstanceOf(Date);
  });
});

describe("POST /api/devices owner change", () => {
  const longAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);

  beforeEach(async () => {
    // Skip the welcome pushes; these tests are about ownership only.
    await db
      .update(schema.user)
      .set({ welcomeNotificationSentAt: new Date() })
      .where(eq(schema.user.id, "welcome_user"));
  });

  async function seedOtherAccountDevice(values: { apnsToken: string | null; active: boolean }) {
    await db.insert(schema.device).values({
      id: "dev_other",
      userId: "other_user",
      expoPushToken: "ExponentPushToken[shared]",
      apnsToken: values.apnsToken,
      active: values.active,
      createdAt: longAgo,
      lastSeenAt: longAgo,
    });
  }

  async function owner() {
    const [row] = await db
      .select({ userId: schema.device.userId })
      .from(schema.device)
      .where(eq(schema.device.expoPushToken, "ExponentPushToken[shared]"));
    return row?.userId;
  }

  it("moves the device when the same phone signs into another account", async () => {
    await seedOtherAccountDevice({ apnsToken: "apns-shared", active: true });
    const response = await register("ExponentPushToken[shared]", "apns-shared");
    expect(response.status).toBe(201);
    expect(await owner()).toBe("welcome_user");
  });

  it("rejects a stale token claimed without the phone's APNs token", async () => {
    await seedOtherAccountDevice({ apnsToken: "apns-shared", active: false });
    for (const apnsToken of [undefined, "apns-guess"]) {
      const response = await register("ExponentPushToken[shared]", apnsToken);
      expect(response.status).toBe(409);
      const body = await response.text();
      expect(body).not.toContain("other_user");
      expect(body).not.toContain("other@example.com");
    }
    expect(await owner()).toBe("other_user");
  });

  it("rejects an idle token without an APNs token until Expo reports it unregistered", async () => {
    await seedOtherAccountDevice({ apnsToken: null, active: true });
    expect((await register("ExponentPushToken[shared]")).status).toBe(409);
    expect(await owner()).toBe("other_user");

    await db.update(schema.device).set({ active: false }).where(eq(schema.device.id, "dev_other"));
    expect((await register("ExponentPushToken[shared]")).status).toBe(201);
    expect(await owner()).toBe("welcome_user");
  });
});

describe("POST /api/devices/live-activity/update-token", () => {
  it("ignores settled deliveries so a late token update cannot revive them or hit the unique constraint", async () => {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);
    await db.insert(schema.device).values({
      id: "dev_la_1",
      userId: "welcome_user",
      expoPushToken: "ExponentPushToken[la-1]",
      active: true,
      createdAt: now,
      lastSeenAt: now,
    });
    await db.insert(schema.service).values({
      id: "svc_la_1",
      userId: "welcome_user",
      title: "CI",
      tokenHash: "hash_svc_la_1",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.liveActivity).values([
      {
        id: "act_old",
        userId: "welcome_user",
        requesterServiceId: "svc_la_1",
        schemaVersion: 1,
        props: {},
        status: "partial",
        sequence: 1,
        apnsTimestamp: Math.floor(now.getTime() / 1000),
        expiresAt,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "act_new",
        userId: "welcome_user",
        requesterServiceId: "svc_la_1",
        schemaVersion: 1,
        props: {},
        status: "starting",
        sequence: 1,
        apnsTimestamp: Math.floor(now.getTime() / 1000),
        expiresAt,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.insert(schema.liveActivityDelivery).values([
      {
        id: "lad_old",
        activityId: "act_old",
        deviceId: "dev_la_1",
        purpose: "task",
        status: "ended",
        nativeActivityId: "native-old",
        environment: "production",
        schemaVersion: 1,
        createdAt: now,
        updatedAt: now,
        endedAt: now,
      },
      {
        id: "lad_new",
        activityId: "act_new",
        deviceId: "dev_la_1",
        purpose: "task",
        status: "pending",
        environment: "production",
        schemaVersion: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const stale = await app.request("/api/devices/live-activity/update-token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev_la_1",
        activityId: "act_old",
        nativeActivityId: "native-old",
        updateToken: "a".repeat(64),
        environment: "production",
        schemaVersion: 1,
      }),
    });
    expect(stale.status).toBe(404);

    const fresh = await app.request("/api/devices/live-activity/update-token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: "dev_la_1",
        nativeActivityId: "native-new",
        updateToken: "b".repeat(64),
        environment: "production",
        schemaVersion: 1,
      }),
    });
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toEqual({ activityId: "act_new", deviceId: "dev_la_1" });

    const [oldRow] = await db
      .select({ status: schema.liveActivityDelivery.status })
      .from(schema.liveActivityDelivery)
      .where(eq(schema.liveActivityDelivery.id, "lad_old"));
    const [newRow] = await db
      .select({ status: schema.liveActivityDelivery.status })
      .from(schema.liveActivityDelivery)
      .where(eq(schema.liveActivityDelivery.id, "lad_new"));
    expect(oldRow?.status).toBe("ended");
    expect(newRow?.status).toBe("active");
  });
});

describe("dual-bundle device registration and AASA", () => {
  it("validates bundleId against primary + legacy allowlist and preserves existing bundleId when omitted", async () => {
    const { env } = await import("../env");
    const prevPrimary = env.APNS_BUNDLE_ID;
    const prevLegacy = env.LEGACY_APNS_BUNDLE_IDS;
    const prevTeam = env.APPLE_TEAM_ID;
    env.APNS_BUNDLE_ID = "page.sidetone.app";
    env.LEGACY_APNS_BUNDLE_IDS = "ceo.ryan.hark, page.sidetone.app, ceo.ryan.hark";
    env.APPLE_TEAM_ID = "9G68SMNHEU";
    try {
      await db
        .update(schema.user)
        .set({ welcomeNotificationSentAt: new Date() })
        .where(eq(schema.user.id, "welcome_user"));

      const spoofed = await app.request("/api/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expoPushToken: "ExponentPushToken[spoofed]",
          platform: "ios",
          bundleId: "com.evil.app",
        }),
      });
      expect(spoofed.status).toBe(400);

      const legacy = await app.request("/api/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expoPushToken: "ExponentPushToken[legacy-dev]",
          platform: "ios",
        }),
      });
      expect(legacy.status).toBe(201);
      const [legacyRow] = await db
        .select({ bundleId: schema.device.bundleId })
        .from(schema.device)
        .where(eq(schema.device.expoPushToken, "ExponentPushToken[legacy-dev]"));
      expect(legacyRow?.bundleId).toBe("ceo.ryan.hark");

      const modern = await app.request("/api/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expoPushToken: "ExponentPushToken[sidetone-dev]",
          platform: "ios",
          bundleId: "page.sidetone.app",
        }),
      });
      expect(modern.status).toBe(201);
      // Re-registering without bundleId leaves stored bundleId untouched.
      const refresh = await app.request("/api/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expoPushToken: "ExponentPushToken[sidetone-dev]",
          platform: "ios",
        }),
      });
      expect(refresh.status).toBe(201);
      const [modernRow] = await db
        .select({ bundleId: schema.device.bundleId })
        .from(schema.device)
        .where(eq(schema.device.expoPushToken, "ExponentPushToken[sidetone-dev]"));
      expect(modernRow?.bundleId).toBe("page.sidetone.app");

      const aasa = await app.request("/.well-known/apple-app-site-association");
      expect(aasa.status).toBe(200);
      expect(await aasa.json()).toEqual({
        applinks: {
          details: [
            {
              appIDs: ["9G68SMNHEU.page.sidetone.app", "9G68SMNHEU.ceo.ryan.hark"],
              components: [{ "/": "/join/*" }],
            },
          ],
        },
      });
    } finally {
      env.APNS_BUNDLE_ID = prevPrimary;
      env.LEGACY_APNS_BUNDLE_IDS = prevLegacy;
      env.APPLE_TEAM_ID = prevTeam;
    }
  });
});
