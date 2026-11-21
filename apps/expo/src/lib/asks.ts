import {
  type AskAnswer,
  type AskAttachmentDto,
  type AskContextDto,
  type AskDetailsDto,
  type AskPriority,
  type InboxActivityDto,
  type InboxInteractionDto,
  type InteractionStatus,
  sanitizeDisplayText,
  sanitizeUploadName,
} from "@hark/contracts";
import { ANSWER_LABELS } from "../components/inbox/format";
import type { RequestAnswer } from "./inbox-cache";

/**
 * Asks in the app (SPEC 6): requests created through `POST /api/agent/asks`,
 * with a Markdown body, options, attachments, links and the session that
 * asked. They are interactions with an `ask` object; classic prompts have
 * none. Pure (no React Native imports): the notification task and the tests
 * load it.
 */

/** Bidi controls, zero-width characters and other controls: the server's set for one-line fields. */
function invisible(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * Text an agent wrote, as the person should read it (AR1-15): without bidi
 * controls, zero-width characters or other controls, so "Pay [U+202E]00.0001$"
 * can't read as "Pay $1000.00". `lines` keeps the prompt's line breaks;
 * anything else is one line, as `sanitizeDisplayText` makes the server's
 * one-line fields.
 */
export function readableText(text: string, { lines = false }: { lines?: boolean } = {}): string {
  if (!lines) return sanitizeDisplayText(text);
  let result = "";
  for (const character of text) {
    const code = character.codePointAt(0) as number;
    if (code === 0x0a) result += "\n";
    else if ((code >= 0x09 && code <= 0x0d) || code === 0x85) result += " ";
    else if (!invisible(code)) result += character;
  }
  return result;
}

export type AskInteraction = InboxInteractionDto & { ask: AskDetailsDto };

export function isAsk(item: InboxInteractionDto): item is AskInteraction {
  return item.ask !== undefined && item.ask !== null;
}

/**
 * Where a request ranks (SPEC 1.11): 0 for classic prompts (their expiry is
 * minutes) and `now` asks, 1 for `soon`, 2 for `later`. Needs You shows
 * ranks 0 and 1, Later rank 2; newest first inside a rank.
 */
export function requestRank(item: InboxInteractionDto): 0 | 1 | 2 {
  if (!isAsk(item)) return 0;
  return item.ask.priority === "later" ? 2 : item.ask.priority === "soon" ? 1 : 0;
}

export function isLater(item: InboxInteractionDto): boolean {
  return requestRank(item) === 2;
}

/** Rest order: rank, then newest first. */
export function compareRequests(a: InboxInteractionDto, b: InboxInteractionDto): number {
  return requestRank(a) - requestRank(b) || Date.parse(b.createdAt) - Date.parse(a.createdAt);
}

/**
 * A priority's words on rows and in the sheet (orchestrator ruling, AV-05):
 * "now" asks arrive as time-sensitive pushes and say so in iOS's own words;
 * "soon" and "later" say nothing (the Later section groups later asks).
 */
export const PRIORITY_WORDS: Record<AskPriority, string | null> = {
  now: "Time Sensitive",
  soon: null,
  later: null,
};

/** The recommended options' labels, in the ask's order. */
export function recommendedLabels(ask: AskDetailsDto): string[] {
  return ask.options.filter((option) => option.recommended).map((option) => option.label);
}

/** "a", "a and b", "a, b and c". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export type BinaryAction = "approve" | "deny" | "yes" | "no";

/**
 * The two answers of a yes/no or approval request, as the person sees them
 * (custom labels, else Yes/No, Approve/Deny); null for other kinds.
 */
export function binaryAnswers(item: InboxInteractionDto): {
  primary: { action: BinaryAction; label: string };
  secondary: { action: BinaryAction; label: string };
} | null {
  if (item.kind === "approval") {
    return {
      primary: { action: "approve", label: item.primaryLabel ?? "Approve" },
      secondary: { action: "deny", label: item.secondaryLabel ?? "Deny" },
    };
  }
  if (item.kind === "yes_no") {
    return {
      primary: { action: "yes", label: item.primaryLabel ?? "Yes" },
      secondary: { action: "no", label: item.secondaryLabel ?? "No" },
    };
  }
  return null;
}

/** The selection keys of `labels` in this ask: option labels, or the yes/no actions whose labels match. */
export function selectionForLabels(item: InboxInteractionDto, labels: readonly string[]): string[] {
  if (item.kind === "choice") {
    return (item.ask?.options ?? [])
      .map((option) => option.label)
      .filter((l) => labels.includes(l));
  }
  const binary = binaryAnswers(item);
  if (!binary) return [];
  return [binary.primary, binary.secondary]
    .filter((option) => labels.includes(option.label))
    .map((option) => option.action);
}

/** The labels of the selected keys, in the ask's order. */
export function selectedLabels(item: InboxInteractionDto, keys: readonly string[]): string[] {
  if (item.kind === "choice") {
    return (item.ask?.options ?? []).map((option) => option.label).filter((l) => keys.includes(l));
  }
  const binary = binaryAnswers(item);
  if (!binary) return [];
  return [binary.primary, binary.secondary]
    .filter((option) => keys.includes(option.action))
    .map((option) => option.label);
}

/** How much of a label Send shows before it shortens it. */
const SEND_LABEL_MAX = 24;

/**
 * A label short enough for the Send button: whole when it fits, else its
 * first words up to where no other option starts the same way, then "…",
 * so a shortened label never reads as a different option.
 */
export function sendLabel(label: string, others: readonly string[]): string {
  if (label.length <= SEND_LABEL_MAX) return label;
  const words = label.split(/\s+/);
  const rivals = others.filter((other) => other !== label);
  for (let count = 1; count < words.length; count++) {
    const prefix = words.slice(0, count).join(" ");
    if (prefix.length > SEND_LABEL_MAX) break;
    if (rivals.every((other) => !other.startsWith(prefix))) return `${prefix}…`;
  }
  // Options that start the same way: the shortest prefix that tells them
  // apart, even past the cap, else the whole label.
  for (let length = SEND_LABEL_MAX; length < label.length; length++) {
    const prefix = label.slice(0, length);
    if (rivals.every((other) => !other.startsWith(prefix))) return `${prefix.trimEnd()}…`;
  }
  return label;
}

/**
 * What the sheet's Send says it sends (orchestrator ruling, round 1): the
 * chosen option or answer ("Send “Route 53”", "Send iOS, Android", "Send 3
 * Choices"), "Send Reply" for a typed reply; null while nothing is chosen.
 */
export function sendWords(
  item: InboxInteractionDto,
  keys: readonly string[],
  replyText: string,
): { title: string; spoken: string } | null {
  if (item.kind === "reply") {
    return replyText.trim() ? { title: "Send Reply", spoken: "Send Reply" } : null;
  }
  const labels = selectedLabels(item, keys);
  if (labels.length === 0) return null;
  const all =
    item.kind === "choice"
      ? (item.ask?.options ?? []).map((option) => option.label)
      : selectedLabels(item, ["approve", "deny", "yes", "no"]);
  const spoken = `Send ${labels.join(", ")}`;
  if (labels.length === 1) return { title: `Send “${sendLabel(labels[0] ?? "", all)}”`, spoken };
  const joined = labels.join(", ");
  return {
    title: joined.length <= SEND_LABEL_MAX + 2 ? `Send ${joined}` : `Send ${labels.length} Choices`,
    spoken,
  };
}

/**
 * What an ask's row says once it was answered (SPEC 6.1): the chosen labels
 * ("iOS, Android", as History says them, AV-10), a custom yes/no label, else
 * History's word ("Approved",
 * "Replied"). Undefined for classic prompts, whose rows keep History's words.
 */
export function answerText(
  item: InboxInteractionDto,
  answer: { action: RequestAnswer; options?: readonly string[] },
): string | undefined {
  if (!isAsk(item)) return undefined;
  switch (answer.action) {
    case "choose": {
      const options = answer.options ?? [];
      if (options.length === 0) return ANSWER_LABELS.choose;
      return options.join(", ");
    }
    case "approve":
    case "yes":
      return item.primaryLabel ?? ANSWER_LABELS[answer.action];
    case "deny":
    case "no":
      return item.secondaryLabel ?? ANSWER_LABELS[answer.action];
    default:
      return ANSWER_LABELS[answer.action];
  }
}

const STATUS_ACTIONS: Partial<Record<InteractionStatus, RequestAnswer>> = {
  answered: "choose",
  yes: "yes",
  no: "no",
  approved: "approve",
  denied: "deny",
  replied: "reply",
  more_context: "more_context",
  dismissed: "dismiss",
};

/** The answer that closed a request with this status; undefined when no answer did. */
export function actionOfStatus(status: InteractionStatus): RequestAnswer | undefined {
  return STATUS_ACTIONS[status];
}

/** The options a closed choice was answered with. */
export function answeredOptions(answer: AskAnswer | null): string[] {
  return answer?.type === "options" ? answer.options : [];
}

/** The person's note with an answer, when there is one. */
export function answerNote(answer: AskAnswer | null): string | null {
  if (!answer) return null;
  if (answer.type === "text" || answer.type === "dismissed") return null;
  return answer.note ?? null;
}

/**
 * Why a request stopped waiting, as the ask sheet says it in its toolbar
 * and to VoiceOver (SPEC 6.2).
 */
export type ClosedReason =
  | "answeredHere"
  | "answeredElsewhere"
  | "withdrawn"
  | "expired"
  | "replaced";

export function closedReason(
  item: InboxInteractionDto,
  deviceId: string | null = null,
): ClosedReason | null {
  switch (item.status) {
    case "pending":
      return null;
    case "expired":
      return "expired";
    case "canceled":
      return item.ask?.cancelReason === "replaced" ? "replaced" : "withdrawn";
    default:
      // This device's own answer is never "elsewhere" (AR1-02).
      return deviceId !== null && item.respondingDeviceId === deviceId
        ? "answeredHere"
        : "answeredElsewhere";
  }
}

// --- The session that asked ------------------------------------------------

const OPEN_URL = /^opencode:\/\/session\/ses_[A-Za-z0-9]{6,64}(\?server=[0-9a-f]{12})?$/;

/** Only the one link the server builds (SPEC 7): `opencode://session/<id>[?server=<key>]`. */
export function openCodeUrl(context: AskContextDto | null): string | null {
  const url = context?.openUrl;
  return url && OPEN_URL.test(url) ? url : null;
}

/** "repo · branch · model · machine", the parts that are known. */
export function sessionDetails(context: AskContextDto | null): string[] {
  if (!context) return [];
  return [context.repo, context.branch, context.model, context.machine].filter(
    (part): part is string => Boolean(part),
  );
}

export function hasSession(context: AskContextDto | null): boolean {
  return Boolean(
    context &&
      (context.sessionId ||
        context.sessionTitle ||
        context.directory ||
        sessionDetails(context).length > 0),
  );
}

// --- Attachments -------------------------------------------------------------

/** Images and videos page through the viewer together; files open alone. */
export function isMedia(attachment: AskAttachmentDto): boolean {
  return attachment.kind === "image" || attachment.kind === "video";
}

/** "PDF", "Text", "File" for the file rows' subtitles. */
export function attachmentKindWord(kind: AskAttachmentDto["kind"]): string {
  if (kind === "pdf") return "PDF";
  if (kind === "text") return "Text";
  if (kind === "image") return "Image";
  if (kind === "video") return "Video";
  return "File";
}

/** File sizes as Files and Mail show them (decimal units): "840 KB", "4.2 MB". */
export function formatFileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  const units = ["KB", "MB", "GB"] as const;
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 || value >= 99.95 ? 0 : 1;
  return `${value.toFixed(digits).replace(/\.0$/, "")} ${units[unit]}`;
}

