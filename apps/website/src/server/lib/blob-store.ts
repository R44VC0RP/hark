import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { dirname, resolve, sep } from "node:path";
import { PassThrough, type Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { env } from "../env";

/**
 * Where ask attachment bytes live. Keys are made by the server
 * (`asks/<userId>/<uploadId>`), never taken from a request.
 */
export interface BlobStore {
  /**
   * Streams exactly info.size bytes; S3 verifies info.sha256 (ChecksumSHA256). Rejects on any mismatch.
   * `verified`: the body is already a VerifyingStream for this size and hash
   * (the upload route's), so the driver doesn't hash it again (security review L6).
   */
  put(
    key: string,
    body: Readable,
    info: { size: number; sha256: string; verified?: boolean },
  ): Promise<void>;
  /** null when missing. range is inclusive and already validated against size. */
  get(
    key: string,
    range?: { start: number; end: number },
  ): Promise<{ body: Readable; size: number } | null>;
  /** Missing is fine. */
  delete(key: string): Promise<void>;
}

/**
 * The provider refused to read an object (S3 403). Without s3:ListBucket, S3
 * answers 403 rather than 404 for a key that doesn't exist, so the caller,
 * which knows whether the database lists the object, decides what it means.
 */
export class BlobAccessDeniedError extends Error {
  constructor(readonly key: string) {
    super("Storage refused to read the object");
    this.name = "BlobAccessDeniedError";
  }
}

/** The bytes did not match the declared size or SHA-256. */
export class BlobMismatchError extends Error {
  constructor(readonly reason: "size_mismatch" | "checksum_mismatch") {
    super(reason === "size_mismatch" ? "Size mismatch" : "Checksum mismatch");
    this.name = "BlobMismatchError";
  }
}

const KEY_PATTERN = /^asks\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

function assertKey(key: string): void {
  if (!KEY_PATTERN.test(key)) throw new Error("Invalid blob key");
}

/**
 * Counts and hashes bytes as they pass, fails as soon as more than `size`
 * arrive, and checks the total and the SHA-256 at the end. Keeps the first
 * `keep` bytes for type sniffing. Never buffers the stream.
 */
export class VerifyingStream extends Transform {
  readonly #hash = createHash("sha256");
  readonly #size: number;
  readonly #sha256: string;
  readonly #keep: number;
  readonly #head: Buffer[] = [];
  #headBytes = 0;
  bytes = 0;

  constructor(info: { size: number; sha256: string }, keep = 0) {
    super();
    this.#size = info.size;
    this.#sha256 = info.sha256;
    this.#keep = keep;
  }

  /** The first bytes seen (at most `keep`). */
  get head(): Buffer {
    return Buffer.concat(this.#head, this.#headBytes);
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.bytes += chunk.length;
    if (this.bytes > this.#size) {
      done(new BlobMismatchError("size_mismatch"));
      return;
    }
    if (this.#headBytes < this.#keep) {
      const part = chunk.subarray(0, this.#keep - this.#headBytes);
      this.#head.push(Buffer.from(part));
      this.#headBytes += part.length;
    }
    this.#hash.update(chunk);
    done(null, chunk);
  }

  override _flush(done: TransformCallback): void {
    if (this.bytes !== this.#size) {
      done(new BlobMismatchError("size_mismatch"));
      return;
    }
    if (this.#hash.digest("hex") !== this.#sha256) {
      done(new BlobMismatchError("checksum_mismatch"));
      return;
    }
    done();
  }
}

/** Files under `root`, written to `<key>.part` and renamed once verified. */
export function createDiskBlobStore(root: string): BlobStore {
  const base = resolve(root);
  const pathOf = (key: string) => {
    assertKey(key);
    const path = resolve(base, key);
    if (!path.startsWith(base + sep)) throw new Error("Invalid blob key");
    return path;
  };
  return {
    async put(key, body, info) {
      const path = pathOf(key);
      const part = `${path}.part`;
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try {
        const write = createWriteStream(part, { mode: 0o600 });
        if (info.verified) await pipeline(body, write);
        else await pipeline(body, new VerifyingStream(info), write);
        await rename(part, path);
      } catch (error) {
        await rm(part, { force: true });
        throw error;
      }
    },
    async get(key, range) {
      const path = pathOf(key);
      let size: number;
      try {
        size = (await stat(path)).size;
      } catch {
        return null;
      }
      return {
        body: createReadStream(path, range ? { start: range.start, end: range.end } : {}),
        size,
      };
    },
    async delete(key) {
      const path = pathOf(key);
      await rm(path, { force: true });
      await rm(`${path}.part`, { force: true });
    },
  };
}

export interface S3BlobStoreOptions {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Custom S3-compatible endpoint (e.g. Latitude Standard S3); omit for AWS regional. */
  endpoint?: string;
}

function isMissingObject(error: unknown): boolean {
  return (
    error instanceof S3ServiceException &&
    (error.name === "NoSuchKey" ||
      error.name === "NotFound" ||
      error.$metadata?.httpStatusCode === 404)
  );
}

function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof S3ServiceException &&
    (error.name === "AccessDenied" || error.$metadata?.httpStatusCode === 403)
  );
}

/**
 * The S3 client's keep-alive pool and timeouts (security review H1). The
 * SDK's default pool is 50 sockets with no timeout, so a few slow readers
 * could hold every socket and everyone else's reads would queue forever.
 * 512 sockets: one for each of the 256 server-wide downloads
 * (DOWNLOAD_LIMITS, security review N1) and the 8 uploads, the rest for
 * deletes, so no request waits for a socket; lib/asks.ts checks it is at
 * least twice the download pool. Three bounds (@smithy/node-http-handler):
 * - socketIdleMs: a socket that sends or receives nothing for 45 s fails, in
 *   both directions. Longer than UPLOAD_PACE.idleMs and DOWNLOAD_PACE.idleMs
 *   (30 s, checked every 5 s), so a stalled phone or agent is cut by its own
 *   pace check first and answered 408, not as a storage failure; a slow but
 *   moving transfer reads or writes every few seconds and never trips it.
 * - headersTimeoutMs: waiting for S3's response headers (a read or a delete)
 *   fails after 30 s. The SDK's requestTimeout only warns unless
 *   throwOnRequestTimeout is set.
 * - putTimeoutMs: a PUT's headers come only after its whole body, so it gets
 *   the slowest allowed upload instead (UPLOAD_PACE.deadlineMs, 15 minutes,
 *   plus a minute; checked in lib/asks.ts).
 * Read when a store is created; mutable for tests only.
 */
export const S3_HTTP = {
  maxSockets: 512,
  connectionTimeoutMs: 5_000,
  socketIdleMs: 45_000,
  headersTimeoutMs: 30_000,
  putTimeoutMs: 16 * 60_000,
};

/** The one S3Client method the driver uses; tests pass a fake. */
export interface S3Sender {
  send: S3Client["send"];
}

/** Private bucket reached with the hark-attachments key (explicit credentials, never the default chain). */
export function createS3BlobStore(options: S3BlobStoreOptions, sender?: S3Sender): BlobStore {
  const client: S3Sender =
    sender ??
    new S3Client({
      region: options.region,
      credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
      // One plain PUT carrying the client's own SHA-256; no aws-chunked trailer.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: {
        connectionTimeout: S3_HTTP.connectionTimeoutMs,
        socketTimeout: S3_HTTP.socketIdleMs,
        requestTimeout: S3_HTTP.headersTimeoutMs,
        throwOnRequestTimeout: true,
        httpAgent: new HttpAgent({ keepAlive: true, maxSockets: S3_HTTP.maxSockets }),
        httpsAgent: new HttpsAgent({ keepAlive: true, maxSockets: S3_HTTP.maxSockets }),
      },
      ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
    });
  const putTimeoutMs = S3_HTTP.putTimeoutMs;
  const remove = async (key: string) => {
    assertKey(key);
    await client.send(new DeleteObjectCommand({ Bucket: options.bucket, Key: key }));
  };
  return {
    async put(key, body, info) {
      assertKey(key);
      // The upload route's own VerifyingStream already checks; otherwise check here.
      let verified: Readable = body;
      if (!info.verified) {
        const checking = new VerifyingStream(info);
        body.once("error", (error) => checking.destroy(error));
        body.pipe(checking);
        verified = checking;
      }
      // The SDK pipes the body without propagating its errors, so a size or
      // checksum failure would leave the request waiting: abort it instead.
      const abort = new AbortController();
      let streamError: unknown = null;
      verified.once("error", (error) => {
        streamError = error;
        abort.abort();
      });
      try {
        // S3 also checks ContentLength and ChecksumSHA256 itself.
        await client.send(
          new PutObjectCommand({
            Bucket: options.bucket,
            Key: key,
            Body: verified,
            ContentLength: info.size,
            ContentType: "application/octet-stream",
            ChecksumSHA256: Buffer.from(info.sha256, "hex").toString("base64"),
          }),
          // S3 answers only after the whole body: as long as the slowest allowed upload.
          { abortSignal: abort.signal, requestTimeout: putTimeoutMs },
        );
      } catch (error) {
        throw streamError ?? error;
      }
      if (streamError) {
        await remove(key);
        throw streamError;
      }
    },
    async get(key, range) {
      assertKey(key);
      try {
        const output = await client.send(
          new GetObjectCommand({
            Bucket: options.bucket,
            Key: key,
            ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
          }),
        );
        const stream = output.Body as Readable | undefined;
        if (!stream) return null;
        const total = output.ContentRange?.match(/\/(\d+)$/)?.[1];
        const size = total ? Number(total) : (output.ContentLength ?? 0);
        // A plain Node stream, so callers can destroy it when the client goes away.
        const body = new PassThrough();
        stream.once("error", (error) => body.destroy(error));
        body.once("close", () => stream.destroy());
        stream.pipe(body);
        return { body, size };
      } catch (error) {
        if (isMissingObject(error)) return null;
        if (isAccessDenied(error)) throw new BlobAccessDeniedError(key);
        throw error;
      }
    },
    delete: remove,
  };
}

