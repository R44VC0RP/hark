import type {
  OncallGroupDto,
  ServiceDto,
  ServiceReceivedDto,
  WebhookResponse,
} from "@hark/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { CodeBlock } from "../../components/CodeBlock";
import { useConfirm } from "../../components/ConfirmDialog";
import {
  Badge,
  EmptyState,
  ErrorText,
  errorMessage,
  Field,
  INPUT,
  InlineCode,
  LIST_PANEL,
  Modal,
  PageHeader,
  relativeTime,
  SectionTitle,
  Select,
} from "../../components/DashboardKit";
import { CopyLine } from "../../components/DashboardParts";
import { Listening } from "../../components/dashboard/GetTheApp";
import { fullTime } from "../../components/dashboard/pages";
import { FORMAT_NAMES, ToolSteps } from "../../components/dashboard/SourceTools";
import {
  primaryButtonSmall,
  rowButton,
  rowDangerButton,
  secondaryButton,
} from "../../components/ui";
import { ApiRequestError, api } from "../../lib/api";
import { useDashboard, usePoll } from "../../lib/dashboard";
import { useTeam } from "../../lib/teams";

const PANEL = "hark-glass rounded-3xl p-4 sm:p-5";
const CODE =
  "overflow-x-auto rounded-2xl bg-code p-4 font-mono text-[12.5px] leading-relaxed text-code-ink shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]";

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
      setSources((current) => current ?? []);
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

const formatName = (format: string) => FORMAT_NAMES[format] ?? format;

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
  const { sources, error } = useTeamSources(team.team.id);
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
            <button className={primaryButtonSmall} onClick={() => setCreating(true)} type="button">
              New source
            </button>
          ) : null
        }
        description="Where pages come from. A source is one address for a monitoring tool or a script: what arrives there pages a group, and a recovery resolves the page."
        title="Sources"
      />

      {groups === null || (hasGroups && sources === null) ? (
        <p className="py-3 text-ink-faint">Loading sources…</p>
      ) : null}

      {groups?.length === 0 ? (
        <EmptyState title="A source needs someone to page">
          {team.manage ? (
            <>
              <Link className="hark-link" to={`${team.base}/oncall?new=1`}>
                Set up a rotation
              </Link>{" "}
              first. Then come back here to point your tools at it.
            </>
          ) : (
            "A team admin sets up the rotation first. Then sources can page it."
          )}
        </EmptyState>
      ) : null}

      {hasGroups && sources?.length === 0 ? (
        <div className="rounded-3xl border border-line bg-white/[0.03] px-6 py-9">
          <div className="mx-auto max-w-md text-center">
            <p className="text-[19px] font-medium text-white">No sources yet</p>
            <p className="mt-2 text-pretty text-ink-muted">
              Create one and you get an address to paste into Grafana, Alertmanager, Datadog,
              Sentry, CloudWatch or anything that can send a request. Hark works out which tool is
              talking.{" "}
              <a className="hark-link" href="/docs#oncall-sources" rel="noopener" target="_blank">
                How sources work
              </a>
            </p>
            <button
              className={`${primaryButtonSmall} mt-5`}
              onClick={() => setCreating(true)}
              type="button"
            >
              Create a source
            </button>
          </div>
        </div>
      ) : null}

      {sources && sources.length > 0 ? (
        <ul className={LIST_PANEL}>
          {sources.map((source) => (
            <SourceRow key={source.id} source={source} to={`${team.base}/sources/${source.id}`} />
          ))}
        </ul>
      ) : null}
      <ErrorText>{error}</ErrorText>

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

