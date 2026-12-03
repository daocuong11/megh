import { Readable } from "stream";
import mime from "mime";
import { StorageError } from "./errors";
import type { DiskContent } from "./types";

/**
 * Turn a user-supplied path into a clean object key: `\` becomes `/`, a
 * leading `/`, empty segments and `.` segments are dropped. `..` segments,
 * null bytes and an empty result are refused.
 *
 *   normalizeKey("/avatars//./me.png") // "avatars/me.png"
 *   normalizeKey("../etc/passwd")      // throws StorageError
 */
export function normalizeKey(path: string): string {
  const key = normalizePrefix(path);
  if (key === "") throw new StorageError("Invalid file path: it is empty");
  return key;
}

/** Like {@link normalizeKey}, but an empty path (the disk's root) is allowed. */
export function normalizePrefix(path: string | undefined): string {
  if (path === undefined) return "";
  if (typeof path !== "string" || path.includes("\0")) {
    throw new StorageError("Invalid file path");
  }
  const segments = path
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s !== "" && s !== ".");
  if (segments.some((s) => s === "..")) {
    throw new StorageError(`Invalid file path "${path}": ".." is not allowed`);
  }
  return segments.join("/");
}

/** Join a disk's root folder and a key. */
export function joinKey(root: string, key: string): string {
  return root ? `${root}/${key}` : key;
}

/** Strip a disk's root folder from a key. */
export function stripRoot(root: string, key: string): string {
  return root && key.startsWith(root + "/") ? key.slice(root.length + 1) : key;
}

/** The key prefix that lists everything under `dir` (`""` for the root). */
export function dirPrefix(root: string, dir: string | undefined): string {
  const d = normalizePrefix(dir);
  const full = root && d ? `${root}/${d}` : root || d;
  return full ? full + "/" : "";
}

/** Encode each segment of a key for a URL, keeping the `/`s. */
export function encodeKey(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

/** `base` + `/` + the encoded key. */
export function joinUrl(base: string, key: string): string {
  return base.replace(/\/+$/, "") + "/" + encodeKey(key);
}

/** The MIME type for a path's extension, or `application/octet-stream`. */
export function guessContentType(path: string): string {
  return mime.getType(path) ?? "application/octet-stream";
}

/** Whether `data` is a stream rather than bytes or a string. */
export function isStream(data: DiskContent): data is Readable {
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as Readable).pipe === "function"
  );
}

/** `data` as a Buffer, reading a stream to the end. */
export async function toBuffer(data: DiskContent): Promise<Buffer> {
  if (typeof data === "string") return Buffer.from(data);
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  return streamToBuffer(data);
}

/** Read a stream to the end. */
export async function streamToBuffer(
  stream: NodeJS.ReadableStream,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

/** `data` as a stream. */
export function toStream(data: DiskContent): Readable {
  if (isStream(data)) return data;
  return Readable.from([typeof data === "string" ? Buffer.from(data) : data]);
}

/** Check `expiresIn` for `temporaryUrl()` and return the expiry time. */
export function expiryFrom(expiresIn: number): Date {
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new StorageError(
      "temporaryUrl() needs expiresIn as a positive number of seconds",
    );
  }
  return new Date(Date.now() + expiresIn * 1000);
}
