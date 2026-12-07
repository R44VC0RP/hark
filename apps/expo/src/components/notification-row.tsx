import type { InboxNotificationSummaryDto } from "@hark/contracts";
import { SymbolView } from "expo-symbols";
import { memo, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { formatListDate } from "../lib/dates";
import { linkDestinationLabel } from "../lib/inbox-body";
import { spoken } from "../ui/a11y";
import { Cell, useStackedRows, useTextMeasure } from "../ui/list";
import { MenuLink, type MenuLinkAction } from "../ui/menu-link";
import { Text, useFontScale } from "../ui/text";
import { colors, space } from "../ui/tokens";

/** The leading column that holds the unread dot (DESIGN.md 5.6). */
export const NOTIFICATION_DOT_COLUMN = 16;
/** Between the dot column and the text. */
export const NOTIFICATION_DOT_GAP = space.xs;
/** A crisp 8-pt unread dot, like Mail's. */
const DOT = 8;
const MIN_HEIGHT = 64;
/** The title's style; the dot column measures one line of it. */
const TITLE_VARIANT = "callout";
/** The attachment glyph on the quiet source line (caption1's size). */
const META_SYMBOL = 11;

export interface NotificationRowProps {
  item: InboxNotificationSummaryDto;
  /** The plain list's screen margin, so rows line up with the title. */
  margin: number;
  onToggleRead: (item: InboxNotificationSummaryDto) => void;
  onOpenLink: (item: InboxNotificationSummaryDto) => void;
  onOpenApp: (item: InboxNotificationSummaryDto) => void;
}

/**
 * One notification in a project (DESIGN.md 5.6), like a message in Mail:
 * unread dot, a single-line title (semibold only while unread) and a quiet
 * time, two dimmer lines of preview, then a quiet source line only when it
 * says something the project's title doesn't (another source, a link or an
 * app). Pushes the
 * detail; touch and hold shows a preview of it and the row's actions (read
 * state, then the link or the app it opens).
 */
export const NotificationRow = memo(function NotificationRow({
  item,
  margin,
  onToggleRead,
  onOpenLink,
  onOpenApp,
}: NotificationRowProps) {
  const stacked = useStackedRows();
  // Wide windows: the text keeps the measure and the time moves to the
  // row's trailing edge, like every list's trailing details (3.6).
  const measure = useTextMeasure();
  const wide = measure !== null;
  const unread = item.readAt === null;
  const time = formatListDate(item.createdAt);
  const toggleLabel = unread ? "Mark as Read" : "Mark as Unread";
  const linkOnly = Boolean(item.url && !item.app);
  // One object, never an array: `Link asChild` merges the child's style.
  const rowStyle = useMemo(() => ({ ...row, paddingHorizontal: margin }), [margin]);
  const fontScale = useFontScale();
  // "Hark ops" under every row of the Hark ops project says nothing; the
  // source shows only when it differs from the project (or there is none).
  const showSource =
    !item.projectName || item.projectName.toLowerCase() !== item.sourceName.toLowerCase();
  const attachment = item.app
    ? { symbol: "square.grid.2x2" as const, label: item.app.name }
    : item.url
      ? { symbol: "link" as const, label: linkDestinationLabel(item.url) ?? "Link" }
      : null;

  const timeText = (
    <Text color="tertiaryLabel" tabular variant="caption1">
      {time}
    </Text>
  );
  // Read state first, then the link or the app the notification opens.
  const actions: MenuLinkAction[] = [
    {
      name: "toggleRead",
      label: toggleLabel,
      icon: unread ? "envelope.open" : "envelope.badge",
      onPress: () => onToggleRead(item),
    },
  ];
  if (linkOnly) {
    actions.push({
      name: "openLink",
      label: "Open Link",
      icon: "safari",
      onPress: () => onOpenLink(item),
    });
  }
  if (item.app) {
    const app = item.app;
    actions.push({
      name: "openApp",
      label: `Open ${app.name}`,
      icon: "square.grid.2x2",
      onPress: () => onOpenApp(item),
    });
  }

  return (
    <MenuLink
      actions={actions}
      href={{ pathname: "/notification/[id]", params: { id: item.id } }}
      preview
    >
      <Cell
        accessibilityHint="Shows the notification"
        accessibilityLabel={spoken(
          unread ? "Unread" : null,
          item.title,
          item.preview,
          item.sourceName,
          time,
        )}
        accessibilityRole="button"
        accessible
        minHeight={MIN_HEIGHT}
        separatorInset={margin + NOTIFICATION_DOT_COLUMN + NOTIFICATION_DOT_GAP}
        style={rowStyle}
      >
        <View style={styles.dotColumn}>
          {/* One line of the title's style, so the dot sits on the first line at every text size. */}
          <View style={styles.dotLine}>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no"
              variant={TITLE_VARIANT}
            >
              {"​"}
            </Text>
            <View style={[styles.dot, unread ? null : styles.dotHidden]} />
          </View>
        </View>
        <View style={[styles.copy, measure]}>
          <View style={styles.titleLine}>
            <Text
              numberOfLines={stacked ? undefined : 1}
              style={styles.title}
              variant={TITLE_VARIANT}
              weight={unread ? "600" : "400"}
            >
              {item.title}
            </Text>
            {stacked || wide ? null : timeText}
          </View>
          {item.preview ? (
            <Text
              color="secondaryLabel"
              numberOfLines={stacked ? 4 : 2}
              variant="footnote"
              weight="400"
            >
              {item.preview}
            </Text>
          ) : null}
          {showSource || attachment ? (
            <View style={styles.metaLine}>
              {showSource ? (
                <Text
                  color="tertiaryLabel"
                  numberOfLines={stacked ? undefined : 1}
                  style={styles.metaText}
                  variant="caption1"
                >
                  {item.sourceName}
                </Text>
              ) : null}
              {attachment ? (
                <View style={styles.attachment}>
                  <SymbolView
                    name={attachment.symbol}
                    size={META_SYMBOL * fontScale}
                    tintColor={colors.placeholder}
                    weight="medium"
                  />
                  <Text
                    color="tertiaryLabel"
                    numberOfLines={stacked ? undefined : 1}
                    style={styles.metaText}
                    variant="caption1"
                  >
                    {attachment.label}
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
          {/* At accessibility sizes the time stacks under the text (3.6). */}
          {stacked ? timeText : null}
        </View>
        {wide ? <View style={styles.trailingTime}>{timeText}</View> : null}
      </Cell>
    </MenuLink>
  );
});

const row = {
  alignItems: "flex-start",
  gap: NOTIFICATION_DOT_GAP,
  paddingVertical: 13,
  // iOS lifts the row with rounded corners for the preview and menu.
  borderRadius: 12,
  borderCurve: "continuous",
  backgroundColor: colors.background,
} as const;

const styles = StyleSheet.create({
  dotColumn: {
    width: NOTIFICATION_DOT_COLUMN,
  },
  dotLine: {
    alignItems: "center",
    justifyContent: "center",
  },
  dot: {
    position: "absolute",
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
    backgroundColor: colors.accent,
  },
  dotHidden: {
    opacity: 0,
  },
  copy: {
    minWidth: 0,
    flex: 1,
    gap: 3,
  },
  titleLine: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: space.xs,
  },
  title: {
    minWidth: 0,
    flex: 1,
  },
  metaLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space.s,
    rowGap: 2,
    marginTop: 1,
  },
  metaText: {
    flexShrink: 1,
  },
  attachment: {
    minWidth: 0,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xxs,
  },
  /** Lines up with the title's first line, like the Inbox's project rows. */
  trailingTime: {
    paddingTop: 2,
  },
});
