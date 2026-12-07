import https from "node:https";
import type { LookupFunction } from "node:net";
import { APP_NAME_MAX_CHARS, type AppPreviewDto } from "@hark/contracts";
import { resolvePublicAddress } from "./interaction-callbacks";

const PREVIEW_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;
const MAX_HTML_BYTES = 262_144;
const MAX_TAG_CHARS = 2_048;
const MAX_ICON_URL_CHARS = 2_048;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const EMPTY_PREVIEW: AppPreviewDto = { name: null, iconUrl: null };

/** Sites name themselves with one of these, in the order a person would expect. */
const NAME_SOURCES = ["og:site_name", "application-name", "apple-mobile-web-app-title"] as const;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

type Hop = { redirect: string } | { html: string };

/**
 * Reads what a site calls itself and which icon it offers, so the dashboard's
 * "add an app" form can prefill both from a pasted URL. The URL comes from a
 * person, so every hop is resolved and pinned to a public address (see
 * `resolvePublicAddress`) and any failure — an unreachable host, a non-HTML
 * page, a slow server — is an empty preview rather than an error.
 */
export async function previewSite(url: string): Promise<AppPreviewDto> {
  try {
    const start = new URL(url);
    // appUrlSchema allows plain HTTP for loopback development; previews only
    // ever fetch HTTPS, so those return without touching the network.
    if (start.protocol !== "https:") return EMPTY_PREVIEW;
    const deadline = Date.now() + PREVIEW_TIMEOUT_MS;
    const page = await withDeadline(fetchPage(start, deadline), deadline);
    return page ? parseSitePreview(page.html, page.url.href) : EMPTY_PREVIEW;
  } catch {
    return EMPTY_PREVIEW;
  }
}

/** Follows at most three redirects by hand, checking each hop before it is fetched. */
async function fetchPage(start: URL, deadline: number): Promise<{ url: URL; html: string } | null> {
  let url = start;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    // A redirect can leave HTTPS or point anywhere; it gets the same checks
    // as the URL the caller supplied.
    if (url.protocol !== "https:") return null;
    const hop = await requestPage(url, deadline);
    if ("html" in hop) return { url, html: hop.html };
    url = new URL(hop.redirect, url);
  }
  return null;
}

/** One HTTPS GET, pinned to the vetted address, with redirects handled by the caller. */
async function requestPage(url: URL, deadline: number): Promise<Hop> {
  const pinned = await resolvePublicAddress(url.hostname);
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [pinned]);
    else callback(null, pinned.address, pinned.family);
  };
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Preview timed out");
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = https.request(
      url,
      {
        method: "GET",
        headers: {
          accept: "text/html,application/xhtml+xml",
          "user-agent": "Sidetone/1.0 (+https://sidetone.page)",
        },
        lookup,
        signal: AbortSignal.timeout(remaining),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (REDIRECT_STATUSES.has(status) && location) {
          settled = true;
          response.destroy();
          resolve({ redirect: location });
          return;
        }
        if (status < 200 || status >= 300 || !isHtml(response.headers["content-type"])) {
          settled = true;
          response.destroy();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve({ html: Buffer.concat(chunks).toString("utf8") });
        };
        response.on("data", (chunk: Buffer) => {
          const room = MAX_HTML_BYTES - received;
          if (settled || room <= 0) return;
          const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
          chunks.push(kept);
          received += kept.length;
          if (received >= MAX_HTML_BYTES) {
            finish();
            response.destroy();
          }
        });
        response.on("end", finish);
        response.on("error", (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        });
      },
    );
    request.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    request.end();
  });
}

/**
 * Bounds the whole preview, redirects included: aborting the socket cannot
 * interrupt a stalled DNS lookup, so the deadline is a race on a timer.
 */
async function withDeadline<T>(work: Promise<T>, deadline: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
    timer.unref();
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isHtml(contentType: string | undefined): boolean {
  const type = (contentType ?? "").trim().toLowerCase();
  return type.startsWith("text/html") || type.startsWith("application/xhtml+xml");
}

interface MetaTag {
  property: string | null;
  name: string | null;
  content: string | null;
}

interface LinkTag {
  rels: string[];
  href: string;
}

/** Reads a page's name and icon; exported so the parsing can be checked without the network. */
export function parseSitePreview(html: string, base: string): AppPreviewDto {
  const { metas, links } = readTags(html);
  return { name: readName(metas, readTitle(html)), iconUrl: readIconUrl(links, base) };
}

/**
 * Every `<meta>` and `<link>` tag in one pass, so a page is never rescanned
 * per name source. Only a tag's first 2,048 characters are considered: a tag
 * with no `>` there is malformed, and scanning resumes just inside its start.
 */
function readTags(html: string): { metas: MetaTag[]; links: LinkTag[] } {
  const metas: MetaTag[] = [];
  const links: LinkTag[] = [];
  const tagStart = /<(meta|link)\b/gi;
  let nextClose = -1;
  for (let match = tagStart.exec(html); match; match = tagStart.exec(html)) {
    const start = match.index;
    const name = (match[1] ?? "").toLowerCase();
    if (nextClose < start) {
      nextClose = html.indexOf(">", start);
      // No tag from here on can have a closing ">".
      if (nextClose === -1) break;
    }
    if (nextClose - start > MAX_TAG_CHARS) continue;
    const attributes = readAttributes(html.slice(start + name.length + 1, nextClose));
    if (name === "link") {
      const href = attributes.get("href");
      if (href) {
        // `rel` is a token list, so "shortcut icon" matches but "fluid-icon" does not.
        const rels = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/);
        links.push({ rels, href });
      }
    } else {
      metas.push({
        property: attributes.get("property")?.toLowerCase() ?? null,
        name: attributes.get("name")?.toLowerCase() ?? null,
        content: attributes.get("content") ?? null,
      });
    }
    tagStart.lastIndex = nextClose + 1;
  }
  return { metas, links };
}

