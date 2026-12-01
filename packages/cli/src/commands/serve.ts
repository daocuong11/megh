import { ChildProcess, spawn } from "child_process";
import fs from "fs";
import path from "path";
import { SwcCompiler, isTestFile, isTsSource } from "../compiler";
import { CliError } from "../errors";
import { entryCandidates, projectLayout, resolveEntry } from "../utils/entry";
import { c, tagged } from "../utils/log";
import { findTsc, findVite, findViteConfig, killTree, treeSpawnOptions } from "../utils/process";
import { copyAssets, isAsset, readPackageJson, requireProjectRoot } from "../utils/project";

export type ServeOptions = {
  cwd?: string;
  /** Entry file (relative to the project root), overriding package.json. */
  entry?: string;
  /** Run `tsc --noEmit --watch` alongside the server. Default true. */
  typeCheck?: boolean;
  /** Milliseconds to wait for more file events before rebuilding. Default 200. */
  debounce?: number;
  /**
   * Run `vite build --watch` alongside the server when the project has a
   * vite.config (an Inertia frontend). Default true.
   */
  vite?: boolean;
  /**
   * Run Vite's dev server (hot module replacement) when the vite.config uses
   * the megh() plugin. `false` runs `vite build --watch` instead. Default true.
   */
  hmr?: boolean;
};

const logServe = tagged("SERVE", c.cyan);
const logApp = tagged("MEGH", c.green);
const logWatch = tagged("WATCH", c.yellow);
const logErr = (category: string) => tagged(category, c.red);

/**
 * Development server: transpiles `src/` with SWC into the output dir, copies
 * assets, runs the entry file, and restarts it on changes to sources, assets
 * or `.env*` files. Type errors are reported by a parallel `tsc --watch` and
 * never block a reload; syntax errors do, and stop the running app so stale
 * JS never keeps serving.
 */
