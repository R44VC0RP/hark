import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db";
import { user as userTable } from "../db/schema";
import { getBilling } from "../lib/billing";
import {
  type AgentEnv,
  type AuthedEnv,
  requireApiToken,
  requireAuth,
  requireScopes,
} from "../middleware";

/** Hark is free: kept for shipped clients, always the same free, unlimited payload. */
export const billingRoute = new Hono<AuthedEnv>()
  .use("*", requireAuth)
  .get("/", (c) => c.json(getBilling()));

/** Read-only billing for agent tokens, mounted at `/api/agent/billing`. */
export const billingAgentRoute = new Hono<AgentEnv>()
  .use("*", requireApiToken)
  .get("/", requireScopes("billing:read"), async (c) => {
    const [owner] = await db
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.id, c.get("apiToken").userId))
      .limit(1);
    if (!owner) return c.json({ error: "Account not found" }, 404);
    return c.json(getBilling());
  });
