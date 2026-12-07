import type { AskAttachmentDto } from "@hark/contracts";
import { Directory, File, Paths } from "expo-file-system";
import { type SFSymbol, SymbolView } from "expo-symbols";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Alert,
  findNodeHandle,
  Image,
  type ImageSourcePropType,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  View,
} from "react-native";
import { attachmentUrl } from "../../lib/api";
import {
  ASK_CACHE_FOLDER,
  attachmentFileName,
  attachmentKindWord,
  formatFileSize,
  isMedia,
  readableText,
} from "../../lib/asks";
import { getCookie } from "../../lib/auth";
import { alertFailure, haptic } from "../../lib/haptics";
import { useLayout } from "../../lib/layout";
import { spoken } from "../../ui/a11y";
import {
  Cell,
  Chevron,
  Section,
  useBreakable,
  useLeadingAbove,
  useRowSymbol,
  useStackedRows,
  useTextMeasure,
} from "../../ui/list";
import { Text, useFontScale } from "../../ui/text";
import { colors, metrics, radius, space } from "../../ui/tokens";

/**
 * An ask's attachments (SPEC 6.2 item 3, 6.3): downloaded once with the
 * session cookie into the cache (`Paths.cache/asks/<attachmentId>/<name>`),
 * reused while they are there, and emptied on sign-out
 * (`clearInteractionResponses`). The name is the agent's, so it is made safe
 * first (`attachmentFileName`); what a file is comes from the type the
 * server sniffed, never from its name.
 */

/** Why a download didn't finish, in words a person can act on (AR1-09). */
export type DownloadFailure =
  | "gone"
  | "busy"
  | "unavailable"
  | "network"
  | "stalled"
  | "canceled"
  | "other";

export type DownloadState =
  | { status: "idle" }
  | { status: "downloading"; progress: number | null }
  | { status: "ready"; uri: string }
  | { status: "failed"; reason: DownloadFailure };

/** What each failure says; every one but "gone" offers Try Again. */
export const FAILURE_WORDS: Record<DownloadFailure, { title: string; message: string }> = {
  gone: { title: "No Longer Available", message: "It was deleted from the server." },
  // A 429 is the server's concurrent or daily limit; its Retry-After doesn't reach the app.
  busy: {
    title: "Download Limit Reached",
    message: "Sidetone can’t download more attachments right now. Try again later.",
  },
  unavailable: {
    // "Right Now" kept together, so the title never ends on an orphan.
    title: "Attachments Aren’t Available Right\u00A0Now",
    message: "Try again in a little while.",
  },
  network: { title: "Couldn’t Download", message: "Check your connection, then try again." },
  stalled: { title: "Download Stopped", message: "No data arrived for a while. Try again." },
  canceled: { title: "Download Canceled", message: "Download it again when you’re ready." },
  other: { title: "Couldn’t Load Attachment", message: "Try again." },
};

/** Downloads at once: a sheet with ten attachments queues them two by two. */
const MAX_DOWNLOADS = 2;
/** A download that gets no data for this long stops, so no spinner runs forever. */
const STALL_MS = 30_000;

const IDLE: DownloadState = { status: "idle" };
const states = new Map<string, DownloadState>();
const inflight = new Map<string, Promise<string>>();
const aborts = new Map<
  string,
  { controller: AbortController; reason: DownloadFailure | null; reset: boolean }
>();
const listeners = new Set<() => void>();
let running = 0;
const waiting: (() => void)[] = [];