function SourceRow({ source, to }: { source: ServiceDto; to: string }) {
  const last = source.lastReceived ?? null;
  return (
    <li className="relative flex flex-wrap items-center gap-x-3 gap-y-1 py-3.5">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/12 text-sm font-medium text-white">
        {source.title.slice(0, 1).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate">
          <Link className="font-medium text-white after:absolute after:inset-0" to={to}>
            {source.title}
          </Link>
        </p>
        <p className="truncate text-[13px] text-ink-faint">
          Pages {source.oncallGroup?.name ?? "a group"}
          {source.owner ? ` · made by ${source.owner.name}` : ""}
        </p>
      </div>
      <p className="min-w-0 basis-full text-[13px] text-ink-muted sm:basis-auto sm:text-right">
        {last ? (
          <>
            <span className="block truncate text-ink">
              {formatName(last.format)}: {receivedSummary(last).toLowerCase()}
            </span>
            <time className="tabular-nums" dateTime={last.at} title={fullTime(last.at)}>
              {relativeTime(last.at)}
            </time>
          </>
        ) : (
          "Nothing received yet"
        )}
      </p>
    </li>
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
    <Modal
      busy={busy}
      description={
        source
          ? undefined
          : "You get one address. Paste it into your tool and Hark works out the rest."
      }
      onClose={onClose}
      onSubmit={submit}
      title={source ? `Edit ${source.title}` : "New source"}
    >
      <div className="space-y-4">
        <Field hint="Shown on every page it opens, as where the page came from." label="Name">
          <input
            className={INPUT}
            data-autofocus
            maxLength={80}
            onChange={(event) => setTitle(event.target.value)}
            required
            value={title}
          />
        </Field>
        <Field hint="Whoever is on call in this group is paged." label="Pages">
          <Select onChange={(event) => setGroupId(event.target.value)} value={groupId}>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
                {group.current ? ` (${group.current.person.name} is on call)` : ""}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <ErrorText>{error}</ErrorText>
      <div className="mt-6 flex justify-end gap-2">
        <button className={secondaryButton} disabled={busy} onClick={onClose} type="button">
          Cancel
        </button>
        <button
          className={primaryButtonSmall}
          disabled={busy || title.trim().length === 0 || !groupId}
          type="submit"
        >
          {busy ? "Saving…" : source ? "Save" : "Create source"}
        </button>
      </div>
    </Modal>
  );
}

type TestState =
  | { stage: "idle" }
  | { stage: "sending" }
  | { stage: "sent"; answer: Extract<WebhookResponse, { ok: true }> }
  | { stage: "done"; answer: Extract<WebhookResponse, { ok: true }>; resolved: boolean }
  | { stage: "error"; message: string };

const TEST_KEY = "hark-dashboard-test";

/**
 * `/dashboard/teams/:teamId/sources/:serviceId`: one source. Its address,
 * where that goes in each tool, and what Hark has received on it, updated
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

  // The test alert waits a moment between opening and resolving its page; don't act after leaving.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  if (sources === null) {
    return (
      <p className="text-ink-faint" role="status">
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
    const post = async (body: Record<string, string>) => {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await response.json().catch(() => null)) as WebhookResponse | null;
    };
    setTest({ stage: "sending" });
    try {
      const answer = await post({
        title: "Test alert",
        body: "Sent from the Hark dashboard.",
        urgency: "low",
        dedupKey: TEST_KEY,
      });
      if (!answer?.ok) {
        setTest({ stage: "error", message: answer?.error ?? "The source didn't accept the test." });
        return;
      }
      setTest({ stage: "sent", answer });
      await loadReceived();
      void team.refreshPages();
      // Leave the page open long enough to see it, then resolve it the way a tool's recovery would.
      await new Promise((resolve) => window.setTimeout(resolve, 4000));
      if (!alive.current) return;
      const recovery = await post({
        title: "Test alert",
        body: "Test finished.",
        action: "resolve",
        dedupKey: TEST_KEY,
      });
      if (!alive.current) return;
      setTest({ stage: "done", answer, resolved: Boolean(recovery?.ok && recovery.resolved) });
      await loadReceived();
      void team.refreshPages();
    } catch {
      setTest({ stage: "error", message: "The test request didn't go through." });
    }
  };

  const latest = received?.[0] ?? null;

  return (
    <div>
      <PageHeader
        actions={
          manageable ? (
            <button className={secondaryButton} onClick={() => setEditing(true)} type="button">
              Edit
            </button>
          ) : null
        }
        back={back}
        description={
          <>
            Pages{" "}
            {source.oncallGroup ? (
              <Link className="hark-link" to={`${team.base}/oncall/${source.oncallGroup.id}`}>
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
      <ErrorText>{error ?? listError}</ErrorText>

      {manageable ? (
        <div className="space-y-5">
          <section aria-labelledby="address-title" className={PANEL}>
            <SectionTitle
              hint="Anyone with this address can page the group, so treat it like a password."
              id="address-title"
              title="Address"
            />
            {url ? (
              <CopyLine label="source address" value={url} />
            ) : (
              <p className="text-sm text-ink-muted">
                This source was made before Hark could show addresses again. Get a new address below
                to see it.
              </p>
            )}
            {rotated ? (
              <p className="mt-2 text-sm text-ink-muted" role="status">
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
              <p className="mt-4 border-t border-line pt-3 text-[13px] text-pretty text-ink-faint">
                Critical and error alerts ring like any page. Warnings and informational alerts
                arrive once, quietly, as low urgency, and so does a tool's own test.{" "}
                <a className="hark-link" href="/docs#oncall-sources" rel="noopener" target="_blank">
                  How Hark reads each tool
                </a>
              </p>
            </section>
          ) : null}

          <section aria-labelledby="received-title" className={PANEL}>
            <SectionTitle
              action={
                url ? (
                  <button
                    className={rowButton}
                    disabled={test.stage === "sending" || test.stage === "sent"}
                    onClick={() => void sendTest()}
                    type="button"
                  >
                    {test.stage === "sending" || test.stage === "sent"
                      ? "Testing…"
                      : "Send a test alert"}
                  </button>
                ) : null
              }
              hint={
                url
                  ? `A test alert is one quiet alert to whoever is on call${onCall ? ` (${onCall})` : ""}. It doesn't ring, and it resolves itself.`
                  : undefined
              }
              id="received-title"
              title="What Hark has received"
            />
            <TestResult base={team.base} test={test} />
            {received === null ? (
              <p className="text-sm text-ink-faint">Loading…</p>
            ) : received.length === 0 ? (
              <Listening>Listening for the first request…</Listening>
            ) : (
              <>
                {latest ? (
                  <p className="mb-3 text-[15px] text-pretty text-ink" role="status">
                    Hark recognised the last request as{" "}
                    <span className="font-medium text-white">{formatName(latest.format)}</span>:{" "}
                    {receivedSummary(latest).toLowerCase()}.
                  </p>
                ) : null}
                <ol className="divide-y divide-line">
                  {received.map((item) => (
                    <ReceivedRow base={team.base} item={item} key={item.id} />
                  ))}
                </ol>
                <Listening className="mt-3">Listening for more…</Listening>
              </>
            )}
          </section>

          <section aria-label="Change this source" className="border-t border-line pt-6">
            <div className="flex flex-wrap gap-2">
              <button
                className={`${rowButton} h-9 px-4 text-sm`}
                disabled={busy}
                onClick={() => void rotate()}
                type="button"
              >
                Get a new address
              </button>
              <button
                className={`${rowButton} h-9 px-4 text-sm`}
                disabled={busy}
                onClick={() => void makePersonal()}
                type="button"
              >
                Stop paging the team
              </button>
              <button
                className={`${rowDangerButton} h-9 px-4 text-sm`}
                disabled={busy}
                onClick={() => void remove()}
                type="button"
              >
                Delete source
              </button>
            </div>
          </section>
        </div>
      ) : (
        <section className={PANEL}>
          <p className="text-[15px] text-pretty text-ink">
            {source.lastReceived
              ? `Last received ${relativeTime(source.lastReceived.at)}: ${formatName(source.lastReceived.format)}, ${receivedSummary(source.lastReceived).toLowerCase()}.`
              : "Nothing has been received here yet."}
          </p>
          <p className="mt-2 text-sm text-pretty text-ink-muted">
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
    return (
      <p className="mb-3 text-sm text-danger" role="alert">
        {test.message}
      </p>
    );
  }
  const { answer } = test;
  return (
    <p
      className="mb-3 rounded-2xl bg-white/12 px-4 py-2.5 text-sm text-pretty text-white"
      role="status"
    >
      Test alert received{answer.format ? ` as ${formatName(answer.format)}` : ""}.{" "}
      {answer.pageId ? (
        <>
          It {answer.deduplicated ? "merged into" : "opened"}{" "}
          <Link className="underline underline-offset-2" to={`${base}/pages/${answer.pageId}`}>
            a low urgency page
          </Link>
          {test.stage === "done"
            ? test.resolved
              ? ", and the recovery resolved it."
              : ". The recovery found nothing open: someone resolved it first."
            : ". Resolving it in a moment…"}
        </>
      ) : null}
    </p>
  );
}

function ReceivedRow({ item, base }: { item: ServiceReceivedDto; base: string }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5">
      <p className="min-w-0 flex-1 basis-56">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[15px] text-white">{item.title || "Untitled"}</span>
          {item.test ? <Badge tone="outline">Test</Badge> : null}
        </span>
        <span className="block truncate text-[13px] text-ink-faint">
          {formatName(item.format)} · {receivedSummary(item)}
          {item.pageId ? (
            <>
              {" · "}
              <Link className="hark-link" to={`${base}/pages/${item.pageId}`}>
                open the page
              </Link>
            </>
          ) : null}
        </span>
      </p>
      <time
        className="shrink-0 text-[13px] text-ink-faint tabular-nums"
        dateTime={item.at}
        title={fullTime(item.at)}
      >
        {relativeTime(item.at)}
      </time>
    </li>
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
    <section aria-labelledby="direct-title" className="mt-9">
      <SectionTitle
        action={
          groups.length > 1 ? (
            <Select
              aria-label="Group to page"
              className="w-52"
              compact
              onChange={(event) => setGroupId(event.target.value)}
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
              Install <InlineCode>harkctl</InlineCode> and sign in once.
            </>
          }
          title="The command line"
        >
          <div className="space-y-2">
            <CopyLine
              label="install command"
              value="npm install -g harkctl && harkctl auth login"
            />
            <CopyLine
              label="page command"
              value={`harkctl page ${group.id} "API error rate above 20%" --dedup-key api-5xx`}
            />
          </div>
        </DirectCard>
        <DirectCard
          summary="Any agent with the Hark MCP server can raise and resolve pages. Only people can acknowledge."
          title="An agent"
        >
          <div className="space-y-2">
            <CopyLine label="MCP server URL" value={`${window.location.origin}/mcp`} />
            <CopyLine
              label="prompt"
              value={`If the deploy fails, page the on-call group ${group.id} with Hark. Use a short title and a dedup key.`}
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
          <CodeBlock className={CODE} code={apiCall} language="bash" />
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
      <h3 className="text-[17px] font-medium text-white">{title}</h3>
      <p className="mt-1 mb-4 text-sm text-pretty text-ink-muted">{summary}</p>
      <div className="mt-auto min-w-0">{children}</div>
    </article>
  );
}
