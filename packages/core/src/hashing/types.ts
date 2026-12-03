/** The hashing algorithms Megh ships. */
export type HashDriverName = "scrypt" | "bcrypt" | "argon2";

/** The hashing algorithms, in the order `check()` tries their formats. */
export const HASH_DRIVERS: readonly HashDriverName[] = [
  "scrypt",
  "bcrypt",
  "argon2",
];

/**
 * scrypt settings (built into Node.js). Defaults follow OWASP: N = 2^17,
 * r = 8, p = 1, which takes about 128 MiB of memory per hash.
 */
export interface ScryptOptions {
  /** CPU/memory cost (N). A power of two greater than 1. Defaults to 131072. */
  cost?: number;
  /** Block size (r). Defaults to 8. */
  blockSize?: number;
  /** Parallelization (p). Defaults to 1. */
  parallelization?: number;
  /** Bytes of random salt. Defaults to 16. */
  saltLength?: number;
  /** Bytes of derived key. Defaults to 64. */
  keyLength?: number;
}

/** bcrypt settings, through `bcrypt` (native) or `bcryptjs`. */
export interface BcryptOptions {
  /** Cost factor, 4 to 31: each step doubles the work. Defaults to 12. */
  rounds?: number;
}

/**
 * argon2id settings, through the `argon2` package. Defaults follow OWASP:
 * 19 MiB of memory, 2 iterations, 1 lane.
 */
export interface Argon2Options {
  /** Memory in KiB. Defaults to 19456 (19 MiB). */
  memoryCost?: number;
  /** Iterations. Defaults to 2. */
  timeCost?: number;
  /** Lanes. Defaults to 1. */
  parallelism?: number;
}

/** Options for `make()` and `needsRehash()`; each driver reads its own. */
export type HashOptions = ScryptOptions | BcryptOptions | Argon2Options;

/** Options for `app.useHashing()` and `Hash.configure()`. */
export interface HashingConfig {
  /** The algorithm `make()` uses. Defaults to `scrypt`, which needs no install. */
  driver?: HashDriverName;
  scrypt?: ScryptOptions;
  bcrypt?: BcryptOptions;
  argon2?: Argon2Options;
}

/** One hashing algorithm. */
export interface HashDriver {
  readonly name: HashDriverName;
  /** Hash `value` with a fresh random salt. */
  make(value: string, options?: HashOptions): Promise<string>;
  /**
   * Whether `value` matches `hashed`. False for a hash this driver didn't
   * make or can't read; throws only when the driver's package is missing.
   */
  check(value: string, hashed: string): Promise<boolean>;
  /** True when `hashed` wasn't made by this driver with these settings. */
  needsRehash(hashed: string, options?: HashOptions): boolean;
  /** Whether `hashed` looks like one of this driver's hashes. */
  recognizes(hashed: string): boolean;
}
