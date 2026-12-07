import { tapDestinationUrlSchema } from "@hark/contracts";
import { lexer, type Token, type Tokens } from "marked";

/**
 * An ask's Markdown body (SPEC 6.5) as a small render model that
 * `src/components/asks/markdown.tsx` draws with native text views. The body
 * is written by an agent, so nothing here is HTML: `marked` only lexes it,
 * raw HTML stays literal text, images are never fetched (they become a link
 * that asks first) and a link is only a link when the app may open it.
 *
 * Pure (no React Native imports), so it stays unit-testable.
 */

/** A run of inline text with its styles. */
export interface Span {
  text: string;
  strong?: true;
  em?: true;
  code?: true;
  del?: true;
  /**
   * Tapping opens `href` through the app's one external-link path;
   * `confirm` when the visible text differs from the target, so a link
   * written as one address never quietly opens another.
   */
  link?: { href: string; confirm: boolean };
}

export interface ListItem {
  /** A task item ("- [ ] …"): a read-only box, ticked when `checked`. */
  task: boolean;
  checked: boolean;
  blocks: Block[];
}

export type Block =
  | { type: "heading"; level: number; spans: Span[] }
  | { type: "paragraph"; spans: Span[] }
  | { type: "list"; ordered: boolean; start: number; depth: number; items: ListItem[] }
  | { type: "code"; text: string; lang: string | null }
  | { type: "quote"; blocks: Block[] }
  | {
      type: "table";
      align: ("left" | "center" | "right" | null)[];
      header: Span[][];
      rows: Span[][][];
    }
  | { type: "rule" };

/** Lists nest at most this deep; deeper items stay at the last level. */
export const MAX_LIST_DEPTH = 3;

/**
 * Character references marked keeps as written (it decodes numeric ones):
 * the common named ones, so "R&amp;D" reads "R&D". Anything else stays as
 * typed, which is what a reader of the source would see.
 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  times: "×",
  divide: "÷",
  deg: "°",
  plusmn: "±",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
};

function decodeEntities(text: string): string {
  return text.replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name] ?? match);
}

/** Schemes that re-enter Hark or its dev launcher: never a link (like `openExternalLink`). */
const SELF_SCHEMES = new Set([
  "sidetone:",
  "hark:",
  "page.sidetone.app:",
  "ceo.ryan.hark:",
  "exp+hark:",
  "exp:",
  "exps:",
]);

/**
 * Whether the app would open `href` at all; anything else stays plain text.
 * A link with user info ("https://github.com@evil.example") names one host
 * and opens another, so it is never a link (AR1-11), as ask links aren't.
 */
function openable(href: string): boolean {
  if (!tapDestinationUrlSchema.safeParse(href).success) return false;
  try {
    const url = new URL(href);
    // React Native's URL reads user info with a lower-case-only pattern: check the authority too.
    if (url.username || url.password || /^[a-z][a-z\d+.-]*:\/\/[^/?#]*@/i.test(href)) return false;
    return (
      !SELF_SCHEMES.has(url.protocol.toLowerCase()) &&
      url.hostname.toLowerCase() !== "expo-development-client"
    );
  } catch {
    return false;
  }
}

type Style = Omit<Span, "text">;

function plainText(tokens: readonly Token[] | undefined): string {
  return (tokens ?? [])
    .map((token) => {
      if (token.type === "br") return "\n";
      if ("tokens" in token && token.tokens && token.tokens.length > 0) {
        return plainText(token.tokens);
      }
      const text = (token as { text?: unknown }).text;
      return decodeEntities(typeof text === "string" ? text : token.raw);
    })
    .join("");
}

function inline(tokens: readonly Token[] | undefined, style: Style, out: Span[]): Span[] {
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "strong":
        inline(token.tokens, { ...style, strong: true }, out);
        break;
      case "em":
        inline(token.tokens, { ...style, em: true }, out);
        break;
      case "del":
        inline(token.tokens, { ...style, del: true }, out);
        break;
      case "codespan":
        push(out, { ...style, code: true, text: (token as Tokens.Codespan).text });
        break;
      case "br":
        push(out, { ...style, text: "\n" });
        break;
      case "link": {
        const link = token as Tokens.Link;
        const text = plainText(link.tokens) || link.href;
        if (style.link || !openable(link.href)) {
          inline(link.tokens, style, out);
          break;
        }
        // An autolink's text is its own target ("www.x.com" opens http://www.x.com).
        const confirm = !link.autolink && text !== link.href;
        inline(link.tokens, { ...style, link: { href: link.href, confirm } }, out);
        break;
      }
      case "image": {
        // Never fetched: a link that asks first, with the real address.
        const image = token as Tokens.Image;
        const text = `Image: ${decodeEntities(image.text) || image.href}`;
        if (style.link || !openable(image.href)) push(out, { ...style, text });
        else push(out, { ...style, text, link: { href: image.href, confirm: true } });
        break;
      }
      case "html":
        // Raw HTML is shown as written, never interpreted.
        push(out, { ...style, text: token.raw });
        break;
      case "escape":
        push(out, { ...style, text: (token as Tokens.Escape).text });
        break;
      case "text": {
        const text = token as Tokens.Text;
        if (text.tokens && text.tokens.length > 0) inline(text.tokens, style, out);
        else push(out, { ...style, text: decodeEntities(text.text) });
        break;
      }
      default:
        if ("tokens" in token && token.tokens && token.tokens.length > 0) {
          inline(token.tokens, style, out);
        } else push(out, { ...style, text: token.raw });
    }
  }
  return out;
}

