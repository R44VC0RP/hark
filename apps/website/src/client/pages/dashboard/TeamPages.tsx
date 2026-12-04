import type { OncallPageDto, OncallPageStatus, OncallPersonDto } from "@hark/contracts";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { fullTime, pageOwner, pageTiming, sortOpenPages } from "../../components/dashboard/pages";
import { api } from "../../lib/api";
import { errorMessage, shortRelativeTime, useNow } from "../../lib/format";
import { type PageAction, type TeamData, useTeam } from "../../lib/teams";
import {
  AvatarStack,
  Badge,
  Button,
  PageHeader,
  Pagination,
  SearchInput,
  SegmentedControl,
  Select,
  StatusDot,
  Table,
  TableCell,
  type TableColumn,
  TableEmpty,
  TableRow,
  TableSkeleton,
  type Tone,
  Toolbar,
  ToolbarSpacer,
} from "../../ui";

type StatusFilter = "open" | OncallPageStatus | "all";
const FILTERS: StatusFilter[] = ["open", "triggered", "acknowledged", "resolved", "all"];
const FILTER_LABELS: Record<StatusFilter, string> = {
  open: "Open",
  triggered: "Triggered",
  acknowledged: "Acknowledged",
  resolved: "Resolved",
  all: "All",
};
const isFilter = (value: string | null): value is StatusFilter =>
  FILTERS.includes(value as StatusFilter);

const STATUS: Record<OncallPageStatus, { label: string; tone: Tone }> = {
  triggered: { label: "Triggered", tone: "critical" },
  acknowledged: { label: "Acknowledged", tone: "warning" },
  resolved: { label: "Resolved", tone: "ok" },
};

const COLUMNS: TableColumn[] = [
  { key: "page", header: "Page" },
  { key: "status", header: "Status", width: 132, wide: true },
  { key: "urgency", header: "Urgency", width: 72, wide: true },
  { key: "source", header: "Source", width: 112, wide: true },
  { key: "who", header: "Who", width: 218, wide: true },
  { key: "sent", header: "Sent", width: 92, wide: true, align: "end" },
  { key: "action", header: "Action", width: 120, align: "end", quiet: true },
];

const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_MAX_CHARS = 200;

interface SearchState {
  teamId: string;
  scope: "open" | "all";
  query: string;
  pages: OncallPageDto[];
  cursor: string | null;
}

