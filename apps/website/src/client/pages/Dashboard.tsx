import type {
  ApiTokenDto,
  AppDto,
  DeviceDto,
  EventDto,
  LiveActivityDto,
  OAuthClientGrantDto,
  ServiceCreatedResponse,
  ServiceDto,
  TeamDto,
} from "@hark/contracts";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { AppsSection } from "../components/AppsSection";
import { useConfirm } from "../components/ConfirmDialog";
import {
  Badge,
  EmptyState,
  errorMessage,
  InlineCode,
  LIST_PANEL,
  PageHeader,
  relativeTime,
  SectionTitle,
} from "../components/DashboardKit";
import { ActivityItem, CopyLine, curlExample, phoneSince } from "../components/DashboardParts";
import { AppFrame } from "../components/dashboard/AppFrame";
import { PhoneStrip } from "../components/dashboard/GetTheApp";
import { UseAsSourceModal } from "../components/dashboard/UseAsSource";
import { McpClientsSection } from "../components/McpClientsSection";
import { ApiRequestError, api, isMissingRoute, type OncallMeResponse } from "../lib/api";
import { useSession } from "../lib/auth";
import {
  DashboardContext,
  type DashboardData,
  type OpenPageCount,
  useDashboard,
} from "../lib/dashboard";
import { oauthApi } from "../lib/oauth-api";
import {
  Avatar,
  Button,
  buttonStyles,
  Card,
  CardTitle,
  CheckIcon,
  CopyField,
  Dialog,
  DialogFooter,
  Field,
  FormError,
  Input,
} from "../ui";
import { TeamPagesPlaceholder } from "./dashboard/TeamPages";

function agentPrompt(webhookUrl: string, devices: DeviceDto[]): string {
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    required: ["body"],
    properties: {
      body: {
        type: "string",
        minLength: 1,
        maxLength: 2000,
        description: "Notification message body.",
      },
      title: {
        type: "string",
        minLength: 1,
        maxLength: 80,
        description: "Optional sender title. Overrides the service default.",
      },
      imageUrl: {
        type: "string",
        format: "uri",
        pattern: "^https://",
        maxLength: 2048,
        description: "Optional avatar URL. Overrides the service default.",
      },
      url: {
        type: "string",
        format: "uri",
        maxLength: 2048,
        description: "Optional destination opened when the notification is tapped.",
      },
      deviceIds: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        uniqueItems: true,
        items: {
          type: "string",
          ...(devices.length > 0 ? { enum: devices.map((device) => device.id) } : {}),
        },
        description: "Optional routing targets. Omit to notify every active registered device.",
      },
    },
  };

  return [
    "Configure an integration that sends notifications through this Sidetone webhook.",
    "",
    `Webhook endpoint: ${webhookUrl}`,
    "Method: POST",
    "Header: Content-Type: application/json",
    "",
    "Payload JSON Schema:",
    JSON.stringify(schema, null, 2),
    "",
    "Minimal test request:",
    curlExample(webhookUrl),
    "",
    "Use body for the notification message. title, imageUrl, and url are optional per-request overrides of the service defaults.",
    "Omit deviceIds to deliver to every active device. Include one or more IDs to reach only those devices.",
    ...(devices.length > 0
      ? [
          "",
          "Registered devices:",
          ...devices.map((device) => `- ${device.deviceName ?? "iPhone"}: ${device.id}`),
        ]
      : []),
  ].join("\n");
}

/**
 * `/dashboard/*`: the app shell and the current screen. Loads the account's
 * data once and shares it with every screen through context.
 */
