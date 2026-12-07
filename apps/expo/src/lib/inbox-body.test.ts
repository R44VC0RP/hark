import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn(async () => undefined) },
  Alert: { alert: vi.fn() },
}));

import type { AskAttachmentDto } from "@hark/contracts";
import { attachmentFileName, selectionForLabels, sendLabel, sendWords } from "./asks";
import {
  bodyRendersAsMarkdown,
  compositeIdForPushEvent,
  isHttpUrl,
  linkDestinationLabel,
  linkifyBody,
  openBodyLink,
  openTopLevelDestination,
} from "./inbox-body";
import { type Block, MAX_LIST_DEPTH, markdownBlocks } from "./markdown";

describe("bodyRendersAsMarkdown", () => {
  it("draws Markdown only for bodies sent with bodyFormat markdown", () => {
    expect(bodyRendersAsMarkdown("markdown")).toBe(true);
    expect(bodyRendersAsMarkdown("text")).toBe(false);
    // Older servers may omit the format: plain text, as before.
    expect(bodyRendersAsMarkdown(undefined)).toBe(false);
    expect(bodyRendersAsMarkdown(null)).toBe(false);
  });

  it("reads a typical webhook Markdown body into styled runs and safe links", () => {
    const blocks = markdownBlocks(
      "**Deploy finished** in _4m 12s_\n\n- api: ok\n- web: ok\n\nLogs: https://ci.example.com/runs/42 and [notes](javascript:alert(1))",
    );
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "list", "paragraph"]);
    const [first, , last] = blocks;
    if (first?.type !== "paragraph" || last?.type !== "paragraph") throw new Error("paragraphs");
    expect(first.spans).toEqual([
      { text: "Deploy finished", strong: true },
      { text: " in " },
      { text: "4m 12s", em: true },
    ]);
    // A bare https URL is tappable; a javascript: link never becomes a link.
    expect(last.spans.filter((span) => span.link).map((span) => span.link?.href)).toEqual([
      "https://ci.example.com/runs/42",
    ]);
    expect(last.spans.map((span) => span.text).join("")).toContain("notes");
  });
});

describe("linkifyBody", () => {
  it("returns plain text untouched", () => {
    expect(linkifyBody("No links here.")).toEqual([{ text: "No links here." }]);
  });

  it("splits http(s) links out of surrounding text", () => {
    const segments = linkifyBody("Release notes: https://example.com/releases/2 and more.");
    expect(segments).toEqual([
      { text: "Release notes: " },
      { text: "https://example.com/releases/2", url: "https://example.com/releases/2" },
      { text: " and more." },
    ]);
  });

  it("drops trailing sentence punctuation from links", () => {
    const segments = linkifyBody("See https://example.com/a. Then stop.");
    expect(segments[1]).toEqual({ text: "https://example.com/a", url: "https://example.com/a" });
  });

  it("linkifies custom app schemes but never dangerous ones", () => {
    const custom = linkifyBody("Open example-app://incidents/42 now");
    expect(custom[1]).toEqual({
      text: "example-app://incidents/42",
      url: "example-app://incidents/42",
    });

    for (const body of [
      "run javascript://alert(1) now",
      "read file:///etc/passwd now",
      "data URL data://text/html,x here",
      "blob blob://https://example.com/id",
    ]) {
      const segments = linkifyBody(body);
      expect(
        segments.every((segment) => segment.url === undefined),
        body,
      ).toBe(true);
    }
  });

  it("handles multiline bodies with several links", () => {
    const segments = linkifyBody("a https://one.example\nb https://two.example\nc");
    expect(segments.filter((segment) => segment.url)).toHaveLength(2);
    expect(segments.map((segment) => segment.text).join("")).toBe(
      "a https://one.example\nb https://two.example\nc",
    );
  });
});