export async function serve(opts: ServeOptions = {}): Promise<void> {
  const root = requireProjectRoot(opts.cwd ?? process.cwd());
  const layout = projectLayout(root);
  const pkg = readPackageJson(root);
  if (!fs.existsSync(layout.srcDir)) throw new CliError(`Source directory ${layout.srcDir} does not exist.`);

  const compiler = new SwcCompiler(layout.srcDir, layout.outDir, layout.compilerOptions);
  const candidates = entryCandidates(layout, pkg, opts.entry);
  const debounceMs = opts.debounce ?? 200;
  const failures = new Map<string, string>();

  let app: ChildProcess | null = null;
  let stopping = false;
  let typeChecker: ChildProcess | null = null;
  let viteBuilder: ChildProcess | null = null;
  const watchers: Array<{ close(): Promise<void> }> = [];

  console.log(c.bold(c.cyan("Megh development server")));
  logServe(`Project: ${root}`);

  // ── Initial build ───────────────────────────────────────────────────────
  const started = Date.now();
  for (const [file, error] of compiler.compileAll()) failures.set(file, error);
  copyAssets(layout.srcDir, layout.outDir);
  logServe(`Compiled in ${Date.now() - started}ms`);

  // ── App process ─────────────────────────────────────────────────────────
  async function stopApp() {
    if (!app) return;
    const child = app;
    app = null;
    stopping = true;
    await killTree(child);
    stopping = false;
  }

  function startApp() {
    const entry = resolveEntry(candidates, opts.entry);
    if (!entry) {
      logErr("MEGH")(
        `No entry file found. Tried:\n  ${candidates.map((p) => path.relative(root, p)).join("\n  ")}\n` +
          `Set "megh": { "entry": "dist/serve.js" } or "main" in package.json, or pass --entry.`,
      );
      return;
    }
    logApp(`Starting ${path.relative(root, entry)}`);
    const child = spawn(process.execPath, ["--enable-source-maps", entry], {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? "development" },
      ...treeSpawnOptions,
    });
    app = child;
    child.on("exit", (code, signal) => {
      if (app === child) app = null;
      if (stopping) return;
      if (code) logErr("MEGH")(`Process exited with code ${code}. Waiting for changes...`);
      else if (signal) logApp(`Process terminated by ${signal}. Waiting for changes...`);
    });
    child.on("error", (err) => logErr("MEGH")(`Failed to start: ${err.message}`));
  }

  function reportFailures() {
    for (const [file, error] of failures) {
      logErr("COMPILE")(`${path.relative(root, file)}\n${error}`);
    }
    logErr("COMPILE")(
      `${failures.size} file(s) failed to compile. The app is stopped until they are fixed.`,
    );
  }

  // Serialize restarts so overlapping events never race.
  let chain = Promise.resolve();
  const enqueue = (task: () => Promise<void> | void) => {
    chain = chain.then(task).catch((err) => logErr("SERVE")(String(err?.stack ?? err)));
    return chain;
  };

  async function reload() {
    await stopApp();
    if (failures.size) return reportFailures();
    startApp();
  }

  // ── Change handling (debounced) ─────────────────────────────────────────
  const pending = new Map<string, string>();
  let timer: NodeJS.Timeout | null = null;

  function onEvent(event: string, file: string) {
    pending.set(file, event);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const batch = new Map(pending);
      pending.clear();
      enqueue(() => applyBatch(batch));
    }, debounceMs);
  }

  const outPath = (file: string) => path.join(layout.outDir, path.relative(layout.srcDir, file));
  const inSrc = (file: string) => {
    const rel = path.relative(layout.srcDir, file);
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  };

  /**
   * Mirror one file event into the output dir. Returns true when the app
   * should restart; test files, `.d.ts` and dotfiles are ignored.
   */
  function applyChange(event: string, file: string): boolean {
    if (path.dirname(file) === root && path.basename(file).startsWith(".env")) return true;
    if (!inSrc(file)) return false;

    if (event === "unlinkDir") {
      fs.rmSync(outPath(file), { recursive: true, force: true });
      for (const f of failures.keys()) if (f.startsWith(file + path.sep)) failures.delete(f);
      return true;
    }
    if (event === "addDir") return false;

    if (isTsSource(file)) {
      if (isTestFile(file)) return false;
      if (event === "unlink") {
        fs.rmSync(compiler.outFileFor(file), { force: true });
        failures.delete(file);
        return true;
      }
      const result = compiler.compileFile(file);
      if (result.ok) failures.delete(file);
      else failures.set(file, result.error);
      return true;
    }

    if (!isAsset(file)) return false;
    if (event === "unlink") {
      fs.rmSync(outPath(file), { force: true });
    } else {
      fs.mkdirSync(path.dirname(outPath(file)), { recursive: true });
      fs.copyFileSync(file, outPath(file));
    }
    return true;
  }

  async function applyBatch(batch: Map<string, string>) {
    let relevant = false;
    for (const [file, event] of batch) {
      if (applyChange(event, file)) {
        relevant = true;
        logWatch(`${event} ${path.relative(root, file)}`);
      }
    }
    if (relevant) await reload();
  }

  // ── Watchers ────────────────────────────────────────────────────────────
  const chokidar = require("chokidar") as typeof import("chokidar");
  const srcWatcher = chokidar.watch(layout.srcDir, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 50 },
  });
  const envWatcher = chokidar.watch(root, {
    ignoreInitial: true,
    depth: 0,
    ignored: (p: string) => p !== root && !path.basename(p).startsWith(".env"),
  });
  for (const w of [srcWatcher, envWatcher]) {
    w.on("all", (event, file) => onEvent(event, file));
    w.on("error", (err) => logErr("WATCH")(String((err as Error)?.message ?? err)));
    watchers.push(w);
  }

  // ── Type checking ───────────────────────────────────────────────────────
  if (opts.typeCheck !== false) {
    const tsc = findTsc(root);
    if (!tsc || !layout.tsconfig) {
      logServe(c.yellow("Type checking disabled: TypeScript or tsconfig.json not found in the project."));
    } else {
      typeChecker = spawn(
        process.execPath,
        [tsc, "--noEmit", "--watch", "--preserveWatchOutput", "--pretty", "-p", layout.tsconfig],
        { cwd: root, stdio: ["ignore", "pipe", "pipe"], ...treeSpawnOptions },
      );
      const forward = (data: Buffer) => {
        for (const line of data.toString().split(/\r?\n/)) {
          // Skip tsc's per-cycle "Starting compilation" / "File change detected" chatter.
          if (!line.trim() || /Starting (incremental )?compilation|File change detected/.test(line)) continue;
          console.log(`${c.dim("[TSC]")} ${/Found 0 errors/.test(line) ? c.green(line) : line}`);
        }
      };
      typeChecker.stdout?.on("data", forward);
      typeChecker.stderr?.on("data", forward);
    }
  }

  // ── Frontend ────────────────────────────────────────────────────────────
  // With the megh() plugin, Vite's dev server runs alongside the app: the
  // plugin writes public/build/hot and @vite loads modules from the dev
  // server, with hot module replacement. Without it (or with --no-hmr), Vite
  // rebuilds public/build on change and the app reads the new manifest.
  const viteConfig = opts.vite === false ? null : findViteConfig(root);
  if (viteConfig) {
    const vite = findVite(root);
    const configName = path.basename(viteConfig);
    const hasPlugin = fs.readFileSync(viteConfig, "utf8").includes("@meghjs/core/vite");
    const hmr = opts.hmr !== false && hasPlugin;
    if (!vite) {
      logServe(c.yellow(`${configName} found but Vite is not installed. Install dependencies to build the frontend.`));
    } else {
      // A hot file left by a dev server that didn't shut down cleanly would
      // point @vite at a server that isn't there.
      fs.rmSync(path.join(root, "public", "build", "hot"), { force: true });
      if (hmr) {
        logServe(`Starting the Vite dev server (${configName}) with hot module replacement`);
      } else {
        logServe(`Building the frontend with Vite (${configName}), watching for changes`);
        if (!hasPlugin && opts.hmr !== false) {
          logServe(c.dim("Add megh() from '@meghjs/core/vite' to the Vite plugins for hot module replacement."));
        }
      }
      viteBuilder = spawn(process.execPath, hmr ? [vite, "--clearScreen", "false"] : [vite, "build", "--watch"], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        ...treeSpawnOptions,
      });
      const forward = (data: Buffer) => {
        for (const raw of data.toString().split(/\r?\n/)) {
          // Strip colors; Vite's per-file progress lines are noise here.
          const line = raw.replace(/\u001b\[[0-9;]*m/g, "");
          if (!line.trim() || /^(transforming|rendering chunks|computing gzip size)/.test(line.trim())) continue;
          if (/^\s*(public\/build\/|dist\/)/.test(line)) continue;
          const tag = /error/i.test(line) ? c.red("[VITE]") : c.dim("[VITE]");
          console.log(`${tag} ${line.trim()}`);
        }
      };
      viteBuilder.stdout?.on("data", forward);
      viteBuilder.stderr?.on("data", forward);
      viteBuilder.on("exit", (code) => {
        if (!shuttingDown && code) logErr("VITE")(`Vite exited with code ${code}.`);
      });
    }
  }

  // ── Shutdown ────────────────────────────────────────────────────────────
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logServe(`Received ${signal}, shutting down...`);
    if (timer) clearTimeout(timer);
    await Promise.allSettled(watchers.map((w) => w.close()));
    await Promise.allSettled([stopApp(), killTree(typeChecker, 1000), killTree(viteBuilder, 1000)]);
    // A killed dev server can't remove its hot file; do it here.
    if (viteBuilder) fs.rmSync(path.join(root, "public", "build", "hot"), { force: true });
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  if (process.platform === "win32") process.on("SIGBREAK", () => void shutdown("SIGBREAK"));

  if (failures.size) reportFailures();
  else startApp();
  logWatch("Watching for changes. Press Ctrl+C to stop.");

  // Keep the promise pending for the lifetime of the server.
  await new Promise<void>(() => {});
}
