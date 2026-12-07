import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  API_TOKEN_SCOPE_DESCRIPTIONS,
  API_TOKEN_SCOPES,
  type AskMessageInput,
  agentNotificationCreateSchema,
  appleNativeTokenExchangeSchema,
  askCreateSchema,
  askMessage,
  deviceRegisterSchema,
  inboxMarkAllReadSchema,
  interactionCreateSchema,
  interactionResponseSchema,
  LIVE_ACTIVITY_SCHEMA_VERSION,
  liveActivityBackgroundTokenSchema,
  liveActivityEndSchema,
  liveActivityPropsSchema,
  liveActivityStartSchema,
  liveActivityUpdateSchema,
  NOTIFICATION_BODY_MAX_CHARS,
  normalizeProjectName,
  OAUTH_DEFAULT_SCOPES,
  OAUTH_SCOPES,
  pushDataSchema,
  sanitizeDisplayText,
  serviceCreateSchema,
  teamNameSchema,
  truncateToUtf8Bytes,
  uploadCreateSchema,
  utf8ByteLength,
  webhookRequestSchema,
} from "./index";

describe("appleNativeTokenExchangeSchema", () => {
  it("requires both bounded Apple credentials", () => {
    expect(
      appleNativeTokenExchangeSchema.safeParse({
        authorizationCode: "single-use-code",
        identityToken: "identity-token",
      }).success,
    ).toBe(true);
    expect(appleNativeTokenExchangeSchema.safeParse({ authorizationCode: "code" }).success).toBe(
      false,
    );
    expect(
      appleNativeTokenExchangeSchema.safeParse({
        authorizationCode: "x".repeat(4097),
        identityToken: "token",
      }).success,
    ).toBe(false);
  });
});

