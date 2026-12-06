import { isPlainWebUrl, stripBidiControls } from "@hark/contracts";
import { Fragment, type ReactNode, useMemo } from "react";
import { ArrowUpRightIcon, CheckIcon, cn } from "../../ui";

/** Common named character references decoded for readable agent prose. */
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
  middot: "·",
  bull: "•",
  times: "×",
  larr: "←",
  rarr: "→",
};

function decodeEntities(text: string): string {
  const decoded = text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, ref: string) => {
    if (ref.startsWith("#x") || ref.startsWith("#X")) {
      const code = Number.parseInt(ref.slice(2), 16);
      return Number.isFinite(code) &&
        code >= 0x20 &&
        code <= 0x10ffff &&
        (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : match;
    }
    if (ref.startsWith("#")) {
      const code = Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(code) &&
        code >= 0x20 &&
        code <= 0x10ffff &&
        (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : match;
    }
    const key = ref.toLowerCase();
    return Object.hasOwn(NAMED_ENTITIES, key) ? (NAMED_ENTITIES[key] as string) : match;
  });
  return stripBidiControls(decoded);
}

/** True only for plain `http:` / `https:` URLs without userinfo. */
export function isSafeWebUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || !isPlainWebUrl(trimmed)) return false;
  if (/^[a-z][a-z\d+.-]*:\/\/[^/?#]*@/i.test(trimmed)) return false;
  return true;
}

/** True only for plain `https:` URLs without userinfo (used for external context links). */
export function isSafeHttpsUrl(raw: string): boolean {
  if (!isSafeWebUrl(raw)) return false;
  try {
    return new URL(raw.trim()).protocol === "https:";
  } catch {
    return false;
  }
}

type InlineNode =
  | { key: string; type: "text"; text: string }
  | { key: string; type: "br" }
  | { key: string; type: "code"; text: string }
  | { key: string; type: "strong"; children: InlineNode[] }
  | { key: string; type: "em"; children: InlineNode[] }
  | { key: string; type: "del"; children: InlineNode[] }
  | { key: string; type: "link"; href: string; children: InlineNode[] };

type TableAlign = "left" | "center" | "right" | null;

interface ListItemNode {
  key: string;
  task: boolean;
  checked: boolean;
  children: BlockNode[];
}

type BlockNode =
  | { key: string; type: "heading"; level: number; children: InlineNode[] }
  | { key: string; type: "paragraph"; children: InlineNode[] }
  | { key: string; type: "code"; lang: string | null; text: string }
  | { key: string; type: "rule" }
  | { key: string; type: "quote"; children: BlockNode[] }
  | { key: string; type: "list"; ordered: boolean; start: number; items: ListItemNode[] }
  | {
      key: string;
      type: "table";
      align: TableAlign[];
      header: { key: string; children: InlineNode[] }[];
      rows: { key: string; cells: { key: string; children: InlineNode[] }[] }[];
    };

const MAX_NESTING = 3;

function createKeyGen() {
  let seq = 0;
  return (prefix: string) => `${prefix}-${++seq}`;
}

/** Find matching closing `)` accounting for one level of balanced parentheses in URLs. */
function findLinkClose(text: string, startAfterOpenParen: number): number {
  let depth = 1;
  let i = startAfterOpenParen;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    } else if (ch === "\n") {
      return -1;
    }
    i += 1;
  }
  return -1;
}

/** Strip optional title (`https://x "title"`) and enclosing angle brackets from a Markdown link target. */
function extractLinkTarget(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("<")) {
    const close = trimmed.indexOf(">");
    return close > 1 ? trimmed.slice(1, close).trim() : trimmed;
  }
  const space = trimmed.search(/\s/);
  return space === -1 ? trimmed : trimmed.slice(0, space);
}

