import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, scryptSync } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { runCli } from "../src/program";
import { readProjectHashing } from "../src/commands/hash";

let tmp: string;
let out: string[];
let errors: string[];
const write = (rel: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
  fs.writeFileSync(path.join(tmp, rel), content);
};

/** stdin as a pipe (not a terminal) carrying `text`. */
const pipe = (text: string) => Object.assign(Readable.from([Buffer.from(text)]), { isTTY: false });
const terminal = () => Object.assign(Readable.from([]), { isTTY: true });
const run = (args: string[], stdin: NodeJS.ReadableStream & { isTTY?: boolean } = terminal()) =>
  runCli(args, { cwd: tmp, stdin });

/** A stand-in @meghjs/core in the project, recording how make:hash uses Hash. */
const STUB_CORE = `
let config;
exports.calls = [];
exports.Hash = {
  configure(c) { config = c; exports.calls.push(["configure", c]); },
  driver(name) {
    return { make: async (value) => "stub:" + name + ":" + JSON.stringify(config[name]) + ":" + value };
  },
  check: async (value, hashed) => hashed === "stub:" + value,
};
`;

const verifyScrypt = (value: string, hashed: string) => {
  const [scheme, n, r, p, salt, key] = hashed.split("$");
  expect(scheme).toBe("scrypt");
  const N = Number(n);
  const derived = scryptSync(value, Buffer.from(salt, "base64"), 64, {
    N,
    r: Number(r),
    p: Number(p),
    maxmem: 256 * N * Number(r),
  });
  return derived.toString("base64") === key;
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "megh-hash-"));
  write("package.json", JSON.stringify({ name: "x" }));
  out = [];
  errors = [];
  vi.spyOn(console, "log").mockImplementation((s: string) => void out.push(s));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((s: string) => void errors.push(s));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("make:hash without @meghjs/core", () => {
  it("prints a scrypt hash in core's format", async () => {
    expect(await run(["make:hash", "s3cret"])).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^scrypt\$131072\$8\$1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/);
    expect(verifyScrypt("s3cret", out[0])).toBe(true);
  });

  it("verifies, printing match or no match with exit code 0 or 1", async () => {
    await run(["make:hash", "s3cret"]);
    const hashed = out[0];
    out = [];
    expect(await run(["make:hash", "s3cret", "--verify", hashed])).toBe(0);
    expect(await run(["make:hash", "s3creT", "--verify", hashed])).toBe(1);
    expect(await run(["make:hash", "s3cret", "--verify", "scrypt$nonsense"])).toBe(1);
    expect(out).toEqual(["match", "no match", "no match"]);
  });

  it("verifies the legacy scaffold:auth format", async () => {
    const salt = randomBytes(16);
    const legacy = `scrypt$${salt.toString("hex")}$${scryptSync("pw", salt, 64).toString("hex")}`;
    expect(await run(["make:hash", "pw", "--verify", legacy])).toBe(0);
    expect(await run(["make:hash", "px", "--verify", legacy])).toBe(1);
  });

  it("reads the value from stdin, given - or no value, without the trailing newline", async () => {
    expect(await run(["make:hash"], pipe("from stdin\n"))).toBe(0);
    expect(verifyScrypt("from stdin", out[0])).toBe(true);
    expect(await run(["make:hash", "-"], pipe("dash\r\n"))).toBe(0);
    expect(verifyScrypt("dash", out[1])).toBe(true);
    expect(await run(["make:hash", "--verify", out[1]], pipe("dash"))).toBe(0);
    expect(out[2]).toBe("match");
  });

  it("asks for a value when stdin is a terminal, and refuses an empty one", async () => {
    expect(await run(["make:hash"])).toBe(1);
    expect(errors.join("\n")).toContain("pipe it in so it stays out of your shell history");
    expect(await run(["make:hash"], pipe("\n"))).toBe(1);
    expect(errors.join("\n")).toContain("Nothing to hash");
  });

  it("needs core for bcrypt and argon2, and rejects bad flags", async () => {
    expect(await run(["make:hash", "pw", "--bcrypt"])).toBe(1);
    expect(errors.join("\n")).toContain("--bcrypt needs @meghjs/core");
    expect(await run(["make:hash", "pw", "--bcrypt", "--argon2"])).toBe(1);
    expect(errors.join("\n")).toContain("Pick one of --bcrypt, --argon2");
    expect(await run(["make:hash", "pw", "--rounds", "10"])).toBe(1);
    expect(errors.join("\n")).toContain("scrypt has no rounds");
    expect(await run(["make:hash", "pw", "--verify", "$2b$04$abc"])).toBe(1);
    expect(errors.join("\n")).toContain("Only scrypt hashes can be checked without @meghjs/core");
    expect(out).toEqual([]);
  });
});