/** File extensions that stay as they are for each served type. */
const EXTENSIONS: Record<string, readonly string[]> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "image/heic": ["heic", "heif"],
  "video/mp4": ["mp4", "m4v"],
  "video/quicktime": ["mov"],
  "application/pdf": ["pdf"],
  "text/plain": ["txt", "log", "md", "csv", "json", "diff", "patch"],
};

/**
 * Extensions an "other file" (served as application/octet-stream) keeps:
 * archives, documents, data and audio. Anything else (.html, .svg,
 * .mobileconfig, .webarchive, apps and scripts) gets ".bin" added, so the
 * share sheet and Files never treat an agent's file as something to open
 * or install.
 */
const SAFE_FILE_EXTENSIONS = new Set([
  "zip",
  "gz",
  "tgz",
  "tar",
  "bz2",
  "xz",
  "7z",
  "zst",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
  "toml",
  "txt",
  "log",
  "md",
  "diff",
  "patch",
  "pdf",
  "rtf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "key",
  "pages",
  "numbers",
  "odt",
  "ods",
  "mp3",
  "m4a",
  "aac",
  "wav",
  "flac",
  "ogg",
  "opus",
  "caf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "tiff",
  "bmp",
  "mp4",
  "mov",
  "m4v",
  "webm",
  "sqlite",
  "db",
  "parquet",
  "har",
  "trace",
  "ips",
  "crash",
  "dmp",
]);

