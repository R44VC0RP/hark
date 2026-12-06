import {
  ASK_LIMITS,
  type AskLinkDto,
  type AskPriority,
  type AskProjectSummaryDto,
  INBOX_UNFILED_PROJECT_NAME,
  type InboxInteractionDto,
  type InteractionKind,
  type InteractionResponseInput,
  type InteractionStatus,
} from "@hark/contracts";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "react-router";
import { AskMarkdown, isSafeHttpsUrl } from "../../components/dashboard/AskMarkdown";
import { AskMedia, countVisualAttachments } from "../../components/dashboard/AskMedia";
import { ApiRequestError, api } from "../../lib/api";
import { useDashboard } from "../../lib/dashboard";
import { errorMessage, shortRelativeTime, useNow } from "../../lib/format";
import {
  ArrowUpRightIcon,
  Badge,
  Button,
  CheckIcon,
  Chip,
  cn,
  Dialog,
  DialogFooter,
  DropdownMenu,
  EmptyState,
  Field,
  IconButton,
  Kbd,
  KeyValueList,
  KeyValueRow,
  MenuDivider,
  menuItemStyles,
  PageHeader,
  Pagination,
  Progress,
  SegmentedControl,
  Select,
  Skeleton,
  StatusDot,
  Table,
  TableCell,
  type TableColumn,
  TableEmpty,
  TableRow,
  TableSkeleton,
  Textarea,
  type Tone,
  Toolbar,
  ToolbarSpacer,
} from "../../ui";

type ViewMode = "deck" | "list";
type ListStatus = "pending" | "closed" | "all";
type PriorityFilter = "" | AskPriority;

const UNDO_DURATION_MS = 3_000;
const POLL_INTERVAL_MS = 15_000;
const CARD_TRANSITION_GUARD_MS = 350;
const SWIPE_THRESHOLD_PX = 96;
const SWIPE_START_PX = 14;
const UNFILED_VALUE = "unfiled";

const PRIORITY_META: Record<AskPriority, { label: string; tone: Tone }> = {
  now: { label: "Now", tone: "critical" },
  soon: { label: "Soon", tone: "warning" },
  later: { label: "Later", tone: "neutral" },
};

const KIND_LABELS: Record<InteractionKind, string> = {
  approval: "Approval",
  yes_no: "Yes / No",
  choice: "Choice",
  reply: "Reply",
};

const STATUS_META: Record<InteractionStatus, { label: string; tone: Tone }> = {
  pending: { label: "Open", tone: "calm" },
  approved: { label: "Approved", tone: "ok" },
  yes: { label: "Yes", tone: "ok" },
  answered: { label: "Answered", tone: "ok" },
  replied: { label: "Replied", tone: "ok" },
  denied: { label: "Denied", tone: "critical" },
  no: { label: "No", tone: "critical" },
  more_context: { label: "More context", tone: "warning" },
  dismissed: { label: "Dismissed", tone: "neutral" },
  expired: { label: "Expired", tone: "neutral" },
  canceled: { label: "Canceled", tone: "neutral" },
};

const TABLE_COLUMNS: TableColumn[] = [
  { key: "ask", header: "Ask" },
  { key: "kind", header: "Kind", width: 108, wide: true },
  { key: "priority", header: "Priority", width: 92, wide: true },
  { key: "attachments", header: "Files", width: 68, wide: true, align: "end" },
  { key: "status", header: "Status", width: 142, wide: true },
  { key: "timing", header: "Created", width: 112, wide: true, align: "end" },
  { key: "action", header: "Action", width: 100, align: "end", quiet: true },
];

interface DraftSnapshot {
  note: string;
  noteOpen: boolean;
  selectedOptions: string[];
  replyText: string;
  mediaIndex: number;
}

interface PendingCommit {
  ask: InboxInteractionDto;
  payload: InteractionResponseInput;
  label: string;
  tone: Tone;
  startedAt: number;
  timerId: number;
  draft: DraftSnapshot;
}

function rowsThatFit(): number {
  const chrome = window.innerWidth < 640 ? 430 : 336;
  return Math.min(12, Math.max(5, Math.floor((window.innerHeight - chrome) / 60)));
}

function fullTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatExpiry(expiresAt: string, now: number): { label: string; urgent: boolean } {
  const remainingMs = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { label: "Expired", urgent: true };
  }
  const minutes = Math.floor(remainingMs / 60_000);
  if (minutes < 1) return { label: "< 1m left", urgent: true };
  if (minutes < 60) return { label: `${minutes}m left`, urgent: minutes <= 10 };
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  if (hours < 24) {
    return {
      label: remMin > 0 ? `${hours}h ${remMin}m left` : `${hours}h left`,
      urgent: false,
    };
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return {
    label: remHours > 0 ? `${days}d ${remHours}h left` : `${days}d left`,
    urgent: false,
  };
}

function askPriority(item: InboxInteractionDto): AskPriority {
  return item.ask?.priority ?? "soon";
}

function askProjectLabel(item: InboxInteractionDto): string {
  return item.projectName ?? INBOX_UNFILED_PROJECT_NAME;
}

function askProjectKey(item: InboxInteractionDto): string {
  return item.projectId ?? UNFILED_VALUE;
}

function projectEntryValue(entry: AskProjectSummaryDto): string {
  return entry.projectId ?? UNFILED_VALUE;
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function safeHttpsLinks(links: readonly AskLinkDto[] | undefined): AskLinkDto[] {
  if (!links || links.length === 0) return [];
  return links.filter((link) => isSafeHttpsUrl(link.url));
}

function hasContextRail(item: InboxInteractionDto): boolean {
  const ctx = item.ask?.context;
  if (
    ctx?.client ||
    ctx?.repo ||
    ctx?.branch ||
    ctx?.model ||
    ctx?.machine ||
    ctx?.sessionId ||
    ctx?.sessionTitle ||
    ctx?.directory
  ) {
    return true;
  }
  return safeHttpsLinks(item.ask?.links).length > 0;
}

function formatAnswerDetail(item: InboxInteractionDto): {
  text: string | null;
  note: string | null;
} {
  const answer = item.ask?.answer;
  if (answer) {
    switch (answer.type) {
      case "options":
        return {
          text: answer.options.join(", "),
          note: answer.note ?? null,
        };
      case "yes":
      case "no":
      case "approve":
      case "deny":
        return {
          text: answer.label,
          note: answer.note ?? null,
        };
      case "text":
        return { text: answer.text, note: null };
      case "more_context":
        return {
          text: "Asked the agent for more context.",
          note: answer.note ?? null,
        };
      case "dismissed":
        return { text: "Dismissed without answering.", note: null };
    }
  }
  if (item.status === "canceled") {
    if (item.ask?.cancelReason === "replaced") {
      return { text: "Replaced by a newer ask.", note: null };
    }
    return {
      text: item.ask?.withdrawReason
        ? `Withdrawn: ${item.ask.withdrawReason}`
        : "Withdrawn by agent.",
      note: null,
    };
  }
  if (item.status === "expired") {
    return { text: "No answer before expiry.", note: null };
  }
  if (item.response) {
    return { text: item.response, note: null };
  }
  return { text: null, note: null };
}

function isInteractiveTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) {
    return target.type !== "radio" && target.type !== "checkbox";
  }
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(
    target.closest(
      '[contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="menu"]',
    ),
  );
}

function MoreIcon() {
  return (
    <svg aria-hidden="true" className="size-4 shrink-0" fill="currentColor" viewBox="0 0 16 16">
      <circle cx="3.5" cy="8" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="12.5" cy="8" r="1.2" />
    </svg>
  );
}

function CheckDoneIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 16 16"
    >
      <path d="m3.5 8.5 3 3 6-7" />
    </svg>
  );
}

/**
 * `/dashboard/asks`: review deck + filterable list for agent asks with
 * multi-image carousels, streaming video, Markdown bodies, keyboard
 * shortcuts, and a 3-second Undo toast before committing responses.
 */