function findBracketClose(text: string, openIndex: number): number {
  let depth = 0;
  let i = openIndex;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const tickEnd = text.indexOf("`", i + 1);
      if (tickEnd !== -1) {
        i = tickEnd + 1;
        continue;
      }
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function parseInline(
  source: string,
  nextKey: (prefix: string) => string,
  inLink = false,
  depth = 0,
): InlineNode[] {
  const nodes: InlineNode[] = [];
  let buffer = "";

  const flush = () => {
    if (buffer) {
      nodes.push({ key: nextKey("t"), type: "text", text: decodeEntities(buffer) });
      buffer = "";
    }
  };

  if (depth > 6) {
    return [{ key: nextKey("t"), type: "text", text: decodeEntities(source) }];
  }

  let i = 0;
  while (i < source.length) {
    const ch = source[i] as string;

    // Hard line break encoded during paragraph joining
    if (ch === "\n") {
      flush();
      nodes.push({ key: nextKey("br"), type: "br" });
      i += 1;
      continue;
    }

    // Backslash escape for ASCII punctuation
    if (
      ch === "\\" &&
      i + 1 < source.length &&
      /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(source[i + 1] as string)
    ) {
      buffer += source[i + 1];
      i += 2;
      continue;
    }

    // Inline code span (` or ``)
    if (ch === "`") {
      let tickLen = 0;
      while (source[i + tickLen] === "`") tickLen += 1;
      const delim = "`".repeat(tickLen);
      const close = source.indexOf(delim, i + tickLen);
      if (close !== -1) {
        flush();
        let inner = source.slice(i + tickLen, close).replace(/\n/g, " ");
        if (inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") && inner.trim()) {
          inner = inner.slice(1, -1);
        }
        nodes.push({ key: nextKey("c"), type: "code", text: inner });
        i = close + tickLen;
        continue;
      }
      buffer += delim;
      i += tickLen;
      continue;
    }

    // Markdown image: never auto-fetched from arbitrary external origins; render as a safe link or plain text.
    if (ch === "!" && source[i + 1] === "[") {
      const closeBracket = findBracketClose(source, i + 1);
      if (closeBracket !== -1 && source[closeBracket + 1] === "(") {
        const closeParen = findLinkClose(source, closeBracket + 2);
        if (closeParen !== -1) {
          const alt = decodeEntities(source.slice(i + 2, closeBracket)).trim();
          const target = decodeEntities(
            extractLinkTarget(source.slice(closeBracket + 2, closeParen)),
          );
          const label = `Image: ${alt || target}`;
          flush();
          if (!inLink && isSafeWebUrl(target)) {
            nodes.push({
              key: nextKey("img"),
              type: "link",
              href: target,
              children: [{ key: nextKey("t"), type: "text", text: label }],
            });
          } else {
            nodes.push({ key: nextKey("t"), type: "text", text: label });
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Markdown link [label](url)
    if (ch === "[") {
      const closeBracket = findBracketClose(source, i);
      if (closeBracket !== -1 && source[closeBracket + 1] === "(") {
        const closeParen = findLinkClose(source, closeBracket + 2);
        if (closeParen !== -1) {
          const inner = source.slice(i + 1, closeBracket);
          const target = decodeEntities(
            extractLinkTarget(source.slice(closeBracket + 2, closeParen)),
          );
          flush();
          if (!inLink && isSafeWebUrl(target)) {
            const labelNodes = inner
              ? parseInline(inner, nextKey, true, depth + 1)
              : [{ key: nextKey("t"), type: "text" as const, text: target }];
            nodes.push({
              key: nextKey("a"),
              type: "link",
              href: target,
              children: labelNodes,
            });
          } else {
            // Rejected scheme (javascript:, data:, etc.) or nested link -> keep label as plain text.
            nodes.push(...parseInline(inner || target, nextKey, inLink, depth + 1));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Angle-bracket autolink <https://...>
    if (!inLink && ch === "<") {
      const match = /^<(https?:\/\/[^\s<>]+)>/i.exec(source.slice(i));
      if (match?.[1] && isSafeWebUrl(match[1])) {
        flush();
        nodes.push({
          key: nextKey("a"),
          type: "link",
          href: match[1],
          children: [{ key: nextKey("t"), type: "text", text: match[1] }],
        });
        i += match[0].length;
        continue;
      }
    }

    // Bare http(s) autolink
    if (
      !inLink &&
      (ch === "h" || ch === "H") &&
      (i === 0 || /[\s([{"']/.test(source[i - 1] as string))
    ) {
      const match = /^https?:\/\/[^\s<>()[\]]+(?:\([^\s<>()]*\)[^\s<>()[\]]*)*/i.exec(
        source.slice(i),
      );
      if (match?.[0]) {
        let candidate = match[0];
        while (/[.,;:!?'"`]$/.test(candidate)) candidate = candidate.slice(0, -1);
        if (isSafeWebUrl(candidate)) {
          flush();
          nodes.push({
            key: nextKey("a"),
            type: "link",
            href: candidate,
            children: [{ key: nextKey("t"), type: "text", text: candidate }],
          });
          i += candidate.length;
          continue;
        }
      }
    }

    // Bold+Italic (*** or ___)
    if ((ch === "*" || ch === "_") && source.slice(i, i + 3) === ch.repeat(3)) {
      const delim = ch.repeat(3);
      const close = source.indexOf(delim, i + 3);
      if (close > i + 3) {
        flush();
        nodes.push({
          key: nextKey("b"),
          type: "strong",
          children: [
            {
              key: nextKey("em"),
              type: "em",
              children: parseInline(source.slice(i + 3, close), nextKey, inLink, depth + 1),
            },
          ],
        });
        i = close + 3;
        continue;
      }
    }

    // Bold (** or __)
    if ((ch === "*" || ch === "_") && source[i + 1] === ch) {
      const delim = ch + ch;
      const prevWord = ch === "_" && i > 0 && /\w/.test(source[i - 1] as string);
      if (!prevWord) {
        const close = source.indexOf(delim, i + 2);
        const nextWord = ch === "_" && close !== -1 && /\w/.test(source[close + 2] ?? "");
        if (close > i + 2 && !nextWord) {
          const inner = source.slice(i + 2, close);
          if (inner.trim()) {
            flush();
            nodes.push({
              key: nextKey("b"),
              type: "strong",
              children: parseInline(inner, nextKey, inLink, depth + 1),
            });
            i = close + 2;
            continue;
          }
        }
      }
    }

    // Strikethrough (~~)
    if (ch === "~" && source[i + 1] === "~") {
      const close = source.indexOf("~~", i + 2);
      if (close > i + 2) {
        const inner = source.slice(i + 2, close);
        if (inner.trim()) {
          flush();
          nodes.push({
            key: nextKey("del"),
            type: "del",
            children: parseInline(inner, nextKey, inLink, depth + 1),
          });
          i = close + 2;
          continue;
        }
      }
    }

    // Italic (* or _)
    if (ch === "*" || ch === "_") {
      const prevWord = ch === "_" && i > 0 && /\w/.test(source[i - 1] as string);
      const nextSpace = !source[i + 1] || /\s/.test(source[i + 1] as string);
      if (!prevWord && !nextSpace) {
        let close = -1;
        let scan = i + 1;
        let nestedBold = false;
        while (scan < source.length) {
          if (source[scan] === "\\") {
            scan += 2;
            continue;
          }
          if (source[scan] === "`") {
            const endTick = source.indexOf("`", scan + 1);
            if (endTick !== -1) {
              scan = endTick + 1;
              continue;
            }
          }
          if (source[scan] === ch) {
            let runEnd = scan;
            while (source[runEnd] === ch) runEnd += 1;
            const runLen = runEnd - scan;
            const prevIsSpace = /\s/.test(source[scan - 1] as string);
            const nextIsSpace = !source[runEnd] || /\s/.test(source[runEnd] as string);
            if (runLen === 2) {
              if (!nestedBold && !nextIsSpace) nestedBold = true;
              else if (nestedBold && !prevIsSpace) nestedBold = false;
              scan = runEnd;
              continue;
            }
            if (
              (runLen === 1 || (runLen === 3 && nestedBold)) &&
              !prevIsSpace &&
              !(ch === "_" && /\w/.test(source[runEnd] ?? ""))
            ) {
              close = runEnd - 1;
              break;
            }
            scan = runEnd;
            continue;
          }
          scan += 1;
        }
        if (close > i + 1) {
          flush();
          nodes.push({
            key: nextKey("em"),
            type: "em",
            children: parseInline(source.slice(i + 1, close), nextKey, inLink, depth + 1),
          });
          i = close + 1;
          continue;
        }
      }
    }

    buffer += ch;
    i += 1;
  }

  flush();
  return nodes;
}

const RULE_RE = /^\s{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const HEADING_RE = /^\s{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE_RE = /^\s{0,3}> ?(.*)$/;
const UL_RE = /^([ \t]*)([-*+])[ \t]+(.*)$/;
const OL_RE = /^([ \t]*)(\d{1,9})[.)][ \t]+(.*)$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let i = 0;
  let inCode = false;
  while (i < trimmed.length) {
    const ch = trimmed[i] as string;
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlign[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return aligns;
}

function isTableStart(lines: string[], index: number): boolean {
  const header = lines[index];
  const sep = lines[index + 1];
  if (!header || !sep || !header.includes("|")) return false;
  const aligns = parseTableSeparator(sep);
  if (!aligns) return false;
  return splitTableRow(header).length === aligns.length;
}

function isBlockBoundary(lines: string[], index: number): boolean {
  const line = lines[index];
  if (line === undefined || line.trim() === "") return true;
  if (FENCE_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (RULE_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (UL_RE.test(line) || OL_RE.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function indentWidth(raw: string): number {
  let width = 0;
  for (const ch of raw) width += ch === "\t" ? 2 : 1;
  return width;
}

function parseBlocks(lines: string[], nextKey: (prefix: string) => string, depth = 0): BlockNode[] {
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] as string;
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch?.[1]) {
      const fenceChar = fenceMatch[1][0] as string;
      const fenceLen = fenceMatch[1].length;
      const lang = (fenceMatch[2] ?? "").trim().split(/\s+/)[0] || null;
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      while (i < lines.length && !closeRe.test(lines[i] as string)) {
        codeLines.push(lines[i] as string);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ key: nextKey("pre"), type: "code", lang, text: codeLines.join("\n") });
      continue;
    }

    // ATX heading
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch?.[1]) {
      blocks.push({
        key: nextKey("h"),
        type: "heading",
        level: headingMatch[1].length,
        children: parseInline((headingMatch[2] ?? "").trim(), nextKey),
      });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (RULE_RE.test(line)) {
      blocks.push({ key: nextKey("hr"), type: "rule" });
      i += 1;
      continue;
    }

    // Blockquote
    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qm = QUOTE_RE.exec(lines[i] as string);
        if (!qm) break;
        quoteLines.push(qm[1] ?? "");
        i += 1;
      }
      blocks.push({
        key: nextKey("q"),
        type: "quote",
        children:
          depth < MAX_NESTING
            ? parseBlocks(quoteLines, nextKey, depth + 1)
            : [
                {
                  key: nextKey("p"),
                  type: "paragraph",
                  children: parseInline(quoteLines.join("\n"), nextKey),
                },
              ],
      });
      continue;
    }

    // GFM table
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRow(line);
      const align = parseTableSeparator(lines[i + 1] as string) ?? headerCells.map(() => null);
      const rows: { key: string; cells: { key: string; children: InlineNode[] }[] }[] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i] as string;
        if (rowLine.trim() === "" || !rowLine.includes("|")) break;
        if (FENCE_RE.test(rowLine) || HEADING_RE.test(rowLine) || QUOTE_RE.test(rowLine)) break;
        const parsedCells = splitTableRow(rowLine);
        rows.push({
          key: nextKey("tr"),
          cells: align.map((_, colIdx) => ({
            key: nextKey("td"),
            children: parseInline(parsedCells[colIdx] ?? "", nextKey),
          })),
        });
        i += 1;
      }
      blocks.push({
        key: nextKey("tbl"),
        type: "table",
        align,
        header: headerCells.map((cell) => ({
          key: nextKey("th"),
          children: parseInline(cell, nextKey),
        })),
        rows,
      });
      continue;
    }

    // List (ordered or unordered)
    const ulMatch = UL_RE.exec(line);
    const olMatch = ulMatch ? null : OL_RE.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const start = olMatch ? Math.max(1, Number.parseInt(olMatch[2] ?? "1", 10)) : 1;
      const baseIndent = indentWidth(ulMatch?.[1] ?? olMatch?.[1] ?? "");
      const items: ListItemNode[] = [];

      while (i < lines.length) {
        const cur = lines[i] as string;
        if (cur.trim() === "") {
          const next = lines[i + 1];
          if (next === undefined) {
            i += 1;
            break;
          }
          const nextList = ordered ? OL_RE.exec(next) : UL_RE.exec(next);
          if (nextList && indentWidth(nextList[1] ?? "") === baseIndent) {
            i += 1;
            continue;
          }
          break;
        }
        const m = ordered ? OL_RE.exec(cur) : UL_RE.exec(cur);
        if (!m || indentWidth(m[1] ?? "") !== baseIndent) break;

        let firstContent = m[3] ?? "";
        let task = false;
        let checked = false;
        if (!ordered) {
          const taskMatch = /^\[([ xX])\][ \t]+(.*)$/.exec(firstContent);
          if (taskMatch) {
            task = true;
            checked = taskMatch[1]?.toLowerCase() === "x";
            firstContent = taskMatch[2] ?? "";
          }
        }

        const itemLines = [firstContent];
        i += 1;
        while (i < lines.length) {
          const cont = lines[i] as string;
          if (cont.trim() === "") {
            const after = lines[i + 1];
            if (after !== undefined && indentWidth(/^[ \t]*/.exec(after)?.[0] ?? "") > baseIndent) {
              itemLines.push("");
              i += 1;
              continue;
            }
            break;
          }
          const contIndent = indentWidth(/^[ \t]*/.exec(cont)?.[0] ?? "");
          if (contIndent > baseIndent) {
            // Dedent by at least 2 spaces relative to baseIndent
            const stripped = cont.replace(new RegExp(`^[ \\t]{1,${baseIndent + 2}}`), "");
            itemLines.push(stripped);
            i += 1;
            continue;
          }
          break;
        }

        const itemChildren =
          depth < MAX_NESTING
            ? parseBlocks(itemLines, nextKey, depth + 1)
            : [
                {
                  key: nextKey("p"),
                  type: "paragraph" as const,
                  children: parseInline(itemLines.join(" "), nextKey),
                },
              ];

        items.push({ key: nextKey("li"), task, checked, children: itemChildren });
      }

      blocks.push({ key: nextKey("list"), type: "list", ordered, start, items });
      continue;
    }

    // Paragraph: collect contiguous non-boundary lines
    const parts: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] as string;
      const hardBreak = / {2,}$/.test(cur) || cur.endsWith("\\");
      parts.push(cur.replace(/(?: {2,}|\\)$/, "") + (hardBreak ? "\n" : ""));
      i += 1;
      if (i < lines.length && isBlockBoundary(lines, i)) break;
    }
    const joined = parts
      .map((part, idx) => (part.endsWith("\n") || idx === parts.length - 1 ? part : `${part} `))
      .join("")
      .trim();
    if (joined) {
      blocks.push({ key: nextKey("p"), type: "paragraph", children: parseInline(joined, nextKey) });
    }
  }

  return blocks;
}

function renderInline(nodes: InlineNode[]): ReactNode {
  return nodes.map((node) => {
    switch (node.type) {
      case "text":
        return <Fragment key={node.key}>{node.text}</Fragment>;
      case "br":
        return <br key={node.key} />;
      case "code":
        return (
          <code
            className="rounded-inner border border-edge bg-pit px-1.5 py-0.5 font-mono text-micro break-words text-fg"
            key={node.key}
          >
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong className="font-semibold text-fg" key={node.key}>
            {renderInline(node.children)}
          </strong>
        );
      case "em":
        return (
          <em className="italic" key={node.key}>
            {renderInline(node.children)}
          </em>
        );
      case "del":
        return (
          <del className="text-fg-muted line-through" key={node.key}>
            {renderInline(node.children)}
          </del>
        );
      case "link":
        return (
          <a
            className="link inline-flex max-w-full items-baseline gap-0.5 break-all"
            href={node.href}
            key={node.key}
            rel="noopener noreferrer"
            target="_blank"
            title={node.href}
          >
            <span>{renderInline(node.children)}</span>
            <ArrowUpRightIcon className="size-3 shrink-0 self-center opacity-75" />
          </a>
        );
      default:
        return null;
    }
  });
}

const HEADING_CLASSES: Record<number, string> = {
  1: "text-[1.0625rem] leading-6 font-medium text-fg",
  2: "text-body font-medium text-fg",
  3: "text-table font-medium text-fg",
  4: "text-small font-medium text-fg",
  5: "text-small font-medium text-fg-muted",
  6: "text-micro font-medium tracking-[0.04em] uppercase text-fg-muted",
};

const ALIGN_CLASS: Record<Exclude<TableAlign, null>, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

function renderBlocks(blocks: BlockNode[]): ReactNode {
  return blocks.map((block) => {
    switch (block.type) {
      case "heading": {
        const cls = HEADING_CLASSES[block.level] ?? HEADING_CLASSES[4];
        const content = renderInline(block.children);
        if (block.level === 1)
          return (
            <h3 className={cn("pt-1", cls)} key={block.key}>
              {content}
            </h3>
          );
        if (block.level === 2)
          return (
            <h4 className={cn("pt-1", cls)} key={block.key}>
              {content}
            </h4>
          );
        return (
          <h5 className={cn("pt-0.5", cls)} key={block.key}>
            {content}
          </h5>
        );
      }
      case "paragraph":
        return (
          <p className="text-table leading-6 text-pretty text-fg/90" key={block.key}>
            {renderInline(block.children)}
          </p>
        );
      case "code":
        return (
          <div
            className="sunk min-w-0 max-w-full overflow-hidden rounded-control bg-pit"
            key={block.key}
          >
            {block.lang ? (
              <div className="border-b border-edge px-3 py-1 font-mono text-[11px] text-fg-muted">
                {block.lang}
              </div>
            ) : null}
            <pre className="overflow-x-auto p-3 font-mono text-micro leading-5 text-fg">
              <code>{block.text}</code>
            </pre>
          </div>
        );
      case "rule":
        return <hr className="border-0 border-t border-edge" key={block.key} />;
      case "quote":
        return (
          <blockquote
            className="space-y-2 rounded-control border border-edge bg-pit px-3.5 py-2.5 text-fg-muted"
            key={block.key}
          >
            {renderBlocks(block.children)}
          </blockquote>
        );
      case "list": {
        const ListTag = block.ordered ? "ol" : "ul";
        const allTasks =
          !block.ordered && block.items.length > 0 && block.items.every((item) => item.task);
        return (
          <ListTag
            className={cn(
              "space-y-1.5 text-table leading-6 text-fg/90",
              block.ordered
                ? "list-decimal pl-5 marker:text-fg-muted marker:tabular-nums"
                : allTasks
                  ? "list-none pl-0"
                  : "list-disc pl-5 marker:text-fg-disabled",
            )}
            key={block.key}
            start={block.ordered && block.start !== 1 ? block.start : undefined}
          >
            {block.items.map((item) => (
              <li
                className={cn(
                  item.task && "flex list-none items-start gap-2",
                  item.task && !allTasks && "-ml-5",
                )}
                key={item.key}
              >
                {item.task ? (
                  <span
                    aria-label={item.checked ? "Checked" : "Unchecked"}
                    className={cn(
                      "mt-1 inline-grid size-4 shrink-0 place-items-center rounded-[4px] border",
                      item.checked
                        ? "border-edge-focus bg-control text-fg"
                        : "sunk bg-pit text-transparent",
                    )}
                    role="img"
                  >
                    <CheckIcon className="size-3" />
                  </span>
                ) : null}
                <div className="min-w-0 flex-1 space-y-1.5">{renderBlocks(item.children)}</div>
              </li>
            ))}
          </ListTag>
        );
      }
      case "table":
        return (
          <div
            className="min-w-0 max-w-full overflow-x-auto rounded-control border border-edge bg-pit"
            key={block.key}
          >
            <table className="w-full border-collapse text-left text-small">
              <thead>
                <tr className="border-b border-edge bg-band">
                  {block.header.map((cell, colIdx) => {
                    const align = block.align[colIdx] ?? null;
                    return (
                      <th
                        className={cn(
                          "px-3 py-2 font-medium whitespace-nowrap text-fg-muted",
                          align && ALIGN_CLASS[align],
                        )}
                        key={cell.key}
                        scope="col"
                      >
                        {renderInline(cell.children)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-edge">
                {block.rows.map((row) => (
                  <tr key={row.key}>
                    {row.cells.map((cell, colIdx) => {
                      const align = block.align[colIdx] ?? null;
                      return (
                        <td
                          className={cn(
                            "px-3 py-2 align-top text-fg/90",
                            align && ALIGN_CLASS[align],
                          )}
                          key={cell.key}
                        >
                          {renderInline(cell.children)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return null;
    }
  });
}

/**
 * Safe React Markdown renderer for agent-authored ask bodies.
 * Never injects raw HTML strings, strips bidi controls, rejects
 * non-`http(s):` or userinfo URLs, and never auto-fetches remote images.
 */
export function AskMarkdown({ content, className }: { content: string; className?: string }) {
  const blocks = useMemo(() => {
    const clean = stripBidiControls(content).replace(/\r\n?/g, "\n");
    return parseBlocks(clean.split("\n"), createKeyGen());
  }, [content]);

  if (blocks.length === 0) return null;
  return (
    <div className={cn("min-w-0 space-y-3 break-words", className)}>{renderBlocks(blocks)}</div>
  );
}