const MAX_NAME = 120;

/**
 * The name an attachment is saved and shared under. The agent chose it, so
 * it is treated as hostile: no path separators, controls, bidi or
 * zero-width characters (`sanitizeUploadName`), no leading dots (never
 * "." or ".."), at most 120 characters, and an extension that matches what
 * the server sniffed (a PDF always ends in .pdf, so the viewer and the
 * share sheet treat it as one) or, for other files, one from a safe list.
 */
export function attachmentFileName(attachment: AskAttachmentDto): string {
  const cleaned = sanitizeUploadName(attachment.name)
    .replace(/:/g, "_")
    .replace(/^[.\s]+/, "");
  const base = cleaned.length > 0 ? cleaned : "Attachment";
  const type = attachment.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const extension = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  const allowed = EXTENSIONS[type];
  const suffix = allowed
    ? allowed.includes(extension)
      ? extension
      : allowed[0]
    : !extension || SAFE_FILE_EXTENSIONS.has(extension)
      ? extension
      : `${extension}.bin`;
  // Without its own extension, the rest of the name is kept whole.
  const name = allowed && !allowed.includes(extension) ? base : stem;
  const tail = suffix ? `.${suffix}` : "";
  return `${name.slice(0, Math.max(1, MAX_NAME - tail.length))}${tail}`;
}

