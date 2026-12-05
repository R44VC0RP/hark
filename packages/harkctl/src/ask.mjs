// `harkctl ask …`: asks (richer, non-blocking prompts) and the files an agent
// uploads for them. See `harkctl --help` and the README's "Asks" section.
//
// cli.mjs imports this module and this module imports cli.mjs. Nothing here
// touches a cli.mjs binding at module load, so either may be loaded first.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir, hostname } from "node:os";
import { basename, extname, join, resolve as resolvePath } from "node:path";
import {
  assertApiUrl,
  DEFAULT_API_URL,
  loadConfig,
  parseActionLabel,
  parseDuration,
  RequestError,
  readStdinFor,
  request,
  UsageError,
} from "./cli.mjs";

/** Server limit per file (50 MiB). */
export const MAX_FILE_BYTES = 52_428_800;
const UPLOAD_TOKEN_PREFIX = "hark_upl_";
const SESSION_ID_PATTERN = /^ses_[A-Za-z0-9]{6,64}$/;
const CONTEXT_TIMEOUT_MS = 1500;
const UPLOAD_RETRIES = 3;
const ASK_KINDS = ["choice", "yes_no", "approval", "reply"];
const ASK_PRIORITIES = ["now", "soon", "later"];
const LIST_STATUSES = ["open", "closed", "all"];
/** Upload refusals the server reports; they exit 10 (upload_too_slow: the link is too slow for the file). */
const REFUSAL_CODES = new Set([
  "file_too_large",
  "quota_exceeded",
  "token_limit",
  "upload_too_slow",
]);

/** Declared types by extension; the server decides the served type from the bytes. */
const CONTENT_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".diff": "text/x-diff",
  ".patch": "text/x-diff",
};

export function contentTypeFor(path) {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/**
 * Exit code for an ask's state (classic commands keep theirs). Only the
 * answer the ask asked for exits 0: approved, yes, a chosen option, or a
 * reply to a reply ask. Anything else, including words typed in answer to an
 * approval, yes/no or choice ask, is non-zero, so `ask … --wait && deploy`
 * can't run on a reply like "hold until tomorrow".
 */
export function askExitCode(ask) {
  switch (ask?.status) {
    case "approved":
    case "yes":
    case "answered":
      return 0;
    case "replied":
      return ask.kind === "reply" ? 0 : 11;
    case "no":
    case "denied":
      return 5;
    case "expired":
      return 4;
    case "dismissed":
      return 8;
    case "more_context":
      return 9;
    case "canceled":
      return 12;
    case "pending":
      return 13;
    default:
      // A status this harkctl doesn't know is never success.
      return 1;
  }
}

/** A refused upload (too large, over quota, over the token's limits): exit 10. */
function refused(message, status, body) {
  const error = new RequestError(message, status, body);
  error.exitCode = 10;
  return error;
}

/** What a refused upload token means and what to do, instead of a bare "Unauthorized". */
function explainUploadAuth(config, error) {
  if (
    config.source === "upload-token" &&
    error instanceof RequestError &&
    (error.status === 401 || error.status === 403)
  ) {
    error.message =
      "Hark refused the upload token: it expired (they last 15 minutes) or isn't valid for this server. Get a new one with asks_upload_token and run the command it returns.";
  }
  return error;
}

function markRefusal(error) {
  if (
    error instanceof RequestError &&
    (error.status === 413 || REFUSAL_CODES.has(error.body?.code))
  ) {
    error.exitCode = 10;
  }
  return error;
}

// ---------------------------------------------------------------------------
// Context: where the agent is running, sent with uploads and asks
// ---------------------------------------------------------------------------

const CONTEXT_LIMITS = {
  sessionTitle: 120,
  repo: 100,
  branch: 200,
  model: 100,
  machine: 64,
  directory: 500,
};

/** One line (controls become spaces, runs of spaces collapse), cut to `max` code points. */
function oneLine(value, max) {
  let text = "";
  for (const character of String(value)) {
    const code = character.codePointAt(0);
    text += code < 32 || code === 127 || (code >= 0x80 && code < 0xa0) ? " " : character;
  }
  const characters = Array.from(text.replace(/\s+/g, " ").trim());
  return characters.slice(0, max).join("").trim();
}

/**
 * Runs git on `cwd` (with -C) from the home directory: on Windows a bare
 * program name is looked up in the child's working directory before PATH, so
 * starting git inside the repository would run a git.exe checked into it
 * (security review L4).
 */
function runGit(args, { cwd, env }) {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      { cwd: homedir(), env, timeout: CONTEXT_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) => resolve(error ? "" : String(stdout).trim()),
    );
  });
}