export function DashboardLayout() {
  const { data: session, isPending } = useSession();
  const navigate = useNavigate();
  const isPagesRoute = /^\/dashboard\/teams\/[^/]+\/pages\/?$/.test(useLocation().pathname);

  const [services, setServices] = useState<ServiceDto[] | null>(null);
  const [events, setEvents] = useState<EventDto[] | null>(null);
  const [liveActivities, setLiveActivities] = useState<LiveActivityDto[] | null>(null);
  const [devices, setDevices] = useState<DeviceDto[] | null>(null);
  const [apiTokens, setApiTokens] = useState<ApiTokenDto[] | null>(null);
  const [apps, setApps] = useState<AppDto[] | null>(null);
  const [teams, setTeams] = useState<TeamDto[] | "unsupported" | null>(null);
  const [teamsError, setTeamsError] = useState<string | null>(null);
  const [oncall, setOncall] = useState<OncallMeResponse | null>(null);
  const [mcpClients, setMcpClients] = useState<OAuthClientGrantDto[] | null>(null);
  const [openAskCount, setOpenAskCount] = useState<number | null>(null);
  const [teamOpenPages, setTeamOpenPages] = useState<Record<string, OpenPageCount>>({});
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ServiceDto | null>(null);
  /** A personal webhook being turned into a team's source. */
  const [sourcing, setSourcing] = useState<ServiceDto | null>(null);
  const [reveal, setReveal] = useState<
    (ServiceCreatedResponse & { kind: "created" | "rotated" }) | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  // Teams whose on-call group a personal webhook could page instead of notifying only its owner.
  const sourceTeams = useMemo(
    () => (Array.isArray(teams) ? teams.filter((team) => team.oncallGroupCount > 0) : []),
    [teams],
  );

  const refresh = useCallback(async () => {
    const [svc, dev, tokenState, activity, liveActivityState, appState] = await Promise.allSettled([
      api.listServices(),
      api.listDevices(),
      api.listApiTokens(),
      api.listEvents(),
      api.listLiveActivities(),
      api.listApps(),
    ]);
    if (svc.status === "fulfilled") setServices(svc.value.services);
    if (dev.status === "fulfilled") setDevices(dev.value.devices);
    if (tokenState.status === "fulfilled") setApiTokens(tokenState.value.tokens);
    if (activity.status === "fulfilled") setEvents(activity.value.events);
    if (liveActivityState.status === "fulfilled") {
      setLiveActivities(liveActivityState.value.activities);
    }
    if (appState.status === "fulfilled") setApps(appState.value.apps);
    const results = [svc, dev, tokenState, activity, liveActivityState, appState];
    const failed = results.filter((result) => result.status === "rejected").length;
    if (failed === 0) {
      setError(null);
    } else if (failed === results.length) {
      setError("Could not load your dashboard data. Please try again.");
    } else {
      setError("Some dashboard data failed to load. Try again to reload the missing sections.");
    }
    try {
      setMcpClients((await oauthApi.listClients()).clients);
    } catch {
      setMcpClients((current) => current ?? []);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      setDevices((await api.listDevices()).devices);
    } catch {
      // Keep the last list; the next full refresh reports a real failure.
    }
  }, []);

  const refreshApps = useCallback(async () => {
    try {
      setApps((await api.listApps()).apps);
    } catch {
      // Keep the last list.
    }
  }, []);

  const refreshAgents = useCallback(async () => {
    try {
      const [tokenState, clientState] = await Promise.all([
        api.listApiTokens(),
        oauthApi.listClients(),
      ]);
      setApiTokens(tokenState.tokens);
      setMcpClients(clientState.clients);
    } catch {
      // Keep the last lists.
    }
  }, []);

  const refreshOncall = useCallback(async () => {
    try {
      setOncall(await api.getMyOncall());
    } catch {
      // Older servers have no /api/oncall/me; the overview just shows no pages.
    }
  }, []);

  const refreshTeams = useCallback(async () => {
    try {
      const { teams: next } = await api.listTeams();
      setTeams(next);
      setTeamsError(null);
      if (next.length > 0) void refreshOncall();
    } catch (err) {
      if (isMissingRoute(err)) setTeams("unsupported");
      else setTeamsError("Could not load your teams.");
    }
  }, [refreshOncall]);

  const refreshAsks = useCallback(async () => {
    try {
      const response = await api.listAsks({ status: "pending", limit: 1 });
      const total = response.projects.reduce((sum, item) => sum + item.openCount, 0);
      setOpenAskCount((current) => (current === total ? current : total));
    } catch {
      // Keep the last known count; older servers may not serve /api/asks.
    }
  }, []);

  const reportOpenAskCount = useCallback((count: number) => {
    setOpenAskCount((current) => (current === count ? current : count));
  }, []);

  const reportTeamOpenPages = useCallback((teamId: string, count: OpenPageCount) => {
    setTeamOpenPages((current) => {
      const known = current[teamId];
      return known && known.open === count.open && known.triggered === count.triggered
        ? current
        : { ...current, [teamId]: count };
    });
  }, []);

  const refreshActivity = useCallback(async () => {
    try {
      const [activity, liveActivityState] = await Promise.all([
        api.listEvents(),
        api.listLiveActivities(),
      ]);
      setEvents(activity.events);
      setLiveActivities(liveActivityState.activities);
    } catch {
      // Keep the last successful activity snapshot visible.
    }
  }, []);

  useEffect(() => {
    if (!isPending && !session) {
      navigate("/", { replace: true });
      return;
    }
    if (session) {
      void refresh();
      void refreshTeams();
      void refreshAsks();
    }
  }, [session, isPending, navigate, refresh, refreshTeams, refreshAsks]);

  const inTeams = Array.isArray(teams) && teams.length > 0;
  useEffect(() => {
    if (!session) return;
    const interval = window.setInterval(() => {
      void refreshActivity();
      if (document.visibilityState !== "hidden") void refreshAsks();
      if (inTeams) void refreshOncall();
    }, 10_000);
    return () => window.clearInterval(interval);
  }, [session, refreshActivity, refreshAsks, refreshOncall, inTeams]);

  const user = session?.user;
  const context = useMemo<DashboardData | null>(
    () =>
      user
        ? {
            user,
            services,
            events,
            liveActivities,
            devices,
            apiTokens,
            apps,
            teams,
            teamsError,
            oncall,
            mcpClients,
            openAskCount,
            reportOpenAskCount,
            teamOpenPages,
            reportTeamOpenPages,
            refresh,
            refreshActivity,
            refreshOncall,
            refreshTeams,
            refreshDevices,
            refreshApps,
            refreshAgents,
            refreshAsks,
            setApps,
            setTeams,
            setApiTokens,
            setMcpClients,
            createService: () => setCreating(true),
            editService: setEditing,
            revealRotated: (response) => {
              setReveal({ ...response, kind: "rotated" });
              void refresh();
            },
          }
        : null,
    [
      user,
      services,
      events,
      liveActivities,
      devices,
      apiTokens,
      apps,
      teams,
      teamsError,
      oncall,
      mcpClients,
      openAskCount,
      reportOpenAskCount,
      teamOpenPages,
      reportTeamOpenPages,
      refresh,
      refreshActivity,
      refreshOncall,
      refreshTeams,
      refreshDevices,
      refreshApps,
      refreshAgents,
      refreshAsks,
    ],
  );

  return (
    <DashboardContext.Provider value={context}>
      <AppFrame data={context}>
        {error ? (
          <div
            className="mb-4 flex max-w-[56rem] flex-wrap items-center justify-between gap-2 rounded-control border border-critical/30 bg-band px-3.5 py-2.5 text-small text-critical-fg"
            role="alert"
          >
            <p className="min-w-0 flex-1">{error}</p>
            <Button onClick={() => void refresh()} size="sm" variant="secondary">
              Try again
            </Button>
          </div>
        ) : null}

        {teamsError ? (
          <div
            className="mb-4 flex max-w-[56rem] flex-wrap items-center justify-between gap-2 rounded-control border border-critical/30 bg-band px-3.5 py-2.5 text-small text-critical-fg"
            role="alert"
          >
            <p className="min-w-0 flex-1">{teamsError}</p>
            <Button onClick={() => void refreshTeams()} size="sm" variant="secondary">
              Try again
            </Button>
          </div>
        ) : null}

        {reveal ? (
          <WebhookReveal
            devices={devices?.filter((device) => device.active) ?? []}
            onDismiss={() => setReveal(null)}
            reveal={reveal}
          />
        ) : null}

        {isPending || !context ? (
          isPagesRoute ? (
            <TeamPagesPlaceholder />
          ) : (
            <div className="space-y-4 pt-2" role="status">
              <div className="h-7 w-40 rounded-inner bg-track shimmer" />
              <div className="h-4 w-72 rounded-inner bg-track shimmer" />
              <div className="mt-6 h-48 w-full rounded-card border border-edge bg-band/40 shimmer" />
            </div>
          )
        ) : (
          <Outlet />
        )}
      </AppFrame>

      {creating ? (
        <ServiceModal
          onCancel={() => setCreating(false)}
          onCreated={(response) => {
            setCreating(false);
            setReveal({ ...response, kind: "created" });
            void refresh();
          }}
        />
      ) : null}

      {editing ? (
        <ServiceModal
          service={editing}
          onCancel={() => setEditing(null)}
          onUpdated={() => {
            setEditing(null);
            void refresh();
          }}
          onUseAsSource={
            sourceTeams.length > 0
              ? () => {
                  setSourcing(editing);
                  setEditing(null);
                }
              : undefined
          }
        />
      ) : null}

      {sourcing ? (
        <UseAsSourceModal
          onClose={() => setSourcing(null)}
          onSaved={(teamId) => {
            const id = sourcing.id;
            setSourcing(null);
            void refresh();
            navigate(`/dashboard/teams/${encodeURIComponent(teamId)}/sources/${id}`);
          }}
          service={sourcing}
          teams={sourceTeams}
        />
      ) : null}
    </DashboardContext.Provider>
  );
}

