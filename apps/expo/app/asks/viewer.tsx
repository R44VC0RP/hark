import type { AskAttachmentDto } from "@hark/contracts";
import * as Device from "expo-device";
import { File } from "expo-file-system";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer, VideoView } from "expo-video";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  FlatList,
  findNodeHandle,
  type GestureResponderEvent,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewToken,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import {
  cancelDownload,
  type DownloadFailure,
  downloadAttachment,
  downloadingWords,
  FAILURE_WORDS,
  shareAttachment,
  useAttachmentDownload,
} from "../../src/components/asks/attachments";
import { ApiError, api } from "../../src/lib/api";
import {
  type AskInteraction,
  formatFileSize,
  isAsk,
  isMedia,
  previewAskById,
  readableText,
} from "../../src/lib/asks";
import { openExternalLink } from "../../src/lib/inbox-body";
import { cachedInteraction } from "../../src/lib/inbox-cache";
import { useLayout } from "../../src/lib/layout";
import { Button } from "../../src/ui/button";
import { EmptyState, ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { ProgressBar } from "../../src/ui/progress-bar";
import { Text } from "../../src/ui/text";
import { colors, palette, radius, space } from "../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
/** Double tap zooms to this, at the tap (SPEC 6.3). */
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_SLOP = 40;
/** Where the Share button sits, so the iPad share popover points at it. */
const SHARE_FRAME = { right: 16, width: 44, height: 44 } as const;
/** Photos-style: nothing blurs the picture under the bar's glass buttons. */
const MEDIA_EDGES = { top: "hidden", bottom: "hidden", left: "hidden", right: "hidden" } as const;

type Loaded = AskInteraction | "loading" | "missing" | "network" | "failed";

function initialLoaded(id: string): Loaded {
  const cached = cachedInteraction(id)?.interaction;
  if (cached && isAsk(cached)) return cached;
  if (simulatorPreview) {
    return previewAskById(id) ?? "missing";
  }
  return "loading";
}

/**
 * An ask's attachment, full screen (SPEC 6.3): images and videos page
 * through together (pinch or double tap to zoom; a video plays from the
 * downloaded file), a PDF or a text file opens alone. Close leads, Share
 * trails. A full-screen modal over the ask sheet, on paper: the app stays
 * light.
 */
export default function AttachmentViewer() {
  const router = useRouter();
  const params = useLocalSearchParams<{ ask: string; attachment: string }>();
  const askId = String(params.ask);
  const attachmentId = String(params.attachment);
  const [loaded, setLoaded] = useState<Loaded>(() => initialLoaded(askId));
  const shareAnchor = useRef<View>(null);
  const { top } = useSafeAreaInsets();
  // A tap on a picture hides the chrome and turns the surround black, as in
  // Photos; another tap brings it back (AV-01). The header itself stays
  // mounted (DESIGN 3.12 rule 10): only its title and items go.
  const [immersive, setImmersive] = useState(false);

  useEffect(() => {
    if (loaded !== "loading") return;
    let current = true;
    void api.getInteraction(askId).then(
      ({ interaction }) => {
        if (!current) return;
        setLoaded(isAsk(interaction) ? interaction : "missing");
      },
      (error: unknown) => {
        if (!current) return;
        setLoaded(
          error instanceof ApiError && error.status === 404
            ? "missing"
            : isNetworkError(error)
              ? "network"
              : "failed",
        );
      },
    );
    return () => {
      current = false;
    };
  }, [askId, loaded]);

  const item = typeof loaded === "string" ? null : loaded;
  const attachment = item?.ask.attachments.find((entry) => entry.id === attachmentId) ?? null;
  const media =
    attachment && isMedia(attachment) ? (item?.ask.attachments.filter(isMedia) ?? []) : [];
  const [index, setIndex] = useState<number | null>(null);
  const start = attachment ? Math.max(0, media.indexOf(attachment)) : 0;
  const page = index ?? start;
  const current = media.length > 0 ? (media[page] ?? attachment) : attachment;
  const effectiveImmersive = immersive && current?.kind !== "video";
  useEffect(() => {
    if (immersive && current?.kind === "video") setImmersive(false);
  }, [current?.kind, immersive]);
  const title =
    media.length > 1
      ? `${page + 1} of ${media.length}`
      : current
        ? readableText(current.caption ?? current.name)
        : "";

  return (
    <>
      <Stack.Screen
        options={{
          title: effectiveImmersive ? "" : title,
          ...(media.length > 0 ? { scrollEdgeEffects: MEDIA_EDGES } : {}),
        }}
      />
      <StatusBar animated style={effectiveImmersive ? "light" : "dark"} />
      {effectiveImmersive ? null : (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            accessibilityLabel="Close"
            icon="xmark"
            onPress={() => router.back()}
          />
        </Stack.Toolbar>
      )}
      {current?.path && !effectiveImmersive ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            accessibilityLabel="Share"
            icon="square.and.arrow.up"
            onPress={() => void shareAttachment(current, findNodeHandle(shareAnchor.current))}
          />
        </Stack.Toolbar>
      ) : null}
      {loaded === "loading" ? (
        <Centered>
          <LoadingState />
        </Centered>
      ) : loaded === "network" || loaded === "failed" ? (
        <Centered>
          <ErrorState
            network={loaded === "network"}
            onRetry={() => setLoaded("loading")}
            title="Couldn’t Load Attachment"
          />
        </Centered>
      ) : !attachment?.path ? (
        <Centered>
          <EmptyState
            message="It was deleted 30 days after the request closed."
            symbol="exclamationmark.triangle"
            title="No Longer Available"
          />
        </Centered>
      ) : media.length > 0 ? (
        <MediaPages
          immersive={effectiveImmersive}
          media={media}
          onPage={setIndex}
          onToggleChrome={() => setImmersive((value) => !value)}
          start={start}
        />
      ) : attachment.kind === "pdf" ? (
        <PdfPage attachment={attachment} />
      ) : (
        <TextPage attachment={attachment} />
      )}
      <View
        collapsable={false}
        pointerEvents="none"
        ref={shareAnchor}
        style={[styles.shareAnchor, { top }]}
      />
    </>
  );
}

