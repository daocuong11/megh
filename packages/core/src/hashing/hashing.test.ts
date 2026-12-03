import { randomBytes, scryptSync } from "crypto";
import Module from "module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MeghApplication } from "../core/application";
import { AppConfig, MeghConfig } from "../config/config";
import { Container } from "../di";
import { resetArgon2Module } from "./argon2";
import { resetBcryptModule } from "./bcrypt";
import {
  Argon2Driver,
  BcryptDriver,
  Hash,
  hash,
  HashingError,
  ScryptDriver,
  type HashingConfig,
} from "./index";

/** Cheap settings, as tests should use. */
const CHEAP: HashingConfig = {
  scrypt: { cost: 1024 },
  bcrypt: { rounds: 4 },
  argon2: { memoryCost: 1024, timeCost: 1 },
};

/** The hash format `megh scaffold:auth` wrote before core had hashing. */
function legacyScrypt(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

/** Make `require()` fail for these packages, as if they weren't installed. */
function hidePackages(...names: string[]): () => void {
  const loader = Module as unknown as {
    _load: (request: string, ...rest: unknown[]) => unknown;
  };
  const original = loader._load;
  loader._load = function (request: string, ...rest: unknown[]) {
    if (names.includes(request)) {
      const err = new Error(`Cannot find module '${request}'`) as Error & {
        code: string;
      };
      err.code = "MODULE_NOT_FOUND";
      throw err;
    }
    return original.call(this, request, ...rest);
  };
  resetBcryptModule();
  resetArgon2Module();
  return () => {
    loader._load = original;
    resetBcryptModule();
    resetArgon2Module();
  };
}

beforeEach(() => Hash.configure(CHEAP));
afterEach(() => Hash.reset());

describe.each(["scrypt", "bcrypt", "argon2"] as const)("%s driver", (name) => {
  beforeEach(() => Hash.configure({ ...CHEAP, driver: name }));

  it("makes a salted hash that checks", async () => {
    const a = await Hash.make("correct horse");
    const b = await Hash.make("correct horse");
    expect(a).not.toBe(b);
    expect(a).not.toContain("correct horse");
    expect(Hash.driver().recognizes(a)).toBe(true);
    expect(await Hash.check("correct horse", a)).toBe(true);
    expect(await Hash.check("correct horsf", a)).toBe(false);
    expect(await Hash.check("", a)).toBe(false);
  });

  it("needs a rehash when the cost changes, not otherwise", async () => {
    const hashed = await Hash.make("secret");
    expect(Hash.needsRehash(hashed)).toBe(false);
    const higher =
      name === "scrypt"
        ? { cost: 2048 }
        : name === "bcrypt"
          ? { rounds: 5 }
          : { memoryCost: 2048 };
    expect(Hash.needsRehash(hashed, higher)).toBe(true);
    const made = await Hash.make("secret", higher);
    expect(Hash.needsRehash(made, higher)).toBe(false);
    expect(Hash.needsRehash(made)).toBe(true);
    expect(await Hash.check("secret", made)).toBe(true);
  });

  it("returns false for malformed hashes instead of throwing", async () => {
    const hashed = await Hash.make("secret");
    for (const bad of [
      "",
      "plain",
      hashed.slice(0, -1) + "$",
      hashed + "$x",
      `${hashed.split("$").slice(0, 3).join("$")}$`,
    ]) {
      expect(await Hash.check("secret", bad)).toBe(false);
      expect(Hash.needsRehash(bad)).toBe(true);
    }
    expect(await Hash.check("secret", hashed.slice(0, -3))).toBe(false);
    expect(await Hash.check("secret", hashed.slice(0, -1) + "!")).toBe(false);
    expect(await Hash.check("secret", null as unknown as string)).toBe(false);
    expect(await Hash.check(undefined as unknown as string, hashed)).toBe(
      false,
    );
  });
});

describe("Hash", () => {
  it("uses scrypt by default, with OWASP's settings", async () => {
    Hash.reset();
    expect(Hash.defaultDriver).toBe("scrypt");
    const hashed = await Hash.make("pw");
    expect(hashed).toMatch(
      /^scrypt\$131072\$8\$1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/,
    );
    expect(await Hash.check("pw", hashed)).toBe(true);
  });

  it("checks hashes from every driver, whatever the default", async () => {
    const hashes = await Promise.all(
      (["scrypt", "bcrypt", "argon2"] as const).map((d) =>
        Hash.driver(d).make("pw"),
      ),
    );
    for (const driver of ["scrypt", "bcrypt", "argon2"] as const) {
      Hash.configure({ ...CHEAP, driver });
      for (const hashed of hashes) {
        expect(await Hash.check("pw", hashed)).toBe(true);
        expect(await Hash.check("pW", hashed)).toBe(false);
        expect(Hash.needsRehash(hashed)).toBe(
          !Hash.driver().recognizes(hashed),
        );
      }
    }
  });

  it("checks the legacy scaffold:auth scrypt format and asks to rehash it", async () => {
    const legacy = legacyScrypt("hunter22");
    expect(await Hash.check("hunter22", legacy)).toBe(true);
    expect(await Hash.check("hunter23", legacy)).toBe(false);
    expect(Hash.needsRehash(legacy)).toBe(true);
    expect(await Hash.check("hunter22", legacy.slice(0, -2))).toBe(false);
    expect(await Hash.check("hunter22", legacy.replace(/\$(..)/, "$zz"))).toBe(
      false,
    );
  });

  it("writes scrypt hashes anyone can verify with crypto.scrypt", async () => {
    const hashed = await Hash.make("pw");
    const [, n, r, p, salt, key] = hashed.split("$");
    expect([n, r, p]).toEqual(["1024", "8", "1"]);
    const expected = scryptSync("pw", Buffer.from(salt, "base64"), 64, {
      N: 1024,
      r: 8,
      p: 1,
    });
    expect(expected.toString("base64")).toBe(key);
    expect(Buffer.from(salt, "base64")).toHaveLength(16);
  });

  it("refuses scrypt hashes that would use too much memory", async () => {
    const huge = "scrypt$1073741824$8$1$c2FsdHNhbHRzYWx0$" + "a".repeat(86);
    expect(await Hash.check("pw", huge)).toBe(false);
    const notPowerOfTwo = (await Hash.make("pw")).replace(
      "scrypt$1024$",
      "scrypt$1000$",
    );
    expect(await Hash.check("pw", notPowerOfTwo)).toBe(false);
  });

  it("rejects bcrypt input over 72 bytes instead of truncating it", async () => {
    const bcrypt = Hash.driver("bcrypt");
    const max = "a".repeat(72);
    const hashed = await bcrypt.make(max);
    expect(await Hash.check(max, hashed)).toBe(true);
    // Same first 72 bytes: real bcrypt would say yes.
    expect(await Hash.check(max + "b", hashed)).toBe(false);
    await expect(bcrypt.make(max + "b")).rejects.toThrow(
      /only reads the first 72 bytes.*73/,
    );
    // Counted in bytes, not characters.
    await expect(bcrypt.make("é".repeat(37))).rejects.toThrow(HashingError);
    await expect(bcrypt.make("a\0b")).rejects.toThrow(/NUL/);
  });

  it("makes argon2id hashes", async () => {
    const hashed = await Hash.driver("argon2").make("pw");
    expect(hashed).toMatch(/^\$argon2id\$v=19\$m=1024,t=1,p=1\$/);
    Hash.configure({ ...CHEAP, driver: "argon2" });
    expect(Hash.needsRehash(hashed.replace("argon2id", "argon2i"))).toBe(true);
  });

  it("validates settings", () => {
    expect(() => Hash.configure({ driver: "md5" as never })).toThrow(
      /Unknown hashing driver "md5"/,
    );
    expect(() => Hash.configure({ bcrypt: { rounds: 3 } })).toThrow(
      /rounds must be an integer from 4 to 31/,
    );
    expect(() => Hash.configure({ scrypt: { cost: 1000 } })).toThrow(
      /power of two/,
    );
    expect(() => Hash.configure({ scrypt: { saltLength: 8 } })).toThrow(
      /saltLength/,
    );
    expect(() => Hash.configure({ argon2: { timeCost: 0 } })).toThrow(
      /timeCost/,
    );
    expect(() => Hash.driver("sha1" as never)).toThrow(HashingError);
  });

  it("refuses to hash a non-string", async () => {
    await expect(Hash.make(undefined as unknown as string)).rejects.toThrow(
      /Only strings can be hashed/,
    );
  });

  it("works through an instance, the hash helper and the container", async () => {
    const injected = Container.get(Hash);
    const hashed = await injected.make("pw");
    expect(await hash.check("pw", hashed)).toBe(true);
    expect(hash.needsRehash(hashed)).toBe(false);
    expect(hash.driver().name).toBe("scrypt");
  });

  it("is configured by app.useHashing(), with options or a config class", async () => {
    MeghApplication.getInternalApp().useHashing({ ...CHEAP, driver: "bcrypt" });
    expect(Hash.defaultDriver).toBe("bcrypt");
    expect(await Hash.make("pw")).toMatch(/^\$2b\$04\$/);

    @AppConfig
    class HashingSettings extends MeghConfig<HashingConfig> {
      config(): HashingConfig {
        return { ...CHEAP, driver: "argon2" };
      }
    }
    MeghApplication.getInternalApp().useHashing(HashingSettings);
    expect(Hash.defaultDriver).toBe("argon2");

    MeghApplication.getInternalApp().useHashing();
    expect(Hash.defaultDriver).toBe("scrypt");
    // Creating the first app loads Fastify, which is slow on a busy machine.
  }, 30_000);

  describe("without the optional packages", () => {
    let restore: () => void;
    afterEach(() => restore());

    it("falls back from bcrypt to bcryptjs", async () => {
      restore = hidePackages("bcrypt");
      const hashed = await new BcryptDriver({ rounds: 4 }).make("pw");
      expect(await Hash.check("pw", hashed)).toBe(true);
    });

    it("says to install bcryptjs (or bcrypt)", async () => {
      restore = hidePackages("bcrypt", "bcryptjs");
      await expect(new BcryptDriver().make("pw")).rejects.toThrow(
        "[Megh] bcryptjs is not installed.\nRun: npm install bcryptjs\nOr install bcrypt",
      );
    });

    it("says to install argon2, even from check()", async () => {
      const hashed = await new Argon2Driver(CHEAP.argon2).make("pw");
      restore = hidePackages("argon2");
      await expect(Hash.check("pw", hashed)).rejects.toThrow(
        "[Megh] argon2 is not installed.\nRun: npm install argon2",
      );
    });

    it("needs nothing for scrypt", async () => {
      restore = hidePackages("bcrypt", "bcryptjs", "argon2");
      const driver = new ScryptDriver({ cost: 1024 });
      expect(await driver.check("pw", await driver.make("pw"))).toBe(true);
    });
  });
});