/** "git@github.com:acme/app.git" or "https://github.com/acme/app.git" → "app". */
export function repoNameFromRemote(remote) {
  const segment = String(remote)
    .trim()
    .replace(/[/\\]+$/, "")
    .split(/[/\\:]/)
    .pop();
  return segment ? segment.replace(/\.git$/i, "") : "";
}

function withTimeout(promise, milliseconds) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), milliseconds);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The local OpenCode service. The bundled client's discovery probes a health
 * route that current OpenCode builds no longer answer (404 on dev-1323 and
 * dev-1324, seen in the end-to-end test), so when it finds nothing, read the
 * service's own registration (what the client reads too) and talk to its
 * loopback URL directly.
 */
async function discoverOpenCode(env) {
  try {
    const { Service } = await import("@opencode-ai/client/service");
    const endpoint = await Service.discover();
    if (endpoint) return { url: endpoint.url, headers: Service.headers(endpoint) ?? {} };
  } catch {
    // Fall through to the registration file.
  }
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  let info;
  try {
    info = JSON.parse(await readFile(join(stateHome, "opencode", "service.json"), "utf8"));
  } catch {
    return undefined;
  }
  let url;
  try {
    url = new URL(String(info?.url));
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) return undefined;
  const headers =
    typeof info.password === "string"
      ? { authorization: `Basic ${Buffer.from(`opencode:${info.password}`).toString("base64")}` }
      : {};
  return { url: url.origin, headers };
}

/** Title and model of an OpenCode session, from the local OpenCode service; best effort. */
async function openCodeSession(sessionId, env, runtime) {
  const endpoint = await (runtime.discoverOpenCode ?? discoverOpenCode)(env);
  if (!endpoint) return {};
  const response = await fetch(
    new URL(`/api/session/${encodeURIComponent(sessionId)}`, endpoint.url),
    { headers: endpoint.headers ?? {}, signal: AbortSignal.timeout(CONTEXT_TIMEOUT_MS) },
  );
  if (!response.ok) return {};
  const body = await response.json();
  // The service wraps the session in { data }; accept a bare session too.
  const session = body?.data && typeof body.data === "object" ? body.data : body;
  if (session?.id !== undefined && session.id !== sessionId) return {};
  const model =
    typeof session?.model?.providerID === "string" && typeof session.model.id === "string"
      ? `${session.model.providerID}/${session.model.id}`
      : undefined;
  return {
    ...(typeof session?.title === "string" ? { sessionTitle: session.title } : {}),
    ...(model ? { model } : {}),
  };
}

/**
 * Session context for an upload or an ask: the OpenCode session, repo, branch,
 * machine and directory. Every source is best effort (1.5 s) and left out on
 * failure. Returns {} when turned off (--no-context or HARK_ASK_CONTEXT=0).
 */
