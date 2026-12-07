import type { InboxNotificationDetailDto } from "@hark/contracts";
import * as Device from "expo-device";
import {
  Redirect,
  Stack,
  useIsFocused,
  useIsPreview,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { type SFSymbol, SymbolView } from "expo-symbols";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ColorValue, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { AppIcon } from "../../../../src/components/app-icon";
import { api, classifyNotificationDetailFailure } from "../../../../src/lib/api";
import { changeUnreadCount } from "../../../../src/lib/app-directory";
import { useSession } from "../../../../src/lib/auth";
import { formatAgo, formatDateTime } from "../../../../src/lib/dates";
import { alertFailure } from "../../../../src/lib/haptics";
import {
  linkDestinationLabel,
  linkifyBody,
  openBodyLink,
  openTopLevelDestination,
} from "../../../../src/lib/inbox-body";
import { previewNotificationDetail } from "../../../../src/lib/inbox-preview";
import { openWebApp } from "../../../../src/lib/navigation";
import { spoken } from "../../../../src/ui/a11y";
import { SourceAvatar } from "../../../../src/ui/avatar";
import { Button } from "../../../../src/ui/button";
import {
  EmptyState,
  ErrorState,
  isNetworkError,
  LoadingState,
} from "../../../../src/ui/empty-state";
import { Cell, List, Section, useStackedRows } from "../../../../src/ui/list";
import { Text, useFontScale } from "../../../../src/ui/text";
import { colors, metrics, space } from "../../../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
const NO_TITLE = { title: "" };

type Failure = "not_found" | "network" | "other";

/**
 * One notification (DESIGN.md 5.7), read like a message: who sent it and
 * when, the title, the body on a card (technical blocks in monospace) with
 * tappable links, a one-line strip of its details and link, then the web app
 * it opens. Opening it marks it read, except
 * while it is only previewed from a project row (touch and hold).
 */
export default function NotificationDetailScreen() {
  const { data: session, isPending: sessionPending } = useSession();
  const userId = session?.user.id ?? null;
  const router = useRouter();
  const previewed = useIsPreview();
  // A touch-and-hold preview also prefetches this screen as a hidden,
  // unfocused route; only the screen people actually opened marks read.
  const focused = useIsFocused();
  // At accessibility sizes the 680-pt column leaves about 30 characters a
  // line on iPad, so the text uses the full width (as the Inbox does).
  const wide = useStackedRows();
  const params = useLocalSearchParams<{ id: string }>();
  const compositeId = typeof params.id === "string" ? params.id : "";

  const [notification, setNotification] = useState<InboxNotificationDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [togglingRead, setTogglingRead] = useState(false);
  // Opening marks read once per notification; toggling it back to unread
  // here must stick. Keyed by ID: a deep link can reuse this screen for
  // another notification (checked in the simulator).
  const markedOnOpen = useRef<string | null>(null);
  // A copy prefetched by a touch-and-hold preview loads while hidden and is
  // the screen a later tap opens; by then its read state may have changed
  // (the row's own Mark as Unread), so it reloads when it comes into view.
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const loadedHidden = useRef(false);
  const loadToken = useRef(0);
  const readMutationToken = useRef(0);

  const load = useCallback(async () => {
    const token = ++loadToken.current;
    if (simulatorPreview) {
      setNotification(previewNotificationDetail(compositeId));
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailure(null);
    try {
      const result = await api.getInboxNotification(compositeId);
      if (token !== loadToken.current) return;
      loadedHidden.current = !focusedRef.current;
      setNotification(result.notification);
    } catch (error) {
      if (token !== loadToken.current) return;
      const kind = classifyNotificationDetailFailure(error);
      if (kind === "not_found") {
        // A modern server confirmed the notification is gone.
        setFailure("not_found");
      } else if (kind === "unsupported_server") {
        // Old or self-hosted servers have no detail route; a push tap lands
        // here anyway, so return to the legacy inbox instead of a dead end.
        router.replace("/inbox");
        return;
      } else {
        setFailure(isNetworkError(error) ? "network" : "other");
      }
    } finally {
      if (token === loadToken.current) setLoading(false);
    }
  }, [compositeId, router]);

  useEffect(() => {
    if (!userId && !simulatorPreview) return;
    // Never show the previous notification while another one loads.
    setNotification((current) => (current && current.id !== compositeId ? null : current));
    void load();
  }, [compositeId, load, userId]);

  useEffect(() => {
    if (!focused || previewed || !loadedHidden.current) return;
    loadedHidden.current = false;
    void load();
  }, [focused, load, previewed]);

  // Mark read only after the full content loaded, and never while the screen
  // is a touch-and-hold preview or its prefetched copy (it may never be
  // opened). A preview that is tapped open becomes this same screen, focused,
  // so this runs then. Optimistic, so the bar button and State row read
  // "read" from the first frame instead of flipping a moment later (a layout
  // effect: the change lands before the loaded content is drawn).
  const unreadOnArrival = notification?.id === compositeId && notification.readAt === null;
  useLayoutEffect(() => {
    if (previewed || !focused || !unreadOnArrival || markedOnOpen.current === compositeId) return;
    if (simulatorPreview) return;
    markedOnOpen.current = compositeId;
    const token = ++readMutationToken.current;
    const sameNotification = (current: InboxNotificationDetailDto | null) =>
      current !== null && current.id === compositeId;
    setNotification((current) =>
      sameNotification(current) && current
        ? { ...current, readAt: new Date().toISOString() }
        : current,
    );
    void changeUnreadCount(-1, api.markNotificationRead(compositeId))
      .then((marked) => {
        if (token !== readMutationToken.current) return;
        setNotification((current) =>
          sameNotification(current) && current ? { ...current, readAt: marked.readAt } : current,
        );
      })
      .catch(() => {
        if (token !== readMutationToken.current) return;
        // It stays unread; the next open retries (not this one, so a failing
        // server is never asked in a loop).
        setNotification((current) =>
          sameNotification(current) && current ? { ...current, readAt: null } : current,
        );
      });
  }, [compositeId, focused, previewed, unreadOnArrival]);

  const toggleRead = async () => {
    if (!notification || togglingRead) return;
    const targetId = notification.id;
    const markRead = notification.readAt === null;
    // Whatever happens next is the person's choice, not the automatic mark.
    markedOnOpen.current = targetId;
    const token = ++readMutationToken.current;
    setTogglingRead(true);
    try {
      if (markRead) {
        const marked = simulatorPreview
          ? { readAt: new Date().toISOString() }
          : await changeUnreadCount(-1, api.markNotificationRead(targetId));
        if (token !== readMutationToken.current) return;
        setNotification((current) =>
          current && current.id === targetId ? { ...current, readAt: marked.readAt } : current,
        );
      } else {
        if (!simulatorPreview) {
          await changeUnreadCount(1, api.markNotificationUnread(targetId));
        }
        if (token !== readMutationToken.current) return;
        setNotification((current) =>
          current && current.id === targetId ? { ...current, readAt: null } : current,
        );
      }
    } catch (error) {
      if (token === readMutationToken.current) {
        alertFailure("Couldn’t Update Notification", error);
      }
    } finally {
      setTogglingRead(false);
    }
  };

  if (!sessionPending && !session && !simulatorPreview) return <Redirect href="/" />;

  const read = notification?.readAt != null;

  return (
    <>
      {/* A preview has no header; its navigation object must not be touched. */}
      {previewed ? null : <Stack.Screen options={NO_TITLE} />}
      {/*
        Present and enabled from the first frame, so it slides in with the
        push instead of changing after it. While loading it reads "Mark as
        Unread" (opening a notification marks it read) and a tap does nothing.
      */}
      {previewed ? null : (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            disabled={togglingRead}
            hidden={!notification && !loading}
            onPress={() => void toggleRead()}
          >
            {notification && !read ? "Mark as Read" : "Mark as Unread"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      )}
      <List reading={!wide}>
        {notification ? (
          <NotificationContent notification={notification} />
        ) : loading ? (
          <LoadingState />
        ) : failure === "not_found" ? (
          <EmptyState
            message="It was removed or it expired."
            symbol="tray"
            title="Notification Unavailable"
          />
        ) : (
          <ErrorState
            network={failure === "network"}
            onRetry={() => void load()}
            title="Couldn’t Load Notification"
          />
        )}
      </List>
    </>
  );
}

function NotificationContent({ notification }: { notification: InboxNotificationDetailDto }) {
  const { app, url } = notification;
  const received = formatDateTime(notification.createdAt);
  const ago = formatAgo(notification.createdAt);
  // "Fieldnotes Shop · Fieldnotes Shop" says nothing twice (same rule as the Inbox).
  const projectName =
    notification.projectName &&
    notification.projectName.toLowerCase() !== notification.sourceName.toLowerCase()
      ? notification.projectName
      : null;
  return (
    <>
      <View
        accessibilityLabel={spoken(
          projectName ? `${notification.sourceName}, ${projectName}` : notification.sourceName,
          received,
        )}
        accessible
        style={styles.source}
      >
        <SourceAvatar name={notification.sourceName} size={28} url={notification.sourceImageUrl} />
        <Text
          color="secondaryLabel"
          numberOfLines={1}
          style={styles.sourceName}
          variant="subheadline"
        >
          <Text variant="subheadline" weight="600">
            {notification.sourceName}
          </Text>
          {projectName ? ` · ${projectName}` : ""}
        </Text>
        <Text color="tertiaryLabel" tabular variant="footnote">
          {ago}
        </Text>
      </View>
      <Text
        accessibilityRole="header"
        selectable
        style={styles.title}
        variant="title3"
        weight="600"
      >
        {notification.title}
      </Text>
      {notification.body ? <BodyCard body={notification.body} /> : null}

      <MetadataStrip
        received={received}
        status={notification.status}
        read={notification.readAt != null}
        url={app ? null : url}
      />

      {app ? (
        <Section footer="Signs you in with Sidetone. No password needed.">
          <Cell style={styles.appCell}>
            <View
              accessibilityLabel={spoken(app.name, appDestinationLabel(app.origin, url))}
              accessible
              style={styles.appIdentity}
            >
              <AppIcon iconUrl={app.iconUrl} name={app.name} size={44} />
              <View style={styles.appCopy}>
                <Text variant="headline">{app.name}</Text>
                <Text color="secondaryLabel" variant="footnote">
                  {appDestinationLabel(app.origin, url)}
                </Text>
              </View>
            </View>
            <Button
              accessibilityHint="Opens the app signed in with Sidetone"
              onPress={() => openWebApp(app.id, url ?? undefined)}
              size="large"
              title={`Open ${app.name}`}
              variant="prominent"
            />
          </Cell>
        </Section>
      ) : null}
    </>
  );
}

/**
 * One wrappable line under the body instead of a Details section and a
 * full-width Open Link row: when it arrived, its delivery, its read state,
 * and a compact pill to the link it opens.
 */
function MetadataStrip({
  received,
  status,
  read,
  url,
}: {
  received: string;
  status: string | null;
  read: boolean;
  url: string | null;
}) {
  const scale = useFontScale();
  const delivery = status ? deliveryStyle(status) : null;
  const destination = url ? (linkDestinationLabel(url) ?? "Open Link") : null;
  return (
    <View style={styles.meta}>
      <MetaItem
        accessibilityLabel={`Received ${received}`}
        label={received}
        scale={scale}
        selectable
        symbol="clock"
      />
      {delivery && status ? (
        <MetaItem
          accessibilityLabel={`Delivery: ${statusLabel(status)}`}
          label={statusLabel(status)}
          scale={scale}
          symbol={delivery.symbol}
          tint={delivery.tint}
        />
      ) : null}
      <MetaItem
        label={read ? "Read" : "Unread"}
        scale={scale}
        symbol={read ? "envelope.open" : "circle.fill"}
        symbolSize={read ? undefined : 7}
        tint={read ? undefined : colors.accent}
      />
      {url && destination ? (
        <Pressable
          accessibilityHint="Opens in Safari or the app it belongs to"
          accessibilityLabel={`Open Link, ${destination}`}
          accessibilityRole="link"
          // A 28-pt pill with a 44-pt hit target.
          hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
          onPress={() => void openTopLevelDestination(url)}
          style={({ pressed }) => [styles.linkPill, pressed && styles.linkPillPressed]}
        >
          <SymbolView
            name="arrow.up.right"
            size={11 * scale}
            tintColor={colors.accent}
            weight="semibold"
          />
          <Text
            color="accent"
            maxFontSizeMultiplier={1.3}
            numberOfLines={1}
            style={styles.linkPillText}
            variant="footnote"
            weight="600"
          >
            {destination}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function MetaItem({
  symbol,
  label,
  tint,
  symbolSize = 12,
  scale,
  selectable,
  accessibilityLabel,
}: {
  symbol: SFSymbol;
  label: string;
  tint?: ColorValue;
  symbolSize?: number;
  scale: number;
  selectable?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <View accessibilityLabel={accessibilityLabel ?? label} accessible style={styles.metaItem}>
      <SymbolView
        name={symbol}
        size={symbolSize * scale}
        tintColor={tint ?? colors.placeholder}
        weight="medium"
      />
      <Text color="secondaryLabel" selectable={selectable} tabular variant="footnote">
        {label}
      </Text>
    </View>
  );
}

type BodyBlock =
  | { kind: "prose"; text: string }
  /** `wrap`: key/value context reads better wrapped; code and traces scroll. */
  | { kind: "code"; text: string; label?: string; wrap: boolean };

const FENCE = /```[^\n]*\n?([\s\S]*?)(?:```|$)/g;
const KEY_VALUE_LINE = /^\s*[A-Za-z][\w .()/-]{0,30}:\s+\S/;
const LABEL_LINE = /^\s*[A-Z][\w .()/-]{0,30}:\s*$/;
const TRACE_LINE = /^\s+at\s|^\s*File ".*", line \d+|^Traceback \(|^\s*#\d+\s/;

/** A paragraph that is data, not prose: JSON, a stack trace, or `Key: value` lines. */
function technicalParagraph(paragraph: string): BodyBlock | null {
  const trimmed = paragraph.trim();
  const lines = trimmed.split("\n");
  const first = lines[0] ?? "";
  // "Context:" on its own line heads the block that follows it.
  if (lines.length > 1 && LABEL_LINE.test(first)) {
    const rest = lines.slice(1).join("\n");
    const inner = technicalParagraph(rest);
    return {
      kind: "code",
      label: first.trim().replace(/:$/, ""),
      text: rest,
      wrap: inner?.kind === "code" ? inner.wrap : true,
    };
  }
  if (/^[[{][\s\S]*[\]}]$/.test(trimmed) && lines.length > 1) {
    return { kind: "code", text: trimmed, wrap: false };
  }
  if (lines.some((line) => TRACE_LINE.test(line))) {
    return { kind: "code", text: trimmed, wrap: false };
  }
  const filled = lines.filter((line) => line.trim().length > 0);
  if (filled.length >= 2 && filled.every((line) => KEY_VALUE_LINE.test(line))) {
    return { kind: "code", text: trimmed, wrap: true };
  }
  return null;
}

/** Splits a plain-text body into prose paragraphs and technical blocks. */
function bodyBlocks(body: string): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  const addProse = (text: string) => {
    for (const paragraph of text.split(/\n\s*\n/)) {
      if (!paragraph.trim()) continue;
      blocks.push(technicalParagraph(paragraph) ?? { kind: "prose", text: paragraph.trim() });
    }
  };
  let last = 0;
  for (const match of body.matchAll(FENCE)) {
    const index = match.index ?? 0;
    addProse(body.slice(last, index));
    const code = (match[1] ?? "").replace(/\n$/, "");
    if (code.trim()) blocks.push({ kind: "code", text: code, wrap: false });
    last = index + match[0].length;
  }
  addProse(body.slice(last));
  return blocks;
}

/**
 * The body on a white card: calm 15-pt prose with room between paragraphs,
 * and fenced code, JSON, stack traces and `Key: value` context on a tinted
 * monospaced surface. Plain text only: no HTML, no WebView, no remote
 * previews; links are revalidated again on tap. Everything stays selectable.
 */
function BodyCard({ body }: { body: string }) {
  const blocks = bodyBlocks(body.trim());
  let offset = 0;
  return (
    <View style={styles.bodyCard}>
      {blocks.map((block) => {
        const key = `block-${offset}`;
        offset += block.text.length + 1;
        if (block.kind === "prose") {
          return (
            <Text key={key} selectable style={styles.prose} variant="subheadline" weight="400">
              <LinkedSegments mono={false} text={block.text} />
            </Text>
          );
        }
        const code = (
          <Text selectable style={styles.code} variant="footnote">
            <LinkedSegments mono text={block.text} />
          </Text>
        );
        return (
          <View key={key} style={styles.codeBlock}>
            {block.label ? (
              <Text color="secondaryLabel" variant="caption1" weight="600">
                {block.label}
              </Text>
            ) : null}
            <View style={styles.codeSurface}>
              {block.wrap ? (
                <View style={styles.codePadding}>{code}</View>
              ) : (
                <ScrollView
                  contentContainerStyle={[styles.codePadding, styles.codeScrollPadding]}
                  horizontal
                  scrollIndicatorInsets={{ left: space.s, right: space.s }}
                  showsHorizontalScrollIndicator
                >
                  {code}
                </ScrollView>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** Text with tappable, underlined links (the accent and the ink are both dark). */
function LinkedSegments({ text, mono }: { text: string; mono: boolean }) {
  const segments = linkifyBody(text);
  // Character offsets make stable keys even when segment text repeats.
  let offset = 0;
  return segments.map((segment) => {
    const key = `at-${offset}`;
    offset += segment.text.length;
    return segment.url ? (
      <Text
        accessibilityRole="link"
        color="accent"
        key={key}
        onPress={() => {
          if (segment.url) void openBodyLink(segment.url);
        }}
        style={mono ? [styles.code, styles.link] : [styles.prose, styles.link]}
        variant={mono ? "footnote" : "subheadline"}
      >
        {segment.text}
      </Text>
    ) : (
      <Text
        key={key}
        style={mono ? styles.code : styles.prose}
        variant={mono ? "footnote" : "subheadline"}
      >
        {segment.text}
      </Text>
    );
  });
}
/** Host plus path of the page an app notification opens, e.g. `app.example.com/builds/185`. */
function appDestinationLabel(origin: string, url: string | null): string {
  try {
    const target = new URL(url && new URL(url).origin === origin ? url : origin);
    const path = target.pathname === "/" ? "" : target.pathname;
    return `${target.host}${path}`;
  } catch {
    return origin;
  }
}

/** A delivery status's glyph and tint in the metadata strip. */
function deliveryStyle(status: string): { symbol: SFSymbol; tint?: ColorValue } {
  switch (status) {
    case "accepted":
      return { symbol: "checkmark.circle.fill", tint: colors.accent };
    case "partial":
      return { symbol: "checkmark.circle", tint: colors.warning };
    case "failed":
      return { symbol: "exclamationmark.triangle", tint: colors.danger };
    case "no_devices":
      return { symbol: "iphone.slash" };
    case "withdrawn":
    case "withdraw_partial":
      return { symbol: "arrow.uturn.backward" };
    default:
      return { symbol: "clock" };
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case "accepted":
      return "Delivered";
    case "partial":
      return "Partially Delivered";
    case "no_devices":
      return "No Devices";
    case "failed":
      return "Failed";
    case "withdrawn":
    case "withdraw_partial":
      return "Withdrawn";
    case "pending":
    case "processing":
      return "Processing";
    default:
      return status;
  }
}

/** The code surface's tint: a touch warmer than the grouped background. */
const CODE_SURFACE = "#F5F4F0";
const CODE_BORDER = "rgba(0,0,0,0.06)";
const MONOSPACE = "Menlo";

const styles = StyleSheet.create({
  source: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    marginTop: space.xs,
  },
  sourceName: {
    minWidth: 0,
    flex: 1,
  },
  title: {
    marginTop: space.m,
  },
  bodyCard: {
    marginTop: space.m,
    padding: space.m,
    gap: space.s,
    borderRadius: 14,
    borderCurve: "continuous",
    backgroundColor: colors.cell,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
  },
  prose: {
    fontSize: 15,
    lineHeight: 22,
  },
  codeBlock: {
    gap: space.xxs,
  },
  codeSurface: {
    borderRadius: 10,
    borderCurve: "continuous",
    backgroundColor: CODE_SURFACE,
    borderWidth: 1,
    borderColor: CODE_BORDER,
    overflow: "hidden",
  },
  codePadding: {
    paddingHorizontal: space.s,
    paddingVertical: 10,
  },
  /** Long lines scroll sideways: room past the last character and above the indicator. */
  codeScrollPadding: {
    paddingRight: space.xl,
    paddingBottom: 14,
  },
  code: {
    fontFamily: MONOSPACE,
    fontSize: 12.5,
    lineHeight: 18,
  },
  link: {
    textDecorationLine: "underline",
  },
  meta: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space.m,
    rowGap: space.xs,
    marginTop: space.s,
    paddingHorizontal: space.xxs,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  linkPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xxs,
    minHeight: 28,
    maxWidth: "100%",
    paddingHorizontal: 10,
    borderRadius: 14,
    borderCurve: "continuous",
    backgroundColor: colors.accentSoft,
  },
  linkPillPressed: {
    opacity: 0.6,
  },
  linkPillText: {
    flexShrink: 1,
  },
  appCell: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: space.m,
    paddingVertical: space.m,
  },
  appIdentity: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.rowAccessoryGap,
  },
  appCopy: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
});
