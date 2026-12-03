import { Injectable } from "../di";
import { Argon2Driver } from "./argon2";
import { BcryptDriver } from "./bcrypt";
import { HashingError } from "./errors";
import { ScryptDriver } from "./scrypt";
import {
  HASH_DRIVERS,
  type HashDriver,
  type HashDriverName,
  type HashingConfig,
  type HashOptions,
} from "./types";

interface HashingState {
  driver: HashDriverName;
  drivers: Record<HashDriverName, HashDriver>;
}

function build(config: HashingConfig = {}): HashingState {
  const driver = config.driver ?? "scrypt";
  if (!HASH_DRIVERS.includes(driver)) {
    throw new HashingError(
      `Unknown hashing driver "${String(driver)}". Use ${HASH_DRIVERS.join(", ")}.`,
    );
  }
  // Building the drivers checks every driver's settings up front; packages
  // are only loaded when a driver hashes or checks.
  return {
    driver,
    drivers: {
      scrypt: new ScryptDriver(config.scrypt),
      bcrypt: new BcryptDriver(config.bcrypt),
      argon2: new Argon2Driver(config.argon2),
    },
  };
}

let state: HashingState | undefined;
const current = () => (state ??= build());

/**
 * Hashes passwords and other secrets one way. Inject it like any service, or
 * call the same methods statically (`Hash.make()`) or on the `hash` helper.
 * Every instance shares the settings from `app.useHashing()`; without them,
 * scrypt with OWASP's settings.
 *
 * `check()` reads the algorithm from the hash itself, so hashes made before
 * the driver or cost changed keep verifying. Use `needsRehash()` after a
 * successful check to upgrade them.
 *
 * @example
 * constructor(private readonly hash: Hash) {}
 *
 * user.password = await this.hash.make(input.password);
 * if (await this.hash.check(input.password, user.password)) {
 *   if (this.hash.needsRehash(user.password)) {
 *     user.password = await this.hash.make(input.password);
 *   }
 * }
 */
@Injectable()
export class Hash {
  /**
   * Set the driver and its settings. Called by `app.useHashing()`; call it
   * yourself outside a Megh app, or in tests to make hashing cheap.
   *
   * @throws HashingError when a driver name or setting is invalid.
   */
  static configure(config?: HashingConfig): void {
    state = build(config);
  }

  /** Back to scrypt with the default settings. */
  static reset(): void {
    state = undefined;
  }

  /** The name of the driver `make()` uses. */
  static get defaultDriver(): HashDriverName {
    return current().driver;
  }

  /** Hash `value` with the default driver and a fresh random salt. */
  static make(value: string, options?: HashOptions): Promise<string> {
    return Hash.driver().make(value, options);
  }

  /**
   * Whether `value` matches `hashed`, made by any of the drivers. False for a
   * wrong value and for a malformed or unknown hash. Throws only when the
   * hash's driver needs a package that isn't installed.
   */
  static async check(value: string, hashed: string): Promise<boolean> {
    if (typeof hashed !== "string" || hashed === "") return false;
    const { drivers } = current();
    const driver = HASH_DRIVERS.map((name) => drivers[name]).find((d) =>
      d.recognizes(hashed),
    );
    return driver ? driver.check(value, hashed) : false;
  }

  /**
   * True when `hashed` wasn't made by the default driver with the current
   * settings (or `options`), so it should be hashed again on the next sign-in.
   */
  static needsRehash(hashed: string, options?: HashOptions): boolean {
    const driver = Hash.driver();
    return !driver.recognizes(hashed) || driver.needsRehash(hashed, options);
  }

  /** A driver with its configured settings, e.g. `Hash.driver('bcrypt')`. */
  static driver(name?: HashDriverName): HashDriver {
    const { driver, drivers } = current();
    const key = name ?? driver;
    if (!HASH_DRIVERS.includes(key)) {
      throw new HashingError(
        `Unknown hashing driver "${String(key)}". Use ${HASH_DRIVERS.join(", ")}.`,
      );
    }
    return drivers[key];
  }

  /** @see Hash.make */
  make(value: string, options?: HashOptions): Promise<string> {
    return Hash.make(value, options);
  }

  /** @see Hash.check */
  check(value: string, hashed: string): Promise<boolean> {
    return Hash.check(value, hashed);
  }

  /** @see Hash.needsRehash */
  needsRehash(hashed: string, options?: HashOptions): boolean {
    return Hash.needsRehash(hashed, options);
  }

  /** @see Hash.driver */
  driver(name?: HashDriverName): HashDriver {
    return Hash.driver(name);
  }
}

/** The {@link Hash} methods, for code outside a class: `await hash.make(pw)`. */
export const hash = new Hash();
