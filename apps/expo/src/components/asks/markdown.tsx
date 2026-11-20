import { type SFSymbol, SymbolView } from "expo-symbols";
import { Fragment, memo, useMemo } from "react";
import {
  AccessibilityInfo,
  ScrollView,
  StyleSheet,
  type TextStyle,
  type TurboModule,
  TurboModuleRegistry,
  View,
} from "react-native";
import { openExternalLink } from "../../lib/inbox-body";
import { type Block, type ListItem, markdownBlocks, type Span, spanText } from "../../lib/markdown";
import { Button } from "../../ui/button";
import { Text, useFontScale } from "../../ui/text";
import {
  colors,
  radius,
  space,
  type TextVariant,
  type TypeRamp,
  typography,
} from "../../ui/tokens";

/**
 * An ask's Markdown body (SPEC 6.5), drawn with native text views from the
 * model in `src/lib/markdown.ts`: nothing is HTML, nothing runs, no image is
 * fetched. Links take the app's one external-link path, and one whose text
 * differs from its target asks first and shows the real address. Every
 * text follows Dynamic Type; paragraphs, code and table cells are
 * selectable.
 */

/** React Native's own clipboard module (UIPasteboard), without the deprecated wrapper's warning. */
interface ClipboardModule extends TurboModule {
  setString(content: string): void;
}
const clipboard = TurboModuleRegistry.get<ClipboardModule>("Clipboard");

const MONOSPACE = "Menlo";
/** Inline code a little smaller than its text, as monospaced letters are wider. */
const CODE_SCALE = 0.88;
const BULLETS = ["•", "◦", "▪"] as const;

const HEADINGS: Record<number, { variant: TextVariant; weight?: "600" }> = {
  1: { variant: "title3" },
  2: { variant: "headline" },
};

type Tone = "label" | "secondaryLabel";

export const Markdown = memo(function Markdown({ source }: { source: string }) {
  const blocks = useMemo(() => markdownBlocks(source), [source]);
  return <Blocks blocks={blocks} tone="label" />;
});

function Blocks({ blocks, tone }: { blocks: readonly Block[]; tone: Tone }) {
  return (
    <View style={styles.blocks}>
      {blocks.map((block, index) => (
        // Blocks never reorder: their place is their identity.
        // biome-ignore lint/suspicious/noArrayIndexKey: a body's blocks are fixed.
        <BlockView block={block} key={index} tone={tone} />
      ))}
    </View>
  );
}

function BlockView({ block, tone }: { block: Block; tone: Tone }) {
  switch (block.type) {
    case "heading": {
      const heading = HEADINGS[block.level] ?? { variant: "subheadline" as const, weight: "600" };
      return (
        <Text
          accessibilityRole="header"
          color={tone}
          selectable
          variant={heading.variant}
          weight={heading.weight}
        >
          <Spans spans={block.spans} tone={tone} variant={heading.variant} />
        </Text>
      );
    }
    case "paragraph":
      return (
        <Text color={tone} selectable variant="body">
          <Spans spans={block.spans} tone={tone} variant="body" />
        </Text>
      );
    case "list":
      return <ListView list={block} tone={tone} />;
    case "code":
      return <CodeBlock code={block.text} lang={block.lang} />;
    case "quote":
      // Set off by indent and a quieter colour, never a side rule (DESIGN 1.2).
      return (
        <View style={styles.quote}>
          <Blocks blocks={block.blocks} tone="secondaryLabel" />
        </View>
      );
    case "table":
      return <TableView table={block} tone={tone} />;
    case "rule":
      return <View style={styles.rule} />;
  }
}

/**
 * Inline runs inside their paragraph's `Text`. Nested spans repeat the
 * paragraph's variant and colour (the `Text` primitive sets size, Dynamic
 * Type and a colour of its own).
 */
