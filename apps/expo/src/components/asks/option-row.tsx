import { type SFSymbol, SymbolView } from "expo-symbols";
import { type ComponentProps, type Ref, useState } from "react";
import {
  type LayoutChangeEvent,
  PixelRatio,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useLayout } from "../../lib/layout";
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
 * detail, and "Recommended". Selecting never sends; the sheet's Send does.
 * Built like `Row`: at accessibility sizes the circle goes above the label
 * on iPhone widths. "Recommended" sits under the label on iPhone widths and
 * at accessibility sizes (a trailing column there squeezed a long detail
 * until its last line fell outside the cell, AV-02); regular widths keep it
 * trailing, where it never shrinks.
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
  const { regular } = useLayout();
  const badgeBelow = stacked || !regular;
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
    <Text
      color="secondaryLabel"
      numberOfLines={stacked ? undefined : 1}
      style={badgeBelow ? null : styles.badge}
      variant="footnote"
    >
      Recommended
    </Text>
  ) : null;
  return (
    <Cell
      accessibilityHint={recommended ? "Recommended" : undefined}
      accessibilityLabel={spoken(label, detail)}
      accessibilityRole={multiple ? "checkbox" : "radio"}
      accessibilityState={{ selected, checked: selected, disabled: Boolean(disabled) }}
      accessible
      disabled={disabled}
      minHeight={detail ? metrics.rowMinHeightSubtitle : metrics.rowMinHeight}
      onPress={onPress}
      ref={ref}
      separatorInset={
        metrics.rowPaddingHorizontal + (above ? 0 : symbol.column + metrics.rowAccessoryGap)
      }
      style={[styles.spacing, disabled ? styles.disabled : null]}
    >
      {above ? null : mark}
      <View style={[styles.copy, measure]}>
        {above ? mark : null}
        <WholeText variant="body">{breakable(label)}</WholeText>
        {detail ? (
          <WholeText color="secondaryLabel" variant="subheadline">
            {breakable(detail)}
          </WholeText>
        ) : null}
        {badgeBelow ? badge : null}
      </View>
      {badgeBelow ? null : badge}
    </Cell>
  );
}

/**
 * Text whose frame never ends a hair short of its last line (AV-02). React
 * Native measures text in an unbounded container but draws it in its frame;
 * a four-line detail came back 79.9998 pt tall (float noise under 4 × 20 pt),
 * and in that frame TextKit had no room for the fourth line, so it squeezed
 * the rest onto the third and clipped its end ("…the 2.4 cut", no period).
 * The noise survives a `minHeight`, so a height off the pixel grid gets one
 * pixel of room, once per text, text size and width.
 */
function WholeText({ children, style, ...props }: ComponentProps<typeof Text>) {
  const { fontScale } = useWindowDimensions();
  const key = `${fontScale}|${typeof children === "string" ? children : ""}`;
  const [whole, setWhole] = useState<{ key: string; width: number; height: number } | null>(null);
  const applied = whole?.key === key ? whole : null;
  const onLayout = ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    if (applied) {
      // A new width (rotation, a resized window) measures afresh.
      if (applied.width !== layout.width) setWhole(null);
      return;
    }
    const scale = PixelRatio.get();
    const pixels = layout.height * scale;
    if (Math.abs(pixels - Math.round(pixels)) > 1e-5) {
      setWhole({ key, width: layout.width, height: (Math.ceil(pixels) + 1) / scale });
    }
  };
  return (
    <Text
      {...props}
      onLayout={onLayout}
      style={[style, applied ? { minHeight: applied.height } : null]}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  // Spacing as margins, not the cell's `gap`: the copy column was measured
  // as if the gap weren't there, so a detail whose last line was nearly full
  // lost it outside the cell (AV-02).
  spacing: {
    gap: 0,
  },
  mark: {
    alignItems: "center",
    justifyContent: "center",
    marginRight: metrics.rowAccessoryGap,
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
  badge: {
    flexShrink: 0,
    marginLeft: metrics.rowAccessoryGap,
  },
  disabled: {
    opacity: 0.4,
  },
});
