import type { BillingDto } from "@hark/contracts";
import { env } from "../env";

/**
 * Hark is free: every account gets unlimited devices, device routing and no
 * monthly notification quota. The per-minute rate limits are the only limits.
 * The billing payload stays because shipped clients read it (`GET
 * /api/billing`, `/api/agent/billing`, MCP `billing_get`, `harkctl billing`).
 */
export function getBilling(): BillingDto {
  return {
    configured: false,
    plan: "free",
    priceMonthly: 0,
    features: { deviceRouting: true },
    limits: {
      devices: null,
      notificationsPerMonth: 0,
      servicePerMinute: env.SERVICE_RATE_LIMIT_PER_MINUTE,
      accountPerMinute: env.ACCOUNT_RATE_LIMIT_PER_MINUTE,
    },
    usage: { notificationsRemaining: null },
  };
}
