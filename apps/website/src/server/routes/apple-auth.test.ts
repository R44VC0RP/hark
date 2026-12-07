import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";
process.env.APPLE_SIGN_IN_BUNDLE_ID = "ceo.ryan.hark";

const appleMocks = vi.hoisted(() => ({
  subject: "apple-subject",
  exchange: vi.fn(async () => ({ refreshToken: "native-refresh", identityToken: "response-id" })),
}));

vi.mock("../auth", () => ({
  auth: {
    api: {
      getSession: async () => ({
        user: { id: "apple_user", name: "Apple User", email: "relay@example.com", image: null },
      }),
    },
  },
}));

vi.mock("../lib/apple", () => {
  class AppleOAuthError extends Error {
    constructor(
      message: string,
      readonly code?: string,
    ) {
      super(message);
    }
  }
  return {
    AppleOAuthError,
    appleAuthConfig: () => ({}),
    verifyAppleIdentityToken: async () => appleMocks.subject,
    exchangeAppleAuthorizationCode: appleMocks.exchange,
  };
});

let route: typeof import("./apple-auth")["appleAuthRoute"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");

beforeAll(async () => {
  ({ appleAuthRoute: route } = await import("./apple-auth"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();
  const now = new Date();
  await db.insert(schema.user).values({
    id: "apple_user",
    name: "Apple User",
    email: "relay@example.com",
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.account).values({
    id: "apple_account",
    accountId: "apple-subject",
    providerId: "apple",
    userId: "apple_user",
    createdAt: now,
    updatedAt: now,
  });
});

beforeEach(async () => {
  appleMocks.subject = "apple-subject";
  appleMocks.exchange.mockClear();
  await db.delete(schema.appleNativeGrant);
});

async function exchange(code: string) {
  return route.request("/native-token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ authorizationCode: code, identityToken: "identity-token" }),
  });
}

describe("POST /native-token", () => {
  it("stores an account-bound native refresh token encrypted", async () => {
    const response = await exchange("single-use-code");
    expect(response.status).toBe(200);
    expect(appleMocks.exchange).toHaveBeenCalledWith(
      "single-use-code",
      "ceo.ryan.hark",
      "apple-subject",
      {},
    );

    const [stored] = await db
      .select()
      .from(schema.appleNativeGrant)
      .where(eq(schema.appleNativeGrant.userId, "apple_user"));
    expect(stored?.refreshTokenCiphertext).not.toContain("native-refresh");
    const { decryptAppleRefreshToken } = await import("../lib/token");
    expect(decryptAppleRefreshToken(stored?.refreshTokenCiphertext ?? "")).toBe("native-refresh");
  });

  it("rejects replay before contacting Apple", async () => {
    expect((await exchange("replayed-code")).status).toBe(200);
    appleMocks.exchange.mockClear();
    const replay = await exchange("replayed-code");
    expect(replay.status).toBe(409);
    expect(appleMocks.exchange).not.toHaveBeenCalled();
  });

  it("rejects a valid Apple identity not linked to the authenticated user", async () => {
    appleMocks.subject = "different-subject";
    const response = await exchange("other-code");
    expect(response.status).toBe(403);
    expect(appleMocks.exchange).not.toHaveBeenCalled();
  });

  it("validates explicit bundleId and falls back to the identity token aud for legacy builds", async () => {
    const { env } = await import("../env");
    const prevPrimary = env.APPLE_SIGN_IN_BUNDLE_ID;
    const prevLegacy = env.LEGACY_APPLE_SIGN_IN_BUNDLE_IDS;
    env.APPLE_SIGN_IN_BUNDLE_ID = "page.sidetone.app";
    env.LEGACY_APPLE_SIGN_IN_BUNDLE_IDS = "ceo.ryan.hark";
    try {
      const bad = await route.request("/native-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authorizationCode: "bad-bundle-code",
          identityToken: "identity-token",
          bundleId: "com.evil.app",
        }),
      });
      expect(bad.status).toBe(400);
      expect(appleMocks.exchange).not.toHaveBeenCalled();

      const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url");
      const payload = Buffer.from(
        JSON.stringify({ aud: "ceo.ryan.hark", sub: "apple-subject" }),
      ).toString("base64url");
      const legacyJwt = `${header}.${payload}.sig`;
      const legacyRes = await route.request("/native-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authorizationCode: "legacy-code", identityToken: legacyJwt }),
      });
      expect(legacyRes.status).toBe(200);
      expect(appleMocks.exchange).toHaveBeenLastCalledWith(
        "legacy-code",
        "ceo.ryan.hark",
        "apple-subject",
        {},
      );

      const primaryRes = await route.request("/native-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authorizationCode: "primary-code",
          identityToken: "identity-token",
          bundleId: "page.sidetone.app",
        }),
      });
      expect(primaryRes.status).toBe(200);
      expect(appleMocks.exchange).toHaveBeenLastCalledWith(
        "primary-code",
        "page.sidetone.app",
        "apple-subject",
        {},
      );
    } finally {
      env.APPLE_SIGN_IN_BUNDLE_ID = prevPrimary;
      env.LEGACY_APPLE_SIGN_IN_BUNDLE_IDS = prevLegacy;
    }
  });
});