describe("openBodyLink", () => {
  it("opens http(s) links directly after revalidation", async () => {
    const openUrl = vi.fn(async () => undefined);
    const confirm = vi.fn(async () => true);
    expect(await openBodyLink("https://example.com/x", { openUrl, confirm })).toBe(true);
    expect(openUrl).toHaveBeenCalledWith("https://example.com/x");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation for non-http(s) schemes", async () => {
    const openUrl = vi.fn(async () => undefined);
    const denied = vi.fn(async () => false);
    expect(await openBodyLink("example-app://x", { openUrl, confirm: denied })).toBe(false);
    expect(openUrl).not.toHaveBeenCalled();

    const approved = vi.fn(async () => true);
    expect(await openBodyLink("example-app://x", { openUrl, confirm: approved })).toBe(true);
    expect(openUrl).toHaveBeenCalledWith("example-app://x");
  });

  it("blocks dangerous schemes at tap time even if stored content mutated", async () => {
    const openUrl = vi.fn(async () => undefined);
    const confirm = vi.fn(async () => true);
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,x",
      "blob:https://example.com/id",
      "about:blank",
      "not a url",
    ]) {
      expect(await openBodyLink(url, { openUrl, confirm }), url).toBe(false);
    }
    expect(openUrl).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("openTopLevelDestination", () => {
  it("opens http(s) directly and confirms other apps with the destination", async () => {
    const openUrl = vi.fn(async () => undefined);
    const confirm = vi.fn(async () => false);
    expect(await openTopLevelDestination("https://example.com/x", { openUrl, confirm })).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(
      await openTopLevelDestination("example-app://run-job?name=X", { openUrl, confirm }),
    ).toBe(false);
    expect(confirm).toHaveBeenCalledWith("example-app://run-job?name=X", "example-app://run-job");
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(await openTopLevelDestination("javascript:alert(1)", { openUrl, confirm })).toBe(false);
  });

  it("drops links back into Hark or the dev launcher without asking", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const openUrl = vi.fn(async () => undefined);
    const confirm = vi.fn(async () => true);
    for (const url of [
      "hark://web/app_12345678",
      "HARK://join/abc",
      "ceo.ryan.hark://x",
      "exp+hark://expo-development-client/?url=http://10.0.0.1:8081",
      "exp://10.0.0.1:8081",
      "exps://example.com",
      "https://expo-development-client/?url=x",
    ]) {
      expect(await openTopLevelDestination(url, { openUrl, confirm }), url).toBe(false);
    }
    expect(openUrl).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("linkDestinationLabel", () => {
  it("uses the host for web links and the scheme plus host otherwise", () => {
    expect(linkDestinationLabel("https://ci.example.com:8443/builds/1")).toBe(
      "ci.example.com:8443",
    );
    expect(linkDestinationLabel("example-app://incidents/42")).toBe("example-app://incidents");
    expect(linkDestinationLabel("mailto:me@example.com")).toBe("mailto:");
    expect(linkDestinationLabel("nope")).toBeNull();
  });
});

describe("isHttpUrl", () => {
  it("accepts only http and https", () => {
    expect(isHttpUrl("https://example.com")).toBe(true);
    expect(isHttpUrl("http://example.com")).toBe(true);
    expect(isHttpUrl("example-app://x")).toBe(false);
    expect(isHttpUrl("nope")).toBe(false);
  });
});

describe("compositeIdForPushEvent", () => {
  it("maps agent notification IDs and webhook event IDs to their origins", () => {
    expect(compositeIdForPushEvent("anot_abc123")).toBe("notification:anot_abc123");
    expect(compositeIdForPushEvent("evt_abc123")).toBe("event:evt_abc123");
    expect(compositeIdForPushEvent("hark-welcome-1")).toBe("event:hark-welcome-1");
  });
});

describe("markdownBlocks", () => {
  const paragraph = (source: string) => {
    const [block] = markdownBlocks(source);
    if (block?.type !== "paragraph") throw new Error(`expected a paragraph, got ${block?.type}`);
    return block.spans;
  };

  it("reads nothing from an empty body", () => {
    expect(markdownBlocks("")).toEqual([]);
    expect(markdownBlocks("  \n ")).toEqual([]);
  });

  it("keeps inline styles as runs of text", () => {
    expect(paragraph("Plain **bold** *em* `code` ~~gone~~ R&amp;D")).toEqual([
      { text: "Plain " },
      { text: "bold", strong: true },
      { text: " " },
      { text: "em", em: true },
      { text: " " },
      { text: "code", code: true },
      { text: " " },
      { text: "gone", del: true },
      { text: " R&D" },
    ]);
    // Code is literal: no entity is decoded inside it.
    expect(paragraph("`a &amp; b`")).toEqual([{ text: "a &amp; b", code: true }]);
  });

  it("asks before a link whose text isn't its address", () => {
    expect(paragraph("[https://example.com/a](https://example.com/a)")).toEqual([
      { text: "https://example.com/a", link: { href: "https://example.com/a", confirm: false } },
    ]);
    expect(paragraph("[github.com/acme](https://evil.example/x)")).toEqual([
      { text: "github.com/acme", link: { href: "https://evil.example/x", confirm: true } },
    ]);
    // An autolink's text is its address, even without the scheme.
    expect(paragraph("see www.example.com")).toEqual([
      { text: "see " },
      { text: "www.example.com", link: { href: "http://www.example.com", confirm: false } },
    ]);
  });

  it("never links what the app won't open", () => {
    for (const source of [
      "[run](javascript:alert(1))",
      "[file](file:///etc/passwd)",
      "[back in](hark://web/app_12345678)",
      "[dev](exp://10.0.0.1:8081)",
    ]) {
      const spans = paragraph(source);
      expect(
        spans.every((span) => span.link === undefined),
        source,
      ).toBe(true);
    }
  });

  it("never fetches an image: it becomes a link that asks first", () => {
    expect(paragraph("![Build graph](https://img.example/graph.png)")).toEqual([
      {
        text: "Image: Build graph",
        link: { href: "https://img.example/graph.png", confirm: true },
      },
    ]);
  });

  it("shows raw HTML as the text it is", () => {
    expect(paragraph("a <b>bold</b> <img src=x onerror=alert(1)>")).toEqual([
      { text: "a <b>bold</b> <img src=x onerror=alert(1)>" },
    ]);
    expect(markdownBlocks("<div>block</div>")).toEqual([
      { type: "paragraph", spans: [{ text: "<div>block</div>" }] },
    ]);
  });

  it("reads headings, quotes, rules, code and tables", () => {
    const blocks = markdownBlocks(
      [
        "# Title",
        "### Small",
        "> quoted **text**",
        "---",
        "```ts",
        "const a = 1 < 2;",
        "```",
        "",
        "| Option | Risk |",
        "| --- | :-: |",
        "| Wait | **None** |",
      ].join("\n"),
    );
    expect(blocks).toEqual<Block[]>([
      { type: "heading", level: 1, spans: [{ text: "Title" }] },
      { type: "heading", level: 3, spans: [{ text: "Small" }] },
      {
        type: "quote",
        blocks: [
          { type: "paragraph", spans: [{ text: "quoted " }, { text: "text", strong: true }] },
        ],
      },
      { type: "rule" },
      { type: "code", text: "const a = 1 < 2;", lang: "ts" },
      {
        type: "table",
        align: [null, "center"],
        header: [[{ text: "Option" }], [{ text: "Risk" }]],
        rows: [[[{ text: "Wait" }], [{ text: "None", strong: true }]]],
      },
    ]);
  });

  it("nests lists three deep at most and keeps task boxes", () => {
    const [list] = markdownBlocks(
      ["3. three", "4. four", "   - [x] done", "   - [ ] open", "     - a", "       - b"].join(
        "\n",
      ),
    );
    if (list?.type !== "list") throw new Error("expected a list");
    expect(list).toMatchObject({ ordered: true, start: 3, depth: 1 });
    expect(list.items[0]).toEqual({
      task: false,
      checked: false,
      blocks: [{ type: "paragraph", spans: [{ text: "three" }] }],
    });
    const tasks = list.items[1]?.blocks[1];
    if (tasks?.type !== "list") throw new Error("expected a nested list");
    expect(tasks.depth).toBe(2);
    expect(tasks.items.map((item) => [item.task, item.checked])).toEqual([
      [true, true],
      [true, false],
    ]);
    const third = tasks.items[1]?.blocks[1];
    if (third?.type !== "list") throw new Error("expected a third level");
    const fourth = third.items[0]?.blocks[1];
    if (fourth?.type !== "list") throw new Error("expected a fourth level");
    expect([third.depth, fourth.depth]).toEqual([MAX_LIST_DEPTH, MAX_LIST_DEPTH]);
  });
});

describe("attachmentFileName", () => {
  const attachment = (name: string, contentType: string): AskAttachmentDto => ({
    id: "att_0123456789abcdef",
    name,
    caption: null,
    kind: "file",
    contentType,
    size: 1,
    path: null,
  });

  it("keeps a safe name and the served type's extension", () => {
    expect(attachmentFileName(attachment("meter.png", "image/png"))).toBe("meter.png");
    expect(attachmentFileName(attachment("plan", "application/pdf"))).toBe("plan.pdf");
    // The served type wins over the name's claim.
    expect(attachmentFileName(attachment("photo.jpeg", "image/png"))).toBe("photo.jpeg.png");
    expect(attachmentFileName(attachment("build.log", "text/plain; charset=utf-8"))).toBe(
      "build.log",
    );
    expect(attachmentFileName(attachment("data.tar.gz", "application/octet-stream"))).toBe(
      "data.tar.gz",
    );
  });

  it("treats the agent's name as hostile", () => {
    const named = (name: string) =>
      attachmentFileName(attachment(name, "application/octet-stream"));
    expect(named("../../Library/Preferences/x.plist")).toBe("_.._Library_Preferences_x.plist.bin");
    expect(named("..")).toBe("Attachment");
    expect(named(".hidden")).toBe("hidden");
    expect(named("a\u202Ecod.exe")).toBe("acod.exe.bin");
    expect(named("profile.mobileconfig")).toBe("profile.mobileconfig.bin");
    expect(named("page.html")).toBe("page.html.bin");
    expect(named("C:evil")).toBe("C_evil");
    expect(named(`${"x".repeat(300)}.zip`)).toBe(`${"x".repeat(116)}.zip`);
  });
});

describe("Send names the answer (orchestrator ruling, round 1)", () => {
  const choice = (labels: string[], multiple = false) =>
    ({
      kind: "choice",
      primaryLabel: null,
      secondaryLabel: null,
      ask: {
        multiple,
        options: labels.map((label) => ({ label, detail: null, recommended: false })),
      },
    }) as never;

  it("says nothing until something is chosen, then names it", () => {
    const item = choice(["Cloudflare", "Route 53"]);
    expect(sendWords(item, [], "")).toBeNull();
    expect(sendWords(item, ["Route 53"], "")).toEqual({
      title: "Send “Route 53”",
      spoken: "Send Route 53",
    });
  });

  it("shortens a long label only to a prefix no other option shares", () => {
    const labels = ["Everyone on TestFlight tonight", "Everyone on TestFlight next week"];
    expect(sendLabel(labels[0] ?? "", labels)).toBe("Everyone on TestFlight t…");
    expect(sendLabel("Half of the external testers on TestFlight", labels)).toBe("Half…");
  });

  it("lists several choices when they fit, else counts them", () => {
    expect(sendWords(choice(["iOS", "Android", "Web"], true), ["iOS", "Android"], "")?.title).toBe(
      "Send iOS, Android",
    );
    const long = ["Internal testers only", "Half of external testers", "Everyone"];
    expect(sendWords(choice(long, true), long, "")?.title).toBe("Send 3 Choices");
  });

  it("carries a replaced version's choices over only where the label still exists", () => {
    const next = choice(["Cloudflare, proxied", "Route 53", "Cloudflare, DNS only"]);
    expect(selectionForLabels(next, ["Route 53"])).toEqual(["Route 53"]);
    expect(selectionForLabels(next, ["Cloudflare"])).toEqual([]);
  });
});