export async function collectAskContext(env = process.env, runtime = {}, options = {}) {
  if (options["no-context"] || env.HARK_ASK_CONTEXT === "0") return {};
  const cwd = runtime.cwd?.() ?? process.cwd();
  const home = runtime.homedir?.() ?? homedir();
  const sessionId = SESSION_ID_PATTERN.test(env.OPENCODE_SESSION_ID ?? "")
    ? env.OPENCODE_SESSION_ID
    : undefined;
  // git never needs Hark's credentials.
  const gitEnv = { ...env, GIT_TERMINAL_PROMPT: "0" };
  delete gitEnv.HARK_TOKEN;
  delete gitEnv.HARK_UPLOAD_TOKEN;
  const [remote, topLevel, branch, session] = await Promise.all([
    runGit(["remote", "get-url", "origin"], { cwd, env: gitEnv }),
    runGit(["rev-parse", "--show-toplevel"], { cwd, env: gitEnv }),
    runGit(["branch", "--show-current"], { cwd, env: gitEnv }),
    sessionId
      ? withTimeout(
          openCodeSession(sessionId, env, runtime).catch(() => ({})),
          CONTEXT_TIMEOUT_MS,
        ).then((value) => value ?? {})
      : {},
  ]);
  const repo = repoNameFromRemote(remote) || (topLevel ? basename(topLevel) : "");
  const machine = String(runtime.hostname?.() ?? hostname()).split(".")[0];
  const directory =
    home && (cwd === home || cwd.startsWith(`${home}/`) || cwd.startsWith(`${home}\\`))
      ? `~${cwd.slice(home.length)}`
      : cwd;
  const raw = {
    sessionId,
    sessionTitle: session.sessionTitle,
    repo,
    branch,
    model: session.model,
    machine,
    directory,
  };
  const context = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === "") continue;
    const line = key === "sessionId" ? value : oneLine(value, CONTEXT_LIMITS[key]);
    if (line) context[key] = line;
  }
  return context;
}

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

/** Credential for `ask upload`: HARK_UPLOAD_TOKEN when set (no config read), else the login. */
async function uploadConfig(env) {
  const token = env.HARK_UPLOAD_TOKEN;
  if (token === undefined || token === "") return loadConfig(env);
  if (!token.startsWith(UPLOAD_TOKEN_PREFIX)) {
    throw new RequestError(
      "HARK_UPLOAD_TOKEN is not an upload token. Get one with the asks_upload_token tool.",
      401,
    );
  }
  const apiUrl = env.HARK_API_URL ?? DEFAULT_API_URL;
  assertApiUrl(apiUrl, "HARK_API_URL");
  return { token, apiUrl, source: "upload-token" };
}

/** Checks every path before anything is sent: a regular file of 1 byte to 50 MiB. */
async function checkFiles(paths) {
  if (paths.length === 0) throw new UsageError("ask upload requires at least one file");
  const files = [];
  for (const path of paths) {
    let info;
    try {
      info = await stat(path);
    } catch {
      throw refused(`${path}: no such file`, 400, { code: "file_not_found" });
    }
    if (!info.isFile()) throw refused(`${path}: not a regular file`, 400, { code: "not_a_file" });
    if (info.size < 1) throw refused(`${path}: the file is empty`, 400, { code: "file_empty" });
    if (info.size > MAX_FILE_BYTES) {
      throw refused(`${path}: larger than 50 MB (${info.size} bytes)`, 413, {
        code: "file_too_large",
      });
    }
    files.push({ path, size: info.size });
  }
  return files;
}

function sha256File(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Streams a file as the request body with an explicit Content-Length (node:http,
 * not fetch, which may switch a stream body to chunked encoding).
 */
function sendFileContent(config, path, uploadId, size) {
  const base = String(config.apiUrl).replace(/\/$/, "");
  const url = new URL(`${base}/api/agent/uploads/${encodeURIComponent(uploadId)}/content`);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = send(
      url,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/octet-stream",
          "content-length": String(size),
          accept: "application/json",
        },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("error", (error) => reject(new RequestError(error.message, 0)));
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          let body;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            body = { error: `Request failed (${status})` };
          }
          if (status >= 200 && status < 300) {
            resolve(body);
            return;
          }
          const error = new RequestError(body.error ?? "Request failed", status, body);
          error.retryAfter = response.headers["retry-after"];
          reject(error);
        });
      },
    );
    outgoing.on("error", (error) => reject(new RequestError(error.message, 0)));
    const file = createReadStream(path);
    file.on("error", (error) => {
      outgoing.destroy();
      reject(new RequestError(`${path}: ${error.message}`, 0));
    });
    file.pipe(outgoing);
  });
}

/** The server had no slot free; nothing was read, so the same upload can be sent again. */
function isBusy(error) {
  return (
    error instanceof RequestError &&
    (error.status === 503 || error.status === 429) &&
    error.body?.code === "uploads_busy"
  );
}

