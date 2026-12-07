import type { AskAttachmentDto } from "@hark/contracts";
import * as Device from "expo-device";
import {
  type NativeStackNavigationProp,
  Redirect,
  Stack,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import {
  type NavigationAction,
  useFocusEffect,
  usePreventRemove,
  useRoute,
} from "expo-router/react-navigation";
import * as SecureStore from "expo-secure-store";
import { type SFSymbol, SymbolView } from "expo-symbols";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  AppState,
  type ColorValue,
  Dimensions,
  findNodeHandle,
  Keyboard,
  type KeyboardEvent,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AttachmentsSection } from "../../src/components/asks/attachments";
import { Markdown } from "../../src/components/asks/markdown";
import { OptionRow } from "../../src/components/asks/option-row";
import { SessionMeta, showSessionDetails } from "../../src/components/asks/session-row";
import { ApiError, api } from "../../src/lib/api";
import {
  type AskInteraction,
  answeredOptions,
  answerNote,
  answerText,
  type BinaryAction,
  binaryAnswers,
  type ClosedReason,
  closedReason,
  hasSession,
  isAsk,
  onAskClosed,
  previewAskById,
  readableText,
  selectedLabels,
  selectionForLabels,
  sendWords,
} from "../../src/lib/asks";
import { useSession } from "../../src/lib/auth";
import { formatAgo, formatDateTime, formatTimeLeft, spokenTime } from "../../src/lib/dates";
import { alertFailure, haptic } from "../../src/lib/haptics";
import { linkDestinationLabel, openExternalLink } from "../../src/lib/inbox-body";
import {
  type AskDraft,
  answerFailure,
  askDraft,
  cachedInteraction,
  markInteractionHandled,
  markInteractionQueued,
  outcomesOf,
  type RequestAnswer,
  type RequestOutcome,
  rememberInteraction,
  saveAskDraft,
  sendAnswer,
  settleRequests,
} from "../../src/lib/inbox-cache";
import { DEVICE_ID_KEY, type InteractionAnswer } from "../../src/lib/interactions";
import { deviceNoun } from "../../src/lib/layout";
import { closeSheetsFrom, setLeaveGuard } from "../../src/lib/navigation";
import { spoken } from "../../src/ui/a11y";
import { SourceAvatar } from "../../src/ui/avatar";
import { EmptyState, ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { List, readingColumn, useScreenMargin, useStackedRows } from "../../src/ui/list";
import { Text, useFontScale } from "../../src/ui/text";
import { Timeline, type TimelineEntry, type TimelineTone } from "../../src/ui/timeline";
import { colors, palette, radius, space, typography } from "../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
/** While the sheet is up it asks the server every 15 s, like the Inbox (SPEC 6.2 Data). */
const POLL_MS = 15_000;
/** "Asked 4 min ago" and "13 min left" move on while it is open. */
const TICK_MS = 30_000;
/** When the presentation hasn't said it ended by now, the reply field takes focus anyway. */
const FOCUS_FALLBACK_MS = 700;
/**
 * Where the Close button sits in the sheet, so the draft prompt raised by a
 * swipe, a link or Esc points at it on iPad, as Mail's does.
 */
/** Cancel's frame: the draft prompt's popover points at it on iPad (as in Reply). */
const CANCEL_FRAME = { left: 16, top: 12, width: 44, height: 44 } as const;
/** The `···` button's frame: Dismiss's confirmation points at it on iPad. */
const MORE_FRAME = { right: 16, top: 12, width: 44, height: 44 } as const;

type DraftChoice = "delete" | "save" | "keep";
type Loaded = AskInteraction | "loading" | "missing" | "network" | "failed";
type SendKind = "send" | "more_context" | "dismiss";
/** What is on its way, and which answer, so only the tapped button says "Sending…". */
type Sending = { kind: SendKind; action: RequestAnswer } | null;

/** The bottom bar's one item once the request closed while open (SPEC 6.2). */
const CLOSED_WORDS: Record<Exclude<ClosedReason, "replaced">, string> = {
  answeredHere: "Answer Sent",
  answeredElsewhere: "Answered Elsewhere",
  withdrawn: "Withdrawn",
  expired: "Expired",
};

/** What VoiceOver says when the request closes while the sheet is open. */
const CLOSED_ANNOUNCEMENTS: Record<ClosedReason, string> = {
  answeredHere: "Answer sent",
  answeredElsewhere: "Answered on another device",
  withdrawn: "Withdrawn by the agent",
  expired: "Expired",
  replaced: "Updated by the agent",
};

/** Why an answer wasn't sent (SPEC 6.2 "taken"). */
const NOT_SENT: Record<ClosedReason, string> = {
  answeredHere: `It was already answered on this ${deviceNoun}.`,
  answeredElsewhere: "It was already answered on another device.",
  expired: "It expired before your answer arrived.",
  withdrawn: "The agent withdrew it before your answer arrived.",
  replaced: "The agent replaced it with a newer version.",
};

/** The header's first words once the request closed while the sheet was open (AV-04). */
const CLOSED_LINES: Record<ClosedReason, string> = {
  answeredHere: `Answered on this ${deviceNoun}`,
  answeredElsewhere: "Answered on another device",
  withdrawn: "Withdrawn by the agent",
  expired: "Expired",
  replaced: "Updated by the agent",
};

/**
 * An ask (SPEC 6.2): who asks (inline in the bar), the prompt, its body,
 * attachments, links and a quiet session line, and the answers. A page
 * sheet over the Inbox (full height on iPad in portrait). Close is always
 * leading; `···` trailing holds Ask for More Context, Session Details and
 * Dismiss. An open ask commits from a pinned bottom bar that stays in its
 * place in every state; a closed one shows its outcome and a timeline. A
 * new version of the request (`Show New Version`) remounts the content
 * for its id.
 */
export default function AskSheet() {
  const params = useLocalSearchParams<{ id: string; focus?: string; from?: string }>();
  const id = String(params.id);
  return (
    <AskContent
      focusReply={params.focus === "reply"}
      id={id}
      key={id}
      renewed={params.from === "replaced"}
    />
  );
}

/** How long a new version's answer controls ignore taps once it shows (orchestrator ruling). */
const RENEWED_GUARD_MS = 1_000;

/**
 * Nothing is preselected, ever (orchestrator ruling, round 1): the person
 * chooses. A saved draft brings back its own choices; a draft carried over
 * from a replaced version selects only the options with the same labels.
 */
function initialSelection(draft: AskDraft | null, item: AskInteraction | null): string[] {
  if (!draft) return [];
  if (!draft.labels) return draft.selected;
  return item ? selectionForLabels(item, draft.labels) : [];
}

function initialLoaded(id: string): Loaded {
  const cached = cachedInteraction(id)?.interaction;
  if (cached && isAsk(cached)) return cached;
  if (simulatorPreview) return previewAskById(id) ?? "missing";
  return "loading";
}

function AskContent({
  id,
  focusReply,
  renewed,
}: {
  id: string;
  focusReply: boolean;
  /** Reached through "Show New Version": the answer controls wait a second. */
  renewed: boolean;
}) {
  const { data: session, isPending } = useSession();
  const router = useRouter();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const route = useRoute();
  const stacked = useStackedRows();
  const [loaded, setLoaded] = useState<Loaded>(() => initialLoaded(id));
  const item = typeof loaded === "string" ? null : loaded;
  // Whether the request was open when the sheet first showed it: an open one
  // keeps its answer section in place when it closes; one opened closed
  // shows what happened instead (SPEC 6.2).
  const [openedOpen, setOpenedOpen] = useState<boolean | null>(() =>
    item ? item.status === "pending" : null,
  );
  useEffect(() => {
    if (item && openedOpen === null) setOpenedOpen(item.status === "pending");
  }, [item, openedOpen]);
  const effectiveOpenedOpen = openedOpen ?? (item ? item.status === "pending" : null);
  const deviceId = useDeviceId();
  const closed = item ? closedReason(item, deviceId) : null;
  const open = effectiveOpenedOpen === true && closed === null;
  const [now, setNow] = useState(() => Date.now());
  const [sending, setSending] = useState<Sending>(null);
  const busy = useRef(false);
  const draft = useRef(askDraft(id)).current;
  const ask = item?.ask ?? null;
  const binary = item ? binaryAnswers(item) : null;
  // Selection keys: an option's label, or the yes/no action (labels may repeat).
  const [selected, setSelected] = useState<string[]>(() => initialSelection(draft, item));
  // A carried-over draft matches its labels once the new version arrives.
  const selectionSeeded = useRef(item !== null);
  useEffect(() => {
    if (selectionSeeded.current || !item) return;
    selectionSeeded.current = true;
    setSelected(initialSelection(draft, item));
  }, [draft, item]);
  // A new version's controls ignore taps for a second after it shows, so a
  // tap aimed at "Show New Version" can't answer it (AR1-01).
  const [guarded, setGuarded] = useState(renewed);
  const shown = item !== null;
  useEffect(() => {
    if (!guarded || !shown) return;
    const timer = setTimeout(() => setGuarded(false), RENEWED_GUARD_MS);
    return () => clearTimeout(timer);
  }, [guarded, shown]);
  const [note, setNote] = useState(() => draft?.note ?? "");
  const noteText = note.trim();
  const json = useRef(item ? JSON.stringify(item) : "");
  const announcedClose = useRef(false);

  // --- Data ---------------------------------------------------------------

  const refresh = useCallback(async () => {
    if (simulatorPreview) return;
    try {
      const { interaction } = await api.getInteraction(id);
      if (!isAsk(interaction)) {
        setLoaded((current) => (typeof current === "string" ? "missing" : current));
        return;
      }
      const next = JSON.stringify(interaction);
      // Polling only re-renders when something changed.
      if (next === json.current) return;
      json.current = next;
      setLoaded(interaction);
    } catch (error) {
      setLoaded((current) => {
        if (typeof current !== "string") return current;
        if (error instanceof ApiError && error.status === 404) return "missing";
        return isNetworkError(error) ? "network" : "failed";
      });
    }
  }, [id]);

  useEffect(() => {
    if (loaded === "loading") void refresh();
  }, [loaded, refresh]);

  // Always asked again on focus (back from the viewer), every 15 s, when the
  // app returns, when the silent close push says so, and at its expiry.
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  useEffect(() => {
    const timer = setInterval(() => void refresh(), POLL_MS);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    const unsubscribe = onAskClosed((closedId) => {
      if (closedId === id) void refresh();
    });
    return () => {
      clearInterval(timer);
      appState.remove();
      unsubscribe();
    };
  }, [id, refresh]);
  const expiresAt = item?.status === "pending" ? item.expiresAt : null;
  useEffect(() => {
    if (!expiresAt) return;
    const delay = Math.max(0, Date.parse(expiresAt) - Date.now()) + 1_500;
    const timer = setTimeout(() => void refresh(), delay);
    return () => clearTimeout(timer);
  }, [expiresAt, refresh]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  // The person's note, and their choices by label, move to the version that
  // replaces this one: nothing typed is lost (AR1-05).
  const carryDraft = useCallback(
    (next: string) => {
      const labels = item ? selectedLabels(item, selected) : [];
      saveAskDraft(next, { note, selected: [], labels });
      saveAskDraft(id, { note: "", selected: [] });
    },
    [id, item, note, selected],
  );

  // Closed while open: nothing moves; the toolbar's item says what happened
  // and VoiceOver hears it once.
  useEffect(() => {
    if (!openedOpen || !closed || announcedClose.current) return;
    announcedClose.current = true;
    const next = closed === "replaced" ? item?.ask.replacedById : null;
    if (next) carryDraft(next);
    else saveAskDraft(id, { note: "", selected: [] });
    AccessibilityInfo.announceForAccessibility(CLOSED_ANNOUNCEMENTS[closed]);
  }, [carryDraft, closed, id, item, openedOpen]);

  // --- Drafts ---------------------------------------------------------------

  // The draft outlives the sheet (per request, like Reply): closing and
  // opening the same ask brings the note and its selection back.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const leaving = useRef(false);
  const hasDraft = open && noteText.length > 0;
  const anchor = useRef<View>(null);
  const prompt = useRef<{ answer: Promise<DraftChoice>; resolve: (c: DraftChoice) => void } | null>(
    null,
  );
  useEffect(() => {
    if (!open) return;
    saveAskDraft(id, { note, selected });
  }, [id, note, open, selected]);

  const askAboutDraft = useCallback((): Promise<DraftChoice> => {
    if (prompt.current) return prompt.current.answer;
    let resolve: (choice: DraftChoice) => void = () => {};
    const answer = new Promise<DraftChoice>((settle) => {
      resolve = (choice) => {
        if (prompt.current?.answer === answer) prompt.current = null;
        settle(choice);
      };
    });
    prompt.current = { answer, resolve };
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: ["Delete Draft", "Save Draft", "Keep Editing"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 2,
        anchor: findNodeHandle(anchor.current) ?? undefined,
      },
      (index) => resolve(index === 0 ? "delete" : index === 1 ? "save" : "keep"),
    );
    return answer;
  }, []);

  /** Closes the sheet once (and the viewer over it, if any), deleting or keeping the draft. */
  const leave = useCallback(
    (choice: "delete" | "save", action?: NavigationAction) => {
      if (busy.current) return;
      if (choice === "delete") saveAskDraft(id, { note: "", selected: [] });
      if (leaving.current) return;
      leaving.current = true;
      if (action) navigation.dispatch(action);
      else if (!closeSheetsFrom(route.key)) navigation.goBack();
    },
    [id, navigation, route.key],
  );

  usePreventRemove(hasDraft, ({ data }) => {
    if (leaving.current) {
      navigation.dispatch(data.action);
      return;
    }
    if (busy.current) return;
    void askAboutDraft().then((choice) => {
      if (choice !== "keep") leave(choice, data.action);
    });
  });

  useEffect(() => {
    if (!hasDraft) return;
    return setLeaveGuard(route.key, {
      ask: async () => {
        if (leaving.current) return true;
        if (busy.current) return false;
        const choice = await askAboutDraft();
        if (choice === "keep") return false;
        leave(choice);
        return true;
      },
      cancel: () => {
        const current = prompt.current;
        if (!current) return false;
        ActionSheetIOS.dismissActionSheet();
        current.resolve("keep");
        return true;
      },
    });
  }, [askAboutDraft, hasDraft, leave, route.key]);

  const close = () => {
    if (busy.current) return;
    leaving.current = !hasDraft;
    router.back();
  };

  // --- Layout --------------------------------------------------------------------

  const root = useRef<View>(null);
  const keyboard = useKeyboardOverlap(root);

  // --- Focus (Reply… on a reply ask) -----------------------------------------

  const input = useRef<TextInput>(null);
  useEffect(() => {
    if (!focusReply) return;
    let done = false;
    const focus = () => {
      if (done) return;
      done = true;
      input.current?.focus();
    };
    const unsubscribe = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) focus();
    });
    const timer = setTimeout(focus, FOCUS_FALLBACK_MS);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [focusReply, navigation]);

  // --- Answers ----------------------------------------------------------------

  const choose = (key: string) => {
    if (!open || !ask || guarded) return;
    if (item?.kind === "choice" && ask.multiple) {
      setSelected((current) =>
        current.includes(key) ? current.filter((value) => value !== key) : [...current, key],
      );
    } else setSelected([key]);
  };

  const answer = (): { input: InteractionAnswer; action: RequestAnswer; text?: string } | null => {
    if (!item || !ask) return null;
    const withNote = noteText ? { note: noteText } : {};
    if (item.kind === "reply") {
      return noteText ? { input: { action: "reply", response: noteText }, action: "reply" } : null;
    }
    if (item.kind === "choice") {
      // In the ask's own order, whatever order they were tapped in.
      const options = ask.options
        .map((option) => option.label)
        .filter((label) => selected.includes(label));
      if (options.length === 0) return null;
      return {
        input: { action: "choose", options, ...withNote },
        action: "choose",
        text: answerText(item, { action: "choose", options }),
      };
    }
    const action = binary
      ? [binary.primary.action, binary.secondary.action].find((value) => selected.includes(value))
      : undefined;
    if (!action) return null;
    return { input: { action, ...withNote }, action, text: answerText(item, { action }) };
  };
  const ready = answer() !== null;
  // Send names what it sends whenever something is chosen, wherever the
  // sheet is scrolled (orchestrator ruling, round 1).
  const words = item ? sendWords(item, selected, noteText) : null;

  const submit = async (
    kind: SendKind,
    given: { input: InteractionAnswer; action: RequestAnswer; text?: string },
  ) => {
    if (!item || busy.current || !open) return;
    busy.current = true;
    setSending({ kind, action: given.action });
    try {
      const sent = simulatorPreview ? "sent" : await sendAnswer(item, given.input);
      if (sent === "taken") {
        // Closed on the server first: the Inbox row settles with what really
        // happened, the sheet shows it in place, and this says so.
        const [settled] = await outcomesOf([item], Date.now());
        if (settled) settleRequests([settled]);
        haptic.warning();
        saveAskDraft(id, { note: "", selected: [] });
        if (mounted.current) {
          await refresh();
          const reason = settled ? closedFromOutcome(settled.outcome) : null;
          if (mounted.current) {
            Alert.alert(
              "Answer Not Sent",
              reason ? NOT_SENT[reason] : "It’s no longer waiting for an answer.",
            );
          }
        }
        return;
      }
      // No list animation: this sheet is closing (DESIGN 3.9). The Inbox row
      // shows the answer in place, or that it waits in the retry queue.
      const words =
        given.action === "more_context"
          ? "Asked for more context"
          : given.action === "dismiss"
            ? "Dismissed"
            : "Answer sent";
      if (sent === "offline" || sent === "slow") {
        haptic.warning();
        markInteractionQueued(item, given.action, sent, given.text);
        AccessibilityInfo.announceForAccessibility(
          `${words}, ${sent === "offline" ? "will send when you’re back online" : "will send when the connection responds"}`,
        );
      } else {
        haptic.success();
        markInteractionHandled(item, given.action, given.text);
        AccessibilityInfo.announceForAccessibility(words);
      }
      if (!leaving.current && mounted.current) {
        leaving.current = true;
        if (!closeSheetsFrom(route.key) && navigation.isFocused()) {
          navigation.goBack();
        }
      }
    } catch (error) {
      if (mounted.current) alertFailure("Couldn’t Send Answer", answerFailure(error));
    } finally {
      busy.current = false;
      if (mounted.current) setSending(null);
    }
  };

  const send = () => {
    if (guarded) return;
    const given = answer();
    if (given) void submit("send", given);
  };

  /** Approve/Deny and Yes/No send at once, with the note when there is one. */
  const sendBinary = (action: BinaryAction) => {
    if (guarded || !item) return;
    setSelected([action]);
    void submit("send", {
      input: { action, ...(noteText ? { note: noteText } : {}) },
      action,
      text: answerText(item, { action }),
    });
  };

  const askForMoreContext = () => {
    if (guarded) return;
    void submit("more_context", {
      input: { action: "more_context", ...(noteText ? { note: noteText } : {}) },
      action: "more_context",
    });
  };

  const moreAnchor = useRef<View>(null);
  const dismiss = () => {
    if (guarded || busy.current) return;
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: "Dismiss This Ask?",
        message: "The agent stops waiting and decides without you.",
        options: ["Dismiss Ask", "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
        anchor: findNodeHandle(moreAnchor.current) ?? undefined,
      },
      (index) => {
        if (index === 0)
          void submit("dismiss", { input: { action: "dismiss" }, action: "dismiss" });
      },
    );
  };

  const showNewVersion = () => {
    const next = item?.ask.replacedById;
    if (!next || busy.current) return;
    carryDraft(next);
    router.setParams({ id: next, from: "replaced" });
  };

  const openAttachment = (attachment: AskAttachmentDto) => {
    if (!item) return;
    // The viewer reads the ask from the cache instead of loading it again.
    rememberInteraction(item, null);
    router.push({ pathname: "/asks/viewer", params: { ask: item.id, attachment: attachment.id } });
  };

  if (!isPending && !session && !simulatorPreview) return <Redirect href="/" />;

  // A request open when the sheet came up is a task: Close leading, `···`
  // trailing, the one commit slot pinned to the bottom above the keyboard
  // (DESIGN 3.12 rule 7). One opened after it closed only reads: the same
  // Close leading, `···` only for Session Details.
  const readOnly =
    effectiveOpenedOpen === false ||
    loaded === "missing" ||
    loaded === "network" ||
    loaded === "failed";
  const interactive = effectiveOpenedOpen === true && item !== null && ask !== null;
  const context = ask?.context ?? null;
  const sessionAvailable = item !== null && context !== null && hasSession(context);
  const inert = !open || sending !== null || guarded;
  return (
    <>
      <AskHeaderTitle item={item} />
      <Stack.Toolbar placement="left">
        {!readOnly && hasDraft ? (
          // With a note, Cancel asks from the button itself, like Reply's.
          <Stack.Toolbar.Menu accessibilityLabel="Cancel" disabled={sending !== null} icon="xmark">
            <Stack.Toolbar.MenuAction
              destructive
              disabled={sending !== null}
              icon="trash"
              onPress={() => leave("delete")}
            >
              Delete Draft
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              disabled={sending !== null}
              icon="tray.and.arrow.down"
              onPress={() => leave("save")}
            >
              Save Draft
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        ) : (
          <Stack.Toolbar.Button
            accessibilityLabel={readOnly ? "Close" : "Cancel"}
            disabled={sending !== null}
            icon="xmark"
            onPress={close}
          />
        )}
      </Stack.Toolbar>
      {interactive || sessionAvailable ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu accessibilityLabel="More" icon="ellipsis">
            <Stack.Toolbar.MenuAction
              disabled={inert}
              hidden={!interactive}
              icon="questionmark.bubble"
              onPress={askForMoreContext}
              subtitle={noteText ? "Sends your note too" : undefined}
            >
              Ask for More Context
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              hidden={!sessionAvailable}
              icon="terminal"
              onPress={() => {
                if (context && item) showSessionDetails(context, item.sourceName);
              }}
            >
              Session Details
            </Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction
              destructive
              disabled={inert}
              hidden={!interactive}
              icon="xmark.circle"
              onPress={dismiss}
            >
              Dismiss Ask
            </Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : null}
      <View ref={root} style={[styles.root, { paddingBottom: keyboard }]}>
        <List keyboardDismissMode="interactive" reading>
          {loaded === "loading" ? (
            <LoadingState />
          ) : loaded === "network" || loaded === "failed" ? (
            <ErrorState
              network={loaded === "network"}
              onRetry={() => setLoaded("loading")}
              title="Couldn’t Load Request"
            />
          ) : loaded === "missing" || !item || !ask ? (
            <EmptyState
              message="It was answered, withdrawn or it expired."
              symbol="questionmark.bubble"
              title="Request Unavailable"
            />
          ) : (
            <>
              <Hero
                closed={effectiveOpenedOpen === true ? closed : null}
                item={item}
                now={now}
                openedOpen={effectiveOpenedOpen !== false}
              />
              <AttachmentsSection attachments={ask.attachments} onOpen={openAttachment} />
              <LinkPills links={ask.links} />
              {effectiveOpenedOpen ? (
                <AnswerControls
                  choose={choose}
                  closed={closed !== null}
                  footer={closed ? closedFooter(item, closed) : undefined}
                  input={input}
                  item={item}
                  note={note}
                  onNote={setNote}
                  selected={selected}
                  sending={sending !== null}
                />
              ) : (
                <ClosedSummary deviceId={deviceId} item={item} now={now} />
              )}
            </>
          )}
        </List>
        {interactive && item ? (
          <BottomBar
            binary={binary}
            closed={closed}
            guarded={guarded}
            item={item}
            keyboardOpen={keyboard > 0}
            note={note}
            onBinary={sendBinary}
            onNote={setNote}
            onSend={send}
            onShowNewVersion={showNewVersion}
            ready={ready}
            sending={sending}
            stacked={stacked}
            words={words}
          />
        ) : null}
      </View>
      <View collapsable={false} pointerEvents="none" ref={anchor} style={styles.cancelAnchor} />
      <View collapsable={false} pointerEvents="none" ref={moreAnchor} style={styles.moreAnchor} />
    </>
  );
}

