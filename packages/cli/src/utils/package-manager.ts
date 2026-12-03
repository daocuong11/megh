import { spawn } from "child_process";
import fs from "fs";
import path from "path";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** A command line to run: the program and its arguments. */
export type CommandLine = { command: string; args: string[] };

const LOCKFILES: [string, PackageManager][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];

/**
 * The package manager a project uses: the `packageManager` field of its
 * package.json, else the lockfile in it or the nearest parent (workspaces keep
 * one lockfile at the top), else npm.
 */
export function detectPackageManager(root: string): PackageManager {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const name = typeof pkg.packageManager === "string" ? pkg.packageManager.split("@")[0] : "";
    if (["npm", "pnpm", "yarn", "bun"].includes(name)) return name as PackageManager;
  } catch {
    /* no or unreadable package.json: fall through to lockfiles */
  }
  let dir = path.resolve(root);
  for (;;) {
    for (const [file, pm] of LOCKFILES) {
      if (fs.existsSync(path.join(dir, file))) return pm;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return "npm";
    dir = parent;
  }
}

/** Add (or move to a new version) packages, as dependencies or devDependencies. */
export function addCommand(pm: PackageManager, specs: string[], dev = false): CommandLine {
  if (pm === "npm") return { command: "npm", args: ["install", ...(dev ? ["--save-dev"] : []), ...specs] };
  return { command: pm, args: ["add", ...(dev ? ["-D"] : []), ...specs] };
}

export function removeCommand(pm: PackageManager, names: string[]): CommandLine {
  return { command: pm, args: [pm === "npm" ? "uninstall" : "remove", ...names] };
}

/** Install a package globally. */
export function globalAddCommand(pm: PackageManager, spec: string): CommandLine {
  switch (pm) {
    case "npm":
      return { command: "npm", args: ["install", "-g", spec] };
    case "pnpm":
      return { command: "pnpm", args: ["add", "-g", spec] };
    case "yarn":
      return { command: "yarn", args: ["global", "add", spec] };
    case "bun":
      return { command: "bun", args: ["add", "-g", spec] };
  }
}

export function formatCommand(cmd: CommandLine): string {
  return [cmd.command, ...cmd.args].join(" ");
}

/** Runs a command line with inherited output and resolves to its exit code. */
export type Runner = (cmd: CommandLine, cwd: string) => Promise<number>;

/**
 * Run a command line with inherited stdio. Windows needs a shell to run
 * npm.cmd/pnpm.cmd/yarn.cmd; the arguments here are package names and flags,
 * which need no quoting.
 */
export const runCommand: Runner = (cmd, cwd) =>
  new Promise((resolve, reject) => {
    const child =
      process.platform === "win32"
        ? spawn(formatCommand(cmd), { cwd, stdio: "inherit", shell: true })
        : spawn(cmd.command, cmd.args, { cwd, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
