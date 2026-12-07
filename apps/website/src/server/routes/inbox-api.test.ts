import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type {
  AppDto,
  InboxNotificationDetailDto,
  InboxNotificationPageDto,
  InboxProjectsDto,
} from "@hark/contracts";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = ":memory:";
const ATTACHMENTS_DIR = mkdtempSync(join(tmpdir(), "hark-inbox-api-"));
process.env.ATTACHMENTS_DIR = ATTACHMENTS_DIR;
afterAll(() => rmSync(ATTACHMENTS_DIR, { recursive: true, force: true }));

const authState = vi.hoisted(() => ({ userId: "user_a" as string | null }));

vi.mock("../auth", () => ({
  auth: {
    handler: () => new Response("not used"),
    api: {
      getSession: async () =>
        authState.userId
          ? {
              user: {
                id: authState.userId,
                name: "Inbox User",
                email: `${authState.userId}@example.com`,
                image: null,
              },
            }
          : null,
    },
  },
}));

let app: typeof import("../app")["app"];
let db: typeof import("../db")["db"];
let schema: typeof import("../db/schema");

const BASE = Date.parse("2026-08-01T12:00:00.000Z");
const LARGE_BODY = `start ${"気配り🚀 ".repeat(900)}end`;

async function get(path: string) {
  return app.request(path);
}