/**
 * How far the keyboard covers the sheet, in points, applied as the sheet's
 * bottom padding so the whole pinned bar (note field and Send) rides above
 * it. Measured against the sheet's own frame in the window, which matters on
 * iPad, where the sheet can end above the screen's bottom. On iPhone the page
 * sheet always reaches the bottom of the screen, so the keyboard covers
 * everything below its top edge: the sheet's measured frame came up about
 * the sheet's top offset short there, leaving Send behind the keyboard, so
 * the larger of the two wins. Changes ride the keyboard's own animation.
 */
function useKeyboardOverlap(root: RefObject<View | null>): number {
  const [overlap, setOverlap] = useState(0);
  useEffect(() => {
    const change = (event: KeyboardEvent) => {
      const top = event.endCoordinates.screenY;
      const view = root.current;
      if (!view) return;
      const fromScreen =
        Platform.OS === "ios" && Platform.isPad
          ? 0
          : Math.max(0, Math.round(Dimensions.get("screen").height - top));
      view.measureInWindow((_x, y, _width, height) => {
        const measured = Math.max(0, Math.round(y + height - top));
        Keyboard.scheduleLayoutAnimation(event);
        setOverlap(Math.max(measured, fromScreen));
      });
    };
    const hide = (event: KeyboardEvent) => {
      Keyboard.scheduleLayoutAnimation(event);
      setOverlap(0);
    };
    const changed = Keyboard.addListener("keyboardWillChangeFrame", change);
    const hidden = Keyboard.addListener("keyboardWillHide", hide);
    return () => {
      changed.remove();
      hidden.remove();
    };
  }, [root]);
  return overlap;
}
/** This device's registration id, to tell its own answers from another device's (AR1-02). */
function useDeviceId(): string | null {
  const [deviceId, setDeviceId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void SecureStore.getItemAsync(DEVICE_ID_KEY)
      .catch(() => null)
      .then((value) => {
        if (live) setDeviceId(value);
      });
    return () => {
      live = false;
    };
  }, []);
  return deviceId;
}