function isRetryable(error) {
  return error instanceof RequestError && (error.status === 0 || isBusy(error));
}

/**
 * A send that broke partway (network) or one the server still holds
 * (`upload_in_progress`): retry with a new upload, never the same one, so two
 * requests never write the same file. If the broken one did finish, the new
 * create returns it (deduplicated).
 */
function needsNewUpload(error) {
  return (
    error instanceof RequestError &&
    (error.status === 0 ||
      error.status === 502 ||
      error.status === 504 ||
      error.body?.code === "upload_in_progress" ||
      error.body?.code === "upload_not_pending" ||
      // The server couldn't store the bytes (e.g. S3 reset the write) while we were sending.
      error.body?.code === "storage_unavailable")
  );
}

function retryDelayMs(error, attempt) {
  const seconds = Number.parseInt(String(error.retryAfter ?? ""), 10);
  if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 60) return seconds * 1000;
  return 1000 * 2 ** attempt;
}

/** Retries network errors and `uploads_busy` up to 3 times (Retry-After, else 1, 2, 4 s). */
async function withRetries(operation, runtime) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= UPLOAD_RETRIES || !isRetryable(error)) throw markRefusal(error);
      await runtime.sleep(retryDelayMs(error, attempt));
    }
  }
}

/**
 * Upload requests never follow a redirect, so a token only ever reaches
 * HARK_API_URL (node:http, used for the bytes, never follows one either).
 */
async function noRedirect(config, path, init) {
  try {
    return await request(config, path, { ...init, redirect: "manual" });
  } catch (error) {
    if (error instanceof RequestError && error.status >= 300 && error.status < 400) {
      throw new RequestError(
        `${config.apiUrl} answered with a redirect (${error.status}). harkctl sends upload credentials only to HARK_API_URL and doesn't follow redirects.`,
        error.status,
      );
    }
    throw error;
  }
}

/**
 * Uploads files one at a time and returns what `ask upload` prints for each.
 * When one fails, the error names the files already uploaded (their IDs stay
 * usable), so only the rest needs sending again.
 */
async function uploadFiles(config, paths, context, runtime) {
  const files = await checkFiles(paths);
  const uploads = [];
  try {
    await uploadEach(config, files, context, runtime, uploads);
  } catch (caught) {
    const error = explainUploadAuth(config, caught);
    if (uploads.length > 0 && error instanceof Error) {
      const done = uploads.map((upload) => `${upload.name} (${upload.id})`).join(", ");
      error.message = `${error.message.replace(/\.$/, "")}. Already uploaded: ${done}; send only the other files again.`;
      if (error instanceof RequestError) error.uploads = uploads;
    }
    throw error;
  }
  return uploads;
}

async function uploadEach(config, files, context, runtime, uploads) {
  for (const file of files) {
    const sha256 = await sha256File(file.path);
    const create = () =>
      withRetries(
        () =>
          noRedirect(config, "/api/agent/uploads", {
            method: "POST",
            body: JSON.stringify({
              name: basename(resolvePath(file.path)),
              size: file.size,
              sha256,
              contentType: contentTypeFor(file.path),
              ...(Object.keys(context).length > 0 ? { context } : {}),
            }),
          }),
        runtime,
      );
    let created = await create();
    let upload = created.upload;
    for (let attempt = 0; created.needsContent; attempt += 1) {
      try {
        upload = (await sendFileContent(config, file.path, upload.id, file.size)).upload;
        break;
      } catch (error) {
        if (attempt >= UPLOAD_RETRIES || !(isBusy(error) || needsNewUpload(error))) {
          throw markRefusal(error);
        }
        await runtime.sleep(retryDelayMs(error, attempt));
        // Busy: nothing was read, send the same upload again. Broken: a new one.
        if (needsNewUpload(error)) {
          created = await create();
          upload = created.upload;
        }
      }
    }
    uploads.push({
      id: upload.id,
      name: upload.name,
      size: upload.size,
      sha256: upload.sha256,
      kind: upload.kind ?? null,
      contentType: upload.contentType ?? null,
      reused: Boolean(upload.reused),
    });
  }
}

