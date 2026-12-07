import type {
  OncallGroupDto,
  ServiceDto,
  ServiceReceivedDto,
  WebhookResponse,
} from "@hark/contracts";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useConfirm } from "../../components/ConfirmDialog";
import {
  errorMessage,
  InlineCode,
  PageHeader,
  relativeTime,
  SectionTitle,
} from "../../components/DashboardKit";
import { fullTime } from "../../components/dashboard/pages";
import { FORMAT_NAMES, ToolSteps } from "../../components/dashboard/SourceTools";
import { ApiRequestError, api } from "../../lib/api";
import { useDashboard, usePoll } from "../../lib/dashboard";
import { shortRelativeTime } from "../../lib/format";
import { useTeam } from "../../lib/teams";
import {
  Avatar,
  Badge,
  Button,
  buttonStyles,
  CodeBlock,
  CopyField,
  Dialog,
  DialogFooter,
  EmptyState,
  Field,
  FormError,
  Input,
  Select,
  StatusDot,
  Table,
  TableCell,
  type TableColumn,
  TableRow,
  TableSkeleton,
  type Tone,
} from "../../ui";

const PANEL = "rounded-card border border-edge bg-band/40 p-4 sm:p-5";

const SOURCE_COLUMNS: TableColumn[] = [
  { key: "name", header: "Name" },
  { key: "group", header: "Group", width: 152, wide: true },
  { key: "last", header: "Last received", width: 244, wide: true },
  { key: "owner", header: "Owner", width: 152, wide: true },
  { key: "action", header: "Actions", width: 84, align: "end", quiet: true },
];

// At lg (1024–1279px) step Group (2) and Owner (4) to xl so Name always keeps generous width.
const SOURCE_TABLE_CLASS = [
  "lg:max-xl:[&_table]:min-w-[528px]",
  "max-xl:[&_col:nth-child(2)]:hidden max-xl:[&_th:nth-child(2)]:hidden max-xl:[&_td:nth-child(2)]:hidden",
  "max-xl:[&_col:nth-child(4)]:hidden max-xl:[&_th:nth-child(4)]:hidden max-xl:[&_td:nth-child(4)]:hidden",
].join(" ");

const RECEIVED_COLUMNS: TableColumn[] = [
  { key: "title", header: "Alert" },
  { key: "format", header: "Format", width: 152, wide: true },
  { key: "outcome", header: "Outcome", width: 140, wide: true },
  { key: "when", header: "Received", width: 88, wide: true, align: "end" },
  { key: "page", header: "Page", width: 92, align: "end", quiet: true },
];

const RECEIVED_TABLE_CLASS =
  "lg:max-xl:[&_table]:min-w-[520px] max-xl:[&_col:nth-child(2)]:hidden max-xl:[&_th:nth-child(2)]:hidden max-xl:[&_td:nth-child(2)]:hidden";

/** The team's sources, kept fresh while a Sources screen is open. */
function useTeamSources(teamId: string) {
  const [sources, setSources] = useState<ServiceDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setSources((await api.listTeamServices(teamId)).services);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Could not load this team's sources"));
    }
  }, [teamId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  usePoll(reload, true, 5000);
  return { sources, error, reload };
}

/** What a request did, in a few words. */
function receivedSummary(received: Pick<ServiceReceivedDto, "action" | "outcome">): string {
  const { action, outcome } = received;
  if (outcome === "failed") return "Failed";
  if (outcome === "processing") return "Processing";
  if (action === "trigger") {
    if (outcome === "paged") return "Opened a page";
    if (outcome === "merged") return "Merged into the open page";
  }
  if (action === "resolve") {
    return outcome === "resolved"
      ? "Resolved the page"
      : "A recovery, with nothing open to resolve";
  }
  if (outcome === "ignored") return "Ignored";
  if (outcome === "no_devices") return "No iPhone to notify";
  return "Notified its owner";
}

