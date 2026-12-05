import type { AskContextDto } from "@hark/contracts";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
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
import { Text } from "../../ui/text";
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

const styles = StyleSheet.create({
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