/** An address under `/dashboard` that matches no screen, shown inside the shell. */
export function DashboardNotFound() {
  return (
    <div>
      <PageHeader
        description="The link may be old, or the address has a typo."
        title="This screen doesn't exist"
      />
      <Link className={buttonStyles({ variant: "primary" })} to="/dashboard">
        Back to your dashboard
      </Link>
    </div>
  );
}

/** Label pair in a single grid cell so toggling to "Copied" never shifts row widths. */
function StableCopyLabel({
  copied,
  label,
  copiedLabel = "Copied",
}: {
  copied: boolean;
  label: string;
  copiedLabel?: string;
}) {
  return (
    <span className="grid">
      <span
        aria-hidden="true"
        className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5"
      >
        <CheckIcon className="shrink-0" />
        {copiedLabel}
      </span>
      <span
        aria-hidden="true"
        className="invisible col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5"
      >
        {label}
      </span>
      <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5">
        {copied ? (
          <>
            <CheckIcon className="shrink-0" />
            {copiedLabel}
          </>
        ) : (
          label
        )}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Personal screens
// ---------------------------------------------------------------------------

export function NotificationsTab() {
  const { services, devices, liveActivities, events, refreshActivity, createService } =
    useDashboard();
  const deliveryDeviceCount = devices?.filter((device) => device.active).length ?? null;

  return (
    <div className="max-w-[56rem]">
      <PageHeader
        actions={
          <Button onClick={createService} variant="primary">
            New webhook
          </Button>
        }
        description={
          deliveryDeviceCount === null
            ? "Each webhook is a secret URL. POST to it and your iPhone gets a notification."
            : deliveryDeviceCount === 0
              ? "Each webhook is a secret URL. No iPhone is signed in yet, so requests arrive but have nowhere to go."
              : `Each webhook is a secret URL. POST to it and ${deliveryDeviceCount === 1 ? "your iPhone gets" : `your ${deliveryDeviceCount} devices get`} a notification.`
        }
        title="Notifications"
      />
      <section aria-label="Webhooks">
        <ServiceList services={services} />
        <p className="mt-3 text-small text-fg-muted">
          The API and <InlineCode>sidetone</InlineCode> call a webhook a service.
        </p>
      </section>

      <LiveActivities activities={liveActivities} />

      <ActivityLog events={events} onRefresh={refreshActivity} />
    </div>
  );
}

export function AgentsTab() {
  const { apiTokens, setApiTokens, setMcpClients } = useDashboard();
  return (
    <div className="max-w-[56rem]">
      <PageHeader
        actions={
          <Link className={buttonStyles({ variant: "primary" })} to="/dashboard/setup/agent">
            Connect an agent
          </Link>
        }
        description="Claude Code, OpenCode, Cursor or any agent can send you notifications, ask for approvals and run Live Activities."
        title="Agents"
      />
      <ConnectAgentSection />
      <McpClientsSection onChange={setMcpClients} />
      <AgentTokens
        onRevoked={(id) =>
          setApiTokens((current) => current?.filter((token) => token.id !== id) ?? current)
        }
        tokens={apiTokens}
      />
    </div>
  );
}

export function AppsTab() {
  const { apps, setApps, teams, user } = useDashboard();
  return (
    <div className="max-w-[56rem]">
      <PageHeader
        actions={
          <Link className={buttonStyles({ variant: "primary" })} to="/dashboard/setup/app?new=1">
            Add an app
          </Link>
        }
        description="Web apps that open in Sidetone, already signed in. Each gets a private Sidetone ID, plus only what you choose to share."
        title="Apps"
      />
      <AppsSection
        apps={apps}
        onChanged={(next) =>
          setApps((current) => current?.map((app) => (app.id === next.id ? next : app)) ?? null)
        }
        onRemoved={(id) => setApps((current) => current?.filter((app) => app.id !== id) ?? null)}
        teams={Array.isArray(teams) ? teams : null}
        viewerName={user.name}
      />
    </div>
  );
}

export function DevicesTab() {
  const { devices, refresh } = useDashboard();
  return (
    <div className="max-w-[56rem]">
      <PageHeader
        description={
          <>
            Notifications, pages and Live Activities go to every active device. To reach only one,
            pass its ID in <InlineCode>deviceIds</InlineCode>.
          </>
        }
        title="Devices"
      />
      <Devices devices={devices} onRemoved={() => void refresh()} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

function ConnectAgentSection() {
  const mcpUrl = `${window.location.origin}/mcp`;
  return (
    <section aria-label="Ways to connect">
      <div className="grid gap-4 sm:grid-cols-2">
        <Card className="flex flex-col p-5">
          <CardTitle>MCP server</CardTitle>
          <p className="mt-1 mb-4 flex-1 text-small text-fg-muted">
            Add this URL as a remote MCP server. Sidetone asks for your approval here first.
          </p>
          <CopyLine label="MCP server URL" value={mcpUrl} />
        </Card>
        <Card className="flex flex-col p-5">
          <CardTitle>Command line</CardTitle>
          <p className="mt-1 mb-4 flex-1 text-small text-fg-muted">
            Install <InlineCode>sidetone</InlineCode>, then sign in once from your terminal.
          </p>
          <div className="space-y-2.5">
            <CopyLine label="Install command" value="npm install -g sidetone" />
            <CopyLine label="Sign-in command" value="sidetone auth login" />
          </div>
        </Card>
      </div>
    </section>
  );
}

function AgentTokens({
  tokens,
  onRevoked,
}: {
  tokens: ApiTokenDto[] | null;
  onRevoked: (id: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const activeTokens = tokens?.filter((token) => token.revokedAt === null) ?? [];

  const revoke = async (token: ApiTokenDto) => {
    const confirmed = await confirm({
      title: "Revoke agent connection",
      message: `Revoke “${token.name}”? Its token stops working immediately and the agent must sign in again.`,
      confirmLabel: "Revoke",
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId(token.id);
    setError(null);
    try {
      await api.revokeApiToken(token.id);
      onRevoked(token.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke this connection");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-labelledby="tokens-heading" className="mt-9">
      <SectionTitle
        hint={
          <>
            Created by <InlineCode>sidetone auth login</InlineCode>. Revoke one to sign that agent
            out.
          </>
        }
        id="tokens-heading"
        title="Command-line agents"
      />
      {tokens === null ? <p className="py-4 text-small text-fg-muted">Loading tokens…</p> : null}
      {tokens !== null && activeTokens.length === 0 ? (
        <EmptyState title="No command-line agents yet">
          Run <InlineCode>sidetone auth login</InlineCode> and approve it here, or follow{" "}
          <Link className="link" to="/dashboard/setup/agent">
            the steps
          </Link>
          .
        </EmptyState>
      ) : null}
      {activeTokens.length > 0 ? (
        <ul className={LIST_PANEL}>
          {activeTokens.map((token) => (
            <li className="flex items-center gap-3 py-3.5" key={token.id}>
              <div
                aria-hidden="true"
                className="flex size-9 shrink-0 items-center justify-center rounded-control border border-edge-strong bg-control font-mono text-micro text-ok-fg select-none"
              >
                ❯_
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-table font-medium text-fg">{token.name}</p>
                <p
                  className="truncate text-small text-fg-muted tabular-nums"
                  title={token.scopes.join(", ")}
                >
                  {token.prefix}… · {token.scopes.length}{" "}
                  {token.scopes.length === 1 ? "scope" : "scopes"} · last used{" "}
                  {token.lastUsedAt ? relativeTime(token.lastUsedAt) : "never"}
                  {token.expiresAt
                    ? ` · expires ${new Date(token.expiresAt).toLocaleDateString()}`
                    : ""}
                </p>
              </div>
              <Button
                className="shrink-0"
                loading={busyId === token.id}
                onClick={() => void revoke(token)}
                size="sm"
                variant="danger"
              >
                Revoke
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

function WebhookReveal({
  devices,
  reveal,
  onDismiss,
}: {
  devices: DeviceDto[];
  reveal: ServiceCreatedResponse & { kind: "created" | "rotated" };
  onDismiss: () => void;
}) {
  const [agentPromptCopied, setAgentPromptCopied] = useState(false);

  useEffect(() => {
    if (!agentPromptCopied) return;
    const timeout = window.setTimeout(() => setAgentPromptCopied(false), 1600);
    return () => window.clearTimeout(timeout);
  }, [agentPromptCopied]);

  const copyAgentPrompt = async () => {
    try {
      await navigator.clipboard.writeText(agentPrompt(reveal.webhookUrl, devices));
      setAgentPromptCopied(true);
    } catch {
      // Clipboard access can be unavailable outside a secure context.
    }
  };

  return (
    <Card className="mb-8 max-w-[56rem] p-5">
      <div className="mb-1 flex items-center justify-between gap-4">
        <h2 className="min-w-0 truncate text-body font-medium text-fg">
          {reveal.kind === "created"
            ? `“${reveal.service.title}” is ready`
            : `New webhook URL for “${reveal.service.title}”`}
        </h2>
        <Button onClick={onDismiss} size="sm" variant="ghost">
          Done
        </Button>
      </div>
      <p className="mb-4 text-small text-fg-muted">
        This URL is encrypted at rest and remains available from the webhook's copy button.
      </p>
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <CopyField className="min-w-0 flex-1" value={reveal.webhookUrl} />
        <Button
          className="shrink-0 self-start sm:self-auto"
          onClick={() => void copyAgentPrompt()}
          variant="primary"
        >
          <StableCopyLabel
            copied={agentPromptCopied}
            copiedLabel="Agent prompt copied"
            label="Copy agent prompt"
          />
        </Button>
      </div>
    </Card>
  );
}

function ServiceModal({
  service,
  onCancel,
  onCreated,
  onUpdated,
  onUseAsSource,
}: {
  service?: ServiceDto;
  onCancel: () => void;
  onCreated?: (response: ServiceCreatedResponse) => void;
  onUpdated?: (service: ServiceDto) => void;
  /** Offered on a personal webhook when one of the viewer's teams has an on-call group. */
  onUseAsSource?: () => void;
}) {
  const formId = useId();
  const titleId = useId();
  const imageUrlId = useId();
  const urlId = useId();
  const [title, setTitle] = useState(service?.title ?? "");
  const [imageUrl, setImageUrl] = useState(service?.imageUrl ?? "");
  const [url, setUrl] = useState(service?.url ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const input = {
        title: title.trim(),
        imageUrl: imageUrl.trim() || null,
        url: url.trim() || null,
      };
      if (service) {
        const response = await api.updateService(service.id, input);
        onUpdated?.(response.service);
      } else {
        const response = await api.createService(input);
        onCreated?.(response);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Could not ${service ? "update" : "create"} the webhook`,
      );
      setBusy(false);
    }
  };

  return (
    <Dialog
      busy={busy}
      description={
        service ? "Update this webhook's defaults." : "Set the defaults for this webhook."
      }
      footer={
        <DialogFooter>
          <Button disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            disabled={title.trim().length === 0}
            form={formId}
            loading={busy}
            type="submit"
            variant="primary"
          >
            {service ? "Save changes" : "Create webhook"}
          </Button>
        </DialogFooter>
      }
      onClose={onCancel}
      open
      title={service ? "Edit webhook" : "New webhook"}
    >
      <form className="space-y-4" id={formId} onSubmit={submit}>
        <Field htmlFor={titleId} label="Title (sender name)">
          <Input
            data-autofocus
            id={titleId}
            maxLength={80}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Acme CRM"
            required
            value={title}
          />
        </Field>
        <Field htmlFor={imageUrlId} label="Avatar image URL" optional>
          <Input
            id={imageUrlId}
            mono
            onChange={(e) => setImageUrl(e.target.value)}
            placeholder="https://example.com/logo.png"
            type="url"
            value={imageUrl}
          />
        </Field>
        <Field
          hint="Opened on tap. Supports web URLs, app deep links, and shortcuts://run-shortcut URLs."
          htmlFor={urlId}
          label="Destination URL"
          optional
        >
          <Input
            id={urlId}
            mono
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/dashboard"
            type="url"
            value={url}
          />
        </Field>
        {service && !service.oncallGroup && onUseAsSource ? (
          <p className="rounded-control border border-edge bg-band/60 px-3.5 py-2.5 text-small text-pretty text-fg-muted">
            This webhook notifies only you. To have it page whoever is on call in a team instead,{" "}
            <button
              className="link disabled:cursor-default disabled:text-fg-disabled"
              disabled={busy}
              onClick={onUseAsSource}
              type="button"
            >
              use it as a source
            </button>
            .
          </p>
        ) : null}
        {service?.oncallGroup ? (
          <p className="rounded-control border border-edge bg-band/60 px-3.5 py-2.5 text-small text-pretty text-fg-muted">
            This is a source: what arrives pages {service.oncallGroup.name} in{" "}
            {service.oncallGroup.teamName}.
          </p>
        ) : null}
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

function Devices({ devices, onRemoved }: { devices: DeviceDto[] | null; onRemoved: () => void }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  const copyId = async (deviceId: string) => {
    try {
      await navigator.clipboard.writeText(deviceId);
      setCopiedId(deviceId);
      window.setTimeout(
        () => setCopiedId((current) => (current === deviceId ? null : current)),
        1600,
      );
    } catch {
      // Clipboard access can be unavailable outside a secure context.
    }
  };

  const remove = async (device: DeviceDto) => {
    const confirmed = await confirm({
      title: "Remove iPhone",
      message: `Remove ${device.deviceName ?? "this iPhone"} from Sidetone? It stops receiving notifications until it signs in from the app again.`,
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!confirmed) return;
    setBusyId(device.id);
    setError(null);
    try {
      await api.removeDevice(device.id);
      onRemoved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove this device");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label="Your devices">
      {devices === null ? <p className="py-4 text-small text-fg-muted">Loading devices…</p> : null}
      {devices !== null && !devices.some((device) => device.active) ? (
        <div className={devices.length > 0 ? "mb-5" : ""}>
          <PhoneStrip />
        </div>
      ) : null}
      {devices && devices.length > 0 ? (
        <ul className={LIST_PANEL}>
          {devices.map((device) => (
            <li
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 py-3.5"
              key={device.id}
            >
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-table font-medium text-fg">
                  <span className="truncate">{device.deviceName ?? "iPhone"}</span>
                  {device.active ? (
                    <Badge tone="ok">Active</Badge>
                  ) : (
                    <Badge tone="outline">Inactive</Badge>
                  )}
                </p>
                <p className="truncate font-mono text-micro text-fg-muted">{device.id}</p>
                <p className="mt-0.5 text-small text-fg-muted tabular-nums">
                  {device.liveActivitiesCapable
                    ? `Live Activities ready · ${device.liveActivityTokenEnvironment} · refreshed ${new Date(
                        device.liveActivityTokenUpdatedAt ?? device.lastSeenAt,
                      ).toLocaleString()}`
                    : "Live Activities token not registered"}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button onClick={() => void copyId(device.id)} size="sm">
                  <StableCopyLabel copied={copiedId === device.id} label="Copy ID" />
                </Button>
                <Button
                  loading={busyId === device.id}
                  onClick={() => void remove(device)}
                  size="sm"
                  variant="danger"
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <FormError className="mt-3" message={error} />
      {dialog}
    </section>
  );
}

function LiveActivities({ activities }: { activities: LiveActivityDto[] | null }) {
  if (activities === null || activities.length === 0) return null;
  return (
    <section aria-labelledby="live-activities-heading" className="mt-9">
      <SectionTitle id="live-activities-heading" title="Live Activities" />
      <ul className={LIST_PANEL}>
        {activities.map((activity) => (
          <li className="flex items-center justify-between gap-4 py-3.5" key={activity.id}>
            <div className="min-w-0">
              <p className="truncate text-table font-medium text-fg">{activity.props.title}</p>
              <p className="truncate text-small text-fg-muted">{activity.props.status}</p>
            </div>
            <p className="shrink-0 font-mono text-micro text-fg-muted tabular-nums">
              seq {activity.sequence} · {activity.status}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ActivityLog({
  events,
  onRefresh,
}: {
  events: EventDto[] | null;
  onRefresh: () => Promise<void>;
}) {
  const since = phoneSince(useDashboard().devices);
  return (
    <section aria-labelledby="activity-heading" className="mt-9">
      <SectionTitle
        action={
          <Button onClick={() => void onRefresh()} size="sm">
            Refresh
          </Button>
        }
        hint="The latest requests to your webhooks, and whether an iPhone got them."
        id="activity-heading"
        title="Deliveries"
      />
      {events === null ? (
        <p className="py-4 text-small text-fg-muted">Loading deliveries…</p>
      ) : null}
      {events?.length === 0 ? (
        <EmptyState title="No requests yet">
          A request shows up here the moment a webhook receives it.{" "}
          <Link className="link" to="/dashboard/setup/webhook">
            Send the first one
          </Link>
          .
        </EmptyState>
      ) : null}
      {events && events.length > 0 ? (
        <ol className={LIST_PANEL}>
          {events.map((activityEvent) => (
            <ActivityItem activityEvent={activityEvent} key={activityEvent.id} since={since} />
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function ServiceList({ services }: { services: ServiceDto[] | null }) {
  const { editService, revealRotated, refresh } = useDashboard();
  const [busyById, setBusyById] = useState<Record<string, "rotate" | "remove">>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  if (services === null) {
    return <p className="py-4 text-small text-fg-muted">Loading webhooks…</p>;
  }
  if (services.length === 0) {
    return (
      <EmptyState title="No webhooks yet">
        A webhook is a secret URL you can POST to from CI, a cron job or anything else.{" "}
        <Link className="link" to="/dashboard/setup/webhook">
          Create your first one
        </Link>{" "}
        and send it a request.
      </EmptyState>
    );
  }

  const setRowBusy = (id: string, kind: "rotate" | "remove" | null) => {
    setBusyById((current) => {
      if (kind === null) {
        if (!(id in current)) return current;
        const { [id]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [id]: kind };
    });
  };

  const rotate = async (svc: ServiceDto) => {
    const confirmed = await confirm({
      title: "Rotate webhook token",
      message: `Rotate the webhook token for “${svc.title}”? The old URL stops working immediately.`,
      confirmLabel: "Rotate token",
    });
    if (!confirmed) return;
    setRowBusy(svc.id, "rotate");
    setError(null);
    try {
      revealRotated(await api.rotateServiceToken(svc.id));
    } catch (err) {
      setError(errorMessage(err, `Could not rotate the token for “${svc.title}”`));
      if (err instanceof ApiRequestError && err.status === 404) void refresh();
    } finally {
      setRowBusy(svc.id, null);
    }
  };

  const remove = async (svc: ServiceDto) => {
    const confirmed = await confirm({
      title: "Delete webhook",
      message: `Delete “${svc.title}”? Its webhook URL stops working immediately and its activity history is removed.`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    setRowBusy(svc.id, "remove");
    setError(null);
    try {
      await api.deleteService(svc.id);
      void refresh();
    } catch (err) {
      setError(errorMessage(err, `Could not delete “${svc.title}”`));
      if (err instanceof ApiRequestError && err.status === 404) void refresh();
    } finally {
      setRowBusy(svc.id, null);
    }
  };

  const copy = async (svc: ServiceDto) => {
    if (!svc.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(svc.webhookUrl);
      setCopiedId(svc.id);
      window.setTimeout(
        () => setCopiedId((current) => (current === svc.id ? null : current)),
        1600,
      );
    } catch {
      // Clipboard access can be unavailable outside a secure context.
    }
  };

  return (
    <>
      <ul className={LIST_PANEL}>
        {services.map((svc) => (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-2.5 py-3.5" key={svc.id}>
            <Avatar image={svc.imageUrl} name={svc.title} size="md" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-table font-medium text-fg">{svc.title}</p>
              {svc.oncallGroup ? (
                <p className="truncate text-small text-fg-muted">
                  A source: pages {svc.oncallGroup.name} in {svc.oncallGroup.teamName} ·{" "}
                  <Link
                    className="link"
                    to={`/dashboard/teams/${encodeURIComponent(svc.oncallGroup.teamId)}/sources/${svc.id}`}
                  >
                    open the source
                  </Link>
                </p>
              ) : (
                <p className="truncate text-small text-fg-muted tabular-nums">
                  {svc.url ?? "No destination URL"} · created{" "}
                  {new Date(svc.createdAt).toLocaleDateString()}
                </p>
              )}
              {!svc.webhookUrl ? (
                <p className="mt-0.5 text-micro text-fg-muted">
                  Legacy token — rotate once to make its URL copyable.
                </p>
              ) : null}
            </div>
            <div className="flex w-full flex-wrap gap-2 pl-12 sm:w-auto sm:shrink-0 sm:justify-end sm:pl-0">
              <Button
                disabled={!svc.webhookUrl}
                onClick={() => void copy(svc)}
                size="sm"
                title={
                  svc.webhookUrl
                    ? "Copy webhook URL"
                    : "Rotate this legacy token once to make its URL copyable"
                }
              >
                <StableCopyLabel copied={copiedId === svc.id} label="Copy webhook" />
              </Button>
              <Button
                disabled={Boolean(busyById[svc.id])}
                onClick={() => editService(svc)}
                size="sm"
              >
                Edit
              </Button>
              <Button
                disabled={Boolean(busyById[svc.id])}
                loading={busyById[svc.id] === "rotate"}
                onClick={() => void rotate(svc)}
                size="sm"
              >
                Rotate token
              </Button>
              <Button
                disabled={Boolean(busyById[svc.id])}
                loading={busyById[svc.id] === "remove"}
                onClick={() => void remove(svc)}
                size="sm"
                variant="danger"
              >
                Delete
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <FormError className="mt-3" message={error} />
      {dialog}
    </>
  );
}