// ---------------------------------------------------------------------------
// Asks
// ---------------------------------------------------------------------------

function requireAskId(id, command) {
  if (!id) throw new UsageError(`ask ${command} requires an ask ID`);
  return encodeURIComponent(id);
}

/** Waits in slices of up to 25 s until the ask closes or the timeout passes. */
async function waitForAsk(config, id, timeoutSeconds, runtime) {
  const deadline = runtime.now() + timeoutSeconds * 1000;
  while (true) {
    const remaining = Math.max(0, (deadline - runtime.now()) / 1000);
    const slice = Math.min(25, Math.ceil(remaining));
    const body = await request(
      config,
      `/api/agent/asks/${encodeURIComponent(id)}/wait?timeout=${slice}`,
    );
    if (body.ask.status !== "pending") return { ask: body.ask, timedOut: false };
    if (runtime.now() >= deadline) return { ask: body.ask, timedOut: true };
  }
}

/** "Release notes=https://example.com/notes?x=1" → { title, url } (split before the URL). */
function parseLink(value) {
  const match = /^(.+?)=(https?:\/\/.+)$/i.exec(String(value));
  if (!match?.[1].trim()) {
    throw new UsageError(`--link must look like <title>=<http(s) url>, got: ${value}`);
  }
  return { title: match[1].trim(), url: match[2].trim() };
}

function oneOf(value, allowed, flag) {
  if (value === undefined) return undefined;
  if (!allowed.includes(value)) {
    throw new UsageError(`--${flag} must be one of: ${allowed.join(", ")}`);
  }
  return value;
}

async function readBody(options) {
  if (options.body !== undefined && options["body-file"] !== undefined) {
    throw new UsageError("--body and --body-file cannot be used together");
  }
  if (options["body-file"] === undefined) return options.body;
  try {
    return await readFile(options["body-file"], "utf8");
  } catch {
    throw new UsageError(`--body-file: cannot read ${options["body-file"]}`);
  }
}

/** Options from --option and --recommend (flags win over --stdin options). */
function buildOptions(options, stdinOptions) {
  const list = options.option?.length
    ? options.option.map((label) => ({ label }))
    : Array.isArray(stdinOptions)
      ? stdinOptions.map((option) => ({ ...option }))
      : undefined;
  for (const label of options.recommend ?? []) {
    if (!list) throw new UsageError("--recommend needs options (--option or --stdin)");
    const match = list.find((option) => option.label === label);
    if (!match) throw new UsageError(`--recommend "${label}" is not one of the options`);
    match.recommended = true;
  }
  return list;
}