/** The cache folder for downloaded attachments (`Paths.cache/asks`), emptied on sign-out. */
export const ASK_CACHE_FOLDER = "asks";

// --- Closing (silent `interaction.closed`) ---------------------------------

type AskClosedListener = (interactionId: string) => void;
const askClosedListeners = new Set<AskClosedListener>();

/**
 * A request closed on the server (answered anywhere, withdrawn, replaced,
 * expired): the Inbox and an open ask sheet refresh at once instead of on
 * their next poll. Sent by the silent `interaction.closed` push.
 */
export function onAskClosed(listener: AskClosedListener): () => void {
  askClosedListeners.add(listener);
  return () => {
    askClosedListeners.delete(listener);
  };
}

export function emitAskClosed(interactionId: string): void {
  for (const listener of askClosedListeners) listener(interactionId);
}

// --- Simulator preview data (`__DEV__ && !Device.isDevice`) ------------------

const now = Date.now();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const PREVIEW_CONTEXT: AskContextDto = {
  sessionId: "ses_preview7012merge",
  serverKey: null,
  sessionTitle: "Meter usage from usage_events_v2",
  repo: "opencode-console",
  branch: "billing-meter-v2",
  model: "anthropic/claude-opus-5-5",
  machine: "basebook",
  directory: "~/dev/opencode-console",
  openUrl: "opencode://session/ses_preview7012merge",
};

const PREVIEW_BODY = `The meter rewrite in **#7012** is green and reviewed. It reads from \`usage_events_v2\`, which the billing migration creates.

- **Wait for the migration**: merge after the deploy request applies, about 40 minutes from now. Nothing breaks in between.
- **Merge now**: the new reader falls back to \`usage_events\` until the table exists. One more code path to delete later.

| Option | Risk | Cleanup |
| --- | --- | --- |
| Wait | None | None |
| Merge now | Low | One fallback |

\`\`\`ts
const events = await db.query("usage_events_v2").catch(() => db.query("usage_events"));
\`\`\`

> If I don't hear back I'll keep the branch rebased and check again in an hour.

See the [pull request](https://github.com/anomalyco/opencode/pull/7012) and https://example.com/deploys/482.`;