/** Short label for the compact outcome badge inside table rows. */
function receivedBadgeLabel(received: Pick<ServiceReceivedDto, "action" | "outcome">): string {
  const { action, outcome } = received;
  if (outcome === "failed") return "Failed";
  if (outcome === "processing") return "Processing";
  if (action === "trigger") {
    if (outcome === "paged") return "Paged";
    if (outcome === "merged") return "Merged";
  }
  if (action === "resolve") {
    return outcome === "resolved" ? "Resolved" : "No open page";
  }
  if (outcome === "ignored") return "Ignored";
  if (outcome === "no_devices") return "No iPhone";
  return "Notified";
}

/** Status dot tone for a received webhook request. */
function receivedTone(received: Pick<ServiceReceivedDto, "action" | "outcome">): Tone {
  const { action, outcome } = received;
  if (outcome === "failed") return "critical";
  if (outcome === "processing") return "warning";
  if (action === "trigger") {
    if (outcome === "paged") return "critical";
    if (outcome === "merged") return "warning";
  }
  if (action === "resolve") return outcome === "resolved" ? "ok" : "neutral";
  if (outcome === "no_devices") return "warning";
  return "neutral";
}

const formatName = (format: string) => FORMAT_NAMES[format] ?? format;

/** Quiet inline indicator while the page polls for incoming webhook requests. */
function ListeningLine({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p className={`flex items-center gap-2 text-small text-fg-muted ${className}`} role="status">
      <StatusDot className="shimmer" tone="ok" />
      {children}
    </p>
  );
}

/**
 * `/dashboard/teams/:teamId/sources`: where the team's pages come from. A
 * source is one address that takes alerts from any tool and pages one
 * on-call group. The CLI, agents and the API can also page a group without
 * a source; those are listed underneath.
 */
export function TeamSources() {
  const team = useTeam();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { sources, error, reload } = useTeamSources(team.team.id);
  const [creating, setCreating] = useState(false);
  const [suggested, setSuggested] = useState<string | null>(null);
  const groups = team.groups;
  const wantsNew = params.get("new") === "1";
  const hasGroups = (groups?.length ?? 0) > 0;

  useEffect(() => {
    if (!wantsNew) return;
    if (hasGroups) {
      setSuggested(params.get("group"));
      setCreating(true);
    }
    if (groups !== null) setParams({}, { replace: true });
  }, [wantsNew, hasGroups, groups, params, setParams]);

  return (
    <div>
      <PageHeader
        actions={
          hasGroups && (sources?.length ?? 0) > 0 ? (
            <Button onClick={() => setCreating(true)} variant="primary">
              New source
            </Button>
          ) : null
        }
        description="Where pages come from. A source is one address for a monitoring tool or a script: what arrives there pages a group, and a recovery resolves the page."
        title="Sources"
      />

      {(groups === null && !team.error) || (hasGroups && sources === null && !error) ? (
        <Table className={SOURCE_TABLE_CLASS} columns={SOURCE_COLUMNS} label="Sources" rows={3}>
          <TableSkeleton columns={SOURCE_COLUMNS} rows={3} />
        </Table>
      ) : null}

      {groups === null && team.error ? (
        <p className="py-3 text-small text-fg-muted">
          On-call groups couldn't be loaded.{" "}
          <button className="link" onClick={() => void team.refreshGroups()} type="button">
            Try again
          </button>
        </p>
      ) : null}

      {hasGroups && sources === null && error ? (
        <p className="py-3 text-small text-fg-muted">
          Sources couldn't be loaded.{" "}
          <button className="link" onClick={() => void reload()} type="button">
            Try again
          </button>
        </p>
      ) : null}

      {groups?.length === 0 ? (
        <EmptyState
          description={
            team.manage ? (
              <>
                <Link className="link" to={`${team.base}/oncall?new=1`}>
                  Set up a rotation
                </Link>{" "}
                first. Then come back here to point your tools at it.
              </>
            ) : (
              "A team admin sets up the rotation first. Then sources can page it."
            )
          }
          title="A source needs someone to page"
        />
      ) : null}

      {hasGroups && sources?.length === 0 ? (
        <EmptyState
          action={
            <Button onClick={() => setCreating(true)} variant="primary">
              Create a source
            </Button>
          }
          description={
            <>
              Create one and you get an address to paste into Grafana, Alertmanager, Datadog,
              Sentry, CloudWatch or anything that can send a request. Sidetone works out which tool
              is talking.{" "}
              <a className="link" href="/docs#oncall-sources" rel="noopener" target="_blank">
                How sources work
              </a>
            </>
          }
          title="No sources yet"
        />
      ) : null}

      {sources && sources.length > 0 ? (
        <Table
          className={SOURCE_TABLE_CLASS}
          columns={SOURCE_COLUMNS}
          label="Sources"
          rows={sources.length}
        >
          {sources.map((source) => {
            const to = `${team.base}/sources/${source.id}`;
            return (
              <SourceRow key={source.id} onOpen={() => navigate(to)} source={source} to={to} />
            );
          })}
        </Table>
      ) : null}
      <FormError className="mt-3" message={error ?? team.error} />

      {groups && groups.length > 0 ? <WithoutASource groups={groups} /> : null}

      {creating && groups ? (
        <SourceModal
          groups={groups}
          onClose={() => setCreating(false)}
          onSaved={(source) => navigate(`${team.base}/sources/${source.id}`)}
          source={null}
          suggestedGroupId={suggested}
        />
      ) : null}
    </div>
  );
}

