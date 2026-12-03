import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { CliError } from "../errors";
import type { Codemod, ManualStep } from "../upgrade/codemod";
import { runCodemods, sourceFiles } from "../upgrade/codemod";
import type { DependencyChange } from "../upgrade/registry";
import { codemodsBetween, DEPENDENCY_CHANGES, dependencyChangesBetween, CODEMODS } from "../upgrade/registry";
import { trackWrite, withReview } from "../utils/changes";
import { c, icon, log } from "../utils/log";
import {
  addCommand,
  CommandLine,
  detectPackageManager,
  formatCommand,
  removeCommand,
  runCommand,
  Runner,
} from "../utils/package-manager";
import { installedVersion, readPackageJson, requireProjectRoot } from "../utils/project";
import { DistTagsFetcher, npmDistTags } from "../utils/registry";
import { baseVersion, compareVersions, isVersion, versionFromRange } from "../utils/semver";
import { cliVersion } from "../utils/stubs";

/** The packages Megh releases together, at one version. (`@meghjs/data` is no longer released.) */
export const MEGH_PACKAGES = ["@meghjs/core", "@meghjs/cli", "@meghjs/ai", "@meghjs/mcp"];

export type UpgradeOptions = {
  cwd: string;
  /** Target version; defaults to the `tag` dist-tag. */
  version?: string;
  /** npm dist-tag to upgrade to: `latest` (default) or `next`. */
  tag?: string;
  /** Run the codemods as if the project were on this version (to re-run them). */
  from?: string;
  dryRun?: boolean;
  /** Run even with uncommitted changes. */
  force?: boolean;
  /** Don't ask before starting. */
  yes?: boolean;
  confirm?: (message: string) => Promise<boolean>;
  /** Seams for tests. */
  distTags?: DistTagsFetcher;
  run?: Runner;
  gitStatus?: (root: string) => string | null;
  codemods?: Codemod[];
  dependencyChanges?: DependencyChange[];
};

/** `git status --porcelain` output, or null when the folder isn't in a git repository. */
export function gitStatus(root: string): string | null {
  const res = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8", windowsHide: true });
  return res.status === 0 ? res.stdout : null;
}

type Deps = Record<string, string>;

/** The Megh version a project is on: installed `@meghjs/core`, else the range in package.json. */
export function projectVersion(root: string, pkg: Record<string, any>): string | null {
  const all: Deps = { ...pkg.devDependencies, ...pkg.dependencies };
  for (const name of MEGH_PACKAGES) {
    if (!all[name]) continue;
    const version = installedVersion(name, root) ?? versionFromRange(all[name]);
    if (version) return version;
  }
  return null;
}

/** True when `text` imports or requires `name` (or a subpath of it). */
export function importsPackage(text: string, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(`(?:from\\s*|import\\s*\\(?\\s*|require\\s*\\(\\s*)["']${n}(?:/[^"']*)?["']`).test(text);
}

export type InstallPlan = { commands: CommandLine[]; removed: string[] };

/**
 * The package-manager commands that move the project to `target`: every Megh
 * package it depends on (dependencies and devDependencies separately), the
 * packages releases added, and the ones they dropped that `src/` doesn't import.
 */
export function installPlan(
  pkg: Record<string, any>,
  target: string,
  changes: DependencyChange[],
  srcTexts: string[],
  pm: ReturnType<typeof detectPackageManager>,
): InstallPlan {
  const deps: Deps = pkg.dependencies ?? {};
  const dev: Deps = pkg.devDependencies ?? {};
  // Local and workspace links (file:, link:, workspace:, git URLs) are left as they are.
  const fromRegistry = (range: string) => !/^[a-z+]+:|\//i.test(range);
  const bump = (list: Deps) =>
    MEGH_PACKAGES.filter(
      (name) => list[name] && fromRegistry(list[name]) && versionFromRange(list[name]) !== target,
    ).map((n) => `${n}@${target}`);
  const prod = bump(deps);
  const devSpecs = bump(dev);
  for (const change of changes) {
    for (const [name, range] of Object.entries(change.add ?? {})) {
      if (!deps[name] && !dev[name]) prod.push(`${name}@${range}`);
    }
  }
  const removed = [
    ...new Set(
      changes
        .flatMap((change) => change.remove ?? [])
        .filter((name) => (deps[name] || dev[name]) && !srcTexts.some((t) => importsPackage(t, name))),
    ),
  ];
  const commands: CommandLine[] = [];
  if (prod.length) commands.push(addCommand(pm, prod));
  if (devSpecs.length) commands.push(addCommand(pm, devSpecs, true));
  if (removed.length) commands.push(removeCommand(pm, removed));
  return { commands, removed };
}