export function AsksPage() {
  const { reportOpenAskCount } = useDashboard();
  const now = useNow(15_000);
  const [params, setParams] = useSearchParams();

  const view: ViewMode = params.get("view") === "list" ? "list" : "deck";
  const projectFilter = params.get("project")?.trim() ?? "";
  const rawPriority = params.get("priority");
  const priorityFilter: PriorityFilter =
    rawPriority === "now" || rawPriority === "soon" || rawPriority === "later" ? rawPriority : "";
  const rawStatus = params.get("status");
  const listStatus: ListStatus =
    rawStatus === "closed" || rawStatus === "all" ? rawStatus : "pending";
  const askParam = params.get("ask")?.trim() ?? "";

  const [rows] = useState(rowsThatFit);
  const [page, setPage] = useState(1);

  const [pendingAsks, setPendingAsks] = useState<InboxInteractionDto[] | null>(null);
  const [listAsks, setListAsks] = useState<InboxInteractionDto[] | null>(null);
  const [projects, setProjects] = useState<AskProjectSummaryDto[] | null>(null);
  const [error, setError] = useState<{ message: string; source: "load" | "action" } | null>(null);
  const fetchSeqRef = useRef(0);
  const noteFieldId = useId();
  const moreContextFieldId = useId();

  // Remember human names of projects so "All caught up on <name>" stays readable once empty.
  const projectNamesRef = useRef<Map<string, string>>(
    new Map([[UNFILED_VALUE, INBOX_UNFILED_PROJECT_NAME]]),
  );

  // Deck ordering & session progress state
  const [skippedIds, setSkippedIds] = useState<string[]>([]);
  const [pinnedAskId, setPinnedAskId] = useState<string | null>(() => askParam || null);
  const [answeredInSession, setAnsweredInSession] = useState(0);

  // Active card composer state
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [selectedOptions, setSelectedOptions] = useState<string[]>([]);
  const [replyText, setReplyText] = useState("");
  const [mediaIndex, setMediaIndex] = useState(0);

  // Modals
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [moreContextOpen, setMoreContextOpen] = useState(false);
  const [moreContextNote, setMoreContextNote] = useState("");
  const [viewingAsk, setViewingAsk] = useState<InboxInteractionDto | null>(null);

  // 3-second Undo queue + in-flight commits
  const [pendingCommit, setPendingCommit] = useState<PendingCommit | null>(null);
  const pendingCommitRef = useRef<PendingCommit | null>(null);
  const [committingIds, setCommittingIds] = useState<Set<string>>(() => new Set());
  const recentlyCommittedRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);

  // Draft restoration on Undo + rapid double-click guard across synchronous card swaps
  const restoredDraftRef = useRef<{ askId: string; draft: DraftSnapshot } | null>(null);
  const lastQueuedAtRef = useRef(0);

  // Polling pause guards (never disrupt someone typing or hovering a card)
  const hoveringCardRef = useRef(false);
  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const replyInputRef = useRef<HTMLTextAreaElement>(null);

  // Touch swipe state for approval / yes_no cards
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const swipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    locked: boolean;
    aborted: boolean;
  } | null>(null);

  const setFilter = useCallback(
    (next: Record<string, string>) => {
      const search = new URLSearchParams(params);
      for (const [key, value] of Object.entries(next)) {
        if (value) search.set(key, value);
        else search.delete(key);
      }
      if (search.get("view") === "deck") search.delete("view");
      if (search.get("status") === "pending") search.delete("status");
      if ("project" in next || "priority" in next) {
        setAnsweredInSession(0);
        setSkippedIds([]);
      }
      setPage(1);
      setParams(search, { replace: true });
    },
    [params, setParams],
  );

  // Sync incoming `?ask=<id>` deep-link once and clear the param so back/filter stays clean.
  useEffect(() => {
    if (!askParam) return;
    setPinnedAskId(askParam);
  }, [askParam]);

  const recordProjectNames = useCallback(
    (summary: readonly AskProjectSummaryDto[], asks: readonly InboxInteractionDto[]) => {
      const map = projectNamesRef.current;
      for (const entry of summary) {
        map.set(projectEntryValue(entry), entry.name);
      }
      for (const item of asks) {
        if (item.projectId && item.projectName) {
          map.set(item.projectId, item.projectName);
        }
      }
    },
    [],
  );

  const fetchAsks = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      const seq = ++fetchSeqRef.current;
      try {
        const wantListSeparate = view === "list" && listStatus !== "pending";
        const [pendingRes, listRes] = await Promise.all([
          api.listAsks({
            status: "pending",
            project: projectFilter || undefined,
            limit: 100,
          }),
          wantListSeparate
            ? api.listAsks({
                status: listStatus,
                project: projectFilter || undefined,
                limit: 100,
              })
            : Promise.resolve(null),
        ]);
        if (unmountedRef.current || seq !== fetchSeqRef.current) return;

        // Drop any id from recentlyCommitted once the server confirms it is no longer pending.
        const serverPendingIds = new Set(pendingRes.asks.map((item) => item.id));
        for (const id of [...recentlyCommittedRef.current]) {
          if (!serverPendingIds.has(id)) recentlyCommittedRef.current.delete(id);
        }

        const filteredServerPending = pendingRes.asks.filter(
          (item) => !recentlyCommittedRef.current.has(item.id),
        );
        setPendingAsks(filteredServerPending);
        setProjects(pendingRes.projects);
        recordProjectNames(pendingRes.projects, [...pendingRes.asks, ...(listRes?.asks ?? [])]);
        if (listRes) {
          setListAsks(listRes.asks);
        } else if (view === "list" && listStatus === "pending") {
          setListAsks(filteredServerPending);
        }
        setError((prev) => (!silent || prev?.source === "load" ? null : prev));
      } catch (err) {
        if (unmountedRef.current || seq !== fetchSeqRef.current) return;
        if (!silent) {
          setError({ message: errorMessage(err, "Could not load asks."), source: "load" });
        }
      }
    },
    [listStatus, projectFilter, recordProjectNames, view],
  );

  const fetchAsksRef = useRef(fetchAsks);
  fetchAsksRef.current = fetchAsks;

  useEffect(() => {
    void fetchAsks({ silent: false });
  }, [fetchAsks]);

  // Gentle 15-second background polling while visible and idle.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      if (pendingCommitRef.current !== null) return;
      if (hoveringCardRef.current && view === "deck") return;
      if (lightboxOpen || moreContextOpen || viewingAsk !== null) return;
      if (isInteractiveTypingTarget(document.activeElement)) return;
      void fetchAsks({ silent: true });
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [fetchAsks, lightboxOpen, moreContextOpen, view, viewingAsk]);

  const flushPending = useCallback(({ keepalive = false }: { keepalive?: boolean } = {}) => {
    const pending = pendingCommitRef.current;
    if (!pending) return;
    pendingCommitRef.current = null;
    window.clearTimeout(pending.timerId);

    const { ask, payload } = pending;
    recentlyCommittedRef.current.add(ask.id);

    if (!unmountedRef.current) {
      setPendingCommit(null);
      setCommittingIds((prev) => {
        const next = new Set(prev);
        next.add(ask.id);
        return next;
      });
    }

    void api
      .respondToInteraction(ask.id, payload, { keepalive })
      .then(() => {
        if (unmountedRef.current) return;
        // Keep committingIds + pendingAsks hiding the ask until the refresh returns
        // so optimistic project/sidebar badge counts do not briefly tick up by 1.
        void fetchAsksRef.current({ silent: true }).finally(() => {
          if (unmountedRef.current) return;
          setCommittingIds((prev) => {
            if (!prev.has(ask.id)) return prev;
            const next = new Set(prev);
            next.delete(ask.id);
            return next;
          });
          setPendingAsks((prev) => (prev ? prev.filter((item) => item.id !== ask.id) : prev));
        });
      })
      .catch((err) => {
        recentlyCommittedRef.current.delete(ask.id);
        if (unmountedRef.current) return;
        setCommittingIds((prev) => {
          if (!prev.has(ask.id)) return prev;
          const next = new Set(prev);
          next.delete(ask.id);
          return next;
        });
        const alreadyClosed =
          err instanceof ApiRequestError &&
          (err.status === 404 || err.status === 409 || err.status === 410);
        setError({
          message: errorMessage(
            err,
            alreadyClosed
              ? `“${ask.title}” was already closed.`
              : `Could not send response for “${ask.title}”.`,
          ),
          source: "action",
        });
        if (alreadyClosed) {
          void fetchAsksRef.current({ silent: true });
        } else {
          // Put the card back on top so the user can retry without losing it.
          setPendingAsks((prev) => {
            if (!prev) return [ask];
            return prev.some((item) => item.id === ask.id) ? prev : [ask, ...prev];
          });
          setPinnedAskId(ask.id);
          setAnsweredInSession((prev) => Math.max(0, prev - 1));
        }
      });
  }, []);

  const flushPendingRef = useRef(flushPending);
  flushPendingRef.current = flushPending;

  // Flush any pending undo commit on pagehide or actual route unmount only.
  useEffect(() => {
    unmountedRef.current = false;
    const onPageHide = () => {
      flushPendingRef.current({ keepalive: true });
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      unmountedRef.current = true;
      window.removeEventListener("pagehide", onPageHide);
      flushPendingRef.current({ keepalive: true });
    };
  }, []);

  // IDs hidden from the open deck while awaiting the 3s Undo timer or HTTP commit.
  const hiddenPendingIds = useMemo(() => {
    const ids = new Set<string>(committingIds);
    if (pendingCommit) ids.add(pendingCommit.ask.id);
    return ids;
  }, [committingIds, pendingCommit]);

  // Optimistically adjusted per-project counts reflecting the pending undo card.
  const effectiveProjects = useMemo<AskProjectSummaryDto[] | null>(() => {
    if (!projects) return null;
    if (hiddenPendingIds.size === 0) return projects;
    const decrements = new Map<string, number>();
    const counted = new Set<string>();
    if (pendingCommit) {
      counted.add(pendingCommit.ask.id);
      const key = askProjectKey(pendingCommit.ask);
      decrements.set(key, (decrements.get(key) ?? 0) + 1);
    }
    for (const item of pendingAsks ?? []) {
      if (hiddenPendingIds.has(item.id) && !counted.has(item.id)) {
        counted.add(item.id);
        const key = askProjectKey(item);
        decrements.set(key, (decrements.get(key) ?? 0) + 1);
      }
    }
    return projects
      .map((entry) => {
        const key = projectEntryValue(entry);
        const delta = decrements.get(key) ?? 0;
        return delta > 0 ? { ...entry, openCount: Math.max(0, entry.openCount - delta) } : entry;
      })
      .filter((entry) => entry.openCount > 0);
  }, [hiddenPendingIds, pendingAsks, pendingCommit, projects]);

  const totalOpenCount = useMemo<number | null>(() => {
    if (!effectiveProjects) return null;
    return effectiveProjects.reduce((sum, entry) => sum + entry.openCount, 0);
  }, [effectiveProjects]);

  useEffect(() => {
    if (totalOpenCount !== null) {
      reportOpenAskCount(totalOpenCount);
    }
  }, [reportOpenAskCount, totalOpenCount]);

  // Active open asks for the deck, ordered with pinned first and skipped at the back.
  const deckAsks = useMemo<InboxInteractionDto[] | null>(() => {
    if (pendingAsks === null) return null;
    const visible = pendingAsks.filter((item) => {
      if (hiddenPendingIds.has(item.id)) return false;
      if (priorityFilter && askPriority(item) !== priorityFilter) return false;
      return true;
    });
    const skippedRank = new Map(skippedIds.map((id, idx) => [id, idx]));
    return [...visible].sort((a, b) => {
      if (pinnedAskId) {
        if (a.id === pinnedAskId && b.id !== pinnedAskId) return -1;
        if (b.id === pinnedAskId && a.id !== pinnedAskId) return 1;
      }
      const sa = skippedRank.get(a.id);
      const sb = skippedRank.get(b.id);
      if (sa === undefined && sb !== undefined) return -1;
      if (sa !== undefined && sb === undefined) return 1;
      if (sa !== undefined && sb !== undefined) return sa - sb;
      return 0;
    });
  }, [hiddenPendingIds, pendingAsks, pinnedAskId, priorityFilter, skippedIds]);

  const currentAsk = deckAsks?.[0] ?? null;
  const currentAskId = currentAsk?.id ?? null;
  const currentVisualCount = useMemo(
    () => (currentAsk ? countVisualAttachments(currentAsk.ask?.attachments ?? []) : 0),
    [currentAsk],
  );

  const validSelectedOptions = useMemo(() => {
    if (currentAsk?.kind !== "choice") return [];
    const valid = new Set((currentAsk.ask?.options ?? []).map((opt) => opt.label));
    return selectedOptions.filter((label) => valid.has(label));
  }, [currentAsk, selectedOptions]);

  const resetComposer = useCallback(() => {
    setNote("");
    setNoteOpen(false);
    setSelectedOptions([]);
    setReplyText("");
    setMediaIndex(0);
    setMoreContextOpen(false);
    setMoreContextNote("");
  }, []);

  // Reset hover pause guard whenever leaving Deck mode.
  useEffect(() => {
    if (view !== "deck") hoveringCardRef.current = false;
  }, [view]);

  // Reset swipe geometry, hover pause latch, lightbox, and composer state whenever the top card changes,
  // preserving explicit draft restoration triggered by clicking Undo.
  const prevAskIdRef = useRef<string | null>(currentAskId);
  useEffect(() => {
    setDragX(0);
    setDragging(false);
    swipeRef.current = null;
    hoveringCardRef.current = false;

    if (prevAskIdRef.current === currentAskId) return;
    prevAskIdRef.current = currentAskId;

    const restored = restoredDraftRef.current;
    if (restored && restored.askId === currentAskId) {
      restoredDraftRef.current = null;
      setNote(restored.draft.note);
      setNoteOpen(restored.draft.noteOpen);
      setSelectedOptions(restored.draft.selectedOptions);
      setReplyText(restored.draft.replyText);
      setMediaIndex(restored.draft.mediaIndex);
      setMoreContextOpen(false);
      setMoreContextNote("");
      setLightboxOpen(false);
      return;
    }

    restoredDraftRef.current = null;
    resetComposer();
    setLightboxOpen(false);
  }, [currentAskId, resetComposer]);

  const queueAnswer = useCallback(
    (ask: InboxInteractionDto, payload: InteractionResponseInput, label: string, tone: Tone) => {
      // Immediately commit any earlier undoable answer before queuing the next.
      if (pendingCommitRef.current) {
        flushPendingRef.current({ keepalive: false });
      }
      restoredDraftRef.current = null;
      lastQueuedAtRef.current = Date.now();
      const askOptionLabels =
        ask.kind === "choice" ? new Set((ask.ask?.options ?? []).map((opt) => opt.label)) : null;
      const draft: DraftSnapshot = {
        note,
        noteOpen,
        selectedOptions: askOptionLabels
          ? selectedOptions.filter((option) => askOptionLabels.has(option))
          : [],
        replyText,
        mediaIndex,
      };
      resetComposer();
      setLightboxOpen(false);
      setError(null);
      setAnsweredInSession((prev) => prev + 1);
      if (pinnedAskId === ask.id) setPinnedAskId(null);

      const timerId = window.setTimeout(() => {
        flushPendingRef.current({ keepalive: false });
      }, UNDO_DURATION_MS);

      const next: PendingCommit = {
        ask,
        payload,
        label,
        tone,
        startedAt: Date.now(),
        timerId,
        draft,
      };
      pendingCommitRef.current = next;
      setPendingCommit(next);
    },
    [mediaIndex, note, noteOpen, pinnedAskId, replyText, resetComposer, selectedOptions],
  );

  const undoPending = useCallback(() => {
    const pending = pendingCommitRef.current;
    if (!pending) return;
    pendingCommitRef.current = null;
    window.clearTimeout(pending.timerId);
    lastQueuedAtRef.current = 0;
    const matchesCurrentDeck =
      (pendingAsks?.some((item) => item.id === pending.ask.id) ?? false) &&
      (!priorityFilter || askPriority(pending.ask) === priorityFilter);
    restoredDraftRef.current = { askId: pending.ask.id, draft: pending.draft };
    setPendingCommit(null);
    setSkippedIds((prev) => prev.filter((id) => id !== pending.ask.id));
    setPinnedAskId(pending.ask.id);
    if (matchesCurrentDeck) {
      setNote(pending.draft.note);
      setNoteOpen(pending.draft.noteOpen);
      setSelectedOptions(pending.draft.selectedOptions);
      setReplyText(pending.draft.replyText);
      setMediaIndex(pending.draft.mediaIndex);
      setMoreContextOpen(false);
      setMoreContextNote("");
      setLightboxOpen(false);
    }
    setAnsweredInSession((prev) => Math.max(0, prev - 1));
    setError(null);
  }, [pendingAsks, priorityFilter]);

  const skipCurrent = useCallback(() => {
    if (!currentAsk || !deckAsks || deckAsks.length <= 1) return;
    const id = currentAsk.id;
    resetComposer();
    if (pinnedAskId === id) setPinnedAskId(null);
    setSkippedIds((prev) => [...prev.filter((item) => item !== id), id]);
  }, [currentAsk, deckAsks, pinnedAskId, resetComposer]);

  const trimmedNote = note.trim() || undefined;

  const submitApprove = useCallback(
    (ask: InboxInteractionDto) => {
      if (Date.now() - lastQueuedAtRef.current < CARD_TRANSITION_GUARD_MS) return;
      if (ask.kind === "approval") {
        const label = ask.primaryLabel || "Approved";
        queueAnswer(
          ask,
          {
            action: "approve",
            actionDigest: ask.actionDigest,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
          ask.primaryLabel ? `Sent “${label}”` : "Approved",
          "ok",
        );
      } else if (ask.kind === "yes_no") {
        const label = ask.primaryLabel || "Yes";
        queueAnswer(
          ask,
          {
            action: "yes",
            actionDigest: ask.actionDigest,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
          `Answered ${label}`,
          "ok",
        );
      }
    },
    [queueAnswer, trimmedNote],
  );

  const submitDeny = useCallback(
    (ask: InboxInteractionDto) => {
      if (Date.now() - lastQueuedAtRef.current < CARD_TRANSITION_GUARD_MS) return;
      if (ask.kind === "approval") {
        const label = ask.secondaryLabel || "Denied";
        queueAnswer(
          ask,
          {
            action: "deny",
            actionDigest: ask.actionDigest,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
          ask.secondaryLabel ? `Sent “${label}”` : "Denied",
          "critical",
        );
      } else if (ask.kind === "yes_no") {
        const label = ask.secondaryLabel || "No";
        queueAnswer(
          ask,
          {
            action: "no",
            actionDigest: ask.actionDigest,
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
          `Answered ${label}`,
          "critical",
        );
      }
    },
    [queueAnswer, trimmedNote],
  );

  const toggleChoice = useCallback((ask: InboxInteractionDto, optionLabel: string) => {
    const multiple = ask.ask?.multiple === true;
    setSelectedOptions((prev) => {
      if (!multiple) {
        return prev[0] === optionLabel ? [] : [optionLabel];
      }
      return prev.includes(optionLabel)
        ? prev.filter((item) => item !== optionLabel)
        : [...prev, optionLabel];
    });
  }, []);

  const submitChoice = useCallback(
    (ask: InboxInteractionDto) => {
      const valid = new Set((ask.ask?.options ?? []).map((opt) => opt.label));
      const chosen = selectedOptions.filter((option) => valid.has(option));
      if (chosen.length === 0) return;
      const summary =
        chosen.length === 1 ? `Chose “${chosen[0]}”` : `Sent ${chosen.length} choices`;
      queueAnswer(
        ask,
        {
          action: "choose",
          options: chosen,
          actionDigest: ask.actionDigest,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        },
        summary,
        "ok",
      );
    },
    [queueAnswer, selectedOptions, trimmedNote],
  );

  const submitReply = useCallback(
    (ask: InboxInteractionDto) => {
      const response = replyText.trim();
      if (!response) return;
      queueAnswer(
        ask,
        {
          action: "reply",
          response,
          actionDigest: ask.actionDigest,
        },
        "Reply sent",
        "ok",
      );
    },
    [queueAnswer, replyText],
  );

  const submitMoreContext = useCallback(
    (ask: InboxInteractionDto, detail: string) => {
      const clean = detail.trim() || undefined;
      queueAnswer(
        ask,
        {
          action: "more_context",
          actionDigest: ask.actionDigest,
          ...(clean ? { note: clean } : {}),
        },
        "Asked for more context",
        "warning",
      );
    },
    [queueAnswer],
  );

  const submitDismiss = useCallback(
    (ask: InboxInteractionDto) => {
      queueAnswer(
        ask,
        {
          action: "dismiss",
          actionDigest: ask.actionDigest,
        },
        "Dismissed",
        "neutral",
      );
    },
    [queueAnswer],
  );

  const toggleNoteAndFocus = useCallback(() => {
    if (currentAsk?.kind === "reply") {
      replyInputRef.current?.focus();
      return;
    }
    setNoteOpen((prev) => {
      const next = !prev;
      if (next) {
        window.requestAnimationFrame(() => noteInputRef.current?.focus());
      }
      return next;
    });
  }, [currentAsk?.kind]);

  // Global keyboard shortcuts for Deck mode (paused in inputs and dialogs).
  useEffect(() => {
    const anyDialogOpen = lightboxOpen || moreContextOpen || viewingAsk !== null;
    if (anyDialogOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isInteractiveTypingTarget(event.target)) return;

      const key = event.key.toLowerCase();

      // Undo works from either view or even after clearing the last card.
      if (key === "z" && pendingCommitRef.current) {
        event.preventDefault();
        undoPending();
        return;
      }

      if (view !== "deck" || !currentAsk) return;

      if (currentAsk.kind === "approval" || currentAsk.kind === "yes_no") {
        if (key === "a" || key === "y") {
          event.preventDefault();
          submitApprove(currentAsk);
          return;
        }
        if (key === "d" || key === "n") {
          event.preventDefault();
          submitDeny(currentAsk);
          return;
        }
      }

      if (currentAsk.kind === "choice") {
        if (/^[1-8]$/.test(key)) {
          const idx = Number.parseInt(key, 10) - 1;
          const option = currentAsk.ask?.options?.[idx];
          if (option) {
            event.preventDefault();
            toggleChoice(currentAsk, option.label);
          }
          return;
        }
        if (
          event.key === "Enter" &&
          validSelectedOptions.length > 0 &&
          !(event.target instanceof HTMLElement && event.target.closest("button, a"))
        ) {
          event.preventDefault();
          submitChoice(currentAsk);
          return;
        }
      }

      if (key === "s") {
        if (deckAsks && deckAsks.length > 1) {
          event.preventDefault();
          skipCurrent();
        }
        return;
      }

      if (key === "c") {
        event.preventDefault();
        toggleNoteAndFocus();
        return;
      }

      if (
        (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
        currentVisualCount > 1 &&
        !(
          event.target instanceof HTMLVideoElement ||
          event.target instanceof HTMLAudioElement ||
          (event.target instanceof HTMLElement && event.target.closest("video, audio"))
        )
      ) {
        event.preventDefault();
        setMediaIndex((prev) =>
          event.key === "ArrowLeft"
            ? (prev - 1 + currentVisualCount) % currentVisualCount
            : (prev + 1) % currentVisualCount,
        );
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    currentAsk,
    currentVisualCount,
    deckAsks,
    lightboxOpen,
    moreContextOpen,
    validSelectedOptions.length,
    skipCurrent,
    submitApprove,
    submitChoice,
    submitDeny,
    toggleChoice,
    toggleNoteAndFocus,
    undoPending,
    view,
    viewingAsk,
  ]);

  // Project dropdown options — keep active filter visible even after hitting 0 open.
  const projectOptions = useMemo(() => {
    const entries = effectiveProjects ?? [];
    const total = totalOpenCount;
    const opts: Array<{ value: string; label: string }> = [
      {
        value: "",
        label: total === null ? "All projects" : `All projects (${total})`,
      },
    ];
    let matchedCurrent = !projectFilter;
    for (const entry of entries) {
      const value = projectEntryValue(entry);
      if (
        projectFilter &&
        (value === projectFilter || entry.name.toLowerCase() === projectFilter.toLowerCase())
      ) {
        matchedCurrent = true;
      }
      opts.push({
        value,
        label: `${entry.name} (${entry.openCount})`,
      });
    }
    if (projectFilter && !matchedCurrent) {
      const remembered =
        projectNamesRef.current.get(projectFilter) ??
        (projectFilter.toLowerCase() === UNFILED_VALUE
          ? INBOX_UNFILED_PROJECT_NAME
          : projectFilter);
      opts.push({ value: projectFilter, label: `${remembered} (0)` });
    }
    return opts;
  }, [effectiveProjects, projectFilter, totalOpenCount]);

  // Resolve active value for Select when someone deep-linked by project name.
  const selectProjectValue = useMemo(() => {
    if (!projectFilter) return "";
    const exact = projectOptions.find((opt) => opt.value === projectFilter);
    if (exact) return exact.value;
    const byName = (effectiveProjects ?? []).find(
      (entry) => entry.name.toLowerCase() === projectFilter.toLowerCase(),
    );
    return byName ? projectEntryValue(byName) : projectFilter;
  }, [effectiveProjects, projectFilter, projectOptions]);

  const selectedProjectLabel = useMemo(() => {
    if (!projectFilter) return "All projects";
    const entry = (effectiveProjects ?? []).find(
      (item) =>
        projectEntryValue(item) === selectProjectValue ||
        item.name.toLowerCase() === projectFilter.toLowerCase(),
    );
    if (entry) return entry.name;
    return (
      projectNamesRef.current.get(projectFilter) ??
      (projectFilter.toLowerCase() === UNFILED_VALUE ? INBOX_UNFILED_PROJECT_NAME : projectFilter)
    );
  }, [effectiveProjects, projectFilter, selectProjectValue]);

  const nextProjectWithOpen = useMemo(() => {
    const entries = effectiveProjects ?? [];
    for (const entry of entries) {
      const value = projectEntryValue(entry);
      if (entry.openCount > 0 && value !== selectProjectValue) {
        return { value, name: entry.name, openCount: entry.openCount };
      }
    }
    return null;
  }, [effectiveProjects, selectProjectValue]);

  // List view source + pagination
  const tableSource = useMemo<InboxInteractionDto[] | null>(() => {
    const raw = listStatus === "pending" ? pendingAsks : listAsks;
    if (raw === null) return null;
    return raw.filter((item) => {
      if (listStatus === "pending" && hiddenPendingIds.has(item.id)) return false;
      if (priorityFilter && askPriority(item) !== priorityFilter) return false;
      return true;
    });
  }, [hiddenPendingIds, listAsks, listStatus, pendingAsks, priorityFilter]);

  const pageCount = Math.max(1, Math.ceil((tableSource?.length ?? 0) / rows));
  const currentPage = Math.min(page, pageCount);
  const shownRows = tableSource?.slice((currentPage - 1) * rows, currentPage * rows) ?? null;

  const openInDeck = useCallback(
    (askId: string) => {
      resetComposer();
      setSkippedIds((prev) => prev.filter((id) => id !== askId));
      setPinnedAskId(askId);
      setFilter({ view: "deck", ask: "" });
    },
    [resetComposer, setFilter],
  );

  // Touch swipe handlers for approval / yes_no cards (keeps desktop text selection intact).
  const canSwipe =
    currentAsk !== null && (currentAsk.kind === "approval" || currentAsk.kind === "yes_no");

  const onCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!canSwipe || event.pointerType !== "touch") return;
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("button, a, input, textarea, video, [role='menu'], [role='tab']")
    ) {
      return;
    }
    swipeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      locked: false,
      aborted: false,
    };
  };

  const onCardPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = swipeRef.current;
    if (!state || state.pointerId !== event.pointerId || state.aborted) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.locked) {
      if (Math.abs(dy) > SWIPE_START_PX && Math.abs(dy) > Math.abs(dx)) {
        state.aborted = true;
        return;
      }
      if (Math.abs(dx) > SWIPE_START_PX && Math.abs(dx) > Math.abs(dy) * 1.4) {
        state.locked = true;
        setDragging(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore capture errors on synthetic touch events.
        }
      } else {
        return;
      }
    }
    setDragX(Math.max(-180, Math.min(180, dx)));
  };

  const releaseSwipeCapture = (target: HTMLDivElement, pointerId: number, locked: boolean) => {
    if (!locked) return;
    try {
      if (target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore capture errors on synthetic touch events.
    }
  };

  const cancelSwipe = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = swipeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    releaseSwipeCapture(event.currentTarget, event.pointerId, state.locked);
    swipeRef.current = null;
    setDragging(false);
    setDragX(0);
  };

  const finishSwipe = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = swipeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const locked = state.locked;
    const finalX = event.clientX - state.startX;
    releaseSwipeCapture(event.currentTarget, event.pointerId, locked);
    swipeRef.current = null;
    setDragging(false);
    setDragX(0);
    if (!locked || !currentAsk) return;
    if (finalX >= SWIPE_THRESHOLD_PX) {
      submitApprove(currentAsk);
    } else if (finalX <= -SWIPE_THRESHOLD_PX) {
      submitDeny(currentAsk);
    }
  };

  const swipeHint =
    dragging && currentAsk && Math.abs(dragX) >= 36
      ? dragX > 0
        ? {
            label: currentAsk.primaryLabel || (currentAsk.kind === "approval" ? "Approve" : "Yes"),
            tone: "ok" as Tone,
          }
        : {
            label: currentAsk.secondaryLabel || (currentAsk.kind === "approval" ? "Deny" : "No"),
            tone: "critical" as Tone,
          }
      : null;

  const remainingInDeck = deckAsks?.length ?? 0;
  const sessionTotal = Math.max(remainingInDeck, remainingInDeck + answeredInSession);
  const currentCardNumber =
    remainingInDeck > 0 ? Math.min(answeredInSession + 1, sessionTotal) : sessionTotal;
  const progressValue = sessionTotal > 0 ? (currentCardNumber / sessionTotal) * 100 : 0;

  return (
    <div>
      <PageHeader
        description="Questions and visual reviews waiting from your agents."
        title="Asks"
      />

      <Toolbar>
        <SegmentedControl
          label="Asks view"
          onChange={(next) => setFilter({ view: next })}
          options={[
            { value: "deck", label: "Deck", count: totalOpenCount },
            { value: "list", label: "List" },
          ]}
          value={view}
        />
        <ToolbarSpacer />
        {view === "list" ? (
          <Select
            aria-label="Status"
            className="min-w-0 flex-1 sm:w-32 sm:flex-none"
            onValueChange={(value) => setFilter({ status: value })}
            options={[
              { value: "pending", label: "Open" },
              { value: "closed", label: "Closed" },
              { value: "all", label: "All" },
            ]}
            value={listStatus}
          />
        ) : null}
        <Select
          aria-label="Project"
          className="min-w-0 flex-1 sm:w-52 sm:flex-none"
          disabled={projects === null}
          onValueChange={(value) => setFilter({ project: value })}
          options={projectOptions}
          value={selectProjectValue}
        />
        <Select
          aria-label="Priority"
          className="min-w-0 flex-1 sm:w-36 sm:flex-none"
          onValueChange={(value) => setFilter({ priority: value })}
          options={[
            { value: "", label: "Any priority" },
            { value: "now", label: "Now" },
            { value: "soon", label: "Soon" },
            { value: "later", label: "Later" },
          ]}
          value={priorityFilter}
        />
      </Toolbar>

      {error ? (
        <p className="mb-4 text-small text-critical-fg" role="alert">
          {error.message}
        </p>
      ) : null}

      {view === "deck" ? (
        deckAsks === null ? (
          error?.source === "load" ? (
            <div className="mx-auto max-w-3xl pt-4">
              <EmptyState
                action={
                  <Button onClick={() => void fetchAsks({ silent: false })} variant="secondary">
                    Retry
                  </Button>
                }
                description="Asks will refresh automatically once the connection recovers."
                title="Could not load asks"
              />
            </div>
          ) : (
            <DeckSkeleton />
          )
        ) : currentAsk === null ? (
          <div className="mx-auto max-w-3xl pt-4">
            <EmptyState
              action={
                <>
                  {priorityFilter ? (
                    <Button onClick={() => setFilter({ priority: "" })} variant="secondary">
                      Clear priority filter
                    </Button>
                  ) : null}
                  {nextProjectWithOpen ? (
                    <Button
                      onClick={() =>
                        setFilter({ project: nextProjectWithOpen.value, priority: "" })
                      }
                      variant="primary"
                    >
                      Review {nextProjectWithOpen.name} ({nextProjectWithOpen.openCount})
                    </Button>
                  ) : null}
                  {projectFilter && !nextProjectWithOpen ? (
                    <Button
                      onClick={() => setFilter({ project: "", priority: "" })}
                      variant="secondary"
                    >
                      Show all projects
                    </Button>
                  ) : null}
                  <Button
                    onClick={() => setFilter({ view: "list", status: "closed" })}
                    variant={nextProjectWithOpen ? "secondary" : "primary"}
                  >
                    View closed history
                  </Button>
                </>
              }
              description={
                priorityFilter
                  ? "No open asks match that priority right now."
                  : projectFilter
                    ? nextProjectWithOpen
                      ? `${nextProjectWithOpen.openCount} waiting in ${nextProjectWithOpen.name}.`
                      : "Nothing waiting in this project right now."
                    : "Questions and visual reviews sent by your agents appear here."
              }
              icon={<CheckDoneIcon />}
              title={
                projectFilter
                  ? `All caught up on ${selectedProjectLabel}`
                  : priorityFilter
                    ? "No matching asks"
                    : "All caught up"
              }
            />
          </div>
        ) : (
          <div
            className={cn(
              "mx-auto w-full pb-16",
              hasContextRail(currentAsk) ? "max-w-5xl" : "max-w-3xl",
            )}
          >
            {/* Progress strip */}
            <div className="mb-3 flex items-center gap-3">
              <span className="shrink-0 text-small text-fg-muted tabular-nums">
                Card {currentCardNumber} of {sessionTotal}
              </span>
              <Progress className="flex-1" label="Deck review progress" value={progressValue} />
              {remainingInDeck > 1 ? (
                <span className="shrink-0 text-micro text-fg-disabled tabular-nums">
                  {remainingInDeck - 1} waiting
                </span>
              ) : null}
            </div>

            <div
              className={cn(
                "grid grid-cols-1 items-start gap-6",
                hasContextRail(currentAsk) && "lg:grid-cols-[minmax(0,1fr)_280px]",
              )}
            >
              {/* Main review card */}
              <div className="min-w-0">
                <article
                  className={cn(
                    "fade-in overflow-hidden rounded-card border border-edge-strong bg-band",
                    !dragging && "t-move",
                  )}
                  key={currentAsk.id}
                  onPointerCancel={cancelSwipe}
                  onPointerDown={onCardPointerDown}
                  onPointerEnter={(event) => {
                    if (event.pointerType === "mouse") hoveringCardRef.current = true;
                  }}
                  onPointerLeave={(event) => {
                    if (event.pointerType === "mouse") hoveringCardRef.current = false;
                  }}
                  onPointerMove={onCardPointerMove}
                  onPointerUp={finishSwipe}
                  style={dragX !== 0 ? { translate: `${dragX}px 0` } : undefined}
                >
                  {/* Top metadata strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge px-5 py-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Badge tone={PRIORITY_META[askPriority(currentAsk)].tone}>
                        {PRIORITY_META[askPriority(currentAsk)].label}
                      </Badge>
                      {!projectFilter ? (
                        <Chip className="max-w-40 truncate">{askProjectLabel(currentAsk)}</Chip>
                      ) : null}
                      <span
                        className="truncate text-small text-fg-muted"
                        title={currentAsk.sourceName}
                      >
                        {currentAsk.sourceName}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {swipeHint ? (
                        <Badge tone={swipeHint.tone}>{swipeHint.label}</Badge>
                      ) : (
                        <ExpiryLabel expiresAt={currentAsk.expiresAt} now={now} />
                      )}
                      <DropdownMenu
                        align="end"
                        label="Ask actions"
                        menuClassName="w-52"
                        trigger={(props) => (
                          <IconButton
                            {...props}
                            icon={<MoreIcon />}
                            label="More actions"
                            size="sm"
                            variant="ghost"
                          />
                        )}
                      >
                        {(close) => (
                          <>
                            <button
                              className={menuItemStyles}
                              onClick={() => {
                                close();
                                setMoreContextNote(note);
                                setMoreContextOpen(true);
                              }}
                              role="menuitem"
                              type="button"
                            >
                              Ask for more context
                            </button>
                            <button
                              aria-disabled={remainingInDeck <= 1 || undefined}
                              className={menuItemStyles}
                              disabled={remainingInDeck <= 1}
                              onClick={() => {
                                close();
                                skipCurrent();
                              }}
                              role="menuitem"
                              type="button"
                            >
                              Skip to back
                            </button>
                            <MenuDivider />
                            <button
                              className={cn(menuItemStyles, "text-critical-fg")}
                              onClick={() => {
                                close();
                                submitDismiss(currentAsk);
                              }}
                              role="menuitem"
                              type="button"
                            >
                              Dismiss
                            </button>
                          </>
                        )}
                      </DropdownMenu>
                    </div>
                  </div>

                  {/* Media stage */}
                  {currentAsk.ask && currentAsk.ask.attachments.length > 0 ? (
                    <div className="px-5 pt-5">
                      <AskMedia
                        activeIndex={mediaIndex}
                        attachments={currentAsk.ask.attachments}
                        onActiveIndexChange={setMediaIndex}
                        onLightboxChange={setLightboxOpen}
                      />
                    </div>
                  ) : null}

                  {/* Body: title, prompt, markdown, interactive options/composer */}
                  <div className="min-w-0 space-y-4 px-5 py-5">
                    <div className="min-w-0 space-y-1.5">
                      <h2 className="text-[1.0625rem] leading-6 font-medium break-words text-pretty text-fg">
                        {currentAsk.title}
                      </h2>
                      {currentAsk.prompt.trim() !== currentAsk.title.trim() ? (
                        <p className="text-body leading-relaxed break-words whitespace-pre-line text-pretty text-fg/90">
                          {currentAsk.prompt}
                        </p>
                      ) : null}
                    </div>

                    {currentAsk.ask?.body ? (
                      <div className="min-w-0 border-t border-edge pt-4">
                        <AskMarkdown content={currentAsk.ask.body} />
                      </div>
                    ) : null}

                    {/* Choice option rows */}
                    {currentAsk.kind === "choice" && currentAsk.ask ? (
                      <ChoiceOptionList
                        multiple={currentAsk.ask.multiple}
                        onToggle={(label) => toggleChoice(currentAsk, label)}
                        options={currentAsk.ask.options}
                        selected={validSelectedOptions}
                      />
                    ) : null}

                    {/* Reply composer */}
                    {currentAsk.kind === "reply" ? (
                      <div className="pt-1">
                        <Textarea
                          aria-label="Reply"
                          maxLength={ASK_LIMITS.replyChars}
                          onChange={(event) => setReplyText(event.target.value)}
                          onKeyDown={(event) => {
                            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                              event.preventDefault();
                              submitReply(currentAsk);
                            }
                          }}
                          placeholder="Write your reply…"
                          ref={replyInputRef}
                          rows={3}
                          value={replyText}
                        />
                      </div>
                    ) : null}

                    {/* Optional note composer for approval / yes_no / choice */}
                    {currentAsk.kind !== "reply" && noteOpen ? (
                      <div className="pt-1">
                        <Field
                          hint={
                            note.length > ASK_LIMITS.noteChars - 200
                              ? `${note.length} / ${ASK_LIMITS.noteChars}`
                              : "Sent along with your answer."
                          }
                          htmlFor={noteFieldId}
                          label="Note"
                          optional
                        >
                          <Textarea
                            className="min-h-[68px]"
                            id={noteFieldId}
                            maxLength={ASK_LIMITS.noteChars}
                            onChange={(event) => setNote(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                event.stopPropagation();
                                setNoteOpen(false);
                              }
                            }}
                            placeholder="Add context or follow-up instructions…"
                            ref={noteInputRef}
                            rows={2}
                            value={note}
                          />
                        </Field>
                      </div>
                    ) : null}
                  </div>

                  {/* Pinned footer action bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge bg-band px-5 py-4">
                    <div className="flex flex-wrap items-center gap-2">
                      {currentAsk.kind === "approval" || currentAsk.kind === "yes_no" ? (
                        <>
                          <Button onClick={() => submitDeny(currentAsk)} variant="danger">
                            {currentAsk.secondaryLabel ||
                              (currentAsk.kind === "approval" ? "Deny" : "No")}
                          </Button>
                          <Button onClick={() => submitApprove(currentAsk)} variant="primary">
                            {currentAsk.primaryLabel ||
                              (currentAsk.kind === "approval" ? "Approve" : "Yes")}
                          </Button>
                        </>
                      ) : currentAsk.kind === "choice" ? (
                        <Button
                          disabled={validSelectedOptions.length === 0}
                          onClick={() => submitChoice(currentAsk)}
                          variant="primary"
                        >
                          {currentAsk.ask?.multiple && validSelectedOptions.length > 0
                            ? `Send (${validSelectedOptions.length})`
                            : "Send"}
                        </Button>
                      ) : (
                        <Button
                          disabled={replyText.trim().length === 0}
                          onClick={() => submitReply(currentAsk)}
                          variant="primary"
                        >
                          Send
                        </Button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {currentAsk.kind !== "reply" ? (
                        <Button
                          onClick={toggleNoteAndFocus}
                          size="sm"
                          variant={noteOpen || note.trim() ? "secondary" : "ghost"}
                        >
                          {note.trim() ? "Edit note" : noteOpen ? "Hide note" : "Add note"}
                        </Button>
                      ) : null}
                      <Button
                        disabled={remainingInDeck <= 1}
                        onClick={skipCurrent}
                        size="sm"
                        variant="ghost"
                      >
                        Skip
                      </Button>
                    </div>
                  </div>
                </article>

                {/* Subtle stacked card edge cue when more asks are waiting */}
                {remainingInDeck > 1 ? (
                  <div
                    aria-hidden="true"
                    className="mx-3 h-1.5 rounded-b-card border-x border-b border-edge bg-band/40"
                  />
                ) : null}
                {remainingInDeck > 2 ? (
                  <div
                    aria-hidden="true"
                    className="mx-6 h-1 rounded-b-card border-x border-b border-edge/60 bg-band/20"
                  />
                ) : null}

                {/* Quiet keyboard shortcuts hint row */}
                <ShortcutHints
                  canSkip={remainingInDeck > 1}
                  hasUndo={pendingCommit !== null}
                  kind={currentAsk.kind}
                  optionCount={currentAsk.ask?.options?.length ?? 0}
                  primaryLabel={currentAsk.primaryLabel}
                  secondaryLabel={currentAsk.secondaryLabel}
                  visualCount={currentVisualCount}
                />
              </div>

              {/* Quiet hairline Context side rail (not a nested card) */}
              {hasContextRail(currentAsk) ? <AskContextRail ask={currentAsk} now={now} /> : null}
            </div>
          </div>
        )
      ) : (
        /* List view */
        <div>
          <Table columns={TABLE_COLUMNS} label="Asks" rows={rows}>
            {shownRows === null ? (
              error?.source === "load" ? (
                <TableEmpty columns={TABLE_COLUMNS} title="Could not load asks">
                  <button
                    className="link"
                    onClick={() => void fetchAsks({ silent: false })}
                    type="button"
                  >
                    Retry
                  </button>
                </TableEmpty>
              ) : (
                <TableSkeleton columns={TABLE_COLUMNS} rows={rows} />
              )
            ) : shownRows.length === 0 ? (
              <TableEmpty
                columns={TABLE_COLUMNS}
                title={
                  projectFilter || priorityFilter
                    ? "No asks match"
                    : listStatus === "closed"
                      ? "No closed asks yet"
                      : listStatus === "all"
                        ? "No asks yet"
                        : "All caught up"
                }
              >
                {projectFilter || priorityFilter ? (
                  <button
                    className="link"
                    onClick={() => setFilter({ project: "", priority: "" })}
                    type="button"
                  >
                    Clear the filters
                  </button>
                ) : listStatus === "pending" ? (
                  "Nothing is waiting for review right now."
                ) : (
                  "Asks sent by your agents appear here."
                )}
              </TableEmpty>
            ) : (
              shownRows.map((item) => (
                <AskTableRow
                  item={item}
                  key={`${listStatus}:${projectFilter}:${priorityFilter}:${item.id}`}
                  now={now}
                  onReview={() => openInDeck(item.id)}
                  onView={() => setViewingAsk(item)}
                />
              ))
            )}
          </Table>

          <div className="mt-4 flex min-h-9 flex-wrap items-center justify-end gap-4">
            <Pagination onPage={setPage} page={currentPage} pageCount={pageCount} />
          </div>
        </div>
      )}

      {/* Ask for more context dialog */}
      <Dialog
        description="The agent will receive your request and can send an updated ask with more detail."
        footer={
          <DialogFooter>
            <Button onClick={() => setMoreContextOpen(false)}>Cancel</Button>
            <Button
              onClick={() => {
                if (!currentAsk) return;
                setMoreContextOpen(false);
                submitMoreContext(currentAsk, moreContextNote);
              }}
              variant="primary"
            >
              Send request
            </Button>
          </DialogFooter>
        }
        onClose={() => setMoreContextOpen(false)}
        open={moreContextOpen && currentAsk !== null}
        size="sm"
        title="Ask for more context"
      >
        <Field htmlFor={moreContextFieldId} label="What do you need?" optional>
          <Textarea
            data-autofocus
            id={moreContextFieldId}
            maxLength={ASK_LIMITS.noteChars}
            onChange={(event) => setMoreContextNote(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && currentAsk) {
                event.preventDefault();
                setMoreContextOpen(false);
                submitMoreContext(currentAsk, moreContextNote);
              }
            }}
            placeholder="e.g. Share the diff summary or explain why option 2 is slower…"
            rows={3}
            value={moreContextNote}
          />
        </Field>
      </Dialog>

      {/* Read-only closed ask detail dialog */}
      <Dialog
        description={
          viewingAsk
            ? `${askProjectLabel(viewingAsk)} · ${viewingAsk.sourceName} · ${fullTime(viewingAsk.createdAt)}`
            : undefined
        }
        footer={
          viewingAsk ? (
            <DialogFooter>
              {viewingAsk.status === "pending" ? (
                <Button
                  onClick={() => {
                    const id = viewingAsk.id;
                    setViewingAsk(null);
                    openInDeck(id);
                  }}
                  variant="primary"
                >
                  Review in deck
                </Button>
              ) : null}
              <Button
                onClick={() => setViewingAsk(null)}
                variant={viewingAsk.status === "pending" ? "secondary" : "primary"}
              >
                Close
              </Button>
            </DialogFooter>
          ) : null
        }
        onClose={() => setViewingAsk(null)}
        open={viewingAsk !== null}
        size="lg"
        title={viewingAsk?.title ?? "Ask"}
      >
        {viewingAsk ? <ClosedAskDetail ask={viewingAsk} now={now} /> : null}
      </Dialog>

      {/* 3-second floating Undo toast */}
      {pendingCommit ? (
        <UndoToast
          commit={pendingCommit}
          key={`${pendingCommit.ask.id}:${pendingCommit.startedAt}`}
          onUndo={undoPending}
        />
      ) : null}
    </div>
  );
}

