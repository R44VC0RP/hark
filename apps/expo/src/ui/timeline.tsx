import { type SFSymbol, SymbolView } from "expo-symbols";
import { type ColorValue, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { spokenTime } from "../lib/dates";
import { spoken } from "./a11y";
import { useStackedRows } from "./list";
import { Text, useFontScale } from "./text";
import { colors, space, typography } from "./tokens";

/**
 * A vertical event rail (asks, pages, notifications): one row per event, an
 * 8-pt status dot on a 1.5-pt hairline that joins the dots, the label in
 * ink, a quiet detail under it and the time on the trailing edge in tabular
 * figures. Flat paper: a white hairline card on the grouped background, no
 * shadows. At accessibility sizes the time moves under the label.
 */

export type TimelineTone = "neutral" | "accent" | "danger" | "warning" | "muted";

export interface TimelineEntry {
  id: string;
  label: string;
  /** A quiet second line ("on this iPhone", a reason). */
  detail?: string | null;
  /** Already formatted ("Today at 1:07 PM"). */
  timestamp?: string | null;
  tone?: TimelineTone;
  /** A small symbol in place of the dot. */
  icon?: SFSymbol;
}

export interface TimelineProps {
  entries: readonly TimelineEntry[];
  /** No card: for a rail that sits inside another surface. */
  bare?: boolean;
  style?: StyleProp<ViewStyle>;
}

const DOT = 8;
const LINE = 1.5;
const RAIL = 16;
const ROW_PADDING = 11;

const TONES: Record<TimelineTone, ColorValue> = {
  neutral: colors.secondaryLabel,
  accent: colors.accent,
  danger: colors.danger,
  warning: colors.warning,
  muted: colors.placeholder,
};

export function Timeline({ entries, bare, style }: TimelineProps) {
  const stacked = useStackedRows();
  const scale = useFontScale();
  if (entries.length === 0) return null;
  // The dot sits on the middle of the label's first line, which grows with
  // Dynamic Type.
  const firstLine = typography.subheadline.lineHeight * scale;
  const markTop = ROW_PADDING + firstLine / 2;
  return (
    <View accessibilityRole="list" style={[bare ? null : styles.card, style]}>
      {entries.map((entry, index) => {
        const tone = TONES[entry.tone ?? "neutral"];
        const first = index === 0;
        const last = index === entries.length - 1;
        const markSize = entry.icon ? Math.round(13 * Math.min(scale, 1.6)) : DOT;
        return (
          <View
            accessibilityLabel={spoken(
              entry.label,
              entry.timestamp ? spokenTime(entry.timestamp) : null,
              entry.detail,
            )}
            accessible
            key={entry.id}
            style={styles.row}
          >
            <View style={styles.rail}>
              {first ? null : <View style={[styles.line, { top: 0, height: markTop }]} />}
              {last ? null : <View style={[styles.line, { top: markTop, bottom: 0 }]} />}
              <View
                style={[
                  styles.mark,
                  { top: markTop - markSize / 2, width: markSize + 4, height: markSize },
                ]}
              >
                {entry.icon ? (
                  <View style={styles.iconBackdrop}>
                    <SymbolView
                      name={entry.icon}
                      size={markSize}
                      tintColor={tone}
                      weight="semibold"
                    />
                  </View>
                ) : (
                  <View style={[styles.dot, { backgroundColor: tone }]} />
                )}
              </View>
            </View>
            <View style={styles.copy}>
              <View style={stacked ? styles.lineStacked : styles.lineInline}>
                <Text style={stacked ? null : styles.label} variant="subheadline" weight="500">
                  {entry.label}
                </Text>
                {entry.timestamp ? (
                  <Text
                    color="secondaryLabel"
                    style={stacked ? null : styles.time}
                    tabular
                    variant="footnote"
                  >
                    {entry.timestamp}
                  </Text>
                ) : null}
              </View>
              {entry.detail ? (
                <Text color="secondaryLabel" variant="footnote">
                  {entry.detail}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: space.m,
    paddingVertical: space.xxs,
    borderRadius: 20,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
    backgroundColor: colors.cell,
  },
  row: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: space.s,
  },
  rail: {
    width: RAIL,
    alignItems: "center",
  },
  line: {
    position: "absolute",
    left: (RAIL - LINE) / 2,
    width: LINE,
    borderRadius: LINE / 2,
    backgroundColor: colors.separator,
  },
  mark: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
  },
  dot: {
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
  },
  iconBackdrop: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 2,
    backgroundColor: colors.cell,
  },
  copy: {
    minWidth: 0,
    flex: 1,
    gap: 2,
    paddingVertical: ROW_PADDING,
  },
  lineInline: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: space.s,
  },
  lineStacked: {
    gap: 2,
  },
  label: {
    minWidth: 0,
    flex: 1,
  },
  time: {
    flexShrink: 0,
    textAlign: "right",
  },
});
