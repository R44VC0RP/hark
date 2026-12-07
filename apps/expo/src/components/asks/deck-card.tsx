import {
  ASK_LIMITS,
  type AskAttachmentDto,
  type AskOptionDto,
  type AskPriority,
  type InboxInteractionDto,
} from "@hark/contracts";
import * as Haptics from "expo-haptics";
import { type SFSymbol, SymbolView } from "expo-symbols";
import { useVideoPlayer, VideoView } from "expo-video";
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  FlatList,
  Image,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { binaryAnswers, formatFileSize, isMedia, readableText, sendWords } from "../../lib/asks";
import { formatTimeLeft, spokenTime } from "../../lib/dates";
import { linkDestinationLabel, openExternalLink } from "../../lib/inbox-body";
import { askDraft, saveAskDraft } from "../../lib/inbox-cache";
import type { InteractionAnswer } from "../../lib/interactions";
import { spoken } from "../../ui/a11y";
import { SourceAvatar } from "../../ui/avatar";
import { StatusDot } from "../../ui/status-dot";
import { Text } from "../../ui/text";
import { type ColorName, colors, palette, space, typography } from "../../ui/tokens";
import { downloadAttachment, FAILURE_WORDS, useAttachmentDownload } from "./attachments";
import { Markdown } from "./markdown";

/** Horizontal drag distance (pt) required to commit Approve / Deny or Yes / No. */
export const SWIPE_THRESHOLD = 96;
/** Downward drag distance (pt) required to skip the card to the back of the queue. */
export const SKIP_THRESHOLD = 104;
/** Fast horizontal flick velocity threshold (pt/ms) paired with minimum travel. */
const FLICK_VELOCITY = 0.65;
const FLICK_MIN_DX = 48;
const BODY_COLLAPSE_CHARS = 260;
const BODY_COLLAPSE_LINES = 5;
const BODY_COLLAPSED_HEIGHT = 108;
const CARD_RADIUS = 24;
const MEDIA_INSET = space.s;
const MEDIA_RADIUS = CARD_RADIUS - MEDIA_INSET;

export type SwipeExitDirection = "right" | "left" | "down" | "send";

export interface DeckCardDraft {
  selectedOptions: string[];
  replyText: string;
  noteOpen: boolean;
  noteText: string;
  bodyExpanded: boolean;
  mediaIndex: number;
  muted: boolean;
}

export interface DeckCardHandle {
  /** Animates the card out, then invokes `onComplete`. */
  animateOut: (direction: SwipeExitDirection, onComplete: () => void) => void;
  /** Re-enables gestures if a card stays on top (e.g. skipping the only remaining card). */
  reset: () => void;
  /** Returns the trimmed note draft currently typed on this card, if any. */
  getNote: () => string | undefined;
}

export interface DeckCardProps {
  item: InboxInteractionDto;
  /** 0 = active top card, 1 = first card behind, 2 = second card behind. */
  stackPosition: 0 | 1 | 2;
  /** Shared pan value driven by the active card so cards behind interpolate smoothly. */
  pan: Animated.ValueXY;
  /** Shared fade value for the active card's exit / Reduce Motion transition. */
  activeFade: Animated.Value;
  /** True when the card deck is showing All projects. */
  showProjectBadge: boolean;
  /** Resolved project label (`"Other"` when unfiled, or project name). */
  projectLabel: string | null;
  /** Available deck height in points for balancing the media stage height. */
  deckHeight: number;
  /** Window width in points for off-screen fly-out distances. */
  windowWidth: number;
  /** Whether layout is regular width (iPad). */
  regular: boolean;
  /** Current timestamp (ms) for relative expiry countdowns. */
  now: number;
  /** True while the app is foreground active and the deck screen is focused. */
  appActive: boolean;
  /** True when running offline simulator preview data (avoids failed network fetches). */
  isPreview: boolean;
  /** Respects iOS Reduce Motion accessibility setting. */
  reduceMotion: boolean;
  /** Invoked when the user answers this ask (after swipe/button exit finishes). */
  onAnswer: (item: InboxInteractionDto, answer: InteractionAnswer, label: string) => void;
  /** Invoked when the user skips this ask to the back of the stack. */
  onSkip: (item: InboxInteractionDto) => void;
  /** Restored in-deck draft across stack promotions, skips, and Undo. */
  initialDraft?: DeckCardDraft;
  /** Saves draft changes in the deck screen so remounts preserve typed text and choices. */
  onDraftChange?: (askId: string, draft: DeckCardDraft) => void;
  /** Opens an attachment in the full-screen `asks/viewer` modal. */
  onOpenAttachment: (item: InboxInteractionDto, attachment: AskAttachmentDto) => void;
  ref?: Ref<DeckCardHandle>;
}

const PRIORITY_STYLE: Record<AskPriority, { dot: ColorName; text: ColorName; label: string }> = {
  now: { dot: "danger", text: "danger", label: "Now" },
  soon: { dot: "warning", text: "secondaryLabel", label: "Soon" },
  later: { dot: "tertiaryLabel", text: "tertiaryLabel", label: "Later" },
};

function fileSymbol(kind: AskAttachmentDto["kind"]): SFSymbol {
  if (kind === "pdf") return "doc.richtext";
  if (kind === "text") return "doc.text";
  return "doc";
}

function triggerThresholdHaptic(): void {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

function compactMetadata(item: InboxInteractionDto): string | null {
  const ctx = item.ask?.context;
  if (!ctx) return null;
  const parts = [ctx.client, ctx.repo, ctx.branch, ctx.model, ctx.machine]
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => readableText(value));
  return parts.length > 0 ? parts.join(" · ") : null;
}

function shouldCollapseBody(body: string | null | undefined): boolean {
  if (!body) return false;
  return body.length > BODY_COLLAPSE_CHARS || body.split("\n").length > BODY_COLLAPSE_LINES;
}

/**
 * One swipeable card inside the Asks Review Deck.
 *
 * - `approval` / `yes_no`: swipe right = Approve/Yes, left = Deny/No, down = Skip,
 *   plus pinned thumb buttons for zero-accident tapping.
 * - `choice` / `reply`: skip-only swipe (down) so options and replies are never
 *   submitted accidentally.
 */