function SourceRow({ source, to, onOpen }: { source: ServiceDto; to: string; onOpen: () => void }) {
  const last = source.lastReceived ?? null;
  const groupName = source.oncallGroup?.name ?? "a group";
  return (
    <TableRow onOpen={onOpen}>
      <TableCell>
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={source.title} shape="square" size="sm" />
          <div className="min-w-0 flex-1">
            <Link className="block truncate font-medium text-fg" to={to}>
              {source.title}
            </Link>
            <p className="flex min-w-0 items-center gap-1.5 text-small text-fg-muted lg:hidden">
              {last ? <StatusDot tone={receivedTone(last)} /> : null}
              <span className="truncate">
                Pages {groupName}
                {last
                  ? ` · ${formatName(last.format)}: ${receivedSummary(last).toLowerCase()}`
                  : " · Nothing received yet"}
              </span>
            </p>
            <p className="hidden truncate text-small text-fg-muted lg:block xl:hidden">
              Pages {groupName}
            </p>
          </div>
        </div>
      </TableCell>
      <TableCell className="text-fg-muted" wide>
        <span className="block truncate">{groupName}</span>
      </TableCell>
      <TableCell wide>
        {last ? (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <Badge className="min-w-0 max-w-full overflow-hidden" tone={receivedTone(last)}>
                <span className="truncate">{formatName(last.format)}</span>
              </Badge>
              <time
                className="shrink-0 text-small text-fg-muted tabular-nums"
                dateTime={last.at}
                title={fullTime(last.at)}
              >
                {shortRelativeTime(last.at)}
              </time>
            </span>
            <span className="truncate text-micro text-fg-muted">{receivedSummary(last)}</span>
          </div>
        ) : (
          <span className="text-small text-fg-muted">Nothing received yet</span>
        )}
      </TableCell>
      <TableCell className="text-fg-muted" wide>
        {source.owner ? (
          <span className="flex min-w-0 items-center gap-2">
            <Avatar name={source.owner.name} size="xs" />
            <span className="truncate">{source.owner.name}</span>
          </span>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell align="end">
        <Link className={buttonStyles({ variant: "ghost", size: "sm" })} to={to}>
          Open
        </Link>
      </TableCell>
    </TableRow>
  );
}

/** Name and group for a new source, or an existing one. */
function SourceModal({
  source,
  groups,
  suggestedGroupId,
  onClose,
  onSaved,
}: {
  source: ServiceDto | null;
  groups: OncallGroupDto[];
  suggestedGroupId?: string | null;
  onClose: () => void;
  onSaved: (source: ServiceDto) => void;
}) {
  const { refresh } = useDashboard();
  const nameId = useId();
  const pagesId = useId();
  const [title, setTitle] = useState(source?.title ?? "Monitoring");
  const [groupId, setGroupId] = useState(
    source?.oncallGroup?.id ??
      groups.find((group) => group.id === suggestedGroupId)?.id ??
      groups[0]?.id ??
      "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const input = { title: title.trim(), oncallGroupId: groupId };
      const saved = source
        ? (await api.updateService(source.id, input)).service
        : (await api.createService(input)).service;
      void refresh();
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err, `Could not ${source ? "save" : "create"} the source`));
      setBusy(false);
    }
  };

  return (
    <Dialog
      busy={busy}
      description={
        source
          ? undefined
          : "You get one address. Paste it into your tool and Sidetone works out the rest."
      }
      onClose={onClose}
      open
      title={source ? `Edit ${source.title}` : "New source"}
    >
      <form onSubmit={submit}>
        <div className="space-y-4">
          <Field
            hint="Shown on every page it opens, as where the page came from."
            htmlFor={nameId}
            label="Name"
          >
            <Input
              data-autofocus
              id={nameId}
              maxLength={80}
              onChange={(event) => setTitle(event.target.value)}
              required
              value={title}
            />
          </Field>
          <Field htmlFor={pagesId} hint="Whoever is on call in this group is paged." label="Pages">
            <Select
              className="w-full"
              id={pagesId}
              onChange={(event) => setGroupId(event.target.value)}
              value={groupId}
            >
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                  {group.current ? ` (${group.current.person.name} is on call)` : ""}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <FormError className="mt-3" message={error} />
        <DialogFooter className="mt-6">
          <Button disabled={busy} onClick={onClose} variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={title.trim().length === 0 || !groupId}
            loading={busy}
            type="submit"
            variant="primary"
          >
            {source ? "Save" : "Create source"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

type TestState =
  | { stage: "idle" }
  | { stage: "sending" }
  | { stage: "sent"; answer: Extract<WebhookResponse, { ok: true }> }
  | {
      stage: "done";
      answer: Extract<WebhookResponse, { ok: true }>;
      resolved: boolean;
      recoveryError?: string;
    }
  | { stage: "error"; message: string };

const TEST_KEY = "hark-dashboard-test";

/**
 * `/dashboard/teams/:teamId/sources/:serviceId`: one source. Its address,
 * where that goes in each tool, and what Sidetone has received on it, updated
 * while you watch. The address and the requests are for the source's owner
 * and the team's admins; other members see when it last received something.
 */
export function TeamSourceDetail() {
  const team = useTeam();
  const navigate = useNavigate();
  const { serviceId = "" } = useParams();
  const { refresh } = useDashboard();
  const { sources, error: listError, reload } = useTeamSources(team.team.id);
  const { confirm, dialog } = useConfirm();
  const [received, setReceived] = useState<ServiceReceivedDto[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rotated, setRotated] = useState<string | null>(null);
  const [test, setTest] = useState<TestState>({ stage: "idle" });
  // Datadog's custom payload lives in the contracts package; it is loaded here rather than
  // imported at the top, which would put the package's validation code in the first bundle.
  const [datadogPayload, setDatadogPayload] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void import("@hark/contracts").then((contracts) => {
      if (!cancelled) setDatadogPayload(contracts.DATADOG_PAYLOAD_TEMPLATE);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const source = sources?.find((item) => item.id === serviceId) ?? null;
  const manageable = source?.manageable === true;
  const url = rotated ?? source?.webhookUrl ?? null;
  const back = { to: `${team.base}/sources`, label: "Sources" };

  const loadReceived = useCallback(async () => {
    try {
      const next = (await api.listServiceReceived(serviceId, 20)).received;
      setReceived(next);
      return next;
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.status === 404)) {
        setReceived((current) => current ?? []);
      }
      return null;
    }
  }, [serviceId]);

  useEffect(() => {
    if (manageable) void loadReceived();
  }, [manageable, loadReceived]);
  usePoll(loadReceived, manageable, 2500);

  // Tracks whether this view is still mounted so local UI updates stop after navigating away.
  // The recovery POST itself still runs so a test page isn't left open.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  if (sources === null) {
    if (listError) {
      return (
        <div>
          <PageHeader back={back} title="Could not load source" />
          <p className="text-small text-critical-fg" role="alert">
            {listError}{" "}
            <button className="link" onClick={() => void reload()} type="button">
              Try again
            </button>
          </p>
        </div>
      );
    }
    return (
      <p className="py-4 text-small text-fg-muted" role="status">
        Loading source…
      </p>
    );
  }
  if (!source) {
    return (
      <PageHeader
        back={back}
        description="It may have been deleted, or it no longer pages a group in this team."
        title="Source not found"
      />
    );
  }

  const group = team.groups?.find((item) => item.id === source.oncallGroup?.id) ?? null;
  const onCall = group?.current?.person.name ?? null;

  const act = async (work: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err, failure));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    const confirmed = await confirm({
      title: "Get a new address",
      message: `${source.title} gets a new address and the old one stops working at once. Paste the new one into every tool that sends here.`,
      confirmLabel: "Get a new address",
    });
    if (!confirmed) return;
    await act(async () => {
      setRotated((await api.rotateServiceToken(source.id)).webhookUrl);
      void reload();
    }, "Could not get a new address");
  };

  const makePersonal = async () => {
    const confirmed = await confirm({
      title: "Stop paging the team",
      message: `${source.title} keeps its address but stops paging ${source.oncallGroup?.name ?? "the group"}. What arrives there notifies only ${source.owner?.name ?? "its owner"}, as a personal webhook.`,
      confirmLabel: "Stop paging",
    });
    if (!confirmed) return;
    await act(async () => {
      await api.updateService(source.id, { oncallGroupId: null });
      void refresh();
      navigate(`${team.base}/sources`, { replace: true });
    }, "Could not change this source");
  };

  const remove = async () => {
    const confirmed = await confirm({
      title: "Delete source",
      message: `Delete ${source.title}? Its address stops working at once, so the tools that send there start getting errors.`,
      confirmLabel: "Delete source",
      destructive: true,
    });
    if (!confirmed) return;
    await act(async () => {
      await api.deleteService(source.id);
      void refresh();
      navigate(`${team.base}/sources`, { replace: true });
    }, "Could not delete this source");
  };

  const sendTest = async () => {
    if (!url) return;
    const path = new URL(url).pathname;
    const post = async (body: Record<string, string>, keepalive = false) => {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        keepalive,
      });
      return (await response.json().catch(() => null)) as WebhookResponse | null;
    };
    setTest({ stage: "sending" });
    let answer: Extract<WebhookResponse, { ok: true }> | null = null;
    try {
      const trigger = await post({
        title: "Test alert",
        body: "Sent from the Sidetone dashboard.",
        urgency: "low",
        dedupKey: TEST_KEY,
      });
      if (!trigger?.ok) {
        if (alive.current) {
          setTest({
            stage: "error",
            message: trigger?.error ?? "The source didn't accept the test.",
          });
        }
        return;
      }
      answer = trigger;
      if (alive.current) {
        setTest({ stage: "sent", answer });
        await loadReceived();
      }
      void team.refreshPages();
      // Leave the page open long enough to see it, then always send the recovery — even if the
      // viewer navigated away — so the test doesn't leave an orphaned open page behind.
      await new Promise((resolve) => window.setTimeout(resolve, 4000));
      const recovery = await post(
        {
          title: "Test alert",
          body: "Test finished.",
          action: "resolve",
          dedupKey: TEST_KEY,
        },
        true,
      );
      void team.refreshPages();
      if (!alive.current) return;
      if (!recovery?.ok) {
        setTest({
          stage: "done",
          answer,
          resolved: false,
          recoveryError: recovery?.error ?? "the recovery request wasn't accepted",
        });
      } else {
        setTest({ stage: "done", answer, resolved: Boolean(recovery.resolved) });
      }
      await loadReceived();
    } catch {
      if (!alive.current) return;
      if (answer) {
        setTest({
          stage: "done",
          answer,
          resolved: false,
          recoveryError: "the recovery request didn't go through",
        });
      } else {
        setTest({ stage: "error", message: "The test request didn't go through." });
      }
    }
  };

  const latest = received?.[0] ?? null;
  const testing = test.stage === "sending" || test.stage === "sent";

  return (
    <div>
      <PageHeader
        actions={
          manageable ? (
            <Button onClick={() => setEditing(true)} variant="secondary">
              Edit
            </Button>
          ) : null
        }
        back={back}
        description={
          <>
            Pages{" "}
            {source.oncallGroup ? (
              <Link className="link" to={`${team.base}/oncall/${source.oncallGroup.id}`}>
                {source.oncallGroup.name}
              </Link>
            ) : (
              "a group"
            )}
            {onCall ? `, where ${onCall} is on call` : ""}
            {source.owner ? `. Made by ${source.owner.name}.` : "."}
          </>
        }
        title={source.title}
      />
      <FormError className="mb-4" message={error ?? listError} />

      {manageable ? (
        <div className="space-y-6">
          <section aria-labelledby="address-title" className={PANEL}>
            <SectionTitle
              hint="Anyone with this address can page the group, so treat it like a password."
              id="address-title"
              title="Address"
            />
            {url ? (
              <CopyField value={url} />
            ) : (
              <p className="text-small text-fg-muted">
                This source was made before Sidetone could show addresses again. Get a new address
                below to see it.
              </p>
            )}
            {rotated ? (
              <p className="mt-2 text-small text-ok-fg" role="status">
                This is the new address. The old one no longer works.
              </p>
            ) : null}
          </section>

          {url ? (
            <section aria-labelledby="tools-title" className={PANEL}>
              <SectionTitle
                hint="The same address works for every tool. Pick yours for the three steps."
                id="tools-title"
                title="Where the address goes"
              />
              <ToolSteps datadogPayload={datadogPayload} url={url} />
              <p className="mt-4 border-t border-edge pt-3 text-small text-pretty text-fg-muted">
                Critical and error alerts ring like any page. Warnings and informational alerts
                arrive once, quietly, as low urgency, and so does a tool's own test.{" "}
                <a className="link" href="/docs#oncall-sources" rel="noopener" target="_blank">
                  How Sidetone reads each tool
                </a>
              </p>
            </section>
          ) : null}

          <section aria-labelledby="received-title" className="border-t border-edge pt-6">
            <SectionTitle
              action={
                url ? (
                  <Button
                    loading={testing}
                    onClick={() => void sendTest()}
                    size="sm"
                    variant="secondary"
                  >
                    Send a test alert
                  </Button>
                ) : null
              }
              hint={
                url
                  ? `A test alert is one quiet alert to whoever is on call${onCall ? ` (${onCall})` : ""}. It doesn't ring, and it resolves itself.`
                  : undefined
              }
              id="received-title"
              title="What Sidetone has received"
            />
            <TestResult base={team.base} test={test} />
            {received === null ? (
              <Table
                className={RECEIVED_TABLE_CLASS}
                columns={RECEIVED_COLUMNS}
                label="Received requests"
                rows={3}
              >
                <TableSkeleton columns={RECEIVED_COLUMNS} rows={3} />
              </Table>
            ) : received.length === 0 ? (
              <div className={PANEL}>
                <ListeningLine>Listening for the first request…</ListeningLine>
              </div>
            ) : (
              <>
                {latest ? (
                  <p className="mb-3 text-small text-pretty text-fg-muted" role="status">
                    Sidetone recognised the last request as{" "}
                    <span className="font-medium text-fg">{formatName(latest.format)}</span>:{" "}
                    {receivedSummary(latest).toLowerCase()}.
                  </p>
                ) : null}
                <Table
                  className={RECEIVED_TABLE_CLASS}
                  columns={RECEIVED_COLUMNS}
                  label="Received requests"
                  rows={received.length}
                >
                  {received.map((item) => (
                    <ReceivedRow
                      base={team.base}
                      item={item}
                      key={item.id}
                      onOpen={
                        item.pageId
                          ? () => navigate(`${team.base}/pages/${item.pageId}`)
                          : undefined
                      }
                    />
                  ))}
                </Table>
                <ListeningLine className="mt-3">Listening for more…</ListeningLine>
              </>
            )}
          </section>

          <section aria-label="Change this source" className="border-t border-edge pt-6">
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => void rotate()} variant="secondary">
                Get a new address
              </Button>
              <Button disabled={busy} onClick={() => void makePersonal()} variant="secondary">
                Stop paging the team
              </Button>
              <Button disabled={busy} onClick={() => void remove()} variant="danger">
                Delete source
              </Button>
            </div>
          </section>
        </div>
      ) : (
        <section className={PANEL}>
          <p className="text-body text-pretty text-fg">
            {source.lastReceived
              ? `Last received ${relativeTime(source.lastReceived.at)}: ${formatName(source.lastReceived.format)}, ${receivedSummary(source.lastReceived).toLowerCase()}.`
              : "Nothing has been received here yet."}
          </p>
          <p className="mt-2 text-small text-pretty text-fg-muted">
            The address and the list of requests are for {source.owner?.name ?? "the owner"} and the
            team's owner and admins, because the address is all a tool needs to page the group.
          </p>
        </section>
      )}

      {editing && team.groups ? (
        <SourceModal
          groups={team.groups}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void reload();
          }}
          source={source}
        />
      ) : null}
      {dialog}
    </div>
  );
}

