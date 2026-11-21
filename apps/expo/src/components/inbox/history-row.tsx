import type { InboxActivityDto } from "@hark/contracts";
import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { memo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { formatListDate } from "../../lib/dates";
import { spoken } from "../../ui/a11y";
import { SourceAvatar } from "../../ui/avatar";
import { Cell, Chevron, useLargeText, useStackedRows, useTextMeasure } from "../../ui/list";
import { animateListChange } from "../../ui/motion";
import { Text, useFontScale } from "../../ui/text";
import { colors, space } from "../../ui/tokens";
import { activityKindLabel, resultMark } from "./format";

export const HISTORY_AVATAR = 30;

/**
 * One past notification, Live Activity or response (DESIGN.md 5.4).
 * Notifications open their detail screen and answered asks their sheet,
 * read-only (chevron, SPEC 6.7); Live Activities and other responses with
 * a detail expand and collapse on tap; the others are not pressable. At accessibility text sizes titles and meta wrap and the result
 * stacks under the text (3.6, 3.10). Otherwise the result shares the
 * title's line only, as Mail's date does, at most 40 % of it, so an ask's
 * long answer never squeezes the detail and meta lines (AV-07). On wide
 * windows the text keeps the measure (3.6).
 */
export const HistoryRow = memo(function HistoryRow({
  item,
  margin,
}: {
  item: InboxActivityDto;
  /** The plain list's screen margin, so rows line up with the title. */
  margin: number;
}) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const stacked = useStackedRows();
  // From xxxLarge the meta line wraps: one line cut its only date (V2-07).
  const largeText = useLargeText();
  const measure = useTextMeasure();
  const scale = useFontScale();
  // A notification's ID is the detail screen's ("event:…", "notification:…");
  // an ask's response opens the ask.
  const askId = item.kind === "response" && item.askId ? item.askId : null;
  const opens = item.kind === "notification" || askId !== null;
  const expandable = !opens && Boolean(item.detail);
  const source = `${item.sourceName} · ${activityKindLabel(item.kind)}`;
  const time = formatListDate(item.createdAt);
  const meta = `${source} · ${time}`;
  // Only answers wear a mark: ✓ in accent, or ✕ in grey for Denied and No
  // (and ? and – for an ask's More Context and Dismissed). A Live
  // Activity's "Started" or "Updated" is plain grey text (V2-10).
  const answer = item.kind === "response";
  const mark = item.result && answer ? resultMark(item.result) : null;
  const result = item.result ? (
    <View style={styles.result}>
      {mark ? (
        <SymbolView
          name={mark.symbol}
          size={Math.round(12 * scale)}
          tintColor={mark.accent ? colors.accent : colors.secondaryLabel}
          weight="semibold"
        />
      ) : null}
      <Text
        color={mark?.accent ? "accent" : "secondaryLabel"}
        numberOfLines={stacked ? undefined : 1}
        style={styles.resultText}
        variant="footnote"
      >
        {item.result}
      </Text>
    </View>
  ) : null;
  const title = (
    <Text
      // Two lines from xxxLarge (R-02: titles beside the result were cut).
      numberOfLines={expanded || stacked ? undefined : largeText ? 2 : 1}
      style={styles.title}
      variant="subheadline"
      weight="600"
    >
      {item.title}
    </Text>
  );
  return (
    <Cell
      accessibilityHint={
        askId
          ? "Shows the request"
          : opens
            ? "Shows the notification"
            : expandable
              ? expanded
                ? "Shows less"
                : "Shows the full text"
              : undefined
      }
      accessibilityLabel={spoken(item.title, item.detail, meta, item.result)}
      accessibilityState={expandable ? { expanded } : undefined}
      accessible
      onPress={
        askId
          ? () => router.push({ pathname: "/asks/[id]", params: { id: askId } })
          : opens
            ? () => router.push({ pathname: "/notification/[id]", params: { id: item.id } })
            : expandable
              ? () => {
                  animateListChange();
                  setExpanded((current) => !current);
                }
              : undefined
      }
      style={[styles.row, { paddingHorizontal: margin }]}
    >
      <SourceAvatar name={item.sourceName} size={HISTORY_AVATAR} url={item.sourceImageUrl} />
      <View style={[styles.copy, measure]}>
        {stacked || !result ? (
          title
        ) : (
          <View style={styles.titleLine}>
            {title}
            <View style={styles.resultBeside}>{result}</View>
          </View>
        )}
        {item.detail ? (
          <Text
            color="secondaryLabel"
            numberOfLines={expanded ? undefined : stacked || largeText ? 2 : 1}
            variant="subheadline"
          >
            {item.detail}
          </Text>
        ) : null}
        {/* One text: cut in the middle, the time never goes (V2-07), and no
            separator is left on its own (AV-07). */}
        <Text
          color="tertiaryLabel"
          ellipsizeMode="middle"
          numberOfLines={stacked || largeText ? undefined : 1}
          variant="footnote"
        >
          {meta}
        </Text>
        {stacked ? result : null}
      </View>
      {opens ? (
        <View style={styles.chevron}>
          <Chevron />
        </View>
      ) : null}
    </Cell>
  );
});

const styles = StyleSheet.create({
  row: {
    alignItems: "flex-start",
  },
  copy: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
  titleLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.xs,
  },
  title: {
    minWidth: 0,
    flexShrink: 1,
    flexGrow: 1,
  },
  resultBeside: {
    maxWidth: "40%",
  },
  resultText: {
    flexShrink: 1,
  },
  result: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xxs,
    paddingTop: 2,
  },
  chevron: {
    alignSelf: "center",
  },
});
