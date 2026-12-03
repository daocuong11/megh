import { randomBytes, scrypt, timingSafeEqual } from "crypto";
import { HashingError } from "./errors";
import type { HashDriver, ScryptOptions } from "./types";

export const SCRYPT_DEFAULTS: Required<ScryptOptions> = {
  cost: 131072,
  blockSize: 8,
  parallelization: 1,
  saltLength: 16,
  keyLength: 64,
};

/** Node's own scrypt defaults, which the legacy `scaffold:auth` format used. */
const LEGACY = { cost: 16384, blockSize: 8, parallelization: 1 };

/** Hashes asking for more memory than this are treated as malformed. */
const MAX_MEMORY = 1024 * 1024 * 1024;

interface ParsedScrypt {
  cost: number;
  blockSize: number;
  parallelization: number;
  salt: Buffer;
  hash: Buffer;
  legacy: boolean;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HEX = /^(?:[0-9a-f]{2})+$/i;
const DIGITS = /^[1-9]\d{0,8}$/;

/**
 * scrypt, built into Node.js. Hashes look like
 * `scrypt$<N>$<r>$<p>$<salt>$<hash>` with base64 salt and hash. Also reads
 * `scrypt$<salt hex>$<hash hex>`, the format `megh scaffold:auth` used to
 * write (Node's defaults: N = 16384, r = 8, p = 1).
 */
export class ScryptDriver implements HashDriver {
  readonly name = "scrypt" as const;
  private readonly options: Required<ScryptOptions>;

  constructor(options: ScryptOptions = {}) {
    this.options = resolveScryptOptions(options);
  }

  async make(value: string, options?: ScryptOptions): Promise<string> {
    assertString(value);
    const o = options
      ? resolveScryptOptions({ ...this.options, ...options })
      : this.options;
    const salt = randomBytes(o.saltLength);
    const hash = await derive(value, salt, o.keyLength, o);
    return [
      "scrypt",
      o.cost,
      o.blockSize,
      o.parallelization,
      salt.toString("base64"),
      hash.toString("base64"),
    ].join("$");
  }

  async check(value: string, hashed: string): Promise<boolean> {
    if (typeof value !== "string") return false;
    const parsed = parseScrypt(hashed);
    if (!parsed) return false;
    let actual: Buffer;
    try {
      actual = await derive(value, parsed.salt, parsed.hash.length, parsed);
    } catch {
      return false;
    }
    return timingSafeEqual(actual, parsed.hash);
  }

  needsRehash(hashed: string, options?: ScryptOptions): boolean {
    const parsed = parseScrypt(hashed);
    if (!parsed || parsed.legacy) return true;
    const o = options
      ? resolveScryptOptions({ ...this.options, ...options })
      : this.options;
    return (
      parsed.cost !== o.cost ||
      parsed.blockSize !== o.blockSize ||
      parsed.parallelization !== o.parallelization ||
      parsed.salt.length !== o.saltLength ||
      parsed.hash.length !== o.keyLength
    );
  }

  recognizes(hashed: string): boolean {
    return typeof hashed === "string" && hashed.startsWith("scrypt$");
  }
}

function derive(
  value: string,
  salt: Buffer,
  length: number,
  o: Pick<ScryptOptions, "cost" | "blockSize" | "parallelization">,
): Promise<Buffer> {
  const N = o.cost!;
  const r = o.blockSize!;
  const p = o.parallelization!;
  return new Promise((resolve, reject) => {
    scrypt(
      value,
      salt,
      length,
      // Node refuses more than 32 MiB unless maxmem allows it.
      { N, r, p, maxmem: 256 * N * r + 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

/** The parts of a scrypt hash, or `undefined` when it is malformed. */
export function parseScrypt(hashed: unknown): ParsedScrypt | undefined {
  if (typeof hashed !== "string" || hashed.length > 4096) return undefined;
  const parts = hashed.split("$");
  if (parts[0] !== "scrypt") return undefined;
  if (parts.length === 3) {
    const [, saltHex, hashHex] = parts;
    if (!HEX.test(saltHex) || !HEX.test(hashHex)) return undefined;
    const salt = Buffer.from(saltHex, "hex");
    const hash = Buffer.from(hashHex, "hex");
    // scaffold:auth always wrote 64-byte keys.
    if (salt.length < 8 || hash.length !== 64) return undefined;
    return { ...LEGACY, salt, hash, legacy: true };
  }
  if (parts.length !== 6) return undefined;
  const [, n, r, p, saltB64, hashB64] = parts;
  if (!DIGITS.test(n) || !DIGITS.test(r) || !DIGITS.test(p)) return undefined;
  if (!BASE64.test(saltB64) || !BASE64.test(hashB64)) return undefined;
  const cost = Number(n);
  const blockSize = Number(r);
  const parallelization = Number(p);
  if (!isPowerOfTwo(cost) || 128 * cost * blockSize > MAX_MEMORY) {
    return undefined;
  }
  if (parallelization > 16) return undefined;
  const salt = Buffer.from(saltB64, "base64");
  const hash = Buffer.from(hashB64, "base64");
  // Only the exact encoding make() writes: no truncated or padded variants.
  if (
    salt.toString("base64") !== saltB64 ||
    hash.toString("base64") !== hashB64
  ) {
    return undefined;
  }
  if (salt.length < 8 || hash.length < 16) return undefined;
  return { cost, blockSize, parallelization, salt, hash, legacy: false };
}

/** Fill in the defaults and check the settings. */
export function resolveScryptOptions(
  options: ScryptOptions = {},
): Required<ScryptOptions> {
  const o = { ...SCRYPT_DEFAULTS, ...withoutUndefined(options) };
  if (!isPowerOfTwo(o.cost)) {
    throw new HashingError(
      `scrypt cost must be a power of two greater than 1, not ${o.cost}.`,
    );
  }
  for (const key of ["blockSize", "parallelization"] as const) {
    if (!Number.isInteger(o[key]) || o[key] < 1) {
      throw new HashingError(
        `scrypt ${key} must be a positive integer, not ${o[key]}.`,
      );
    }
  }
  if (128 * o.cost * o.blockSize > MAX_MEMORY) {
    throw new HashingError(
      "scrypt cost × blockSize asks for more than 1 GiB of memory per hash.",
    );
  }
  if (o.parallelization > 16) {
    throw new HashingError("scrypt parallelization must be 16 or less.");
  }
  if (!Number.isInteger(o.saltLength) || o.saltLength < 16) {
    throw new HashingError("scrypt saltLength must be at least 16 bytes.");
  }
  if (
    !Number.isInteger(o.keyLength) ||
    o.keyLength < 16 ||
    o.keyLength > 1024
  ) {
    throw new HashingError("scrypt keyLength must be 16 to 1024 bytes.");
  }
  return o;
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0;
}

export function assertString(value: unknown): asserts value is string {
  if (typeof value !== "string") {
    throw new HashingError(`Only strings can be hashed, not ${typeof value}.`);
  }
}

export function withoutUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}