async function createAsk(positionals, options, env, runtime) {
  const config = await loadConfig(env);
  const stdin = await readStdinFor(options, "ask create");
  const title = positionals.join(" ") || options.title || stdin.title;
  const prompt = options.prompt ?? stdin.prompt;
  if (!title) throw new UsageError("ask create requires a title");
  if (!prompt) throw new UsageError("ask create requires --prompt");
  if (options.timeout !== undefined && !options.wait) {
    throw new UsageError("--timeout requires --wait");
  }
  const attach = options.attach ?? [];
  const captions = options.caption ?? [];
  if (captions.length > attach.length) {
    throw new UsageError(
      "each --caption belongs to an --attach; there are more captions than files",
    );
  }
  const kind = oneOf(options.kind, ASK_KINDS, "kind");
  const priority = oneOf(options.priority, ASK_PRIORITIES, "priority");
  const body = await readBody(options);
  const askOptions = buildOptions(options, stdin.options);
  const links = options.link?.length ? options.link.map(parseLink) : undefined;
  const expiresInSeconds =
    options["expires-in"] !== undefined ? parseDuration(options["expires-in"]) : undefined;

  const collected = await collectAskContext(env, runtime, options);
  const explicit = stdin.context && typeof stdin.context === "object" ? stdin.context : {};
  const context = { ...collected, ...explicit };
  const uploads =
    attach.length > 0 ? await uploadFiles(config, attach, collected, runtime) : undefined;
  const attachments = uploads?.map((upload, index) => ({
    uploadId: upload.id,
    ...(captions[index] ? { caption: captions[index] } : {}),
  }));

  const { context: _stdinContext, ...stdinFields } = stdin;
  const payload = {
    ...stdinFields,
    title,
    prompt,
    ...(body !== undefined ? { body } : {}),
    ...(kind ? { kind } : {}),
    ...(askOptions ? { options: askOptions } : {}),
    ...(options.multiple ? { multiple: true } : {}),
    ...(options["primary-label"]
      ? { primaryLabel: parseActionLabel(options["primary-label"], "primary-label") }
      : {}),
    ...(options["secondary-label"]
      ? { secondaryLabel: parseActionLabel(options["secondary-label"], "secondary-label") }
      : {}),
    ...(priority ? { priority } : {}),
    ...(attachments ? { attachments } : {}),
    ...(links ? { links } : {}),
    ...(options.replaces ? { replaces: options.replaces } : {}),
    ...(expiresInSeconds !== undefined ? { expiresInSeconds } : {}),
    ...(Object.keys(context).length > 0 ? { context } : {}),
  };

  const created = await request(config, "/api/agent/asks", {
    method: "POST",
    headers: options["idempotency-key"]
      ? { "Idempotency-Key": options["idempotency-key"] }
      : undefined,
    body: JSON.stringify(payload),
  });
  const result = uploads ? { ...created, uploads } : created;
  if (created.accepted === 0) return { body: result, exitCode: 7 };
  // Without --wait the ask was sent; its answer comes later (ask get or wait).
  if (!options.wait) return { body: result, exitCode: 0 };
  const untilExpiry = Math.ceil((Date.parse(created.ask.expiresAt) - runtime.now()) / 1000);
  const timeout =
    options.timeout !== undefined
      ? parseDuration(options.timeout)
      : Number.isFinite(untilExpiry) && untilExpiry > 0
        ? untilExpiry
        : 86_400;
  const waited = await waitForAsk(config, created.ask.id, timeout, runtime);
  return {
    body: { ...result, ask: waited.ask, timedOut: waited.timedOut },
    exitCode: askExitCode(waited.ask),
  };
}

/** `harkctl ask <action> …`; returns { body, exitCode } like every command. */
export async function askCommand(positionals, options, env, runtime) {
  const [action, ...rest] = positionals;
  switch (action) {
    case "upload": {
      const config = await uploadConfig(env);
      const context = await collectAskContext(env, runtime, options);
      const uploads = await uploadFiles(config, rest, context, runtime);
      return { body: { uploads, context }, exitCode: 0 };
    }
    case "context":
      return { body: { context: await collectAskContext(env, runtime, options) }, exitCode: 0 };
    case "create":
      return createAsk(rest, options, env, runtime);
    case "get": {
      const path = `/api/agent/asks/${requireAskId(rest[0], "get")}`;
      const config = await loadConfig(env);
      const body = await request(config, path);
      return { body, exitCode: askExitCode(body.ask) };
    }
    case "wait": {
      requireAskId(rest[0], "wait");
      const timeout = parseDuration(options.timeout ?? "60s");
      const config = await loadConfig(env);
      const body = await waitForAsk(config, rest[0], timeout, runtime);
      // Still pending after the timeout exits 13, like ask get on an open ask.
      return { body, exitCode: askExitCode(body.ask) };
    }
    case "list": {
      const status = oneOf(options.status, LIST_STATUSES, "status");
      const config = await loadConfig(env);
      const suffix = status ? `?status=${status}` : "";
      return { body: await request(config, `/api/agent/asks${suffix}`), exitCode: 0 };
    }
    case "withdraw": {
      const path = `/api/agent/asks/${requireAskId(rest[0], "withdraw")}/withdraw`;
      const config = await loadConfig(env);
      const body = await request(config, path, {
        method: "POST",
        body: JSON.stringify(options.reason ? { reason: options.reason } : {}),
      });
      return { body, exitCode: 0 };
    }
    default:
      throw new UsageError("Unknown command. Run harkctl --help.");
  }
}