async function post(path: string, body?: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

beforeAll(async () => {
  ({ app } = await import("../app"));
  ({ db } = await import("../db"));
  schema = await import("../db/schema");
  const { runMigrations } = await import("../db/migrate");
  runMigrations();

  const now = new Date(BASE);
  await db.insert(schema.user).values([
    {
      id: "user_a",
      name: "A",
      email: "a@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "user_b",
      name: "B",
      email: "b@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await db.insert(schema.service).values([
    {
      id: "svc_a",
      userId: "user_a",
      title: "Monitor",
      imageUrl: "https://example.com/monitor.png",
      tokenHash: "hash-a",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "svc_b",
      userId: "user_b",
      title: "Foreign",
      tokenHash: "hash-b",
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await db.insert(schema.apiToken).values([
    {
      id: "tok_a",
      userId: "user_a",
      name: "Release agent",
      tokenHash: "tok-hash-a",
      prefix: "hark_a",
      scopes: ["notifications:send"],
      createdAt: now,
    },
    {
      id: "tok_b",
      userId: "user_b",
      name: "Foreign agent",
      tokenHash: "tok-hash-b",
      prefix: "hark_b",
      scopes: ["notifications:send"],
      createdAt: now,
    },
  ]);
  await db.insert(schema.project).values([
    {
      id: "prj_app",
      userId: "user_a",
      name: "Acme App",
      normalizedName: "acme app",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "prj_empty",
      userId: "user_a",
      name: "Empty Project",
      normalizedName: "empty project",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "prj_foreign",
      userId: "user_b",
      name: "Foreign Project",
      normalizedName: "foreign project",
      createdAt: now,
      updatedAt: now,
    },
  ]);

  // user_a events: 6 in prj_app (3 unread), 2 unfiled (1 unread), all with
  // deliberately identical timestamps in one pair to exercise cursor ties.
  await db.insert(schema.event).values([
    ...Array.from({ length: 6 }, (_, index) => ({
      id: `evt_app_${index}`,
      serviceId: "svc_a",
      title: `App event ${index}`,
      body: index === 0 ? LARGE_BODY : `App body ${index}`,
      summary: index === 0 ? "Large deploy digest" : null,
      status: "accepted",
      deliveredCount: 1,
      projectId: "prj_app",
      readAt: index < 3 ? null : new Date(BASE - 50),
      // Ties: events 2 and 3 share one timestamp.
      createdAt: new Date(BASE - (index === 3 ? 2 : index) * 1_000),
    })),
    {
      id: "evt_unfiled_read",
      serviceId: "svc_a",
      title: "Unfiled read",
      body: "Historical body",
      status: "accepted",
      deliveredCount: 1,
      readAt: new Date(BASE - 10_000),
      createdAt: new Date(BASE - 10_000),
    },
    {
      id: "evt_unfiled_unread",
      serviceId: "svc_a",
      title: "Unfiled unread",
      body: "Fresh **unfiled** body",
      bodyFormat: "markdown",
      status: "accepted",
      deliveredCount: 1,
      createdAt: new Date(BASE - 500),
    },
    {
      id: "evt_foreign",
      serviceId: "svc_b",
      title: "Foreign event",
      body: "Must never be visible",
      status: "accepted",
      deliveredCount: 1,
      projectId: "prj_foreign",
      createdAt: new Date(BASE),
    },
  ]);
  await db.insert(schema.agentNotification).values([
    {
      id: "anot_app",
      userId: "user_a",
      requesterTokenId: "tok_a",
      title: "Build passed",
      body: "All integration tests passed",
      projectId: "prj_app",
      acceptedCount: 1,
      createdAt: new Date(BASE - 250),
    },
    {
      id: "anot_foreign",
      userId: "user_b",
      requesterTokenId: "tok_b",
      title: "Foreign notification",
      body: "Must never be visible",
      acceptedCount: 1,
      createdAt: new Date(BASE),
    },
  ]);
});

describe("GET /api/inbox/projects", () => {
  it("requires a session", async () => {
    authState.userId = null;
    try {
      expect((await get("/api/inbox/projects")).status).toBe(401);
    } finally {
      authState.userId = "user_a";
    }
  });

  it("summarizes projects sorted by latest notification with an Unfiled bucket", async () => {
    const response = await get("/api/inbox/projects");
    expect(response.status).toBe(200);
    const body = (await response.json()) as InboxProjectsDto;

    expect(body.projects.map((summary) => summary.projectId)).toEqual([
      "prj_app",
      null,
      "prj_empty",
    ]);
    const [appProject, unfiled, empty] = body.projects;
    expect(appProject).toMatchObject({
      name: "Acme App",
      totalCount: 7,
      unreadCount: 4,
    });
    expect(appProject?.latestPreview).toContain("Large deploy digest");
    expect(appProject?.latestImageUrl).toBe("https://example.com/monitor.png");
    expect(unfiled).toMatchObject({
      projectId: null,
      name: "Other",
      totalCount: 2,
      unreadCount: 1,
      latestTitle: "Unfiled unread",
    });
    expect(empty).toMatchObject({ projectId: "prj_empty", totalCount: 0, unreadCount: 0 });
    expect(body.totalUnread).toBe(5);
    // Foreign account content never leaks into the summary payload.
    expect(JSON.stringify(body)).not.toContain("Foreign");
  });
});

describe("GET /api/inbox/notifications", () => {
  it("validates limit, filters, and cursors", async () => {
    expect((await get("/api/inbox/notifications?limit=0")).status).toBe(400);
    expect((await get("/api/inbox/notifications?limit=51")).status).toBe(400);
    expect((await get("/api/inbox/notifications?limit=nope")).status).toBe(400);
    expect((await get("/api/inbox/notifications?unread=maybe")).status).toBe(400);
    expect((await get("/api/inbox/notifications?cursor=%00%01")).status).toBe(400);
    expect((await get("/api/inbox/notifications?cursor=bm90LWEtY3Vyc29y")).status).toBe(400);
  });

  it("pages with a stable keyset cursor across timestamp ties, without dupes or skips", async () => {
    const collected: string[] = [];
    let cursor: string | null = null;
    for (let round = 0; round < 10; round += 1) {
      const query = cursor
        ? `/api/inbox/notifications?limit=3&cursor=${encodeURIComponent(cursor)}`
        : "/api/inbox/notifications?limit=3";
      const response = await get(query);
      expect(response.status).toBe(200);
      const body = (await response.json()) as InboxNotificationPageDto;
      collected.push(...body.items.map((item) => item.id));
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(collected).toHaveLength(9);
    expect(new Set(collected).size).toBe(9);
    expect(collected).not.toContain("event:evt_foreign");
    expect(collected).not.toContain("notification:anot_foreign");

    // Stability: re-reading the first page returns the same slice.
    const again = (await (
      await get("/api/inbox/notifications?limit=3")
    ).json()) as InboxNotificationPageDto;
    expect(again.items.map((item) => item.id)).toEqual(collected.slice(0, 3));
  });

  it("filters by project, unfiled, and unread", async () => {
    const project = (await (
      await get("/api/inbox/notifications?project=prj_app&limit=50")
    ).json()) as InboxNotificationPageDto;
    expect(project.items).toHaveLength(7);
    expect(project.items.every((item) => item.projectId === "prj_app")).toBe(true);
    expect(project.items.every((item) => item.projectName === "Acme App")).toBe(true);

    const unfiled = (await (
      await get("/api/inbox/notifications?project=unfiled&limit=50")
    ).json()) as InboxNotificationPageDto;
    expect(unfiled.items.map((item) => item.id).sort()).toEqual([
      "event:evt_unfiled_read",
      "event:evt_unfiled_unread",
    ]);

    const unread = (await (
      await get("/api/inbox/notifications?project=prj_app&unread=1&limit=50")
    ).json()) as InboxNotificationPageDto;
    expect(unread.items).toHaveLength(4);
    expect(unread.items.every((item) => item.readAt === null)).toBe(true);
  });

  it("issues an opaque read-through snapshot token with every page", async () => {
    const page = (await (
      await get("/api/inbox/notifications?limit=3")
    ).json()) as InboxNotificationPageDto;
    expect(page.readThroughToken).toMatch(/^[A-Za-z0-9_-]+$/);
    // Internal shape: versioned per-table rowid high-water marks.
    const decoded = Buffer.from(page.readThroughToken, "base64url").toString("utf8");
    expect(decoded).toMatch(/^rt1:\d+:\d+$/);

    // Later pages behind a cursor still carry a token.
    const withCursor = (await (
      await get(
        `/api/inbox/notifications?limit=3&cursor=${encodeURIComponent(page.nextCursor ?? "")}`,
      )
    ).json()) as InboxNotificationPageDto;
    expect(withCursor.readThroughToken).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("returns bounded previews, never the full large body", async () => {
    const page = (await (
      await get("/api/inbox/notifications?project=prj_app&limit=50")
    ).json()) as InboxNotificationPageDto;
    const large = page.items.find((item) => item.id === "event:evt_app_0");
    expect(large?.preview).toBe("Large deploy digest");
    for (const item of page.items) {
      expect(Array.from(item.preview).length).toBeLessThanOrEqual(240);
    }
    expect(JSON.stringify(page)).not.toContain("気配り🚀");
  });
});

describe("GET /api/inbox/notifications/:id", () => {
  it("returns the full body and metadata for both origins", async () => {
    const eventDetail = (await (await get("/api/inbox/notifications/event:evt_app_0")).json()) as {
      notification: InboxNotificationDetailDto;
    };
    expect(eventDetail.notification).toMatchObject({
      id: "event:evt_app_0",
      origin: "event",
      projectId: "prj_app",
      projectName: "Acme App",
      sourceName: "Monitor",
      summary: "Large deploy digest",
      status: "accepted",
      bodyFormat: "text",
    });
    expect(eventDetail.notification.body).toBe(LARGE_BODY);

    const agentDetail = (await (
      await get("/api/inbox/notifications/notification:anot_app")
    ).json()) as { notification: InboxNotificationDetailDto };
    expect(agentDetail.notification).toMatchObject({
      id: "notification:anot_app",
      origin: "notification",
      sourceName: "Release agent",
      status: null,
      body: "All integration tests passed",
    });
  });

  it("returns bodyFormat markdown so the app can draw the body as Markdown", async () => {
    const detail = (await (
      await get("/api/inbox/notifications/event:evt_unfiled_unread")
    ).json()) as { notification: InboxNotificationDetailDto };
    expect(detail.notification).toMatchObject({
      bodyFormat: "markdown",
      body: "Fresh **unfiled** body",
    });

    const page = (await (
      await get("/api/inbox/notifications?project=unfiled&limit=50")
    ).json()) as InboxNotificationPageDto;
    const row = page.items.find((item) => item.id === "event:evt_unfiled_unread");
    expect(row?.bodyFormat).toBe("markdown");
  });

  it("404s on malformed, unknown, and cross-account IDs without leaking existence", async () => {
    for (const id of [
      "event:evt_foreign",
      "notification:anot_foreign",
      "event:missing",
      "bogus:evt_app_0",
      "event:",
      "evt_app_0",
      `event:${"x".repeat(200)}`,
    ]) {
      const response = await get(`/api/inbox/notifications/${encodeURIComponent(id)}`);
      expect(response.status, id).toBe(404);
      // The structured `code` is what lets the app distinguish this modern
      // "confirmed absent" 404 from an old server without the route.
      expect(await response.json()).toEqual({
        error: "Notification not found",
        code: "not_found",
      });
    }
  });
});

describe("read state mutations", () => {
  it("marks read idempotently, keeping the first read time", async () => {
    const first = await post("/api/inbox/notifications/event:evt_app_1/read");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { ok: boolean; readAt: string };
    expect(firstBody.ok).toBe(true);

    const second = await post("/api/inbox/notifications/event:evt_app_1/read");
    const secondBody = (await second.json()) as {
      ok: boolean;
      readAt: string;
      idempotent?: boolean;
    };
    expect(secondBody).toMatchObject({ ok: true, readAt: firstBody.readAt, idempotent: true });
  });

  it("marks unread with last-write-wins and account-global effect", async () => {
    const response = await post("/api/inbox/notifications/event:evt_app_1/unread");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, readAt: null });

    const detail = (await (await get("/api/inbox/notifications/event:evt_app_1")).json()) as {
      notification: InboxNotificationDetailDto;
    };
    expect(detail.notification.readAt).toBeNull();

    // Repeating unread is a no-op, and it works for agent notifications too.
    expect((await post("/api/inbox/notifications/event:evt_app_1/unread")).status).toBe(200);
    expect((await post("/api/inbox/notifications/notification:anot_app/read")).status).toBe(200);
    expect((await post("/api/inbox/notifications/notification:anot_app/unread")).status).toBe(200);
  });

  it("404s mutations for cross-account and malformed IDs", async () => {
    for (const id of ["event:evt_foreign", "notification:anot_foreign", "nope", "event:"]) {
      expect((await post(`/api/inbox/notifications/${encodeURIComponent(id)}/read`)).status).toBe(
        404,
      );
      expect((await post(`/api/inbox/notifications/${encodeURIComponent(id)}/unread`)).status).toBe(
        404,
      );
    }
    const foreignEvent = await db.query.event.findFirst({
      where: (table, { eq: whereEq }) => whereEq(table.id, "evt_foreign"),
    });
    expect(foreignEvent?.readAt).toBeNull();
  });

  it("rejects read-all requests without a valid read-through token", async () => {
    expect((await post("/api/inbox/notifications/read-all", {})).status).toBe(400);
    // The retired timestamp boundary is no longer a valid request shape.
    expect(
      (
        await post("/api/inbox/notifications/read-all", {
          before: new Date(BASE).toISOString(),
        })
      ).status,
    ).toBe(400);
    const forgeries = [
      "",
      "!!!not-base64url!!!",
      "x".repeat(300),
      Buffer.from("rt1:1:2:3", "utf8").toString("base64url"),
      Buffer.from("rt0:1:2", "utf8").toString("base64url"),
      Buffer.from("rt1:-1:2", "utf8").toString("base64url"),
      Buffer.from("rt1:1.5:2", "utf8").toString("base64url"),
      Buffer.from("rt1:abc:2", "utf8").toString("base64url"),
      Buffer.from("rt1:9999999999999999999:2", "utf8").toString("base64url"),
      Buffer.from("rt1:1", "utf8").toString("base64url"),
    ];
    for (const readThrough of forgeries) {
      const response = await post("/api/inbox/notifications/read-all", { readThrough });
      expect(response.status, JSON.stringify(readThrough)).toBe(400);
    }
  });

  it("read-all marks only rows covered by the snapshot, across both source tables", async () => {
    // The client's snapshot: the token issued with a project list response.
    const before = (await (
      await get("/api/inbox/notifications?project=prj_app&limit=1")
    ).json()) as InboxNotificationPageDto;

    // Concurrent arrivals in BOTH tables sharing the newest row's exact
    // millisecond — the case a createdAt boundary cannot distinguish.
    await db.insert(schema.event).values({
      id: "evt_concurrent",
      serviceId: "svc_a",
      title: "Arrived during tap",
      body: "Concurrent event arrival",
      status: "accepted",
      deliveredCount: 1,
      projectId: "prj_app",
      createdAt: new Date(BASE),
    });
    await db.insert(schema.agentNotification).values({
      id: "anot_concurrent",
      userId: "user_a",
      requesterTokenId: "tok_a",
      title: "Arrived during tap",
      body: "Concurrent agent arrival",
      projectId: "prj_app",
      acceptedCount: 1,
      createdAt: new Date(BASE),
    });

    const response = await post("/api/inbox/notifications/read-all", {
      readThrough: before.readThroughToken,
      project: "prj_app",
    });
    expect(response.status).toBe(200);
    // Exactly the unread rows the snapshot covered: evt_app_0, evt_app_1,
    // evt_app_2, and the agent notification anot_app.
    expect(await response.json()).toEqual({ ok: true, updated: 4 });

    // Only the same-millisecond concurrent arrivals stay unread, while
    // evt_app_0 — created in that same millisecond but covered by the
    // snapshot — is now read.
    const page = (await (
      await get("/api/inbox/notifications?project=prj_app&unread=1&limit=50")
    ).json()) as InboxNotificationPageDto;
    expect(page.items.map((item) => item.id).sort()).toEqual([
      "event:evt_concurrent",
      "notification:anot_concurrent",
    ]);

    // The unfiled unread notification was outside the project filter.
    const unfiled = (await (
      await get("/api/inbox/notifications?project=unfiled&unread=1&limit=50")
    ).json()) as InboxNotificationPageDto;
    expect(unfiled.items.map((item) => item.id)).toEqual(["event:evt_unfiled_unread"]);
  });

  it("never lets a token reach rows outside the caller's account", async () => {
    // A deliberately forged token with huge rowid bounds, submitted without
    // a project filter: scope still comes from the session, so it can only
    // mark the caller's own remaining rows.
    const forged = Buffer.from("rt1:999999999999999:999999999999999", "utf8").toString("base64url");
    const response = await post("/api/inbox/notifications/read-all", { readThrough: forged });
    expect(response.status).toBe(200);
    // evt_concurrent, anot_concurrent, and evt_unfiled_unread.
    expect(await response.json()).toEqual({ ok: true, updated: 3 });

    const foreignEvent = await db.query.event.findFirst({
      where: (table, { eq: whereEq }) => whereEq(table.id, "evt_foreign"),
    });
    expect(foreignEvent?.readAt).toBeNull();
    const foreignNotification = await db.query.agentNotification.findFirst({
      where: (table, { eq: whereEq }) => whereEq(table.id, "anot_foreign"),
    });
    expect(foreignNotification?.readAt).toBeNull();
  });
});

describe("legacy activity feed bounding", () => {
  it("bounds jumbo bodies with coalesce(summary, 2000-char preview)", async () => {
    const response = await get("/api/activity-feed?filter=notification");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: Array<{ id: string; detail: string | null }>;
    };
    const large = body.items.find((item) => item.id === "event:evt_app_0");
    expect(large?.detail).toBe("Large deploy digest");
    const short = body.items.find((item) => item.id === "event:evt_app_1");
    expect(short?.detail).toBe("App body 1");
    for (const item of body.items) {
      expect(item.detail === null || Array.from(item.detail).length <= 2_000).toBe(true);
    }
  });

  it("passes a summary-less jumbo body as a 2,000-character preview", async () => {
    await db.insert(schema.event).values({
      id: "evt_jumbo_nosummary",
      serviceId: "svc_a",
      title: "Jumbo",
      body: "x".repeat(7_999),
      status: "accepted",
      deliveredCount: 1,
      createdAt: new Date(BASE + 1_000),
    });
    const response = await get("/api/activity-feed?filter=notification");
    const body = (await response.json()) as {
      items: Array<{ id: string; detail: string | null }>;
    };
    const jumbo = body.items.find((item) => item.id === "event:evt_jumbo_nosummary");
    expect(jumbo?.detail).toBe("x".repeat(2_000));
  });
});

describe("POST /api/apps", () => {
  it("adds an app for the signed-in person", async () => {
    const url = "https://board.example.com/";
    const created = await post("/api/apps", { name: "Board", url });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { app: AppDto; created: boolean };
    expect(body.created).toBe(true);
    const row = await db.query.app.findFirst({
      where: (table, { eq: whereEq }) => whereEq(table.id, body.app.id),
    });
    expect(row).toMatchObject({ userId: "user_a", createdByTokenId: null });

    const again = await post("/api/apps", { name: "Board renamed", url });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { created: boolean }).created).toBe(false);

    const invalid = await post("/api/apps", { name: "No URL" });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "Invalid app" });

    // Apps are per person, so another account can add the same URL.
    authState.userId = "user_b";
    try {
      const other = await post("/api/apps", { name: "Board", url });
      expect(other.status).toBe(201);
      const otherBody = (await other.json()) as { app: AppDto; created: boolean };
      expect(otherBody.created).toBe(true);
      expect(otherBody.app.id).not.toBe(body.app.id);
      const otherRow = await db.query.app.findFirst({
        where: (table, { eq: whereEq }) => whereEq(table.id, otherBody.app.id),
      });
      expect(otherRow).toMatchObject({ userId: "user_b", createdByTokenId: null });
    } finally {
      authState.userId = "user_a";
    }
  });
});

describe("ask attachments and history", () => {
  const BYTES = Buffer.from("0123456789abcdefghij");
  const SHA = createHash("sha256").update(BYTES).digest("hex");

  async function seedAsk(
    id: string,
    upload: { id: string; kind: string; contentType: string; name: string; status?: string },
    userId = "user_a",
  ) {
    const { blobStore } = await import("../lib/blob-store");
    const blobKey = `asks/${userId}/${upload.id}`;
    await blobStore()?.put(blobKey, Readable.from([BYTES]), { size: BYTES.length, sha256: SHA });
    const now = new Date(BASE);
    await db.insert(schema.askUpload).values({
      id: upload.id,
      userId,
      tokenId: userId === "user_a" ? "tok_a" : "tok_b",
      name: upload.name,
      size: BYTES.length,
      sha256: SHA,
      contentType: upload.contentType,
      kind: upload.kind,
      blobKey,
      status: upload.status ?? "ready",
      createdAt: now,
    });
    await db.insert(schema.interaction).values({
      id,
      userId,
      requesterTokenId: userId === "user_a" ? "tok_a" : "tok_b",
      title: "Which one?",
      prompt: "Pick.",
      kind: "reply",
      choices: ["reply"],
      actionDigest: "d",
      format: "ask",
      priority: "soon",
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: now,
    });
    const attachmentId = `att_${upload.id.slice(4)}`;
    await db.insert(schema.askAttachment).values({
      id: attachmentId,
      interactionId: id,
      uploadId: upload.id,
      position: 0,
      name: upload.name,
    });
    return `/api/asks/${id}/attachments/${attachmentId}`;
  }

  it("serves an attachment to its owner with ranges, caching and a locked-down policy", async () => {
    const path = await seedAsk("int_blob_png", {
      id: "upl_blob_png",
      kind: "image",
      contentType: "image/png",
      name: 'shot "1"\r\n.png',
    });
    const full = await get(path);
    expect(full.status).toBe(200);
    expect(Buffer.from(await full.arrayBuffer()).toString()).toBe(BYTES.toString());
    expect(Object.fromEntries(full.headers)).toMatchObject({
      "content-type": "image/png",
      "content-length": String(BYTES.length),
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "private, max-age=86400",
      etag: `"${SHA}"`,
      "content-disposition": "inline; filename=\"shot 1.png\"; filename*=UTF-8''shot%201.png",
    });

    const ranged = await app.request(path, { headers: { range: "bytes=2-5" } });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe("2345");
    expect(ranged.headers.get("content-range")).toBe(`bytes 2-5/${BYTES.length}`);
    expect(ranged.headers.get("content-length")).toBe("4");
    const suffix = await app.request(path, { headers: { range: "bytes=-3" } });
    expect(await suffix.text()).toBe("hij");
    const unsatisfiable = await app.request(path, { headers: { range: "bytes=50-60" } });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get("content-range")).toBe(`bytes */${BYTES.length}`);
    expect((await app.request(path, { headers: { range: "bytes=0-1,4-5" } })).status).toBe(416);

    const cached = await app.request(path, { headers: { "if-none-match": `"${SHA}"` } });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");

    authState.userId = "user_b";
    try {
      const foreign = await get(path);
      expect(foreign.status).toBe(404);
      expect(await foreign.json()).toMatchObject({ code: "not_found" });
    } finally {
      authState.userId = "user_a";
    }
    authState.userId = null;
    try {
      expect((await get(path)).status).toBe(401);
    } finally {
      authState.userId = "user_a";
    }
  });

  it("answers 404 when S3 has no object for a listed attachment, whether it says 404 or 403", async () => {
    const path = await seedAsk("int_blob_s3", {
      id: "upl_blob_s3",
      kind: "image",
      contentType: "image/png",
      name: "s3.png",
    });
    const { NoSuchKey, S3ServiceException } = await import("@aws-sdk/client-s3");
    const { createS3BlobStore, setBlobStoreForTests } = await import("../lib/blob-store");
    const options = {
      bucket: "b",
      region: "us-east-1",
      accessKeyId: "id",
      secretAccessKey: "secret",
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      setBlobStoreForTests(
        createS3BlobStore(options, {
          send: (async () => {
            throw new NoSuchKey({ message: "missing", $metadata: { httpStatusCode: 404 } });
          }) as never,
        }),
      );
      const missing = await get(path);
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ code: "not_found" });

      // Without s3:ListBucket, S3 answers 403 for a missing key.
      setBlobStoreForTests(
        createS3BlobStore(options, {
          send: (async () => {
            throw new S3ServiceException({
              name: "AccessDenied",
              $fault: "client",
              $metadata: { httpStatusCode: 403 },
              message: "Access Denied",
            });
          }) as never,
        }),
      );
      const denied = await get(path);
      expect(denied.status).toBe(404);
      expect(await denied.json()).toMatchObject({ code: "not_found" });
      expect(
        errors.mock.calls.some((call) => /storage refused to read/.test(String(call[0]))),
      ).toBe(true);
    } finally {
      setBlobStoreForTests(undefined);
      errors.mockRestore();
    }
  });

  it("serves unknown types as downloads and says when an attachment expired", async () => {
    const file = await seedAsk("int_blob_file", {
      id: "upl_blob_file",
      kind: "file",
      contentType: "application/octet-stream",
      name: "page.html",
    });
    const download = await get(file);
    expect(download.headers.get("content-type")).toBe("application/octet-stream");
    expect(download.headers.get("content-disposition")).toMatch(/^attachment; /);
    expect(download.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    const gone = await seedAsk("int_blob_gone", {
      id: "upl_blob_gone",
      kind: "image",
      contentType: "image/png",
      name: "old.png",
      status: "deleted",
    });
    const expired = await get(gone);
    expect(expired.status).toBe(410);
    expect(await expired.json()).toMatchObject({ code: "attachment_expired" });
    const detail = (await (await get("/api/interactions/int_blob_gone")).json()) as {
      interaction: { ask: { attachments: Array<{ path: string | null }> } };
    };
    expect(detail.interaction.ask.attachments[0]?.path).toBeNull();
    expect((await get("/api/asks/int_blob_png/attachments/att_nope")).status).toBe(404);
  });

  it("meters downloads: per-account and server slots, freed after each download (security review H1)", async () => {
    const path = await seedAsk("int_blob_slots", {
      id: "upl_blob_slots",
      kind: "file",
      contentType: "application/octet-stream",
      name: "slots.bin",
    });
    const { acquireDownloadSlot, DOWNLOAD_LIMITS } = await import("../lib/asks");
    const mine = Array.from({ length: DOWNLOAD_LIMITS.concurrentPerAccount }, () =>
      acquireDownloadSlot("user_a", null),
    );
    const busy = await get(path);
    expect(busy.status).toBe(429);
    expect(busy.headers.get("retry-after")).toBe("5");
    expect(await busy.json()).toMatchObject({ code: "downloads_busy" });
    for (const slot of mine) if (slot.ok) slot.release();

    const server = Array.from({ length: DOWNLOAD_LIMITS.concurrentPerServer }, (_, i) =>
      acquireDownloadSlot(`user_dl_${i}`, null),
    );
    expect((await get(path)).status).toBe(503);
    for (const slot of server) if (slot.ok) slot.release();

    // Every finished download gives its slot back.
    for (let i = 0; i < DOWNLOAD_LIMITS.concurrentPerAccount + 2; i += 1) {
      const response = await get(path);
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    }
    const again = Array.from({ length: DOWNLOAD_LIMITS.concurrentPerAccount }, () =>
      acquireDownloadSlot("user_a", null),
    );
    expect(again.every((slot) => slot.ok)).toBe(true);
    for (const slot of again) if (slot.ok) slot.release();
  });

  it("keeps the download pool fair: a few accounts can't take every slot (security review N1)", async () => {
    const { acquireDownloadSlot, DOWNLOAD_LIMITS } = await import("../lib/asks");
    const { blobStore } = await import("../lib/blob-store");
    // 1 MiB, so a download stays open until it is read.
    const big = Buffer.alloc(1024 * 1024, 7);
    const sha = createHash("sha256").update(big).digest("hex");
    await blobStore()?.put("asks/user_a/upl_blob_fair", Readable.from([big]), {
      size: big.length,
      sha256: sha,
    });
    const now = new Date(BASE);
    await db.insert(schema.askUpload).values({
      id: "upl_blob_fair",
      userId: "user_a",
      tokenId: "tok_a",
      name: "fair.bin",
      size: big.length,
      sha256: sha,
      contentType: "application/octet-stream",
      kind: "file",
      blobKey: "asks/user_a/upl_blob_fair",
      status: "ready",
      createdAt: now,
    });
    await db.insert(schema.interaction).values({
      id: "int_blob_fair",
      userId: "user_a",
      requesterTokenId: "tok_a",
      title: "Ten files",
      prompt: "P",
      kind: "reply",
      choices: ["reply"],
      actionDigest: "d",
      format: "ask",
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: now,
    });
    await db.insert(schema.askAttachment).values({
      id: "att_blob_fair",
      interactionId: "int_blob_fair",
      uploadId: "upl_blob_fair",
      position: 0,
      name: "fair.bin",
    });
    const path = "/api/asks/int_blob_fair/attachments/att_blob_fair";
    const max = DOWNLOAD_LIMITS.concurrentPerServer;
    const perAccount = DOWNLOAD_LIMITS.concurrentPerAccount;
    const held: Array<() => void> = [];
    const evicted: string[] = [];
    const fake = (userId: string, id: string) => {
      const slot = acquireDownloadSlot(userId, null, () => evicted.push(id));
      expect(slot.ok).toBe(true);
      if (slot.ok) held.push(slot.release);
    };
    const releaseAll = () => {
      for (const release of held.splice(0)) release();
    };
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => {
      releaseAll();
      warnings.mockRestore();
    });

    // The reviewer's attack on the real pool: accounts at 12 each hold every slot.
    for (let n = 0; n < max; n += 1) {
      fake(
        `user_flood_${Math.floor(n / perAccount)}`,
        `flood_${Math.floor(n / perAccount)}-${n % perAccount}`,
      );
    }
    // An account at its own cap is told so, and ends no one else's download.
    expect(acquireDownloadSlot("user_flood_1", null)).toMatchObject({
      ok: false,
      scope: "account",
    });
    expect(evicted).toEqual([]);
    // A person opens an ask with ten attachments: all ten are served at once,
    // each ending the newest download of an account holding more.
    const mine: Response[] = [];
    for (let i = 0; i < 10; i += 1) {
      const response = await get(path);
      expect(response.status).toBe(200);
      mine.push(response);
    }
    expect(evicted).toEqual(Array.from({ length: 10 }, (_, i) => `flood_${i}-${perAccount - 1}`));
    expect(warnings.mock.calls.flat().join("\n")).toMatch(
      /\[limits\] Download slots: .*ended the newest/,
    );

    // Now user_a holds the most: a newcomer holding none cuts user_a's newest download.
    releaseAll();
    evicted.length = 0;
    for (let n = mine.length; n < max; n += 1) fake(`user_one_${n}`, `one_${n}`);
    fake("user_newcomer", "newcomer");
    expect(evicted).toEqual([]);
    const sizes = await Promise.all(
      mine.map((response) =>
        response.arrayBuffer().then(
          (body) => body.byteLength,
          () => -1,
        ),
      ),
    );
    expect(sizes.slice(0, 9)).toEqual(Array(9).fill(big.length));
    expect(sizes[9]).not.toBe(big.length);

    // Only an account holding as many as every other holder is refused.
    releaseAll();
    for (let n = 0; n < max; n += 1) fake(`user_one_${n}`, `one_${n}`);
    evicted.length = 0;
    expect(acquireDownloadSlot("user_one_0", null)).toMatchObject({ ok: false, scope: "server" });
    const last = await get(path);
    expect(last.status).toBe(200);
    expect(evicted).toEqual(["one_0"]);
    expect((await last.arrayBuffer()).byteLength).toBe(big.length);
  });

  it("answers HEAD from the row without reading storage (security review N6)", async () => {
    const path = await seedAsk("int_blob_head", {
      id: "upl_blob_head",
      kind: "file",
      contentType: "application/octet-stream",
      name: "head.bin",
    });
    const { blobStore } = await import("../lib/blob-store");
    const store = blobStore();
    if (!store) throw new Error("no store");
    const read = vi.spyOn(store, "get");
    try {
      const head = await app.request(path, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(BYTES.length));
      expect(head.headers.get("etag")).toBe(`"${SHA}"`);
      expect(head.headers.get("content-type")).toBe("application/octet-stream");
      const partial = await app.request(path, { method: "HEAD", headers: { range: "bytes=0-3" } });
      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-range")).toBe(`bytes 0-3/${BYTES.length}`);
      expect(partial.headers.get("content-length")).toBe("4");
      expect(read).not.toHaveBeenCalled();
      // GET still reads.
      expect(Buffer.from(await (await get(path)).arrayBuffer())).toEqual(BYTES);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  });

  it("stops an account's downloads at its daily egress budget, counting bytes sent", async () => {
    const path = await seedAsk("int_blob_egress", {
      id: "upl_blob_egress",
      kind: "file",
      contentType: "application/octet-stream",
      name: "egress.bin",
    });
    const { DOWNLOAD_LIMITS, recordEgress, resetEgressForTests } = await import("../lib/asks");
    resetEgressForTests();
    try {
      // Just under the budget: one more download is allowed, and its bytes count.
      recordEgress("user_a", DOWNLOAD_LIMITS.dailyEgressBytes - 5);
      const last = await get(path);
      expect(last.status).toBe(200);
      await last.arrayBuffer();
      const over = await get(path);
      expect(over.status).toBe(429);
      expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(86_000);
      expect(await over.json()).toMatchObject({ code: "quota_exceeded", limit: "egress" });
      // A 304 sends nothing and stays allowed.
      const cached = await app.request(path, { headers: { "if-none-match": `"${SHA}"` } });
      expect(cached.status).toBe(304);
    } finally {
      resetEgressForTests();
    }
  });

  it("cuts off a download the phone stops reading, and frees its slot", async () => {
    const { serve } = await import("@hono/node-server");
    const { request } = await import("node:http");
    const { DOWNLOAD_PACE, acquireDownloadSlot, DOWNLOAD_LIMITS } = await import("../lib/asks");
    const { blobStore } = await import("../lib/blob-store");
    const big = Buffer.alloc(8 * 1024 * 1024, 9);
    const sha = createHash("sha256").update(big).digest("hex");
    await blobStore()?.put("asks/user_a/upl_blob_pace", Readable.from([big]), {
      size: big.length,
      sha256: sha,
    });
    const now = new Date(BASE);
    await db.insert(schema.askUpload).values({
      id: "upl_blob_pace",
      userId: "user_a",
      tokenId: "tok_a",
      name: "big.bin",
      size: big.length,
      sha256: sha,
      contentType: "application/octet-stream",
      kind: "file",
      blobKey: "asks/user_a/upl_blob_pace",
      status: "ready",
      createdAt: now,
    });
    await db.insert(schema.interaction).values({
      id: "int_blob_pace",
      userId: "user_a",
      requesterTokenId: "tok_a",
      title: "Big",
      prompt: "P",
      kind: "reply",
      choices: ["reply"],
      actionDigest: "d",
      format: "ask",
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: now,
    });
    await db.insert(schema.askAttachment).values({
      id: "att_blob_pace",
      interactionId: "int_blob_pace",
      uploadId: "upl_blob_pace",
      position: 0,
      name: "big.bin",
    });
    const saved = { ...DOWNLOAD_PACE };
    Object.assign(DOWNLOAD_PACE, { idleMs: 200, checkEveryMs: 20 });
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let port = 0;
    const server = await new Promise<{ close: (done: () => void) => void }>((resolve) => {
      const started = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => {
        port = info.port;
        resolve(started);
      });
    });
    try {
      // The phone reads the first chunk, then stops; a paused socket never
      // notices the close, so the test watches the server free the slot.
      let received = 0;
      let complete = false;
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/asks/int_blob_pace/attachments/att_blob_pace",
          headers: { cookie: "x" },
        },
        (res) => {
          res.once("data", (chunk: Buffer) => {
            received += chunk.length;
            res.pause();
          });
          res.on("end", () => {
            complete = true;
          });
        },
      );
      req.on("error", () => undefined);
      req.end();
      await vi.waitFor(() => expect(received).toBeGreaterThan(0));
      const begun = Date.now();
      await vi.waitFor(
        () => {
          const held = Array.from({ length: DOWNLOAD_LIMITS.concurrentPerAccount }, () =>
            acquireDownloadSlot("user_a", null),
          );
          const free = held.every((slot) => slot.ok);
          for (const slot of held) if (slot.ok) slot.release();
          expect(free).toBe(true);
        },
        { timeout: 3_000, interval: 50 },
      );
      expect(Date.now() - begun).toBeLessThan(3_000);
      expect(complete).toBe(false);
      // The cut is logged for the pre-enable monitoring.
      expect(warnings.mock.calls.flat().join("\n")).toMatch(
        /\[limits\] Downloads: cut a reader that stopped or slowed \(idle\)/,
      );
      req.destroy();
    } finally {
      warnings.mockRestore();
      Object.assign(DOWNLOAD_PACE, saved);
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("words ask answers in History and links them to the ask", async () => {
    const now = new Date(BASE + 3_600_000);
    const row = (id: string, values: Record<string, unknown>) => ({
      id,
      userId: "user_a",
      requesterTokenId: "tok_a",
      title: `History ${id}`,
      prompt: "P",
      kind: "choice",
      choices: ["A"],
      actionDigest: "d",
      format: "ask",
      priority: "soon",
      expiresAt: now,
      createdAt: now,
      respondedAt: now,
      ...values,
    });
    const long = Array.from({ length: 8 }, (_, index) => `Option number ${index} with words`);
    await db.insert(schema.interaction).values([
      row("int_hist_one", {
        status: "answered",
        answer: { type: "options", options: ["Wait"], recommended: true },
      }),
      row("int_hist_many", {
        status: "answered",
        answer: { type: "options", options: long, recommended: false },
      }),
      row("int_hist_yes", { status: "yes", kind: "yes_no", primaryLabel: "Merge Now" }),
      row("int_hist_no", { status: "no", kind: "yes_no", secondaryLabel: null }),
      row("int_hist_more", { status: "more_context", answer: { type: "more_context" } }),
      row("int_hist_dismissed", { status: "dismissed", answer: { type: "dismissed" } }),
      row("int_hist_replied", {
        status: "replied",
        kind: "reply",
        answer: { type: "text", text: "x" },
      }),
      row("int_hist_classic", { status: "approved", kind: "approval", format: null }),
    ]);
    const items: Array<{ id: string; result: string | null; askId?: string | null }> = [];
    for (let page = 0; page < 5; page += 1) {
      const response = (await (
        await get(`/api/activity-feed?filter=response&page=${page}`)
      ).json()) as {
        items: typeof items;
      };
      items.push(...response.items);
      if (response.items.length < 20) break;
    }
    const result = (id: string) => items.find((item) => item.id === `response:${id}`);
    expect(result("int_hist_one")).toMatchObject({ result: "Wait", askId: "int_hist_one" });
    const many = result("int_hist_many")?.result ?? "";
    expect(many.endsWith("…")).toBe(true);
    expect(many.length).toBe(81);
    expect(result("int_hist_yes")?.result).toBe("Merge Now");
    expect(result("int_hist_no")?.result).toBe("No");
    expect(result("int_hist_more")?.result).toBe("Asked for More Context");
    expect(result("int_hist_dismissed")?.result).toBe("Dismissed");
    expect(result("int_hist_replied")?.result).toBe("Replied");
    expect(result("int_hist_classic")).toMatchObject({ result: "Approved" });
    expect(result("int_hist_classic")).not.toHaveProperty("askId");
  });
});
