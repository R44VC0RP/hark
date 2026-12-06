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
import { SymbolView } from "expo-symbols";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActionSheetIOS,
  Alert,
  AppState,
  findNodeHandle,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { AttachmentsSection } from "../../src/components/asks/attachments";
import { Markdown } from "../../src/components/asks/markdown";
import { OptionRow } from "../../src/components/asks/option-row";
import { SessionRow } from "../../src/components/asks/session-row";
import { ApiError, api } from "../../src/lib/api";
import {
  type AskInteraction,
  answeredOptions,
  answerNote,
  answerText,
  binaryAnswers,
  type ClosedReason,
  closedReason,
  hasSession,
  isAsk,
  onAskClosed,
  PRIORITY_WORDS,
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
import { ActionRow, Cell, LabeledRow, List, Row, Section, useStackedRows } from "../../src/ui/list";
import { Text } from "../../src/ui/text";
import { colors, metrics, palette, space, typography } from "../../src/ui/tokens";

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

type DraftChoice = "delete" | "save" | "keep";
type Loaded = AskInteraction | "loading" | "missing" | "network" | "failed";
type Sending = "send" | "more_context" | "dismiss" | null;

/** The toolbar's one item once the request closed while open (SPEC 6.2). */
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

/** The closed sheet's "Status" words (SPEC 6.2 "Opened closed"). */
const STATUS_WORDS: Partial<Record<AskInteraction["status"], string>> = {
  expired: "Expired",
  dismissed: "Dismissed",
  more_context: "Asked for More Context",
};

/**
 * An ask (SPEC 6.2): what the agent asks, with its body, attachments,
 * links and the session it came from, and the answers. A page sheet over
 * the Inbox (full height on iPad in portrait); Send is the bottom
 * toolbar's one item and stays in its place in every state. A new version
 * of the request (`Show New Version`) remounts the content for its id.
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
    kind: Exclude<Sending, null>,
    given: { input: InteractionAnswer; action: RequestAnswer; text?: string },
  ) => {
    if (!item || busy.current || !open) return;
    busy.current = true;
    setSending(kind);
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

  const askForMoreContext = () => {
    if (guarded) return;
    void submit("more_context", {
      input: { action: "more_context", ...(noteText ? { note: noteText } : {}) },
      action: "more_context",
    });
  };

  const dismissRow = useRef<View>(null);
  const dismiss = () => {
    if (guarded) return;
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: "Dismiss This Request?",
        message: "The agent stops waiting and decides without you.",
        options: ["Dismiss", "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
        anchor: findNodeHandle(dismissRow.current) ?? undefined,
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

  // A request open when the sheet came up is a task: Cancel leading, the one
  // commit slot trailing and prominent, above the keyboard (DESIGN 3.12 rule 7,
  // like Reply). One opened after it closed only reads: Close trailing.
  const readOnly =
    effectiveOpenedOpen === false ||
    loaded === "missing" ||
    loaded === "network" ||
    loaded === "failed";
  return (
    <>
      {readOnly ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            accessibilityLabel="Close"
            disabled={sending !== null}
            icon="xmark"
            onPress={close}
          />
        </Stack.Toolbar>
      ) : (
        <Stack.Toolbar placement="left">
          {hasDraft ? (
            // With a note, Cancel asks from the button itself, like Reply's.
            <Stack.Toolbar.Menu
              accessibilityLabel="Cancel"
              disabled={sending !== null}
              icon="xmark"
            >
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
              accessibilityLabel="Cancel"
              disabled={sending !== null}
              icon="xmark"
              onPress={close}
            />
          )}
        </Stack.Toolbar>
      )}
      {!readOnly && item ? (
        <Stack.Toolbar placement="right">
          {/*
            One item, always in the same place: Send while the request
            waits; once it closed, what happened, in place (a newer version
            opens from here).
          */}
          {closed === "replaced" && item.ask.replacedById ? (
            <Stack.Toolbar.Button
              accessibilityHint="Opens the agent’s newer version of this request"
              onPress={showNewVersion}
              tintColor={palette.accent}
              variant="prominent"
            >
              Show New Version
            </Stack.Toolbar.Button>
          ) : closed ? (
            <Stack.Toolbar.Button disabled>
              {CLOSED_WORDS[closed === "replaced" ? "withdrawn" : closed]}
            </Stack.Toolbar.Button>
          ) : (
            <Stack.Toolbar.Button
              accessibilityLabel={
                sending === "send" ? "Sending Answer" : (words?.spoken ?? "Send Answer")
              }
              disabled={!ready || sending !== null || guarded}
              onPress={send}
              tintColor={palette.accent}
              variant="prominent"
            >
              {sending === "send" ? "Sending…" : (words?.title ?? "Send")}
            </Stack.Toolbar.Button>
          )}
        </Stack.Toolbar>
      ) : null}
      <List automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" reading>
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
            <Header
              closed={effectiveOpenedOpen === true ? closed : null}
              item={item}
              now={now}
              openedOpen={effectiveOpenedOpen !== false}
              stacked={stacked}
            />
            <AttachmentsSection attachments={ask.attachments} onOpen={openAttachment} />
            {ask.links.length > 0 ? (
              <Section title="Links">
                {ask.links.map((link) => (
                  <Row
                    accessibilityHint="Opens the link"
                    key={`${link.url}-${link.title}`}
                    onPress={() => void openExternalLink(link.url)}
                    subtitle={linkDestinationLabel(link.url) ?? undefined}
                    subtitleLines={1}
                    // A host breaks only at its dots: at 2× its longest part
                    // still fits a 375-pt line, never "appstoreconnec/t" (AV-15).
                    subtitleMaxScale={2}
                    symbol="link"
                    title={link.title}
                    trailing={
                      <SymbolView name="arrow.up.right" size={13} tintColor={colors.placeholder} />
                    }
                  />
                ))}
              </Section>
            ) : null}
            {ask.context && hasSession(ask.context) ? (
              <Section title="Session">
                <SessionRow context={ask.context} sourceName={item.sourceName} />
              </Section>
            ) : null}
            {effectiveOpenedOpen ? (
              <AnswerSection
                binary={binary}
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
              <ClosedAnswer item={item} now={now} />
            )}
            {effectiveOpenedOpen ? (
              <Section footer="Ask for More Context sends your note too.">
                <ActionRow
                  accessibilityHint="Tells the agent you need more before you answer"
                  disabled={!open || sending !== null}
                  onPress={askForMoreContext}
                  symbol="questionmark.bubble"
                  title="Ask for More Context"
                />
                <View collapsable={false} ref={dismissRow}>
                  <ActionRow
                    accessibilityHint="Asks first"
                    disabled={!open || sending !== null}
                    onPress={dismiss}
                    symbol="xmark.circle"
                    title="Dismiss"
                  />
                </View>
              </Section>
            ) : null}
          </>
        )}
      </List>
      <View collapsable={false} pointerEvents="none" ref={anchor} style={styles.cancelAnchor} />
    </>
  );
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