/** A state centred on the paper, in a scroll view as every screen's first child is (3.12). */
function Centered({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      alwaysBounceVertical={false}
      contentContainerStyle={styles.centered}
      contentInsetAdjustmentBehavior="automatic"
      style={styles.paper}
    >
      {children}
    </ScrollView>
  );
}

/**
 * Where a picture or video sits at 1×: below the bar and above the home
 * indicator, with a margin, so an app screenshot can never pass for the app
 * around it (AV-01). Zooming may go under the bar.
 */
function useMediaBox(): { top: number; bottom: number; side: number } {
  const insets = useSafeAreaInsets();
  const { regular } = useLayout();
  const header = Math.max(useHeaderHeight(), insets.top + 44);
  const side = regular ? space.xl : space.m;
  return { top: header + space.s, bottom: insets.bottom + space.m, side };
}

/** Why a page couldn't load, in the download's own words, with Try Again unless it is gone. */
function DownloadFailed({ reason, onRetry }: { reason: DownloadFailure; onRetry: () => void }) {
  const words = FAILURE_WORDS[reason];
  return (
    <EmptyState
      actionTitle={reason === "gone" ? undefined : "Try Again"}
      message={words.message}
      onAction={reason === "gone" ? undefined : onRetry}
      symbol={reason === "network" ? "wifi.exclamationmark" : "exclamationmark.triangle"}
      title={words.title}
    />
  );
}

function MediaPages({
  media,
  start,
  onPage,
  immersive,
  onToggleChrome,
}: {
  media: readonly AskAttachmentDto[];
  start: number;
  onPage: (index: number) => void;
  immersive: boolean;
  onToggleChrome: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const [active, setActive] = useState(start);
  const listRef = useRef<FlatList<AskAttachmentDto>>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const prevWidthRef = useRef(width);
  useEffect(() => {
    if (width === prevWidthRef.current) return;
    prevWidthRef.current = width;
    if (width <= 0) return;
    listRef.current?.scrollToOffset({ offset: width * activeRef.current, animated: false });
  }, [width]);
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const first = viewableItems[0];
    if (first?.index != null) {
      setActive(first.index);
      onPage(first.index);
    }
  }).current;
  return (
    <FlatList
      contentInsetAdjustmentBehavior="never"
      ref={listRef}
      data={media}
      extraData={immersive}
      getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
      horizontal
      initialNumToRender={1}
      initialScrollIndex={start}
      keyExtractor={(item) => item.id}
      onViewableItemsChanged={onViewableItemsChanged}
      pagingEnabled
      renderItem={({ item, index }) =>
        item.kind === "video" ? (
          <VideoPage active={index === active} attachment={item} height={height} width={width} />
        ) : (
          <ImagePage
            active={index === active}
            attachment={item}
            height={height}
            immersive={immersive}
            label={`${index + 1} of ${media.length}`}
            onToggleChrome={onToggleChrome}
            width={width}
          />
        )
      }
      showsHorizontalScrollIndicator={false}
      style={[styles.paper, immersive && styles.immersive]}
      viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
      windowSize={3}
    />
  );
}

