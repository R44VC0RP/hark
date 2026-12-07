import type { AskContextDto } from "@hark/contracts";
import { type SFSymbol, SymbolView } from "expo-symbols";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { sessionDetails } from "../../lib/asks";
import { spoken } from "../../ui/a11y";
import {
  Cell,
  useBreakable,
  useLeadingAbove,
  useRowSymbol,
  useStackedRows,
  useTextMeasure,
} from "../../ui/list";
import { Text, useFontScale } from "../../ui/text";
import { colors, metrics, space } from "../../ui/tokens";

/**
 * The session that asked. Who asks is the token's name (`sourceName`), the
 * one thing Hark verified, so it leads in ink. What the agent reported about
 * its session (title, repo · branch · model · machine, directory) follows as
 * quieter, unverified detail: plain text, cut to a few lines (whole at
 * accessibility sizes, where a cut line left a hole), never drawn like Hark's
 * own chrome.
 */
export function SessionRow({
  context,
  sourceName,
}: {
  context: AskContextDto;
  sourceName: string;
}) {
  const above = useLeadingAbove();
  const measure = useTextMeasure();
  const breakable = useBreakable();
  const stacked = useStackedRows();
  const symbol = useRowSymbol();
  const details = sessionDetails(context).join(" · ");
  const leading = (
    <View style={above ? styles.leadingAbove : [styles.leading, { width: symbol.column }]}>
      <SymbolView name="terminal" size={symbol.size} tintColor={colors.secondaryLabel} />
    </View>
  );
  return (
    <Cell
      accessibilityLabel={spoken(sourceName, context.sessionTitle, details, context.directory)}
      accessible
      minHeight={metrics.rowMinHeightSubtitle}
      separatorInset={
        metrics.rowPaddingHorizontal + (above ? 0 : symbol.column + metrics.rowAccessoryGap)
      }
    >
      {above ? null : leading}
      <View style={[styles.copy, measure]}>
        {above ? leading : null}
        <Text numberOfLines={2} variant="body">
          {breakable(sourceName)}
        </Text>
        {context.sessionTitle ? (
          <Text
            color="secondaryLabel"
            numberOfLines={stacked ? undefined : 2}
            variant="subheadline"
          >
            {breakable(context.sessionTitle)}
          </Text>
        ) : null}
        {details ? (
          <Text
            color="secondaryLabel"
            numberOfLines={stacked ? undefined : 3}
            variant="subheadline"
          >
            {breakable(details)}
          </Text>
        ) : null}
        {context.directory ? (
          <Text color="secondaryLabel" ellipsizeMode="middle" numberOfLines={1} variant="footnote">
            {context.directory}
          </Text>
        ) : null}
      </View>
    </Cell>
  );
}

/** The compact technical parts an agent reported, each with its symbol. */
const META_PARTS: { key: "repo" | "branch" | "model"; symbol: SFSymbol; spoken: string }[] = [
  { key: "repo", symbol: "folder", spoken: "Repository" },
  { key: "branch", symbol: "arrow.triangle.branch", spoken: "Branch" },
  { key: "model", symbol: "cpu", spoken: "Model" },
];

/** Whether the ask reported a repo, branch or model for `SessionMeta`. */
export function hasSessionMeta(context: AskContextDto | null): boolean {
  return Boolean(context && (context.repo || context.branch || context.model));
}

/**
 * Everything the agent reported about its session, one line each, for the
 * Session Details alert. Unverified detail: plain words, never Hark chrome.
 */
export function sessionDetailLines(context: AskContextDto, sourceName: string): string[] {
  const parts: [string, string | null][] = [
    ["Agent", sourceName],
    ["Client", context.client],
    ["Session", context.sessionTitle],
    ["Session ID", context.sessionId],
    ["Repository", context.repo],
    ["Branch", context.branch],
    ["Model", context.model],
    ["Machine", context.machine],
    ["Directory", context.directory],
  ];
  return parts
    .filter((part): part is [string, string] => Boolean(part[1]))
    .map(([k, v]) => `${k}: ${v}`);
}

/** The Session Details alert (the sheet's `···` menu, or a tap on `SessionMeta`). */
export function showSessionDetails(context: AskContextDto, sourceName: string): void {
  Alert.alert("Session Details", sessionDetailLines(context, sourceName).join("\n"));
}

/**
 * One quiet line under an ask's prompt: repo · branch · model with tiny
 * symbols, cut to one line (whole at accessibility sizes). Tapping it shows
 * the full Session Details. Nothing when the agent reported none of them.
 */
export function SessionMeta({
  context,
  sourceName,
}: {
  context: AskContextDto | null;
  sourceName: string;
}) {
  const stacked = useStackedRows();
  const scale = useFontScale();
  if (!context || !hasSessionMeta(context)) return null;
  const parts = META_PARTS.filter((part) => context[part.key]);
  const symbolSize = Math.round(11 * Math.min(scale, 1.8));
  return (
    <Pressable
      accessibilityHint="Shows the session’s details"
      accessibilityLabel={spoken(...parts.map((part) => `${part.spoken} ${context[part.key]}`))}
      accessibilityRole="button"
      hitSlop={6}
      onPress={() => showSessionDetails(context, sourceName)}
      style={({ pressed }) => [
        styles.meta,
        stacked ? styles.metaStacked : null,
        pressed ? styles.pressed : null,
      ]}
    >
      {parts.map((part, index) => (
        <View key={part.key} style={styles.metaPart}>
          {index > 0 && !stacked ? (
            <Text color="placeholder" style={styles.metaDot} variant="footnote">
              ·
            </Text>
          ) : null}
          <SymbolView name={part.symbol} size={symbolSize} tintColor={colors.tertiaryLabel} />
          <Text
            color="tertiaryLabel"
            numberOfLines={stacked ? undefined : 1}
            style={styles.metaText}
            variant="footnote"
          >
            {context[part.key]}
          </Text>
        </View>
      ))}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  meta: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: 6,
    overflow: "hidden",
  },
  metaStacked: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 2,
  },
  metaPart: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  metaDot: {
    marginRight: 2,
  },
  metaText: {
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.5,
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
