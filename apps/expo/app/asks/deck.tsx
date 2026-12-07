import {
  type AskAttachmentDto,
  type AskProjectSummaryDto,
  INBOX_UNFILED_PROJECT,
  type InboxInteractionDto,
} from "@hark/contracts";
import * as Device from "expo-device";
import { GlassView } from "expo-glass-effect";
import * as Haptics from "expo-haptics";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { StatusBar } from "expo-status-bar";
import { SymbolView } from "expo-symbols";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActionSheetIOS,
  Animated,
  AppState,
  Easing,
  findNodeHandle,
  Keyboard,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  DeckCard,
  type DeckCardDraft,
  type DeckCardHandle,
} from "../../src/components/asks/deck-card";
import {
  askProjectKey,
  askProjectLabel,
  matchesAskProject,
  ProjectFilterBar,
} from "../../src/components/asks/project-filter-bar";
import { ApiError, api } from "../../src/lib/api";
import {
  answerText,
  compareRequests,
  isAsk,
  onAskClosed,
  previewAsks,
  readableText,
} from "../../src/lib/asks";
import { useSession } from "../../src/lib/auth";
import { failureText, haptic } from "../../src/lib/haptics";
import {
  answerFailure,
  markInteractionHandled,
  rememberInteraction,
} from "../../src/lib/inbox-cache";
import { DEVICE_ID_KEY, type InteractionAnswer } from "../../src/lib/interactions";
import { useLayout } from "../../src/lib/layout";
import { backOr } from "../../src/lib/navigation";
import { Button } from "../../src/ui/button";
import { ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { useReduceMotion } from "../../src/ui/motion";
import { Text } from "../../src/ui/text";
import { colors, palette, space } from "../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
/** Undo window before committing an answer to the API and waking the waiting agent. */
const UNDO_WINDOW_MS = 3_000;
/** Expiry countdown tick interval while the deck is open. */
const TICK_MS = 30_000;
/** Max card width on iPad so portrait and landscape stay focused and ergonomic. */
const MAX_CARD_WIDTH = 560;
/** Maximum stacked cards rendered simultaneously (top + 2 behind). */
const VISIBLE_STACK = 3;

type LoadFailure = "network" | "other";

interface PendingCommit {
  ask: InboxInteractionDto;
  answer: InteractionAnswer;
  label: string;
  refusal: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface ToastState {
  id: string;
  label: string;
  refusal: boolean;
}

function previewDataset(
  answeredIds: ReadonlySet<string>,
  selectedProject: string | null,
): { asks: InboxInteractionDto[]; projects: AskProjectSummaryDto[] } {
  const open = previewAsks
    .filter((item) => !answeredIds.has(item.id))
    .map((item) => {
      const repo = item.ask.context?.repo ?? null;
      return {
        ...item,
        projectId: item.projectId ?? (repo ? `preview-${repo}` : null),
        projectName: item.projectName ?? repo,
      };
    })
    .sort(compareRequests);

  const counts = new Map<string, AskProjectSummaryDto>();
  for (const item of open) {
    const key = item.projectId ?? INBOX_UNFILED_PROJECT;
    const existing = counts.get(key);
    if (existing) {
      existing.openCount += 1;
    } else {
      counts.set(key, {
        projectId: item.projectId ?? null,
        name: item.projectId ? (item.projectName ?? "Other") : "Other",
        openCount: 1,
      });
    }
  }
  const projects = [...counts.values()].sort((a, b) => {
    if (a.projectId === null) return 1;
    if (b.projectId === null) return -1;
    return b.openCount - a.openCount || a.name.localeCompare(b.name);
  });

  const filtered = selectedProject
    ? open.filter((item) =>
        matchesAskProject(
          { projectId: item.projectId ?? null, name: item.projectName ?? "Other" },
          selectedProject,
        ),
      )
    : open;

  return { asks: filtered, projects };
}

function askProjectDisplay(
  ask: InboxInteractionDto,
  projects: readonly AskProjectSummaryDto[],
  knownLabels: ReadonlyMap<string, string>,
): string | null {
  if (ask.projectName) return readableText(ask.projectName);
  if (ask.projectId) {
    const match = projects.find((entry) => entry.projectId === ask.projectId);
    if (match) return askProjectLabel(match);
    const cached = knownLabels.get(ask.projectId);
    if (cached) return cached;
  }
  return ask.projectId === null ? "Other" : null;
}

function createCardAnim() {
  return {
    pan: new Animated.ValueXY({ x: 0, y: 0 }),
    activeFade: new Animated.Value(1),
  };
}

function isRefusalAction(action: InteractionAnswer["action"]): boolean {
  return action === "deny" || action === "no" || action === "dismiss";
}

/** A trimmed route param, or null when absent or blank. */
function routeParam(value: string | string[] | undefined): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Moves `id` to the front of the queue (the top card), keeping the rest in order.
 * Returns null when the queue doesn't hold it.
 */
function promoteAsk(
  queue: readonly InboxInteractionDto[],
  id: string,
): InboxInteractionDto[] | null {
  const index = queue.findIndex((ask) => ask.id === id);
  if (index < 0) return null;
  if (index === 0) return [...queue];
  const target = queue[index] as InboxInteractionDto;
  return [target, ...queue.slice(0, index), ...queue.slice(index + 1)];
}

/**
 * The modal Review Deck (`/asks/deck`): `project` filters it and `askId`
 * opens it straight on that ask (a push tap or an Inbox row), with the other
 * open asks stacked behind.
 */
export default function AsksDeckScreen() {
  const params = useLocalSearchParams<{ project?: string; askId?: string }>();
  return (
    <AsksDeckView
      initialAskId={routeParam(params.askId)}
      initialProject={routeParam(params.project)}
    />
  );
}

export interface AsksDeckViewProps {
  /** Inside the Asks tab: no Close button, an inline title and room for the tab bar. */
  embedded?: boolean;
  initialProject?: string | null;
  /** The ask to show on top; a closed one opens its sheet instead. */
  initialAskId?: string | null;
}

/**
 * Native Review Deck for pending agent asks, filterable by project.
 *
 * - Supports swipe right/left on `approval` & `yes_no` cards, skip-down on all cards,
 *   plus pinned thumb buttons for zero-accident answering.
 * - Buffers every answer behind a 3-second Undo toast before calling
 *   `POST /api/interactions/:id/respond`. Unmounting, dismissing, switching filters,
 *   or backgrounding flushes any pending commit immediately so answers are never lost.
 */
export function AsksDeckView({
  embedded = false,
  initialProject = null,
  initialAskId = null,
}: AsksDeckViewProps) {
  const router = useRouter();

  const { data: session, isPending: sessionPending } = useSession();
  const usePreview = simulatorPreview && !session;
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const { regular } = useLayout();
  const reduceMotion = useReduceMotion();

  const [selectedProject, setSelectedProject] = useState<string | null>(initialProject);
  const [queue, setQueue] = useState<InboxInteractionDto[]>([]);
  const [projects, setProjects] = useState<AskProjectSummaryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<LoadFailure | null>(null);
  const [answeredInFilter, setAnsweredInFilter] = useState(0);
  const [deckHeight, setDeckHeight] = useState(0);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [appActive, setAppActive] = useState(() => AppState.currentState === "active");
  // Native tabs mount the Asks tab before it shows: it is focused once selected.
  const [focused, setFocused] = useState(!embedded);
  const [topBarHeight, setTopBarHeight] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [toastWidth, setToastWidth] = useState(0);
  const [notice, setNotice] = useState<{ text: string; tone: "info" | "error" } | null>(null);
  const [pendingIdsVersion, setPendingIdsVersion] = useState(0);

  // Fresh native-driver animation nodes per card transition so Fabric never binds
  // a newly promoted top card to stale end-of-exit native values (e.g. first Skip at y=578).
  const [cardAnim, setCardAnim] = useState(createCardAnim);
  const cardAnimRef = useRef(cardAnim);
  cardAnimRef.current = cardAnim;
  const { pan, activeFade } = cardAnim;
  const resetCardAnim = useCallback(() => {
    cardAnimRef.current.pan.stopAnimation();
    cardAnimRef.current.activeFade.stopAnimation();
    setCardAnim(createCardAnim());
  }, []);
  const toastProgress = useRef(new Animated.Value(1)).current;
  const emptyFade = useRef(new Animated.Value(0)).current;

  const topCardRef = useRef<DeckCardHandle>(null);
  const moreButtonRef = useRef<View>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const pendingCommitRef = useRef<PendingCommit | null>(null);
  const inFlightAsksRef = useRef(new Map<string, InboxInteractionDto>());
  const skippedOrderRef = useRef<string[]>([]);
  const previewAnsweredRef = useRef(new Set<string>());
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedProjectRef = useRef<string | null>(selectedProject);
  selectedProjectRef.current = selectedProject;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  // Last known human-readable project names so clearing a project's final ask never flashes raw `prj_…`.
  const projectLabelsRef = useRef(new Map<string, string>());
  // In-deck per-ask drafts preserved across stack-position remounts (skip, promotion, Undo).
  const cardDraftsRef = useRef(new Map<string, DeckCardDraft>());
  // The ask to bring to the top on the next load (`initialAskId`), cleared once placed.
  const promoteIdRef = useRef<string | null>(initialAskId);
  // The top ask when "Open Full Sheet" left the deck: it stays on top on return
  // while still open. Unlike `promoteIdRef`, one that closed meanwhile is let go
  // quietly (its sheet just said how it ended).
  const keepTopIdRef = useRef<string | null>(null);
  // How many cards Skip has moved past in this filter: the counter's "N" (N of M).
  const [skipCursor, setSkipCursor] = useState(0);

  const rememberProjectLabels = useCallback(
    (
      incomingProjects: readonly AskProjectSummaryDto[],
      incomingAsks: readonly InboxInteractionDto[],
    ) => {
      const map = projectLabelsRef.current;
      for (const project of incomingProjects) {
        map.set(askProjectKey(project), askProjectLabel(project));
      }
      for (const ask of incomingAsks) {
        if (ask.projectId && ask.projectName) {
          map.set(ask.projectId, readableText(ask.projectName));
        }
      }
    },
    [],
  );

  const handleDraftChange = useCallback((askId: string, draft: DeckCardDraft) => {
    cardDraftsRef.current.set(askId, draft);
  }, []);

  const showNotice = useCallback((text: string, tone: "info" | "error" = "info", ms = 3500) => {
    if (!mountedRef.current) return;
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setNotice({ text, tone });
    if (ms > 0) {
      noticeTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setNotice(null);
      }, ms);
    }
  }, []);

  const mergeFetchedAsks = useCallback((incoming: readonly InboxInteractionDto[]) => {
    const pendingId = pendingCommitRef.current?.ask.id ?? null;
    const active = incoming.filter(
      (ask) => ask.id !== pendingId && !inFlightAsksRef.current.has(ask.id),
    );
    const skippedSet = new Set(skippedOrderRef.current);
    const fresh = active.filter((ask) => !skippedSet.has(ask.id));
    const skippedById = new Map(
      active.filter((ask) => skippedSet.has(ask.id)).map((a) => [a.id, a]),
    );
    const skippedOrdered = skippedOrderRef.current
      .map((id) => skippedById.get(id))
      .filter((ask): ask is InboxInteractionDto => Boolean(ask));
    skippedOrderRef.current = skippedOrdered.map((ask) => ask.id);
    return [...fresh, ...skippedOrdered];
  }, []);

  /** A requested ask that is no longer open: its own sheet says how it closed. */
  const openClosedAsk = useCallback(
    (id: string) => {
      if (!mountedRef.current) return;
      const destination = { pathname: "/asks/[id]" as const, params: { id } };
      if (embedded) router.push(destination);
      else router.replace(destination);
    },
    [embedded, router],
  );

  /**
   * Puts the requested ask (`initialAskId`) on top of a freshly loaded queue,
   * the other open asks stacked behind it. One the list doesn't hold may be
   * past its limit or outside the project filter (it is fetched and put on
   * top) or closed (its sheet opens instead).
   */
  const withPromoted = useCallback(
    (merged: InboxInteractionDto[]): InboxInteractionDto[] => {
      const kept = keepTopIdRef.current;
      keepTopIdRef.current = null;
      const id = promoteIdRef.current;
      if (!id) {
        if (!kept) return merged;
        const restored = promoteAsk(merged, kept);
        if (!restored) return merged;
        skippedOrderRef.current = skippedOrderRef.current.filter((skipped) => skipped !== kept);
        const top = queueRef.current[0];
        if (top && top.id !== kept) resetCardAnim();
        return restored;
      }
      promoteIdRef.current = null;
      const promoted = promoteAsk(merged, id);
      if (promoted) {
        skippedOrderRef.current = skippedOrderRef.current.filter((skipped) => skipped !== id);
        const top = queueRef.current[0];
        if (top && top.id !== id) resetCardAnim();
        return promoted;
      }
      // Answered here a moment ago (Undo window or sending): nothing to reopen.
      if (pendingCommitRef.current?.ask.id === id || inFlightAsksRef.current.has(id)) {
        return merged;
      }
      if (usePreview) {
        openClosedAsk(id);
        return merged;
      }
      void api.getInteraction(id).then(
        ({ interaction }) => {
          if (!mountedRef.current) return;
          if (interaction.status === "pending" && isAsk(interaction)) {
            rememberInteraction(interaction, interaction.projectName ?? null);
            const top = queueRef.current[0];
            if (top && top.id !== id) resetCardAnim();
            setQueue((current) => [interaction, ...current.filter((ask) => ask.id !== id)]);
          } else {
            openClosedAsk(id);
          }
        },
        (error: unknown) => {
          if (error instanceof ApiError && error.status === 404) openClosedAsk(id);
        },
      );
      return merged;
    },
    [openClosedAsk, resetCardAnim, usePreview],
  );

  const loadAsks = useCallback(
    async (projectKey: string | null, opts: { showSpinner?: boolean } = {}) => {
      const seq = ++loadSeqRef.current;
      if (opts.showSpinner) setLoading(true);

      if (usePreview) {
        const data = previewDataset(previewAnsweredRef.current, projectKey);
        if (seq !== loadSeqRef.current || !mountedRef.current) return;
        for (const ask of data.asks) rememberInteraction(ask, ask.projectName ?? null);
        rememberProjectLabels(data.projects, data.asks);
        setProjects(data.projects);
        setQueue(withPromoted(mergeFetchedAsks(data.asks)));
        setLoadFailure(null);
        setLoading(false);
        return;
      }

      try {
        const data = await api.listAsks({
          status: "pending",
          project: projectKey ?? undefined,
          limit: 100,
        });
        if (seq !== loadSeqRef.current || !mountedRef.current) return;
        for (const ask of data.asks) rememberInteraction(ask, ask.projectName ?? null);
        rememberProjectLabels(data.projects, data.asks);
        setProjects(data.projects);
        setQueue(withPromoted(mergeFetchedAsks(data.asks)));
        setLoadFailure(null);
      } catch (error) {
        if (seq !== loadSeqRef.current || !mountedRef.current) return;
        setLoadFailure(isNetworkError(error) ? "network" : "other");
      } finally {
        if (seq === loadSeqRef.current && mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [mergeFetchedAsks, rememberProjectLabels, usePreview, withPromoted],
  );

  const commitEntry = useCallback(
    async (entry: PendingCommit) => {
      clearTimeout(entry.timer);
      if (pendingCommitRef.current?.ask.id === entry.ask.id) {
        pendingCommitRef.current = null;
      }
      if (mountedRef.current) {
        setToast((current) => (current?.id === entry.ask.id ? null : current));
      }

      if (usePreview) {
        previewAnsweredRef.current.add(entry.ask.id);
        cardDraftsRef.current.delete(entry.ask.id);
        const text = answerText(entry.ask, {
          action: entry.answer.action,
          options: entry.answer.action === "choose" ? entry.answer.options : undefined,
        });
        markInteractionHandled(entry.ask, entry.answer.action, text);
        if (mountedRef.current) {
          setPendingIdsVersion((v) => v + 1);
          void loadAsks(selectedProjectRef.current);
        }
        return;
      }

      inFlightAsksRef.current.set(entry.ask.id, entry.ask);
      if (mountedRef.current) setPendingIdsVersion((v) => v + 1);

      try {
        const deviceId = await SecureStore.getItemAsync(DEVICE_ID_KEY).catch(() => null);
        await api.respondToInteraction(entry.ask.id, {
          ...entry.answer,
          actionDigest: entry.ask.actionDigest,
          ...(deviceId ? { deviceId } : {}),
        });
        const text = answerText(entry.ask, {
          action: entry.answer.action,
          options: entry.answer.action === "choose" ? entry.answer.options : undefined,
        });
        cardDraftsRef.current.delete(entry.ask.id);
        markInteractionHandled(entry.ask, entry.answer.action, text);
        if (mountedRef.current) {
          void loadAsks(selectedProjectRef.current);
        }
      } catch (error) {
        const alreadyClosed =
          error instanceof ApiError &&
          (error.status === 404 || (error.status === 409 && /terminal/i.test(error.message)));
        if (alreadyClosed) {
          cardDraftsRef.current.delete(entry.ask.id);
          if (mountedRef.current) {
            showNotice("Already answered or closed elsewhere.", "info");
            void loadAsks(selectedProjectRef.current);
          }
        } else if (mountedRef.current) {
          // Restore the ask to the top of the deck so the person's answer is never silently lost.
          haptic.error();
          resetCardAnim();
          setQueue((current) =>
            current.some((item) => item.id === entry.ask.id) ? current : [entry.ask, ...current],
          );
          setAnsweredInFilter((count) => Math.max(0, count - 1));
          showNotice(`Couldn’t send response: ${failureText(answerFailure(error))}`, "error", 5500);
        }
      } finally {
        inFlightAsksRef.current.delete(entry.ask.id);
        if (mountedRef.current) setPendingIdsVersion((v) => v + 1);
      }
    },
    [loadAsks, resetCardAnim, showNotice, usePreview],
  );

  const flushPendingCommit = useCallback(() => {
    const current = pendingCommitRef.current;
    if (!current) return;
    pendingCommitRef.current = null;
    toastProgress.stopAnimation();
    void commitEntry(current);
  }, [commitEntry, toastProgress]);

  // Flush any pending undo commit on unmount so closing never drops an answer.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      const pending = pendingCommitRef.current;
      if (pending) {
        pendingCommitRef.current = null;
        clearTimeout(pending.timer);
        void commitEntry(pending);
      }
    };
  }, [commitEntry]);

  // Flush on background/inactive and pause inline video whenever app is not active.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      const isActive = next === "active";
      setAppActive(isActive);
      if (!isActive) {
        flushPendingCommit();
      } else if (session || usePreview) {
        void loadAsks(selectedProjectRef.current);
      }
    });
    return () => sub.remove();
  }, [flushPendingCommit, loadAsks, session, usePreview]);

  // Refresh when screen gains focus (e.g. returning from `/asks/[id]` full sheet).
  const initialLoadedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      if (session || usePreview) {
        void loadAsks(selectedProjectRef.current, { showSpinner: !initialLoadedRef.current });
        initialLoadedRef.current = true;
      }
      return () => {
        setFocused(false);
        // Leaving the Asks tab sends a waiting answer now, as closing the modal does.
        if (embedded) flushPendingCommit();
      };
    }, [embedded, flushPendingCommit, loadAsks, session, usePreview]),
  );

  // Sync relative expiry countdowns while open.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  // Reclaim bottom card-stack overhang padding while the software keyboard is open.
  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const onShow = Keyboard.addListener(showEvent, () => setKeyboardOpen(true));
    const onHide = Keyboard.addListener(hideEvent, () => setKeyboardOpen(false));
    return () => {
      onShow.remove();
      onHide.remove();
    };
  }, []);

  // Quietly drop asks closed elsewhere via silent push.
  useEffect(() => {
    return onAskClosed((closedId) => {
      if (pendingCommitRef.current?.ask.id === closedId) return;
      cardDraftsRef.current.delete(closedId);
      if (queueRef.current[0]?.id === closedId) {
        resetCardAnim();
      }
      setQueue((current) => current.filter((item) => item.id !== closedId));
      void loadAsks(selectedProjectRef.current);
    });
  }, [loadAsks, resetCardAnim]);

  // Drive the 3-second countdown bar whenever a new toast appears.
  useEffect(() => {
    if (!toast) return;
    toastProgress.stopAnimation();
    toastProgress.setValue(1);
    const anim = Animated.timing(toastProgress, {
      toValue: 0,
      duration: UNDO_WINDOW_MS,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [toast, toastProgress]);

  // Smooth fade-in for the empty / Inbox Zero state.
  const isEmpty = !loading && !loadFailure && queue.length === 0;
  useEffect(() => {
    if (isEmpty) {
      emptyFade.setValue(reduceMotion ? 1 : 0);
      if (!reduceMotion) {
        Animated.timing(emptyFade, {
          toValue: 1,
          duration: 280,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();
      }
    } else {
      emptyFade.setValue(0);
    }
  }, [emptyFade, isEmpty, reduceMotion]);

  // Optimistic project counts (subtracting pending undo + in-flight commits without drifting).
  // biome-ignore lint/correctness/useExhaustiveDependencies: pendingIdsVersion triggers recompute when refs change.
  const displayProjects = useMemo(() => {
    const subtracted = new Map<string, number>();
    const bump = (ask: InboxInteractionDto) => {
      const key = ask.projectId ?? INBOX_UNFILED_PROJECT;
      subtracted.set(key, (subtracted.get(key) ?? 0) + 1);
    };
    if (pendingCommitRef.current) bump(pendingCommitRef.current.ask);
    for (const ask of inFlightAsksRef.current.values()) bump(ask);
    if (subtracted.size === 0) return projects;
    return projects
      .map((project) => {
        const key = askProjectKey(project);
        const drop = subtracted.get(key) ?? 0;
        return drop > 0
          ? { ...project, openCount: Math.max(0, project.openCount - drop) }
          : project;
      })
      .filter((project) => project.openCount > 0);
  }, [pendingIdsVersion, projects, toast]);

  const totalOpenCount = useMemo(
    () => displayProjects.reduce((sum, project) => sum + project.openCount, 0),
    [displayProjects],
  );

  const activeProjectSummary = useMemo(
    () =>
      selectedProject
        ? (displayProjects.find((p) => matchesAskProject(p, selectedProject)) ??
          projects.find((p) => matchesAskProject(p, selectedProject)) ??
          null)
        : null,
    [displayProjects, projects, selectedProject],
  );

  const normalizedSelected = selectedProject?.trim().toLowerCase() ?? null;
  const activeProjectTitle = selectedProject
    ? activeProjectSummary
      ? askProjectLabel(activeProjectSummary)
      : normalizedSelected === INBOX_UNFILED_PROJECT || normalizedSelected === "other"
        ? "Other"
        : (projectLabelsRef.current.get(selectedProject) ?? readableText(selectedProject))
    : "All Projects";

  const nextProject = useMemo(
    () =>
      displayProjects.find(
        (project) => project.openCount > 0 && !matchesAskProject(project, selectedProject),
      ) ?? null,
    [displayProjects, selectedProject],
  );

  const handleSelectProject = useCallback(
    (projectKey: string | null) => {
      if (projectKey === selectedProjectRef.current) return;
      flushPendingCommit();
      skippedOrderRef.current = [];
      resetCardAnim();
      setNotice(null);
      setLoadFailure(null);
      setQueue([]);
      setAnsweredInFilter(0);
      setSkipCursor(0);
      setSelectedProject(projectKey);
      selectedProjectRef.current = projectKey;
      void loadAsks(projectKey, { showSpinner: true });
    },
    [flushPendingCommit, loadAsks, resetCardAnim],
  );

  // A new `initialAskId` (a push tap or Inbox row while the deck is open)
  // brings that ask to the top again; one already loaded moves at once.
  const lastAskIdRef = useRef(initialAskId);
  useEffect(() => {
    if (initialAskId === lastAskIdRef.current) return;
    lastAskIdRef.current = initialAskId;
    if (!initialAskId) return;
    const promoted = promoteAsk(queueRef.current, initialAskId);
    if (promoted) {
      promoteIdRef.current = null;
      if (queueRef.current[0]?.id === initialAskId) return;
      skippedOrderRef.current = skippedOrderRef.current.filter((id) => id !== initialAskId);
      resetCardAnim();
      setQueue(promoted);
      return;
    }
    promoteIdRef.current = initialAskId;
    if (session || usePreview) void loadAsks(selectedProjectRef.current);
  }, [initialAskId, loadAsks, resetCardAnim, session, usePreview]);

  // A new `initialProject` (the tab reopened on another project) switches the filter.
  const lastProjectRef = useRef(initialProject);
  useEffect(() => {
    if (initialProject === lastProjectRef.current) return;
    lastProjectRef.current = initialProject;
    handleSelectProject(initialProject);
  }, [handleSelectProject, initialProject]);

  const handleClose = useCallback(() => {
    flushPendingCommit();
    backOr("/inbox");
  }, [flushPendingCommit]);

  const handleAnswer = useCallback(
    (item: InboxInteractionDto, answer: InteractionAnswer, label: string) => {
      // Answering a second card immediately commits the first pending undo!
      if (pendingCommitRef.current) {
        flushPendingCommit();
      }
      setNotice(null);
      resetCardAnim();
      skippedOrderRef.current = skippedOrderRef.current.filter((id) => id !== item.id);
      setQueue((current) => current.filter((candidate) => candidate.id !== item.id));
      setAnsweredInFilter((count) => count + 1);

      const refusal = isRefusalAction(answer.action);
      const entry: PendingCommit = {
        ask: item,
        answer,
        label,
        refusal,
        timer: setTimeout(() => {
          void commitEntry(entry);
        }, UNDO_WINDOW_MS),
      };
      pendingCommitRef.current = entry;
      const toastText =
        label === "Approve"
          ? "Approved"
          : label === "Deny"
            ? "Denied"
            : label === "Dismiss"
              ? "Dismissed"
              : label;
      setToast({ id: item.id, label: toastText, refusal });
      setPendingIdsVersion((v) => v + 1);
      haptic.success();
      AccessibilityInfo.announceForAccessibility(`${label}. Double tap Undo to cancel.`);
    },
    [commitEntry, flushPendingCommit, resetCardAnim],
  );

  const handleUndo = useCallback(() => {
    const entry = pendingCommitRef.current;
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingCommitRef.current = null;
    toastProgress.stopAnimation();
    setToast(null);
    resetCardAnim();
    setQueue((current) =>
      current.some((item) => item.id === entry.ask.id) ? current : [entry.ask, ...current],
    );
    setAnsweredInFilter((count) => Math.max(0, count - 1));
    setPendingIdsVersion((v) => v + 1);
    void Haptics.selectionAsync().catch(() => {});
    AccessibilityInfo.announceForAccessibility("Undone. Card restored to top of deck.");
  }, [resetCardAnim, toastProgress]);

  const handleSkip = useCallback(
    (item: InboxInteractionDto) => {
      resetCardAnim();
      if (queueRef.current.length <= 1) {
        topCardRef.current?.reset();
        showNotice("Only 1 ask left in this queue.", "info", 2000);
        return;
      }
      setQueue((current) => {
        if (current.length <= 1) return current;
        const rest = current.filter((candidate) => candidate.id !== item.id);
        skippedOrderRef.current = [
          ...skippedOrderRef.current.filter((id) => id !== item.id),
          item.id,
        ];
        return [...rest, item];
      });
      setSkipCursor((cursor) => cursor + 1);
      void Haptics.selectionAsync().catch(() => {});
      AccessibilityInfo.announceForAccessibility("Skipped to back of deck.");
    },
    [resetCardAnim, showNotice],
  );

  const handleOpenAttachment = useCallback(
    (item: InboxInteractionDto, attachment: AskAttachmentDto) => {
      rememberInteraction(item, item.projectName ?? null);
      router.push({
        pathname: "/asks/viewer",
        params: { ask: item.id, attachment: attachment.id },
      });
    },
    [router],
  );

  const topAsk = queue[0] ?? null;

  const handleMoreMenu = useCallback(() => {
    if (!topAsk) return;
    const anchor = findNodeHandle(moreButtonRef.current) ?? undefined;
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [
          "Ask for More Context",
          "Skip to Back",
          "Dismiss Ask",
          "Open Full Sheet",
          "Cancel",
        ],
        destructiveButtonIndex: 2,
        cancelButtonIndex: 4,
        anchor,
      },
      (buttonIndex) => {
        const active = topAsk;
        if (buttonIndex === 0) {
          const note = topCardRef.current?.getNote();
          const answer: InteractionAnswer = {
            action: "more_context",
            ...(note ? { note } : {}),
          };
          const complete = () => handleAnswer(active, answer, "Asked for more context");
          if (topCardRef.current) topCardRef.current.animateOut("send", complete);
          else complete();
        } else if (buttonIndex === 1) {
          const complete = () => handleSkip(active);
          if (topCardRef.current) topCardRef.current.animateOut("down", complete);
          else complete();
        } else if (buttonIndex === 2) {
          const complete = () => handleAnswer(active, { action: "dismiss" }, "Dismissed");
          if (topCardRef.current) topCardRef.current.animateOut("left", complete);
          else complete();
        } else if (buttonIndex === 3) {
          flushPendingCommit();
          rememberInteraction(active, active.projectName ?? null);
          keepTopIdRef.current = active.id;
          router.push({ pathname: "/asks/[id]", params: { id: active.id } });
        }
      },
    );
  }, [flushPendingCommit, handleAnswer, handleSkip, router, topAsk]);

  const onDeckLayout = useCallback((event: LayoutChangeEvent) => {
    const height = Math.round(event.nativeEvent.layout.height);
    if (height > 0) setDeckHeight(height);
  }, []);

  if (!sessionPending && !session && !simulatorPreview) return <Redirect href="/" />;

  const horizontalMargin = regular ? space.xl : space.m;
  const visibleCards = queue.slice(0, VISIBLE_STACK);
  // "N of M" counts only what is still open in this filter, so M always equals
  // the selected chip's count (an answer waiting for Undo is already out of
  // both). Skip moves N on; an answer keeps N on the card that slid up.
  const totalInSession = queue.length;
  const currentPosition = queue.length > 0 ? (skipCursor % queue.length) + 1 : 0;

  return (
    <View
      style={[
        styles.screen,
        {
          paddingTop: insets.top,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <StatusBar style="dark" />

      {/* Top safe-area chrome: Close · Counter + Project · More menu (the tab: Title · More · Account) */}
      {embedded ? (
        <View
          onLayout={(event) => {
            const next = Math.round(event.nativeEvent.layout.height);
            if (next > 0) setTopBarHeight(next);
          }}
          style={[styles.topBarEmbedded, { paddingHorizontal: horizontalMargin }]}
        >
          {/* The 44-pt bar row matches the Inbox's nav bar: "Asks", `···` and
              Account sit on the same line, at the same height, as there. */}
          <View style={styles.embeddedBarRow}>
            <View
              accessibilityLabel={
                queue.length > 0
                  ? `Asks, ${currentPosition} of ${totalInSession}, ${activeProjectTitle}`
                  : `Asks, ${activeProjectTitle}`
              }
              accessibilityRole="header"
              accessible
              style={styles.titleBlock}
            >
              <Text
                allowFontScaling={false}
                numberOfLines={1}
                style={styles.embeddedTitle}
                variant="title1"
              >
                Asks
              </Text>
            </View>
            <View style={styles.trailingButtons}>
              {topAsk ? (
                <View collapsable={false} ref={moreButtonRef}>
                  <GlassView isInteractive style={styles.glassButton}>
                    <Pressable
                      accessibilityLabel="More Actions"
                      accessibilityRole="button"
                      onPress={handleMoreMenu}
                      style={styles.glassPressable}
                      testID="deck-more"
                    >
                      <SymbolView
                        name="ellipsis"
                        size={17}
                        tintColor={colors.label}
                        weight="semibold"
                      />
                    </Pressable>
                  </GlassView>
                </View>
              ) : null}
              <GlassView isInteractive style={styles.glassButton}>
                <Pressable
                  accessibilityLabel="Account"
                  accessibilityRole="button"
                  onPress={() => router.push("/settings")}
                  style={styles.glassPressable}
                  testID="deck-account"
                >
                  <SymbolView
                    name="person.crop.circle"
                    size={20}
                    tintColor={colors.label}
                    weight="medium"
                  />
                </Pressable>
              </GlassView>
            </View>
          </View>
          <Text
            color="secondaryLabel"
            accessibilityElementsHidden
            maxFontSizeMultiplier={1.25}
            numberOfLines={1}
            tabular
            variant="subheadline"
          >
            {queue.length > 0
              ? `${currentPosition} of ${totalInSession} · ${activeProjectTitle}`
              : activeProjectTitle}
          </Text>
        </View>
      ) : (
        <View style={[styles.topBar, { paddingHorizontal: horizontalMargin }]}>
          <Pressable
            accessibilityHint="Flushes pending answer and returns to Inbox"
            accessibilityLabel="Close Review Deck"
            accessibilityRole="button"
            onPress={handleClose}
            style={({ pressed }) => [styles.chromeButton, pressed && styles.chromeButtonPressed]}
            testID="deck-close"
          >
            <SymbolView name="xmark" size={16} tintColor={colors.label} weight="semibold" />
          </Pressable>

          <View
            accessibilityLabel={
              queue.length > 0
                ? `${currentPosition} of ${totalInSession}, ${activeProjectTitle}`
                : activeProjectTitle
            }
            accessible
            style={styles.topCenter}
          >
            <Text maxFontSizeMultiplier={1.3} tabular variant="subheadline" weight="600">
              {queue.length > 0 ? `${currentPosition} of ${totalInSession}` : "Review"}
            </Text>
            <Text
              color="secondaryLabel"
              maxFontSizeMultiplier={1.25}
              numberOfLines={1}
              variant="caption1"
            >
              {activeProjectTitle}
            </Text>
          </View>

          {topAsk ? (
            <View collapsable={false} ref={moreButtonRef}>
              <Pressable
                accessibilityLabel="More Actions"
                accessibilityRole="button"
                onPress={handleMoreMenu}
                style={({ pressed }) => [
                  styles.chromeButton,
                  pressed && styles.chromeButtonPressed,
                ]}
                testID="deck-more"
              >
                <SymbolView name="ellipsis" size={16} tintColor={colors.label} weight="semibold" />
              </Pressable>
            </View>
          ) : (
            <View style={styles.chromeSpacer} />
          )}
        </View>
      )}

      {/* Per-project filter strip */}
      <ProjectFilterBar
        horizontalPadding={horizontalMargin}
        onSelect={handleSelectProject}
        projects={displayProjects}
        selected={selectedProject}
        totalCount={totalOpenCount}
      />

      {/* Calm inline status / error notice */}
      {notice ? (
        <View style={[styles.columnWrap, { paddingHorizontal: horizontalMargin }]}>
          <Pressable
            accessibilityLabel={notice.text}
            accessibilityRole="alert"
            onPress={() => setNotice(null)}
            style={[
              styles.noticeBanner,
              notice.tone === "error" ? styles.noticeError : styles.noticeInfo,
            ]}
          >
            <Text
              color={notice.tone === "error" ? "danger" : "secondaryLabel"}
              numberOfLines={3}
              style={styles.noticeText}
              variant="footnote"
              weight="500"
            >
              {notice.text}
            </Text>
            <SymbolView
              name="xmark"
              size={11}
              tintColor={notice.tone === "error" ? colors.danger : colors.tertiaryLabel}
            />
          </Pressable>
        </View>
      ) : null}

      {/* Stacked card deck / loading / error / empty state */}
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={0}
        style={styles.body}
      >
        <View
          style={[
            styles.deckColumn,
            {
              paddingHorizontal: horizontalMargin,
              // In the tab, `insets.bottom` already includes the floating tab bar.
              paddingBottom: keyboardOpen
                ? space.xs
                : Math.max(insets.bottom, space.m) + 22 + (embedded ? space.xs : 0),
            },
          ]}
        >
          {loading ? (
            <View style={styles.centered}>
              <LoadingState />
            </View>
          ) : loadFailure && queue.length === 0 ? (
            <View style={styles.centered}>
              <ErrorState
                network={loadFailure === "network"}
                onRetry={() => void loadAsks(selectedProject, { showSpinner: true })}
                title="Couldn’t Load Asks"
              />
            </View>
          ) : queue.length === 0 ? (
            <Animated.View
              style={[styles.centered, styles.emptyWrap, { opacity: emptyFade }]}
              testID="deck-empty"
            >
              <View style={styles.emptyIconCircle}>
                <SymbolView
                  name="checkmark.circle.fill"
                  size={44}
                  tintColor={colors.accent}
                  weight="medium"
                />
              </View>
              <Text align="center" variant="title2" weight="700">
                {selectedProject ? `All Caught Up on ${activeProjectTitle}` : "All Caught Up"}
              </Text>
              <Text align="center" color="secondaryLabel" style={styles.emptyCopy} variant="body">
                {answeredInFilter > 0
                  ? `You reviewed ${answeredInFilter} ${answeredInFilter === 1 ? "ask" : "asks"}.`
                  : "No open agent questions waiting right now."}
              </Text>
              <View style={styles.emptyActions}>
                {nextProject ? (
                  <>
                    <Button
                      onPress={() => handleSelectProject(askProjectKey(nextProject))}
                      size="large"
                      testID="deck-next-project"
                      title={`Review ${askProjectLabel(nextProject)} (${nextProject.openCount})`}
                      variant="prominent"
                    />
                    {embedded ? null : (
                      <Button
                        onPress={handleClose}
                        size="regular"
                        testID="deck-done"
                        title="Done"
                        variant="plain"
                      />
                    )}
                  </>
                ) : embedded ? null : (
                  <Button
                    onPress={handleClose}
                    size="large"
                    testID="deck-done"
                    title="Done"
                    variant="prominent"
                  />
                )}
              </View>
            </Animated.View>
          ) : (
            <View onLayout={onDeckLayout} style={styles.stackContainer}>
              {/* Render back-to-front so painter's order matches zIndex cleanly */}
              {[...visibleCards].reverse().map((ask) => {
                const position = visibleCards.indexOf(ask) as 0 | 1 | 2;
                return (
                  <DeckCard
                    activeFade={activeFade}
                    appActive={appActive && focused}
                    deckHeight={deckHeight}
                    initialDraft={cardDraftsRef.current.get(ask.id)}
                    isPreview={usePreview}
                    item={ask}
                    key={`${ask.id}:${position}`}
                    now={now}
                    onAnswer={handleAnswer}
                    onDraftChange={handleDraftChange}
                    onOpenAttachment={handleOpenAttachment}
                    onSkip={handleSkip}
                    pan={pan}
                    projectLabel={askProjectDisplay(ask, projects, projectLabelsRef.current)}
                    reduceMotion={reduceMotion}
                    ref={position === 0 ? topCardRef : undefined}
                    regular={regular}
                    showProjectBadge={selectedProject === null}
                    stackPosition={position}
                    windowWidth={windowWidth}
                  />
                );
              })}
            </View>
          )}
        </View>
      </KeyboardAvoidingView>

      {/* Floating 3-second Undo toast */}
      {toast ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.toastAnchor,
            {
              // H-04: below the top bar (the tab's is taller, so it is measured).
              top:
                embedded && topBarHeight > 0
                  ? insets.top + topBarHeight + space.xxs
                  : insets.top + space.xs + 52,
              paddingHorizontal: horizontalMargin,
            },
          ]}
        >
          <View
            accessibilityLiveRegion="polite"
            onLayout={(event) => {
              const nextWidth = Math.round(event.nativeEvent.layout.width);
              if (nextWidth > 0) setToastWidth(nextWidth);
            }}
            style={styles.toastSurface}
            testID="deck-undo-toast"
          >
            <View style={styles.toastRow}>
              <View style={styles.toastLeft}>
                <SymbolView
                  name={toast.refusal ? "xmark.circle.fill" : "checkmark.circle.fill"}
                  size={17}
                  tintColor={toast.refusal ? "#F28B82" : "#7FD8BE"}
                />
                <Text
                  color="onAccent"
                  numberOfLines={1}
                  style={styles.toastLabel}
                  variant="subheadline"
                  weight="500"
                >
                  {toast.label}
                </Text>
              </View>
              <Pressable
                accessibilityHint="Cancels sending this answer and puts the card back on top"
                accessibilityLabel="Undo"
                accessibilityRole="button"
                hitSlop={10}
                onPress={handleUndo}
                style={({ pressed }) => [styles.undoBtn, pressed && styles.undoBtnPressed]}
                testID="deck-undo"
              >
                <Text color="onAccent" style={styles.undoText} variant="subheadline" weight="700">
                  Undo
                </Text>
              </Pressable>
            </View>

            {/* Smooth 3,000 ms native-driver countdown track */}
            <View pointerEvents="none" style={styles.toastTrack}>
              {toastWidth > 0 ? (
                <Animated.View
                  style={[
                    styles.toastFill,
                    {
                      width: toastWidth,
                      backgroundColor: toast.refusal ? "#F28B82" : "#7FD8BE",
                      transform: [
                        {
                          translateX: toastProgress.interpolate({
                            inputRange: [0, 1],
                            outputRange: [-toastWidth, 0],
                            extrapolate: "clamp",
                          }),
                        },
                      ],
                    },
                  ]}
                />
              ) : null}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.groupedBackground,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: space.xs,
    paddingBottom: space.s,
    gap: space.s,
  },
  chromeButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    alignItems: "center",
    justifyContent: "center",
  },
  chromeButtonPressed: {
    backgroundColor: colors.fill,
  },
  chromeSpacer: {
    width: 44,
    height: 44,
  },
  topBarEmbedded: {
    paddingBottom: space.s,
    gap: 2,
  },
  embeddedBarRow: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.s,
  },
  /** The Inbox title's own metrics (`inbox.tsx`): 28-pt bold on the 44-pt bar line. */
  embeddedTitle: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "700",
    letterSpacing: 0.36,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  trailingButtons: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
  },
  glassButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    overflow: "hidden",
  },
  glassPressable: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  topCenter: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
  columnWrap: {
    width: "100%",
    maxWidth: MAX_CARD_WIDTH + space.xl * 2,
    alignSelf: "center",
    marginBottom: space.xs,
  },
  noticeBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.xs,
    paddingHorizontal: space.s,
    paddingVertical: space.xs + 1,
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  noticeInfo: {
    backgroundColor: colors.cell,
    borderColor: colors.separator,
  },
  noticeError: {
    backgroundColor: colors.dangerSoft,
    borderColor: palette.danger,
  },
  noticeText: {
    flex: 1,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  deckColumn: {
    flex: 1,
    width: "100%",
    maxWidth: MAX_CARD_WIDTH + space.xl * 2,
    alignSelf: "center",
    paddingTop: space.xxs,
  },
  stackContainer: {
    flex: 1,
    width: "100%",
    maxWidth: MAX_CARD_WIDTH,
    alignSelf: "center",
    position: "relative",
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyWrap: {
    maxWidth: 360,
    width: "100%",
    alignSelf: "center",
    paddingHorizontal: space.m,
    gap: space.xs + 2,
  },
  emptyIconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.xs,
  },
  emptyCopy: {
    marginTop: -2,
  },
  emptyActions: {
    width: "100%",
    marginTop: space.m,
    gap: space.xs,
    alignItems: "center",
  },
  toastAnchor: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 50,
  },
  toastSurface: {
    width: "100%",
    maxWidth: MAX_CARD_WIDTH,
    backgroundColor: palette.label,
    borderRadius: 16,
    borderCurve: "continuous",
    overflow: "hidden",
    shadowColor: "#171713",
    shadowOpacity: 0.2,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  toastRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.s,
    paddingHorizontal: space.m,
    paddingVertical: 13,
  },
  toastLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs + 2,
  },
  toastLabel: {
    flexShrink: 1,
  },
  undoBtn: {
    paddingHorizontal: space.s,
    paddingVertical: 4,
    borderRadius: 999,
    borderCurve: "continuous",
    backgroundColor: "rgba(255, 255, 255, 0.14)",
  },
  undoBtnPressed: {
    backgroundColor: "rgba(255, 255, 255, 0.26)",
  },
  undoText: {
    letterSpacing: 0.1,
  },
  toastTrack: {
    height: 3,
    width: "100%",
    backgroundColor: "rgba(255, 255, 255, 0.14)",
    overflow: "hidden",
  },
  toastFill: {
    height: 3,
  },
});