/**
 * One picture, fitted inside the media box with a hairline outline and
 * rounded corners so it reads as an object (AV-01): pinch to zoom up to 4×,
 * double tap toggles 2.5× at the tap, a single tap shows or hides the
 * chrome. The zoom is UIScrollView's own.
 */
function ImagePage({
  attachment,
  width,
  height,
  active,
  label,
  immersive,
  onToggleChrome,
}: {
  attachment: AskAttachmentDto;
  width: number;
  height: number;
  active: boolean;
  label: string;
  immersive: boolean;
  onToggleChrome: () => void;
}) {
  const scroll = useRef<ScrollView>(null);
  const zoom = useRef(1);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const single = useRef<ReturnType<typeof setTimeout> | null>(null);
  const box = useMediaBox();
  const { state, retry } = useDownloadWhen(attachment, true);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const whole = useCallback(
    (animated: boolean) =>
      scroll.current?.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated }),
    [height, width],
  );
  // A page that leaves the screen comes back whole, as in Photos.
  useEffect(() => {
    if (!active && zoom.current > 1.01) whole(false);
  }, [active, whole]);
  useEffect(
    () => () => {
      if (single.current) clearTimeout(single.current);
    },
    [],
  );
  const boxWidth = width - box.side * 2;
  const boxHeight = height - box.top - box.bottom;
  const fit = natural ? Math.min(boxWidth / natural.width, boxHeight / natural.height) : null;
  const shown =
    fit && natural
      ? { width: natural.width * fit, height: natural.height * fit }
      : { width: boxWidth, height: boxHeight };
  const onPress = (event: GestureResponderEvent) => {
    const { locationX: x, locationY: y, timestamp } = event.nativeEvent;
    const last = lastTap.current;
    if (
      last &&
      timestamp - last.time < DOUBLE_TAP_MS &&
      Math.hypot(x - last.x, y - last.y) < DOUBLE_TAP_SLOP
    ) {
      lastTap.current = null;
      if (single.current) clearTimeout(single.current);
      single.current = null;
      if (zoom.current > 1.01) whole(true);
      else {
        const w = width / DOUBLE_TAP_ZOOM;
        const h = height / DOUBLE_TAP_ZOOM;
        scroll.current?.scrollResponderZoomTo({
          x: x - w / 2,
          y: y - h / 2,
          width: w,
          height: h,
          animated: true,
        });
      }
      return;
    }
    lastTap.current = { time: timestamp, x, y };
    // A single tap waits out the double tap, then shows or hides the chrome.
    if (single.current) clearTimeout(single.current);
    single.current = setTimeout(() => {
      single.current = null;
      onToggleChrome();
    }, DOUBLE_TAP_MS);
  };
  if (state.status !== "ready" || broken) {
    return (
      <View style={[styles.page, { width, height }]}>
        {broken ? (
          <EmptyState
            message="The file isn’t a picture Sidetone can show. Share it to open it elsewhere."
            symbol="photo"
            title="Couldn’t Show Picture"
          />
        ) : state.status === "failed" ? (
          <DownloadFailed onRetry={retry} reason={state.reason} />
        ) : (
          <Downloading attachment={attachment} progress={state} />
        )}
      </View>
    );
  }
  return (
    <ScrollView
      bouncesZoom
      centerContent
      contentInsetAdjustmentBehavior="never"
      maximumZoomScale={4}
      minimumZoomScale={1}
      // Only to know whether a double tap zooms in or out: no state, no re-render.
      onScroll={(event) => {
        zoom.current = event.nativeEvent.zoomScale;
      }}
      ref={scroll}
      scrollEventThrottle={64}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      style={{ width, height }}
    >
      <Pressable
        accessibilityHint="Double tap and hold, then pinch to zoom"
        accessibilityLabel={`Image, ${readableText(attachment.caption ?? attachment.name)}, ${label}`}
        accessibilityRole="image"
        onPress={onPress}
        style={[styles.mediaBox, { width, height, paddingTop: box.top, paddingBottom: box.bottom }]}
      >
        <View pointerEvents="none">
          <Image
            accessibilityIgnoresInvertColors
            onError={() => setBroken(true)}
            onLoad={(event) => {
              const { width: w, height: h } = event.nativeEvent.source;
              if (w > 0 && h > 0) setNatural({ width: w, height: h });
            }}
            resizeMode="contain"
            source={{ uri: state.uri }}
            style={[shown, natural && !immersive ? styles.outlined : null]}
          />
        </View>
      </Pressable>
    </ScrollView>
  );
}

