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
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { AppIcon } from "../../../../src/components/app-icon";
import { Markdown } from "../../../../src/components/asks/markdown";
import { api, classifyNotificationDetailFailure } from "../../../../src/lib/api";
import { changeUnreadCount } from "../../../../src/lib/app-directory";
import { useSession } from "../../../../src/lib/auth";
import { formatDateTime } from "../../../../src/lib/dates";
import { alertFailure } from "../../../../src/lib/haptics";
import {
  bodyRendersAsMarkdown,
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
import {
  ActionRow,
  Cell,
  LabeledRow,
  List,
  Section,
  useStackedRows,
} from "../../../../src/ui/list";
import { Text } from "../../../../src/ui/text";
import { metrics, space } from "../../../../src/ui/tokens";

const simulatorPreview = __DEV__ && !Device.isDevice;
const NO_TITLE = { title: "" };

type Failure = "not_found" | "network" | "other";

/**
 * One notification (DESIGN.md 5.7), read like a message: who sent it and
 * when, the title, the body with tappable links, then what it opens (its web
 * app or link) and the delivery details. Opening it marks it read, except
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
        <SourceAvatar name={notification.sourceName} size={32} url={notification.sourceImageUrl} />
        <View style={styles.sourceCopy}>
          <Text color="secondaryLabel" variant="subheadline">
            <Text variant="subheadline" weight="600">
              {notification.sourceName}
            </Text>
            {/* A no-break space: a wrapped line never starts with the "·". */}
            {projectName ? ` · ${projectName}` : ""}
          </Text>
          <Text color="tertiaryLabel" variant="footnote">
            {received}
          </Text>
        </View>
      </View>
      <Text accessibilityRole="header" selectable style={styles.title} variant="title2">
        {notification.title}
      </Text>
      {notification.body ? (
        bodyRendersAsMarkdown(notification.bodyFormat) ? (
          <View style={styles.body}>
            <Markdown source={notification.body} />
          </View>
        ) : (
          <BodyText body={notification.body} />
        )
      ) : null}

      {app ? (
        <Section footer="Signs you in with Hark. No password needed.">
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
              accessibilityHint="Opens the app signed in with Hark"
              onPress={() => openWebApp(app.id, url ?? undefined)}
              size="large"
              title={`Open ${app.name}`}
              variant="prominent"
            />
          </Cell>
        </Section>
      ) : url ? (
        // A row, not a bordered button: the button's fill disappears on the
        // grouped background (checked in the simulator).
        <Section>
          <ActionRow
            accessibilityHint="Opens in Safari or the app it belongs to"
            onPress={() => void openTopLevelDestination(url)}
            symbol="arrow.up.right.square"
            title={openLinkLabel(url)}
          />
        </Section>
      ) : null}

      <Section title="Details">
        <LabeledRow label="Received" selectable value={received} />
        {notification.status ? (
          <LabeledRow label="Delivery" value={statusLabel(notification.status)} />
        ) : null}
        <LabeledRow label="State" value={notification.readAt ? "Read" : "Unread"} />
      </Section>
    </>
  );
}

/**
 * Selectable plain-text body with safe URL linkification. No HTML, no
 * WebView, no remote previews; links are revalidated again on tap. Links are
 * underlined as well as tinted: the accent and the ink are both dark.
 */
function BodyText({ body }: { body: string }) {
  const segments = linkifyBody(body.trim());
  // Character offsets make stable keys even when segment text repeats.
  let offset = 0;
  const keyed = segments.map((segment) => {
    const key = `at-${offset}`;
    offset += segment.text.length;
    return { ...segment, key };
  });
  return (
    <Text selectable style={styles.body} variant="body">
      {keyed.map((segment) =>
        segment.url ? (
          <Text
            accessibilityRole="link"
            color="accent"
            key={segment.key}
            onPress={() => {
              if (segment.url) void openBodyLink(segment.url);
            }}
            style={styles.link}
            variant="body"
          >
            {segment.text}
          </Text>
        ) : (
          <Text key={segment.key} variant="body">
            {segment.text}
          </Text>
        ),
      )}
    </Text>
  );
}

/** "Open Link" plus where it goes, e.g. `Open Link · ci.example.com`. */
function openLinkLabel(url: string): string {
  const destination = linkDestinationLabel(url);
  return destination ? `Open Link · ${destination}` : "Open Link";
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
    default:
      return status;
  }
}

const styles = StyleSheet.create({
  source: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    marginTop: space.xs,
  },
  sourceCopy: {
    minWidth: 0,
    flex: 1,
  },
  title: {
    marginTop: space.l,
  },
  body: {
    marginTop: space.s,
  },
  link: {
    textDecorationLine: "underline",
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