function TestResult({ test, base }: { test: TestState; base: string }) {
  if (test.stage === "idle" || test.stage === "sending") return null;
  if (test.stage === "error") {
    return <FormError className="mb-3" message={test.message} />;
  }
  const { answer } = test;
  return (
    <p
      className="mb-3 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-small text-pretty text-fg"
      role="status"
    >
      <StatusDot
        className="mr-0.5"
        tone={test.stage === "done" && !test.recoveryError ? "ok" : "warning"}
      />
      <span>Test alert received{answer.format ? ` as ${formatName(answer.format)}` : ""}.</span>
      {answer.pageId ? (
        <span>
          It {answer.deduplicated ? "merged into" : "opened"}{" "}
          <Link className="link" to={`${base}/pages/${answer.pageId}`}>
            a low urgency page
          </Link>
          {test.stage === "done"
            ? test.recoveryError
              ? `, but automatic recovery failed (${test.recoveryError}). Resolve it from the page.`
              : test.resolved
                ? ", and the recovery resolved it."
                : ". The recovery found nothing open: someone resolved it first."
            : ". Resolving it in a moment…"}
        </span>
      ) : null}
    </p>
  );
}

function ReceivedRow({
  item,
  base,
  onOpen,
}: {
  item: ServiceReceivedDto;
  base: string;
  onOpen?: () => void;
}) {
  const summary = receivedSummary(item);
  const tone = receivedTone(item);
  return (
    <TableRow onOpen={onOpen}>
      <TableCell>
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-medium text-fg">{item.title || "Untitled"}</span>
          {item.test ? <Badge dot={false}>Test</Badge> : null}
        </div>
        <p className="flex min-w-0 items-center gap-1.5 text-small text-fg-muted">
          <span className="flex shrink-0 items-center gap-1.5 xl:hidden">
            <StatusDot className="lg:hidden" tone={tone} />
            {formatName(item.format)} ·
          </span>
          <span className="truncate">{summary}</span>
        </p>
      </TableCell>
      <TableCell className="text-fg-muted" wide>
        <span className="block truncate">{formatName(item.format)}</span>
      </TableCell>
      <TableCell wide>
        <Badge tone={tone}>{receivedBadgeLabel(item)}</Badge>
      </TableCell>
      <TableCell align="end" className="text-fg-muted" wide>
        <time
          className="whitespace-nowrap tabular-nums"
          dateTime={item.at}
          title={fullTime(item.at)}
        >
          {shortRelativeTime(item.at)}
        </time>
      </TableCell>
      <TableCell align="end">
        {item.pageId ? (
          <Link className="link text-small whitespace-nowrap" to={`${base}/pages/${item.pageId}`}>
            Open page
          </Link>
        ) : (
          <span className="text-small text-fg-disabled">—</span>
        )}
      </TableCell>
    </TableRow>
  );
}

