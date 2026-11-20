import type { AskContextDto } from "@hark/contracts";
import { SymbolView } from "expo-symbols";
import { Alert, Linking, StyleSheet, View } from "react-native";
import { openCodeUrl, sessionDetails } from "../../lib/asks";
import { deviceNoun } from "../../lib/layout";
import { spoken } from "../../ui/a11y";
import { Cell, useBreakable, useLeadingAbove, useRowSymbol, useTextMeasure } from "../../ui/list";
import { Text } from "../../ui/text";
import { colors, metrics, space } from "../../ui/tokens";

/**
 * The session that asked (SPEC 6.2 item 5, review S-identity). Who asks is
 * the token's name (`sourceName`), the one thing Hark verified, so it leads
 * in ink. What the agent reported about its session (title, repo · branch ·
 * model · machine, directory) follows as quieter, unverified detail: plain
 * text, cut to a few lines, never drawn like Hark's own chrome. With a
 * session link the row opens it in OpenCode; the link is the one the server
 * builds from a checked session id (`openCodeUrl`), so a crafted value
 * can't open anything else.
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
  const symbol = useRowSymbol();
  const url = openCodeUrl(context);
  const details = sessionDetails(context).join(" · ");
  const open = url
    ? () => {
        void Linking.openURL(url).catch(() => {
          Alert.alert(
            "OpenCode Isn’t Installed",
            `Install OpenCode on this ${deviceNoun} to open the session.`,
          );
        });
      }
    : undefined;
  const leading = (
    <View style={above ? styles.leadingAbove : [styles.leading, { width: symbol.column }]}>
      <SymbolView
        name="terminal"
        size={symbol.size}
        tintColor={open ? colors.accent : colors.secondaryLabel}
      />
    </View>
  );
  return (
    <Cell
      accessibilityHint={open ? "Opens the session in the OpenCode app" : undefined}
      accessibilityLabel={spoken(
        open ? `Open session in OpenCode, from ${sourceName}` : sourceName,
        context.sessionTitle,
        details,
        context.directory,
      )}
      accessible
      minHeight={metrics.rowMinHeightSubtitle}
      onPress={open}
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
          <Text color="secondaryLabel" numberOfLines={2} variant="subheadline">
            {context.sessionTitle}
          </Text>
        ) : null}
        {details ? (
          <Text color="secondaryLabel" numberOfLines={3} variant="subheadline">
            {details}
          </Text>
        ) : null}
        {context.directory ? (
          <Text color="secondaryLabel" ellipsizeMode="middle" numberOfLines={1} variant="footnote">
            {context.directory}
          </Text>
        ) : null}
      </View>
      {open ? (
        <SymbolView name="arrow.up.forward.app" size={17} tintColor={colors.placeholder} />
      ) : null}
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