/** Why a request that refused an answer had closed, as the sheet words it. */
function closedFromOutcome(outcome: RequestOutcome): ClosedReason | null {
  switch (outcome.kind) {
    case "answeredElsewhere":
      return "answeredElsewhere";
    case "expired":
      return "expired";
    case "withdrawn":
      return outcome.replaced ? "replaced" : "withdrawn";
    default:
      return null;
  }
}

/** The Your Answer footer once the request closed while the sheet was open (AV-04). */
function closedFooter(item: AskInteraction, closed: ClosedReason): string {
  switch (closed) {
    case "withdrawn":
      return item.ask.withdrawReason ?? "The agent no longer needs an answer.";
    case "expired":
      return "It expired before an answer was sent.";
    case "replaced":
      return "The agent sent a newer version. Your note goes with you to it.";
    default: {
      const answer = item.ask.answer;
      const words =
        answer?.type === "options"
          ? answeredOptions(answer).join(", ")
          : answer?.type === "text"
            ? "Replied"
            : answer && "label" in answer
              ? answer.label
              : null;
      return words ? `Answer: ${words}` : "It already has an answer.";
    }
  }
}

/**
 * The bar is filled with the sheet's own background and ends in a hairline:
 * with the clear sheet header, scrolled attachments and text ran crisp
 * behind Close, the identity and `···`. Set on every render of the sheet
 * (loading included), so the header never changes style mid-life.
 */