/** Downloads the file when its page shows, with progress (SPEC 6.3). */
function useDownloadWhen(attachment: AskAttachmentDto, wanted: boolean) {
  const state = useAttachmentDownload(attachment);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted || state.status !== "idle") return;
    void downloadAttachment(attachment).catch(() => {});
  }, [attachment, state.status, wanted]);
  useEffect(() => {
    if (attempt === 0) return;
    void downloadAttachment(attachment).catch(() => {});
  }, [attachment, attempt]);
  return { state, retry: () => setAttempt((value) => value + 1) };
}

/** "Downloading… 42%" over a progress bar, with Cancel: a big file never holds the page hostage (AR1-10). */
function Downloading({
  attachment,
  progress,
}: {
  attachment: AskAttachmentDto;
  progress: ReturnType<typeof useAttachmentDownload>;
}) {
  const value = progress.status === "downloading" && progress.progress ? progress.progress : 0;
  const words = `${downloadingWords(progress)} of ${formatFileSize(attachment.size)}`;
  return (
    <View style={styles.downloading}>
      <View accessibilityLabel={words} accessible style={styles.progress}>
        <ProgressBar label={words} value={value} />
      </View>
      <Text color="secondaryLabel" tabular variant="footnote">
        {words}
      </Text>
      <Button onPress={() => cancelDownload(attachment.id)} title="Cancel" variant="plain" />
    </View>
  );
}

function VideoPage({
  attachment,
  width,
  height,
  active,
}: {
  attachment: AskAttachmentDto;
  width: number;
  height: number;
  active: boolean;
}) {
  const { state, retry } = useDownloadWhen(attachment, active);
  const box = useMediaBox();
  return (
    <View style={[styles.page, { width, height, paddingTop: box.top, paddingBottom: box.bottom }]}>
      {state.status === "ready" ? (
        <VideoFile
          active={active}
          height={height - box.top - box.bottom}
          uri={state.uri}
          width={width - box.side * 2}
        />
      ) : state.status === "failed" ? (
        <DownloadFailed onRetry={retry} reason={state.reason} />
      ) : (
        <Downloading attachment={attachment} progress={state} />
      )}
    </View>
  );
}

/**
 * The downloaded video inside the media box with the system's own controls.
 * It plays when its page becomes the one on screen, as in Photos, so the
 * page is never blank (AV-01), and pauses when the page leaves.
 */
function VideoFile({
  uri,
  width,
  height,
  active,
}: {
  uri: string;
  width: number;
  height: number;
  active: boolean;
}) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
  });
  useEffect(() => {
    if (active) player.play();
    else player.pause();
  }, [active, player]);
  return (
    <VideoView
      allowsPictureInPicture={false}
      contentFit="contain"
      nativeControls
      player={player}
      style={{ width, height }}
    />
  );
}

/**
 * A PDF in a web view on the downloaded file, with JavaScript off and
 * nothing but that file allowed to load (SPEC 6.3, 7). Nothing inside it
 * navigates or opens anything on its own (AR1-06): every URL passes the
 * origin whitelist, because react-native-webview hands any URL that fails
 * it straight to the system (Safari, or Hark's own scheme); this handler
 * decides instead. The file loads; an http(s) link the person taps is
 * offered through Hark's confirmed link path with its real address; any
 * other scheme, and any navigation nobody tapped, goes nowhere.
 */
function PdfPage({ attachment }: { attachment: AskAttachmentDto }) {
  const { state, retry } = useDownloadWhen(attachment, true);
  if (state.status === "ready") {
    const folder = state.uri.slice(0, state.uri.lastIndexOf("/") + 1);
    const file = safeDecode(state.uri);
    return (
      <WebView
        allowFileAccess
        allowingReadAccessToURL={folder}
        contentInsetAdjustmentBehavior="automatic"
        allowsLinkPreview={false}
        dataDetectorTypes="none"
        javaScriptEnabled={false}
        onShouldStartLoadWithRequest={(request) => {
          if (safeDecode(request.url) === file) return true;
          if (request.navigationType === "click" && /^https?:\/\//i.test(request.url)) {
            void openExternalLink(request.url, undefined, { confirmHttp: true });
          }
          return false;
        }}
        originWhitelist={["*"]}
        setSupportMultipleWindows={false}
        source={{ uri: state.uri }}
        style={styles.paper}
      />
    );
  }
  return (
    <Centered>
      {state.status === "failed" ? (
        <DownloadFailed onRetry={retry} reason={state.reason} />
      ) : (
        <Downloading attachment={attachment} progress={state} />
      )}
    </Centered>
  );
}

