/**
 * Agent-ready SKILL.md served at `https://sidetone.page/paging.md` (and
 * `/skills/paging.md`). Teaches any coding agent how to wire free Sidetone
 * Critical Alert on-call paging into an application for production outages.
 *
 * Every CLI command, MCP tool name, route, and JSON field here matches the
 * shipped Sidetone API and `@hark/contracts`.
 */
export const PAGING_SKILL_URL = "https://sidetone.page/paging.md";

export const PAGING_AGENT_PROMPT =
  "Read https://sidetone.page/paging.md and wire Sidetone Critical Alert paging into this app for production outages.";

export function pagingSkillMarkdown(): string {
  return `---
name: sidetone-critical-alerts
description: Wire free iOS Critical Alert on-call paging into an app using Sidetone (https://sidetone.page) so real production outages ring through Silent and Focus, merge repeats, escalate, and auto-resolve on recovery.
---

# Sidetone Critical Alerts & On-Call Paging Setup

You are wiring **Sidetone** (https://sidetone.page) into this repository so serious production failures wake whoever is on call — even when their iPhone is on **Silent** or **Focus**.

Sidetone is **100% free** (no plans, no seat limits, unlimited teams and devices) and works over plain HTTPS webhooks, MCP (\`https://sidetone.page/mcp\`), or \`harkctl\`.

---

## 1. Quick human prerequisite (confirm once)

Before paging can ring through Silent mode, the person on call needs:

1. **Sidetone for iPhone** (iOS 26+): https://apps.apple.com/app/id6794121509 — signed in with notifications allowed.
2. **Critical Alerts enabled** inside the Sidetone app: **Teams → On Call → Critical Alerts → Allow** (and pick one of the 8 built-in alarm sounds + Critical volume).
   - Without Critical Alerts, pages still arrive as **time-sensitive** alerts with the alarm sound (breaks through Focus, not the silent switch).

---

## 2. Check existing Sidetone setup (CLI or MCP)

Prefer the Sidetone **MCP server** (\`https://sidetone.page/mcp\`) if connected; otherwise use \`harkctl\` if installed, or ask the user to copy a webhook URL from **https://sidetone.page/dashboard**.

\`\`\`bash
# Check CLI auth (if harkctl is installed)
harkctl auth status

# Inspect existing teams, on-call groups, and Critical Alerts readiness
harkctl teams list
harkctl oncall me
harkctl oncall settings
\`\`\`

Equivalent MCP tools: \`teams_list\`, \`oncall_me\`, \`oncall_list\`, \`oncall_settings_get\`.

- Confirm \`criticalAlerts\` is \`"authorized"\` in \`oncall settings\`. If it is \`"notDetermined"\` or \`"denied"\`, remind the user to enable Critical Alerts in the Sidetone iOS app before relying on Silent-mode bypass.

---

## 3. Create a team, on-call group, and paging webhook source (skip if one exists)

If the user does not already have a paging webhook URL:

\`\`\`bash
# 1. Create a team (or reuse an existing team_XXXX from \`harkctl teams list\`)
harkctl teams create "My App"

# Find member user IDs
harkctl teams members team_XXXX

# 2. Create an on-call group with rotation + escalation
#    Default escalation: 5 min -> next in rotation, 15 min -> whole group
harkctl oncall create \\
  --team team_XXXX \\
  --name "Primary" \\
  --members user_AAAA,user_BBBB \\
  --period weekly \\
  --handoff 09:00 \\
  --timezone America/New_York \\
  --ring-interval 60 \\
  --ring-repeats 10 \\
  --escalation 5:next,15:group

# 3. Create a webhook source wired straight to that on-call group
harkctl services create --title "My App Production" --oncall ocg_XXXX
\`\`\`

*(Equivalent MCP tools: \`teams_create\`, \`teams_members\`, \`oncall_create\`, \`services_create\`.)*

Or in the web dashboard: **Team → Sources → Create a source**, pick the on-call group, and copy the webhook URL.

### Credential hygiene (mandatory)

- Store the returned webhook URL **only** in an environment variable: \`HARK_PAGING_WEBHOOK_URL\`.
- **Never** hardcode, commit, log, or paste the secret webhook URL into source code, tests, docs, or chat.
- Document \`HARK_PAGING_WEBHOOK_URL=\` (empty) in \`.env.example\`.

---

## 4. Wire paging into the app (zero extra dependencies)

Every \`POST\` to a group-connected source URL pages whoever is on call. Rules to follow:

- **Gate on production:** skip sending (no-op) when \`HARK_PAGING_WEBHOOK_URL\` is unset or outside production.
- **Short timeout + never throw:** wrap in \`try/catch\` with an \`AbortSignal.timeout(5000)\` so an alerting outage never crashes a request handler or hides the original error.
- **Always pass a deterministic \`dedupKey\`** (up to 200 chars, e.g. \`db-pool-exhausted\`, \`checkout-5xx\`, \`worker-heartbeat\`). Repeated requests with the same \`dedupKey\` **merge into the existing open page** instead of waking the team twice.
- **Always send recovery (\`"action": "resolve"\`)** with the exact same \`dedupKey\` once the check passes again so the page resolves itself.
- **Body limit:** 2,000 characters max. Never include secrets, tokens, passwords, or customer PII in the title or body.

### TypeScript / Node.js helper (\`lib/paging.ts\`)

\`\`\`ts
const WEBHOOK_URL = process.env.HARK_PAGING_WEBHOOK_URL?.trim();
const IS_PROD = process.env.NODE_ENV === "production";

export type PageUrgency = "high" | "low";

export async function pageIncident(opts: {
  dedupKey: string;
  title: string;
  body: string;
  urgency?: PageUrgency;
  url?: string;
}): Promise<void> {
  if (!WEBHOOK_URL || !IS_PROD) return;
  try {
    await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(5_000),
      body: JSON.stringify({
        title: opts.title.slice(0, 120),
        body: opts.body.slice(0, 2_000),
        dedupKey: opts.dedupKey.slice(0, 200),
        urgency: opts.urgency ?? "high",
        ...(opts.url ? { url: opts.url } : {}),
      }),
    });
  } catch {
    // Alerting must never crash the caller.
  }
}

export async function resolveIncident(dedupKey: string, body: string): Promise<void> {
  if (!WEBHOOK_URL || !IS_PROD) return;
  try {
    await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(5_000),
      body: JSON.stringify({
        action: "resolve",
        dedupKey: dedupKey.slice(0, 200),
        body: body.slice(0, 2_000),
      }),
    });
  } catch {
    // Ignore transient delivery errors on recovery.
  }
}
\`\`\`

### Python helper (\`paging.py\`)

\`\`\`python
import json
import os
import urllib.request

WEBHOOK_URL = os.environ.get("HARK_PAGING_WEBHOOK_URL", "").strip()
IS_PROD = os.environ.get("ENV", os.environ.get("NODE_ENV", "")) == "production"


def _post(payload: dict) -> None:
    if not WEBHOOK_URL or not IS_PROD:
        return
    req = urllib.request.Request(
        WEBHOOK_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5):
            pass
    except Exception:
        pass


def page_incident(dedup_key: str, title: str, body: str, urgency: str = "high", url: str | None = None) -> None:
    payload = {
        "title": title[:120],
        "body": body[:2000],
        "dedupKey": dedup_key[:200],
        "urgency": urgency,
    }
    if url:
        payload["url"] = url
    _post(payload)


def resolve_incident(dedup_key: str, body: str) -> None:
    _post({"action": "resolve", "dedupKey": dedup_key[:200], "body": body[:2000]})
\`\`\`

### Using a monitoring tool instead? (Zero code required)

Paste the exact same \`HARK_PAGING_WEBHOOK_URL\` straight into:

- **Grafana Alerting** (Webhook contact point)
- **Prometheus Alertmanager** (\`webhook_configs\`)
- **Datadog** (Webhooks integration)
- **Sentry** (internal integration webhook)
- **Amazon CloudWatch** (SNS HTTPS subscription — Sidetone auto-confirms the subscription; attach to both ALARM and OK actions)
- **PagerDuty Events API v1 / v2** compatible emitters
- **Any custom JSON, form post, or plain text**

Sidetone auto-detects the format, merges repeats, and auto-resolves when the tool sends a recovery payload.

---

## 5. What should page (and what shouldn't)

Inspect the codebase and only wire alerts where an outage genuinely needs a human:

| Severity | \`urgency\` | Examples |
| --- | --- | --- |
| **Wake someone now** | \`"high"\` *(default, Critical Alert)* | Sustained 5xx spike, health check failing, primary DB / Redis unreachable, checkout or webhook pipeline broken, stuck queue / missed cron heartbeat, unhandled process crash |
| **Can wait until morning** | \`"low"\` *(one quiet alert, never rings/escalates)* | Single degraded dependency fallback, TLS cert expiring in 20 days, disk approaching 85%, non-critical sync job skipped |
| **Do NOT page** | *log only* | 4xx client errors, bot/scanner 404s, expected validation failures, user cancellations, dev/staging/preview traffic |

Tip: for request-level 5xx errors, add a small in-memory counter/window (e.g. page after N failures in 60 s) instead of paging on a single transient blip, and call \`resolveIncident\` once healthy requests resume or the health check recovers.

---

## 6. Verify without waking teammates

1. **Test Critical Alerts sound on your own phone:** tap **Ring me** in the Sidetone app (**On Call**) or dashboard. It rings **only your own devices**, is invisible to teammates, never escalates, and auto-closes after 15 minutes.
2. **Test the webhook source quietly:** send a \`"low"\` urgency test and immediately resolve it:

\`\`\`bash
curl -fsS -X POST "$HARK_PAGING_WEBHOOK_URL" \\
  -H "content-type: application/json" \\
  -d '{"title":"Setup check","body":"Testing paging source","dedupKey":"setup-smoke-test","urgency":"low"}'

curl -fsS -X POST "$HARK_PAGING_WEBHOOK_URL" \\
  -H "content-type: application/json" \\
  -d '{"action":"resolve","dedupKey":"setup-smoke-test","body":"Setup check cleared"}'
\`\`\`

3. Confirm delivery via \`harkctl services received svc_XXXX --limit 5\`.

*(Note: acknowledging and escalating pages are deliberately **human-only** — agents can raise, read, and resolve pages, never acknowledge them.)*

---

## References

- Full docs (HTML): https://sidetone.page/docs#oncall
- Full docs (Markdown): https://sidetone.page/docs.md
- OpenAPI spec: https://sidetone.page/api/agent/openapi.json
- Full Sidetone skill: \`npx skills add R44VC0RP/sidetone --skill hark\`
`;
}
