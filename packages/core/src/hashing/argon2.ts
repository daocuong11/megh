import { requireOptional } from "../common/utils/optional-peer";
import { HashingError } from "./errors";
import { assertString, withoutUndefined } from "./scrypt";
import type { Argon2Options, HashDriver } from "./types";

/** OWASP's argon2id settings: 19 MiB, 2 iterations, 1 lane. */
export const ARGON2_DEFAULTS: Required<Argon2Options> = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

const FORMAT =
  /^\$argon2(id|i|d)\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

/** The parts of the `argon2` package Megh uses. */
interface Argon2Module {
  argon2id: number;
  hash(
    value: string,
    options: Required<Argon2Options> & { type: number },
  ): Promise<string>;
  verify(hashed: string, value: string): Promise<boolean>;
}

let loaded: Argon2Module | undefined;

function loadArgon2(): Argon2Module {
  loaded ??= requireOptional<Argon2Module>("argon2");
  return loaded;
}

/** argon2id through the `argon2` package. Reads argon2i and argon2d hashes too. */
export class Argon2Driver implements HashDriver {
  readonly name = "argon2" as const;
  private readonly options: Required<Argon2Options>;

  constructor(options: Argon2Options = {}) {
    this.options = resolveArgon2Options(options);
  }

  async make(value: string, options?: Argon2Options): Promise<string> {
    assertString(value);
    const o = options
      ? resolveArgon2Options({ ...this.options, ...options })
      : this.options;
    const argon2 = loadArgon2();
    return argon2.hash(value, { ...o, type: argon2.argon2id });
  }

  async check(value: string, hashed: string): Promise<boolean> {
    if (typeof value !== "string" || !this.recognizes(hashed)) return false;
    const argon2 = loadArgon2();
    try {
      return (await argon2.verify(hashed, value)) === true;
    } catch {
      return false;
    }
  }

  needsRehash(hashed: string, options?: Argon2Options): boolean {
    const match = typeof hashed === "string" ? FORMAT.exec(hashed) : null;
    if (!match) return true;
    const o = options
      ? resolveArgon2Options({ ...this.options, ...options })
      : this.options;
    const [, type, version, m, t, p] = match;
    return (
      type !== "id" ||
      version !== "19" ||
      Number(m) !== o.memoryCost ||
      Number(t) !== o.timeCost ||
      Number(p) !== o.parallelism
    );
  }

  recognizes(hashed: string): boolean {
    return typeof hashed === "string" && FORMAT.test(hashed);
  }
}

export function resolveArgon2Options(
  options: Argon2Options = {},
): Required<Argon2Options> {
  const o = { ...ARGON2_DEFAULTS, ...withoutUndefined(options) };
  for (const key of ["memoryCost", "timeCost", "parallelism"] as const) {
    if (!Number.isInteger(o[key]) || o[key] < 1) {
      throw new HashingError(
        `argon2 ${key} must be a positive integer, not ${o[key]}.`,
      );
    }
  }
  if (o.memoryCost < 8 * o.parallelism) {
    throw new HashingError(
      "argon2 memoryCost must be at least 8 KiB per lane (8 × parallelism).",
    );
  }
  return o;
}

/** Forget the loaded package (for tests that hide it). */
export function resetArgon2Module(): void {
  loaded = undefined;
}
