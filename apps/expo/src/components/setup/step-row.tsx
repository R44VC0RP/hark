import { type SFSymbol, SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { useLayout } from "../../lib/layout";
import { spoken } from "../../ui/a11y";
import { Button } from "../../ui/button";
import { Cell, useStackedRows } from "../../ui/list";
import { Text } from "../../ui/text";
import { colors, metrics, space } from "../../ui/tokens";

const STEP_MIN_HEIGHT = 72;

export interface StepAction {
  title: string;
  onPress: () => void;
  busy?: boolean;
  busyTitle?: string;
  disabled?: boolean;
}

/** Labels longer than this ("Open Settings") go under the text on iPhone widths. */
const LONG_ACTION = 10;

/**
 * One setup step (Set Up, Get Ready for Pages): its symbol (a checkmark once
 * done), what it does, and the button that does it. At accessibility text
 * sizes, and for a long label on iPhone widths, the button moves under the
 * text, so the title never wraps beside it ("Allow / Notifications").
 */
export function StepRow({
  title,
  subtitle,
  symbol,
  done,
  blocked,
  action,
}: {
  title: string;
  subtitle: string;
  symbol: SFSymbol;
  done: boolean;
  /** Waiting on the step before it: its symbol is grey. */
  blocked?: boolean;
  action: StepAction | null;
}) {
  const { regular } = useLayout();
  const stacked = useStackedRows() || (!regular && (action?.title.length ?? 0) > LONG_ACTION);
  const symbolView = (
    <SymbolView
      name={done ? "checkmark.circle.fill" : symbol}
      size={22}
      tintColor={blocked && !done ? colors.secondaryLabel : colors.accent}
    />
  );
  const button = action ? (
    <Button
      busy={action.busy}
      busyTitle={action.busyTitle}
      disabled={action.disabled}
      onPress={action.onPress}
      style={stacked ? styles.stackedButton : null}
      title={action.title}
      variant="prominent"
    />
  ) : null;
  return (
    <Cell
      minHeight={STEP_MIN_HEIGHT}
      separatorInset={
        metrics.rowPaddingHorizontal + metrics.rowSymbolColumn + metrics.rowAccessoryGap
      }
      style={[styles.step, stacked && styles.stepStacked]}
    >
      <View style={styles.stepSymbol}>
        {stacked ? (
          // One line of the title's style, so the symbol sits on the title's
          // first line at accessibility sizes.
          <View style={styles.symbolLine}>
            <Text accessibilityElementsHidden importantForAccessibility="no" variant="headline">
              {"​"}
            </Text>
            {symbolView}
          </View>
        ) : (
          symbolView
        )}
      </View>
      <View style={styles.stepCopy}>
        <View
          accessibilityLabel={spoken(title, done ? "Done" : null, subtitle)}
          accessible
          style={styles.stepText}
        >
          <Text variant="headline">{title}</Text>
          <Text color="secondaryLabel" variant="subheadline">
            {subtitle}
          </Text>
        </View>
        {stacked ? button : null}
      </View>
      {stacked ? null : button}
    </Cell>
  );
}

const styles = StyleSheet.create({
  step: {
    paddingVertical: space.s,
  },
  /** At accessibility sizes the symbol stays by the title instead of the middle. */
  stepStacked: {
    alignItems: "flex-start",
  },
  symbolLine: {
    flexDirection: "row",
    alignItems: "center",
  },
  stepSymbol: {
    width: metrics.rowSymbolColumn,
    alignItems: "center",
  },
  stepCopy: {
    minWidth: 0,
    flex: 1,
    gap: space.s,
  },
  stepText: {
    gap: 2,
  },
  stackedButton: {
    alignSelf: "flex-start",
  },
});