describe("webhookRequestSchema", () => {
  it("accepts a minimal payload", () => {
    const result = webhookRequestSchema.safeParse({ body: "Deploy finished" });
    expect(result.success).toBe(true);
  });

  it("rejects a missing body", () => {
    expect(webhookRequestSchema.safeParse({}).success).toBe(false);
    expect(webhookRequestSchema.safeParse({ body: "" }).success).toBe(false);
    expect(webhookRequestSchema.safeParse({ body: "   " }).success).toBe(false);
  });

  it("rejects invalid URLs", () => {
    expect(webhookRequestSchema.safeParse({ body: "x", imageUrl: "not-a-url" }).success).toBe(
      false,
    );
    expect(webhookRequestSchema.safeParse({ body: "x", url: "also nope" }).success).toBe(false);
  });

  it("only accepts public HTTPS image URLs", () => {
    expect(
      webhookRequestSchema.safeParse({ body: "x", imageUrl: "http://example.com/a.png" }).success,
    ).toBe(false);
    expect(
      webhookRequestSchema.safeParse({ body: "x", imageUrl: "https://127.0.0.1/a.png" }).success,
    ).toBe(false);
    expect(
      webhookRequestSchema.safeParse({ body: "x", imageUrl: "https://192.168.1.8/a.png" }).success,
    ).toBe(false);
    expect(
      webhookRequestSchema.safeParse({ body: "x", imageUrl: "https://example.com/a.png" }).success,
    ).toBe(true);
  });

  it("accepts web and app-link tap destinations while blocking unsafe schemes", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "blob:https://example.com/id",
      "about:blank",
      "hark://inbox/evt_1",
      "HARK://web/app_12345678?url=/x",
      "page.sidetone.app://notification/evt_1",
      "ceo.ryan.hark://notification/evt_1",
      "exp+hark://expo-development-client/?url=http://10.0.0.1:8081",
      "exp://192.168.1.2:8081",
      "exps://u.expo.dev/x",
      "myapp://expo-development-client/?url=http://10.0.0.1:8081",
      "itms-services://?action=download-manifest&url=https://example.com/m.plist",
      "App-prefs:root=General",
      "prefs:root=WIFI",
    ]) {
      expect(webhookRequestSchema.safeParse({ body: "x", url }).success).toBe(false);
    }
    for (const url of [
      "http://example.com",
      "https://example.com",
      "tel:+15555550100",
      "sms:+15555550100",
      "mailto:ops@example.com",
      "linear://issue/ENG-1",
      "shortcuts://run-shortcut?name=Deploy%20Finished&input=text&text=production",
    ]) {
      expect(webhookRequestSchema.safeParse({ body: "x", url }).success).toBe(true);
    }
  });

  it("rejects image URLs on mapped and carrier-grade private ranges", () => {
    for (const imageUrl of [
      "https://[::ffff:127.0.0.1]/a.png",
      "https://100.64.0.1/a.png",
      "https://192.0.0.1/a.png",
      "https://198.18.0.1/a.png",
      "https://localhost./a.png",
      "https://app.localhost./a.png",
      "https://metadata.google.internal/a.png",
      "https://[::]/a.png",
      "https://[::1]/a.png",
      "https://[::7f00:1]/a.png",
      "https://[64:ff9b::7f00:1]/a.png",
      "https://[64:ff9b:1::a00:1]/a.png",
      "https://[fe80::1]/a.png",
      "https://0x7f000001/a.png",
      "https://2130706433/a.png",
      "https://169.254.169.254./a.png",
    ]) {
      expect(webhookRequestSchema.safeParse({ body: "x", imageUrl }).success).toBe(false);
    }
    for (const imageUrl of [
      "https://example.com./a.png",
      "https://fcbarcelona.example/a.png",
      "https://[2606:4700::1111]/a.png",
    ]) {
      expect(webhookRequestSchema.safeParse({ body: "x", imageUrl }).success).toBe(true);
    }
  });

  it("accepts full overrides", () => {
    const result = webhookRequestSchema.safeParse({
      body: "3 new sign-ups",
      title: "Acme CRM",
      imageUrl: "https://example.com/logo.png",
      url: "https://example.com/dashboard",
    });
    expect(result.success).toBe(true);
  });

  it("normalizes device routing targets for stable idempotency", () => {
    const result = webhookRequestSchema.safeParse({
      body: "Targeted",
      deviceIds: ["dev_b", "dev_a", "dev_b"],
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.deviceIds).toEqual(["dev_a", "dev_b"]);
  });

  it("rejects an empty device routing list", () => {
    expect(webhookRequestSchema.safeParse({ body: "Targeted", deviceIds: [] }).success).toBe(false);
  });

  it("accepts the raised body capacity while enforcing the UTF-8 byte cap", () => {
    expect(
      webhookRequestSchema.safeParse({ body: "x".repeat(NOTIFICATION_BODY_MAX_CHARS) }).success,
    ).toBe(true);
    expect(
      webhookRequestSchema.safeParse({ body: "x".repeat(NOTIFICATION_BODY_MAX_CHARS + 1) }).success,
    ).toBe(false);
    // 6,000 characters of a 3-byte glyph is 18,000 bytes: over the byte cap.
    expect(webhookRequestSchema.safeParse({ body: "気".repeat(6_000) }).success).toBe(false);
    expect(webhookRequestSchema.safeParse({ body: "気".repeat(5_000) }).success).toBe(true);
  });

  it("keeps interactive bodies within the unchanged prompt limit", () => {
    const long = "x".repeat(2_001);
    expect(webhookRequestSchema.safeParse({ body: long }).success).toBe(true);
    expect(
      webhookRequestSchema.safeParse({ body: long, response: { type: "approval" } }).success,
    ).toBe(false);
    expect(
      webhookRequestSchema.safeParse({
        body: "x".repeat(2_000),
        response: { type: "approval" },
      }).success,
    ).toBe(true);
  });

  it("accepts optional project, summary, and bodyFormat metadata", () => {
    const result = webhookRequestSchema.safeParse({
      body: "Deploy finished",
      project: "Acme App",
      summary: "Deploy finished",
      bodyFormat: "markdown",
    });
    expect(result.success).toBe(true);
    expect(webhookRequestSchema.safeParse({ body: "x", bodyFormat: "html" }).success).toBe(false);
    expect(webhookRequestSchema.safeParse({ body: "x", project: "" }).success).toBe(false);
    expect(webhookRequestSchema.safeParse({ body: "x", project: "a\nb" }).success).toBe(false);
    expect(webhookRequestSchema.safeParse({ body: "x", project: "\u200b\u202e" }).success).toBe(
      false,
    );
    expect(
      webhookRequestSchema.parse({ body: "x", project: " Ac\u202eme\u200b  App\u0085 " }).project,
    ).toBe("Acme App");
    expect(webhookRequestSchema.safeParse({ body: "x", project: "p".repeat(81) }).success).toBe(
      false,
    );
    expect(webhookRequestSchema.safeParse({ body: "x", summary: "s".repeat(501) }).success).toBe(
      false,
    );
  });

  it("accepts fixed interactive response types and validates callbacks", () => {
    expect(
      webhookRequestSchema.parse({
        body: "Deploy?",
        response: {
          type: "approval",
          callback: { url: "https://ci.example.com/hark", token: "x".repeat(32) },
        },
      }).response,
    ).toMatchObject({ type: "approval", expiresInSeconds: 900 });
    expect(
      webhookRequestSchema.safeParse({ body: "Reply?", response: { type: "text" } }).success,
    ).toBe(true);
    expect(
      webhookRequestSchema.safeParse({ body: "No", response: { type: "custom" } }).success,
    ).toBe(false);
    expect(
      webhookRequestSchema.safeParse({
        body: "No",
        response: {
          type: "yes_no",
          callback: { url: "http://localhost/callback", token: "x".repeat(32) },
        },
      }).success,
    ).toBe(false);
  });
});