function Spans({
  spans,
  variant,
  tone,
}: {
  spans: readonly Span[];
  variant: TextVariant;
  tone: Tone;
}) {
  return (
    <>
      {spans.map((span, index) => {
        const link = span.link;
        return (
          <Text
            accessibilityRole={link ? "link" : undefined}
            color={tone}
            // biome-ignore lint/suspicious/noArrayIndexKey: a paragraph's spans are fixed.
            key={index}
            onPress={
              link
                ? () => void openExternalLink(link.href, undefined, { confirmHttp: link.confirm })
                : undefined
            }
            style={spanStyle(span, variant)}
            variant={variant}
          >
            {span.text}
          </Text>
        );
      })}
    </>
  );
}

function spanStyle(span: Span, variant: TextVariant): TextStyle | null {
  const style: TextStyle = {};
  const ramp: TypeRamp = typography[variant];
  if (span.strong) style.fontWeight = ramp.fontWeight === "400" ? "600" : "700";
  if (span.em) style.fontStyle = "italic";
  if (span.code) {
    style.fontFamily = MONOSPACE;
    style.fontSize = Math.round((ramp.fontSize ?? 17) * CODE_SCALE);
    // The body sits on the sheet's grouped grey, where `fill` doesn't show:
    // code is white, like the sections below it.
    style.backgroundColor = colors.cell as string;
  }
  const lines: string[] = [];
  if (span.link) {
    style.color = colors.accent;
    lines.push("underline");
  }
  if (span.del) lines.push("line-through");
  if (lines.length > 0)
    style.textDecorationLine = lines.join(" ") as TextStyle["textDecorationLine"];
  return Object.keys(style).length > 0 ? style : null;
}

function ListView({ list, tone }: { list: Extract<Block, { type: "list" }>; tone: Tone }) {
  const scale = useFontScale();
  const last = list.start + list.items.length - 1;
  // One marker column per list, wide enough for its longest number.
  const markerWidth = list.ordered
    ? Math.ceil((String(last).length + 1) * 9 * scale)
    : Math.ceil(12 * scale);
  return (
    <View style={styles.list}>
      {list.items.map((item, index) => (
        <ListItemView
          // biome-ignore lint/suspicious/noArrayIndexKey: a list's items are fixed.
          key={index}
          item={item}
          marker={
            list.ordered
              ? `${list.start + index}.`
              : (BULLETS[Math.min(list.depth, BULLETS.length) - 1] ?? "•")
          }
          markerWidth={markerWidth}
          scale={scale}
          tone={tone}
        />
      ))}
    </View>
  );
}

function ListItemView({
  item,
  marker,
  markerWidth,
  scale,
  tone,
}: {
  item: ListItem;
  marker: string;
  markerWidth: number;
  scale: number;
  tone: Tone;
}) {
  // Task items are read-only boxes: the person answers in the sheet, not here.
  const box: SFSymbol | null = item.task ? (item.checked ? "checkmark.square" : "square") : null;
  return (
    <View
      accessibilityLabel={
        box ? `${item.checked ? "Done" : "Not done"}, ${itemText(item)}` : undefined
      }
      accessible={box ? true : undefined}
      style={styles.item}
    >
      <View style={[styles.marker, { width: box ? Math.ceil(20 * scale) : markerWidth }]}>
        {box ? (
          <SymbolView
            name={box}
            size={Math.round(17 * scale)}
            tintColor={item.checked ? colors.accent : colors.secondaryLabel}
          />
        ) : (
          <Text align="right" color="secondaryLabel" tabular variant="body">
            {marker}
          </Text>
        )}
      </View>
      <View style={styles.itemBody}>
        <Blocks blocks={item.blocks} tone={tone} />
      </View>
    </View>
  );
}

function itemText(item: ListItem): string {
  return item.blocks
    .map((block) => ("spans" in block ? spanText(block.spans) : ""))
    .filter(Boolean)
    .join(" ");
}