async function inSlot<T>(run: () => Promise<T>): Promise<T> {
  if (running >= MAX_DOWNLOADS) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await run();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

/** What went wrong, from expo-file-system's error ("… status 410 …") or the network. */
export function downloadFailure(error: unknown): DownloadFailure {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  const status = Number(/\bstatus:? ?(\d{3})\b/i.exec(text)?.[1] ?? 0);
  if (status === 404 || status === 410) return "gone";
  if (status === 429) return "busy";
  if (status === 503 || status === 502 || status === 504) return "unavailable";
  if (/offline|network|connection|timed out|NSURLErrorDomain|could not connect/i.test(text)) {
    return "network";
  }
  return "other";
}

/**
 * Stops a download in progress or waiting for a slot. The person's Cancel
 * leaves it canceled (with Try Again); `reset` (its sheet closed) leaves it
 * as if it never started, so the sheet downloads it again when it reopens.
 */
export function cancelDownload(id: string, { reset = false }: { reset?: boolean } = {}): void {
  const entry = aborts.get(id);
  if (!entry) return;
  entry.reason = "canceled";
  entry.reset = reset;
  entry.controller.abort();
}

function setState(id: string, state: DownloadState): void {
  if (state === IDLE) {
    if (!states.has(id)) return;
    states.delete(id);
  } else {
    states.set(id, state);
  }
  for (const listener of listeners) listener();
}

function subscribeDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function cachedFile(attachment: AskAttachmentDto): File {
  return new File(Paths.cache, ASK_CACHE_FOLDER, attachment.id, attachmentFileName(attachment));
}

/** True when a previously downloaded cache file is still on disk (e.g. not wiped on sign-out). */
function hasCachedFile(uri: string): boolean {
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** The downloaded copy, when there is a complete one. */
function cachedUri(attachment: AskAttachmentDto): string | null {
  try {
    const file = cachedFile(attachment);
    return file.exists && file.size === attachment.size ? file.uri : null;
  } catch {
    return null;
  }
}

/**
 * Reconciles the in-memory map against the cache directory. Call only outside
 * render (effects and imperative download/share actions) so `getSnapshot`
 * never performs synchronous JSI disk stats or mutates `states`.
 */
function stateOf(attachment: AskAttachmentDto): DownloadState {
  const known = states.get(attachment.id);
  if (known) {
    if (known.status === "ready") {
      if (hasCachedFile(known.uri)) return known;
      setState(attachment.id, IDLE);
      return IDLE;
    }
    if (known.status !== "idle") return known;
  }
  const uri = cachedUri(attachment);
  if (!uri) return IDLE;
  const ready: DownloadState = { status: "ready", uri };
  setState(attachment.id, ready);
  return ready;
}

/**
 * Downloads an attachment (once: callers share a download in progress) and
 * resolves its local file URI. Progress goes to `useAttachmentDownload`.
 */
export function downloadAttachment(attachment: AskAttachmentDto): Promise<string> {
  const ready = stateOf(attachment);
  if (ready.status === "ready") return Promise.resolve(ready.uri);
  const current = inflight.get(attachment.id);
  if (current) return current;
  const path = attachment.path;
  if (!path) {
    setState(attachment.id, { status: "failed", reason: "gone" });
    return Promise.reject(new Error("This attachment is no longer available."));
  }
  setState(attachment.id, { status: "downloading", progress: 0 });
  const entry = {
    controller: new AbortController(),
    reason: null as DownloadFailure | null,
    reset: false,
  };
  aborts.set(attachment.id, entry);
  let percent = 0;
  const task = inSlot(async () => {
    if (entry.controller.signal.aborted) throw new Error("canceled");
    new Directory(Paths.cache, ASK_CACHE_FOLDER, attachment.id).create({
      intermediates: true,
      idempotent: true,
    });
    let stall: ReturnType<typeof setTimeout> | undefined;
    const watch = () => {
      clearTimeout(stall);
      stall = setTimeout(() => {
        entry.reason = "stalled";
        entry.controller.abort();
      }, STALL_MS);
    };
    watch();
    try {
      const cookie = getCookie();
      const file = await File.downloadFileAsync(attachmentUrl(path), cachedFile(attachment), {
        headers: cookie ? { cookie } : {},
        idempotent: true,
        signal: entry.controller.signal,
        onProgress: ({ bytesWritten, totalBytes }) => {
          watch();
          const total = totalBytes > 0 ? totalBytes : attachment.size;
          const next = Math.min(99, Math.floor((bytesWritten / total) * 100));
          // Whole percents only: progress events come far more often than that.
          if (next === percent) return;
          percent = next;
          setState(attachment.id, { status: "downloading", progress: next / 100 });
        },
      });
      return file.uri;
    } finally {
      clearTimeout(stall);
    }
  });
  const shared = task.then(
    (uri) => {
      inflight.delete(attachment.id);
      aborts.delete(attachment.id);
      setState(attachment.id, { status: "ready", uri });
      return uri;
    },
    (error: unknown) => {
      inflight.delete(attachment.id);
      aborts.delete(attachment.id);
      try {
        // A partial file must not pass for the attachment next time.
        const partial = cachedFile(attachment);
        if (partial.exists) partial.delete();
      } catch {
        // Nothing to clean up.
      }
      setState(
        attachment.id,
        entry.reset ? IDLE : { status: "failed", reason: entry.reason ?? downloadFailure(error) },
      );
      throw error;
    },
  );
  inflight.set(attachment.id, shared);
  return shared;
}

/** A download's state for this attachment, live. */
export function useAttachmentDownload(attachment: AskAttachmentDto | null): DownloadState {
  const id = attachment?.id ?? null;
  const name = attachment?.name ?? null;
  const contentType = attachment?.contentType ?? null;
  const size = attachment?.size ?? null;
  const attachmentRef = useRef(attachment);
  attachmentRef.current = attachment;
  const state = useSyncExternalStore(subscribeDownloads, () =>
    id ? (states.get(id) ?? IDLE) : IDLE,
  );
  useEffect(() => {
    const current = attachmentRef.current;
    if (
      !current ||
      current.id !== id ||
      current.name !== name ||
      current.contentType !== contentType ||
      current.size !== size
    ) {
      return;
    }
    stateOf(current);
  }, [contentType, id, name, size]);
  return state;
}

/** "Downloading… 42%" (SPEC 6.9). */
export function downloadingWords(state: DownloadState): string {
  const percent = state.status === "downloading" && state.progress ? state.progress : 0;
  return `Downloading… ${Math.round(percent * 100)}%`;
}

/** An image attachment as an `Image` source: the downloaded copy, else the API with the cookie. */
export function imageSource(attachment: AskAttachmentDto): ImageSourcePropType | null {
  if (!attachment.path) return null;
  const local = states.get(attachment.id);
  if (local?.status === "ready" && hasCachedFile(local.uri)) return { uri: local.uri };
  const cookie = getCookie();
  return { uri: attachmentUrl(attachment.path), headers: cookie ? { cookie } : {} };
}

/**
 * Downloads if needed, then the system share sheet with the file itself
 * (Save to Files, AirDrop, Open in…). `anchor` points the iPad popover at
 * what was tapped.
 */
export async function shareAttachment(
  attachment: AskAttachmentDto,
  anchor?: number | null,
): Promise<void> {
  let uri: string;
  try {
    uri = await downloadAttachment(attachment);
  } catch (error) {
    // The server's or the network's reason in plain words, never an exception (AR1-09).
    const state = stateOf(attachment);
    const words = FAILURE_WORDS[state.status === "failed" ? state.reason : downloadFailure(error)];
    haptic.error();
    Alert.alert(words.title, words.message);
    return;
  }
  try {
    await Share.share({ url: uri }, anchor ? { anchor } : undefined);
  } catch (error) {
    alertFailure("Couldn’t Share Attachment", error);
  }
}

const TILE = 96;
/** Regular widths: a phone screenshot is readable at this size (AV-16). */
const TILE_REGULAR = 160;
/** A media row's thumbnail at accessibility sizes. */
const THUMBNAIL = 72;
const TILE_RADIUS = radius.inner(space.m);

const FILE_SYMBOLS: Record<AskAttachmentDto["kind"], SFSymbol> = {
  pdf: "doc.richtext",
  text: "doc.text",
  file: "doc",
  image: "photo",
  video: "film",
};

/**
 * The "Attachments" section: images and videos as a strip of tiles, then a
 * row per PDF, text file or other file. Media and PDFs and text open the
 * viewer; other files download and open the share sheet.
 */
export function AttachmentsSection({
  attachments,
  onOpen,
}: {
  attachments: readonly AskAttachmentDto[];
  onOpen: (attachment: AskAttachmentDto) => void;
}) {
  const media = attachments.filter(isMedia);
  const files = attachments.filter((attachment) => !isMedia(attachment));
  // When the sheet (and the viewer over it) closes, its downloads stop (AR1-10).
  const ids = attachments.map((attachment) => attachment.id).join(",");
  useEffect(
    () => () => {
      for (const id of ids.split(",")) if (id) cancelDownload(id, { reset: true });
    },
    [ids],
  );
  // At accessibility sizes a 96-pt tile can't hold its caption (AV-15):
  // media become rows with a thumbnail, like the file rows.
  const stacked = useStackedRows();
  if (attachments.length === 0) return null;
  return (
    <Section title="Attachments">
      {stacked
        ? media.map((attachment) => (
            <MediaRow attachment={attachment} key={attachment.id} onOpen={onOpen} />
          ))
        : null}
      {media.length > 0 && !stacked ? <MediaStrip media={media} onOpen={onOpen} /> : null}
      {files.map((attachment) => (
        <FileRow attachment={attachment} key={attachment.id} onOpen={onOpen} />
      ))}
    </Section>
  );
}

function MediaStrip({
  media,
  onOpen,
}: {
  media: readonly AskAttachmentDto[];
  onOpen: (attachment: AskAttachmentDto) => void;
}) {
  return (
    <Cell style={styles.stripCell}>
      <ScrollView
        contentContainerStyle={styles.strip}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.stripScroll}
      >
        {media.map((attachment) => (
          <MediaTile attachment={attachment} key={attachment.id} onOpen={onOpen} />
        ))}
      </ScrollView>
    </Cell>
  );
}

/**
 * A media attachment's picture for a tile or a row: an image downloads with
 * the others (two at a time, never ten requests at once), once per view
 * shown, so a failure isn't retried in a loop but a reopened sheet tries
 * again (a limit or an outage may have passed). A file that won't decode
 * counts as failed (AR1-09).
 */
function useMediaPicture(attachment: AskAttachmentDto) {
  const download = useAttachmentDownload(attachment);
  const image = attachment.kind === "image";
  const [brokenUri, setBrokenUri] = useState<string | null>(null);
  // The id is the identity: a re-render with a new object for the same file changes nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per file shown, by id
  useEffect(() => {
    if (!image) return;
    const now = stateOf(attachment);
    if (now.status === "idle" || (now.status === "failed" && now.reason !== "gone")) {
      void downloadAttachment(attachment).catch(() => {});
    }
  }, [attachment.id, image]);
  const ready = download.status === "ready" ? download.uri : null;
  useEffect(() => {
    if (!ready) setBrokenUri(null);
  }, [ready]);
  const gone =
    attachment.path === null || (download.status === "failed" && download.reason === "gone");
  const failed = !gone && (download.status === "failed" || (ready !== null && brokenUri === ready));
  return {
    image,
    gone,
    failed,
    source: image && ready && !failed ? { uri: ready } : null,
    onError: () => {
      if (ready && !hasCachedFile(ready)) {
        stateOf(attachment);
        void downloadAttachment(attachment).catch(() => {});
        return;
      }
      setBrokenUri(ready);
    },
  };
}

function MediaTile({
  attachment,
  onOpen,
}: {
  attachment: AskAttachmentDto;
  onOpen: (attachment: AskAttachmentDto) => void;
}) {
  const scale = useFontScale();
  const { regular } = useLayout();
  const size = regular ? TILE_REGULAR : TILE;
  const { image, gone, failed, source, onError } = useMediaPicture(attachment);
  const kind = attachment.kind === "video" ? "Video" : "Image";
  const caption = readableText(attachment.caption ?? attachment.name);
  const detail = attachment.kind === "video" ? formatFileSize(attachment.size) : null;
  return (
    <Pressable
      accessibilityHint={gone ? undefined : "Opens full screen"}
      accessibilityLabel={spoken(
        `${kind}, ${caption}`,
        detail,
        gone ? "No Longer Available" : failed ? "Couldn’t show it" : null,
      )}
      accessibilityRole="button"
      accessibilityState={{ disabled: gone }}
      disabled={gone}
      onPress={() => onOpen(attachment)}
      style={({ pressed }) => [styles.tileColumn, { width: size }, pressed && styles.pressed]}
    >
      <View style={[styles.tile, { width: size, height: size }]}>
        <MediaPicture
          failed={gone || failed}
          image={image}
          onError={onError}
          size={size}
          source={source}
          symbolSize={Math.round(22 * scale)}
        />
      </View>
      {/* A file name is one word: one line, cut in the middle as Files does. */}
      <Text
        color="secondaryLabel"
        ellipsizeMode={gone || /\s/.test(caption) ? "tail" : "middle"}
        numberOfLines={gone || /\s/.test(caption) ? 2 : 1}
        variant="footnote"
      >
        {gone ? "No Longer Available" : caption}
      </Text>
      {detail && !gone ? (
        <Text color="tertiaryLabel" numberOfLines={1} tabular variant="caption1">
          {detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** What a tile or a row's thumbnail draws: the picture, a placeholder, or a warning. */
function MediaPicture({
  source,
  image,
  failed,
  size,
  symbolSize,
  onError,
}: {
  source: { uri: string } | null;
  image: boolean;
  failed: boolean;
  size: number;
  symbolSize: number;
  onError: () => void;
}) {
  if (failed) {
    return (
      <SymbolView
        name="exclamationmark.triangle"
        size={symbolSize}
        tintColor={colors.secondaryLabel}
      />
    );
  }
  if (source) {
    return (
      <Image
        accessibilityIgnoresInvertColors
        onError={onError}
        resizeMode="cover"
        source={source}
        style={{ width: size, height: size }}
      />
    );
  }
  return image ? (
    <SymbolView name="photo" size={symbolSize} tintColor={colors.tertiaryLabel} />
  ) : (
    <SymbolView name="play.fill" size={symbolSize} tintColor={colors.secondaryLabel} />
  );
}

/** A media attachment at accessibility sizes: a thumbnail, then its whole title (AV-15). */
function MediaRow({
  attachment,
  onOpen,
}: {
  attachment: AskAttachmentDto;
  onOpen: (attachment: AskAttachmentDto) => void;
}) {
  const above = useLeadingAbove();
  const measure = useTextMeasure();
  const breakable = useBreakable();
  const { image, gone, failed, source, onError } = useMediaPicture(attachment);
  const kindWord = attachment.kind === "video" ? "Video" : "Image";
  const title = readableText(attachment.caption ?? attachment.name);
  const size = formatFileSize(attachment.size);
  const subtitle = gone ? "No Longer Available" : `${size} · ${kindWord}`;
  const thumbnail = (
    <View
      style={[
        styles.tile,
        { width: THUMBNAIL, height: THUMBNAIL },
        above ? styles.leadingAbove : null,
      ]}
    >
      <MediaPicture
        failed={gone || failed}
        image={image}
        onError={onError}
        size={THUMBNAIL}
        source={source}
        symbolSize={28}
      />
    </View>
  );
  return (
    <Cell
      accessibilityHint={gone ? undefined : "Opens full screen"}
      accessibilityLabel={spoken(
        `${kindWord}, ${title}, ${size}`,
        gone ? "No Longer Available" : failed ? "Couldn’t show it" : null,
      )}
      accessibilityState={{ disabled: gone }}
      accessible
      disabled={gone}
      minHeight={metrics.rowMinHeightSubtitle}
      onPress={gone ? undefined : () => onOpen(attachment)}
      separatorInset={
        metrics.rowPaddingHorizontal + (above ? 0 : THUMBNAIL + metrics.rowAccessoryGap)
      }
    >
      {above ? null : thumbnail}
      <View style={[styles.copy, measure]}>
        {above ? thumbnail : null}
        <Text variant="body">{breakable(title)}</Text>
        <Text color="secondaryLabel" tabular variant="subheadline">
          {subtitle}
        </Text>
      </View>
      {gone ? null : <Chevron />}
    </Cell>
  );
}

function FileRow({
  attachment,
  onOpen,
}: {
  attachment: AskAttachmentDto;
  onOpen: (attachment: AskAttachmentDto) => void;
}) {
  const above = useLeadingAbove();
  const measure = useTextMeasure();
  const symbol = useRowSymbol();
  const breakable = useBreakable();
  const download = useAttachmentDownload(attachment);
  const anchor = useRef<View>(null);
  const gone =
    attachment.path === null || (download.status === "failed" && download.reason === "gone");
  const previewable = attachment.kind === "pdf" || attachment.kind === "text";
  const title = readableText(attachment.caption ?? attachment.name);
  const kindWord = attachmentKindWord(attachment.kind);
  const size = formatFileSize(attachment.size);
  const subtitle = gone
    ? "No Longer Available"
    : download.status === "downloading" && !previewable
      ? downloadingWords(download)
      : `${size} · ${kindWord}`;
  const open = gone
    ? undefined
    : previewable
      ? () => onOpen(attachment)
      : () => void shareAttachment(attachment, findNodeHandle(anchor.current));
  const leading = (
    <View style={above ? styles.leadingAbove : [styles.leading, { width: symbol.column }]}>
      <SymbolView
        name={FILE_SYMBOLS[attachment.kind]}
        size={symbol.size}
        tintColor={gone ? colors.secondaryLabel : colors.accent}
      />
    </View>
  );
  return (
    <Cell
      accessibilityHint={
        gone
          ? undefined
          : previewable
            ? "Opens full screen"
            : "Downloads it and opens the share sheet"
      }
      // The row's own title (caption, else name) so the spoken name contains
      // the visible one (Voice Control, WCAG 2.5.3), as the tiles do.
      accessibilityLabel={spoken(`${title}, ${size}, ${kindWord}`, gone ? subtitle : null)}
      accessibilityState={{ disabled: gone }}
      accessible
      disabled={gone}
      minHeight={metrics.rowMinHeightSubtitle}
      onPress={open}
      ref={anchor}
      separatorInset={
        metrics.rowPaddingHorizontal + (above ? 0 : symbol.column + metrics.rowAccessoryGap)
      }
    >
      {above ? null : leading}
      <View style={[styles.copy, measure]}>
        {above ? leading : null}
        {/* The whole title: no truncated titles (DESIGN 3.10, AV-15). */}
        <Text variant="body">{breakable(title)}</Text>
        <Text color="secondaryLabel" numberOfLines={1} tabular variant="subheadline">
          {subtitle}
        </Text>
      </View>
      {gone ? null : previewable ? (
        <Chevron />
      ) : (
        <SymbolView name="square.and.arrow.up" size={17} tintColor={colors.placeholder} />
      )}
    </Cell>
  );
}

const styles = StyleSheet.create({
  stripCell: {
    paddingHorizontal: 0,
    paddingVertical: space.s,
  },
  stripScroll: {
    flexGrow: 1,
  },
  strip: {
    gap: space.s,
    paddingHorizontal: space.m,
  },
  tileColumn: {
    width: TILE,
    gap: space.xs,
  },
  pressed: {
    opacity: 0.6,
  },
  tile: {
    width: TILE,
    height: TILE,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: TILE_RADIUS,
    borderCurve: "continuous",
    backgroundColor: colors.fill,
  },
  leading: {
    alignItems: "center",
    justifyContent: "center",
  },
  leadingAbove: {
    alignSelf: "flex-start",
    marginBottom: space.xxs,
  },
  copy: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
});
