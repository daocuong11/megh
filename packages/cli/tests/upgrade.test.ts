import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { runCli } from "../src/program";
import { CliError } from "../src/errors";
import { installPlan, importsPackage, projectVersion, upgrade } from "../src/commands/upgrade";
import { detectInstall, selfUpdate } from "../src/commands/self-update";
import { updateNotices } from "../src/commands/doctor";
import type { Codemod } from "../src/upgrade/codemod";
import { applyEdits, runCodemods } from "../src/upgrade/codemod";
import { codemodsBetween, CODEMODS, dependencyChangesBetween } from "../src/upgrade/registry";
import {
  addCommand,
  CommandLine,
  detectPackageManager,
  formatCommand,
  globalAddCommand,
  removeCommand,
} from "../src/utils/package-manager";
import { cachedDistTags, newerVersion } from "../src/utils/registry";
import { baseVersion, compareVersions, versionFromRange } from "../src/utils/semver";

let tmp: string;
let out: string[];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "megh-upgrade-"));
  out = [];
  const capture = (...args: unknown[]) => void out.push(args.join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const write = (rel: string, text: string) => {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (rel: string) => fs.readFileSync(path.join(tmp, rel), "utf8");
const lf = (s: string) => s.replace(/\r\n/g, "\n");
const output = () => out.join("\n");

/** A project on Megh `version`, with @meghjs/core installed. */
function project(version = "0.7.3", pkg: Record<string, unknown> = {}) {
  write(
    "package.json",
    JSON.stringify({
      name: "app",
      dependencies: { "@meghjs/core": `^${version}`, ioredis: "^5.0.0", bullmq: "^5.0.0", ...(pkg.dependencies as object) },
      devDependencies: { "@meghjs/cli": `^${version}`, ...(pkg.devDependencies as object) },
    }),
  );
  write("node_modules/@meghjs/core/package.json", JSON.stringify({ name: "@meghjs/core", version }));
}

// ── Fixtures ────────────────────────────────────────────────────────────────

const FIXTURES = path.join(__dirname, "fixtures", "upgrade");

describe("codemod fixtures", () => {
  const cases = fs.readdirSync(FIXTURES).flatMap((id) =>
    fs
      .readdirSync(path.join(FIXTURES, id))
      .filter((f) => f.endsWith(".input.ts"))
      .map((f) => ({ id, name: f.replace(/\.input\.ts$/, "") })),
  );

  it("has a codemod for every fixture folder", () => {
    for (const { id } of cases) expect(CODEMODS.map((m) => m.id)).toContain(id);
  });

  it.each(cases)("$id: $name", async ({ id, name }) => {
    const mod = CODEMODS.find((m) => m.id === id)!;
    const input = fs.readFileSync(path.join(FIXTURES, id, `${name}.input.ts`), "utf8");
    const outFile = path.join(FIXTURES, id, `${name}.output.ts`);
    const expected = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : input;
    project();
    write(`src/${name}.ts`, input);

    const first = await runCodemods(tmp, [mod]);
    const after = first.changes[0]?.after ?? input;
    expect(lf(after)).toBe(lf(expected));
    // Every TODO left in the file is a reported manual step.
    const todos = (after.match(/TODO\(megh-upgrade\)/g) ?? []).length;
    expect(first.manual.filter((s) => s.file).length).toBeGreaterThanOrEqual(todos);

    // Idempotent: a second run changes nothing and adds no second TODO.
    write(`src/${name}.ts`, after);
    const second = await runCodemods(tmp, [mod]);
    expect(second.changes).toEqual([]);
  });

  it("keeps CRLF line endings", async () => {
    const input = fs.readFileSync(path.join(FIXTURES, "controller-rename", "mixed.input.ts"), "utf8");
    project();
    write("src/shop.ts", lf(input).replace(/\n/g, "\r\n"));
    const { changes } = await runCodemods(tmp, CODEMODS.filter((m) => m.id === "controller-rename"));
    expect(changes[0].after).not.toMatch(/[^\r]\n/);
    expect(changes[0].after).toContain("@Controller\r\nexport class ShopController");
  });

  it("reports the line of each manual step in the upgraded file", async () => {
    project();
    write("src/queues.ts", fs.readFileSync(path.join(FIXTURES, "queue-transport", "not-exact.input.ts"), "utf8"));
    const { changes, manual } = await runCodemods(tmp, CODEMODS.filter((m) => m.id === "queue-transport"));
    const lines = lf(changes[0].after).split("\n");
    for (const step of manual) {
      expect(lines[step.line! - 2]).toContain("TODO(megh-upgrade)");
    }
  });

  it("applies edits from the end and refuses overlapping ones", () => {
    expect(applyEdits("abcdef", [{ start: 1, end: 2, text: "B" }, { start: 4, end: 4, text: "+" }])).toBe("aBcd+ef");
    expect(() => applyEdits("abcdef", [{ start: 1, end: 4, text: "" }, { start: 2, end: 3, text: "" }])).toThrow();
  });
});

describe("text and project codemods", () => {
  it("rewrites MEGH_QUEUE_DRIVER in .env files and reports what it can't", async () => {
    project();
    write(".env", "PORT=3000\nMEGH_QUEUE_DRIVER=bullmq # jobs\n");
    write(".env.test", 'MEGH_QUEUE_DRIVER="sync"\n');
    const { changes, manual } = await runCodemods(tmp, CODEMODS.filter((m) => m.id === "queue-env"));
    expect(changes).toHaveLength(1);
    expect(changes[0].after).toBe("PORT=3000\nMEGH_QUEUE_TRANSPORT=redis # jobs\n");
    expect(manual).toEqual([
      expect.objectContaining({ file: path.join(tmp, ".env.test"), line: 1, message: expect.stringContaining("sync") }),
    ]);
  });

  it("notes the memory default and replicated scheduler jobs", async () => {
    project();
    write(
      "src/jobs.ts",
      'import { Cron, MeghQueue, Queue } from "@meghjs/core";\n@Queue({ name: "a" })\nexport class A extends MeghQueue {}\n' +
        'export class T { @Cron("* * * * *") run() {} }\n',
    );
    const mods = CODEMODS.filter((m) => ["queue-default", "scheduler-replicas"].includes(m.id));
    const { manual } = await runCodemods(tmp, mods);
    expect(manual.map((s) => s.codemod)).toEqual(["queue-default", "scheduler-replicas"]);

    write(".env", "MEGH_QUEUE_TRANSPORT=redis\n");
    expect((await runCodemods(tmp, mods)).manual.map((s) => s.codemod)).toEqual(["scheduler-replicas"]);
  });
});

// ── Versions ────────────────────────────────────────────────────────────────

describe("versions", () => {
  it("compares versions and prereleases", () => {
    expect(compareVersions("0.8.0-next.2", "0.8.0")).toBeLessThan(0);
    expect(compareVersions("0.8.0-next.10", "0.8.0-next.9")).toBeGreaterThan(0);
    expect(compareVersions("0.7.3", "0.8.0-next.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(baseVersion("0.8.0-next.2")).toBe("0.8.0");
    expect(versionFromRange("^0.7.3")).toBe("0.7.3");
    expect(versionFromRange("~0.8.0-next.1")).toBe("0.8.0-next.1");
    expect(versionFromRange("workspace:*")).toBeNull();
  });

  const mod = (version: string, id: string): Codemod => ({ id, version, title: id, guide: "" });
  const registry = [mod("0.9.0", "c"), mod("0.7.0", "old"), mod("0.8.0", "a1"), mod("0.8.1", "b"), mod("0.8.0", "a2")];
  const ids = (current: string, target: string) => codemodsBetween(current, target, registry).map((m) => m.id);

  it("runs the codemods between the versions, oldest release first", () => {
    expect(ids("0.7.3", "0.9.0")).toEqual(["a1", "a2", "b", "c"]);
    expect(ids("0.7.3", "0.8.0")).toEqual(["a1", "a2"]);
    expect(ids("0.8.0", "0.8.1")).toEqual(["b"]);
    expect(ids("0.8.1", "0.8.1")).toEqual([]);
  });

  it("treats prereleases as part of their release", () => {
    expect(ids("0.7.3", "0.8.0-next.3")).toEqual(["a1", "a2"]);
    expect(ids("0.8.0-next.2", "0.8.0")).toEqual(["a1", "a2"]);
    expect(ids("0.8.0-next.2", "0.8.0-next.5")).toEqual(["a1", "a2"]);
    expect(ids("0.8.0", "0.9.0-next.1")).toEqual(["b", "c"]);
  });

  it("finds 0.8.0's dependency changes", () => {
    expect(dependencyChangesBetween("0.7.3", "0.8.0").map((c) => c.remove)).toEqual([["ioredis", "bullmq", "kafkajs"]]);
    expect(dependencyChangesBetween("0.8.0", "0.8.1")).toEqual([]);
  });

  it("reads the project's version from node_modules, else package.json", () => {
    project("0.7.2");
    expect(projectVersion(tmp, JSON.parse(read("package.json")))).toBe("0.7.2");
    fs.rmSync(path.join(tmp, "node_modules"), { recursive: true });
    expect(projectVersion(tmp, { dependencies: { "@meghjs/ai": "~0.7.1" } })).toBe("0.7.1");
  });

  it("suggests newer versions, and next only to prerelease users", () => {
    const tags = { latest: "0.8.0", next: "0.9.0-next.1" };
    expect(newerVersion("0.7.3", tags)).toBe("0.8.0");
    expect(newerVersion("0.8.0", tags)).toBeNull();
    expect(newerVersion("0.8.0-next.4", tags)).toBe("0.9.0-next.1");
  });
});

// ── Package managers ────────────────────────────────────────────────────────

describe("package managers", () => {
  it("detects the package manager from packageManager, then lockfiles", () => {
    project();
    expect(detectPackageManager(tmp)).toBe("npm");
    write("yarn.lock", "");
    expect(detectPackageManager(tmp)).toBe("yarn");
    write("pnpm-lock.yaml", "");
    expect(detectPackageManager(tmp)).toBe("pnpm");
    write("package.json", JSON.stringify({ packageManager: "bun@1.2.0" }));
    expect(detectPackageManager(tmp)).toBe("bun");
  });

  it("builds add, remove and global install commands", () => {
    const f = (cmd: CommandLine) => formatCommand(cmd);
    expect(f(addCommand("npm", ["@meghjs/core@0.8.0"]))).toBe("npm install @meghjs/core@0.8.0");
    expect(f(addCommand("npm", ["@meghjs/cli@0.8.0"], true))).toBe("npm install --save-dev @meghjs/cli@0.8.0");
    expect(f(addCommand("pnpm", ["a@1.0.0"], true))).toBe("pnpm add -D a@1.0.0");
    expect(f(addCommand("yarn", ["a@1.0.0"]))).toBe("yarn add a@1.0.0");
    expect(f(removeCommand("npm", ["ioredis"]))).toBe("npm uninstall ioredis");
    expect(f(removeCommand("pnpm", ["ioredis", "bullmq"]))).toBe("pnpm remove ioredis bullmq");
    expect(f(globalAddCommand("npm", "@meghjs/cli@0.8.0"))).toBe("npm install -g @meghjs/cli@0.8.0");
    expect(f(globalAddCommand("pnpm", "@meghjs/cli@0.8.0"))).toBe("pnpm add -g @meghjs/cli@0.8.0");
    expect(f(globalAddCommand("yarn", "@meghjs/cli@0.8.0"))).toBe("yarn global add @meghjs/cli@0.8.0");
    expect(f(globalAddCommand("bun", "@meghjs/cli@0.8.0"))).toBe("bun add -g @meghjs/cli@0.8.0");
  });

  it("plans the bump, skipping @meghjs/data, local links and packages src/ still imports", () => {
    const pkg = {
      dependencies: { "@meghjs/core": "^0.7.3", "@meghjs/ai": "^0.7.3", "@meghjs/data": "^0.7.2", "@meghjs/mcp": "file:../mcp", bullmq: "^5", kafkajs: "^2" },
      devDependencies: { "@meghjs/cli": "^0.7.3", ioredis: "^5" },
    };
    const plan = installPlan(pkg, "0.8.0", dependencyChangesBetween("0.7.3", "0.8.0"), ['import { Queue } from "bullmq/dist";'], "pnpm");
    expect(plan.commands.map(formatCommand)).toEqual([
      "pnpm add @meghjs/core@0.8.0 @meghjs/ai@0.8.0",
      "pnpm add -D @meghjs/cli@0.8.0",
      "pnpm remove ioredis kafkajs",
    ]);
  });

  it("recognises imports, requires and subpaths", () => {
    expect(importsPackage('import Redis from "ioredis";', "ioredis")).toBe(true);
    expect(importsPackage("const r = require('ioredis')", "ioredis")).toBe(true);
    expect(importsPackage('await import("bullmq/x")', "bullmq")).toBe(true);
    expect(importsPackage('import x from "ioredis-mock"', "ioredis")).toBe(false);
  });
});

// ── megh upgrade ────────────────────────────────────────────────────────────

const APP = `import Redis from "ioredis";
import { ApiController, Get, MeghApp, Queue, MeghQueue, Results } from "@meghjs/core";

@ApiController("/")
export class HomeController {
  @Get()
  index() {
    return Results.View("home");
  }
}

@Queue({ name: "email", driver: "bullmq" })
export class EmailQueue extends MeghQueue {}

export const bull = new EmailQueue().getQueue();

export function configure(app: MeghApp) {
  app.useRateLimit({ redis: new Redis(process.env.REDIS_URL!) });
}
`;

describe("megh upgrade", () => {
  const clean = () => "";
  const tags = async () => ({ latest: "0.8.0", next: "0.9.0-next.1" });

  function app() {
    project();
    write("src/app.ts", APP);
    write("src/jobs.ts", 'import { Queue } from "bullmq";\nexport const raw = Queue;\n');
  }

  it("refuses uncommitted changes unless --force", async () => {
    app();
    const run = vi.fn(async () => 0);
    const dirty = () => " M src/app.ts\n";
    await expect(upgrade({ cwd: tmp, yes: true, gitStatus: dirty, distTags: tags, run })).rejects.toThrow(
      /uncommitted changes/,
    );
    await expect(upgrade({ cwd: tmp, yes: true, gitStatus: () => null, distTags: tags, run })).rejects.toThrow(
      /git repository/,
    );
    expect(run).not.toHaveBeenCalled();
    expect(read("src/app.ts")).toBe(APP);
    expect(await upgrade({ cwd: tmp, yes: true, force: true, gitStatus: dirty, distTags: tags, run })).toBe(0);
  });

  it("--dry-run shows the changes and writes nothing", async () => {
    app();
    const run = vi.fn(async () => 0);
    const before = read("package.json");
    expect(await upgrade({ cwd: tmp, dryRun: true, gitStatus: () => " M x", distTags: tags, run })).toBe(0);
    expect(read("src/app.ts")).toBe(APP);
    expect(read("package.json")).toBe(before);
    expect(run).not.toHaveBeenCalled();
    const text = output();
    expect(text).toContain("0.7.3 → 0.8.0");
    expect(text).toContain('+ @Controller("/")');
    expect(text).toContain("npm install @meghjs/core@0.8.0");
    expect(text).toContain("npm uninstall ioredis");
    expect(text).not.toContain("uninstall ioredis bullmq");
    expect(text).toContain("Dry run");
  });

  it("runs the codemods, then the package manager, and lists manual steps", async () => {
    app();
    write("pnpm-lock.yaml", "");
    const commands: string[] = [];
    const run = vi.fn(async (cmd: CommandLine, cwd: string) => {
      expect(cwd).toBe(tmp);
      commands.push(formatCommand(cmd));
      return 0;
    });
    expect(await upgrade({ cwd: tmp, yes: true, gitStatus: clean, distTags: tags, run })).toBe(0);

    const upgraded = read("src/app.ts");
    expect(upgraded).toContain('import { Controller, Get, MeghApp, Queue, MeghQueue, Results } from "@meghjs/core";');
    expect(upgraded).toContain('@Controller("/")');
    expect(upgraded).toContain('@Queue({ name: "email", transport: "redis" })');
    expect(upgraded).toContain("app.useRateLimit({ redis: { url: process.env.REDIS_URL } });");
    expect(upgraded).not.toContain("ioredis");
    expect(commands).toEqual([
      "pnpm add @meghjs/core@0.8.0",
      "pnpm add -D @meghjs/cli@0.8.0",
      "pnpm remove ioredis",
    ]);
    expect(output()).toContain("Manual steps");
    expect(output()).toContain("src/app.ts:15: getQueue() is gone");
    expect(output()).toContain("upgrading-next#getqueue-and-getworker-are-gone");

    // Running it again from the same version changes no code.
    out.length = 0;
    await upgrade({ cwd: tmp, yes: true, gitStatus: clean, distTags: tags, run, from: "0.7.3", version: "0.8.0" });
    expect(read("src/app.ts")).toBe(upgraded);
    expect(output()).toContain("No code changes.");
  });

  it("uses --tag next and explicit versions", async () => {
    app();
    const run = vi.fn(async () => 0);
    await upgrade({ cwd: tmp, dryRun: true, tag: "next", distTags: tags, run });
    expect(output()).toContain("0.7.3 → 0.9.0-next.1");
    out.length = 0;
    await upgrade({ cwd: tmp, dryRun: true, version: "0.8.0-next.2", distTags: tags, run });
    expect(output()).toContain("npm install @meghjs/core@0.8.0-next.2");
    await expect(upgrade({ cwd: tmp, dryRun: true, version: "0.8.0", tag: "next", run })).rejects.toThrow(/not both/);
    await expect(upgrade({ cwd: tmp, dryRun: true, version: "eight", run })).rejects.toThrow(CliError);
    await expect(upgrade({ cwd: tmp, dryRun: true, version: "0.6.0", run })).rejects.toThrow(/downgrade/);
  });

  it("asks before starting, and stops when the answer is no", async () => {
    app();
    const run = vi.fn(async () => 0);
    const confirm = vi.fn(async () => false);
    expect(await upgrade({ cwd: tmp, gitStatus: clean, distTags: tags, run, confirm })).toBe(1);
    expect(confirm).toHaveBeenCalledWith("Upgrade to 0.8.0?");
    expect(read("src/app.ts")).toBe(APP);
    expect(run).not.toHaveBeenCalled();
  });

  it("stops with the command when the install fails, keeping the code changes", async () => {
    app();
    const run = vi.fn(async () => 1);
    await expect(upgrade({ cwd: tmp, yes: true, gitStatus: clean, distTags: tags, run })).rejects.toThrow(
      /npm install @meghjs\/core@0.8.0` failed/,
    );
    expect(read("src/app.ts")).toContain("@Controller");
  });

  it("says when the project is up to date", async () => {
    project("0.8.0", { dependencies: { ioredis: undefined, bullmq: undefined } });
    const run = vi.fn(async () => 0);
    expect(await upgrade({ cwd: tmp, yes: true, gitStatus: clean, distTags: tags, run })).toBe(0);
    expect(output()).toContain("Already up to date (0.8.0)");
    expect(run).not.toHaveBeenCalled();
  });

  it("is a megh command with its options", async () => {
    let help = "";
    await runCli(["upgrade", "--help"], { writeOut: (s) => (help += s) });
    for (const flag of ["--dry-run", "--force", "--tag", "--yes", "--from"]) expect(help).toContain(flag);
    help = "";
    await runCli(["self-update", "--help"], { writeOut: (s) => (help += s) });
    expect(help).toContain("--tag");
  });
});

// ── megh self-update ────────────────────────────────────────────────────────

describe("megh self-update", () => {
  const noRoot = () => null;

  it("detects how the CLI was installed", () => {
    const cases: [string, ReturnType<typeof detectInstall>][] = [
      ["/home/me/.npm/_npx/1a2b/node_modules/@meghjs/cli", { kind: "npx" }],
      ["C:\\Users\\me\\AppData\\Local\\npm-cache\\_npx\\1a2b\\node_modules\\@meghjs\\cli", { kind: "npx" }],
      ["/usr/local/lib/node_modules/@meghjs/cli", { kind: "global", pm: "npm" }],
      ["C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@meghjs\\cli", { kind: "global", pm: "npm" }],
      ["/home/me/.local/share/pnpm/global/5/node_modules/@meghjs/cli", { kind: "global", pm: "pnpm" }],
      [
        "C:\\Users\\me\\AppData\\Local\\pnpm\\global\\5\\.pnpm\\@meghjs+cli@0.7.3\\node_modules\\@meghjs\\cli",
        { kind: "global", pm: "pnpm" },
      ],
      ["/home/me/.config/yarn/global/node_modules/@meghjs/cli", { kind: "global", pm: "yarn" }],
      ["C:\\Users\\me\\AppData\\Local\\Yarn\\Data\\global\\node_modules\\@meghjs\\cli", { kind: "global", pm: "yarn" }],
      ["/home/me/.bun/install/global/node_modules/@meghjs/cli", { kind: "global", pm: "bun" }],
      ["/work/app/node_modules/@meghjs/cli", { kind: "local" }],
      ["/src/megh/packages/cli", { kind: "unknown" }],
    ];
    for (const [dir, expected] of cases) expect(detectInstall(dir, noRoot), dir).toEqual(expected);
    // Under a custom npm prefix, `npm root -g` decides.
    expect(detectInstall("/opt/tools/node_modules/@meghjs/cli", () => "/opt/tools/node_modules")).toEqual({
      kind: "global",
      pm: "npm",
    });
  });

  const tags = async () => ({ latest: "0.8.0", next: "0.9.0-next.1" });

  it("updates with the package manager that installed it", async () => {
    const run = vi.fn(async (_cmd: CommandLine, _cwd: string) => 0);
    const cliDir = "/home/me/.local/share/pnpm/global/5/node_modules/@meghjs/cli";
    expect(await selfUpdate({ cliDir, current: "0.7.3", distTags: tags, run, npmRoot: noRoot })).toBe(0);
    expect(run.mock.calls.map(([cmd]) => formatCommand(cmd))).toEqual(["pnpm add -g @meghjs/cli@0.8.0"]);
    expect(output()).toContain("0.7.3 → 0.8.0");

    run.mockClear();
    await selfUpdate({ cliDir, current: "0.8.0", tag: "next", distTags: tags, run, npmRoot: noRoot });
    expect(run.mock.calls.map(([cmd]) => formatCommand(cmd))).toEqual([
      "pnpm add -g @meghjs/cli@0.9.0-next.1",
    ]);
  });

  it("does nothing when up to date, run through npx, or installed in a project", async () => {
    const run = vi.fn(async () => 0);
    const npmDir = "/usr/local/lib/node_modules/@meghjs/cli";
    expect(await selfUpdate({ cliDir: npmDir, current: "0.8.0", distTags: tags, run, npmRoot: noRoot })).toBe(0);
    expect(output()).toContain("up to date");
    await selfUpdate({ cliDir: "/x/_npx/1/node_modules/@meghjs/cli", current: "0.7.3", distTags: tags, run });
    expect(output()).toContain("npx");
    await selfUpdate({ cliDir: "/app/node_modules/@meghjs/cli", current: "0.7.3", distTags: tags, run, npmRoot: noRoot });
    expect(output()).toContain("megh upgrade");
    expect(run).not.toHaveBeenCalled();
    expect(await selfUpdate({ cliDir: "/src/cli", current: "0.7.3", distTags: tags, run, npmRoot: noRoot })).toBe(1);
  });
});

// ── megh doctor ─────────────────────────────────────────────────────────────

describe("doctor update notice", () => {
  beforeEach(() => vi.stubEnv("MEGH_NO_UPDATE_CHECK", ""));

  it("caches the dist-tags for a day and fails quietly", async () => {
    const cacheFile = path.join(tmp, "cache", "update-check.json");
    const fetch = vi.fn(async () => ({ latest: "0.8.0" }));
    expect(await cachedDistTags({ fetch, cacheFile, now: 1000 })).toEqual({ latest: "0.8.0" });
    expect(await cachedDistTags({ fetch, cacheFile, now: 2000 })).toEqual({ latest: "0.8.0" });
    expect(fetch).toHaveBeenCalledTimes(1);
    await cachedDistTags({ fetch, cacheFile, now: 1000 + 25 * 60 * 60 * 1000 });
    expect(fetch).toHaveBeenCalledTimes(2);

    const offline = vi.fn(async () => {
      throw new Error("ENOTFOUND");
    });
    expect(await cachedDistTags({ fetch: offline, cacheFile: path.join(tmp, "other.json") })).toBeNull();
    vi.stubEnv("MEGH_NO_UPDATE_CHECK", "1");
    expect(await cachedDistTags({ fetch, cacheFile: path.join(tmp, "third.json") })).toBeNull();
  });

  it("suggests megh upgrade when the project is behind", async () => {
    project("0.7.3");
    const notices = await updateNotices(tmp, {
      fetch: async () => ({ latest: "99.0.0" }),
      cacheFile: path.join(tmp, "c.json"),
    });
    expect(notices[0]).toBe("Megh 99.0.0 is out (this project has 0.7.3). Run: megh upgrade");
    expect(notices[1]).toMatch(/Run: megh self-update$/);
    expect(
      await updateNotices(tmp, { fetch: async () => Promise.reject(new Error("offline")), cacheFile: path.join(tmp, "d.json") }),
    ).toEqual([]);
  });
});