const OPAQUE_BAR = {
  headerStyle: { backgroundColor: palette.groupedBackground },
  headerShadowVisible: true,
} as const;

/**
 * The sheet's bar: who asks, inline beside Close (no empty row above the
 * content). The question itself is the body's first line, in full.
 */
function AskHeaderTitle({ item }: { item: AskInteraction | null }) {
  const sourceName = item?.sourceName ?? "";
  const image = item ? (item.imageUrl ?? item.sourceImageUrl) : null;
  const subtitle = item ? identitySubtitle(item) : null;
  const shown = item !== null;
  // The identity only changes with these, not with every poll.
  const options = useMemo(
    () =>
      shown
        ? {
            ...OPAQUE_BAR,
            headerTitle: () => (
              <HeaderIdentity image={image} sourceName={sourceName} subtitle={subtitle} />
            ),
          }
        : { ...OPAQUE_BAR, title: "" },
    [image, shown, sourceName, subtitle],
  );
  return <Stack.Screen options={options} />;
}

/** The quiet second line of the identity: the project or client, never the source again. */
function identitySubtitle(item: AskInteraction): string | null {
  const seen = new Set([item.sourceName.trim().toLowerCase()]);
  const parts: string[] = [];
  for (const part of [item.projectName, item.ask.context?.client]) {
    const value = part?.trim();
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    parts.push(value);
  }
  return parts.length > 0 ? parts.slice(0, 2).join(" · ") : null;
}