/** Appends a span, joining it to the last one when they look the same. */
function push(out: Span[], span: Span): void {
  if (span.text === "") return;
  const last = out[out.length - 1];
  if (last && sameStyle(last, span)) {
    out[out.length - 1] = { ...last, text: last.text + span.text };
    return;
  }
  out.push(span);
}

function sameStyle(a: Span, b: Span): boolean {
  return (
    a.strong === b.strong &&
    a.em === b.em &&
    a.code === b.code &&
    a.del === b.del &&
    a.link?.href === b.link?.href &&
    a.link?.confirm === b.link?.confirm
  );
}

function spansOf(tokens: readonly Token[] | undefined): Span[] {
  return trimSpans(inline(tokens, {}, []));
}

/** Drops leading and trailing line breaks a paragraph's source may carry. */
function trimSpans(spans: Span[]): Span[] {
  const first = spans[0];
  if (first && !first.code) {
    const text = first.text.replace(/^\n+/, "");
    if (text === "") spans.shift();
    else spans[0] = { ...first, text };
  }
  const last = spans[spans.length - 1];
  if (last && !last.code) {
    const text = last.text.replace(/\n+$/, "");
    if (text === "") spans.pop();
    else spans[spans.length - 1] = { ...last, text };
  }
  return spans;
}

function blocks(tokens: readonly Token[], depth: number): Block[] {
  const out: Block[] = [];
  // The paragraph the last "text" block made, which the next one continues.
  let textParagraph: Extract<Block, { type: "paragraph" }> | null = null;
  for (const token of tokens) {
    const continues: Extract<Block, { type: "paragraph" }> | null = textParagraph;
    textParagraph = null;
    switch (token.type) {
      case "space":
      case "def":
        break;
      case "heading": {
        const heading = token as Tokens.Heading;
        out.push({
          type: "heading",
          level: Math.min(6, Math.max(1, heading.depth)),
          spans: spansOf(heading.tokens),
        });
        break;
      }
      case "paragraph":
        out.push({ type: "paragraph", spans: spansOf((token as Tokens.Paragraph).tokens) });
        break;
      case "text": {
        // Tight list items hold their text as a "text" block.
        const text = token as Tokens.Text;
        const spans = text.tokens
          ? spansOf(text.tokens)
          : trimSpans([{ text: decodeEntities(text.text) }]);
        // Consecutive text blocks (a tight item's lines) read as one paragraph.
        if (continues) {
          continues.spans = [...continues.spans, { text: "\n" }, ...spans];
          textParagraph = continues;
        } else {
          textParagraph = { type: "paragraph", spans };
          out.push(textParagraph);
        }
        break;
      }
      case "list": {
        const list = token as Tokens.List;
        const level = Math.min(depth + 1, MAX_LIST_DEPTH);
        out.push({
          type: "list",
          ordered: list.ordered,
          start: typeof list.start === "number" ? list.start : 1,
          depth: level,
          items: list.items.map((item) => ({
            task: item.task,
            checked: item.checked === true,
            blocks: blocks(
              item.tokens.filter((child) => child.type !== "checkbox"),
              level,
            ),
          })),
        });
        break;
      }
      case "code": {
        const code = token as Tokens.Code;
        out.push({ type: "code", text: code.text, lang: code.lang ? code.lang : null });
        break;
      }
      case "blockquote":
        out.push({ type: "quote", blocks: blocks((token as Tokens.Blockquote).tokens, depth) });
        break;
      case "table": {
        const table = token as Tokens.Table;
        out.push({
          type: "table",
          align: table.align,
          header: table.header.map((cell) => spansOf(cell.tokens)),
          rows: table.rows.map((row) => row.map((cell) => spansOf(cell.tokens))),
        });
        break;
      }
      case "hr":
        out.push({ type: "rule" });
        break;
      case "html":
        // A raw HTML block is shown as the text it is.
        out.push({ type: "paragraph", spans: [{ text: token.raw.replace(/\n+$/, "") }] });
        break;
      default: {
        const raw = token.raw.trim();
        if (raw) out.push({ type: "paragraph", spans: [{ text: raw }] });
      }
    }
  }
  return out;
}

/**
 * The blocks of a Markdown body (GitHub-flavoured: tables, task lists,
 * strikethrough, autolinks). Never throws: a body the lexer can't read is
 * one plain paragraph.
 */
export function markdownBlocks(source: string): Block[] {
  if (!source.trim()) return [];
  try {
    return blocks(lexer(source, { gfm: true }), 0);
  } catch {
    return [{ type: "paragraph", spans: [{ text: source }] }];
  }
}

/** The plain text of some spans, for VoiceOver labels and copies. */
export function spanText(spans: readonly Span[]): string {
  return spans.map((span) => span.text).join("");
}