/** The CLI, an agent and the API page a group directly, with no source in between. */
function WithoutASource({ groups }: { groups: OncallGroupDto[] }) {
  const [groupId, setGroupId] = useState(groups[0]?.id ?? "");
  const group = groups.find((item) => item.id === groupId) ?? groups[0];
  if (!group) return null;
  const apiCall = [
    `curl -X POST ${window.location.origin}/api/agent/oncall/${group.id}/pages \\`,
    `  -H "Authorization: Bearer $HARK_TOKEN" \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -d '{ "title": "API error rate above 20%", "dedupKey": "api-5xx" }'`,
  ].join("\n");
  return (
    <section aria-labelledby="direct-title" className="mt-9 border-t border-edge pt-7">
      <SectionTitle
        action={
          groups.length > 1 ? (
            <Select
              aria-label="Group to page"
              className="w-52"
              onChange={(event) => setGroupId(event.target.value)}
              size="sm"
              value={group.id}
            >
              {groups.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          ) : null
        }
        hint={`From a terminal, an agent or your own code. These page ${group.name} directly.`}
        id="direct-title"
        title="Page without a source"
      />
      <div className="grid gap-4 xl:grid-cols-3">
        <DirectCard
          summary={
            <>
              Install <InlineCode>sidetone</InlineCode> and sign in once.
            </>
          }
          title="The command line"
        >
          <div className="space-y-3">
            <CopyField label="Install" value="npm install -g sidetone && sidetone auth login" />
            <CopyField
              label="Page"
              value={`sidetone page ${group.id} "API error rate above 20%" --dedup-key api-5xx`}
            />
          </div>
        </DirectCard>
        <DirectCard
          summary="Any agent with the Sidetone MCP server can raise and resolve pages. Only people can acknowledge."
          title="An agent"
        >
          <div className="space-y-3">
            <CopyField label="MCP server URL" value={`${window.location.origin}/mcp`} />
            <CopyField
              label="Prompt"
              value={`If the deploy fails, page the on-call group ${group.id} with Sidetone. Use a short title and a dedup key.`}
            />
          </div>
        </DirectCard>
        <DirectCard
          summary={
            <>
              Use an agent token with the <InlineCode>oncall:write</InlineCode> scope.
            </>
          }
          title="The API"
        >
          <CodeBlock code={apiCall} label="cURL" />
        </DirectCard>
      </div>
    </section>
  );
}

function DirectCard({
  title,
  summary,
  children,
}: {
  title: string;
  summary: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <article className={`${PANEL} flex min-w-0 flex-col`}>
      <h3 className="text-body font-medium text-fg">{title}</h3>
      <p className="mt-1 mb-4 text-small text-pretty text-fg-muted">{summary}</p>
      <div className="mt-auto min-w-0">{children}</div>
    </article>
  );
}
