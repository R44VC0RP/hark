/**
 * Serialises the docs content model to markdown for `/docs.md` and `/agents.md`,
 * and writes the `/llms.txt` pointer file.
 *
 * There is no prose in this module: every sentence comes from `./content.ts` and
 * every heading from `./nav.ts`, which is what keeps the markdown and the HTML
 * page from drifting.
 */
import {
  AGENT_PRIMER,
  DOC_CONTENT,
  DOCS_MARKDOWN_URL,
  DOCS_TITLE,
  DOCS_URL,
  type DocBlock,
  type DocTableBlock,
} from "./content";
import { docLabel } from "./nav";

/** The "For agents" primer, shared by `/docs.md`, `/agents.md` and `/llms.txt`. */
function agentPrimer(): string {
  return `## For agents\n\n${AGENT_PRIMER.join("\n\n").replace(/\n\n- /g, "\n- ")}`;
}

/** Pipe tables cannot contain a raw `|` or a newline. */
function cell(text: string): string {
  return text.replace(/\s*\n\s*/g, " ").replaceAll("|", "\\|");
}

function table(headers: string[], rows: string[][]): string {
  const lines = [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ];
  return lines.join("\n");
}

function tableBlock(block: DocTableBlock): string {
  switch (block.variant) {
    case "field":
      return table(
        ["Field", "Type", "Description"],
        block.rows.map((row) => [`\`${row.name}\``, row.type, row.detail]),
      );
    case "flag":
      return table(
        ["Flag", "Type", "Description"],
        block.rows.map((row) => [`\`${row.name}\``, row.type, row.detail]),
      );
    case "route":
      return table(
        ["Route", "Purpose"],
        block.rows.map((row) => [`\`${row.method} ${row.path}\``, row.detail]),
      );
  }
}

function blockToMarkdown(block: DocBlock): string {
  switch (block.kind) {
    case "p":
      return block.text;
    case "note":
      return `> ${block.text}`;
    case "steps":
      return block.items.map((item, index) => `${index + 1}. ${item}`).join("\n");
    case "bullets":
      return block.items.map((item) => `- ${item}`).join("\n");
    case "code":
      return `\`\`\`${block.language}\n${block.code}\n\`\`\``;
    case "copy":
      return `${block.label}:\n\n\`\`\`text\n${block.value}\n\`\`\``;
    case "stylePreviews":
      return block.styles.map((style) => `- \`${style.name}\` — ${style.description}`).join("\n");
    case "table":
      return tableBlock(block);
  }
}

/** The full documentation as markdown, mirroring the `/docs` page exactly. */
export function docsMarkdown(): string {
  const parts: string[] = [
    `# Sidetone — ${DOCS_TITLE}`,
    `Sidetone documentation. HTML version: ${DOCS_URL}`,
    agentPrimer(),
  ];

  for (const section of DOC_CONTENT) {
    parts.push(`## ${docLabel(section.id)}`);
    parts.push(section.lead);

    for (const subsection of section.subsections) {
      parts.push(`### ${docLabel(subsection.id)}`);
      for (const block of subsection.blocks) parts.push(blockToMarkdown(block));
    }
  }

  return `${parts.join("\n\n")}\n`;
}

/** The /llms.txt pointer file: what Sidetone is, and where the docs live. */
export function llmsTxt(): string {
  return `# Sidetone

> Sidetone turns an HTTP request into a source-branded iPhone notification. Create a service in the
> dashboard, then POST JSON to its secret webhook URL. A Notification API sends one-shot pushes and
> optional approval prompts; an Activity API drives a stateful Live Activity on the Lock Screen and
> in the Dynamic Island.

${agentPrimer()}

## Docs

- [Documentation](${DOCS_URL}): ${DOCS_TITLE} — quickstart, Notification API, Activity API, CLI, and coding-agent permissions.
- [Documentation as markdown](${DOCS_MARKDOWN_URL}): the same content as plain markdown.
- [Agent documentation](https://sidetone.page/agents.md): agent-oriented alias of the complete Markdown docs.
- [Critical Alerts setup skill](https://sidetone.page/paging.md): standalone SKILL.md teaching any coding agent to wire free iOS Critical Alert on-call paging into an app.
- [Coding-agent permission setup](https://sidetone.page/docs#cli-permissions): Claude Code, Codex, OpenCode V1, and OpenCode V2.
- [Agent API OpenAPI document](https://sidetone.page/api/agent/openapi.json): every token-authenticated route with its scopes and schemas.

## Product

- [Home](https://sidetone.page/): product overview and webhook example.
- [Sidetone for iPhone](https://apps.apple.com/us/app/hark-developer-notifications/id6794121509): required iOS app.
- [Source](https://github.com/R44VC0RP/hark): Sidetone website, iOS app, CLI, and agent skill.

## Agent tools

- [Sidetone agent skill](https://skills.sh/r44vc0rp/hark/hark): install Sidetone for compatible coding agents (\`npx skills add R44VC0RP/hark --skill hark\`).
- [Remote MCP server](https://sidetone.page/docs#mcp): \`https://sidetone.page/mcp\`, OAuth sign-in.
- [harkctl](https://www.npmjs.com/package/harkctl): CLI for notifications, approvals, replies, Live Activities, and webhook services.

## Notes

- Webhook API requests are authenticated by the token in the URL; harkctl uses a scoped agent token. Treat both as credentials.
- Sidetone is free. Interactive responses, response callbacks, Live Activities, web apps, teams, and on-call work on both the webhook and agent APIs.
`;
}
