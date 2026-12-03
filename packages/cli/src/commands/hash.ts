import { randomBytes, scrypt, timingSafeEqual } from "crypto";
import fs from "fs";
import path from "path";
import { CliError } from "../errors";
import { findProjectRoot } from "../utils/project";

export const HASH_DRIVERS = ["scrypt", "bcrypt", "argon2"] as const;
export type HashDriverName = (typeof HASH_DRIVERS)[number];

export interface MakeHashOptions {
  cwd: string;
  /** The value to hash; `-` or undefined reads stdin. */
  value?: string;
  scrypt?: boolean;
  bcrypt?: boolean;
  argon2?: boolean;
  /** bcrypt cost, or argon2 iterations. */
  rounds?: number;
  /** Check the value against this hash instead of hashing it. */
  verify?: string;
  /** Where the value comes from when it isn't given. Defaults to `process.stdin`. */
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
  /** Where the hash or `match` / `no match` goes. Defaults to `console.log`. */
  print?: (line: string) => void;
}

/** What `make:hash` needs from `Hash` in @meghjs/core. */
interface CoreHash {
  configure(config?: Record<string, unknown>): void;
  check(value: string, hashed: string): Promise<boolean>;
  driver(name: HashDriverName): { make(value: string, options?: Record<string, unknown>): Promise<string> };
}

type DriverSettings = Record<string, number>;
export interface ProjectHashing {
  driver?: HashDriverName;
  settings: Partial<Record<HashDriverName, DriverSettings>>;
}

/**
 * `megh make:hash`: print the hash of a value, or with `verify`, whether the
 * value matches a hash. Resolves to the exit code: 0, or 1 for no match.
 */
export async function makeHash(opts: MakeHashOptions): Promise<number> {
  const print = opts.print ?? ((line: string) => console.log(line));
  const flags = HASH_DRIVERS.filter((d) => opts[d]);
  if (flags.length > 1) {
    throw new CliError(`Pick one of ${flags.map((f) => `--${f}`).join(", ")}.`);
  }
  const value = await readValue(opts);
  const root = findProjectRoot(opts.cwd) ?? opts.cwd;
  const project = readProjectHashing(root);
  const core = loadCoreHash(root);

  if (opts.verify !== undefined) {
    const hashed = opts.verify.trim();
    const match = core ? await coreCall(() => core.check(value, hashed)) : await checkScrypt(value, hashed);
    print(match ? "match" : "no match");
    return match ? 0 : 1;
  }

  const driver = flags[0] ?? project.driver ?? "scrypt";
  const settings: DriverSettings = { ...project.settings[driver] };
  if (opts.rounds !== undefined) {
    if (driver === "scrypt") {
      throw new CliError("--rounds sets the bcrypt cost or the argon2 iterations; scrypt has no rounds.");
    }
    settings[driver === "bcrypt" ? "rounds" : "timeCost"] = opts.rounds;
  }

  if (core) {
    print(
      await coreCall(() => {
        core.configure({ driver, [driver]: settings });
        return core.driver(driver).make(value);
      }),
    );
    return 0;
  }
  if (driver !== "scrypt") {
    throw new CliError(
      `--${driver} needs @meghjs/core, which isn't installed here. Run make:hash in a Megh project, or use scrypt.`,
    );
  }
  print(await makeScrypt(value, settings));
  return 0;
}

async function readValue(opts: MakeHashOptions): Promise<string> {
  let value = opts.value;
  if (value === undefined || value === "-") {
    const stdin = opts.stdin ?? process.stdin;
    if (value === undefined && stdin.isTTY) {
      throw new CliError(
        "Give a value to hash, or pipe it in so it stays out of your shell history:\n" +
          "  megh make:hash < password.txt\n  printf %s \"$SECRET\" | megh make:hash -",
      );
    }
    value = (await readAll(stdin)).replace(/\r?\n$/, "");
  }
  if (value === "") throw new CliError("Nothing to hash: the value is empty.");
  return value;
}

function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}

/** Report core's errors (a bad setting, a missing package) as one-line CLI errors. */
async function coreCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw new CliError(err instanceof Error ? err.message : String(err));
  }
}