function HeaderIdentity({
  subtitle,
  sourceName,
  image,
}: {
  subtitle: string | null;
  sourceName: string;
  image: string | null;
}) {
  const { width } = useWindowDimensions();
  return (
    <View
      accessibilityLabel={spoken(sourceName, subtitle)}
      accessibilityRole="header"
      accessible
      style={[styles.identity, { maxWidth: Math.max(160, Math.min(340, width - 140)) }]}
    >
      <SourceAvatar name={sourceName} size={28} url={image} />
      <View style={styles.identityCopy}>
        <Text maxFontSizeMultiplier={1.3} numberOfLines={1} variant="subheadline" weight="600">
          {sourceName}
        </Text>
        {subtitle ? (
          <Text
            color="secondaryLabel"
            maxFontSizeMultiplier={1.3}
            numberOfLines={1}
            variant="caption1"
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The question in full, then the prompt, its body and the quiet session
 * line; while open, its urgency and time left first.
 */
function Hero({
  item,
  now,
  openedOpen,
  closed,
}: {
  item: AskInteraction;
  now: number;
  openedOpen: boolean;
  /** Closed while the sheet was open: the hero says so first (AV-04). */
  closed: ClosedReason | null;
}) {
  const pending = openedOpen && item.status === "pending" && !closed;
  const ago = formatAgo(item.createdAt, now);
  const timing = pending
    ? [
        // A new version says so (orchestrator ruling, round 1).
        item.ask.replacesId ? "Updated" : null,
        `Asked ${ago === "now" ? "just now" : ago === "Yesterday" ? "yesterday" : ago}`,
        formatTimeLeft(item.expiresAt, now),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const priority = pending ? PRIORITY_PILLS[item.ask.priority] : null;
  const prompt = readableText(item.prompt, { lines: true }).trim();
  // A request without its own title asks its prompt: then it is the question.
  const question = readableText(item.title).trim() || prompt;
  return (
    <View style={styles.hero}>
      {closed ? (
        <View style={styles.eyebrow}>
          <Pill label={CLOSED_LINES[closed]} symbol="info.circle" tone="neutral" />
        </View>
      ) : timing ? (
        <View
          accessibilityLabel={spoken(priority?.label, spokenTime(timing))}
          accessible
          style={styles.eyebrow}
        >
          {priority ? (
            <Pill label={priority.label} symbol={priority.symbol} tone={priority.tone} />
          ) : null}
          <Text color="tertiaryLabel" style={styles.flexShrink} tabular variant="footnote">
            {timing}
          </Text>
        </View>
      ) : null}
      <Text accessibilityRole="header" selectable variant="title2" weight="600">
        {question}
      </Text>
      {prompt && prompt.toLowerCase() !== question.toLowerCase() ? (
        <Text color="secondaryLabel" selectable variant="body">
          {prompt}
        </Text>
      ) : null}
      {item.ask.body ? (
        <View style={styles.body}>
          <Markdown source={item.ask.body} />
        </View>
      ) : null}
      <SessionMeta context={item.ask.context} sourceName={item.sourceName} />
    </View>
  );
}

/** Only the ends of the scale speak up: "now" is Urgent, "later" is Quiet; "soon" says nothing. */
const PRIORITY_PILLS: Record<
  AskInteraction["ask"]["priority"],
  { label: string; symbol: SFSymbol; tone: PillTone } | null
> = {
  now: { label: "Urgent", symbol: "bolt.fill", tone: "danger" },
  soon: null,
  later: { label: "Quiet", symbol: "moon.fill", tone: "neutral" },
};

type PillTone = "accent" | "danger" | "warning" | "neutral";

const PILL_COLORS: Record<
  PillTone,
  {
    background: ColorValue;
    ink: ColorValue;
    text: "accent" | "danger" | "label" | "secondaryLabel";
  }
> = {
  accent: { background: colors.accentSoft, ink: colors.accent, text: "accent" },
  danger: { background: colors.dangerSoft, ink: colors.danger, text: "danger" },
  warning: { background: "rgba(212, 138, 22, 0.13)", ink: colors.warning, text: "label" },
  neutral: { background: colors.fill, ink: colors.secondaryLabel, text: "secondaryLabel" },
};

/** A tinted capsule: a status, an answer or a priority. */
function Pill({
  label,
  symbol,
  tone,
  large,
}: {
  label: string;
  symbol?: SFSymbol;
  tone: PillTone;
  /** The outcome pill of a closed ask. */
  large?: boolean;
}) {
  const scale = useFontScale();
  const tint = PILL_COLORS[tone];
  return (
    <View
      style={[styles.pill, large ? styles.pillLarge : null, { backgroundColor: tint.background }]}
    >
      {symbol ? (
        <SymbolView
          name={symbol}
          size={Math.round((large ? 14 : 11) * Math.min(scale, 1.3))}
          tintColor={tint.ink}
          weight="bold"
        />
      ) : null}
      <Text
        color={tint.text}
        maxFontSizeMultiplier={1.3}
        variant={large ? "subheadline" : "caption1"}
        weight="600"
      >
        {label}
      </Text>
    </View>
  );
}

/** The ask's links as compact pills that open in the browser. */
function LinkPills({ links }: { links: AskInteraction["ask"]["links"] }) {
  if (links.length === 0) return null;
  return (
    <View style={styles.links}>
      {links.map((link) => {
        const host = linkDestinationLabel(link.url);
        return (
          <Pressable
            accessibilityHint="Opens the link"
            accessibilityLabel={spoken(link.title, host)}
            accessibilityRole="link"
            hitSlop={5}
            key={`${link.url}-${link.title}`}
            onPress={() => void openExternalLink(link.url)}
            style={({ pressed }) => [styles.linkPill, pressed ? styles.linkPressed : null]}
          >
            <SymbolView name="link" size={12} tintColor={colors.accent} weight="semibold" />
            <Text numberOfLines={1} style={styles.flexShrink} variant="footnote" weight="600">
              {link.title}
            </Text>
            {host && host !== link.title ? (
              <Text
                color="tertiaryLabel"
                numberOfLines={1}
                style={styles.linkHost}
                variant="footnote"
              >
                {host}
              </Text>
            ) : null}
            <SymbolView
              name="arrow.up.right"
              size={10}
              tintColor={colors.placeholder}
              weight="semibold"
            />
          </Pressable>
        );
      })}
    </View>
  );
}

/** The options of a choice, or the reply field, while the ask was open (SPEC 6.2 item 6). */
function AnswerControls({
  item,
  selected,
  choose,
  note,
  onNote,
  closed,
  footer,
  sending,
  input,
}: {
  item: AskInteraction;
  /** Once closed: why, under the controls (AV-04). */
  footer?: string;
  selected: readonly string[];
  choose: (key: string) => void;
  note: string;
  onNote: (value: string) => void;
  closed: boolean;
  sending: boolean;
  input: RefObject<TextInput | null>;
}) {
  const inert = closed || sending;
  const footnote = footer ? (
    <Text color="secondaryLabel" style={styles.controlsFooter} variant="footnote">
      {footer}
    </Text>
  ) : null;
  if (item.kind === "reply") {
    return (
      <View style={styles.controls}>
        <View style={[styles.replyCard, closed ? styles.disabled : null]}>
          <TextInput
            accessibilityLabel="Reply"
            editable={!inert}
            maxLength={4_000}
            multiline
            onChangeText={onNote}
            placeholder="Write a reply"
            placeholderTextColor={colors.secondaryLabel}
            ref={input}
            scrollEnabled={false}
            selectionColor={palette.accent}
            style={styles.replyInput}
            value={note}
          />
        </View>
        {footnote}
      </View>
    );
  }
  if (item.kind !== "choice")
    return footnote ? <View style={styles.controls}>{footnote}</View> : null;
  const multiple = item.ask.multiple;
  return (
    <View style={styles.controls}>
      <Text color="secondaryLabel" style={styles.controlsHint} variant="footnote" weight="500">
        {multiple ? "Choose any that apply" : "Choose one"}
      </Text>
      {item.ask.options.map((option) => (
        <OptionRow
          detail={option.detail ? readableText(option.detail) : null}
          disabled={closed}
          key={option.label}
          label={option.label}
          multiple={multiple}
          onPress={() => {
            if (!inert) choose(option.label);
          }}
          recommended={option.recommended}
          selected={selected.includes(option.label)}
        />
      ))}
      {footnote}
    </View>
  );
}

/**
 * The open ask's commit bar, pinned above the home indicator and the
 * keyboard: Deny | Approve (or the custom labels) side by side, or one
 * full-width Send. A quiet "Add a note" opens a slim field just above it.
 * Once the ask closed while open, its one button says what happened (or
 * opens the newer version) in the same place.
 */
function BottomBar({
  item,
  binary,
  closed,
  guarded,
  sending,
  ready,
  words,
  note,
  onNote,
  onSend,
  onBinary,
  onShowNewVersion,
  keyboardOpen,
  stacked,
}: {
  item: AskInteraction;
  binary: ReturnType<typeof binaryAnswers>;
  closed: ClosedReason | null;
  guarded: boolean;
  sending: Sending;
  ready: boolean;
  words: { title: string; spoken: string } | null;
  note: string;
  onNote: (value: string) => void;
  onSend: () => void;
  onBinary: (action: BinaryAction) => void;
  onShowNewVersion: () => void;
  keyboardOpen: boolean;
  stacked: boolean;
}) {
  const insets = useSafeAreaInsets();
  const margin = useScreenMargin();
  const busy = sending !== null;
  const blocked = busy || guarded;
  const reply = item.kind === "reply";
  let buttons: ReactNode;
  if (closed === "replaced" && item.ask.replacedById) {
    buttons = (
      <PillButton
        accessibilityHint="Opens the agent’s newer version of this request"
        disabled={busy}
        onPress={onShowNewVersion}
        title="Show New Version"
        tone="primary"
      />
    );
  } else if (closed) {
    buttons = (
      <PillButton
        disabled
        onPress={() => {}}
        title={CLOSED_WORDS[closed === "replaced" ? "withdrawn" : closed]}
        tone="secondary"
      />
    );
  } else if (binary) {
    const pair = [binary.secondary, binary.primary] as const;
    buttons = (
      <View style={stacked ? styles.pairStacked : styles.pair}>
        {(stacked ? [...pair].reverse() : pair).map((option) => {
          const primary = option === binary.primary;
          const mine = sending?.kind === "send" && sending.action === option.action;
          return (
            <PillButton
              accessibilityLabel={mine ? "Sending Answer" : `Send ${option.label}`}
              busy={mine}
              disabled={blocked}
              key={option.action}
              onPress={() => onBinary(option.action)}
              style={stacked ? null : styles.flex}
              title={option.label}
              tone={primary ? "primary" : "secondary"}
            />
          );
        })}
      </View>
    );
  } else {
    const mine = sending?.kind === "send";
    const idle = reply
      ? "Send Reply"
      : item.kind === "choice" && item.ask.multiple
        ? "Select Options"
        : "Select an Option";
    buttons = (
      <PillButton
        accessibilityLabel={mine ? "Sending Answer" : (words?.spoken ?? idle)}
        busy={mine}
        disabled={!ready || blocked}
        onPress={onSend}
        symbol={ready ? "arrow.up" : undefined}
        title={words?.title ?? idle}
        tone="primary"
      />
    );
  }
  return (
    <View
      style={[
        styles.bar,
        keyboardOpen ? styles.barKeyboard : { paddingBottom: Math.max(insets.bottom, space.m) },
      ]}
    >
      <View
        style={[
          readingColumn,
          styles.barColumn,
          keyboardOpen ? styles.barColumnKeyboard : null,
          { paddingHorizontal: margin },
        ]}
      >
        {!reply && !closed ? (
          <NoteField disabled={busy} keyboardOpen={keyboardOpen} note={note} onNote={onNote} />
        ) : null}
        {buttons}
      </View>
    </View>
  );
}

/**
 * "Add a note": a quiet link until tapped, then one slim field that grows
 * with the note. While it is typed in, Done beside it puts the keyboard away;
 * Send stays in view just below it either way.
 */
function NoteField({
  note,
  onNote,
  disabled,
  keyboardOpen,
}: {
  note: string;
  onNote: (value: string) => void;
  disabled: boolean;
  keyboardOpen: boolean;
}) {
  const [focused, setFocused] = useState(false);
  // "draft": a saved note brought it back open; "typing": opened by a tap, so it takes focus.
  const [state, setState] = useState<"closed" | "draft" | "typing">(() =>
    note.length > 0 ? "draft" : "closed",
  );
  if (state === "closed") {
    return (
      <Pressable
        accessibilityHint="The agent sees your note with your answer"
        accessibilityRole="button"
        disabled={disabled}
        hitSlop={8}
        onPress={() => setState("typing")}
        style={({ pressed }) => [styles.addNote, pressed ? styles.linkPressed : null]}
      >
        <SymbolView name="plus" size={12} tintColor={colors.accent} weight="bold" />
        <Text color="accent" variant="footnote" weight="600">
          Add a note
        </Text>
      </Pressable>
    );
  }
  return (
    <View style={styles.noteRow}>
      <TextInput
        accessibilityHint="The agent sees your note with your answer"
        accessibilityLabel="Note"
        autoComplete="off"
        autoFocus={state === "typing"}
        editable={!disabled}
        maxLength={2_000}
        multiline
        onBlur={() => {
          setFocused(false);
          if (!note.trim()) setState("closed");
        }}
        onChangeText={onNote}
        onFocus={() => setFocused(true)}
        placeholder="Add a note for the agent"
        placeholderTextColor={colors.secondaryLabel}
        selectionColor={palette.accent}
        style={[styles.noteInput, styles.flex]}
        textContentType="none"
        value={note}
      />
      {focused && keyboardOpen ? (
        <Pressable
          accessibilityHint="Hides the keyboard"
          accessibilityLabel="Done"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => Keyboard.dismiss()}
          style={({ pressed }) => [styles.noteDone, pressed ? styles.linkPressed : null]}
        >
          <Text color="accent" maxFontSizeMultiplier={1.3} variant="subheadline" weight="600">
            Done
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A full-width tactile capsule for the bottom bar: emerald primary or white secondary. */
function PillButton({
  title,
  tone,
  onPress,
  disabled,
  busy,
  symbol,
  style,
  accessibilityLabel,
  accessibilityHint,
}: {
  title: string;
  tone: "primary" | "secondary";
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  symbol?: SFSymbol;
  style?: object | null;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  const primary = tone === "primary";
  const inactive = Boolean(disabled || busy);
  const ink = primary ? colors.onAccent : colors.label;
  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy: Boolean(busy) }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.cta,
        primary ? styles.ctaPrimary : styles.ctaSecondary,
        pressed ? (primary ? styles.ctaPrimaryPressed : styles.ctaSecondaryPressed) : null,
        pressed ? styles.ctaPressed : null,
        disabled && !busy ? styles.disabled : null,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={ink} size="small" />
      ) : symbol ? (
        <SymbolView name={symbol} size={15} tintColor={ink} weight="bold" />
      ) : null}
      <Text
        align="center"
        color={primary ? "onAccent" : "label"}
        style={styles.flexShrink}
        variant="headline"
        weight="600"
      >
        {busy ? "Sending…" : title}
      </Text>
    </Pressable>
  );
}

/** How a closed ask ended, as its outcome pill and its timeline say it. */
function outcomeOf(item: AskInteraction): {
  label: string;
  symbol: SFSymbol;
  tone: PillTone;
  event: string;
} {
  switch (item.status) {
    case "approved":
      return { label: "Approved", symbol: "checkmark", tone: "accent", event: "Answered" };
    case "denied":
      return { label: "Denied", symbol: "xmark", tone: "danger", event: "Answered" };
    case "yes":
      return { label: "Yes", symbol: "checkmark", tone: "accent", event: "Answered" };
    case "no":
      return { label: "No", symbol: "xmark", tone: "danger", event: "Answered" };
    case "answered":
      return { label: "Answered", symbol: "checkmark", tone: "accent", event: "Answered" };
    case "replied":
      return {
        label: "Replied",
        symbol: "arrowshape.turn.up.left.fill",
        tone: "accent",
        event: "Replied",
      };
    case "more_context":
      return {
        label: "More context requested",
        symbol: "questionmark.bubble.fill",
        tone: "warning",
        event: "Asked for more context",
      };
    case "dismissed":
      return { label: "Dismissed", symbol: "xmark.circle", tone: "neutral", event: "Dismissed" };
    case "expired":
      return { label: "Expired", symbol: "clock", tone: "neutral", event: "Expired" };
    case "canceled":
      return item.ask.cancelReason === "replaced"
        ? {
            label: "Updated by the agent",
            symbol: "arrow.triangle.2.circlepath",
            tone: "neutral",
            event: "Updated by the agent",
          }
        : {
            label: "Withdrawn",
            symbol: "arrow.uturn.backward",
            tone: "neutral",
            event: "Withdrawn by the agent",
          };
    default:
      return { label: "Waiting", symbol: "clock", tone: "neutral", event: "Waiting" };
  }
}

const TIMELINE_TONES: Record<PillTone, TimelineTone> = {
  accent: "accent",
  danger: "danger",
  warning: "warning",
  neutral: "muted",
};

/** The default words of a yes/no or approval answer; a custom label differs and is shown. */
const DEFAULT_BINARY = new Set(["approve", "approved", "deny", "denied", "yes", "no"]);

/**
 * What happened, for an ask opened after it closed (History, an old push):
 * the outcome pill with the exact answer (chosen options, the reply, a
 * custom label) and the note, then one timeline from asked to closed.
 */
function ClosedSummary({
  item,
  now,
  deviceId,
}: {
  item: AskInteraction;
  now: number;
  deviceId: string | null;
}) {
  const ask = item.ask;
  const answer = ask.answer;
  const outcome = outcomeOf(item);
  const note = answerNote(answer);
  const options = answeredOptions(answer);
  const reply =
    answer?.type === "text" ? answer.text : item.status === "replied" ? item.response : null;
  const custom =
    answer && "label" in answer && !DEFAULT_BINARY.has(answer.label.trim().toLowerCase())
      ? answer.label
      : null;
  const fallback =
    item.status === "answered" && options.length === 0 && item.response ? item.response : null;
  const reason = item.status === "canceled" ? ask.withdrawReason : null;
  return (
    <View style={styles.closed}>
      <View
        accessibilityLabel={spoken(
          outcome.label,
          custom,
          options.length > 0 ? options.join(", ") : fallback,
          reply,
          note ? `Note: ${note}` : null,
          reason,
        )}
        accessible
        style={styles.outcomeCard}
      >
        {/* The outcome and what was chosen share one line: a tinted status,
            then the chosen options as quiet chips, not two stacked green pills. */}
        <View style={styles.chips}>
          <Pill label={outcome.label} large symbol={outcome.symbol} tone={outcome.tone} />
          {(options.length > 0 ? options : fallback ? [fallback] : []).map((option) => (
            <View key={option} style={styles.chip}>
              <SymbolView name="checkmark" size={11} tintColor={colors.accent} weight="bold" />
              <Text selectable style={styles.flexShrink} variant="subheadline" weight="500">
                {option}
              </Text>
            </View>
          ))}
        </View>
        {custom ? (
          <Text selectable variant="headline">
            “{custom}”
          </Text>
        ) : null}
        {reply ? (
          <View style={styles.replyBubble}>
            <Text selectable variant="body">
              {reply}
            </Text>
          </View>
        ) : null}
        {note ? (
          <View style={styles.noteQuote}>
            <Text color="secondaryLabel" variant="caption1" weight="600">
              Your note
            </Text>
            <Text selectable variant="subheadline">
              {note}
            </Text>
          </View>
        ) : null}
        {reason ? (
          <Text color="secondaryLabel" selectable variant="subheadline">
            {reason}
          </Text>
        ) : null}
      </View>
      <Timeline entries={timelineOf(item, now, deviceId, outcome)} />
    </View>
  );
}

/** Asked, then how it closed, with where it was answered when that's known. */
function timelineOf(
  item: AskInteraction,
  now: number,
  deviceId: string | null,
  outcome: ReturnType<typeof outcomeOf>,
): TimelineEntry[] {
  const client = item.ask.context?.client?.trim();
  const entries: TimelineEntry[] = [
    {
      id: "asked",
      label: item.ask.replacesId ? "Asked (new version)" : "Asked",
      detail:
        client && client.toLowerCase() !== item.sourceName.toLowerCase() ? `via ${client}` : null,
      timestamp: formatDateTime(item.createdAt, now),
      tone: "neutral",
    },
  ];
  const at =
    item.ask.closedAt ??
    item.respondedAt ??
    item.canceledAt ??
    (item.status === "expired" ? item.expiresAt : null);
  const byPerson = item.status !== "expired" && item.status !== "canceled";
  // Only once this device's id is known, so it never says "another device" first.
  const where =
    byPerson && item.respondingDeviceId && deviceId !== null
      ? item.respondingDeviceId === deviceId
        ? `on this ${deviceNoun}`
        : "on another device"
      : null;
  if (item.status !== "pending") {
    entries.push({
      id: "closed",
      label: outcome.event,
      detail: where,
      timestamp: at ? formatDateTime(at, now) : null,
      tone: TIMELINE_TONES[outcome.tone],
    });
  }
  return entries;
}

const CARD_RADIUS = 20;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.groupedBackground,
  },
  cancelAnchor: {
    position: "absolute",
    ...CANCEL_FRAME,
  },
  moreAnchor: {
    position: "absolute",
    ...MORE_FRAME,
  },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
  },
  identityCopy: {
    minWidth: 0,
    flexShrink: 1,
  },
  hero: {
    gap: space.xs,
    marginTop: space.xs,
  },
  eyebrow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space.xs,
    marginBottom: 2,
  },
  body: {
    marginTop: 2,
  },
  flex: {
    minWidth: 0,
    flex: 1,
  },
  flexShrink: {
    flexShrink: 1,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    minHeight: 22,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: "continuous",
  },
  pillLarge: {
    gap: 6,
    minHeight: 32,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  links: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.xs,
    marginTop: space.l,
  },
  linkPill: {
    maxWidth: "100%",
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: space.s,
    paddingVertical: 6,
    borderRadius: radius.capsule(34),
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
  },
  linkPressed: {
    opacity: 0.55,
  },
  linkHost: {
    flexShrink: 2,
  },
  controls: {
    gap: space.xs,
    marginTop: space.xl,
  },
  controlsHint: {
    marginBottom: 2,
    marginLeft: space.xxs,
  },
  controlsFooter: {
    marginTop: space.xxs,
    marginHorizontal: space.xxs,
  },
  replyCard: {
    minHeight: 132,
    paddingHorizontal: space.m,
    paddingVertical: space.s,
    borderRadius: CARD_RADIUS,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
  },
  replyInput: {
    minHeight: 108,
    padding: 0,
    color: colors.label,
    fontSize: typography.callout.fontSize,
    lineHeight: typography.callout.lineHeight,
    textAlignVertical: "top",
  },
  bar: {
    paddingTop: space.s,
    backgroundColor: colors.groupedBackground,
  },
  /** Tight while typing: the note and Send sit just above the keyboard. */
  barKeyboard: {
    paddingTop: space.xs,
    paddingBottom: space.xs,
  },
  barColumn: {
    gap: space.s,
  },
  barColumnKeyboard: {
    gap: space.xs,
  },
  noteRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: space.xs,
  },
  noteDone: {
    minHeight: 42,
    justifyContent: "center",
    paddingHorizontal: space.xxs,
  },
  pair: {
    flexDirection: "row",
    gap: space.s,
  },
  pairStacked: {
    gap: space.xs,
  },
  addNote: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 5,
    minHeight: 28,
    paddingHorizontal: space.xxs,
  },
  noteInput: {
    minHeight: 42,
    maxHeight: 120,
    paddingHorizontal: space.s,
    paddingTop: 10,
    paddingBottom: 10,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
    color: colors.label,
    fontSize: typography.callout.fontSize,
    lineHeight: typography.callout.lineHeight,
  },
  cta: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
    paddingHorizontal: space.l,
    paddingVertical: 13,
    borderRadius: radius.capsule(52),
    borderCurve: "continuous",
  },
  ctaPrimary: {
    backgroundColor: colors.accent,
  },
  ctaPrimaryPressed: {
    backgroundColor: colors.accentPressed,
  },
  ctaSecondary: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
  },
  ctaSecondaryPressed: {
    backgroundColor: colors.fill,
  },
  ctaPressed: {
    transform: [{ scale: 0.98 }],
  },
  closed: {
    gap: space.s,
    marginTop: space.xl,
  },
  outcomeCard: {
    gap: space.s,
    padding: space.m,
    borderRadius: CARD_RADIUS,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space.xs,
  },
  chip: {
    maxWidth: "100%",
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: space.s,
    paddingVertical: 5,
    borderRadius: 999,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
  },
  replyBubble: {
    paddingHorizontal: 14,
    paddingVertical: space.s,
    borderRadius: 16,
    borderCurve: "continuous",
    backgroundColor: colors.fill,
  },
  noteQuote: {
    gap: 2,
    paddingHorizontal: space.s,
    paddingVertical: 10,
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
  },
  disabled: {
    opacity: 0.4,
  },
});
