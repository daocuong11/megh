import { requireOptional } from "../common/utils/optional-peer";
import { HashingError } from "./errors";
import { assertString, withoutUndefined } from "./scrypt";
import type { BcryptOptions, HashDriver } from "./types";

export const BCRYPT_DEFAULTS: Required<BcryptOptions> = { rounds: 12 };

/** bcrypt reads at most this many bytes of the value. */
export const BCRYPT_MAX_BYTES = 72;

const FORMAT = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/;

/** What `bcrypt` and `bcryptjs` have in common. */
interface BcryptModule {
  hash(value: string, rounds: number): Promise<string>;
  compare(value: string, hashed: string): Promise<boolean>;
}

class NotInstalled extends Error {}

let loaded: BcryptModule | undefined;

/** `bcrypt` (native) when installed, else `bcryptjs`. */
function loadBcrypt(): BcryptModule {
  if (loaded) return loaded;
  try {
    loaded = requireOptional<BcryptModule>("bcrypt", {
      error: (message) => new NotInstalled(message),
    });
  } catch (err) {
    if (!(err instanceof NotInstalled)) throw err;
    const js = requireOptional<BcryptModule & { default?: BcryptModule }>(
      "bcryptjs",
      {
        hint: "Or install bcrypt, the native package. Megh uses bcrypt when both are installed.",
      },
    );
    loaded = typeof js.hash === "function" ? js : js.default!;
  }
  return loaded;
}

/**
 * bcrypt, through the `bcrypt` package (native) if installed, else
 * `bcryptjs`. bcrypt only reads the first 72 bytes of a value, so `make()`
 * refuses longer values instead of hashing a truncated one.
 */
export class BcryptDriver implements HashDriver {
  readonly name = "bcrypt" as const;
  private readonly options: Required<BcryptOptions>;

  constructor(options: BcryptOptions = {}) {
    this.options = resolveBcryptOptions(options);
  }

  async make(value: string, options?: BcryptOptions): Promise<string> {
    assertString(value);
    const { rounds } = options
      ? resolveBcryptOptions({ ...this.options, ...options })
      : this.options;
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes > BCRYPT_MAX_BYTES) {
      throw new HashingError(
        `bcrypt only reads the first ${BCRYPT_MAX_BYTES} bytes of a value, and this one has ${bytes}. ` +
          "Limit the length (e.g. a 64-character password maximum), or use argon2 or scrypt.",
      );
    }
    if (value.includes("\0")) {
      throw new HashingError(
        "bcrypt stops reading at a NUL character, so values containing one can't be hashed. Use argon2 or scrypt.",
      );
    }
    return loadBcrypt().hash(value, rounds);
  }

  async check(value: string, hashed: string): Promise<boolean> {
    if (typeof value !== "string" || !this.recognizes(hashed)) return false;
    // make() never hashes these, so they can't match one of its hashes.
    if (Buffer.byteLength(value, "utf8") > BCRYPT_MAX_BYTES) return false;
    if (value.includes("\0")) return false;
    const bcrypt = loadBcrypt();
    try {
      return (await bcrypt.compare(value, hashed)) === true;
    } catch {
      return false;
    }
  }

  needsRehash(hashed: string, options?: BcryptOptions): boolean {
    const match = typeof hashed === "string" ? FORMAT.exec(hashed) : null;
    if (!match) return true;
    const { rounds } = options
      ? resolveBcryptOptions({ ...this.options, ...options })
      : this.options;
    return Number(match[1]) !== rounds;
  }

  recognizes(hashed: string): boolean {
    return typeof hashed === "string" && FORMAT.test(hashed);
  }
}

export function resolveBcryptOptions(
  options: BcryptOptions = {},
): Required<BcryptOptions> {
  const o = { ...BCRYPT_DEFAULTS, ...withoutUndefined(options) };
  if (!Number.isInteger(o.rounds) || o.rounds < 4 || o.rounds > 31) {
    throw new HashingError(
      `bcrypt rounds must be an integer from 4 to 31, not ${o.rounds}.`,
    );
  }
  return o;
}

/** Forget the loaded package (for tests that hide it). */
export function resetBcryptModule(): void {
  loaded = undefined;
}