function safeDecode(uri: string): string {
  try {
    return decodeURI(uri);
  } catch {
    return uri;
  }
}

/** How many lines one block of a text file holds: no single view draws more than this (AR1-07). */
const TEXT_LINES_PER_BLOCK = 120;
/** A longer line is cut into pieces of this many characters. */
const TEXT_LINE_MAX = 2_000;

/** The file in blocks of lines (long lines cut), so a large file never draws as one huge view. */
export function textBlocks(text: string): string[] {
  const blocks: string[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length > 0) blocks.push(lines.join("\n"));
    lines = [];
  };
  for (const line of text.split("\n")) {
    if (line.length > TEXT_LINE_MAX) {
      flush();
      for (let at = 0; at < line.length; at += TEXT_LINE_MAX) {
        blocks.push(line.slice(at, at + TEXT_LINE_MAX));
      }
      continue;
    }
    lines.push(line);
    if (lines.length >= TEXT_LINES_PER_BLOCK) flush();
  }
  flush();
  return blocks;
}

/**
 * A text file (at most 1 MB, SPEC 2.4) in a monospaced, selectable column.
 * One `Text` of a few hundred kilobytes drew a blank page (AR1-07): the
 * file shows in blocks of lines in a list, which draws only what is near
 * the screen.
 */
function TextPage({ attachment }: { attachment: AskAttachmentDto }) {
  const { state, retry } = useDownloadWhen(attachment, true);
  const [blocks, setBlocks] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const uri = state.status === "ready" ? state.uri : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: readAttempt explicitly retries reading a cached file.
  useEffect(() => {
    if (!uri) return;
    let current = true;
    setFailed(false);
    new File(uri).text().then(
      (value) => {
        if (current) setBlocks(textBlocks(value));
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [readAttempt, uri]);
  if (blocks !== null) {
    return (
      <FlatList
        contentContainerStyle={styles.text}
        contentInsetAdjustmentBehavior="automatic"
        data={blocks}
        initialNumToRender={4}
        keyExtractor={(_, index) => String(index)}
        maxToRenderPerBatch={4}
        renderItem={({ item }) => (
          <Text selectable style={styles.mono} variant="callout">
            {item}
          </Text>
        )}
        style={styles.paper}
        windowSize={7}
      />
    );
  }
  return (
    <Centered>
      {failed ? (
        <EmptyState
          actionTitle="Try Again"
          message="The file couldn’t be read as text. Share it to open it elsewhere."
          onAction={() => {
            setFailed(false);
            setReadAttempt((value) => value + 1);
            retry();
          }}
          symbol="exclamationmark.triangle"
          title="Couldn’t Show File"
        />
      ) : state.status === "failed" ? (
        <DownloadFailed onRetry={retry} reason={state.reason} />
      ) : state.status === "ready" ? (
        <LoadingState />
      ) : (
        <Downloading attachment={attachment} progress={state} />
      )}
    </Centered>
  );
}

const styles = StyleSheet.create({
  paper: {
    flex: 1,
    backgroundColor: palette.background,
  },
  // Photos' surround while the chrome is hidden.
  immersive: {
    backgroundColor: "#000000",
  },
  mediaBox: {
    alignItems: "center",
    justifyContent: "center",
  },
  outlined: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    borderRadius: radius.inner(space.m),
    borderCurve: "continuous",
  },

  centered: {
    flexGrow: 1,
    justifyContent: "center",
  },
  page: {
    alignItems: "center",
    justifyContent: "center",
  },
  downloading: {
    alignItems: "center",
    gap: space.xs,
    paddingHorizontal: space.xxl,
    alignSelf: "stretch",
  },
  progress: {
    alignSelf: "stretch",
    maxWidth: 320,
    width: "100%",
  },
  text: {
    padding: space.m,
  },
  mono: {
    fontFamily: "Menlo",
    color: colors.label,
  },
  shareAnchor: {
    position: "absolute",
    ...SHARE_FRAME,
  },
});
