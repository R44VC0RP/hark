import type { OncallPageDto, OncallPageStatus, OncallPersonDto } from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  Badge,
  EmptyState,
  ErrorText,
  errorMessage,
  LIST_PANEL,
  PageHeader,
  PersonStack,
  relativeTime,
  Select,
  useNow,
} from "../../components/DashboardKit";
import {
  fullTime,
  PageStatusBadge,
  pageOwner,
  pageTiming,
  sortOpenPages,
} from "../../components/dashboard/pages";
import { primaryButtonSmall, rowButton, secondaryButton } from "../../components/ui";
import { api } from "../../lib/api";
import { type PageAction, useTeam } from "../../lib/teams";

type StatusFilter = "open" | OncallPageStatus | "all";
const STATUS_TABS: { value: StatusFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "triggered", label: "Triggered" },
  { value: "acknowledged", label: "Acknowledged" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];
const isStatus = (value: string | null): value is StatusFilter =>
  STATUS_TABS.some((tab) => tab.value === value);

/**
 * `/dashboard/teams/:teamId/pages`: every page sent to the team, filtered by
 * status, group and urgency. The filters live in the address, so a filtered
 * list can be linked. Open pages come from the team's live data; resolved
 * ones are fetched here, newest first.
 */
export function TeamPages() {
  const team = useTeam();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const statusParam = params.get("status");
  const status: StatusFilter = isStatus(statusParam) ? statusParam : "open";
  const groupId = params.get("group") ?? "";
  const urgency =
    params.get("urgency") === "low" ? "low" : params.get("urgency") === "high" ? "high" : "";
  const history = status === "resolved" || status === "all";

  const [older, setOlder] = useState<OncallPageDto[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const teamId = team.team.id;
  // The open list changes when someone acts; refetch history then, so both stay in step.
  const openKey = (team.openPages ?? []).map((page) => `${page.id}:${page.status}`).join(",");

  // biome-ignore lint/correctness/useExhaustiveDependencies: openKey refetches after a page changes status
  useEffect(() => {
    if (!history) return;
    let cancelled = false;
    api
      .listTeamPages(teamId, { status: "all", limit: 50 })
      .then((response) => {
        if (cancelled) return;
        setOlder(response.pages);
        setCursor(response.nextCursor);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(errorMessage(err, "Could not load pages"));
        setOlder((current) => current ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [history, teamId, openKey]);

  const loadMore = useCallback(async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const response = await api.listTeamPages(teamId, { status: "all", limit: 50, cursor });
      setOlder((current) => [...(current ?? []), ...response.pages]);
      setCursor(response.nextCursor);
    } catch (err) {
      setError(errorMessage(err, "Could not load more pages"));
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, teamId]);

  const source = history ? older : team.openPages;
  const matches = (page: OncallPageDto) =>
    (status === "open" || status === "all" || page.status === status) &&
    (!groupId || page.groupId === groupId) &&
    (!urgency || (page.urgency ?? "high") === urgency);
  const filtered = source?.filter(matches) ?? null;
  const pages = filtered && !history ? sortOpenPages(filtered) : filtered;
  const filtering = Boolean(groupId || urgency);

  const openCount = team.openPages?.length;
  const counts: Partial<Record<StatusFilter, number | undefined>> = {
    open: openCount,
    triggered: team.openPages?.filter((page) => page.status === "triggered").length,
    acknowledged: team.openPages?.filter((page) => page.status === "acknowledged").length,
  };

  const linkFor = (next: Record<string, string>) => {
    const query = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value) query.set(key, value);
      else query.delete(key);
    }
    if (query.get("status") === "open") query.delete("status");
    const text = query.toString();
    return text ? `?${text}` : "";
  };
  const setFilter = (next: Record<string, string>) =>
    setParams(new URLSearchParams(linkFor(next)), { replace: true });

  return (
    <div>
      <PageHeader description="Every page sent to this team's on-call groups." title="Pages" />

      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-line">
        <nav
          aria-label="Pages by status"
          className="-mb-px flex max-w-full gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {STATUS_TABS.map((tab) => {
            const current = tab.value === status;
            const count = counts[tab.value];
            return (
              <Link
                aria-current={current ? "page" : undefined}
                className={`flex h-10 items-center gap-1.5 border-b-2 px-2.5 text-[15px] whitespace-nowrap transition-colors focus-visible:-outline-offset-2 ${
                  current
                    ? "border-white font-medium text-white"
                    : "border-transparent text-ink-muted hover:text-white"
                }`}
                key={tab.value}
                replace
                to={{ search: linkFor({ status: tab.value }) }}
              >
                {tab.label}
                {count ? (
                  <span
                    className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[12px] leading-none font-medium tabular-nums ${
                      tab.value === "triggered"
                        ? "bg-danger-strong text-white"
                        : "bg-white/14 text-ink"
                    }`}
                  >
                    {count}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </nav>
        <div className="flex flex-wrap gap-2 pb-2">
          <Select
            aria-label="Group"
            className="w-44"
            compact
            onChange={(event) => setFilter({ group: event.target.value })}
            value={groupId}
          >
            <option value="">All groups</option>
            {(team.groups ?? []).map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Urgency"
            className="w-36"
            compact
            onChange={(event) => setFilter({ urgency: event.target.value })}
            value={urgency}
          >
            <option value="">Any urgency</option>
            <option value="high">High urgency</option>
            <option value="low">Low urgency</option>
          </Select>
        </div>
      </div>

      {pages === null ? <p className="py-4 text-ink-faint">Loading pages…</p> : null}

      {pages?.length === 0 ? (
        <NoPages
          clearTo={{ search: linkFor({ group: "", urgency: "" }) }}
          filtering={filtering}
          more={history && Boolean(cursor)}
          status={status}
        />
      ) : null}

      {pages && pages.length > 0 ? (
        <ol className={LIST_PANEL}>
          {pages.map((page) => (
            <PageRow
              key={page.id}
              now={now}
              onAct={(action) => team.actOnPage(page.id, action)}
              page={page}
              to={`${team.base}/pages/${page.id}`}
            />
          ))}
        </ol>
      ) : null}

      {history && cursor ? (
        <div className="mt-4 flex justify-center">
          <button
            className={secondaryButton}
            disabled={loadingMore}
            onClick={() => void loadMore()}
            type="button"
          >
            {loadingMore ? "Loading…" : "Load older pages"}
          </button>
        </div>
      ) : null}
      <ErrorText>{error ?? team.error}</ErrorText>
    </div>
  );
}

function NoPages({
  status,
  filtering,
  more,
  clearTo,
}: {
  status: StatusFilter;
  filtering: boolean;
  /** Older pages exist that haven't been loaded, so "none" only covers what's loaded. */
  more: boolean;
  clearTo: { search: string };
}) {
  const team = useTeam();
  if (filtering) {
    return (
      <EmptyState title="No pages match these filters">
        {more ? "None of the pages loaded so far match. " : ""}
        <Link className="hark-link" replace to={clearTo}>
          Show every group and urgency
        </Link>
        {more ? ", or load older pages below." : "."}
      </EmptyState>
    );
  }
  if (status === "triggered") {
    return (
      <EmptyState title="Nothing is waiting">Every open page has been acknowledged.</EmptyState>
    );
  }
  if (status === "acknowledged") {
    return (
      <EmptyState title="Nobody is working a page">
        Pages move here when someone acknowledges them, and stay until they're resolved.
      </EmptyState>
    );
  }
  const hasGroups = (team.groups?.length ?? 0) > 0;
  return (
    <EmptyState title={status === "open" ? "Nothing is open. All quiet." : "No pages yet"}>
      {hasGroups ? (
        <>
          Pages show up here the moment one is sent.{" "}
          <Link className="hark-link" to={`${team.base}/sources`}>
            Connect a source
          </Link>{" "}
          or send a test page from{" "}
          <Link className="hark-link" to={`${team.base}/oncall`}>
            On call
          </Link>
          .
        </>
      ) : team.manage ? (
        <>
          Pages go to whoever is on call, so{" "}
          <Link className="hark-link" to={`${team.base}/oncall?new=1`}>
            set up a rotation
          </Link>{" "}
          first.
        </>
      ) : (
        "Pages go to whoever is on call. A team admin sets up the rotation first."
      )}
    </EmptyState>
  );
}

function PageRow({
  page,
  to,
  now,
  onAct,
}: {
  page: OncallPageDto;
  to: string;
  now: number;
  onAct: (action: PageAction) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people: OncallPersonDto[] =
    page.status === "resolved"
      ? page.resolvedBy && !page.resolvedVia
        ? [page.resolvedBy]
        : []
      : page.status === "acknowledged"
        ? page.acknowledgedBy
          ? [page.acknowledgedBy]
          : []
        : page.notified;

  const act = async (action: PageAction) => {
    setBusy(true);
    setError(null);
    try {
      await onAct(action);
    } catch (err) {
      setError(errorMessage(err, `Could not ${action} this page`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="relative py-3.5">
      <div className="flex items-start gap-3 xl:grid xl:grid-cols-[7.75rem_minmax(0,1fr)_minmax(0,13rem)_7.5rem] xl:items-center xl:gap-x-4">
        <div className="hidden xl:block">
          <PageStatusBadge status={page.status} />
        </div>
        <div className="min-w-0 flex-1 xl:contents">
          <div className="min-w-0">
            <p className="mb-1.5 xl:hidden">
              <PageStatusBadge status={page.status} />
            </p>
            <p className="flex min-w-0 items-center gap-2">
              <Link
                className="truncate font-medium text-white after:absolute after:inset-0"
                to={to}
              >
                {page.title}
              </Link>
              {page.repeatCount > 0 ? (
                <span
                  className="shrink-0 text-sm text-ink-faint"
                  title={`Sent ${page.repeatCount + 1} times and merged into this page`}
                >
                  ×{page.repeatCount + 1}
                </span>
              ) : null}
              {page.urgency === "low" ? <Badge tone="outline">Low urgency</Badge> : null}
            </p>
            <p className="truncate text-[13px] text-ink-faint">
              {page.groupName} · from {page.source} ·{" "}
              <time dateTime={page.createdAt} title={fullTime(page.createdAt)}>
                {relativeTime(page.createdAt)}
              </time>
            </p>
          </div>
          <div className="mt-1.5 flex min-w-0 items-center gap-2 text-sm text-ink-muted xl:mt-0">
            <PersonStack max={3} people={people} />
            <span className="truncate">{pageOwner(page)}</span>
          </div>
        </div>
        <div className="relative z-[1] flex shrink-0 xl:justify-end">
          {page.status === "triggered" ? (
            <button
              className={`${primaryButtonSmall} h-8 px-3 text-[13px]`}
              disabled={busy}
              onClick={() => void act("acknowledge")}
              type="button"
            >
              {busy ? "Acknowledging…" : "Acknowledge"}
            </button>
          ) : page.status === "acknowledged" ? (
            <button
              className={rowButton}
              disabled={busy}
              onClick={() => void act("resolve")}
              type="button"
            >
              {busy ? "Resolving…" : "Resolve"}
            </button>
          ) : (
            <span className="text-[13px] text-ink-faint tabular-nums">
              {pageTiming(page, now).replace("Resolved in ", "took ")}
            </span>
          )}
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
    </li>
  );
}
