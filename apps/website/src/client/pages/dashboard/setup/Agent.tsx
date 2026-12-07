import type { InboxActivityDto } from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { InlineCode, nameList, relativeTime } from "../../../components/DashboardKit";
import { Listening, PhoneStrip } from "../../../components/dashboard/GetTheApp";
import {
  AskAgent,
  RecipeDone,
  RecipePage,
  RecipeSteps,
} from "../../../components/dashboard/Recipe";
import { api } from "../../../lib/api";
import { useDashboard, usePoll } from "../../../lib/dashboard";
import { buttonStyles, CopyField, SegmentedControl } from "../../../ui";
import { agentNames, isAgentNotification } from "./progress";

const TEST_PROMPT = "Send me a test notification with Sidetone.";

/**
 * `/dashboard/setup/agent`: connect an agent, then have it send a
 * notification. Both steps tick themselves off: the first when a token or
 * MCP client appears, the second when a notification from an agent arrives.
 */
export function AgentRecipe() {
  const data = useDashboard();
  const { apiTokens, mcpClients, refreshAgents } = data;
  const loaded = apiTokens !== null && mcpClients !== null;
  const names = agentNames(data);
  const connected = names.length > 0;
  const [notification, setNotification] = useState<InboxActivityDto | null | undefined>(undefined);

  const checkFeed = useCallback(async () => {
    try {
      const feed = await api.listActivityFeed("notification");
      setNotification(feed.items.find(isAgentNotification) ?? null);
    } catch {
      // Keep listening; the next check may get through.
    }
  }, []);

  useEffect(() => {
    if (connected) void checkFeed();
  }, [connected, checkFeed]);

  usePoll(refreshAgents, loaded && !connected, 3000);
  usePoll(checkFeed, connected && !notification, 3000);

  return (
    <RecipePage
      description="Your agent gets a way to reach you: a notification when it finishes, a question when it needs a decision, progress on your Lock Screen."
      title="Connect an agent"
    >
      <PhoneStrip quietWhenReady />
      {loaded ? (
        <RecipeSteps
          steps={[
            {
              key: "connect",
              title: "Connect your agent",
              done: connected,
              summary:
                "Give it Sidetone's MCP server or the sidetone command line, then approve it here.",
              result: `Connected: ${nameList(names)}.`,
              content: <ConnectAgent />,
            },
            {
              key: "notify",
              title: "Ask it to notify you",
              done: Boolean(notification),
              summary: "One sentence to your agent, and your iPhone buzzes.",
              result: notification ? (
                <>
                  {notification.sourceName} sent “{notification.title}”{" "}
                  {relativeTime(notification.createdAt)}.
                </>
              ) : null,
              content: (
                <div>
                  <p className="mb-2 text-small text-fg-muted">Say this to your agent:</p>
                  <CopyField value={TEST_PROMPT} />
                  <Listening className="mt-4">Listening for its first notification…</Listening>
                </div>
              ),
            },
          ]}
        />
      ) : (
        <p className="text-small text-fg-muted" role="status">
          Loading your agents…
        </p>
      )}

      {connected && notification ? (
        <RecipeDone title="Your agent can reach you">
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/agents">
            See connected agents
          </Link>
          <Link className={buttonStyles({ variant: "secondary" })} to="/dashboard/setup">
            Set up something else
          </Link>
        </RecipeDone>
      ) : null}

      <AskAgent
        note="Paste this to your agent and it does the setup itself. You only approve the connection."
        prompt={`Set up Sidetone so you can reach me on my iPhone. If you have the Sidetone MCP server at ${window.location.origin}/mcp, connect to it; otherwise run "sidetone auth login" and wait while I approve it in the browser. Then send me a notification that says "Sidetone is connected".`}
      />
    </RecipePage>
  );
}

function ConnectAgent() {
  const [method, setMethod] = useState<"mcp" | "cli">("mcp");
  return (
    <div>
      <SegmentedControl
        label="How to connect"
        onChange={setMethod}
        options={[
          { value: "mcp", label: "MCP server" },
          { value: "cli", label: "Command line" },
        ]}
        value={method}
      />
      <div className="mt-3">
        {method === "mcp" ? (
          <>
            <CopyField label="MCP server URL" value={`${window.location.origin}/mcp`} />
            <p className="mt-2 text-small text-pretty text-fg-muted">
              Add it as a remote MCP server in Claude Code, OpenCode, Cursor or any MCP client. It
              opens a page here that asks for your approval.
            </p>
          </>
        ) : (
          <>
            <div className="space-y-3">
              <CopyField label="Install command" value="npm install -g sidetone" />
              <CopyField label="Sign-in command" value="sidetone auth login" />
            </div>
            <p className="mt-2 text-small text-pretty text-fg-muted">
              <InlineCode>sidetone auth login</InlineCode> opens a page here that asks for your
              approval. Agents that can run commands can then use <InlineCode>sidetone</InlineCode>.
            </p>
          </>
        )}
      </div>
      <Listening className="mt-4">Listening for an agent to connect…</Listening>
    </div>
  );
}