describe("make:hash with the project's @meghjs/core", () => {
  beforeEach(() => {
    write("node_modules/@meghjs/core/package.json", JSON.stringify({ name: "@meghjs/core", main: "index.js" }));
    write("node_modules/@meghjs/core/index.js", STUB_CORE);
  });

  it("hashes through core's Hash with the flag's driver and --rounds", async () => {
    expect(await run(["make:hash", "pw", "--bcrypt", "--rounds", "10"])).toBe(0);
    expect(await run(["make:hash", "pw", "--argon2", "--rounds", "3"])).toBe(0);
    expect(await run(["make:hash", "pw"])).toBe(0);
    expect(out).toEqual(['stub:bcrypt:{"rounds":10}:pw', 'stub:argon2:{"timeCost":3}:pw', "stub:scrypt:{}:pw"]);
  });

  it("uses the driver and settings in src/config/hashing.config.ts", async () => {
    write(
      "src/config/hashing.config.ts",
      `@AppConfig\nexport class HashingSettings extends MeghConfig<HashingConfig> {\n` +
        `  config() {\n    return { driver: 'bcrypt', bcrypt: { rounds: 11 }, argon2: { memoryCost: 65536 } };\n  }\n}\n`,
    );
    expect(await run(["make:hash", "pw"])).toBe(0);
    expect(await run(["make:hash", "pw", "--argon2"])).toBe(0);
    expect(out).toEqual(['stub:bcrypt:{"rounds":11}:pw', 'stub:argon2:{"memoryCost":65536}:pw']);
  });

  it("verifies through core's Hash.check", async () => {
    expect(await run(["make:hash", "pw", "--verify", "stub:pw"])).toBe(0);
    expect(await run(["make:hash", "pw", "--verify", "stub:px"])).toBe(1);
    expect(out).toEqual(["match", "no match"]);
  });

  it("reports core's errors on one line", async () => {
    write(
      "node_modules/@meghjs/core/index.js",
      `exports.Hash = { configure() { throw new Error("[Megh] argon2 is not installed."); }, driver() {}, check() {} };`,
    );
    expect(await run(["make:hash", "pw", "--argon2"])).toBe(1);
    expect(errors.join("\n")).toContain("[Megh] argon2 is not installed.");
  });
});

describe("readProjectHashing", () => {
  it("reads a literal app.useHashing({ ... }) in src/app.ts", () => {
    write(
      "src/app.ts",
      "app.useQueue({ driver: 'redis' });\napp.useHashing({\n  driver: \"argon2\",\n  argon2: { memoryCost: 1024, timeCost: 1 },\n});\n",
    );
    expect(readProjectHashing(tmp)).toEqual({
      driver: "argon2",
      settings: { argon2: { memoryCost: 1024, timeCost: 1 } },
    });
  });

  it("leaves computed settings to the defaults", () => {
    write("src/app.ts", "app.useHashing({ driver: process.env.HASH_DRIVER as any });\n");
    expect(readProjectHashing(tmp)).toEqual({ settings: {} });
    write("src/app.ts", "app.useQueue({ driver: 'bcrypt' });\n");
    expect(readProjectHashing(tmp)).toEqual({ settings: {} });
  });
});