/** Who asks, when, the title and prompt, and the Markdown body (SPEC 6.2 items 1–2). */
function Header({
  item,
  now,
  openedOpen,
  stacked,
  closed,
}: {
  item: AskInteraction;
  now: number;
  openedOpen: boolean;
  stacked: boolean;
  /** Closed while the sheet was open: the header says so first (AV-04). */
  closed: ClosedReason | null;
}) {
  const repo = item.ask.context?.repo ?? null;
  const ago = formatAgo(item.createdAt, now);
  const asked = `Asked ${ago === "now" ? "just now" : ago === "Yesterday" ? "yesterday" : ago}`;
  const meta = closed
    ? `${CLOSED_LINES[closed]} · Asked ${formatDateTime(item.createdAt, now)}`
    : openedOpen && item.status === "pending"
      ? [
          // A new version says so (orchestrator ruling, round 1).
          item.ask.replacesId ? "Updated by the agent" : null,
          PRIORITY_WORDS[item.ask.priority],
          asked,
          formatTimeLeft(item.expiresAt, now),
        ]
          .filter(Boolean)
          .join(" · ")
      : `Asked ${formatDateTime(item.createdAt, now)}`;
  return (
    <View style={styles.header}>
      <View
        accessibilityLabel={spoken(item.sourceName, repo, spokenTime(meta))}
        accessible
        style={styles.headerSource}
      >
        <View style={styles.sourceLine}>
          <SourceAvatar name={item.sourceName} size={32} url={item.sourceImageUrl} />
          <Text
            color="secondaryLabel"
            numberOfLines={stacked ? undefined : 2}
            style={styles.flex}
            variant="subheadline"
          >
            <Text color="label" variant="subheadline" weight="600">
              {item.sourceName}
            </Text>
            {repo ? ` · ${repo}` : ""}
          </Text>
        </View>
        <Text color={closed ? "secondaryLabel" : "tertiaryLabel"} tabular variant="footnote">
          {meta}
        </Text>
      </View>
      <Text accessibilityRole="header" selectable variant="title2">
        {item.title}
      </Text>
      <Text selectable variant="body">
        {readableText(item.prompt, { lines: true })}
      </Text>
      {item.ask.body ? (
        <View style={styles.body}>
          <Markdown source={item.ask.body} />
        </View>
      ) : null}
    </View>
  );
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

/** "Your Answer" (options and a note) or "Your Reply", while the request was open (SPEC 6.2 item 6). */
function AnswerSection({
  item,
  binary,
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
  /** Once closed: why, in the footer's place (AV-04). */
  footer?: string;
  binary: ReturnType<typeof binaryAnswers>;
  selected: readonly string[];
  choose: (key: string) => void;
  note: string;
  onNote: (value: string) => void;
  closed: boolean;
  sending: boolean;
  input: RefObject<TextInput | null>;
}) {
  const reply = item.kind === "reply";
  const inert = closed || sending;
  const field = (
    <Cell style={closed ? styles.disabled : null}>
      <TextInput
        accessibilityLabel={reply ? "Reply" : "Note"}
        editable={!inert}
        maxLength={reply ? 4_000 : 2_000}
        multiline
        onChangeText={onNote}
        placeholder={reply ? "Write a reply" : "Add a note"}
        placeholderTextColor={colors.secondaryLabel}
        ref={input}
        scrollEnabled={false}
        selectionColor={palette.accent}
        style={[styles.input, reply && styles.replyInput]}
        value={note}
      />
    </Cell>
  );
  if (reply) {
    return (
      <Section footer={footer} title="Your Reply">
        {field}
      </Section>
    );
  }
  const options =
    item.kind === "choice"
      ? item.ask.options.map((option) => ({
          key: option.label,
          label: option.label,
          detail: option.detail,
          recommended: option.recommended,
        }))
      : binary
        ? [
            {
              key: binary.primary.action,
              label: binary.primary.label,
              detail: null,
              recommended: false,
            },
            {
              key: binary.secondary.action,
              label: binary.secondary.label,
              detail: null,
              recommended: false,
            },
          ]
        : [];
  return (
    <Section footer={footer ?? "The agent sees your note with your answer."} title="Your Answer">
      {options.map((option) => (
        <OptionRow
          detail={option.detail ? readableText(option.detail) : null}
          disabled={closed}
          key={option.key}
          label={option.label}
          multiple={item.kind === "choice" && item.ask.multiple}
          onPress={() => {
            if (!inert) choose(option.key);
          }}
          recommended={option.recommended}
          selected={selected.includes(option.key)}
        />
      ))}
      {field}
    </Section>
  );
}

/** What happened, for a request opened after it closed (History, an old push). */
function ClosedAnswer({ item, now }: { item: AskInteraction; now: number }) {
  const ask = item.ask;
  const answer = ask.answer;
  const note = answerNote(answer);
  const status =
    item.status === "canceled"
      ? ask.cancelReason === "replaced"
        ? "Updated"
        : "Withdrawn"
      : STATUS_WORDS[item.status];
  const closedAt = ask.closedAt ?? item.respondedAt ?? item.canceledAt;
  if (status) {
    return (
      <Section title="Result">
        <LabeledRow label="Status" value={status} />
        {note ? <TextRow label="Note" text={note} /> : null}
        {item.status === "canceled" && ask.withdrawReason ? (
          <TextRow label="Reason" text={ask.withdrawReason} />
        ) : null}
        {closedAt ? <LabeledRow label="Closed" value={formatDateTime(closedAt, now)} /> : null}
      </Section>
    );
  }
  const words =
    answer?.type === "options"
      ? answeredOptions(answer).join(", ")
      : answer?.type === "text"
        ? "Replied"
        : answer && "label" in answer
          ? answer.label
          : (item.response ?? "Answered");
  return (
    <Section title="Result">
      <TextRow label="Answer" text={words} />
      {answer?.type === "text" ? <TextRow label="Reply" text={answer.text} /> : null}
      {note ? <TextRow label="Note" text={note} /> : null}
      {closedAt ? <LabeledRow label="Answered" value={formatDateTime(closedAt, now)} /> : null}
    </Section>
  );
}

/** A label over text that may be long (an answer, a note, a reply), selectable. */
function TextRow({ label, text }: { label: string; text: string }) {
  return (
    <Cell accessibilityLabel={spoken(label, text)} accessible>
      <View style={styles.textRow}>
        <Text color="secondaryLabel" variant="subheadline">
          {label}
        </Text>
        <Text selectable variant="body">
          {text}
        </Text>
      </View>
    </Cell>
  );
}

const styles = StyleSheet.create({
  cancelAnchor: {
    position: "absolute",
    ...CANCEL_FRAME,
  },
  header: {
    gap: space.xs,
    marginTop: space.s,
    paddingHorizontal: metrics.rowPaddingHorizontal,
  },
  headerSource: {
    gap: space.xxs,
    marginBottom: space.xxs,
  },
  sourceLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
  },
  flex: {
    minWidth: 0,
    flex: 1,
  },
  body: {
    marginTop: space.xs,
  },
  input: {
    minHeight: 44,
    flex: 1,
    padding: 0,
    color: colors.label,
    fontSize: typography.body.fontSize,
    lineHeight: typography.body.lineHeight,
    textAlignVertical: "top",
  },
  replyInput: {
    minHeight: 120,
  },
  textRow: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
  disabled: {
    opacity: 0.4,
  },
});
