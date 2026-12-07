import { type SFSymbol, SymbolView } from "expo-symbols";
import { type ComponentProps, type Ref, useState } from "react";
import {
  type LayoutChangeEvent,
  PixelRatio,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { spoken } from "../../ui/a11y";
import { useBreakable, useLeadingAbove, useStackedRows } from "../../ui/list";
import { Text, useFontScale } from "../../ui/text";
import { colors, space } from "../../ui/tokens";

/** A chosen option's ink: the border and its check, a shade deeper than the accent. */
const SELECTED_INK = "#023F33";
/** A chosen option's wash. */
const SELECTED_WASH = "rgba(2, 63, 51, 0.07)";
const RADIUS = 14;
const BORDER = 1;
const BORDER_SELECTED = 1.5;

export interface OptionRowProps {
  label: string;
  detail: string | null;
  recommended: boolean;
  selected: boolean;
  /** Several can be chosen: a checkbox for VoiceOver instead of a radio button. */
  multiple: boolean;
  /** The request closed while the sheet was open: shown as it was, inert. */
  disabled?: boolean;
  onPress: () => void;
  ref?: Ref<View>;
}

/**
 * One answer of a choice ask (SPEC 6.2): its own tappable card with a check
 * circle, the label, its detail and a quiet "Recommended" tag. Selected, the
 * card takes a soft emerald wash, a deeper 1.5-pt border and a filled check.
 * Selecting never sends; the sheet's Send does. At accessibility sizes on
 * iPhone widths the check goes above the label so the label has the row.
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
  const above = useLeadingAbove();
  const stacked = useStackedRows();
  const breakable = useBreakable();
  const scale = useFontScale();
  const markSize = Math.round(22 * Math.min(scale, 1.8));
  const name: SFSymbol = selected ? "checkmark.circle.fill" : "circle";
  const mark = (
    <View style={above ? styles.markAbove : styles.mark}>
      <SymbolView
        name={name}
        size={markSize}
        tintColor={selected ? SELECTED_INK : colors.placeholder}
      />
    </View>
  );
  const tag = recommended ? (
    <View style={styles.tag}>
      <Text color="accent" maxFontSizeMultiplier={1.3} variant="caption1" weight="600">
        Recommended
      </Text>
    </View>
  ) : null;
  return (
    <Pressable
      accessibilityHint={recommended ? "Recommended" : undefined}
      accessibilityLabel={spoken(label, detail)}
      accessibilityRole={multiple ? "checkbox" : "radio"}
      accessibilityState={{ selected, checked: selected, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      ref={ref}
      style={({ pressed }) => [
        styles.card,
        above ? styles.cardStacked : null,
        selected ? styles.selected : pressed ? styles.pressed : null,
        disabled ? styles.disabled : null,
      ]}
      // Like a table view: a touch that starts a scroll never flashes the card.
      unstable_pressDelay={60}
    >
      {above ? null : mark}
      <View style={styles.copy}>
        {above ? mark : null}
        <View style={stacked ? styles.titleStacked : styles.titleLine}>
          <WholeText style={stacked ? null : styles.label} variant="body" weight="500">
            {breakable(label)}
          </WholeText>
          {tag}
        </View>
        {detail ? (
          <WholeText color="secondaryLabel" variant="subheadline">
            {breakable(detail)}
          </WholeText>
        ) : null}
      </View>
    </Pressable>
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
  card: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: space.s,
    // The 1.5-pt selected border takes its extra half point from the padding,
    // so choosing never nudges the text.
    paddingHorizontal: space.m - BORDER,
    paddingVertical: 13 - BORDER,
    borderRadius: RADIUS,
    borderCurve: "continuous",
    borderWidth: BORDER,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
  },
  cardStacked: {
    alignItems: "flex-start",
  },
  selected: {
    paddingHorizontal: space.m - BORDER_SELECTED,
    paddingVertical: 13 - BORDER_SELECTED,
    borderWidth: BORDER_SELECTED,
    borderColor: SELECTED_INK,
    backgroundColor: SELECTED_WASH,
  },
  pressed: {
    backgroundColor: colors.fill,
  },
  mark: {
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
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
  titleLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space.xs,
    rowGap: space.xxs,
  },
  titleStacked: {
    alignItems: "flex-start",
    gap: space.xxs,
  },
  label: {
    flexShrink: 1,
  },
  tag: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderCurve: "continuous",
    backgroundColor: colors.accentSoft,
  },
  disabled: {
    opacity: 0.4,
  },
});
