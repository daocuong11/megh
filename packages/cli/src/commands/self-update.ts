import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { CliError } from "../errors";
import { c, icon, log } from "../utils/log";
import { formatCommand, globalAddCommand, PackageManager, runCommand, Runner } from "../utils/package-manager";
import { DistTagsFetcher, npmDistTags } from "../utils/registry";
import { compareVersions, isVersion } from "../utils/semver";
import { cliVersion, packageRoot } from "../utils/stubs";

/** How the running `megh` was installed. */
export type Install =
  | { kind: "global"; pm: PackageManager }
  | { kind: "npx" }
  /** A project's own node_modules: `megh upgrade` moves it. */
  | { kind: "local" }
  | { kind: "unknown" };

/**
 * An absolute, lower-case path with forward slashes. Backslashes are turned
 * into slashes on every platform, so a Windows path reads the same everywhere.
 */
function slashes(dir: string): string {
  return path.resolve(dir).replace(/\\/g, "/").toLowerCase();
}

/**
 * Tell how the CLI at `cliDir` was installed, from where it lives. `npmRoot`
 * (the output of `npm root -g`) is only asked for when the path alone doesn't
 * say.
 */
export function detectInstall(cliDir: string, npmRoot: () => string | null = npmGlobalRoot): Install {
  const p = slashes(cliDir);
  if (p.includes("/_npx/")) return { kind: "npx" };
  if (p.includes("/pnpm/global/") || p.includes("/.pnpm-global/")) return { kind: "global", pm: "pnpm" };
  if (p.includes("/yarn/global/") || p.includes("/yarn/data/global/") || p.includes("/.yarn-global/")) {
    return { kind: "global", pm: "yarn" };
  }
  if (p.includes("/.bun/install/global/")) return { kind: "global", pm: "bun" };
  if (/\/lib\/node_modules\/@meghjs\/cli$/.test(p) || /\/npm\/node_modules\/@meghjs\/cli$/.test(p)) {
    return { kind: "global", pm: "npm" };
  }
  const root = npmRoot();
  if (root) {
    const r = slashes(root);
    if (p.startsWith(`${r}/`)) return { kind: "global", pm: "npm" };
  }
  return p.includes("/node_modules/") ? { kind: "local" } : { kind: "unknown" };
}

/** `npm root -g`, or null when npm can't be run. */
export function npmGlobalRoot(): string | null {
  const win = process.platform === "win32";
  const res = spawnSync(win ? "npm root -g" : "npm", win ? [] : ["root", "-g"], {
    encoding: "utf8",
    shell: win,
    windowsHide: true,
    timeout: 10_000,
  });
  return res.status === 0 && res.stdout.trim() ? res.stdout.trim() : null;
}

export type SelfUpdateOptions = {
  /** npm dist-tag: `latest` (default) or `next`. */
  tag?: string;
  /** Seams for tests. */
  distTags?: DistTagsFetcher;
  run?: Runner;
  cliDir?: string;
  current?: string;
  npmRoot?: () => string | null;
};

/**
 * `megh self-update`: update the globally installed CLI with the package
 * manager that installed it. Resolves to the exit code.
 */
export async function selfUpdate(opts: SelfUpdateOptions = {}): Promise<number> {
  const tag = opts.tag ?? "latest";
  const cliDir = opts.cliDir ?? fs.realpathSync(packageRoot);
  const current = opts.current ?? cliVersion();
  const install = detectInstall(cliDir, opts.npmRoot);

  if (install.kind === "npx") {
    console.log(
      `This megh runs through npx, which fetches the version you ask for each time: ` +
        `${c.cyan(`npx @meghjs/cli@${tag} <command>`)}. Nothing to update.`,
    );
    return 0;
  }
  if (install.kind === "local") {
    console.log(
      `This megh is a project's own copy (${cliDir}). Update the project with ${c.cyan("megh upgrade")} instead.`,
    );
    return 0;
  }

  let tags: Record<string, string>;
  try {
    tags = await (opts.distTags ?? npmDistTags())("@meghjs/cli");
  } catch (err) {
    throw new CliError(`Couldn't read the latest version from npm: ${(err as Error).message}`);
  }
  const target = tags[tag];
  if (!target || !isVersion(target)) throw new CliError(`npm has no "${tag}" tag for @meghjs/cli.`);

  if (install.kind === "unknown") {
    log.warn(`Couldn't tell how @meghjs/cli was installed (${cliDir}).`);
    console.log(`  Update it with your package manager, e.g. ${c.cyan(`npm install -g @meghjs/cli@${target}`)}`);
    return 1;
  }
  if (isVersion(current)) {
    const cmp = compareVersions(target, current);
    if (cmp === 0) {
      log.success(`@meghjs/cli is up to date (${current}).`);
      return 0;
    }
    if (cmp < 0) {
      console.log(
        `@meghjs/cli ${current} is newer than ${tag} (${target}).` +
          (tag === "latest" ? ` For prereleases, use ${c.cyan("megh self-update --tag next")}.` : ""),
      );
      return 0;
    }
  }

  const cmd = globalAddCommand(install.pm, `@meghjs/cli@${target}`);
  console.log(`${c.dim("$")} ${formatCommand(cmd)}`);
  const code = await (opts.run ?? runCommand)(cmd, process.cwd());
  if (code !== 0) throw new CliError(`\`${formatCommand(cmd)}\` failed (exit code ${code}).`);
  log.success(`@meghjs/cli ${current} ${icon.arrow} ${target}`);
  return 0;
}