async function resolveTarget(opts: UpgradeOptions): Promise<string> {
  if (opts.version) {
    if (opts.tag) throw new CliError("Pass a version or --tag, not both.");
    const v = opts.version.replace(/^v/, "");
    if (!isVersion(v)) throw new CliError(`"${opts.version}" is not a version (expected e.g. 0.8.0 or 0.8.0-next.2).`);
    return v;
  }
  const tag = opts.tag ?? "latest";
  let tags: Record<string, string>;
  try {
    tags = await (opts.distTags ?? npmDistTags())("@meghjs/cli");
  } catch (err) {
    throw new CliError(
      `Couldn't read the latest Megh version from npm (${(err as Error).message}). Pass the version instead: megh upgrade 0.8.0`,
    );
  }
  const version = tags[tag];
  if (!version || !isVersion(version)) {
    throw new CliError(`npm has no "${tag}" tag for @meghjs/cli. Tags: ${Object.keys(tags).join(", ") || "none"}.`);
  }
  return version;
}

function interactive() {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

async function promptConfirm(message: string): Promise<boolean> {
  const { default: inquirer } = await import("inquirer");
  const { ok } = await inquirer.prompt([{ type: "confirm", name: "ok", message, default: true }]);
  return ok;
}

/** Print the manual steps, each with where it is and the guide section. */
export function printManualSteps(steps: ManualStep[], root: string): void {
  if (!steps.length) return;
  console.log(`\n${c.bold(`Manual steps (${steps.length})`)}`);
  for (const step of steps) {
    const where = step.file
      ? `${path.relative(root, step.file).split(path.sep).join("/")}${step.line ? `:${step.line}` : ""}: `
      : "";
    console.log(`  ${icon.warn} ${where}${step.message}`);
    console.log(`    ${c.dim(step.guide)}`);
  }
}

/**
 * `megh upgrade`: move a project to a new Megh version. Checks the working
 * tree, runs the codemods for every release in between, then bumps the Megh
 * packages with the project's package manager, and lists what's left to do.
 * Resolves to the exit code.
 */
export async function upgrade(opts: UpgradeOptions): Promise<number> {
  const root = requireProjectRoot(opts.cwd);
  const pkg = readPackageJson(root);
  const all: Deps = { ...pkg.devDependencies, ...pkg.dependencies };
  if (!MEGH_PACKAGES.some((name) => all[name])) {
    throw new CliError(`No Megh packages (${MEGH_PACKAGES.join(", ")}) in ${path.join(root, "package.json")}.`);
  }
  if (opts.from && !isVersion(opts.from)) throw new CliError(`--from "${opts.from}" is not a version.`);
  const current = opts.from ?? projectVersion(root, pkg);
  if (!current) {
    throw new CliError("Couldn't tell which Megh version this project is on. Pass it with --from, e.g. --from 0.7.3.");
  }

  if (!opts.dryRun && !opts.force) {
    const status = (opts.gitStatus ?? gitStatus)(root);
    if (status === null) {
      throw new CliError(
        "This project isn't in a git repository, so the upgrade couldn't be reviewed as one diff. " +
          "Commit it to git first, or pass --force.",
      );
    }
    if (status.trim()) {
      throw new CliError(
        "You have uncommitted changes. Commit or stash them first, so the upgrade is one diff to review, or pass --force.",
      );
    }
  }

  const target = await resolveTarget(opts);
  if (compareVersions(target, current) < 0 && !opts.from) {
    throw new CliError(`This project is on ${current}, newer than ${target}. megh upgrade doesn't downgrade.`);
  }

  const codemods = codemodsBetween(current, target, opts.codemods ?? CODEMODS);
  const depChanges = dependencyChangesBetween(current, target, opts.dependencyChanges ?? DEPENDENCY_CHANGES);
  const pm = detectPackageManager(root);

  console.log(`${c.bold("Megh upgrade")} ${current} ${icon.arrow} ${c.bold(target)}${opts.dryRun ? c.dim(" (dry run)") : ""}`);
  const cli = cliVersion();
  if (isVersion(cli) && compareVersions(baseVersion(target), baseVersion(cli)) > 0) {
    log.warn(
      `This CLI is ${cli}, older than ${target}, so it may not know every codemod for ${target}. ` +
        `For the full set, run: npx @meghjs/cli@${target} upgrade ${target}`,
    );
  }
  if (codemods.length) {
    console.log(c.bold("\nCodemods"));
    for (const mod of codemods) console.log(`  ${c.dim(mod.version)}  ${mod.title}`);
  }

  if (!opts.dryRun && !opts.yes) {
    const ask = opts.confirm ?? (interactive() ? promptConfirm : undefined);
    if (ask && !(await ask(`Upgrade to ${target}?`))) {
      console.log(`${icon.error} Cancelled: nothing was changed.`);
      return 1;
    }
  }

  const result = await runCodemods(root, codemods);
  const changed = new Map(result.changes.map((ch) => [ch.file, ch.after]));
  const srcTexts = sourceFiles(root)
    .filter((f) => !path.relative(path.join(root, "src"), f).startsWith(".."))
    .map((f) => changed.get(f) ?? fs.readFileSync(f, "utf8"));
  const plan = installPlan(pkg, target, depChanges, srcTexts, pm);

  if (!result.changes.length && !plan.commands.length && !result.manual.length) {
    log.success(`Already up to date (${target}).`);
    return 0;
  }

  if (result.changes.length) {
    // Shows each file's diff; in a dry run, puts the files back afterwards.
    await withReview(
      () => {
        for (const change of result.changes) {
          trackWrite(change.file);
          fs.writeFileSync(change.file, change.after, "utf8");
        }
      },
      { projectRoot: root, dryRun: opts.dryRun, yes: true, quiet: false },
    );
  }
  if (!result.changes.length) console.log(c.dim("\nNo code changes."));
  else if (!opts.dryRun) {
    log.success(`Codemods changed ${result.changes.length} file${result.changes.length === 1 ? "" : "s"}.`);
  }

  if (plan.commands.length) {
    console.log(`\n${c.bold(opts.dryRun ? "Would run" : "Packages")} ${c.dim(`(${pm})`)}`);
    for (const cmd of plan.commands) console.log(`  ${formatCommand(cmd)}`);
  }
  if (!opts.dryRun) {
    for (const cmd of plan.commands) {
      const code = await (opts.run ?? runCommand)(cmd, root);
      if (code !== 0) {
        printManualSteps(result.manual, root);
        throw new CliError(
          `\`${formatCommand(cmd)}\` failed (exit code ${code}). The code changes are kept; ` +
            "fix the problem and run that command yourself.",
        );
      }
    }
  }

  printManualSteps(result.manual, root);
  console.log();
  if (opts.dryRun) {
    // withReview already said the files were put back.
    console.log(c.dim(`Dry run: nothing was ${result.changes.length ? "" : "written or "}installed.`));
  }
  else {
    log.success(`Upgraded to ${target}.`);
    console.log(`  Review the changes with ${c.cyan("git diff")}, then run your tests.`);
  }
  return 0;
}