/** The first name source that has text, falling back to the page title. */
function readName(metas: MetaTag[], title: string | null): string | null {
  for (const source of NAME_SOURCES) {
    const meta = metas.find((tag) => tag.property === source || tag.name === source);
    const name = cleanName(meta?.content ?? null);
    if (name) return name;
  }
  return cleanName(title);
}

/** The first `<title>` text; a page with no closing tag after it has no title. */
function readTitle(html: string): string | null {
  const open = /<title\b/i.exec(html);
  if (!open) return null;
  const textStart = html.indexOf(">", open.index + (open[0]?.length ?? 0));
  if (textStart === -1) return null;
  const close = /<\/title/gi;
  close.lastIndex = textStart + 1;
  const end = close.exec(html);
  return end ? html.slice(textStart + 1, end.index) : null;
}

/** A site's icon: an Apple touch icon first, then a PNG favicon. */
function readIconUrl(links: LinkTag[], base: string): string | null {
  for (const { rels, href } of links) {
    if (rels.includes("apple-touch-icon") || rels.includes("apple-touch-icon-precomposed")) {
      const icon = publicIconUrl(href, base);
      if (icon) return icon;
    }
  }
  for (const { rels, href } of links) {
    if (rels.includes("icon") && isPng(href, base)) {
      const icon = publicIconUrl(href, base);
      if (icon) return icon;
    }
  }
  return null;
}

/**
 * Attributes of one tag by lowercase name; only quoted values are read, and a
 * later occurrence replaces an earlier one. One left-to-right pass, so a long
 * run of characters is never rescanned from each position.
 */
function readAttributes(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  let index = 0;
  while (index < source.length) {
    if (!isAttributeNameStart(source.charCodeAt(index))) {
      index += 1;
      continue;
    }
    const nameStart = index;
    index += 1;
    while (index < source.length && isAttributeNameChar(source.charCodeAt(index))) index += 1;
    const name = source.slice(nameStart, index).toLowerCase();
    let cursor = index;
    while (cursor < source.length && isTagSpace(source.charCodeAt(cursor))) cursor += 1;
    if (source[cursor] !== "=") {
      index = cursor;
      continue;
    }
    cursor += 1;
    while (cursor < source.length && isTagSpace(source.charCodeAt(cursor))) cursor += 1;
    const quote = source[cursor];
    if (quote !== '"' && quote !== "'") {
      index = cursor;
      continue;
    }
    const end = source.indexOf(quote, cursor + 1);
    if (end === -1) {
      index = cursor + 1;
      continue;
    }
    attributes.set(name, source.slice(cursor + 1, end));
    index = end + 1;
  }
  return attributes;
}

function isAttributeNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAttributeNameChar(code: number): boolean {
  return isAttributeNameStart(code) || (code >= 48 && code <= 57) || code === 45;
}

/** HTML separates attributes with ASCII whitespace only. */
function isTagSpace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

function isPng(href: string, base: string): boolean {
  try {
    return new URL(href, base).pathname.toLowerCase().endsWith(".png");
  } catch {
    return false;
  }
}

/** Icons are shown from this URL, so it must be HTTPS and fit the app's column. */
function publicIconUrl(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    if (url.protocol !== "https:" || url.href.length > MAX_ICON_URL_CHARS) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Decodes the entities a page may use in a title, leaving anything else as written. */
function decodeEntities(value: string): string {
  // Entity bodies are bounded: a longer run is not an entity, and an unbounded
  // repetition would rescan the rest of the text from every "&".
  return value.replace(
    /&(#\d{1,32}|#[xX][0-9a-fA-F]{1,32}|[a-zA-Z]{1,32});/g,
    (entity, body: string) => {
      if (body.startsWith("#")) {
        const hex = body[1] === "x" || body[1] === "X";
        const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
        return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
      }
      return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
    },
  );
}

/** One line, no control characters, and no longer than an app name may be. */
function cleanName(value: string | null): string | null {
  if (!value) return null;
  const name = Array.from(decodeEntities(value).replace(/\s+/g, " "))
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      // C0, DEL and C1 controls have no place in a name shown in a form.
      return code >= 32 && (code < 0x7f || code > 0x9f);
    })
    .slice(0, APP_NAME_MAX_CHARS)
    .join("")
    .trim();
  return name || null;
}