function previewDetails(details: Partial<AskDetailsDto>): AskDetailsDto {
  return {
    priority: "soon",
    body: null,
    options: [],
    multiple: false,
    attachments: [],
    links: [],
    context: null,
    answer: null,
    closedAt: null,
    cancelReason: null,
    withdrawReason: null,
    replacesId: null,
    replacedById: null,
    ...details,
  };
}

function previewAsk(
  fields: Partial<InboxInteractionDto> & Pick<InboxInteractionDto, "id" | "title" | "prompt">,
  details: Partial<AskDetailsDto>,
  age: number,
  life = 24 * HOUR,
): AskInteraction {
  const kind = fields.kind ?? "choice";
  return {
    sourceName: "OpenCode",
    sourceImageUrl: null,
    projectId: null,
    kind,
    presentation: "notification",
    status: "pending",
    choices: [],
    response: null,
    imageUrl: null,
    url: null,
    actionDigest: "c".repeat(64),
    primaryLabel: null,
    secondaryLabel: null,
    accepted: 1,
    respondingDeviceId: null,
    expiresAt: new Date(now - age + life).toISOString(),
    createdAt: new Date(now - age).toISOString(),
    respondedAt: null,
    canceledAt: null,
    ...fields,
    ask: previewDetails(details),
  };
}

function previewAttachment(
  id: string,
  name: string,
  kind: AskAttachmentDto["kind"],
  contentType: string,
  size: number,
  caption: string | null = null,
): AskAttachmentDto {
  return {
    id,
    name,
    caption,
    kind,
    contentType,
    size,
    path: `/api/asks/int_previewmerge7012/attachments/${id}`,
  };
}

/** Open asks of every kind and priority, for the Inbox in the simulator. */
export const previewAsks: AskInteraction[] = [
  previewAsk(
    {
      id: "int_previewmerge7012",
      kind: "choice",
      title: "Merge #7012 now, or wait for the billing migration?",
      prompt: "The meter rewrite is green; it needs the table the migration creates.",
    },
    {
      priority: "now",
      body: PREVIEW_BODY,
      options: [
        {
          label: "Wait for the migration",
          detail: "Merge once the deploy request applies, about 40 min",
          recommended: true,
        },
        { label: "Merge now", detail: "Ship with the fallback reader", recommended: false },
      ],
      attachments: [
        previewAttachment(
          "att_previewshot0001",
          "meter.png",
          "image",
          "image/png",
          169_438,
          "New meter",
        ),
        previewAttachment(
          "att_previewclip0002",
          "walkthrough.mp4",
          "video",
          "video/mp4",
          3_205_568,
        ),
        previewAttachment(
          "att_previewplan0003",
          "migration-plan.pdf",
          "pdf",
          "application/pdf",
          16_811,
          "Migration plan",
        ),
        previewAttachment(
          "att_previewlogs0004",
          "ci.log",
          "text",
          "text/plain; charset=utf-8",
          27_323,
        ),
        previewAttachment(
          "att_previewdump0005",
          "usage-sample.zip",
          "file",
          "application/octet-stream",
          1_504_397,
        ),
      ],
      links: [
        {
          title: "#7012 Meter usage from usage_events_v2",
          url: "https://github.com/anomalyco/opencode/pull/7012",
        },
      ],
      context: PREVIEW_CONTEXT,
    },
    14 * MINUTE,
  ),
  previewAsk(
    {
      id: "int_previewrotatekey",
      kind: "yes_no",
      title: "Rotate the staging signing key tonight?",
      prompt:
        "The staging APNs key leaked into a CI log on Tuesday. Rotating logs every staging device out once.",
      primaryLabel: "Rotate Tonight",
      secondaryLabel: "Wait",
    },
    {
      priority: "now",
      context: {
        ...PREVIEW_CONTEXT,
        sessionId: null,
        openUrl: null,
        repo: "hail",
        branch: "key-rotation",
      },
    },
    25 * MINUTE,
  ),
  previewAsk(
    {
      id: "int_previewbetaplats",
      kind: "choice",
      title: "Which platforms get the beta first?",
      prompt:
        "Support can cover two or three platforms in the first week. Pick every platform that gets the invite on Monday.",
    },
    {
      priority: "soon",
      multiple: true,
      options: [
        { label: "iPhone", detail: "412 people waiting", recommended: true },
        { label: "Mac", detail: "280 waiting", recommended: true },
        { label: "iPad", detail: "96 waiting", recommended: false },
        { label: "Android", detail: "350 waiting, new crash reporter", recommended: false },
      ],
      context: { ...PREVIEW_CONTEXT, repo: "opencode-ios", branch: "beta-rollout" },
    },
    HOUR,
  ),
  previewAsk(
    {
      id: "int_previewdeploydb",
      kind: "approval",
      title: "Apply the usage_events_v2 deploy request",
      prompt: "PlanetScale deploy request #88 adds one table and two indexes. Nothing is dropped.",
    },
    { priority: "soon" },
    2 * HOUR,
    14 * MINUTE + 2 * HOUR,
  ),
  previewAsk(
    {
      id: "int_previewflagname",
      kind: "choice",
      title: "Name for the voice transcription flag",
      prompt: "Pick the name the settings screen and the docs will use.",
    },
    {
      priority: "later",
      options: [
        { label: "Dictation", detail: null, recommended: false },
        { label: "Voice Input", detail: null, recommended: false },
        { label: "Transcription", detail: null, recommended: false },
      ],
    },
    3 * HOUR,
    3 * 24 * HOUR,
  ),
  previewAsk(
    {
      id: "int_previewstripeacct",
      kind: "reply",
      title: "Which address should own the Stripe test account?",
      prompt: "It is under my agent token today. Tell me whose email to move it to.",
    },
    { priority: "later" },
    6 * MINUTE,
    2 * 24 * HOUR,
  ),
];

