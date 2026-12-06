import { API_TOKEN_SCOPE_DESCRIPTIONS, type OAuthClientGrantDto } from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { oauthApi } from "../lib/oauth-api";
import { Avatar, Button, FormError } from "../ui";
import { useConfirm } from "./ConfirmDialog";
import { EmptyState, LIST_PANEL, SectionTitle } from "./DashboardKit";

/**
 * Dashboard section listing MCP/OAuth clients connected to the account
 * (Claude, OpenCode, Cursor, …) with their permissions and a Disconnect
 * action that revokes their access and refresh tokens. Self-contained:
 * render `<McpClientsSection />` anywhere on the dashboard.
 */
export function McpClientsSection({
  onChange,
}: {
  /** Called with the list after it loads and after a disconnect. */
  onChange?: React.Dispatch<React.SetStateAction<OAuthClientGrantDto[] | null>>;
}) {
  const [clients, setClients] = useState<OAuthClientGrantDto[] | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  const load = useCallback(async () => {
    try {
      const { clients: next } = await oauthApi.listClients();
      setClients(next);
      onChange?.(next);
    } catch (err) {
      setClients([]);
      setError(err instanceof Error ? err.message : "Could not load connected clients");
    }
  }, [onChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const disconnect = async (client: OAuthClientGrantDto) => {
    const confirmed = await confirm({
      title: "Disconnect MCP client",
      message: `Disconnect “${client.name}”? Its access stops immediately and it must ask for your approval again to reconnect.`,
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!confirmed) return;
    setBusyIds((current) => new Set(current).add(client.clientId));
    setError(null);
    try {
      await oauthApi.revokeClient(client.clientId);
      const without = (current: OAuthClientGrantDto[] | null) =>
        (current ?? []).filter((item) => item.clientId !== client.clientId);
      setClients(without);
      onChange?.(without);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not disconnect this client");
    } finally {
      setBusyIds((current) => {
        const next = new Set(current);
        next.delete(client.clientId);
        return next;
      });
    }
  };

  return (
    <section aria-labelledby="mcp-clients-heading" className="mt-9">
      <SectionTitle
        hint="Clients you've approved through the MCP server, and what each one can do."
        id="mcp-clients-heading"
        title="MCP clients"
      />
      {clients === null ? <p className="py-4 text-small text-fg-muted">Loading clients…</p> : null}
      {clients?.length === 0 && !error ? (
        <EmptyState title="No MCP clients connected">
          Add the MCP server URL above to your agent and approve it. It shows up here with what it
          can do.
        </EmptyState>
      ) : null}
      {clients && clients.length > 0 ? (
        <ul className={LIST_PANEL}>
          {clients.map((client) => (
            <li
              className="flex flex-wrap items-center gap-x-3 gap-y-2.5 py-3.5"
              key={client.clientId}
            >
              <Avatar
                image={client.iconUrl?.startsWith("https:") ? client.iconUrl : undefined}
                name={client.name}
                size="md"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-table font-medium text-fg">{client.name}</p>
                <p className="truncate text-small text-fg-muted tabular-nums">
                  {client.lastUsedAt
                    ? `Last used ${new Date(client.lastUsedAt).toLocaleString()}`
                    : "Not used yet"}{" "}
                  · connected {new Date(client.createdAt).toLocaleDateString()}
                  {client.redirectHosts.length > 0 ? ` · ${client.redirectHosts.join(", ")}` : ""}
                </p>
                <p
                  className="mt-0.5 truncate text-small text-fg-muted"
                  title={client.scopes.join(" ")}
                >
                  {client.scopes.length === 0
                    ? "No permissions"
                    : client.scopes
                        .map((scope) => API_TOKEN_SCOPE_DESCRIPTIONS[scope].label)
                        .join(" · ")}
                </p>
              </div>
              <Button
                className="shrink-0"
                loading={busyIds.has(client.clientId)}
                onClick={() => void disconnect(client)}
                size="sm"
                variant="danger"
              >
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <FormError className="mt-3" message={error} />
      {dialog}
    </section>
  );
}
