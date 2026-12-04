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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { AppsSection } from "../components/AppsSection";
import { useConfirm } from "../components/ConfirmDialog";
import { CopyField } from "../components/CopyField";
import {
  Badge,
  EmptyState,
  InlineCode,
  LIST_PANEL,
  PageHeader,
  relativeTime,
  SectionTitle,
} from "../components/DashboardKit";
import { ActivityItem, CopyLine, curlExample, phoneSince } from "../components/DashboardParts";
import { DashboardShell } from "../components/DashboardShell";
import { AppFrame, usesAppFrame } from "../components/dashboard/AppFrame";
import { PhoneStrip } from "../components/dashboard/GetTheApp";
import { UseAsSourceModal } from "../components/dashboard/UseAsSource";
import { McpClientsSection } from "../components/McpClientsSection";
import {
  closeButton,
  primaryButtonSmall,
  rowButton,
  rowDangerButton,
  secondaryButton,
} from "../components/ui";
import { api, isMissingRoute, type OncallMeResponse } from "../lib/api";
import { useSession } from "../lib/auth";
import {
  DashboardContext,
  type DashboardData,
  type OpenPageCount,
  useDashboard,
} from "../lib/dashboard";
import { oauthApi } from "../lib/oauth-api";
import { useModalFocus } from "../ui/focus";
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
    "Configure an integration that sends notifications through this Hark webhook.",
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
  const framed = usesAppFrame(useLocation().pathname);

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
    try {
      const [svc, dev, tokenState, activity, liveActivityState, appState] = await Promise.all([
        api.listServices(),
        api.listDevices(),
        api.listApiTokens(),
        api.listEvents(),
        api.listLiveActivities(),
        api.listApps(),
      ]);
      setServices(svc.services);
      setApps(appState.apps);
      setDevices(dev.devices);
      setApiTokens(tokenState.tokens);
      setEvents(activity.events);
      setLiveActivities(liveActivityState.activities);
    } catch {
      setError("Could not load your dashboard data. Please refresh and try again.");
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
    }
  }, [session, isPending, navigate, refresh, refreshTeams]);

  const inTeams = Array.isArray(teams) && teams.length > 0;
  useEffect(() => {
    if (!session) return;
    const interval = window.setInterval(() => {
      void refreshActivity();
      if (inTeams) void refreshOncall();
    }, 10_000);
    return () => window.clearInterval(interval);
  }, [session, refreshActivity, refreshOncall, inTeams]);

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
            teamOpenPages,
            reportTeamOpenPages,
            refresh,
            refreshActivity,
            refreshOncall,
            refreshTeams,
            refreshDevices,
            refreshApps,
            refreshAgents,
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
      teamOpenPages,
      reportTeamOpenPages,
      refresh,
      refreshActivity,
      refreshOncall,
      refreshTeams,
      refreshDevices,
      refreshApps,
      refreshAgents,
    ],
  );

  // Converted screens render in the new frame from the first frame, before the account has loaded.
  if (framed) {
    return (
      <DashboardContext.Provider value={context}>
        <AppFrame current="Pages" data={context}>
          {context ? <Outlet /> : <TeamPagesPlaceholder />}
        </AppFrame>
      </DashboardContext.Provider>
    );
  }

  if (isPending || !context) {
    return (
      <div className="grid min-h-dvh place-items-center px-6">
        <p className="text-ink-faint" role="status">
          Loading your dashboard…
        </p>
      </div>
    );
  }

  return (
    <DashboardContext.Provider value={context}>
      <DashboardShell>
        {error ? (
          <div
            className="mb-6 rounded-2xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-danger"
            role="alert"
          >
            {error}
          </div>
        ) : null}

        {reveal ? (
          <WebhookReveal
            devices={devices?.filter((device) => device.active) ?? []}
            onDismiss={() => setReveal(null)}
            reveal={reveal}
          />
        ) : null}

        <Outlet />
      </DashboardShell>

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
      <Link className={primaryButtonSmall} to="/dashboard">
        Back to your dashboard
      </Link>
    </div>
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
          <button className={primaryButtonSmall} onClick={createService} type="button">
            New webhook
          </button>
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
        <p className="mt-3 text-[13px] text-ink-faint">
          The API and <InlineCode>harkctl</InlineCode> call a webhook a service.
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
          <Link className={primaryButtonSmall} to="/dashboard/setup/agent">
            Connect an agent
          </Link>
        }
        description="Claude Code, OpenCode, Cursor or any agent can send you notifications, ask for approvals and run Live Activities."
        title="Agents"
      />
      <ConnectAgentSection />
      <McpClientsSection onChange={setMcpClients} />
      <AgentTokens
        tokens={apiTokens}
        onRevoked={(id) =>
          setApiTokens((current) => current?.filter((token) => token.id !== id) ?? current)
        }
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
          <Link className={primaryButtonSmall} to="/dashboard/setup/app?new=1">
            Add an app
          </Link>
        }
        description="Web apps that open in Hark, already signed in. Each gets a private Hark ID, plus only what you choose to share."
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
        <div className="hark-glass flex flex-col rounded-3xl p-5">
          <h3 className="font-medium text-white">MCP server</h3>
          <p className="mt-1 mb-4 flex-1 text-sm text-ink-muted">
            Add this URL as a remote MCP server. Hark asks for your approval here first.
          </p>
          <CopyLine label="MCP server URL" value={mcpUrl} />
        </div>
        <div className="hark-glass flex flex-col rounded-3xl p-5">
          <h3 className="font-medium text-white">Command line</h3>
          <p className="mt-1 mb-4 flex-1 text-sm text-ink-muted">
            Install <InlineCode>harkctl</InlineCode>, then sign in once from your terminal.
          </p>
          <div className="space-y-2">
            <CopyLine label="install command" value="npm install -g harkctl" />
            <CopyLine label="sign-in command" value="harkctl auth login" />
          </div>
        </div>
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
            Created by <InlineCode>harkctl auth login</InlineCode>. Revoke one to sign that agent
            out.
          </>
        }
        id="tokens-heading"
        title="Command-line agents"
      />
      {tokens === null ? <p className="py-4 text-ink-faint">Loading tokens…</p> : null}
      {tokens !== null && activeTokens.length === 0 ? (
        <EmptyState title="No command-line agents yet">
          Run <InlineCode>harkctl auth login</InlineCode> and approve it here, or follow{" "}
          <Link className="hark-link" to="/dashboard/setup/agent">
            the steps
          </Link>
          .
        </EmptyState>
      ) : null}
      {activeTokens.length > 0 ? (
        <ul className={LIST_PANEL}>
          {activeTokens.map((token) => (
            <li key={token.id} className="flex items-center gap-3 py-3.5">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-panel font-mono text-xs text-mint ring-1 ring-white/15">
                ❯_
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-white">{token.name}</p>
                <p className="truncate text-[13px] text-ink-faint" title={token.scopes.join(", ")}>
                  {token.prefix}… · {token.scopes.length}{" "}
                  {token.scopes.length === 1 ? "scope" : "scopes"} · last used{" "}
                  {token.lastUsedAt ? relativeTime(token.lastUsedAt) : "never"}
                  {token.expiresAt
                    ? ` · expires ${new Date(token.expiresAt).toLocaleDateString()}`
                    : ""}
                </p>
              </div>
              <button
                type="button"
                disabled={busyId === token.id}
                onClick={() => void revoke(token)}
                className={`${rowDangerButton} shrink-0`}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="mt-3 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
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
    <section className="hark-glass mb-8 max-w-[56rem] rounded-3xl p-5">
      <div className="mb-1 flex items-center justify-between gap-4">
        <h2 className="text-lg font-medium text-white">
          {reveal.kind === "created"
            ? `“${reveal.service.title}” is ready`
            : `New webhook URL for “${reveal.service.title}”`}
        </h2>
        <button
          type="button"
          onClick={onDismiss}
          className="text-[15px] text-ink-muted transition-colors hover:text-white"
        >
          Done
        </button>
      </div>
      <p className="mb-4 text-sm text-ink-muted">
        This URL is encrypted at rest and remains available from the webhook's copy button.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1 rounded-2xl bg-panel py-1 pr-1 pl-4">
          <CopyField value={reveal.webhookUrl} />
        </div>
        <button
          type="button"
          onClick={copyAgentPrompt}
          className={`${primaryButtonSmall} shrink-0 self-start sm:self-auto`}
        >
          {agentPromptCopied ? "Agent prompt copied" : "Copy agent prompt"}
        </button>
      </div>
    </section>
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
  const [title, setTitle] = useState(service?.title ?? "");
  const [imageUrl, setImageUrl] = useState(service?.imageUrl ?? "");
  const [url, setUrl] = useState(service?.url ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLFormElement>(null);
  useModalFocus(panelRef);

  const close = useCallback(
    (afterClose: () => void = onCancel) => {
      if (closing) return;
      setClosing(true);
      window.setTimeout(afterClose, 120);
    },
    [closing, onCancel],
  );

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = window.requestAnimationFrame(() => titleInputRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [busy, close]);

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
        close(() => onUpdated?.(response.service));
      } else {
        const response = await api.createService(input);
        close(() => onCreated?.(response));
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Could not ${service ? "update" : "create"} the webhook`,
      );
    } finally {
      setBusy(false);
    }
  };

  const inputClass = "hark-field px-3 py-2.5 text-base sm:text-[15px]";

  return (
    <div className={`hark-modal-backdrop ${closing ? "is-closing" : ""}`}>
      {/* Clicking outside closes; the keyboard has the × button and Escape. */}
      <button
        aria-hidden="true"
        className="hark-modal-dismiss"
        disabled={busy}
        onClick={() => close()}
        tabIndex={-1}
        type="button"
      />
      <form
        aria-labelledby="service-form-title"
        aria-modal="true"
        className="hark-modal-panel hark-glass hark-glass-strong"
        onSubmit={submit}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <div className="mb-6 flex items-start justify-between gap-6">
          <div>
            <h2 id="service-form-title" className="text-xl font-medium text-white">
              {service ? "Edit webhook" : "New webhook"}
            </h2>
            <p className="mt-1 text-[15px] text-ink-muted">
              {service ? "Update this webhook's defaults." : "Set the defaults for this webhook."}
            </p>
          </div>
          <button
            aria-label="Close"
            className={closeButton}
            disabled={busy}
            onClick={() => close()}
            type="button"
          >
            ×
          </button>
        </div>
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-sm text-ink-muted">Title (sender name)</span>
            <input
              className={inputClass}
              ref={titleInputRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Acme CRM"
              maxLength={80}
              required
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm text-ink-muted">
              Avatar image URL <span className="font-normal">(optional)</span>
            </span>
            <input
              className={inputClass}
              type="url"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="https://example.com/logo.png"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm text-ink-muted">
              Destination URL <span className="font-normal">(optional, opened on tap)</span>
            </span>
            <input
              className={inputClass}
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/dashboard"
            />
            <span className="mt-1.5 block text-[13px] text-ink-faint">
              Supports web URLs, app deep links, and shortcuts://run-shortcut URLs.
            </span>
          </label>
        </div>
        {service && !service.oncallGroup && onUseAsSource ? (
          <p className="mt-5 rounded-2xl bg-panel px-4 py-3 text-sm text-pretty text-ink-muted">
            This webhook notifies only you. To have it page whoever is on call in a team instead,{" "}
            <button
              className="text-white underline underline-offset-4"
              disabled={busy}
              onClick={() => close(onUseAsSource)}
              type="button"
            >
              use it as a source
            </button>
            .
          </p>
        ) : null}
        {service?.oncallGroup ? (
          <p className="mt-5 rounded-2xl bg-panel px-4 py-3 text-sm text-pretty text-ink-muted">
            This is a source: what arrives pages {service.oncallGroup.name} in{" "}
            {service.oncallGroup.teamName}.
          </p>
        ) : null}
        {error ? (
          <p className="mt-3 text-sm text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => close()} className={secondaryButton}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || title.trim().length === 0}
            className={primaryButtonSmall}
          >
            {busy
              ? service
                ? "Saving…"
                : "Creating…"
              : service
                ? "Save changes"
                : "Create webhook"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Devices({ devices, onRemoved }: { devices: DeviceDto[] | null; onRemoved: () => void }) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  const remove = async (device: DeviceDto) => {
    const confirmed = await confirm({
      title: "Remove iPhone",
      message: `Remove ${device.deviceName ?? "this iPhone"} from Hark? It stops receiving notifications until it signs in from the app again.`,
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
      {devices === null ? <p className="py-4 text-ink-faint">Loading devices…</p> : null}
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
                <p className="flex items-center gap-2 font-medium text-white">
                  <span className="truncate">{device.deviceName ?? "iPhone"}</span>
                  {device.active ? (
                    <Badge tone="ok">Active</Badge>
                  ) : (
                    <Badge tone="outline">Inactive</Badge>
                  )}
                </p>
                <p className="truncate font-mono text-xs text-ink-faint">{device.id}</p>
                <p className="mt-0.5 text-[13px] text-ink-faint">
                  {device.liveActivitiesCapable
                    ? `Live Activities ready · ${device.liveActivityTokenEnvironment} · refreshed ${new Date(
                        device.liveActivityTokenUpdatedAt ?? device.lastSeenAt,
                      ).toLocaleString()}`
                    : "Live Activities token not registered"}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(device.id)}
                  className={rowButton}
                >
                  Copy ID
                </button>
                <button
                  type="button"
                  disabled={busyId === device.id}
                  onClick={() => void remove(device)}
                  className={rowDangerButton}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="mt-3 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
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
              <p className="truncate font-medium text-white">{activity.props.title}</p>
              <p className="truncate text-sm text-ink-muted">{activity.props.status}</p>
            </div>
            <p className="shrink-0 font-mono text-xs text-ink-faint">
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
          <button type="button" onClick={() => void onRefresh()} className={rowButton}>
            Refresh
          </button>
        }
        hint="The latest requests to your webhooks, and whether an iPhone got them."
        id="activity-heading"
        title="Deliveries"
      />
      {events === null ? <p className="py-4 text-ink-faint">Loading deliveries…</p> : null}
      {events?.length === 0 ? (
        <EmptyState title="No requests yet">
          A request shows up here the moment a webhook receives it.{" "}
          <Link className="hark-link" to="/dashboard/setup/webhook">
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
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();

  if (services === null) {
    return <p className="py-4 text-ink-faint">Loading webhooks…</p>;
  }
  if (services.length === 0) {
    return (
      <EmptyState title="No webhooks yet">
        A webhook is a secret URL you can POST to from CI, a cron job or anything else.{" "}
        <Link className="hark-link" to="/dashboard/setup/webhook">
          Create your first one
        </Link>{" "}
        and send it a request.
      </EmptyState>
    );
  }

  const rotate = async (svc: ServiceDto) => {
    const confirmed = await confirm({
      title: "Rotate webhook token",
      message: `Rotate the webhook token for “${svc.title}”? The old URL stops working immediately.`,
      confirmLabel: "Rotate token",
    });
    if (!confirmed) return;
    setBusyId(svc.id);
    try {
      revealRotated(await api.rotateServiceToken(svc.id));
    } finally {
      setBusyId(null);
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
    setBusyId(svc.id);
    try {
      await api.deleteService(svc.id);
      void refresh();
    } finally {
      setBusyId(null);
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
          <li key={svc.id} className="flex flex-wrap items-center gap-x-3 gap-y-2.5 py-3.5">
            {svc.imageUrl ? (
              <img
                src={svc.imageUrl}
                alt=""
                className="size-9 shrink-0 rounded-full object-cover ring-1 ring-white/15"
              />
            ) : (
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white text-sm font-medium text-green">
                {svc.title.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-white">{svc.title}</p>
              {svc.oncallGroup ? (
                <p className="truncate text-[13px] text-ink-faint">
                  A source: pages {svc.oncallGroup.name} in {svc.oncallGroup.teamName} ·{" "}
                  <Link
                    className="hark-link"
                    to={`/dashboard/teams/${encodeURIComponent(svc.oncallGroup.teamId)}/sources/${svc.id}`}
                  >
                    open the source
                  </Link>
                </p>
              ) : (
                <p className="truncate text-[13px] text-ink-faint">
                  {svc.url ?? "No destination URL"} · created{" "}
                  {new Date(svc.createdAt).toLocaleDateString()}
                </p>
              )}
            </div>
            <div className="flex w-full flex-wrap gap-2 pl-12 sm:w-auto sm:shrink-0 sm:justify-end sm:pl-0">
              <button
                type="button"
                disabled={!svc.webhookUrl}
                title={
                  svc.webhookUrl
                    ? "Copy webhook URL"
                    : "Rotate this legacy token once to make its URL copyable"
                }
                onClick={() => void copy(svc)}
                className={rowButton}
              >
                {copiedId === svc.id ? "Copied" : "Copy webhook"}
              </button>
              <button
                type="button"
                disabled={busyId === svc.id}
                onClick={() => editService(svc)}
                className={rowButton}
              >
                Edit
              </button>

              <button
                type="button"
                disabled={busyId === svc.id}
                onClick={() => void rotate(svc)}
                className={rowButton}
              >
                Rotate token
              </button>
              <button
                type="button"
                disabled={busyId === svc.id}
                onClick={() => void remove(svc)}
                className={rowDangerButton}
              >
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
      {dialog}
    </>
  );
}
