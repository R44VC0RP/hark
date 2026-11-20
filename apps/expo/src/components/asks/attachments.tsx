import type { AskAttachmentDto } from "@hark/contracts";
import { Directory, File, Paths } from "expo-file-system";
import { type SFSymbol, SymbolView } from "expo-symbols";
import { useRef, useSyncExternalStore } from "react";
import {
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
} from "../../lib/asks";
import { getCookie } from "../../lib/auth";
import { alertFailure } from "../../lib/haptics";
import { spoken } from "../../ui/a11y";
import {
  Cell,
  Chevron,
  Section,
  useLeadingAbove,
  useRowSymbol,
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

export type DownloadState =
  | { status: "idle" }
  | { status: "downloading"; progress: number | null }
  | { status: "ready"; uri: string }
  | { status: "failed" };

const IDLE: DownloadState = { status: "idle" };
const states = new Map<string, DownloadState>();
const inflight = new Map<string, Promise<string>>();
const listeners = new Set<() => void>();

function setState(id: string, state: DownloadState): void {
  states.set(id, state);
  for (const listener of listeners) listener();
}

function cachedFile(attachment: AskAttachmentDto): File {
  return new File(Paths.cache, ASK_CACHE_FOLDER, attachment.id, attachmentFileName(attachment));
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

function stateOf(attachment: AskAttachmentDto): DownloadState {
  const known = states.get(attachment.id);
  if (known && known.status !== "idle") return known;
  const uri = cachedUri(attachment);
  if (!uri) return IDLE;
  const ready: DownloadState = { status: "ready", uri };
  states.set(attachment.id, ready);
  return ready;
}

/**
 * Downloads an attachment (once: callers share a download in progress) and
 * resolves its local file URI. Progress goes to `useAttachmentDownload`.
 */
export function downloadAttachment(attachment: AskAttachmentDto): Promise<string> {
  const ready = stateOf(attachment);
  if (ready.status === "ready") return Promise.resolve(ready.uri);
  const running = inflight.get(attachment.id);
  if (running) return running;
  const path = attachment.path;
  if (!path) return Promise.reject(new Error("This attachment is no longer available."));
  setState(attachment.id, { status: "downloading", progress: 0 });
  let percent = 0;
  const task = (async () => {
    new Directory(Paths.cache, ASK_CACHE_FOLDER, attachment.id).create({
      intermediates: true,
      idempotent: true,
    });
    const cookie = getCookie();
    const file = await File.downloadFileAsync(attachmentUrl(path), cachedFile(attachment), {
      headers: cookie ? { cookie } : {},
      idempotent: true,
      onProgress: ({ bytesWritten, totalBytes }) => {
        const total = totalBytes > 0 ? totalBytes : attachment.size;
        const next = Math.min(99, Math.floor((bytesWritten / total) * 100));
        // Whole percents only: progress events come far more often than that.
        if (next === percent) return;
        percent = next;
        setState(attachment.id, { status: "downloading", progress: next / 100 });
      },
    });
    return file.uri;
  })();
  const shared = task.then(
    (uri) => {
      inflight.delete(attachment.id);
      setState(attachment.id, { status: "ready", uri });
      return uri;
    },
    (error: unknown) => {
      inflight.delete(attachment.id);
      setState(attachment.id, { status: "failed" });
      throw error;
    },
  );
  inflight.set(attachment.id, shared);
  return shared;
}

/** A download's state for this attachment, live. */
export function useAttachmentDownload(attachment: AskAttachmentDto | null): DownloadState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => (attachment ? stateOf(attachment) : IDLE),
  );
}

/** "Downloading… 42%" (SPEC 6.9). */
export function downloadingWords(state: DownloadState): string {
  const percent = state.status === "downloading" && state.progress ? state.progress : 0;
  return `Downloading… ${Math.round(percent * 100)}%`;
}

/** An image attachment as an `Image` source: the downloaded copy, else the API with the cookie. */
export function imageSource(attachment: AskAttachmentDto): ImageSourcePropType | null {
  if (!attachment.path) return null;
  const local = stateOf(attachment);
  if (local.status === "ready") return { uri: local.uri };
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
  try {
    const uri = await downloadAttachment(attachment);
    await Share.share({ url: uri }, anchor ? { anchor } : undefined);
  } catch (error) {
    alertFailure("Couldn’t Share Attachment", error);
  }
}

const TILE = 96;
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
  if (attachments.length === 0) return null;
  return (
    <Section title="Attachments">
      {media.length > 0 ? <MediaStrip media={media} onOpen={onOpen} /> : null}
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

function MediaTile({
  attachment,
  onOpen,
}: {
  attachment: AskAttachmentDto;
  onOpen: (attachment: AskAttachmentDto) => void;
}) {
  const scale = useFontScale();
  // Re-renders once the copy is downloaded, so the tile switches to it.
  useAttachmentDownload(attachment);
  const gone = attachment.path === null;
  const kind = attachment.kind === "video" ? "Video" : "Image";
  const caption = attachment.caption ?? attachment.name;
  const source = attachment.kind === "image" ? imageSource(attachment) : null;
  return (
    <Pressable
      accessibilityHint={gone ? undefined : "Opens full screen"}
      accessibilityLabel={spoken(`${kind}, ${caption}`, gone ? "No Longer Available" : null)}
      accessibilityRole="button"
      accessibilityState={{ disabled: gone }}
      disabled={gone}
      onPress={() => onOpen(attachment)}
      style={({ pressed }) => [styles.tileColumn, pressed && styles.pressed]}
    >
      <View style={styles.tile}>
        {gone ? (
          <SymbolView
            name="exclamationmark.triangle"
            size={Math.round(22 * scale)}
            tintColor={colors.secondaryLabel}
          />
        ) : source ? (
          <Image
            accessibilityIgnoresInvertColors
            resizeMode="cover"
            source={source}
            style={styles.tileImage}
          />
        ) : (
          <SymbolView name="play.fill" size={28} tintColor={colors.secondaryLabel} />
        )}
      </View>
      {/* A file name is one word: one line, cut in the middle as Files does. */}
      <Text
        color="secondaryLabel"
        ellipsizeMode={gone || /\s/.test(caption) ? "tail" : "middle"}
        numberOfLines={gone || /\s/.test(caption) ? 2 : 1}
        style={styles.tileCaption}
        variant="footnote"
      >
        {gone ? "No Longer Available" : caption}
      </Text>
    </Pressable>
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
  const download = useAttachmentDownload(attachment);
  const anchor = useRef<View>(null);
  const gone = attachment.path === null;
  const previewable = attachment.kind === "pdf" || attachment.kind === "text";
  const title = attachment.caption ?? attachment.name;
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
        <Text numberOfLines={2} variant="body">
          {title}
        </Text>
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
  tileImage: {
    width: TILE,
    height: TILE,
  },
  tileCaption: {
    width: TILE,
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