describe("agentNotificationCreateSchema", () => {
  it("defaults the title and normalizes device targets", () => {
    const result = agentNotificationCreateSchema.safeParse({
      body: "Deploy finished",
      deviceIds: ["dev_b", "dev_a", "dev_b"],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.title).toBe("Sidetone");
      expect(result.data.deviceIds).toEqual(["dev_a", "dev_b"]);
    }
  });

  it("only accepts public HTTPS image URLs and safe tap destinations", () => {
    expect(agentNotificationCreateSchema.safeParse({ body: "" }).success).toBe(false);
    expect(
      agentNotificationCreateSchema.safeParse({ body: "x", imageUrl: "http://example.com/a.png" })
        .success,
    ).toBe(false);
    expect(
      agentNotificationCreateSchema.safeParse({ body: "x", imageUrl: "https://localhost/a.png" })
        .success,
    ).toBe(false);
    expect(
      agentNotificationCreateSchema.safeParse({ body: "x", url: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(
      agentNotificationCreateSchema.safeParse({
        body: "x",
        imageUrl: "https://example.com/a.png",
        url: "linear://issue/ENG-1",
      }).success,
    ).toBe(true);
  });
});

describe("interaction schemas", () => {
  it("normalizes targets and supplies a conservative expiry", () => {
    const result = interactionCreateSchema.safeParse({
      title: "Release",
      prompt: "Deploy?",
      kind: "approval",
      deviceIds: ["dev_b", "dev_a", "dev_b"],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.deviceIds).toEqual(["dev_a", "dev_b"]);
      expect(result.data.expiresInSeconds).toBe(900);
      expect(result.data.presentation).toBeUndefined();
    }
  });

  it("validates interactive Live Activity requests and cosmetic labels", () => {
    const valid = interactionCreateSchema.safeParse({
      title: "Release",
      prompt: "Send the prepared release email?",
      kind: "approval",
      presentation: "live_activity",
      style: "signal",
      primaryLabel: "Send",
      secondaryLabel: "Deny",
      expiresInSeconds: 900,
    });
    expect(valid.success).toBe(true);
    if (valid.success) expect(valid.data.style).toBe("signal");
    for (const invalid of [
      {
        title: "Reply",
        prompt: "Type a response",
        kind: "reply",
        presentation: "live_activity",
      },
      {
        title: "Release",
        prompt: "Deploy?",
        kind: "approval",
        primaryLabel: "Deploy",
      },
      {
        title: "Release",
        prompt: "Deploy?",
        kind: "approval",
        style: "signal",
      },
      {
        title: "Release",
        prompt: "Deploy?",
        kind: "approval",
        presentation: "live_activity",
        style: "neon",
      },
      {
        title: "Release",
        prompt: "Deploy?",
        kind: "approval",
        presentation: "live_activity",
        expiresInSeconds: 28_801,
      },
      {
        title: "Release",
        prompt: "x".repeat(241),
        kind: "approval",
        presentation: "live_activity",
      },
      {
        title: "Release",
        prompt: "Deploy?",
        kind: "approval",
        presentation: "live_activity",
        primaryLabel: "Deploy\nnow",
      },
    ]) {
      expect(interactionCreateSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("accepts only public HTTPS interaction images", () => {
    expect(
      interactionCreateSchema.safeParse({
        title: "Release",
        prompt: "Deploy?",
        kind: "approval",
        imageUrl: "https://example.com/avatar.png",
      }).success,
    ).toBe(true);
    expect(
      interactionCreateSchema.safeParse({
        title: "Release",
        prompt: "Deploy?",
        kind: "approval",
        imageUrl: "https://10.0.0.2/avatar.png",
      }).success,
    ).toBe(false);
  });

  it("requires text only for reply actions", () => {
    const actionDigest = "a".repeat(64);
    expect(
      interactionResponseSchema.safeParse({ action: "approve", deviceId: "dev_1", actionDigest })
        .success,
    ).toBe(true);
    expect(
      interactionResponseSchema.safeParse({
        action: "reply",
        response: "",
        deviceId: "dev_1",
        actionDigest,
      }).success,
    ).toBe(false);
    expect(
      interactionResponseSchema.safeParse({
        action: "reply",
        response: "Ship tomorrow",
        deviceId: "dev_1",
        actionDigest,
      }).success,
    ).toBe(true);
  });
});

describe("askCreateSchema", () => {
  const base = { title: "Merge #7012 now?", prompt: "The billing migration is still running." };
  const issues = (input: unknown) => {
    const result = askCreateSchema.safeParse(input);
    return result.success
      ? []
      : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  };

  it("accepts each kind and resolves choice or reply when kind is left out (rule 1)", () => {
    const options = [{ label: "Merge now" }, { label: "Wait", recommended: true }];
    expect(issues({ ...base, options })).toEqual([]);
    expect(issues({ ...base })).toEqual([]);
    expect(
      issues({ ...base, kind: "yes_no", primaryLabel: "Merge Now", secondaryLabel: "Wait" }),
    ).toEqual([]);
    expect(issues({ ...base, kind: "approval" })).toEqual([]);
    expect(issues({ ...base, kind: "choice", options, multiple: true })).toEqual([]);
  });

  it("adds no defaults, so parsed output matches the request", () => {
    expect(askCreateSchema.parse({ ...base })).toEqual(base);
  });

  it("needs options for a choice and refuses them elsewhere (rules 2 and 3)", () => {
    expect(issues({ ...base, kind: "choice" })).toEqual(["options: A choice needs 2 to 8 options"]);
    expect(issues({ ...base, kind: "reply", options: [{ label: "A" }, { label: "B" }] })).toEqual([
      "options: options are only for kind choice",
    ]);
    expect(issues({ ...base, options: [{ label: "Only one" }] }).length).toBeGreaterThan(0);
    expect(
      issues({
        ...base,
        options: Array.from({ length: 9 }, (_, index) => ({ label: `O${index}` })),
      }).length,
    ).toBeGreaterThan(0);
  });

  it("needs option labels that differ ignoring case and composition (rule 4)", () => {
    expect(issues({ ...base, options: [{ label: "Wait" }, { label: "wait" }] })).toEqual([
      "options: Option labels must be different",
    ]);
    expect(issues({ ...base, options: [{ label: "Caf\u00e9" }, { label: "Cafe\u0301" }] })).toEqual(
      ["options: Option labels must be different"],
    );
  });

  it("allows multiple only on a choice (rule 5)", () => {
    expect(issues({ ...base, kind: "yes_no", multiple: true })).toEqual([
      "multiple: multiple is only for kind choice",
    ]);
  });

  it("allows one recommendation unless multiple (rule 6)", () => {
    const options = [
      { label: "A", recommended: true },
      { label: "B", recommended: true },
    ];
    expect(issues({ ...base, options })).toEqual([
      "options: Recommend at most one option, or set multiple",
    ]);
    expect(issues({ ...base, options, multiple: true })).toEqual([]);
  });

  it("sanitizes custom labels like every ask line", () => {
    const parsed = askCreateSchema.parse({
      ...base,
      kind: "yes_no",
      primaryLabel: "Merge\u202e Now\u200b",
    });
    expect(parsed.primaryLabel).toBe("Merge Now");
    expect(issues({ ...base, kind: "yes_no", primaryLabel: "x".repeat(25) }).length).toBe(1);
  });

  it("allows custom labels only on yes_no and approval (rule 7)", () => {
    expect(issues({ ...base, primaryLabel: "Go" })).toEqual([
      "primaryLabel: Custom labels are only for yes_no and approval",
    ]);
    expect(
      issues({ ...base, options: [{ label: "A" }, { label: "B" }], secondaryLabel: "No" }),
    ).toEqual(["secondaryLabel: Custom labels are only for yes_no and approval"]);
  });

  it("attaches each upload once (rule 8)", () => {
    const uploadId = "upl_AAAAAAAAAAAAAAAA";
    expect(issues({ ...base, attachments: [{ uploadId }, { uploadId }] })).toEqual([
      "attachments: Attach each upload once",
    ]);
    expect(issues({ ...base, attachments: [{ uploadId: "upl_short" }] }).length).toBeGreaterThan(0);
  });

  it("keeps one-line fields one line and strips invisible characters", () => {
    expect(issues({ ...base, title: "Merge\nnow?" })).toEqual(["title: Must be a single line"]);
    expect(askCreateSchema.parse({ ...base, title: "Merge\u202e now\u200b?" }).title).toBe(
      "Merge now?",
    );
    expect(issues({ ...base, title: "\u200b" }).length).toBeGreaterThan(0);
  });

  it("cleans the prompt, option details, captions and body of bidi and zero-width text (M3)", () => {
    const parsed = askCreateSchema.parse({
      title: "Merge?",
      prompt: " Keep the\u202e branch\u200b?\r\nIt is \u2066safe\u2069. ",
      options: [{ label: "A", detail: "keeps\u202e the branch\u200d\nfor now" }, { label: "B" }],
      attachments: [{ uploadId: "upl_AAAAAAAAAAAAAAAA", caption: "Before\u202e\u200b shot" }],
      body: "Text \u202ereversed\u202c and a family 👩\u200d👩\u200d👧 and `co\u2066de\u2069`",
    });
    expect(parsed.prompt).toBe("Keep the branch?\nIt is safe.");
    expect(parsed.options?.[0]?.detail).toBe("keeps the branch for now");
    expect(parsed.attachments?.[0]?.caption).toBe("Before shot");
    expect(parsed.body).toBe("Text reversed and a family 👩\u200d👩\u200d👧 and `code`");
    expect(askCreateSchema.safeParse({ title: "T", prompt: "\u200b\u202e" }).success).toBe(false);
    // Classic prompts are untouched (their idempotency hashes don't change).
    expect(
      interactionCreateSchema.parse({ title: "T", prompt: "a\u202eb", kind: "reply" }).prompt,
    ).toBe("a\u202eb");
  });

  it("bounds body, links, context, replaces and expiry", () => {
    expect(issues({ ...base, body: "x".repeat(8_001) }).length).toBeGreaterThan(0);
    expect(issues({ ...base, body: "気".repeat(5_500) })).toEqual([
      "body: body must be at most 16384 bytes of UTF-8",
    ]);
    expect(
      issues({ ...base, links: [{ title: "PR", url: "https://github.com/a/b/pull/1" }] }),
    ).toEqual([]);
    for (const url of ["javascript:alert(1)", "https://user:pass@example.com/", "ftp://x.y/"]) {
      expect(issues({ ...base, links: [{ title: "PR", url }] }).length).toBeGreaterThan(0);
    }
    for (const sessionId of [
      "ses_abc123XYZ",
      "claude:thread-42",
      "cursor.run_01",
      "550e8400-e29b-41d4-a716-446655440000",
    ]) {
      expect(issues({ ...base, context: { sessionId, client: "claude-code" } })).toEqual([]);
    }
    expect(issues({ ...base, context: { sessionId: "" } }).length).toBeGreaterThan(0);
    expect(issues({ ...base, context: { sessionId: "ses_../../x" } }).length).toBeGreaterThan(0);
    expect(issues({ ...base, context: { sessionId: "has space" } }).length).toBeGreaterThan(0);
    expect(issues({ ...base, context: { sessionId: "a".repeat(129) } }).length).toBeGreaterThan(0);
    expect(issues({ ...base, context: { client: "a".repeat(61) } }).length).toBeGreaterThan(0);
    expect(issues({ ...base, project: "acme/api" })).toEqual([]);
    expect(issues({ ...base, project: "line1\nline2" }).length).toBeGreaterThan(0);
    expect(issues({ ...base, replaces: "int_AAAAAAAAAAAAAAAA" })).toEqual([]);
    expect(issues({ ...base, replaces: "evt_AAAAAAAAAAAAAAAA" }).length).toBeGreaterThan(0);
    expect(issues({ ...base, expiresInSeconds: 59 }).length).toBeGreaterThan(0);
    expect(issues({ ...base, expiresInSeconds: 604_801 }).length).toBeGreaterThan(0);
    expect(issues({ ...base, expiresInSeconds: 604_800 })).toEqual([]);
  });

  it("leaves the classic create schema's kinds unchanged", () => {
    expect(
      interactionCreateSchema.safeParse({ title: "T", prompt: "P", kind: "choice" }).success,
    ).toBe(false);
  });
});

describe("interactionResponseSchema for asks", () => {
  const actionDigest = "b".repeat(64);
  const device = { deviceId: "dev_1", actionDigest };

  it("accepts every answer action with optional notes where they belong", () => {
    for (const input of [
      { action: "approve", ...device, note: "Ship it after lunch" },
      { action: "no", ...device },
      { action: "choose", options: ["Wait"], ...device, note: "Ping me" },
      { action: "choose", options: ["A", "B"], ...device },
      { action: "more_context", ...device },
      { action: "more_context", ...device, note: "What does B break?" },
      { action: "dismiss", ...device },
    ]) {
      expect(interactionResponseSchema.safeParse(input).success).toBe(true);
    }
  });

  it("refuses empty choices, empty notes and long notes", () => {
    for (const input of [
      { action: "choose", options: [], ...device },
      { action: "choose", options: [""], ...device },
      { action: "yes", ...device, note: "" },
      { action: "more_context", ...device, note: "x".repeat(2_001) },
      { action: "dismiss", deviceId: "dev_1", actionDigest: "nope" },
    ]) {
      expect(interactionResponseSchema.safeParse(input).success).toBe(false);
    }
  });

  it("drops a note on dismiss and reply rather than storing it", () => {
    const parsed = interactionResponseSchema.parse({ action: "dismiss", ...device, note: "x" });
    expect(parsed).toEqual({ action: "dismiss", ...device });
  });
});

describe("askMessage", () => {
  const ask: AskMessageInput = {
    id: "int_8Kq2ZsVd0aR1xYbT",
    status: "pending",
    expiresAt: "2026-11-21T18:02:11.204Z",
    answer: null,
    cancelReason: null,
    withdrawReason: null,
    replacedById: null,
  };

  it("words every state", () => {
    const rows: Array<[Partial<AskMessageInput>, string]> = [
      [{}, "Waiting for the user's answer. It expires at 2026-11-21T18:02:11.204Z."],
      [
        {
          status: "answered",
          answer: {
            type: "options",
            options: ["Wait for the migration"],
            recommended: true,
            note: "Ping me when it's merged.",
          },
        },
        'The user chose "Wait for the migration" (your recommendation). Their note: "Ping me when it\'s merged."',
      ],
      [
        { status: "answered", answer: { type: "options", options: ["A"], recommended: false } },
        'The user chose "A".',
      ],
      [
        {
          status: "answered",
          answer: { type: "options", options: ["a", "b", "c"], recommended: true },
        },
        'The user chose "a", "b" and "c" (your recommendations).',
      ],
      [
        {
          status: "answered",
          answer: { type: "options", options: ["a", "b"], recommended: false, note: "Both" },
        },
        'The user chose "a" and "b". Their note: "Both"',
      ],
      [{ status: "yes", answer: { type: "yes", label: "Yes" } }, 'The user answered "Yes".'],
      [
        { status: "yes", answer: { type: "yes", label: "Merge Now", note: "Go" } },
        'The user answered "Merge Now" (yes). Their note: "Go"',
      ],
      [{ status: "no", answer: { type: "no", label: "Wait" } }, 'The user answered "Wait" (no).'],
      [
        { status: "approved", answer: { type: "approve", label: "Approve" } },
        'The user answered "Approve".',
      ],
      [
        { status: "denied", answer: { type: "deny", label: "Deny", note: 'Not "today"' } },
        'The user answered "Deny". Their note: "Not "today""',
      ],
      [
        { status: "replied", answer: { type: "text", text: "Use the staging DB" } },
        'The user replied: "Use the staging DB"',
      ],
      [
        { status: "replied", kind: "reply", answer: { type: "text", text: "Use the staging DB" } },
        'The user replied: "Use the staging DB"',
      ],
      // A typed reply is never the approval, yes or option the ask asked for (e2e: an agent read
      // "Yes, go ahead and drop it." on an approval ask as an approval).
      [
        {
          status: "replied",
          kind: "approval",
          answer: { type: "text", text: "Yes, go ahead and drop it." },
        },
        'The user replied in words instead of approving: "Yes, go ahead and drop it.". A reply is not an approval, even if it sounds like one: don\'t do what you asked about on the strength of it. If you still need their approval, ask again with kind approval.',
      ],
      [
        { status: "replied", kind: "yes_no", answer: { type: "text", text: "Sure" } },
        'The user replied in words instead of answering yes or no: "Sure". Treat it as their comment, not as a yes; if you need a yes, ask again.',
      ],
      [
        { status: "replied", kind: "choice", answer: { type: "text", text: "Hold it" } },
        'The user replied in words instead of picking an option: "Hold it". Read it as their answer; no option was chosen.',
      ],
      [
        { status: "more_context", answer: { type: "more_context" } },
        'The user needs more context before answering. Explain what this is about, what each option leads to and what you recommend, then ask again with replaces: "int_8Kq2ZsVd0aR1xYbT".',
      ],
      [
        { status: "more_context", answer: { type: "more_context", note: "Which DB?" } },
        'The user needs more context before answering. Their note: "Which DB?" Explain what this is about, what each option leads to and what you recommend, then ask again with replaces: "int_8Kq2ZsVd0aR1xYbT".',
      ],
      [
        { status: "dismissed", answer: { type: "dismissed" } },
        "The user dismissed this ask without answering. Don't wait on it: use your judgment, or drop it.",
      ],
      [
        { status: "expired" },
        "Nobody answered before it expired at 2026-11-21T18:02:11.204Z. Decide without it, or ask again if it still matters.",
      ],
      [{ status: "canceled", cancelReason: "withdrawn" }, "You withdrew this ask."],
      [
        { status: "canceled", cancelReason: "withdrawn", withdrawReason: "Fixed it myself" },
        'You withdrew this ask: "Fixed it myself".',
      ],
      [
        { status: "canceled", cancelReason: "replaced", replacedById: "int_BBBBBBBBBBBBBBBB" },
        "You replaced this ask with int_BBBBBBBBBBBBBBBB.",
      ],
    ];
    for (const [overrides, expected] of rows) {
      expect(askMessage({ ...ask, ...overrides })).toBe(expected);
    }
  });
});

describe("uploadCreateSchema", () => {
  const upload = { name: "shot.png", size: 1, sha256: "c".repeat(64) };

  it("bounds the size to 50 MiB and keeps the name a plain basename", () => {
    expect(uploadCreateSchema.safeParse(upload).success).toBe(true);
    expect(uploadCreateSchema.safeParse({ ...upload, size: 0 }).success).toBe(false);
    expect(uploadCreateSchema.safeParse({ ...upload, size: 52_428_801 }).success).toBe(false);
    expect(uploadCreateSchema.safeParse({ ...upload, sha256: "C".repeat(64) }).success).toBe(false);
    expect(uploadCreateSchema.parse({ ...upload, name: "../a/b\\c\u0000\u202e.png" }).name).toBe(
      ".._a_b_c.png",
    );
    expect(uploadCreateSchema.safeParse({ ...upload, name: "\u0000" }).success).toBe(false);
    expect(uploadCreateSchema.safeParse({ ...upload, name: "." }).success).toBe(false);
    expect(uploadCreateSchema.safeParse({ ...upload, name: " .. " }).success).toBe(false);
    expect(uploadCreateSchema.safeParse({ ...upload, name: "..." }).success).toBe(true);
  });
});

describe("Live Activity schemas", () => {
  it("accepts the fixed Hark schema and bounds progress", () => {
    const props = {
      schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
      activityId: "act_1",
      title: "Build release",
      status: "Running tests",
      detail: "Workspace checks",
      progress: 0.42,
      updatedAt: new Date().toISOString(),
      symbol: "build",
      privacyMode: "standard",
    };
    expect(liveActivityPropsSchema.safeParse(props).success).toBe(true);
    expect(liveActivityPropsSchema.safeParse({ ...props, progress: 1.01 }).success).toBe(false);
    expect(liveActivityPropsSchema.safeParse({ ...props, schemaVersion: 2 }).success).toBe(false);
  });

  it("keeps style optional in props but defaulted on start", () => {
    const props = {
      schemaVersion: LIVE_ACTIVITY_SCHEMA_VERSION,
      activityId: "act_1",
      title: "Build release",
      status: "Running tests",
      updatedAt: new Date().toISOString(),
      symbol: "build",
      privacyMode: "standard",
    };
    // Payloads written before the field existed must keep validating.
    expect(liveActivityPropsSchema.safeParse(props).success).toBe(true);
    expect(liveActivityPropsSchema.safeParse({ ...props, style: "ring" }).success).toBe(true);
    expect(liveActivityPropsSchema.safeParse({ ...props, style: "neon" }).success).toBe(false);
    expect(liveActivityPropsSchema.safeParse({ ...props, style: "approval" }).success).toBe(false);
    for (const style of ["shell", "verdict", "signal"] as const) {
      expect(liveActivityPropsSchema.safeParse({ ...props, style }).success).toBe(false);
    }
    expect(
      liveActivityPropsSchema.safeParse({
        ...props,
        style: "approval",
        interaction: {
          id: "int_1",
          kind: "approval",
          prompt: "Deploy?",
          primaryLabel: "Deploy",
          secondaryLabel: "Deny",
          primaryAction: "approve",
          secondaryAction: "deny",
          state: "pending",
        },
      }).success,
    ).toBe(true);
    for (const style of ["shell", "verdict", "signal"] as const) {
      expect(
        liveActivityPropsSchema.safeParse({
          ...props,
          style,
          interaction: {
            id: "int_1",
            kind: "approval",
            prompt: "Deploy?",
            primaryLabel: "Deploy",
            secondaryLabel: "Deny",
            primaryAction: "approve",
            secondaryAction: "deny",
            state: "pending",
          },
        }).success,
      ).toBe(true);
    }
    expect(
      liveActivityPropsSchema.safeParse({
        ...props,
        style: "approval",
        interaction: {
          id: "int_1",
          kind: "approval",
          prompt: "Deploy?",
          primaryLabel: "Deploy",
          secondaryLabel: "Deny",
          primaryAction: "yes",
          secondaryAction: "no",
          state: "pending",
        },
      }).success,
    ).toBe(false);

    expect(liveActivityStartSchema.parse({ title: "Task", status: "Starting" }).style).toBe(
      "standard",
    );
    expect(
      liveActivityStartSchema.parse({ title: "Task", status: "Starting", style: "hero" }).style,
    ).toBe("hero");
    expect(
      liveActivityStartSchema.safeParse({ title: "Task", status: "Starting", style: "neon" })
        .success,
    ).toBe(false);
    expect(
      liveActivityStartSchema.safeParse({ title: "Task", status: "Starting", style: "signal" })
        .success,
    ).toBe(false);

    // Updates accept a style change and it counts as a meaningful field.
    expect(liveActivityUpdateSchema.safeParse({ style: "steps" }).success).toBe(true);
    expect(liveActivityUpdateSchema.safeParse({ style: "approval" }).success).toBe(false);
    expect(liveActivityUpdateSchema.safeParse({ style: "signal" }).success).toBe(false);
    expect(liveActivityUpdateSchema.safeParse({ style: "neon" }).success).toBe(false);
    expect(liveActivityUpdateSchema.parse({ style: "terminal" }).style).toBe("terminal");
  });

  it("normalizes start targets and requires a meaningful update", () => {
    const start = liveActivityStartSchema.parse({
      title: "Task",
      status: "Starting",
      deviceIds: ["dev_b", "dev_a", "dev_b"],
    });
    expect(start.deviceIds).toEqual(["dev_a", "dev_b"]);
    expect(start).toMatchObject({
      accentColor: "#5ED8B7",
      expiresInSeconds: 28_800,
      staleAfterSeconds: 14_400,
      replace: false,
    });
    expect(
      liveActivityStartSchema.safeParse({
        title: "Task",
        status: "Starting",
        accentColor: "#aBc123",
      }).success,
    ).toBe(true);
    for (const accentColor of ["5ED8B7", "#fff", "#5ED8B7CC", "#GGGGGG"]) {
      expect(
        liveActivityStartSchema.safeParse({ title: "Task", status: "Starting", accentColor })
          .success,
      ).toBe(false);
    }
    expect(liveActivityUpdateSchema.safeParse({ ifSequence: 0 }).success).toBe(false);
    expect(liveActivityUpdateSchema.safeParse({ progress: null, ifSequence: 2 }).success).toBe(
      true,
    );
    expect(liveActivityEndSchema.parse({}).dismissAfterSeconds).toBe(0);
  });

  it("validates background update-token registration", () => {
    const input = {
      deliveryId: "lad_1",
      registrationToken: "a".repeat(43),
      nativeActivityId: "native_1",
      updateToken: "ab".repeat(32),
    };
    expect(liveActivityBackgroundTokenSchema.safeParse(input).success).toBe(true);
    expect(
      liveActivityBackgroundTokenSchema.safeParse({ ...input, registrationToken: "short" }).success,
    ).toBe(false);
  });
});

describe("serviceCreateSchema", () => {
  it("requires a title", () => {
    expect(serviceCreateSchema.safeParse({}).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ title: "CI Alerts" }).success).toBe(true);
  });

  it("allows nullable optional fields", () => {
    const result = serviceCreateSchema.safeParse({ title: "CI", imageUrl: null, url: null });
    expect(result.success).toBe(true);
  });

  it("accepts a custom app deep link as the default destination", () => {
    expect(
      serviceCreateSchema.safeParse({ title: "CI", url: "example-app://builds/48" }).success,
    ).toBe(true);
  });
});

describe("deviceRegisterSchema", () => {
  it("constrains platform to ios", () => {
    expect(
      deviceRegisterSchema.safeParse({ expoPushToken: "ExponentPushToken[x]", platform: "ios" })
        .success,
    ).toBe(true);
    expect(
      deviceRegisterSchema.safeParse({
        expoPushToken: "ExponentPushToken[x]",
        platform: "android",
      }).success,
    ).toBe(false);
  });
});

describe("pushDataSchema", () => {
  it("round-trips a full payload", () => {
    const result = pushDataSchema.safeParse({
      v: 1,
      eventId: "evt_1",
      serviceId: "svc_1",
      sourceId: "svc_1",
      sourceName: "Acme CRM",
      avatarUrl: "https://example.com/a.png",
      url: "linear://issue/ENG-1",
      conversationId: "hark-svc_1",
    });
    expect(result.success).toBe(true);
  });

  it("rejects an unsafe destination from a legacy or forged push", () => {
    const result = pushDataSchema.safeParse({
      v: 1,
      eventId: "evt_1",
      serviceId: "svc_1",
      sourceId: "svc_1",
      sourceName: "Acme CRM",
      url: "javascript:alert(1)",
      conversationId: "hark-svc_1",
    });
    expect(result.success).toBe(false);
  });

  it("carries an optional project association that legacy payloads omit", () => {
    const legacy = {
      v: 1,
      eventId: "evt_1",
      serviceId: "svc_1",
      sourceId: "svc_1",
      sourceName: "Acme CRM",
      conversationId: "hark-svc_1",
    };
    expect(pushDataSchema.safeParse(legacy).success).toBe(true);
    expect(pushDataSchema.safeParse({ ...legacy, projectId: "prj_1" }).success).toBe(true);
  });

  it("accepts only versioned notification withdrawal commands", () => {
    expect(
      pushDataSchema.safeParse({
        v: 1,
        command: "notification.withdraw",
        eventId: "evt_1",
      }).success,
    ).toBe(true);
    expect(
      pushDataSchema.safeParse({
        v: 2,
        command: "notification.withdraw",
        eventId: "evt_1",
      }).success,
    ).toBe(false);
  });

  it("accepts ask pushes and the silent interaction.closed command", () => {
    const ask = {
      v: 1,
      interactionId: "int_1",
      interactionKind: "choice",
      sourceName: "Merge #7012?",
      conversationId: "hark-ask-session-ses_abc123",
      categoryId: "HARK_REPLY_V1",
      actionDigest: "d".repeat(64),
      format: "ask",
      priority: "now",
    };
    expect(pushDataSchema.safeParse(ask).success).toBe(true);
    expect(pushDataSchema.safeParse({ ...ask, priority: "urgent" }).success).toBe(false);
    const { categoryId: _category, ...withoutCategory } = ask;
    expect(pushDataSchema.safeParse(withoutCategory).success).toBe(true);
    expect(
      pushDataSchema.safeParse({ v: 1, command: "interaction.closed", interactionId: "int_1" })
        .success,
    ).toBe(true);
    expect(
      pushDataSchema.safeParse({ v: 1, command: "interaction.closed", interactionId: "" }).success,
    ).toBe(false);
  });
});

describe("UTF-8 helpers", () => {
  it("counts bytes exactly like UTF-8 encoding", () => {
    for (const sample of [
      "",
      "plain ascii",
      "naïve café",
      "気配りのできる",
      "🚀🔥👩‍👩‍👧‍👦",
      "a".repeat(9000),
    ]) {
      expect(utf8ByteLength(sample)).toBe(Buffer.byteLength(sample, "utf8"));
    }
  });

  it("truncates on code-point boundaries without splitting surrogate pairs", () => {
    expect(truncateToUtf8Bytes("abc", 10)).toBe("abc");
    expect(truncateToUtf8Bytes("abcdef", 3)).toBe("abc");
    expect(truncateToUtf8Bytes("🚀🚀", 5)).toBe("🚀");
    expect(truncateToUtf8Bytes("🚀🚀", 3)).toBe("");
    expect(truncateToUtf8Bytes("気配り", 7)).toBe("気配");
    expect(truncateToUtf8Bytes("anything", 0)).toBe("");
    // Every truncation is itself valid UTF-8 of bounded size.
    for (let budget = 0; budget <= 12; budget += 1) {
      const cut = truncateToUtf8Bytes("aé気🚀aé気🚀", budget);
      expect(Buffer.byteLength(cut, "utf8")).toBeLessThanOrEqual(budget);
      expect(cut.includes("\uFFFD")).toBe(false);
    }
  });
});

describe("project name normalization", () => {
  it("is case-insensitive and NFC-normalized", () => {
    expect(normalizeProjectName("Acme App")).toBe("acme app");
    // U+0065 U+0301 (e + combining acute) folds into U+00E9 (é).
    expect(normalizeProjectName("Cafe\u0301")).toBe(normalizeProjectName("Café"));
    expect(normalizeProjectName("ÄPFEL")).toBe("äpfel");
  });
});

describe("inboxMarkAllReadSchema", () => {
  it("requires an opaque read-through token and accepts an optional project filter", () => {
    expect(inboxMarkAllReadSchema.safeParse({}).success).toBe(false);
    expect(inboxMarkAllReadSchema.safeParse({ readThrough: "" }).success).toBe(false);
    expect(inboxMarkAllReadSchema.safeParse({ readThrough: "x".repeat(201) }).success).toBe(false);
    // The retired timestamp boundary alone is no longer a valid request.
    expect(inboxMarkAllReadSchema.safeParse({ before: "2026-08-09T12:00:00.000Z" }).success).toBe(
      false,
    );
    const parsed = inboxMarkAllReadSchema.safeParse({
      readThrough: "cnQxOjQyOjc",
      project: "unfiled",
    });
    expect(parsed.success).toBe(true);
  });
});

describe("cross-deploy request-hash stability", () => {
  function hash(payload: unknown): string {
    return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  }

  it("keeps parsed webhook payloads and hashes identical to the pre-project schema", () => {
    // Serialized forms produced by the schema that shipped before projects
    // existed. If any fixture changes, replayed Idempotency-Key requests from
    // an old deploy would 409 against rows written by a new deploy.
    const fixtures: Array<{ input: unknown; expected: string }> = [
      { input: { body: "Deploy finished" }, expected: '{"body":"Deploy finished"}' },
      {
        input: { title: "CI", body: "Build failed", url: "https://example.com/build/1" },
        expected: '{"body":"Build failed","title":"CI","url":"https://example.com/build/1"}',
      },
      {
        input: { body: "Targeted", deviceIds: ["dev_b", "dev_a", "dev_b"] },
        expected: '{"body":"Targeted","deviceIds":["dev_a","dev_b"]}',
      },
      {
        input: { body: "Deploy?", response: { type: "approval", correlationId: "deploy-1" } },
        expected:
          '{"body":"Deploy?","response":{"type":"approval","expiresInSeconds":900,"correlationId":"deploy-1"}}',
      },
    ];
    for (const fixture of fixtures) {
      const parsed = webhookRequestSchema.parse(fixture.input);
      expect(JSON.stringify(parsed)).toBe(fixture.expected);
      expect(hash(parsed)).toBe(hash(JSON.parse(fixture.expected)));
    }
  });

  it("keeps parsed agent notification payloads identical to the pre-project schema", () => {
    const fixtures: Array<{ input: unknown; expected: string }> = [
      { input: { body: "Done" }, expected: '{"body":"Done","title":"Sidetone"}' },
      {
        input: { body: "Done", title: "Deploybot", imageUrl: "https://example.com/a.png" },
        expected: '{"body":"Done","title":"Deploybot","imageUrl":"https://example.com/a.png"}',
      },
    ];
    for (const fixture of fixtures) {
      const parsed = agentNotificationCreateSchema.parse(fixture.input);
      expect(JSON.stringify(parsed)).toBe(fixture.expected);
    }
  });

  it("appends new optional fields after every legacy key", () => {
    const parsed = webhookRequestSchema.parse({
      project: "Acme",
      body: "x",
      title: "T",
      summary: "s",
    });
    expect(JSON.stringify(parsed)).toBe('{"body":"x","title":"T","project":"Acme","summary":"s"}');
  });
});

describe("OAuth scopes", () => {
  it("map 1:1 to API token scopes plus offline_access", () => {
    expect(OAUTH_SCOPES).toEqual([...API_TOKEN_SCOPES, "offline_access"]);
    expect(Object.keys(API_TOKEN_SCOPE_DESCRIPTIONS).sort()).toEqual([...API_TOKEN_SCOPES].sort());
  });

  it("default to everything except tokens:manage", () => {
    expect(OAUTH_DEFAULT_SCOPES).not.toContain("tokens:manage");
    expect(OAUTH_DEFAULT_SCOPES).toContain("offline_access");
    expect(OAUTH_DEFAULT_SCOPES).toHaveLength(OAUTH_SCOPES.length - 1);
  });
});

describe("sanitizeDisplayText", () => {
  it("strips controls, bidi and zero-width characters and collapses whitespace", () => {
    expect(
      sanitizeDisplayText("  URGENT\u202e:\u2066 Hark\u200b\ufeff \t\u0085 alert\u0007 "),
    ).toBe("URGENT: Hark alert");
    expect(teamNameSchema.parse(" Acme\u202a  Ops ")).toBe("Acme Ops");
    expect(teamNameSchema.safeParse("\u200b\u2069").success).toBe(false);
    expect(teamNameSchema.safeParse("a\nb").success).toBe(false);
  });
});