/** Combine two lists of pages without duplicates, keeping the first occurrence's order. */
function mergePages(primary: OncallPageDto[], secondary: OncallPageDto[]): OncallPageDto[] {
  if (secondary.length === 0) return primary;
  const seen = new Set(primary.map((item) => item.id));
  const merged = [...primary];
  for (const item of secondary) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

/** How many rows fit this window. Decided once, so the table keeps one height for the visit. */
function rowsThatFit(): number {
  const chrome = window.innerWidth < 640 ? 430 : 336;
  return Math.min(12, Math.max(4, Math.floor((window.innerHeight - chrome) / 60)));
}

/**
 * `/dashboard/teams/:teamId/pages`: every page sent to the team. The status,
 * group and urgency filters live in the address, so a filtered list can be
 * linked. Open pages come from the team's live data; resolved ones are
 * fetched here, newest first, a batch at a time. Searching filters loaded rows
 * immediately and queries the server after a short debounce so older pages
 * beyond the first batch are also found.
 */
export function TeamPages() {
  return <PagesView team={useTeam()} />;
}

/** The same screen before its team has loaded: every part is already in place, with no rows yet. */
export function TeamPagesPlaceholder() {
  return <PagesView team={null} />;
}

function PagesView({ team }: { team: TeamData | null }) {
  const navigate = useNavigate();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const statusParam = params.get("status");
  const status: StatusFilter = isFilter(statusParam) ? statusParam : "open";
  const groupId = params.get("group") ?? "";
  const urgency =
    params.get("urgency") === "low" ? "low" : params.get("urgency") === "high" ? "high" : "";
  const history = status === "resolved" || status === "all";
  const apiStatus: "open" | "all" = history ? "all" : "open";

  const [rows] = useState(rowsThatFit);
  const [query, setQuery] = useState("");
  const trimmedQuery = query.trim();
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [page, setPage] = useState(1);
  const [older, setOlder] = useState<OncallPageDto[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [searchState, setSearchState] = useState<SearchState | null>(null);
  const [settledSearchKey, setSettledSearchKey] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const teamId = team?.team.id ?? null;
  const openPages = team?.openPages ?? null;
  // The open list changes when someone acts; refetch history and active search then.
  const openKey = (openPages ?? []).map((item) => `${item.id}:${item.status}`).join(",");

  useEffect(() => {
    if (!trimmedQuery) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmedQuery), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [trimmedQuery]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: openKey refetches after a page changes status
  useEffect(() => {
    if (!history || !teamId) return;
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: openKey refetches search hits after a page changes status
  useEffect(() => {
    if (!debouncedQuery || !teamId) return;
    let cancelled = false;
    const key = `${teamId}:${apiStatus}:${debouncedQuery}`;
    api
      .listTeamPages(teamId, {
        status: apiStatus,
        limit: 50,
        q: debouncedQuery.slice(0, SEARCH_MAX_CHARS),
      })
      .then((response) => {
        if (cancelled) return;
        setSearchState({
          teamId,
          scope: apiStatus,
          query: debouncedQuery,
          pages: response.pages,
          cursor: response.nextCursor,
        });
        setSettledSearchKey(key);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setSettledSearchKey(key);
        setError(errorMessage(err, "Could not search pages"));
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, apiStatus, teamId, openKey]);

  const scopedSearch =
    searchState && searchState.teamId === teamId && searchState.scope === apiStatus
      ? searchState
      : null;
  const exactSearch =
    trimmedQuery && scopedSearch && scopedSearch.query === trimmedQuery ? scopedSearch : null;
  const activeCursor = trimmedQuery ? (exactSearch?.cursor ?? null) : history ? cursor : null;

  const loadMore = useCallback(async () => {
    if (!activeCursor || !teamId) return;
    setLoadingMore(true);
    try {
      if (trimmedQuery && exactSearch) {
        const activeQuery = exactSearch.query;
        const response = await api.listTeamPages(teamId, {
          status: apiStatus,
          limit: 50,
          cursor: activeCursor,
          q: activeQuery.slice(0, SEARCH_MAX_CHARS),
        });
        setSearchState((current) => {
          if (
            !current ||
            current.teamId !== teamId ||
            current.scope !== apiStatus ||
            current.query !== activeQuery
          ) {
            return current;
          }
          return {
            ...current,
            pages: mergePages(current.pages, response.pages),
            cursor: response.nextCursor,
          };
        });
      } else {
        const response = await api.listTeamPages(teamId, {
          status: "all",
          limit: 50,
          cursor: activeCursor,
        });
        setOlder((current) => mergePages(current ?? [], response.pages));
        setCursor(response.nextCursor);
      }
      setPage((value) => value + 1);
    } catch (err) {
      setError(errorMessage(err, "Could not load more pages"));
    } finally {
      setLoadingMore(false);
    }
  }, [activeCursor, apiStatus, exactSearch, teamId, trimmedQuery]);

  const act = async (item: OncallPageDto, action: PageAction) => {
    if (!team) return;
    setBusyId(item.id);
    setError(null);
    try {
      await team.actOnPage(item.id, action);
    } catch (err) {
      setError(errorMessage(err, `Could not ${action} “${item.title}”`));
    } finally {
      setBusyId(null);
    }
  };

  const localSource = history ? older : openPages;
  const source: OncallPageDto[] | null = trimmedQuery
    ? exactSearch
      ? mergePages(exactSearch.pages, localSource ?? [])
      : localSource === null && scopedSearch === null
        ? null
        : mergePages(localSource ?? [], scopedSearch?.pages ?? [])
    : localSource;

  const words = trimmedQuery.toLowerCase();
  const matches = (item: OncallPageDto) =>
    (status === "open" || status === "all" || item.status === status) &&
    (!groupId || item.groupId === groupId) &&
    (!urgency || (item.urgency ?? "high") === urgency) &&
    (!words ||
      `${item.title} ${item.body ?? ""} ${item.source} ${item.groupName}`
        .toLowerCase()
        .includes(words));
  const filtered = source?.filter(matches) ?? null;
  const list = filtered && !history ? sortOpenPages(filtered) : filtered;
  const filtering = Boolean(groupId || urgency || words);
  const searching = Boolean(
    trimmedQuery && teamId && settledSearchKey !== `${teamId}:${apiStatus}:${trimmedQuery}`,
  );
  const pageCount = Math.max(1, Math.ceil((list?.length ?? 0) / rows));
  const current = Math.min(page, pageCount);
  const shown = list?.slice((current - 1) * rows, current * rows) ?? null;

  const setFilter = (next: Record<string, string>) => {
    const search = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value) search.set(key, value);
      else search.delete(key);
    }
    if (search.get("status") === "open") search.delete("status");
    setPage(1);
    setParams(search, { replace: true });
  };

  // A count keeps its place before it is known, so the options never move.
  const count = (wanted: (item: OncallPageDto) => boolean) =>
    openPages ? openPages.filter(wanted).length : null;
  const counts: Partial<Record<StatusFilter, number | null>> = {
    open: count(() => true),
    triggered: count((item) => item.status === "triggered"),
    acknowledged: count((item) => item.status === "acknowledged"),
  };
  const base = team?.base ?? "";

  return (
    <div>
      <PageHeader description="Every page sent to this team's on-call groups." title="Pages" />

      <Toolbar>
        <SegmentedControl
          label="Pages by status"
          onChange={(value) => setFilter({ status: value })}
          options={FILTERS.map((value) => ({
            value,
            label: FILTER_LABELS[value],
            ...(value in counts ? { count: counts[value] } : {}),
          }))}
          value={status}
        />
        <ToolbarSpacer />
        <SearchInput
          className="w-full sm:w-56"
          label="Search pages"
          onChange={(value) => {
            setQuery(value);
            setPage(1);
          }}
          shortcut="/"
          size="md"
          value={query}
        />
        <Select
          aria-label="Group"
          className="min-w-0 flex-1 sm:w-44 sm:flex-none"
          disabled={!team?.groups}
          onChange={(event) => setFilter({ group: event.target.value })}
          value={groupId}
        >
          <option value="">All groups</option>
          {(team?.groups ?? []).map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Urgency"
          className="min-w-0 flex-1 sm:w-36 sm:flex-none"
          onChange={(event) => setFilter({ urgency: event.target.value })}
          value={urgency}
        >
          <option value="">Any urgency</option>
          <option value="high">High urgency</option>
          <option value="low">Low urgency</option>
        </Select>
      </Toolbar>

      <Table columns={COLUMNS} label="Pages" rows={rows}>
        {shown === null ? (
          <TableSkeleton columns={COLUMNS} rows={rows} />
        ) : shown.length === 0 ? (
          <NoPages
            base={base}
            filtering={filtering}
            hasGroups={(team?.groups?.length ?? 0) > 0}
            manage={team?.manage ?? false}
            onClear={() => {
              setQuery("");
              setFilter({ group: "", urgency: "" });
            }}
            searching={searching}
            status={status}
          />
        ) : (
          shown.map((item) => (
            <PageRow
              busy={busyId === item.id}
              item={item}
              // A change of filter brings in a new list, which fades in where it stands; rows are not
              // carried over and slid to new places.
              key={`${status}:${groupId}:${urgency}:${item.id}`}
              now={now}
              onAct={(action) => void act(item, action)}
              onOpen={() => navigate(`${base}/pages/${item.id}`)}
              to={`${base}/pages/${item.id}`}
            />
          ))
        )}
      </Table>

      <div className="mt-4 flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-small text-critical-fg" role="alert">
          {error ?? team?.error ?? ""}
        </p>
        <Pagination
          nextLoading={loadingMore}
          onNext={activeCursor ? () => void loadMore() : undefined}
          onPage={setPage}
          page={current}
          pageCount={pageCount}
        />
      </div>
    </div>
  );
}

function PageRow({
  item,
  to,
  now,
  busy,
  onOpen,
  onAct,
}: {
  item: OncallPageDto;
  to: string;
  now: number;
  busy: boolean;
  onOpen: () => void;
  onAct: (action: PageAction) => void;
}) {
  const state = STATUS[item.status];
  const low = item.urgency === "low";
  const people: OncallPersonDto[] =
    item.status === "resolved"
      ? item.resolvedBy && !item.resolvedVia
        ? [item.resolvedBy]
        : []
      : item.status === "acknowledged"
        ? item.acknowledgedBy
          ? [item.acknowledgedBy]
          : []
        : item.notified;

  return (
    <TableRow onOpen={onOpen}>
      <TableCell>
        <Link className="block truncate font-medium" to={to}>
          {item.title}
        </Link>
        <p className="flex min-w-0 items-center gap-1.5 text-small text-fg-muted">
          <span className="flex shrink-0 items-center gap-1.5 lg:hidden">
            <StatusDot tone={state.tone} />
            {state.label} ·
          </span>
          <span className="truncate">{item.groupName}</span>
          {item.repeatCount > 0 ? (
            <span
              className="shrink-0 tabular-nums"
              title={`Sent ${item.repeatCount + 1} times and merged into this page`}
            >
              ×{item.repeatCount + 1}
            </span>
          ) : null}
        </p>
      </TableCell>
      <TableCell wide>
        <Badge tone={state.tone}>{state.label}</Badge>
      </TableCell>
      <TableCell className={low ? "text-fg-muted" : undefined} wide>
        {low ? "Low" : "High"}
      </TableCell>
      <TableCell className="text-fg-muted" wide>
        <span className="block truncate">{item.source}</span>
      </TableCell>
      <TableCell className="text-fg-muted" wide>
        <span className="flex min-w-0 items-center gap-2">
          <AvatarStack max={2} people={people} size="xs" />
          <span className="truncate">{pageOwner(item)}</span>
        </span>
      </TableCell>
      <TableCell align="end" className="text-fg-muted" wide>
        <time
          className="whitespace-nowrap tabular-nums"
          dateTime={item.createdAt}
          title={fullTime(item.createdAt)}
        >
          {shortRelativeTime(item.createdAt)}
        </time>
      </TableCell>
      <TableCell align="end">
        {item.status === "triggered" ? (
          <Button loading={busy} onClick={() => onAct("acknowledge")} size="sm">
            Acknowledge
          </Button>
        ) : item.status === "acknowledged" ? (
          <Button loading={busy} onClick={() => onAct("resolve")} size="sm">
            Resolve
          </Button>
        ) : (
          <span className="text-small text-fg-muted tabular-nums">
            {pageTiming(item, now).replace("Resolved in ", "")}
          </span>
        )}
      </TableCell>
    </TableRow>
  );
}

function NoPages({
  status,
  filtering,
  searching,
  hasGroups,
  manage,
  base,
  onClear,
}: {
  status: StatusFilter;
  filtering: boolean;
  searching: boolean;
  hasGroups: boolean;
  manage: boolean;
  base: string;
  onClear: () => void;
}) {
  if (searching) {
    return <TableEmpty columns={COLUMNS} title="Searching…" />;
  }
  if (filtering) {
    return (
      <TableEmpty columns={COLUMNS} title="No pages match">
        <button className="link" onClick={onClear} type="button">
          Clear the filters
        </button>
      </TableEmpty>
    );
  }
  if (status === "triggered") {
    return (
      <TableEmpty columns={COLUMNS} title="Nothing is waiting">
        Every open page has been acknowledged.
      </TableEmpty>
    );
  }
  if (status === "acknowledged") {
    return <TableEmpty columns={COLUMNS} title="Nobody is working a page" />;
  }
  if (status === "open") {
    return (
      <TableEmpty columns={COLUMNS} title="All quiet">
        Nothing is open.
      </TableEmpty>
    );
  }
  return (
    <TableEmpty columns={COLUMNS} title="No pages yet">
      {hasGroups ? (
        <>
          Pages appear here the moment one is sent.{" "}
          <Link className="link" to={`${base}/sources`}>
            Connect a source
          </Link>
        </>
      ) : manage ? (
        <Link className="link" to={`${base}/oncall?new=1`}>
          Start a rotation first
        </Link>
      ) : (
        "A team admin starts the rotation first."
      )}
    </TableEmpty>
  );
}