function CodeBlock({ code, lang }: { code: string; lang: string | null }) {
  const copy = clipboard
    ? () => {
        clipboard.setString(code);
        AccessibilityInfo.announceForAccessibility("Copied");
      }
    : null;
  return (
    <View style={styles.code}>
      {lang || copy ? (
        <View style={styles.codeHeader}>
          <Text color="secondaryLabel" numberOfLines={1} style={styles.codeLang} variant="footnote">
            {lang ?? ""}
          </Text>
          {copy ? (
            <Button
              accessibilityLabel="Copy Code"
              onPress={copy}
              symbol="doc.on.doc"
              title="Copy"
              variant="plain"
            />
          ) : null}
        </View>
      ) : null}
      <ScrollView
        contentContainerStyle={styles.codeContent}
        horizontal
        showsHorizontalScrollIndicator={false}
      >
        <Text selectable style={styles.codeText} variant="callout">
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

/** Column widths from their longest cell, so short columns stay narrow and long ones wrap. */
const CELL_LETTER = 8.5;
const CELL_MIN = 56;
const CELL_MAX = 240;

function TableView({ table, tone }: { table: Extract<Block, { type: "table" }>; tone: Tone }) {
  const scale = useFontScale();
  const widths = table.header.map((header, column) => {
    const longest = Math.max(
      spanText(header).length,
      ...table.rows.map((row) => spanText(row[column] ?? []).length),
    );
    return Math.round(
      Math.min(CELL_MAX * scale, Math.max(CELL_MIN * scale, (longest * CELL_LETTER + 24) * scale)),
    );
  });
  const align = (column: number): "left" | "center" | "right" => table.align[column] ?? "left";
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.table}>
      <View>
        <View style={styles.tableRow}>
          {table.header.map((cell, column) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: a table's columns are fixed.
              key={column}
              style={[styles.cell, { width: widths[column] }]}
            >
              <Text
                align={align(column)}
                color={tone}
                selectable
                variant="subheadline"
                weight="600"
              >
                <Spans spans={cell} tone={tone} variant="subheadline" />
              </Text>
            </View>
          ))}
        </View>
        {table.rows.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a table's rows are fixed.
          <Fragment key={index}>
            <View style={styles.tableRule} />
            <View style={styles.tableRow}>
              {table.header.map((_, column) => (
                <View
                  // biome-ignore lint/suspicious/noArrayIndexKey: a table's columns are fixed.
                  key={column}
                  style={[styles.cell, { width: widths[column] }]}
                >
                  <Text align={align(column)} color={tone} selectable variant="subheadline">
                    <Spans spans={row[column] ?? []} tone={tone} variant="subheadline" />
                  </Text>
                </View>
              ))}
            </View>
          </Fragment>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  blocks: {
    gap: space.s,
  },
  quote: {
    paddingLeft: space.m,
  },
  rule: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
  },
  list: {
    gap: 6,
  },
  item: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  },
  marker: {
    alignItems: "flex-end",
    justifyContent: "center",
    minHeight: typography.body.lineHeight,
  },
  itemBody: {
    minWidth: 0,
    flex: 1,
  },
  code: {
    overflow: "hidden",
    borderRadius: radius.code,
    borderCurve: "continuous",
    backgroundColor: colors.cell,
  },
  codeHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingLeft: space.s,
    paddingRight: space.xxs,
    paddingTop: space.xxs,
  },
  codeLang: {
    minWidth: 0,
    flex: 1,
  },
  codeContent: {
    paddingHorizontal: space.s,
    paddingBottom: space.s,
    paddingTop: space.xs,
  },
  codeText: {
    fontFamily: MONOSPACE,
  },
  table: {
    flexGrow: 0,
  },
  tableRow: {
    flexDirection: "row",
  },
  tableRule: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
  },
  cell: {
    paddingVertical: space.xs,
    paddingRight: space.s,
  },
});
