import { type SFSymbol, SymbolView } from "expo-symbols";
import type { Ref } from "react";
import { StyleSheet, View } from "react-native";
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

export interface OptionRowProps {
  label: string;
  detail: string | null;
  recommended: boolean;
  selected: boolean;
  /** Several can be chosen: check circles instead of radio circles. */
  multiple: boolean;
  /** The request closed while the sheet was open: shown as it was, inert. */
  disabled?: boolean;
  onPress: () => void;
  ref?: Ref<View>;
}

/**
 * One answer in the ask sheet's "Your Answer" section (SPEC 6.2): a radio
 * circle (or a check circle when several can be chosen), the label and its
 * detail, and "Recommended" on the trailing edge. Selecting never sends;
 * the toolbar's Send does. Built like `Row`: at accessibility sizes the
 * circle goes above the label on iPhone widths and "Recommended" under it.
 */
export function OptionRow({
  label,
  detail,
  recommended,
  selected,
  multiple,
  disabled,
  onPress,
  ref,
}: OptionRowProps) {
  const stacked = useStackedRows();
  const above = useLeadingAbove();
  const measure = useTextMeasure();
  const breakable = useBreakable();
  const symbol = useRowSymbol();
  const name: SFSymbol = selected
    ? multiple
      ? "checkmark.circle.fill"
      : "largecircle.fill.circle"
    : "circle";
  const mark = (
    <View style={above ? styles.markAbove : [styles.mark, { width: symbol.column }]}>
      <SymbolView
        name={name}
        size={symbol.size}
        tintColor={selected ? colors.accent : colors.tertiaryLabel}
      />
    </View>
  );
  const badge = recommended ? (
    <Text color="secondaryLabel" numberOfLines={stacked ? undefined : 1} variant="footnote">
      Recommended
    </Text>
  ) : null;
  return (
    <Cell
      accessibilityHint={recommended ? "Recommended" : undefined}
      accessibilityLabel={spoken(label, detail)}
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      accessible
      disabled={disabled}
      minHeight={detail ? metrics.rowMinHeightSubtitle : metrics.rowMinHeight}
      onPress={onPress}
      ref={ref}
      separatorInset={
        metrics.rowPaddingHorizontal + (above ? 0 : symbol.column + metrics.rowAccessoryGap)
      }
      style={disabled ? styles.disabled : null}
    >
      {above ? null : mark}
      <View style={[styles.copy, measure]}>
        {above ? mark : null}
        <Text variant="body">{breakable(label)}</Text>
        {detail ? (
          <Text color="secondaryLabel" variant="subheadline">
            {breakable(detail)}
          </Text>
        ) : null}
        {stacked ? badge : null}
      </View>
      {stacked ? null : badge}
    </Cell>
  );
}

const styles = StyleSheet.create({
  mark: {
    alignItems: "center",
    justifyContent: "center",
  },
  markAbove: {
    alignSelf: "flex-start",
    marginBottom: space.xxs,
  },
  copy: {
    minWidth: 0,
    flex: 1,
    gap: 2,
  },
  disabled: {
    opacity: 0.4,
  },
});
