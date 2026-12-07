import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { and, isNotNull, lt, or, sql } from "drizzle-orm";
import type { Context, Next } from "hono";
import {
  absoluteUrl,
  JOIN_SEO,
  OAUTH_CONSENT_SEO,
  PAGE_SEO,
  type PageSeo,
  UNSUBSCRIBE_SEO,
} from "../shared/seo";
import { app, setNotFoundPage } from "./app";
import { db, sqlite } from "./db";
import { runMigrations } from "./db/migrate";
import { analyticsEvent, session, teamInvite, verification } from "./db/schema";
import { assertRuntimeEnv, env } from "./env";
import { startAlarmWorker, sweepExpiredAlarms } from "./lib/alarms";
import { pruneAnalytics } from "./lib/analytics";
import {
  ASK_EXPIRY_SWEEP_MS,
  ASK_UPLOAD_SWEEP_MS,
  closeAskStreams,
  sweepAskUploads,
  sweepClosedAskDetails,
  sweepExpiredInteractions,
  UPLOAD_PACE,
} from "./lib/asks";
import { startInteractionCallbackWorker } from "./lib/interaction-callbacks";
import { startOncallEscalationWorker } from "./lib/oncall";

const CLOSED_INVITE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** Hark's App Store listing, for the Smart App Banner on invite pages. */
const IOS_APP_STORE_ID = "6794121509";

/**
 * Daily hygiene: expired auth rows Better Auth never removes, invites (and their
 * e-mail addresses) a month after they closed, and analytics links to deleted users.
 */
function sweepExpiredRows(): void {
  try {
    const now = new Date();
    const closedBefore = new Date(now.getTime() - CLOSED_INVITE_RETENTION_MS);
    db.delete(verification).where(lt(verification.expiresAt, now)).run();
    db.delete(session).where(lt(session.expiresAt, now)).run();
    db.delete(teamInvite)
      .where(
        or(
          lt(teamInvite.acceptedAt, closedBefore),
          lt(teamInvite.revokedAt, closedBefore),
          lt(teamInvite.expiresAt, closedBefore),
        ),
      )
      .run();
    db.update(analyticsEvent)
      .set({ userId: null })
      .where(
        and(
          isNotNull(analyticsEvent.userId),
          sql`not exists (select 1 from "user" where "user"."id" = ${analyticsEvent.userId})`,
        ),
      )
      .run();
    // `user_id` is part of the per-day unique key, so the row keeps counting
    // toward that day's actives under an unlinkable id.
    sqlite
      .prepare(
        `update analytics_user_day set user_id = 'deleted_' || lower(hex(randomblob(12)))
         where substr(user_id, 1, 8) <> 'deleted_'
           and not exists (select 1 from "user" where "user"."id" = analytics_user_day.user_id)`,
      )
      .run();
    sweepExpiredAlarms(now.getTime());
  } catch (error) {
    console.error("Failed to sweep expired rows", error);
  }
}

assertRuntimeEnv();
runMigrations();
// Bounds the analytics log at startup; long-running processes prune opportunistically.
pruneAnalytics();
sweepExpiredRows();
setInterval(sweepExpiredRows, 24 * 60 * 60 * 1000).unref();
startInteractionCallbackWorker();
startOncallEscalationWorker();
startAlarmWorker();

/** Expires token-created prompts proactively, so ask.closed fires when they expire. */
function sweepAsks(): void {
  try {
    sweepExpiredInteractions();
  } catch (error) {
    console.error("Failed to expire prompts", error);
  }
}
/** Retention for ask attachments: unfinished, unattached and long-closed uploads. */
function sweepUploads(): void {
  sweepAskUploads().catch((error: unknown) => {
    console.error("Failed to sweep ask uploads", error);
  });
  try {
    sweepClosedAskDetails();
  } catch (error) {
    console.error("Failed to sweep closed asks", error);
  }
}
sweepAsks();
sweepUploads();
setInterval(sweepAsks, ASK_EXPIRY_SWEEP_MS).unref();
setInterval(sweepUploads, ASK_UPLOAD_SWEEP_MS).unref();