/** Closed asks History's preview rows open (read-only sheets). */
export const previewClosedAsks: AskInteraction[] = [
  previewAsk(
    {
      id: "int_previewansweredA",
      kind: "choice",
      status: "answered",
      title: "Squash or merge-commit the docs PR?",
      prompt: "The branch has 14 commits, mostly fixups.",
      respondedAt: new Date(now - 50 * MINUTE).toISOString(),
    },
    {
      options: [
        { label: "Squash", detail: null, recommended: true },
        { label: "Merge commit", detail: null, recommended: false },
      ],
      answer: {
        type: "options",
        options: ["Squash"],
        recommended: true,
        note: "Keep the PR title as the message.",
      },
      closedAt: new Date(now - 50 * MINUTE).toISOString(),
    },
    2 * HOUR,
  ),
  previewAsk(
    {
      id: "int_previewdismissed",
      kind: "yes_no",
      status: "dismissed",
      title: "Retry the flaky e2e job?",
      prompt: "It failed twice on the same test.",
    },
    { answer: { type: "dismissed" }, closedAt: new Date(now - 3 * HOUR).toISOString() },
    4 * HOUR,
  ),
  previewAsk(
    {
      id: "int_previewwithdrawn",
      kind: "approval",
      status: "canceled",
      title: "Restart the worker pool?",
      prompt: "Queue depth is over 2,000.",
      canceledAt: new Date(now - 5 * HOUR).toISOString(),
    },
    {
      cancelReason: "withdrawn",
      withdrawReason: "The queue drained by itself.",
      closedAt: new Date(now - 5 * HOUR).toISOString(),
    },
    6 * HOUR,
  ),
];

/** History rows for the closed preview asks (`askId` makes them open the sheet). */
export const previewAskHistory: InboxActivityDto[] = [
  {
    id: "response:int_previewansweredA",
    kind: "response",
    sourceName: "OpenCode",
    sourceImageUrl: null,
    title: "Squash or merge-commit the docs PR?",
    detail: "The branch has 14 commits, mostly fixups.",
    url: null,
    result: "Squash",
    createdAt: new Date(now - 50 * MINUTE).toISOString(),
    askId: "int_previewansweredA",
  },
  {
    id: "response:int_previewdismissed",
    kind: "response",
    sourceName: "OpenCode",
    sourceImageUrl: null,
    title: "Retry the flaky e2e job?",
    detail: "It failed twice on the same test.",
    url: null,
    result: "Dismissed",
    createdAt: new Date(now - 3 * HOUR).toISOString(),
    askId: "int_previewdismissed",
  },
];

/** A preview ask by id (open or closed). */
export function previewAskById(id: string): AskInteraction | null {
  return (
    previewAsks.find((item) => item.id === id) ??
    previewClosedAsks.find((item) => item.id === id) ??
    null
  );
}
