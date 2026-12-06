import { type SFSymbol, SymbolView } from "expo-symbols";
import {
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  type LayoutChangeEvent,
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
type HorizontalTouchCallback = (active: boolean) => void;

const HorizontalTouchContext = createContext<HorizontalTouchCallback | undefined>(undefined);

/**
 * Tracks touch/drag state on horizontal code-block and table `ScrollView`s so an
 * enclosing swipe gesture (such as `DeckCard`) yields horizontal drags to them.
 */
function useHorizontalTouchGuard() {
  const onHorizontalTouchChange = useContext(HorizontalTouchContext);
  const callbackRef = useRef(onHorizontalTouchChange);
  callbackRef.current = onHorizontalTouchChange;
  const stateRef = useRef({ touching: false, dragging: false, active: false });

  const sync = () => {
    const state = stateRef.current;
    const next = state.touching || state.dragging;
    if (next === state.active) return;
    state.active = next;
    callbackRef.current?.(next);
  };

  useEffect(
    () => () => {
      if (stateRef.current.active) {
        stateRef.current.touching = false;
        stateRef.current.dragging = false;
        stateRef.current.active = false;
        callbackRef.current?.(false);
      }
    },
    [],
  );

  return {
    onTouchStart: () => {
      stateRef.current.touching = true;
      sync();
    },
    onTouchEnd: () => {
      stateRef.current.touching = false;
      sync();
    },
    onTouchCancel: () => {
      stateRef.current.touching = false;
      sync();
    },
    onScrollBeginDrag: () => {
      stateRef.current.dragging = true;
      sync();
    },
    onScrollEndDrag: () => {
      stateRef.current.dragging = false;
      sync();
    },
    onMomentumScrollEnd: () => {
      stateRef.current.dragging = false;
      sync();
    },
  };
}

export const Markdown = memo(function Markdown({
  source,
  onHorizontalTouchChange,
}: {
  source: string;
  onHorizontalTouchChange?: HorizontalTouchCallback;
}) {
  const blocks = useMemo(() => markdownBlocks(source), [source]);
  return (
    <HorizontalTouchContext.Provider value={onHorizontalTouchChange}>
      <Blocks blocks={blocks} tone="label" />
    </HorizontalTouchContext.Provider>
  );
});

/**
 * The space above a block (AV-11): a heading sits 20 pt under what comes
 * before it and 8 pt over what it introduces; other blocks are 12 pt apart.
 */
function blockSpacing(block: Block, previous: Block | undefined): number {
  if (!previous) return 0;
  if (block.type === "heading") return space.l;
  if (previous.type === "heading") return space.xs;
  return space.s;
}

function Blocks({ blocks, tone }: { blocks: readonly Block[]; tone: Tone }) {
  return (
    <View>
      {blocks.map((block, index) => (
        // Blocks never reorder: their place is their identity.
        // biome-ignore lint/suspicious/noArrayIndexKey: a body's blocks are fixed.
        <View key={index} style={{ marginTop: blockSpacing(block, blocks[index - 1]) }}>
          <BlockView block={block} tone={tone} />
        </View>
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
          <Spans
            spans={block.spans}
            tone={tone}
            variant={heading.variant}
            weight={heading.weight}
          />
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
 * paragraph's variant, weight and colour: the `Text` primitive sets size,
 * Dynamic Type, weight and a colour of its own, so a heading's or a table
 * header's 600 has to reach every run or the ramp's 400 wins (AV-06).
 */
function Spans({
  spans,
  variant,
  tone,
  weight,
}: {
  spans: readonly Span[];
  variant: TextVariant;
  tone: Tone;
  weight?: "600";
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
            style={spanStyle(span, variant, weight)}
            variant={variant}
            weight={weight}
          >
            {span.text}
          </Text>
        );
      })}
    </>
  );
}

function spanStyle(span: Span, variant: TextVariant, weight?: "600"): TextStyle | null {
  const style: TextStyle = {};
  const ramp: TypeRamp = typography[variant];
  // Bold inside a heading or a header cell goes one step heavier.
  if (span.strong) style.fontWeight = (weight ?? ramp.fontWeight) === "400" ? "600" : "700";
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
  const flash = useFlashWhenWider();
  const horizontalTouch = useHorizontalTouchGuard();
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
        onContentSizeChange={flash.onContentSizeChange}
        onLayout={flash.onLayout}
        onMomentumScrollEnd={horizontalTouch.onMomentumScrollEnd}
        onScrollBeginDrag={horizontalTouch.onScrollBeginDrag}
        onScrollEndDrag={horizontalTouch.onScrollEndDrag}
        onTouchCancel={horizontalTouch.onTouchCancel}
        onTouchEnd={horizontalTouch.onTouchEnd}
        onTouchStart={horizontalTouch.onTouchStart}
        ref={flash.ref}
      >
        <Text selectable style={styles.codeText} variant="callout">
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

/**
 * A wide table or code line scrolls sideways (AV-12, AR1-12): its scroll
 * indicator shows, and flashes once when it first lays out wider than its
 * column, so the hidden columns announce themselves. No fades (DESIGN 1.2).
 */
function useFlashWhenWider() {
  const ref = useRef<ScrollView>(null);
  const sizes = useRef({ content: 0, view: 0, flashed: false });
  const check = () => {
    const current = sizes.current;
    if (current.flashed || current.view === 0 || current.content <= current.view + 1) return;
    current.flashed = true;
    ref.current?.flashScrollIndicators();
  };
  return {
    ref,
    onLayout: (event: LayoutChangeEvent) => {
      sizes.current.view = event.nativeEvent.layout.width;
      check();
    },
    onContentSizeChange: (width: number) => {
      sizes.current.content = width;
      check();
    },
  };
}

/** Column widths from their longest cell, so short columns stay narrow and long ones wrap. */
const CELL_LETTER = 8.5;
/** A cell's longest word, on the wide side (semibold headers), so a fitted column never splits it. */
const WORD_LETTER = 9.5;
const CELL_MIN = 56;
const CELL_MAX = 240;

/**
 * Each column at its natural width (longest cell); when that is wider than
 * the body but the columns fit with their text wrapped (never narrower than
 * their longest word), they shrink in proportion so the whole table shows
 * (AR1-12). Otherwise the table keeps its widths and scrolls.
 */
export function columnWidths(
  cells: readonly (readonly string[])[],
  available: number,
  scale: number,
): number[] {
  const columns = cells[0]?.length ?? 0;
  const natural: number[] = [];
  const floors: number[] = [];
  for (let column = 0; column < columns; column += 1) {
    const texts = cells.map((row) => row[column] ?? "");
    const longest = Math.max(...texts.map((text) => text.length));
    const word = Math.max(...texts.flatMap((text) => text.split(/\s+/).map((part) => part.length)));
    const width = Math.round(
      Math.min(CELL_MAX * scale, Math.max(CELL_MIN * scale, (longest * CELL_LETTER + 24) * scale)),
    );
    natural.push(width);
    floors.push(
      Math.min(width, Math.round(Math.max(CELL_MIN * scale, (word * WORD_LETTER + 12) * scale))),
    );
  }
  const total = natural.reduce((sum, width) => sum + width, 0);
  const least = floors.reduce((sum, width) => sum + width, 0);
  if (available <= 0 || total <= available || least > available || total === least) return natural;
  const share = (available - least) / (total - least);
  return natural.map((width, column) => {
    const floor = floors[column] ?? width;
    return Math.floor(floor + (width - floor) * share);
  });
}

function TableView({ table, tone }: { table: Extract<Block, { type: "table" }>; tone: Tone }) {
  const scale = useFontScale();
  const flash = useFlashWhenWider();
  const horizontalTouch = useHorizontalTouchGuard();
  const [available, setAvailable] = useState(0);
  const cells = useMemo(
    () => [
      table.header.map((cell) => spanText(cell)),
      ...table.rows.map((row) => table.header.map((_, column) => spanText(row[column] ?? []))),
    ],
    [table],
  );
  const widths = columnWidths(cells, available, scale);
  const align = (column: number): "left" | "center" | "right" => table.align[column] ?? "left";
  return (
    <ScrollView
      horizontal
      onContentSizeChange={flash.onContentSizeChange}
      onLayout={(event) => {
        setAvailable(Math.floor(event.nativeEvent.layout.width));
        flash.onLayout(event);
      }}
      onMomentumScrollEnd={horizontalTouch.onMomentumScrollEnd}
      onScrollBeginDrag={horizontalTouch.onScrollBeginDrag}
      onScrollEndDrag={horizontalTouch.onScrollEndDrag}
      onTouchCancel={horizontalTouch.onTouchCancel}
      onTouchEnd={horizontalTouch.onTouchEnd}
      onTouchStart={horizontalTouch.onTouchStart}
      ref={flash.ref}
      style={styles.table}
    >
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
                <Spans spans={cell} tone={tone} variant="subheadline" weight="600" />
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