/** `Hash` from the project's @meghjs/core, so hashes match the app's. */
function loadCoreHash(root: string): CoreHash | undefined {
  let core: { Hash?: CoreHash };
  try {
    core = require(require.resolve("@meghjs/core", { paths: [root] }));
  } catch {
    return undefined;
  }
  const hash = core.Hash;
  return hash && typeof hash.driver === "function" && typeof hash.configure === "function" ? hash : undefined;
}

/**
 * The driver and settings in src/config/hashing.config.ts, or in
 * `app.useHashing({ ... })` in src/app.ts, when they're written as literals.
 * Anything computed (e.g. from the environment) is left to the defaults.
 */
export function readProjectHashing(root: string): ProjectHashing {
  const read = (rel: string) => {
    const file = path.join(root, ...rel.split("/"));
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
  };
  const configFile = read("src/config/hashing.config.ts");
  let source = configFile;
  if (source === undefined) {
    const app = read("src/app.ts") ?? "";
    const at = app.search(/\.useHashing\s*\(\s*\{/);
    source = at < 0 ? "" : balanced(app, app.indexOf("{", at));
  }
  const result: ProjectHashing = { settings: {} };
  const driver = /\bdriver\s*:\s*["'`](scrypt|bcrypt|argon2)["'`]/.exec(source)?.[1];
  if (driver) result.driver = driver as HashDriverName;
  for (const name of HASH_DRIVERS) {
    const block = new RegExp(`\\b${name}\\s*:\\s*\\{([^{}]*)\\}`).exec(source)?.[1];
    if (!block) continue;
    const settings: DriverSettings = {};
    for (const [, key, n] of block.matchAll(/\b(\w+)\s*:\s*(\d+)\b/g)) settings[key] = Number(n);
    result.settings[name] = settings;
  }
  return result;
}

/** The `{ ... }` starting at `start`, braces balanced. */
function balanced(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  return source.slice(start);
}

// ── scrypt without @meghjs/core ──────────────────────────────────────────────
// The same format and defaults as core's ScryptDriver, for running make:hash
// outside a project.

const SCRYPT = { cost: 131072, blockSize: 8, parallelization: 1, saltLength: 16, keyLength: 64 };

function derive(value: string, salt: Buffer, length: number, N: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(value, salt, length, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

async function makeScrypt(value: string, settings: DriverSettings): Promise<string> {
  const o = { ...SCRYPT, ...settings };
  if (!Number.isInteger(o.cost) || o.cost < 2 || (o.cost & (o.cost - 1)) !== 0) {
    throw new CliError(`scrypt cost must be a power of two greater than 1, not ${o.cost}.`);
  }
  const salt = randomBytes(Math.max(16, o.saltLength));
  const key = await derive(value, salt, o.keyLength, o.cost, o.blockSize, o.parallelization);
  return ["scrypt", o.cost, o.blockSize, o.parallelization, salt.toString("base64"), key.toString("base64")].join("$");
}

async function checkScrypt(value: string, hashed: string): Promise<boolean> {
  const parts = hashed.split("$");
  if (parts[0] !== "scrypt") {
    throw new CliError("Only scrypt hashes can be checked without @meghjs/core. Run make:hash in a Megh project.");
  }
  let N = 16384;
  let r = 8;
  let p = 1;
  let salt: Buffer;
  let expected: Buffer;
  if (parts.length === 3 && /^(?:[0-9a-f]{2})+$/i.test(parts[1]) && /^(?:[0-9a-f]{2}){64}$/i.test(parts[2])) {
    salt = Buffer.from(parts[1], "hex");
    expected = Buffer.from(parts[2], "hex");
  } else if (parts.length === 6 && parts.slice(1, 4).every((n) => /^[1-9]\d{0,8}$/.test(n))) {
    [N, r, p] = parts.slice(1, 4).map(Number);
    salt = Buffer.from(parts[4], "base64");
    expected = Buffer.from(parts[5], "base64");
    if (salt.toString("base64") !== parts[4] || expected.toString("base64") !== parts[5]) return false;
    if (128 * N * r > 1024 * 1024 * 1024 || p > 16 || salt.length < 8 || expected.length < 16) return false;
  } else {
    return false;
  }
  try {
    const actual = await derive(value, salt, expected.length, N, r, p);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
