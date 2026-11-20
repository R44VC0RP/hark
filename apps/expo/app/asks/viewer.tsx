import type { AskAttachmentDto } from "@hark/contracts";
import * as Device from "expo-device";
import { File } from "expo-file-system";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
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
  downloadAttachment,
  downloadingWords,
  imageSource,
  shareAttachment,
  useAttachmentDownload,
} from "../../src/components/asks/attachments";
import { ApiError, api } from "../../src/lib/api";
import { type AskInteraction, isAsk, isMedia, previewAskById } from "../../src/lib/asks";
import { openExternalLink } from "../../src/lib/inbox-body";
import { cachedInteraction } from "../../src/lib/inbox-cache";
import { EmptyState, ErrorState, isNetworkError, LoadingState } from "../../src/ui/empty-state";
import { ProgressBar } from "../../src/ui/progress-bar";
import { Text } from "../../src/ui/text";
import { colors, palette, space } from "../../src/ui/tokens";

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
  const title =
    media.length > 1
      ? `${page + 1} of ${media.length}`
      : current
        ? (current.caption ?? current.name)
        : "";

  return (
    <>
      <Stack.Screen
        options={{ title, ...(media.length > 0 ? { scrollEdgeEffects: MEDIA_EDGES } : {}) }}
      />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button
          accessibilityLabel="Close"
          icon="xmark"
          onPress={() => router.back()}
        />
      </Stack.Toolbar>
      {current?.path ? (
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
        <MediaPages media={media} onPage={setIndex} start={start} />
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

function MediaPages({
  media,
  start,
  onPage,
}: {
  media: readonly AskAttachmentDto[];
  start: number;
  onPage: (index: number) => void;
}) {
  const { width, height } = useWindowDimensions();
  const [active, setActive] = useState(start);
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
      data={media}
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
            label={`${index + 1} of ${media.length}`}
            width={width}
          />
        )
      }
      showsHorizontalScrollIndicator={false}
      style={styles.paper}
      viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
      windowSize={3}
    />
  );
}

/**
 * One picture: pinch to zoom up to 4×, double tap toggles 2.5× at the tap.
 * The zoom is UIScrollView's own.
 */
function ImagePage({
  attachment,
  width,
  height,
  active,
  label,
}: {
  attachment: AskAttachmentDto;
  width: number;
  height: number;
  active: boolean;
  label: string;
}) {
  const scroll = useRef<ScrollView>(null);
  const zoom = useRef(1);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const source = imageSource(attachment);
  const whole = useCallback(
    (animated: boolean) =>
      scroll.current?.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated }),
    [height, width],
  );
  // A page that leaves the screen comes back whole, as in Photos.
  useEffect(() => {
    if (!active && zoom.current > 1.01) whole(false);
  }, [active, whole]);
  const onPress = (event: GestureResponderEvent) => {
    const { locationX: x, locationY: y, timestamp } = event.nativeEvent;
    const last = lastTap.current;
    if (
      last &&
      timestamp - last.time < DOUBLE_TAP_MS &&
      Math.hypot(x - last.x, y - last.y) < DOUBLE_TAP_SLOP
    ) {
      lastTap.current = null;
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
  };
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
        accessibilityLabel={`Image, ${attachment.caption ?? attachment.name}, ${label}`}
        accessibilityRole="image"
        onPress={onPress}
        style={{ width, height }}
      >
        {source ? (
          <Image
            accessibilityIgnoresInvertColors
            resizeMode="contain"
            source={source}
            style={{ width, height }}
          />
        ) : null}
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

function Downloading({ progress }: { progress: ReturnType<typeof useAttachmentDownload> }) {
  const value = progress.status === "downloading" && progress.progress ? progress.progress : 0;
  const words = downloadingWords(progress);
  return (
    <View accessibilityLabel={words} accessible style={styles.downloading}>
      <View style={styles.progress}>
        <ProgressBar label={words} value={value} />
      </View>
      <Text color="secondaryLabel" tabular variant="footnote">
        {words}
      </Text>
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
  return (
    <View style={[styles.page, { width, height }]}>
      {state.status === "ready" ? (
        <VideoFile active={active} height={height} uri={state.uri} width={width} />
      ) : state.status === "failed" ? (
        <ErrorState onRetry={retry} title="Couldn’t Load Attachment" />
      ) : (
        <Downloading progress={state} />
      )}
    </View>
  );
}

/** The downloaded video with the system's own controls; it pauses when its page leaves. */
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
    if (!active) player.pause();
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
        <ErrorState onRetry={retry} title="Couldn’t Load Attachment" />
      ) : (
        <Downloading progress={state} />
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

/** A text file (at most 1 MB, SPEC 2.4) in a monospaced, selectable column. */
function TextPage({ attachment }: { attachment: AskAttachmentDto }) {
  const { state, retry } = useDownloadWhen(attachment, true);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const uri = state.status === "ready" ? state.uri : null;
  useEffect(() => {
    if (!uri) return;
    let current = true;
    new File(uri).text().then(
      (value) => {
        if (current) setText(value);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [uri]);
  if (text !== null) {
    return (
      <ScrollView
        contentContainerStyle={styles.text}
        contentInsetAdjustmentBehavior="automatic"
        style={styles.paper}
      >
        <Text selectable style={styles.mono} variant="callout">
          {text}
        </Text>
      </ScrollView>
    );
  }
  return (
    <Centered>
      {state.status === "failed" || failed ? (
        <ErrorState
          onRetry={() => {
            setFailed(false);
            retry();
          }}
          title="Couldn’t Load Attachment"
        />
      ) : state.status === "ready" ? (
        <LoadingState />
      ) : (
        <Downloading progress={state} />
      )}
    </Centered>
  );
}

const styles = StyleSheet.create({
  paper: {
    flex: 1,
    backgroundColor: palette.background,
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