export function DeckCard({
  item,
  stackPosition,
  pan,
  activeFade,
  showProjectBadge,
  projectLabel,
  deckHeight,
  windowWidth,
  regular,
  now,
  appActive,
  isPreview,
  reduceMotion,
  initialDraft,
  onDraftChange,
  onAnswer,
  onSkip,
  onOpenAttachment,
  ref,
}: DeckCardProps) {
  const isTopCard = stackPosition === 0;
  const binary = useMemo(() => binaryAnswers(item), [item]);
  const canHorizontalSwipe = binary !== null;
  const isChoice = item.kind === "choice";
  const isReply = item.kind === "reply";
  const multiple = Boolean(item.ask?.multiple);
  const options = item.ask?.options ?? [];
  const attachments = item.ask?.attachments ?? [];
  const media = useMemo(() => attachments.filter(isMedia), [attachments]);
  const files = useMemo(() => attachments.filter((att) => !isMedia(att)), [attachments]);
  const links = item.ask?.links ?? [];
  const priority: AskPriority = item.ask?.priority ?? "soon";
  const priorityMeta = PRIORITY_STYLE[priority];
  const titleText = readableText(item.title);
  const promptText = readableText(item.prompt, { lines: true }).trim();
  const showPrompt = promptText.length > 0 && promptText !== titleText.trim();
  const body = item.ask?.body?.trim() ? item.ask.body : null;
  const collapsibleBody = useMemo(() => shouldCollapseBody(body), [body]);
  const metadataLine = useMemo(() => compactMetadata(item), [item]);
  const minutesLeft = Math.max(0, Math.ceil((Date.parse(item.expiresAt) - now) / 60_000));
  const timeLeftLabel = formatTimeLeft(item.expiresAt, now);
  const urgentExpiry = minutesLeft <= 15;

  // Per-card local interaction state (never preselected for safety; hydrated from saved drafts on remount).
  const cachedDraftRef = useRef(initialDraft ? null : askDraft(item.id));
  const [selectedOptions, setSelectedOptions] = useState<string[]>(
    () =>
      initialDraft?.selectedOptions ?? (isChoice ? (cachedDraftRef.current?.selected ?? []) : []),
  );
  const [replyText, setReplyText] = useState(
    () => initialDraft?.replyText ?? (isReply ? (cachedDraftRef.current?.note ?? "") : ""),
  );
  const [noteText, setNoteText] = useState(
    () => initialDraft?.noteText ?? (!isReply ? (cachedDraftRef.current?.note ?? "") : ""),
  );
  const [noteOpen, setNoteOpen] = useState(
    () => initialDraft?.noteOpen ?? (!isReply && Boolean(cachedDraftRef.current?.note.trim())),
  );
  const [bodyExpanded, setBodyExpanded] = useState(() => initialDraft?.bodyExpanded ?? false);
  const [mediaIndex, setMediaIndex] = useState(() =>
    initialDraft && media.length > 0
      ? Math.max(0, Math.min(media.length - 1, initialDraft.mediaIndex))
      : 0,
  );
  const [mediaWidth, setMediaWidth] = useState(0);
  const [muted, setMuted] = useState(() => initialDraft?.muted ?? true);
  const [inputFocused, setInputFocused] = useState(false);
  const [measuredHeaderHeight, setMeasuredHeaderHeight] = useState(0);
  const [measuredActionHeight, setMeasuredActionHeight] = useState(0);

  const mediaListRef = useRef<FlatList<AskAttachmentDto>>(null);
  const mediaIndexRef = useRef(mediaIndex);
  mediaIndexRef.current = mediaIndex;
  const prevMediaWidthRef = useRef(0);
  const mediaTouchingRef = useRef(false);
  const bodyHorizontalTouchingRef = useRef(false);
  const bodyScrollYRef = useRef(0);
  const inputFocusedRef = useRef(false);
  const autoFocusNoteRef = useRef(false);
  const didMountDraftRef = useRef(false);
  const leavingRef = useRef(false);
  const crossedZoneRef = useRef<"right" | "left" | "down" | null>(null);

  // Persist draft edits so stack-position remounts (skip, promotion, Undo) and full-sheet handoff keep them.
  useEffect(() => {
    if (!didMountDraftRef.current) {
      didMountDraftRef.current = true;
      return;
    }
    onDraftChange?.(item.id, {
      selectedOptions,
      replyText,
      noteOpen,
      noteText,
      bodyExpanded,
      mediaIndex,
      muted,
    });
    saveAskDraft(
      item.id,
      isReply ? { note: replyText, selected: [] } : { note: noteText, selected: selectedOptions },
    );
  }, [
    bodyExpanded,
    isReply,
    item.id,
    mediaIndex,
    muted,
    noteOpen,
    noteText,
    onDraftChange,
    replyText,
    selectedOptions,
  ]);

  // Re-snap carousel offset when card width changes (iPad rotation / Split View resize).
  useEffect(() => {
    if (mediaWidth <= 0) return;
    const prev = prevMediaWidthRef.current;
    prevMediaWidthRef.current = mediaWidth;
    if (prev > 0 && prev !== mediaWidth) {
      mediaListRef.current?.scrollToOffset({
        offset: mediaWidth * mediaIndexRef.current,
        animated: false,
      });
    }
  }, [mediaWidth]);

  // Reset gesture guards whenever this card becomes the active top card (including after Undo).
  useEffect(() => {
    if (!isTopCard) return;
    leavingRef.current = false;
    crossedZoneRef.current = null;
    mediaTouchingRef.current = false;
    bodyHorizontalTouchingRef.current = false;
  }, [isTopCard]);

  const handleMarkdownHorizontalTouch = useCallback((active: boolean) => {
    bodyHorizontalTouchingRef.current = active;
  }, []);

  const activeMedia = media[mediaIndex] ?? media[0] ?? null;
  const activeCaption = activeMedia?.caption ? readableText(activeMedia.caption) : null;

  // Compute balanced media stage height, collapsing/capping when deckHeight shrinks or an input is focused
  // so the reply/note field and thumb bar stay visible on compact iPhones and iPad landscape.
  const mediaHeight = useMemo(() => {
    if (inputFocused) return 0;
    const cap = regular ? 340 : 250;
    const min = regular ? 200 : 164;
    if (deckHeight > 0) {
      const ratio = isChoice ? 0.3 : regular ? 0.42 : 0.37;
      const preferred = Math.min(Math.max(Math.round(deckHeight * ratio), min), cap);
      const headerAllowance = measuredHeaderHeight > 0 ? measuredHeaderHeight : 40;
      const actionAllowance =
        measuredActionHeight > 0 ? measuredActionHeight : isReply ? 148 : noteOpen ? 140 : 106;
      const mediaChrome = space.xs + (media.length > 1 ? 14 : 0) + (activeCaption ? 36 : 0);
      const minBodyAllowance = 68;
      const maxAllowed =
        deckHeight - headerAllowance - actionAllowance - minBodyAllowance - mediaChrome;
      if (maxAllowed < 72) return 0;
      return Math.max(0, Math.min(preferred, Math.floor(maxAllowed)));
    }
    return regular ? 280 : 210;
  }, [
    activeCaption,
    deckHeight,
    inputFocused,
    isChoice,
    isReply,
    measuredActionHeight,
    measuredHeaderHeight,
    media.length,
    noteOpen,
    regular,
  ]);

  const animateOut = useCallback(
    (direction: SwipeExitDirection, onComplete: () => void) => {
      if (leavingRef.current) return;
      leavingRef.current = true;
      crossedZoneRef.current = null;

      if (reduceMotion) {
        Animated.timing(activeFade, {
          toValue: 0,
          duration: 140,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }).start(() => {
          onComplete();
        });
        return;
      }

      const exitX =
        direction === "right" ? windowWidth * 1.15 : direction === "left" ? -windowWidth * 1.15 : 0;
      const exitY =
        direction === "down" ? Math.max(deckHeight, 560) * 0.9 : direction === "send" ? -56 : 0;

      Animated.parallel([
        Animated.timing(pan, {
          toValue: { x: exitX, y: exitY },
          duration: direction === "send" ? 180 : 220,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(activeFade, {
          toValue: 0,
          duration: direction === "send" ? 170 : 210,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]).start(() => {
        onComplete();
      });
    },
    [activeFade, deckHeight, pan, reduceMotion, windowWidth],
  );

  useImperativeHandle(
    ref,
    () => ({
      animateOut,
      reset: () => {
        leavingRef.current = false;
        crossedZoneRef.current = null;
      },
      getNote: () => {
        const trimmed = noteText.trim();
        return trimmed.length > 0 ? trimmed : undefined;
      },
    }),
    [animateOut, noteText],
  );

  const commitBinary = useCallback(
    (side: "primary" | "secondary") => {
      if (!binary) return;
      const picked = side === "primary" ? binary.primary : binary.secondary;
      const trimmedNote = noteText.trim();
      const answer: InteractionAnswer = {
        action: picked.action,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      };
      const direction: SwipeExitDirection = side === "primary" ? "right" : "left";
      animateOut(direction, () => onAnswer(item, answer, readableText(picked.label)));
    },
    [animateOut, binary, item, noteText, onAnswer],
  );

  const commitSkip = useCallback(() => {
    animateOut("down", () => onSkip(item));
  }, [animateOut, item, onSkip]);

  const commitChoice = useCallback(() => {
    if (selectedOptions.length === 0) return;
    const trimmedNote = noteText.trim();
    const answer: InteractionAnswer = {
      action: "choose",
      options: selectedOptions,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    };
    const label =
      selectedOptions.length === 1
        ? readableText(selectedOptions[0] ?? "Answered")
        : `${selectedOptions.length} choices`;
    animateOut("send", () => onAnswer(item, answer, label));
  }, [animateOut, item, noteText, onAnswer, selectedOptions]);

  const commitReply = useCallback(() => {
    const trimmed = replyText.trim();
    if (!trimmed) return;
    animateOut("send", () => onAnswer(item, { action: "reply", response: trimmed }, "Replied"));
  }, [animateOut, item, onAnswer, replyText]);

  const toggleOption = useCallback(
    (label: string) => {
      void Haptics.selectionAsync().catch(() => {});
      setSelectedOptions((current) => {
        if (multiple) {
          return current.includes(label)
            ? current.filter((entry) => entry !== label)
            : [...current, label];
        }
        return current[0] === label ? [] : [label];
      });
    },
    [multiple],
  );

  // Latest mutable refs for PanResponder (created once).
  const latestRef = useRef({
    isTopCard,
    canHorizontalSwipe,
    hasMultiMedia: media.length > 1,
    commitBinary,
    commitSkip,
    pan,
    reduceMotion,
  });
  latestRef.current = {
    isTopCard,
    canHorizontalSwipe,
    hasMultiMedia: media.length > 1,
    commitBinary,
    commitSkip,
    pan,
    reduceMotion,
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_evt, gesture) => {
          const state = latestRef.current;
          if (!state.isTopCard || leavingRef.current || inputFocusedRef.current) return false;
          const absX = Math.abs(gesture.dx);
          const absY = Math.abs(gesture.dy);
          // Let multi-image/video FlatList or Markdown code blocks/tables own horizontal touches.
          if (
            ((state.hasMultiMedia && mediaTouchingRef.current) ||
              bodyHorizontalTouchingRef.current) &&
            absX >= absY
          ) {
            return false;
          }
          // Horizontal answer swipe (approval / yes_no only).
          if (state.canHorizontalSwipe && absX > 14 && absX > absY * 1.35) {
            return true;
          }
          // Downward skip swipe only when inner ScrollView is scrolled to top.
          if (bodyScrollYRef.current <= 2 && gesture.dy > 22 && gesture.dy > absX * 1.4) {
            return true;
          }
          return false;
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_evt, gesture) => {
          const state = latestRef.current;
          if (!state.isTopCard || leavingRef.current) return;
          const x = state.canHorizontalSwipe ? gesture.dx : 0;
          // Dampen upward pull; allow smooth downward drag for Skip.
          const y = gesture.dy < 0 ? gesture.dy * 0.18 : gesture.dy;
          state.pan.setValue({ x, y });

          let zone: "right" | "left" | "down" | null = null;
          if (state.canHorizontalSwipe && x >= SWIPE_THRESHOLD) {
            zone = "right";
          } else if (state.canHorizontalSwipe && x <= -SWIPE_THRESHOLD) {
            zone = "left";
          } else if (y >= SKIP_THRESHOLD && y > Math.abs(x)) {
            zone = "down";
          }
          if (zone !== crossedZoneRef.current) {
            crossedZoneRef.current = zone;
            if (zone !== null) triggerThresholdHaptic();
          }
        },
        onPanResponderRelease: (_evt, gesture) => {
          const state = latestRef.current;
          mediaTouchingRef.current = false;
          bodyHorizontalTouchingRef.current = false;
          if (!state.isTopCard || leavingRef.current) return;
          crossedZoneRef.current = null;
          const fastRight =
            state.canHorizontalSwipe &&
            gesture.vx > FLICK_VELOCITY &&
            gesture.dx > FLICK_MIN_DX &&
            Math.abs(gesture.dx) > Math.abs(gesture.dy);
          const fastLeft =
            state.canHorizontalSwipe &&
            gesture.vx < -FLICK_VELOCITY &&
            gesture.dx < -FLICK_MIN_DX &&
            Math.abs(gesture.dx) > Math.abs(gesture.dy);

          if (state.canHorizontalSwipe && (gesture.dx >= SWIPE_THRESHOLD || fastRight)) {
            state.commitBinary("primary");
            return;
          }
          if (state.canHorizontalSwipe && (gesture.dx <= -SWIPE_THRESHOLD || fastLeft)) {
            state.commitBinary("secondary");
            return;
          }
          if (
            gesture.dy >= SKIP_THRESHOLD &&
            gesture.dy > Math.abs(gesture.dx) * (state.canHorizontalSwipe ? 1 : 0.6)
          ) {
            state.commitSkip();
            return;
          }
          if (state.reduceMotion) {
            state.pan.setValue({ x: 0, y: 0 });
            return;
          }
          Animated.spring(state.pan, {
            toValue: { x: 0, y: 0 },
            tension: 65,
            friction: 9,
            useNativeDriver: true,
          }).start();
        },
        onPanResponderTerminate: () => {
          const state = latestRef.current;
          crossedZoneRef.current = null;
          mediaTouchingRef.current = false;
          bodyHorizontalTouchingRef.current = false;
          if (leavingRef.current) return;
          Animated.spring(state.pan, {
            toValue: { x: 0, y: 0 },
            tension: 65,
            friction: 9,
            useNativeDriver: true,
          }).start();
        },
      }),
    [],
  );

  // Smooth native-driver transforms for active card and 2 cards stacked behind it.
  const cardAnimatedStyle = useMemo(() => {
    if (stackPosition === 0) {
      if (reduceMotion) {
        return { opacity: activeFade };
      }
      const rotate = canHorizontalSwipe
        ? pan.x.interpolate({
            inputRange: [-260, 0, 260],
            outputRange: ["-9deg", "0deg", "9deg"],
            extrapolate: "clamp",
          })
        : "0deg";
      return {
        opacity: activeFade,
        transform: [{ translateX: pan.x }, { translateY: pan.y }, { rotate }],
      };
    }

    if (reduceMotion) {
      return stackPosition === 1
        ? { opacity: 0.7, transform: [{ translateY: 12 }, { scale: 0.96 }] }
        : { opacity: 0.35, transform: [{ translateY: 22 }, { scale: 0.92 }] };
    }

    const xProgress = pan.x.interpolate({
      inputRange: [-SWIPE_THRESHOLD * 1.4, 0, SWIPE_THRESHOLD * 1.4],
      outputRange: [1, 0, 1],
      extrapolate: "clamp",
    });
    const yProgress = pan.y.interpolate({
      inputRange: [0, SKIP_THRESHOLD * 1.4],
      outputRange: [0, 1],
      extrapolate: "clamp",
    });
    const dragProgress = Animated.add(xProgress, yProgress).interpolate({
      inputRange: [0, 1],
      outputRange: [0, 1],
      extrapolate: "clamp",
    });

    if (stackPosition === 1) {
      return {
        opacity: dragProgress.interpolate({
          inputRange: [0, 1],
          outputRange: [0.7, 1],
          extrapolate: "clamp",
        }),
        transform: [
          {
            translateY: dragProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [12, 0],
              extrapolate: "clamp",
            }),
          },
          {
            scale: dragProgress.interpolate({
              inputRange: [0, 1],
              outputRange: [0.96, 1],
              extrapolate: "clamp",
            }),
          },
        ],
      };
    }

    return {
      opacity: dragProgress.interpolate({
        inputRange: [0, 1],
        outputRange: [0.35, 0.7],
        extrapolate: "clamp",
      }),
      transform: [
        {
          translateY: dragProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [22, 12],
            extrapolate: "clamp",
          }),
        },
        {
          scale: dragProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [0.92, 0.96],
            extrapolate: "clamp",
          }),
        },
      ],
    };
  }, [activeFade, canHorizontalSwipe, pan.x, pan.y, reduceMotion, stackPosition]);

  // Swipe direction stamp opacities (only visible on active card while dragging).
  const positiveStampOpacity = useMemo(
    () =>
      pan.x.interpolate({
        inputRange: [18, SWIPE_THRESHOLD],
        outputRange: [0, 1],
        extrapolate: "clamp",
      }),
    [pan.x],
  );
  const negativeStampOpacity = useMemo(
    () =>
      pan.x.interpolate({
        inputRange: [-SWIPE_THRESHOLD, -18],
        outputRange: [1, 0],
        extrapolate: "clamp",
      }),
    [pan.x],
  );
  const skipStampOpacity = useMemo(
    () =>
      Animated.multiply(
        pan.y.interpolate({
          inputRange: [36, SKIP_THRESHOLD],
          outputRange: [0, 1],
          extrapolate: "clamp",
        }),
        pan.x.interpolate({
          inputRange: [-48, -16, 0, 16, 48],
          outputRange: [0, 1, 1, 1, 0],
          extrapolate: "clamp",
        }),
      ),
    [pan.x, pan.y],
  );

  const onMediaLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = Math.round(event.nativeEvent.layout.width);
    if (nextWidth > 0) setMediaWidth(nextWidth);
  }, []);

  const onMediaScrollEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      mediaTouchingRef.current = false;
      if (mediaWidth <= 0) return;
      const offsetX = event.nativeEvent.targetContentOffset?.x ?? event.nativeEvent.contentOffset.x;
      const next = Math.round(offsetX / mediaWidth);
      const clamped = Math.max(0, Math.min(media.length - 1, next));
      setMediaIndex(clamped);
    },
    [media.length, mediaWidth],
  );

  const choiceSend = isChoice ? sendWords(item, selectedOptions, "") : null;
  const zIndex = 3 - stackPosition;

  return (
    <Animated.View
      accessibilityElementsHidden={!isTopCard}
      importantForAccessibility={isTopCard ? "yes" : "no-hide-descendants"}
      pointerEvents={isTopCard ? "auto" : "none"}
      style={[StyleSheet.absoluteFill, { zIndex }, cardAnimatedStyle]}
      testID={isTopCard ? "deck-card-active" : undefined}
      {...(isTopCard ? panResponder.panHandlers : undefined)}
    >
      <View style={styles.cardShadow}>
        <View style={styles.cardSurface}>
          {/* Header: priority dot + label, optional project badge, verified source, expiry */}
          <View
            onLayout={(event) => {
              const next = Math.round(event.nativeEvent.layout.height);
              if (next > 0) setMeasuredHeaderHeight(next);
            }}
            style={styles.header}
          >
            <View style={styles.headerLeft}>
              {/* The ask's own icon (per-ask `imageUrl`), else its service's */}
              <SourceAvatar
                name={readableText(item.sourceName)}
                size={24}
                url={item.imageUrl ?? item.sourceImageUrl}
              />
              <View style={styles.priorityChip}>
                <StatusDot color={priorityMeta.dot} size={7} />
                <Text
                  color={priorityMeta.text}
                  maxFontSizeMultiplier={1.25}
                  variant="caption1"
                  weight="600"
                >
                  {priorityMeta.label}
                </Text>
              </View>
              {showProjectBadge && projectLabel ? (
                <View style={styles.projectBadge}>
                  <Text
                    color="secondaryLabel"
                    maxFontSizeMultiplier={1.2}
                    numberOfLines={1}
                    variant="caption1"
                    weight="500"
                  >
                    {projectLabel}
                  </Text>
                </View>
              ) : null}
              <Text
                color="secondaryLabel"
                numberOfLines={1}
                style={styles.sourceName}
                variant="caption1"
                weight="500"
              >
                {readableText(item.sourceName)}
              </Text>
            </View>
            <Text
              accessibilityLabel={spokenTime(timeLeftLabel)}
              color={urgentExpiry ? "danger" : "tertiaryLabel"}
              maxFontSizeMultiplier={1.25}
              numberOfLines={1}
              style={styles.expiry}
              tabular
              variant="caption1"
              weight={urgentExpiry ? "600" : "400"}
            >
              {timeLeftLabel}
            </Text>
          </View>

          {/* Hero media carousel (images + inline muted looping videos) */}
          {media.length > 0 && mediaHeight > 0 ? (
            <View style={styles.mediaSection}>
              <View
                onLayout={onMediaLayout}
                onTouchCancel={() => {
                  mediaTouchingRef.current = false;
                }}
                onTouchEnd={() => {
                  mediaTouchingRef.current = false;
                }}
                onTouchStart={() => {
                  if (media.length > 1) mediaTouchingRef.current = true;
                }}
                style={[styles.mediaFrame, { height: mediaHeight }]}
              >
                {mediaWidth > 0 ? (
                  <FlatList
                    bounces={media.length > 1}
                    data={media}
                    decelerationRate="fast"
                    getItemLayout={(_data, index) => ({
                      length: mediaWidth,
                      offset: mediaWidth * index,
                      index,
                    })}
                    horizontal
                    initialNumToRender={2}
                    initialScrollIndex={
                      mediaIndex > 0 && mediaIndex < media.length ? mediaIndex : undefined
                    }
                    keyExtractor={(att) => att.id}
                    maxToRenderPerBatch={2}
                    nestedScrollEnabled
                    onMomentumScrollEnd={onMediaScrollEnd}
                    onScrollBeginDrag={() => {
                      if (media.length > 1) mediaTouchingRef.current = true;
                    }}
                    onScrollEndDrag={onMediaScrollEnd}
                    pagingEnabled
                    ref={mediaListRef}
                    renderItem={({ item: att, index }) => (
                      <MediaSlide
                        active={isTopCard && index === mediaIndex}
                        appActive={appActive}
                        attachment={att}
                        height={mediaHeight}
                        isPreview={isPreview}
                        muted={muted}
                        onExpand={() => onOpenAttachment(item, att)}
                        onToggleMute={() => setMuted((prev) => !prev)}
                        prewarm={
                          (isTopCard && index === mediaIndex + 1) ||
                          (stackPosition === 1 && index === 0)
                        }
                        showTestIds={isTopCard && index === mediaIndex}
                        width={mediaWidth}
                      />
                    )}
                    scrollEnabled={isTopCard && media.length > 1}
                    showsHorizontalScrollIndicator={false}
                    windowSize={3}
                  />
                ) : null}

                {media.length > 1 ? (
                  <View pointerEvents="none" style={styles.counterPill}>
                    <Text
                      color="onAccent"
                      maxFontSizeMultiplier={1.2}
                      tabular
                      variant="caption2"
                      weight="600"
                    >
                      {`${mediaIndex + 1} / ${media.length}`}
                    </Text>
                  </View>
                ) : null}
              </View>

              {media.length > 1 ? (
                <View
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={styles.dotsRow}
                >
                  {media.map((att, idx) => (
                    <View
                      key={att.id}
                      style={[styles.dot, idx === mediaIndex ? styles.dotActive : styles.dotIdle]}
                    />
                  ))}
                </View>
              ) : null}

              {activeCaption ? (
                <Text
                  color="secondaryLabel"
                  numberOfLines={2}
                  style={styles.caption}
                  variant="caption1"
                >
                  {activeCaption}
                </Text>
              ) : null}
            </View>
          ) : null}

          {/* Scrollable content body */}
          <ScrollView
            bounces={false}
            contentContainerStyle={styles.bodyContent}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            onScroll={(event) => {
              bodyScrollYRef.current = event.nativeEvent.contentOffset.y;
            }}
            scrollEnabled={isTopCard}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator
            style={styles.bodyScroll}
          >
            <Text variant={media.length > 0 ? "headline" : "title3"} weight="600">
              {titleText}
            </Text>

            {showPrompt ? (
              <Text color="secondaryLabel" style={styles.prompt} variant="subheadline">
                {promptText}
              </Text>
            ) : null}

            {body ? (
              <View style={styles.markdownBlock}>
                <View
                  style={collapsibleBody && !bodyExpanded ? styles.markdownCollapsed : undefined}
                >
                  <Markdown onHorizontalTouchChange={handleMarkdownHorizontalTouch} source={body} />
                </View>
                {collapsibleBody ? (
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={6}
                    onPress={() => setBodyExpanded((prev) => !prev)}
                    style={styles.expandToggle}
                    testID={isTopCard ? "deck-body-toggle" : undefined}
                  >
                    <Text color="accent" variant="footnote" weight="600">
                      {bodyExpanded ? "Show less" : "Show more"}
                    </Text>
                    <SymbolView
                      name={bodyExpanded ? "chevron.up" : "chevron.down"}
                      size={11}
                      tintColor={colors.accent}
                      weight="semibold"
                    />
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {/* Choice options (never preselected) */}
            {isChoice && options.length > 0 ? (
              <View style={styles.optionsBlock}>
                {multiple ? (
                  <Text color="tertiaryLabel" style={styles.optionsHint} variant="caption1">
                    Select one or more
                  </Text>
                ) : null}
                {options.map((option, index) => (
                  <CompactOptionRow
                    key={option.label}
                    multiple={multiple}
                    onPress={() => toggleOption(option.label)}
                    option={option}
                    selected={selectedOptions.includes(option.label)}
                    testID={isTopCard ? `deck-option-${index}` : undefined}
                  />
                ))}
              </View>
            ) : null}

            {/* Non-visual attachments (pdf, text, file) */}
            {files.length > 0 ? (
              <View style={styles.chipsRow}>
                {files.map((file) => {
                  const name = readableText(file.name);
                  const size = formatFileSize(file.size);
                  return (
                    <Pressable
                      accessibilityHint="Opens attachment preview"
                      accessibilityLabel={spoken(name, size)}
                      accessibilityRole="button"
                      key={file.id}
                      onPress={() => onOpenAttachment(item, file)}
                      style={({ pressed }) => [styles.chip, pressed && styles.chipPressed]}
                    >
                      <SymbolView
                        name={fileSymbol(file.kind)}
                        size={14}
                        tintColor={colors.accent}
                        weight="medium"
                      />
                      <Text
                        numberOfLines={1}
                        style={styles.chipLabel}
                        variant="footnote"
                        weight="500"
                      >
                        {name}
                      </Text>
                      <Text color="tertiaryLabel" tabular variant="caption1">
                        {size}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {/* Links (with Open Link? confirmation matching asks/[id].tsx) */}
            {links.length > 0 ? (
              <View style={styles.chipsRow}>
                {links.map((link) => {
                  const title = readableText(link.title);
                  const host = linkDestinationLabel(link.url);
                  return (
                    <Pressable
                      accessibilityHint="Asks before opening link"
                      accessibilityLabel={spoken(title, host)}
                      accessibilityRole="link"
                      key={`${link.url}-${link.title}`}
                      onPress={() =>
                        void openExternalLink(link.url, undefined, { confirmHttp: true })
                      }
                      style={({ pressed }) => [styles.chip, pressed && styles.chipPressed]}
                    >
                      <SymbolView name="link" size={13} tintColor={colors.accent} weight="medium" />
                      <Text
                        numberOfLines={1}
                        style={styles.chipLabel}
                        variant="footnote"
                        weight="500"
                      >
                        {title}
                      </Text>
                      {host ? (
                        <Text color="tertiaryLabel" numberOfLines={1} variant="caption1">
                          {host}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {/* Quiet metadata footer (100% agent-agnostic) */}
            {metadataLine ? (
              <Text
                color="tertiaryLabel"
                numberOfLines={2}
                style={styles.metadata}
                variant="caption1"
              >
                {metadataLine}
              </Text>
            ) : null}
          </ScrollView>

          {/* Pinned thumb-zone action bar */}
          <View
            onLayout={(event) => {
              const next = Math.round(event.nativeEvent.layout.height);
              if (next > 0) setMeasuredActionHeight(next);
            }}
            style={styles.actionBar}
          >
            {!isReply ? (
              noteOpen ? (
                <View style={styles.noteInputRow}>
                  <TextInput
                    accessibilityLabel="Optional note"
                    autoFocus={isTopCard && autoFocusNoteRef.current}
                    maxLength={ASK_LIMITS.noteChars}
                    multiline
                    onBlur={() => {
                      autoFocusNoteRef.current = false;
                      inputFocusedRef.current = false;
                      setInputFocused(false);
                    }}
                    onChangeText={setNoteText}
                    onFocus={() => {
                      inputFocusedRef.current = true;
                      setInputFocused(true);
                    }}
                    placeholder="Add a note for the agent…"
                    placeholderTextColor={colors.secondaryLabel}
                    style={styles.noteInput}
                    testID={isTopCard ? "deck-note-input" : undefined}
                    value={noteText}
                  />
                  <Pressable
                    accessibilityLabel="Hide note field"
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={() => {
                      autoFocusNoteRef.current = false;
                      setNoteText("");
                      setNoteOpen(false);
                      inputFocusedRef.current = false;
                      setInputFocused(false);
                    }}
                    style={styles.noteClose}
                  >
                    <SymbolView name="xmark" size={12} tintColor={colors.secondaryLabel} />
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  hitSlop={12}
                  onPress={() => {
                    autoFocusNoteRef.current = true;
                    setNoteOpen(true);
                  }}
                  style={({ pressed }) => [styles.noteToggle, pressed && styles.noteTogglePressed]}
                  testID={isTopCard ? "deck-note-toggle" : undefined}
                >
                  <SymbolView name="note.text" size={13} tintColor={colors.tertiaryLabel} />
                  <Text color="tertiaryLabel" variant="caption1" weight="500">
                    Add note…
                  </Text>
                </Pressable>
              )
            ) : null}

            {binary ? (
              <View style={styles.binaryRow}>
                <Pressable
                  accessibilityHint="Swipe left or tap to send"
                  accessibilityLabel={readableText(binary.secondary.label)}
                  accessibilityRole="button"
                  onPress={() => commitBinary("secondary")}
                  style={({ pressed }) => [
                    styles.thumbButton,
                    styles.denyButton,
                    pressed && styles.denyButtonPressed,
                  ]}
                  testID={isTopCard ? "deck-deny" : undefined}
                >
                  <SymbolView name="xmark" size={15} tintColor={colors.danger} weight="semibold" />
                  <Text
                    adjustsFontSizeToFit
                    color="danger"
                    minimumFontScale={0.78}
                    numberOfLines={1}
                    style={styles.thumbLabel}
                    variant="subheadline"
                    weight="600"
                  >
                    {readableText(binary.secondary.label)}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityHint="Moves this ask to the back of the deck"
                  accessibilityLabel="Skip"
                  accessibilityRole="button"
                  onPress={commitSkip}
                  style={({ pressed }) => [styles.skipIconBtn, pressed && styles.skipBtnPressed]}
                  testID={isTopCard ? "deck-skip" : undefined}
                >
                  <SymbolView
                    name="forward.end"
                    size={15}
                    tintColor={colors.secondaryLabel}
                    weight="medium"
                  />
                </Pressable>

                <Pressable
                  accessibilityHint="Swipe right or tap to send"
                  accessibilityLabel={readableText(binary.primary.label)}
                  accessibilityRole="button"
                  onPress={() => commitBinary("primary")}
                  style={({ pressed }) => [
                    styles.thumbButton,
                    styles.approveButton,
                    pressed && styles.approveButtonPressed,
                  ]}
                  testID={isTopCard ? "deck-approve" : undefined}
                >
                  <SymbolView
                    name="checkmark"
                    size={15}
                    tintColor={colors.onAccent}
                    weight="semibold"
                  />
                  <Text
                    adjustsFontSizeToFit
                    color="onAccent"
                    minimumFontScale={0.78}
                    numberOfLines={1}
                    style={styles.thumbLabel}
                    variant="subheadline"
                    weight="600"
                  >
                    {readableText(binary.primary.label)}
                  </Text>
                </Pressable>
              </View>
            ) : isChoice ? (
              <View style={styles.sendRow}>
                <Pressable
                  accessibilityHint="Moves this ask to the back of the deck"
                  accessibilityLabel="Skip"
                  accessibilityRole="button"
                  onPress={commitSkip}
                  style={({ pressed }) => [styles.skipPillBtn, pressed && styles.skipBtnPressed]}
                  testID={isTopCard ? "deck-skip" : undefined}
                >
                  <Text color="secondaryLabel" variant="subheadline" weight="600">
                    Skip
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityLabel={choiceSend?.spoken ?? "Select an option"}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: selectedOptions.length === 0 }}
                  disabled={selectedOptions.length === 0}
                  onPress={commitChoice}
                  style={({ pressed }) => [
                    styles.thumbButton,
                    styles.approveButton,
                    selectedOptions.length === 0 && styles.buttonDisabled,
                    pressed && selectedOptions.length > 0 && styles.approveButtonPressed,
                  ]}
                  testID={isTopCard ? "deck-send" : undefined}
                >
                  <Text
                    color="onAccent"
                    numberOfLines={1}
                    style={styles.thumbLabel}
                    variant="subheadline"
                    weight="600"
                  >
                    {choiceSend?.title ?? (multiple ? "Select Options" : "Select an Option")}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View style={styles.replyBlock}>
                <TextInput
                  accessibilityLabel="Reply"
                  maxLength={ASK_LIMITS.replyChars}
                  multiline
                  onBlur={() => {
                    inputFocusedRef.current = false;
                    setInputFocused(false);
                  }}
                  onChangeText={setReplyText}
                  onFocus={() => {
                    inputFocusedRef.current = true;
                    setInputFocused(true);
                  }}
                  placeholder="Write a reply…"
                  placeholderTextColor={colors.secondaryLabel}
                  returnKeyType="default"
                  style={styles.replyInput}
                  testID={isTopCard ? "deck-reply-input" : undefined}
                  value={replyText}
                />
                <View style={styles.sendRow}>
                  <Pressable
                    accessibilityHint="Moves this ask to the back of the deck"
                    accessibilityLabel="Skip"
                    accessibilityRole="button"
                    onPress={commitSkip}
                    style={({ pressed }) => [styles.skipPillBtn, pressed && styles.skipBtnPressed]}
                    testID={isTopCard ? "deck-skip" : undefined}
                  >
                    <Text color="secondaryLabel" variant="subheadline" weight="600">
                      Skip
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityLabel="Send Reply"
                    accessibilityRole="button"
                    accessibilityState={{ disabled: !replyText.trim() }}
                    disabled={!replyText.trim()}
                    onPress={commitReply}
                    style={({ pressed }) => [
                      styles.thumbButton,
                      styles.approveButton,
                      !replyText.trim() && styles.buttonDisabled,
                      pressed && Boolean(replyText.trim()) && styles.approveButtonPressed,
                    ]}
                    testID={isTopCard ? "deck-send" : undefined}
                  >
                    <SymbolView
                      name="paperplane.fill"
                      size={14}
                      tintColor={colors.onAccent}
                      weight="semibold"
                    />
                    <Text color="onAccent" variant="subheadline" weight="600">
                      Send Reply
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>

          {/* Swipe direction stamp overlays */}
          {isTopCard && binary ? (
            <>
              <Animated.View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                pointerEvents="none"
                style={[styles.stamp, styles.stampPositive, { opacity: positiveStampOpacity }]}
                testID="deck-stamp-positive"
              >
                <Text
                  color="accent"
                  maxFontSizeMultiplier={1.2}
                  numberOfLines={1}
                  style={styles.stampText}
                  variant="headline"
                  weight="700"
                >
                  {readableText(binary.primary.label).toUpperCase()}
                </Text>
              </Animated.View>
              <Animated.View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                pointerEvents="none"
                style={[styles.stamp, styles.stampNegative, { opacity: negativeStampOpacity }]}
                testID="deck-stamp-negative"
              >
                <Text
                  color="danger"
                  maxFontSizeMultiplier={1.2}
                  numberOfLines={1}
                  style={styles.stampText}
                  variant="headline"
                  weight="700"
                >
                  {readableText(binary.secondary.label).toUpperCase()}
                </Text>
              </Animated.View>
            </>
          ) : null}

          {isTopCard ? (
            <Animated.View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              style={[styles.stamp, styles.stampSkip, { opacity: skipStampOpacity }]}
              testID="deck-stamp-skip"
            >
              <Text
                color="secondaryLabel"
                maxFontSizeMultiplier={1.2}
                style={styles.stampText}
                variant="headline"
                weight="700"
              >
                SKIP
              </Text>
            </Animated.View>
          ) : null}
        </View>
      </View>
    </Animated.View>
  );
}

function MediaSlide({
  attachment,
  width,
  height,
  active,
  prewarm,
  appActive,
  muted,
  isPreview,
  showTestIds,
  onToggleMute,
  onExpand,
}: {
  attachment: AskAttachmentDto;
  width: number;
  height: number;
  active: boolean;
  prewarm: boolean;
  appActive: boolean;
  muted: boolean;
  isPreview: boolean;
  showTestIds: boolean;
  onToggleMute: () => void;
  onExpand: () => void;
}) {
  const isVideo = attachment.kind === "video";
  const downloadState = useAttachmentDownload(isPreview ? null : attachment);
  const [retryCount, setRetryCount] = useState(0);

  // Download active media, the next carousel slide, and the next card's first item (videos up to 15 MiB).
  const shouldDownload =
    !isPreview &&
    Boolean(attachment.path) &&
    (active || (prewarm && (!isVideo || attachment.size <= 15 * 1024 * 1024))) &&
    downloadState.status === "idle";

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryCount explicitly re-triggers download.
  useEffect(() => {
    if (!shouldDownload) return;
    void downloadAttachment(attachment).catch(() => {});
  }, [attachment, shouldDownload, retryCount]);

  if (isPreview) {
    return (
      <Pressable
        accessibilityHint="Opens full-screen attachment preview"
        accessibilityLabel={spoken(readableText(attachment.name), formatFileSize(attachment.size))}
        accessibilityRole="button"
        onPress={onExpand}
        style={[styles.mediaSlide, styles.mediaPlaceholder, { width, height }]}
      >
        <SymbolView
          name={isVideo ? "video" : "photo"}
          size={30}
          tintColor={colors.tertiaryLabel}
          weight="medium"
        />
        <Text color="secondaryLabel" numberOfLines={1} variant="footnote" weight="500">
          {readableText(attachment.name)}
        </Text>
        <Text color="tertiaryLabel" tabular variant="caption1">
          {formatFileSize(attachment.size)}
        </Text>
      </Pressable>
    );
  }

  if (!attachment.path) {
    return (
      <View style={[styles.mediaSlide, styles.mediaPlaceholder, { width, height }]}>
        <SymbolView name="exclamationmark.triangle" size={24} tintColor={colors.tertiaryLabel} />
        <Text color="secondaryLabel" variant="footnote">
          {FAILURE_WORDS.gone.title}
        </Text>
      </View>
    );
  }

  if (downloadState.status === "failed") {
    const words = FAILURE_WORDS[downloadState.reason];
    return (
      <View style={[styles.mediaSlide, styles.mediaPlaceholder, { width, height }]}>
        <SymbolView name="exclamationmark.triangle" size={24} tintColor={colors.tertiaryLabel} />
        <Text align="center" color="secondaryLabel" variant="footnote" weight="500">
          {words.title}
        </Text>
        {downloadState.reason !== "gone" ? (
          <Pressable
            accessibilityLabel="Try Again"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => {
              void downloadAttachment(attachment).catch(() => {});
              setRetryCount((count) => count + 1);
            }}
            style={styles.retryPill}
          >
            <SymbolView name="arrow.clockwise" size={12} tintColor={colors.accent} />
            <Text color="accent" variant="caption1" weight="600">
              Try Again
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  if (downloadState.status !== "ready") {
    return (
      <View style={[styles.mediaSlide, styles.mediaPlaceholder, { width, height }]}>
        <ActivityIndicator color={colors.secondaryLabel} />
        <Text color="tertiaryLabel" variant="caption1">
          {isVideo ? "Loading video…" : "Loading image…"}
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.mediaSlide, { width, height }]}>
      <Pressable
        accessibilityHint="Opens full-screen viewer"
        accessibilityLabel={spoken(
          isVideo ? "Video" : "Image",
          attachment.caption ? readableText(attachment.caption) : readableText(attachment.name),
        )}
        accessibilityRole="button"
        onPress={onExpand}
        style={StyleSheet.absoluteFill}
      >
        {isVideo ? (
          active || prewarm ? (
            <InlineVideoPlayer
              height={height}
              muted={muted}
              playing={active && appActive}
              uri={downloadState.uri}
              width={width}
            />
          ) : (
            <View style={[styles.mediaVideoIdle, { width, height }]}>
              <SymbolView name="play.fill" size={26} tintColor={palette.onAccent} />
            </View>
          )
        ) : (
          <Image
            accessibilityIgnoresInvertColors
            resizeMode="contain"
            source={{ uri: downloadState.uri }}
            style={{ width, height, backgroundColor: "#111111" }}
          />
        )}
      </Pressable>

      {/* Bottom-right floating media controls */}
      <View pointerEvents="box-none" style={styles.mediaControls}>
        {isVideo ? (
          <Pressable
            accessibilityLabel={muted ? "Unmute video" : "Mute video"}
            accessibilityRole="button"
            hitSlop={6}
            onPress={onToggleMute}
            style={({ pressed }) => [styles.mediaIconBtn, pressed && styles.mediaIconBtnPressed]}
            testID={showTestIds ? "deck-video-mute" : undefined}
          >
            <SymbolView
              name={muted ? "speaker.slash.fill" : "speaker.wave.2.fill"}
              size={14}
              tintColor={palette.onAccent}
              weight="semibold"
            />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityLabel="Open full screen"
          accessibilityRole="button"
          hitSlop={6}
          onPress={onExpand}
          style={({ pressed }) => [styles.mediaIconBtn, pressed && styles.mediaIconBtnPressed]}
          testID={showTestIds ? "deck-media-expand" : undefined}
        >
          <SymbolView
            name="arrow.up.left.and.arrow.down.right"
            size={13}
            tintColor={palette.onAccent}
            weight="semibold"
          />
        </Pressable>
      </View>
    </View>
  );
}

function InlineVideoPlayer({
  uri,
  width,
  height,
  playing,
  muted,
}: {
  uri: string;
  width: number;
  height: number;
  playing: boolean;
  muted: boolean;
}) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = true;
    instance.muted = muted;
  });

  useEffect(() => {
    player.muted = muted;
  }, [muted, player]);

  useEffect(() => {
    if (playing) {
      player.play();
    } else {
      player.pause();
    }
  }, [player, playing]);

  return (
    <VideoView
      allowsPictureInPicture={false}
      contentFit="contain"
      nativeControls={false}
      player={player}
      pointerEvents="none"
      style={{ width, height, backgroundColor: "#111111" }}
    />
  );
}

function CompactOptionRow({
  option,
  selected,
  multiple,
  onPress,
  testID,
}: {
  option: AskOptionDto;
  selected: boolean;
  multiple: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const label = readableText(option.label);
  const detail = option.detail ? readableText(option.detail) : null;
  const iconName: SFSymbol = selected
    ? multiple
      ? "checkmark.circle.fill"
      : "largecircle.fill.circle"
    : "circle";

  return (
    <Pressable
      accessibilityHint={option.recommended ? "Recommended" : undefined}
      accessibilityLabel={spoken(label, detail)}
      accessibilityRole={multiple ? "checkbox" : "radio"}
      accessibilityState={{ selected, checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.optionRow,
        selected && styles.optionRowSelected,
        pressed && styles.optionRowPressed,
      ]}
      testID={testID}
    >
      <SymbolView
        name={iconName}
        size={20}
        style={styles.optionIcon}
        tintColor={selected ? colors.accent : colors.tertiaryLabel}
      />
      <View style={styles.optionCopy}>
        <View style={styles.optionTitleLine}>
          <Text style={styles.optionLabel} variant="subheadline" weight={selected ? "600" : "500"}>
            {label}
          </Text>
          {option.recommended ? (
            <View style={styles.recommendedPill}>
              <Text color="accent" maxFontSizeMultiplier={1.2} variant="caption2" weight="600">
                Recommended
              </Text>
            </View>
          ) : null}
        </View>
        {detail ? (
          <Text color="secondaryLabel" variant="footnote">
            {detail}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  cardShadow: {
    flex: 1,
    borderRadius: CARD_RADIUS,
    borderCurve: "continuous",
    shadowColor: "#171713",
    shadowOpacity: 0.08,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  cardSurface: {
    flex: 1,
    backgroundColor: colors.cell,
    borderRadius: CARD_RADIUS,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.xs,
    paddingHorizontal: space.m,
    paddingTop: space.s + 2,
    paddingBottom: space.xs + 2,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
  },
  priorityChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  projectBadge: {
    backgroundColor: colors.fill,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: "continuous",
    maxWidth: 120,
    flexShrink: 1,
  },
  sourceName: {
    flexShrink: 1,
  },
  expiry: {
    flexShrink: 0,
  },
  mediaSection: {
    paddingHorizontal: MEDIA_INSET,
    paddingBottom: space.xs,
  },
  mediaFrame: {
    borderRadius: MEDIA_RADIUS,
    borderCurve: "continuous",
    overflow: "hidden",
    backgroundColor: colors.fill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
  },
  mediaSlide: {
    overflow: "hidden",
    backgroundColor: colors.fill,
  },
  mediaPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
    padding: space.m,
  },
  mediaVideoIdle: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#111111",
  },
  counterPill: {
    position: "absolute",
    top: space.xs,
    right: space.xs,
    backgroundColor: "rgba(23, 23, 19, 0.68)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderCurve: "continuous",
  },
  mediaControls: {
    position: "absolute",
    right: space.xs,
    bottom: space.xs,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  mediaIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(23, 23, 19, 0.66)",
    alignItems: "center",
    justifyContent: "center",
  },
  mediaIconBtnPressed: {
    backgroundColor: "rgba(23, 23, 19, 0.85)",
  },
  retryPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: colors.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    paddingHorizontal: space.s,
    paddingVertical: 6,
    borderRadius: 999,
    borderCurve: "continuous",
    marginTop: 2,
  },
  dotsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    marginTop: 7,
  },
  dot: {
    height: 5,
    borderRadius: 2.5,
  },
  dotActive: {
    width: 14,
    backgroundColor: colors.accent,
  },
  dotIdle: {
    width: 5,
    backgroundColor: colors.separator,
  },
  caption: {
    marginTop: 5,
    paddingHorizontal: space.xxs,
  },
  bodyScroll: {
    flex: 1,
    minHeight: 0,
  },
  bodyContent: {
    paddingHorizontal: space.m,
    paddingTop: space.xs,
    paddingBottom: space.m,
    gap: space.xs + 2,
  },
  prompt: {
    marginTop: -2,
  },
  markdownBlock: {
    gap: space.xxs,
    paddingTop: 2,
  },
  markdownCollapsed: {
    maxHeight: BODY_COLLAPSED_HEIGHT,
    overflow: "hidden",
  },
  expandToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    paddingVertical: 4,
  },
  optionsBlock: {
    gap: space.xs,
    paddingTop: 2,
  },
  optionsHint: {
    marginBottom: -2,
  },
  optionRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.s - 2,
    paddingHorizontal: space.s,
    paddingVertical: space.s - 1,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.background,
    minHeight: 48,
  },
  optionRowSelected: {
    backgroundColor: colors.accentSoft,
    borderColor: palette.accent,
  },
  optionRowPressed: {
    backgroundColor: colors.fill,
  },
  optionIcon: {
    marginTop: 1,
  },
  optionCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  optionTitleLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  optionLabel: {
    flexShrink: 1,
  },
  recommendedPill: {
    backgroundColor: colors.accentSoft,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: "continuous",
  },
  chipsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space.xs,
    paddingTop: 2,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.fill,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderCurve: "continuous",
    maxWidth: "100%",
  },
  chipPressed: {
    backgroundColor: colors.fillPressed,
  },
  chipLabel: {
    flexShrink: 1,
  },
  metadata: {
    paddingTop: space.xxs,
  },
  actionBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator,
    backgroundColor: colors.cell,
    paddingHorizontal: space.m,
    paddingTop: space.s - 2,
    paddingBottom: space.m - 2,
    gap: space.xs + 2,
  },
  noteToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    alignSelf: "flex-start",
    paddingVertical: 2,
  },
  noteTogglePressed: {
    opacity: 0.65,
  },
  noteInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    backgroundColor: colors.fill,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingLeft: space.s,
    paddingRight: space.xs,
    paddingVertical: 6,
  },
  noteInput: {
    flex: 1,
    minHeight: 28,
    maxHeight: 78,
    fontSize: typography.subheadline.fontSize,
    lineHeight: typography.subheadline.lineHeight,
    color: palette.label,
    paddingVertical: 2,
  },
  noteClose: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  binaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs + 2,
  },
  sendRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs + 2,
  },
  thumbButton: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: space.m,
    borderRadius: 999,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  thumbLabel: {
    flexShrink: 1,
  },
  approveButton: {
    backgroundColor: palette.accent,
  },
  approveButtonPressed: {
    backgroundColor: palette.accentPressed,
  },
  denyButton: {
    backgroundColor: colors.dangerSoft,
  },
  denyButtonPressed: {
    opacity: 0.82,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  skipIconBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  skipPillBtn: {
    minHeight: 48,
    paddingHorizontal: space.m,
    borderRadius: 999,
    borderCurve: "continuous",
    backgroundColor: colors.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  skipBtnPressed: {
    backgroundColor: colors.fillPressed,
  },
  replyBlock: {
    gap: space.xs + 2,
  },
  replyInput: {
    backgroundColor: colors.fill,
    borderRadius: 14,
    borderCurve: "continuous",
    paddingHorizontal: space.s + 2,
    paddingVertical: 10,
    minHeight: 44,
    maxHeight: 110,
    fontSize: typography.body.fontSize,
    lineHeight: typography.body.lineHeight,
    color: palette.label,
    textAlignVertical: "top",
  },
  stamp: {
    position: "absolute",
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 10,
    borderCurve: "continuous",
    borderWidth: 2,
  },
  stampPositive: {
    top: 52,
    left: 20,
    backgroundColor: colors.accentSoft,
    borderColor: palette.accent,
    transform: [{ rotate: "-11deg" }],
  },
  stampNegative: {
    top: 52,
    right: 20,
    backgroundColor: colors.dangerSoft,
    borderColor: palette.danger,
    transform: [{ rotate: "11deg" }],
  },
  stampSkip: {
    top: 52,
    alignSelf: "center",
    backgroundColor: colors.fill,
    borderColor: palette.secondaryLabel,
  },
  stampText: {
    letterSpacing: 0.8,
  },
});