function ChoiceOptionList({
  options,
  multiple,
  selected,
  onToggle,
}: {
  options: readonly { label: string; detail: string | null; recommended: boolean }[];
  multiple: boolean;
  selected: readonly string[];
  onToggle: (label: string) => void;
}) {
  const groupName = useId();
  return (
    <fieldset className="m-0 space-y-2 border-0 p-0 pt-1">
      <legend className="sr-only">
        {multiple ? "Choose one or more options" : "Choose an option"}
      </legend>
      {multiple ? <p className="text-micro text-fg-muted">Select one or more options.</p> : null}
      {options.map((option, idx) => {
        const isSelected = selected.includes(option.label);
        return (
          <label
            className={cn(
              "flex w-full cursor-pointer items-start gap-3 rounded-control px-3.5 py-2.5 text-left select-none t-quick has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-edge-focus",
              isSelected ? "sunk border-edge-focus bg-pit" : "raised hover:bg-control-hover",
            )}
            key={option.label}
          >
            <input
              checked={isSelected}
              className="sr-only"
              data-focus="wrapped"
              name={groupName}
              onChange={() => onToggle(option.label)}
              type={multiple ? "checkbox" : "radio"}
              value={option.label}
            />
            <Kbd className={cn("mt-0.5", isSelected && "border-edge-focus bg-control text-fg")}>
              {idx + 1}
            </Kbd>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-body font-medium break-words text-fg">{option.label}</span>
                {option.recommended ? <Badge tone="ok">Recommended</Badge> : null}
              </span>
              {option.detail ? (
                <span className="mt-0.5 block text-small break-words text-fg-muted">
                  {option.detail}
                </span>
              ) : null}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "mt-0.5 grid size-5 shrink-0 place-items-center text-fg t-quick",
                isSelected ? "opacity-100" : "opacity-0",
              )}
            >
              <CheckIcon className="size-4" />
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function ExpiryLabel({ expiresAt, now }: { expiresAt: string; now: number }) {
  const { label, urgent } = formatExpiry(expiresAt, now);
  return (
    <time
      className={cn(
        "text-micro whitespace-nowrap tabular-nums",
        urgent ? "text-critical-fg" : "text-fg-muted",
      )}
      dateTime={expiresAt}
      title={`Expires ${fullTime(expiresAt)}`}
    >
      {label}
    </time>
  );
}

function AskContextRail({ ask, now }: { ask: InboxInteractionDto; now: number }) {
  const ctx = ask.ask?.context;
  const links = safeHttpsLinks(ask.ask?.links);
  const rowCls = "py-2 sm:grid-cols-[84px_minmax(0,1fr)] sm:gap-3";

  const rows: Array<{ key: string; label: string; value: string; mono?: boolean }> = [
    { key: "agent", label: "Agent", value: ask.sourceName },
  ];
  if (ctx?.client) rows.push({ key: "client", label: "Client", value: ctx.client });
  rows.push({ key: "project", label: "Project", value: askProjectLabel(ask) });
  if (ctx?.repo) rows.push({ key: "repo", label: "Repo", value: ctx.repo });
  if (ctx?.branch) rows.push({ key: "branch", label: "Branch", value: ctx.branch, mono: true });
  if (ctx?.model) rows.push({ key: "model", label: "Model", value: ctx.model });
  if (ctx?.machine) rows.push({ key: "machine", label: "Machine", value: ctx.machine });
  if (ctx?.sessionTitle || ctx?.sessionId) {
    rows.push({
      key: "session",
      label: "Session",
      value: ctx.sessionTitle ?? ctx.sessionId ?? "",
      mono: !ctx.sessionTitle,
    });
  }
  if (ctx?.directory) {
    rows.push({ key: "directory", label: "Directory", value: ctx.directory, mono: true });
  }

  return (
    <aside aria-label="Ask context" className="min-w-0 space-y-5">
      <div>
        <h3 className="mb-2 text-[11px] font-medium tracking-[0.06em] uppercase text-fg-muted">
          Context
        </h3>
        <KeyValueList>
          {rows.map((row) => (
            <KeyValueRow
              className={rowCls}
              key={row.key}
              label={row.label}
              mono={row.mono}
              value={
                <span className="block truncate text-small" title={row.value}>
                  {row.value}
                </span>
              }
            />
          ))}
          <KeyValueRow
            className={rowCls}
            label="Sent"
            value={
              <time
                className="block truncate text-small text-fg-muted tabular-nums"
                dateTime={ask.createdAt}
                title={fullTime(ask.createdAt)}
              >
                {shortRelativeTime(ask.createdAt)}
              </time>
            }
          />
          {ask.status === "pending" ? (
            <KeyValueRow
              className={rowCls}
              label="Expires"
              value={<ExpiryLabel expiresAt={ask.expiresAt} now={now} />}
            />
          ) : null}
        </KeyValueList>
      </div>

      {links.length > 0 ? (
        <div>
          <h3 className="mb-2 text-[11px] font-medium tracking-[0.06em] uppercase text-fg-muted">
            Links
          </h3>
          <ul className="divide-y divide-edge border-y border-edge">
            {links.map((link) => (
              <li key={`${link.url}:${link.title}`}>
                <a
                  className="group flex items-center justify-between gap-2 py-2.5 text-small text-fg t-quick hover:text-primary-hover"
                  href={link.url}
                  rel="noopener noreferrer"
                  target="_blank"
                  title={link.url}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{link.title}</span>
                    <span className="block truncate text-micro text-fg-muted">
                      {safeHostname(link.url)}
                    </span>
                  </span>
                  <ArrowUpRightIcon className="size-3.5 shrink-0 text-fg-muted t-quick group-hover:text-fg" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}

function ShortcutHints({
  kind,
  optionCount,
  primaryLabel,
  secondaryLabel,
  visualCount,
  canSkip,
  hasUndo,
}: {
  kind: InteractionKind;
  optionCount: number;
  primaryLabel: string | null;
  secondaryLabel: string | null;
  visualCount: number;
  canSkip: boolean;
  hasUndo: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className="mt-3 hidden flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-micro text-fg-muted sm:flex"
    >
      {kind === "approval" ? (
        <>
          <Hint keys={["A"]} label={primaryLabel || "Approve"} />
          <Hint keys={["D"]} label={secondaryLabel || "Deny"} />
          <Hint keys={["C"]} label="Note" />
        </>
      ) : kind === "yes_no" ? (
        <>
          <Hint keys={["Y"]} label={primaryLabel || "Yes"} />
          <Hint keys={["N"]} label={secondaryLabel || "No"} />
          <Hint keys={["C"]} label="Note" />
        </>
      ) : kind === "choice" ? (
        <>
          {optionCount > 0 ? (
            <Hint keys={[optionCount === 1 ? "1" : `1–${optionCount}`]} label="Pick" />
          ) : null}
          <Hint keys={["↵"]} label="Send" />
          <Hint keys={["C"]} label="Note" />
        </>
      ) : (
        <Hint keys={["⌘", "↵"]} label="Send" />
      )}
      {canSkip ? <Hint keys={["S"]} label="Skip" /> : null}
      {visualCount > 1 ? <Hint keys={["←", "→"]} label="Media" /> : null}
      {hasUndo ? <Hint keys={["Z"]} label="Undo" /> : null}
    </div>
  );
}

function Hint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex items-center gap-0.5">
        {keys.map((key) => (
          <Kbd className="h-5 min-w-5 px-1 text-[11px]" key={key}>
            {key}
          </Kbd>
        ))}
      </span>
      <span>{label}</span>
    </span>
  );
}

function AskTableRow({
  item,
  now,
  onReview,
  onView,
}: {
  item: InboxInteractionDto;
  now: number;
  onReview: () => void;
  onView: () => void;
}) {
  const isPending = item.status === "pending";
  const status = STATUS_META[item.status] ?? { label: item.status, tone: "neutral" as Tone };
  const priority = PRIORITY_META[askPriority(item)];
  const attachmentCount = item.ask?.attachments.length ?? 0;
  const answer = isPending ? null : formatAnswerDetail(item);
  const expiry = isPending ? formatExpiry(item.expiresAt, now) : null;

  return (
    <TableRow onOpen={isPending ? onReview : onView}>
      <TableCell>
        <button
          className="block w-full cursor-pointer truncate text-left font-medium text-fg"
          onClick={isPending ? onReview : onView}
          type="button"
        >
          {item.title}
        </button>
        <p className="flex min-w-0 items-center gap-1.5 text-small text-fg-muted">
          <span className="flex shrink-0 items-center gap-1.5 lg:hidden">
            <StatusDot tone={status.tone} />
            {status.label} ·
          </span>
          <span className="truncate">
            {askProjectLabel(item)} · {item.sourceName}
          </span>
        </p>
      </TableCell>
      <TableCell className="text-fg-muted" wide>
        {KIND_LABELS[item.kind]}
      </TableCell>
      <TableCell wide>
        <Badge tone={priority.tone}>{priority.label}</Badge>
      </TableCell>
      <TableCell align="end" className="text-fg-muted tabular-nums" wide>
        {attachmentCount > 0 ? attachmentCount : "—"}
      </TableCell>
      <TableCell wide>
        <div className="min-w-0">
          <Badge tone={status.tone}>{status.label}</Badge>
          {answer?.text && item.status !== "dismissed" && item.status !== "expired" ? (
            <p className="mt-0.5 truncate text-micro text-fg-muted" title={answer.text}>
              {answer.text}
            </p>
          ) : null}
        </div>
      </TableCell>
      <TableCell align="end" className="text-fg-muted" wide>
        <time
          className="block whitespace-nowrap tabular-nums"
          dateTime={item.createdAt}
          title={fullTime(item.createdAt)}
        >
          {shortRelativeTime(item.createdAt)}
        </time>
        {expiry ? (
          <span
            className={cn(
              "block text-micro whitespace-nowrap tabular-nums",
              expiry.urgent ? "text-critical-fg" : "text-fg-disabled",
            )}
            title={`Expires ${fullTime(item.expiresAt)}`}
          >
            {expiry.label}
          </span>
        ) : item.ask?.closedAt ? (
          <span
            className="block text-micro whitespace-nowrap text-fg-disabled tabular-nums"
            title={`Closed ${fullTime(item.ask.closedAt)}`}
          >
            closed {shortRelativeTime(item.ask.closedAt)}
          </span>
        ) : null}
      </TableCell>
      <TableCell align="end">
        {isPending ? (
          <Button onClick={onReview} size="sm">
            Review
          </Button>
        ) : (
          <Button onClick={onView} size="sm" variant="ghost">
            View
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

function ClosedAskDetail({ ask, now }: { ask: InboxInteractionDto; now: number }) {
  const status = STATUS_META[ask.status] ?? { label: ask.status, tone: "neutral" as Tone };
  const priority = PRIORITY_META[askPriority(ask)];
  const answer = formatAnswerDetail(ask);
  const closedAt = ask.respondedAt ?? ask.ask?.closedAt ?? ask.canceledAt;

  return (
    <div className="space-y-5">
      <div className="rounded-control border border-edge bg-pit px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={status.tone}>{status.label}</Badge>
            <Badge tone={priority.tone}>{priority.label}</Badge>
            <Badge dot={false}>{KIND_LABELS[ask.kind]}</Badge>
          </div>
          {closedAt ? (
            <time
              className="text-micro text-fg-muted tabular-nums"
              dateTime={closedAt}
              title={fullTime(closedAt)}
            >
              {fullTime(closedAt)}
            </time>
          ) : null}
        </div>
        {answer.text ? (
          <p className="mt-2.5 text-table break-words whitespace-pre-line text-fg">{answer.text}</p>
        ) : null}
        {answer.note ? (
          <p className="mt-1.5 text-small break-words whitespace-pre-line text-fg-muted">
            Note: {answer.note}
          </p>
        ) : null}
      </div>

      {ask.ask && ask.ask.attachments.length > 0 ? (
        <AskMedia attachments={ask.ask.attachments} compact key={ask.id} />
      ) : null}

      <div className="min-w-0 space-y-3">
        {ask.prompt.trim() !== ask.title.trim() ? (
          <p className="text-body leading-relaxed break-words whitespace-pre-line text-fg/90">
            {ask.prompt}
          </p>
        ) : null}
        {ask.ask?.body ? <AskMarkdown content={ask.ask.body} /> : null}
      </div>

      {ask.kind === "choice" && ask.ask && ask.ask.options.length > 0 ? (
        <div>
          <h3 className="mb-2 text-[11px] font-medium tracking-[0.06em] uppercase text-fg-muted">
            Options
          </h3>
          <ul className="divide-y divide-edge rounded-control border border-edge bg-pit">
            {ask.ask.options.map((option) => {
              const chosen =
                ask.ask?.answer?.type === "options" &&
                ask.ask.answer.options.includes(option.label);
              return (
                <li
                  className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                  key={option.label}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "text-small break-words",
                          chosen ? "font-medium text-fg" : "text-fg-muted",
                        )}
                      >
                        {option.label}
                      </span>
                      {option.recommended ? <Badge tone="ok">Recommended</Badge> : null}
                    </div>
                    {option.detail ? (
                      <p className="mt-0.5 text-micro break-words text-fg-disabled">
                        {option.detail}
                      </p>
                    ) : null}
                  </div>
                  {chosen ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-ok-fg" /> : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {hasContextRail(ask) ? <AskContextRail ask={ask} now={now} /> : null}
    </div>
  );
}

function UndoToast({ commit, onUndo }: { commit: PendingCommit; onUndo: () => void }) {
  const [shrinking, setShrinking] = useState(false);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setShrinking(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4"
      role="status"
    >
      <div className="pop-in pointer-events-auto relative w-full max-w-sm overflow-hidden rounded-card border border-edge-strong bg-overlay shadow-float">
        <div className="flex items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <StatusDot tone={commit.tone} />
            <span className="truncate text-small font-medium text-fg">{commit.label}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button onClick={onUndo} size="sm" variant="secondary">
              Undo
            </Button>
            <Kbd className="hidden sm:inline-grid">Z</Kbd>
          </div>
        </div>
        <div aria-hidden="true" className="h-0.5 w-full bg-fill">
          <div
            className="h-full w-full origin-left bg-fg-muted"
            style={{
              transform: shrinking ? "scaleX(0)" : "scaleX(1)",
              transition: `transform ${UNDO_DURATION_MS}ms linear`,
            }}
          />
        </div>
      </div>
    </div>
  );
}

function DeckSkeleton() {
  return (
    <div className="mx-auto max-w-3xl space-y-3" role="status">
      <div className="flex items-center gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-1.5 flex-1 rounded-full" />
      </div>
      <div className="overflow-hidden rounded-card border border-edge bg-band">
        <div className="flex items-center justify-between border-b border-edge px-5 py-3">
          <div className="flex items-center gap-2">
            <Skeleton className="h-5 w-14 rounded-badge" />
            <Skeleton className="h-5 w-20 rounded-badge" />
            <Skeleton className="h-4 w-24" />
          </div>
          <Skeleton className="h-4 w-16" />
        </div>
        <div className="space-y-4 px-5 py-5">
          <Skeleton className="h-64 w-full rounded-control" />
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
        <div className="flex items-center justify-between border-t border-edge px-5 py-4">
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-20 rounded-control" />
            <Skeleton className="h-9 w-24 rounded-control" />
          </div>
          <Skeleton className="h-7 w-14 rounded-control" />
        </div>
      </div>
      <span className="sr-only">Loading asks…</span>
    </div>
  );
}
