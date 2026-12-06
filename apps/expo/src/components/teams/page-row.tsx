import type { OncallPageDto } from "@hark/contracts";
import { Link } from "expo-router";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { formatAgo, spokenTime } from "../../lib/dates";
import { pageStatusLabel } from "../../lib/teams";
import { spoken } from "../../ui/a11y";
import { Cell, Chevron, useStackedRows, useTextMeasure } from "../../ui/list";
import { StatusDot } from "../../ui/status-dot";
import { Text } from "../../ui/text";
import { type ColorName, metrics, type TextVariant } from "../../ui/tokens";
import { FactLine } from "./fact-line";

const DOT = 10;

/**
 * A status dot centered on the first line of the text beside it, at any
 * text size: an invisible one-line `Text` of the same variant sets the
 * column's height. Put it in a row with `alignItems: "flex-start"`.
 */
export function LeadingDot({
  color,
  variant = "body",
  size = DOT,
}: {
  color: ColorName;
  variant?: TextVariant;
  size?: number;
}) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size }}
    >
      <Text variant={variant}>{"\u200B"}</Text>
      <View style={styles.dot}>
        <StatusDot color={color} size={size} />
      </View>
    </View>
  );
}

/**
 * "Needs a responder" while open ("Test, rings only you" for a person's
 * own test page), "Acknowledged by Ana" once someone is on it.
 */
export function pageStateText(page: OncallPageDto): string {
  if (page.status === "triggered") return page.test ? "Test, rings only you" : "Needs a responder";
  if (page.status === "acknowledged" && page.acknowledgedBy) {
    return `Acknowledged by ${page.acknowledgedBy.name}`;
  }
  if (page.status === "resolved") {
    if (page.resolvedVia) return `Resolved by ${page.resolvedVia}`;
    if (page.resolvedBy) return `Resolved by ${page.resolvedBy.name}`;
  }
  return pageStatusLabel(page);
}

/** Open pages first, newest first within each status. */
export function sortPages(pages: OncallPageDto[]): OncallPageDto[] {
  return [...pages].sort((a, b) => {
    const open = Number(b.status === "triggered") - Number(a.status === "triggered");
    return open || Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

/**
 * A page in Teams › Open Pages and On Call (DESIGN.md 5.12, 5.14): a status
 * dot (danger while it needs a responder, accent once acknowledged), the
 * title, "{group} · {time ago}" and the state on its own line, so no "·"
 * ever ends a wrapped line (V-06). Opens the page sheet. Open pages get the
 * heavier title, like unread mail, so they read first.
 */
export const PageRow = memo(function PageRow({ page, now }: { page: OncallPageDto; now: number }) {
  const stacked = useStackedRows();
  const measure = useTextMeasure();
  const open = page.status === "triggered";
  const ago = formatAgo(page.createdAt, now);
  const state = pageStateText(page);
  return (
    <Link asChild href={{ pathname: "/pages/[id]", params: { id: page.id } }}>
      <Cell
        accessibilityHint="Opens the page"
        accessibilityLabel={spoken(
          page.title,
          pageStatusLabel(page),
          page.groupName,
          spokenTime(ago),
          state,
        )}
        accessibilityRole="button"
        accessible
        minHeight={metrics.rowMinHeightSubtitle}
        separatorInset={metrics.rowPaddingHorizontal + DOT + metrics.rowAccessoryGap}
        style={styles.row}
      >
        <LeadingDot color={open ? "danger" : "accent"} variant={open ? "headline" : "body"} />
        <View style={[styles.copy, measure]}>
          {/* The title is the alert itself: two lines keep its number (SS-04). */}
          <Text numberOfLines={stacked ? undefined : 2} variant={open ? "headline" : "body"}>
            {page.title}
          </Text>
          <FactLine facts={[page.groupName, ago]} />
          {open && page.test ? (
            <FactLine facts={["Test", "rings only you"]} shrink={1} />
          ) : (
            <Text color="secondaryLabel" variant="subheadline">
              {state}
            </Text>
          )}
        </View>
        <View style={styles.chevron}>
          <Chevron />
        </View>
      </Cell>
    </Link>
  );
});

const styles = StyleSheet.create({
  row: {
    alignItems: "flex-start",
  },
  dot: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
  chevron: {
    alignSelf: "center",
  },
});