// In production the same process serves prerendered public pages and explicit
// noindex shells for private application routes. Unknown paths remain real 404s
// instead of becoming indexable soft-404 copies of the home page.
function withCacheControl(response: Response, value: string): Response {
  try {
    response.headers.set("Cache-Control", value);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.set("Cache-Control", value);
    return copy;
  }
}

function replaceDashboardShellSeo(html: string, seo: PageSeo): string {
  return html.replace(/<!-- seo:start -->[\s\S]*?<!-- seo:end -->/, (block) =>
    block
      .replaceAll(PAGE_SEO.dashboard.title, seo.title)
      .replaceAll(PAGE_SEO.dashboard.description, seo.description)
      .replaceAll(absoluteUrl(PAGE_SEO.dashboard.path), absoluteUrl(seo.path)),
  );
}

const clientDir = resolve(process.cwd(), "dist/client");
if (existsSync(clientDir)) {
  // Normalize case variants and trailing slashes on known SPA routes so they
  // redirect instead of falling through to prerendered 404.html (and preserve
  // case-sensitive invite codes / dashboard params and query strings).
  const canonicalExactRoutes = new Set([
    "/docs",
    "/a/launched",
    "/privacy",
    "/terms",
    "/dashboard",
    "/join",
    "/oauth/consent",
    "/unsubscribe",
    "/cli/authorize",
  ]);
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    const rawPath = c.req.path;
    if (rawPath === "/" || rawPath.startsWith("//")) return next();
    const stripped = rawPath.replace(/\/+$/, "");
    if (!stripped) return next();
    const lower = stripped.toLowerCase();
    const { search } = new URL(c.req.url);
    if (canonicalExactRoutes.has(lower)) {
      if (rawPath !== lower) return c.redirect(`${lower}${search}`, 301);
      return next();
    }
    if (lower === "/pricing") return c.redirect("/", 301);
    if (lower.startsWith("/dashboard/") && !rawPath.startsWith("/dashboard/")) {
      return c.redirect(`/dashboard${rawPath.slice("/dashboard".length)}${search}`, 301);
    }
    const joinMatch = /^\/join\/([^/]+)\/*$/i.exec(rawPath);
    if (joinMatch?.[1]) {
      const canonicalJoin = `/join/${joinMatch[1]}`;
      if (rawPath !== canonicalJoin) return c.redirect(`${canonicalJoin}${search}`, 301);
    }
    return next();
  });

  // @hono/node-server builds the Response before calling serveStatic's onFound,
  // so Cache-Control must be written onto the returned 2xx Response instead.
  // HTML shells revalidate so deploys pick up new asset hashes; Vite's
  // content-hashed /assets/* never change and are cached immutably.
  const shell = (path: string) => {
    const handler = serveStatic({ path });
    return async (c: Context, next: Next) => {
      const res = await handler(c, next);
      if (res instanceof Response && res.status >= 200 && res.status < 300) {
        return withCacheControl(res, "no-cache");
      }
      return res;
    };
  };
  const documentRoutes = ["/", "/docs", "/a/launched", "/privacy", "/terms", "/dashboard"];
  for (const path of documentRoutes) {
    const file = path === "/" ? "index.html" : `${path.slice(1)}/index.html`;
    if (existsSync(resolve(clientDir, file))) {
      app.get(path, shell(`./dist/client/${file}`));
    }
  }
  // Client-routed private pages reuse the noindex dashboard shell with route-accurate metadata.
  if (existsSync(resolve(clientDir, "dashboard/index.html"))) {
    const dashboardShell = readFileSync(resolve(clientDir, "dashboard/index.html"), "utf8");
    const inviteShell = replaceDashboardShellSeo(dashboardShell, JOIN_SEO);
    const oauthConsentShell = replaceDashboardShellSeo(dashboardShell, OAUTH_CONSENT_SEO);
    const unsubscribeShell = replaceDashboardShellSeo(dashboardShell, UNSUBSCRIBE_SEO);

    // Every dashboard screen is client-routed, so the shell answers them all.
    app.get("/dashboard/*", shell("./dist/client/dashboard/index.html"));
    // `/join` without a code shows the invite page's invalid-link state.
    app.get("/join", (c) => {
      c.header("Cache-Control", "no-cache");
      return c.html(inviteShell);
    });
    app.get("/oauth/consent", (c) => {
      c.header("Cache-Control", "no-cache");
      return c.html(oauthConsentShell);
    });
    app.get("/unsubscribe", (c) => {
      c.header("Cache-Control", "no-cache");
      return c.html(unsubscribeShell);
    });
    // An invite page also tells Safari on iPhone and iPad that Hark can open
    // it: the Smart App Banner hands the invite link to the app.
    app.get("/join/:code", (c) => {
      const code = c.req.param("code");
      c.header("Cache-Control", "no-cache");
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) return c.html(inviteShell);
      const invite = `${new URL(env.APP_URL).origin}/join/${code}`;
      const banner = `<meta name="apple-itunes-app" content="app-id=${IOS_APP_STORE_ID}, app-argument=${invite}">`;
      return c.html(inviteShell.replace("</head>", `${banner}</head>`));
    });
  }
  if (existsSync(resolve(clientDir, "cli/authorize/index.html"))) {
    app.get("/cli/authorize", shell("./dist/client/cli/authorize/index.html"));
  }
  // Unknown pages get the styled, noindex "page not found" document with a 404
  // status. It lives outside dist/client so it is never served with a 200.
  const notFoundPath = resolve(clientDir, "../404.html");
  if (existsSync(notFoundPath)) setNotFoundPage(readFileSync(notFoundPath, "utf8"));
  const serveClientAssets = serveStatic({ root: "./dist/client" });
  app.use("*", async (c, next) => {
    const res = await serveClientAssets(c, next);
    if (
      !(res instanceof Response) ||
      res.status < 200 ||
      res.status >= 300 ||
      res.headers.has("Cache-Control")
    ) {
      return res;
    }
    const contentType = res.headers.get("Content-Type") ?? "";
    if (c.req.path.startsWith("/assets/")) {
      return withCacheControl(res, "public, max-age=31536000, immutable");
    }
    if (c.req.path.startsWith("/fonts/")) {
      return withCacheControl(res, "public, max-age=604800");
    }
    if (
      c.req.path === "/ui-boot.js" ||
      c.req.path === "/theme.js" ||
      contentType.startsWith("text/html")
    ) {
      return withCacheControl(res, "no-cache");
    }
    return res;
  });
}

const server = serve(
  {
    fetch: app.fetch,
    port: env.PORT,
    // Receiving a request may take as long as the slowest allowed attachment
    // upload (15 minutes, which lib/asks.ts enforces per upload with an idle
    // and a minimum-rate check); Node's default is 5 minutes. Headers must
    // still arrive within the default 60 s.
    serverOptions: { requestTimeout: UPLOAD_PACE.deadlineMs + 60_000 },
  },
  (info) => {
    console.log(`Sidetone API listening on http://localhost:${info.port} (${env.NODE_ENV})`);
    if (!existsSync(clientDir)) {
      console.log("No dist/client build found — expecting the Vite dev server to proxy /api.");
    }
  },
);

/**
 * WAL data only lands in the main database file on a clean close. Without this,
 * `hark.sqlite` stays stale and any file-level backup of it is effectively empty.
 */
/** When shutdown stops waiting for open requests: before Docker's 10-s stop timeout, leaving the checkpoint time. */
const SHUTDOWN_HARD_CLOSE_MS = 7_000;
let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, checkpointing SQLite and shutting down.`);
  // Event streams never end on their own: send each its final frame now
  // (clients reconnect to the next process). server.close() lets the other
  // requests in flight finish; whatever is still open at 7 s (long-polls, an
  // MCP ask still waiting) is cut, so the WAL checkpoint below runs before
  // Docker's SIGKILL at 10 s (code review P2-8).
  closeAskStreams();
  setTimeout(() => {
    (server as { closeAllConnections?: () => void }).closeAllConnections?.();
  }, SHUTDOWN_HARD_CLOSE_MS).unref();
  server.close(() => {
    try {
      sqlite.pragma("wal_checkpoint(TRUNCATE)");
      sqlite.close();
    } catch (error) {
      console.error("Failed to checkpoint SQLite on shutdown", error);
    }
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