let configured: BlobStore | null | undefined;

/**
 * The configured store, or null when attachments are off: ATTACHMENTS_DRIVER
 * is off, or the configured driver cannot run (env.ts says why).
 */
export function blobStore(): BlobStore | null {
  if (configured !== undefined) return configured;
  const { ATTACHMENTS_BUCKET, ATTACHMENTS_ACCESS_KEY_ID, ATTACHMENTS_SECRET_ACCESS_KEY } = env;
  if (env.ATTACHMENTS_DRIVER === "disk") {
    try {
      mkdirSync(env.ATTACHMENTS_DIR, { recursive: true, mode: 0o700 });
      configured = createDiskBlobStore(env.ATTACHMENTS_DIR);
    } catch (error) {
      console.error(
        `[env] ATTACHMENTS_DIR ${env.ATTACHMENTS_DIR} can't be created. Ask attachments are OFF.`,
        error,
      );
      configured = null;
    }
  } else if (
    env.ATTACHMENTS_DRIVER === "s3" &&
    ATTACHMENTS_BUCKET &&
    ATTACHMENTS_ACCESS_KEY_ID &&
    ATTACHMENTS_SECRET_ACCESS_KEY
  ) {
    configured = createS3BlobStore({
      bucket: ATTACHMENTS_BUCKET,
      region: env.ATTACHMENTS_REGION,
      accessKeyId: ATTACHMENTS_ACCESS_KEY_ID,
      secretAccessKey: ATTACHMENTS_SECRET_ACCESS_KEY,
      ...(env.ATTACHMENTS_ENDPOINT ? { endpoint: env.ATTACHMENTS_ENDPOINT } : {}),
    });
  } else {
    configured = null;
  }
  return configured;
}

/** Tests swap the store (or turn uploads off) without touching the environment. */
export function setBlobStoreForTests(store: BlobStore | null | undefined): void {
  configured = store;
}
