import { randomBytes } from "crypto";
import fs from "fs";
import path from "path";
import { CliError } from "../errors";
import { c, log } from "../utils/log";
import { titleCase } from "../utils/names";
import { requireProjectRoot, writeFileSafe } from "../utils/project";
import { renderStub } from "../utils/stubs";
import { trackWrite } from "../utils/changes";
import { FRAMEWORKS, detectFramework, parseFramework, type InertiaFramework } from "./inertia";

/** What `megh add` can add to a project. */
export const ADD_FEATURES = ["views", "vite", "inertia"] as const;
export type AddFeature = (typeof ADD_FEATURES)[number];

export type AddOptions = {
  cwd?: string;
  /** Replace generated files even when they were changed. */
  force?: boolean;
  /**
   * Report each file as one plain line (as `megh new` lists its files)
   * instead of created/updated messages and next steps.
   */
  quiet?: boolean;
};

export type AddInertiaOptions = AddOptions & {
  /** vue (default), react or svelte. */
  framework?: string;
};

/** Third-party versions `megh add` writes to package.json. */
const VITE_DEPENDENCIES = { "@fastify/static": "^10.1.2" };
const VITE_DEV_DEPENDENCIES = { vite: "^8.0.0" };

const PLAIN_ENTRY = "frontend/app.ts";

// ─── Project edits ───────────────────────────────────────────────────────────

/** One `megh add` run: the project, and how to report what it changed. */
class Project {
  readonly root: string;
  readonly changed: string[] = [];
  private dependencyChange = false;

  constructor(
    cwd: string,
    private readonly opts: AddOptions,
  ) {
    this.root = requireProjectRoot(cwd);
  }

  get quiet() {
    return !!this.opts.quiet;
  }

  rel(file: string) {
    return path.relative(this.root, file).split(path.sep).join("/");
  }

  abs(rel: string) {
    return path.join(this.root, ...rel.split("/"));
  }

  exists(rel: string) {
    return fs.existsSync(this.abs(rel));
  }

  read(rel: string) {
    return fs.readFileSync(this.abs(rel), "utf8").replace(/\r\n/g, "\n");
  }

  private report(rel: string, action: "created" | "updated" | "removed") {
    this.changed.push(rel);
    if (this.quiet) log.step(rel, "");
    else log.success(`${action[0].toUpperCase()}${action.slice(1)}: ${rel}`);
  }

  /** Write a new file; an existing one is kept (and reported) unless `force`. */
  create(rel: string, content: string, opts: { force?: boolean } = {}) {
    if (this.exists(rel) && !(opts.force ?? this.opts.force)) {
      if (!this.quiet) log.info(`  Kept ${rel} (it exists)`);
      return false;
    }
    const existed = this.exists(rel);
    writeFileSafe(this.abs(rel), content, true);
    this.report(rel, existed ? "updated" : "created");
    return true;
  }

  /** Rewrite an existing file. */
  update(rel: string, content: string) {
    if (this.exists(rel) && this.read(rel) === content) return;
    writeFileSafe(this.abs(rel), content, true);
    this.report(rel, "updated");
  }

  remove(rel: string) {
    trackWrite(this.abs(rel));
    fs.rmSync(this.abs(rel), { force: true });
    this.report(rel, "removed");
  }

  /**
   * Replace a file Megh generated, when it still holds what Megh wrote
   * (`pristine`) or with `force`. Returns false when the user's version is
   * kept.
   */
  replaceGenerated(rel: string, pristine: string[], content: string) {
    if (!this.exists(rel)) return this.create(rel, content);
    const current = this.read(rel);
    if (current === content) return true;
    if (pristine.includes(current) || this.opts.force) {
      this.update(rel, content);
      return true;
    }
    return false;
  }

  // ── src/app.ts ─────────────────────────────────────────────────────────

  /**
   * Add setup to src/app.ts, unless `has` already matches. Imports go after
   * the last import; setup goes before `app.useControllers(`, the first
   * `app.map…` route or `export default app`.
   */
  addToApp(setup: { has: RegExp; imports?: string[]; code: string; describe: string }) {
    const rel = "src/app.ts";
    if (!this.exists(rel)) {
      log.warn(`  src/app.ts not found. Add this to your app setup:\n${setup.code}`);
      return;
    }
    let source = this.read(rel);
    if (setup.has.test(source)) return;

    for (const line of setup.imports ?? []) {
      if (source.includes(line)) continue;
      const imports = [...source.matchAll(/^import [^\n]*;\n/gm)];
      const at = imports.length ? imports[imports.length - 1].index! + imports[imports.length - 1][0].length : 0;
      source = source.slice(0, at) + line + "\n" + source.slice(at);
    }

    const anchor = /^(app\.useControllers\(|app\.map[A-Z]\w*\(|export default app)/m.exec(source);
    if (!anchor) {
      log.warn(`  Could not place ${setup.describe} in src/app.ts. Add it yourself:\n${setup.code}`);
      return;
    }
    source = source.slice(0, anchor.index) + setup.code.trimEnd() + "\n\n" + source.slice(anchor.index);
    this.update(rel, source);
  }

  // ── package.json and dotfiles ──────────────────────────────────────────

  addPackages(
    deps: Record<string, string>,
    devDeps: Record<string, string>,
    scripts: (current: Record<string, string>) => Record<string, string> = () => ({}),
  ) {
    const rel = "package.json";
    const pkg = JSON.parse(this.read(rel));
    const add = (field: string, entries: Record<string, string>) => {
      const all = { ...pkg.dependencies, ...pkg.devDependencies };
      const missing = Object.entries(entries).filter(([name]) => !(name in all));
      if (!missing.length) return;
      this.dependencyChange = true;
      pkg[field] = Object.fromEntries(
        Object.entries({ ...pkg[field], ...Object.fromEntries(missing) }).sort(([a], [b]) => a.localeCompare(b)),
      );
    };
    add("dependencies", deps);
    add("devDependencies", devDeps);
    pkg.scripts = { ...pkg.scripts, ...scripts(pkg.scripts ?? {}) };
    this.update(rel, JSON.stringify(pkg, null, 2) + "\n");
  }

  /** Append `line` to a dotfile unless a line already matches `has`. */
  appendLine(rel: string, has: RegExp, lines: string) {
    const current = this.exists(rel) ? this.read(rel) : "";
    if (has.test(current)) return;
    const base = current && !current.endsWith("\n") ? current + "\n" : current;
    this.update(rel, base + (base ? "\n" : "") + lines);
  }

  /** Next steps after a standalone `megh add`. */
  finish(steps: string[]) {
    if (this.quiet) return;
    const all = this.dependencyChange ? ["npm install", ...steps] : steps;
    if (!all.length) return;
    console.log(`\n  ${c.dim("Next:")}`);
    for (const s of all) console.log(c.cyan(`    ${s}`));
    console.log();
  }
}

function appTitleOf(project: Project) {
  const name = JSON.parse(project.read("package.json")).name ?? path.basename(project.root);
  return titleCase(String(name).replace(/^@[^/]+\//, "")) || "App";
}

/** Put `@vite('frontend/app.ts')` in the app layout's <head>, if both exist. */
function linkLayoutToVite(project: Project) {
  const layout = "views/layouts/app.megh.html";
  if (!project.exists(layout) || !project.exists(PLAIN_ENTRY)) return;
  const source = project.read(layout);
  if (/@vite\b/.test(source) || !source.includes("</head>")) return;
  project.update(layout, source.replace("</head>", `  @vite('${PLAIN_ENTRY}')\n</head>`));
}

// ─── views ───────────────────────────────────────────────────────────────────

function views(project: Project) {
  project.create("views/layouts/app.megh.html", renderStub("project/layout.view.stub", { AppTitle: appTitleOf(project) }));
  project.addToApp({
    has: /\.useViews\(/,
    describe: "useViews()",
    code:
      "// Renders views/**/*.megh.html for Results.View('pages.home', data).\napp.useViews();\n" +
      "// Lets HTML forms send PUT, PATCH and DELETE with @method('PUT').\napp.useMethodOverride();",
  });
  linkLayoutToVite(project);
}

/** `megh add views`: server-rendered .megh.html views. */
export function addViews(opts: AddOptions = {}): string[] {
  const project = new Project(opts.cwd ?? process.cwd(), opts);
  views(project);
  project.finish(["npx megh make:view pages.home", "return Results.View('pages.home', data) from a route"]);
  return project.changed;
}

// ─── vite ────────────────────────────────────────────────────────────────────

const viteConfig = (pluginImport = "", plugins = "", inputs = [PLAIN_ENTRY]) =>
  renderStub("frontend/vite.config.stub", {
    PluginImport: pluginImport ? pluginImport + "\n" : "",
    Plugins: plugins ? `\n    ${plugins},` : "",
    Inputs: inputs.map((i) => `'${i}'`).join(", "),
  });

const frontendTsconfig = (extraTypes = "") => renderStub("frontend/tsconfig.stub", { ExtraTypes: extraTypes });

function vite(project: Project, opts: { plainEntry: boolean }) {
  const existing = ["vite.config.mts", "vite.config.ts", "vite.config.js", "vite.config.mjs"].find((f) => project.exists(f));
  if (!existing) {
    // Inertia rewrites this right away with its plugin and entry.
    project.create("vite.config.mts", viteConfig());
  } else if (!project.read(existing).includes("@meghjs/core/vite")) {
    log.warn(
      `  ${existing} doesn't use the megh() plugin from '@meghjs/core/vite'. Add it for the build settings ` +
        "@vite expects and for hot module replacement under `megh serve`.",
    );
  }
  if (opts.plainEntry) project.create(PLAIN_ENTRY, renderStub("frontend/app.stub"));
  project.create("frontend/css/app.css", renderStub("frontend/app.css.stub"));
  project.create("frontend/tsconfig.json", frontendTsconfig());
  project.addToApp({
    has: /\.useVite\(/,
    describe: "useVite()",
    code: "// The frontend/ build (public/build) at /build/; @vite('frontend/app.ts') in a view loads it.\napp.useVite();",
  });
  project.addPackages(VITE_DEPENDENCIES, VITE_DEV_DEPENDENCIES, (scripts) => {
    const next: Record<string, string> = {};
    if (!scripts["build:frontend"]) next["build:frontend"] = "vite build";
    // Build the frontend first, so the server build ships a current public/build.
    if (scripts.build === "megh build") next.build = "vite build && megh build";
    return next;
  });
  project.appendLine(".gitignore", /^\/?public\/build\/?$/m, "# Vite build output\npublic/build/\n");
  linkLayoutToVite(project);
}

/** `megh add vite`: browser code in frontend/, built by Vite, loaded with @vite. */
export function addVite(opts: AddOptions = {}): string[] {
  const project = new Project(opts.cwd ?? process.cwd(), opts);
  vite(project, { plainEntry: true });
  const steps = ["npx megh serve    # also runs Vite, with hot module replacement"];
  if (!project.exists("views")) steps.push("npx megh add views  # then @vite('frontend/app.ts') in a layout");
  project.finish(steps);
  return project.changed;
}

// ─── inertia ─────────────────────────────────────────────────────────────────

/**
 * Add the framework's Vite plugin and the Inertia entry to vite.config. A
 * config Megh generated is rewritten; one the user changed is patched, or
 * left with a warning when it can't be patched safely.
 */
function viteConfigForInertia(project: Project, framework: InertiaFramework, entry: string, keepPlain: boolean) {
  const f = FRAMEWORKS[framework];
  const rel = project.exists("vite.config.mts") ? "vite.config.mts" : project.exists("vite.config.ts") ? "vite.config.ts" : null;
  const inputs = keepPlain ? [PLAIN_ENTRY, entry] : [entry];
  const generated = viteConfig(f.pluginImport, f.plugin, inputs);
  if (!rel) return project.create("vite.config.mts", generated);
  const pristine = [viteConfig()];
  if (project.replaceGenerated(rel, pristine, generated)) return;

  let source = project.read(rel);
  const manual: string[] = [];
  if (!source.includes(f.pluginImport)) {
    const imports = [...source.matchAll(/^import [^\n]*;\n/gm)];
    const at = imports.length ? imports[imports.length - 1].index! + imports[imports.length - 1][0].length : 0;
    source = source.slice(0, at) + f.pluginImport + "\n" + source.slice(at);
    if (/plugins:\s*\[/.test(source)) source = source.replace(/plugins:\s*\[/, `plugins: [${f.plugin}, `);
    else manual.push(`add ${f.plugin} to plugins`);
  }
  if (!source.includes(`'${entry}'`) && !source.includes(`"${entry}"`)) {
    if (/input:\s*\[/.test(source)) source = source.replace(/input:\s*\[/, `input: ['${entry}', `);
    else manual.push(`add '${entry}' to build.rollupOptions.input`);
  }
  project.update(rel, source.replace(/\[([^\]\n]*), \]/g, "[$1]"));
  if (manual.length) log.warn(`  ${rel}: ${manual.join("; ")}.`);
}

function inertia(project: Project, framework: InertiaFramework) {
  const f = FRAMEWORKS[framework];
  const entry = `frontend/${f.entry}`;
  const existing = detectFramework(project.root);
  if (existing && existing !== framework) {
    throw new CliError(`This project already uses Inertia with ${existing}. Add pages with \`megh make:page\`.`);
  }

  // Inertia needs a frontend build; a plain one from `megh add vite` is fine.
  vite(project, { plainEntry: false });

  // The Inertia entry. The plain entry Megh generated is replaced; one the user
  // wrote stays (and keeps its place in vite.config) unless --force.
  const plainPristine = project.exists(PLAIN_ENTRY) && project.read(PLAIN_ENTRY) === renderStub("frontend/app.stub");
  let keepPlain = project.exists(PLAIN_ENTRY) && entry !== PLAIN_ENTRY;
  const inertiaEntry = renderStub(`inertia/app.${framework}.stub`);
  if (entry === PLAIN_ENTRY) {
    if (!project.replaceGenerated(PLAIN_ENTRY, [renderStub("frontend/app.stub")], inertiaEntry)) {
      throw new CliError(
        `${PLAIN_ENTRY} has your code. Move it, or pass --force to replace it with the Inertia entry.`,
      );
    }
    if (project.exists("views") && viewsReference(project, PLAIN_ENTRY)) {
      log.warn(
        `  Your views load ${PLAIN_ENTRY} with @vite, and it now starts Inertia. ` +
          "Give those pages their own entry (e.g. frontend/site.ts, added to vite.config).",
      );
    }
  } else {
    project.create(entry, inertiaEntry);
    const referenced = project.exists("views") && viewsReference(project, PLAIN_ENTRY);
    if (plainPristine && !referenced) {
      project.remove(PLAIN_ENTRY);
      keepPlain = false;
    }
  }
  viteConfigForInertia(project, framework, entry, keepPlain);
  project.replaceGenerated("frontend/tsconfig.json", [frontendTsconfig()], frontendTsconfig(f.extraTypes));

  const pagesDir = project.abs("frontend/pages");
  const hasPages = fs.existsSync(pagesDir) && fs.readdirSync(pagesDir).length > 0;
  if (!hasPages) project.create(`frontend/pages/Home${f.ext}`, renderStub(`inertia/home.${framework}.stub`));
  project.create("views/app.megh.html", renderStub("inertia/root.view.stub", { AppTitle: appTitleOf(project), Entry: entry }));

  project.addToApp({
    has: /\.useViews\(/,
    describe: "useViews()",
    code: "// views/app.megh.html is the HTML document for first visits.\napp.useViews();",
  });
  project.addToApp({
    has: /\.useSession\(/,
    describe: "useSession()",
    code: "// Sessions carry validation errors and flash messages to the next page.\napp.useSession();",
  });
  project.appendLine(
    ".env",
    /^SESSION_SECRET=/m,
    `# Signs the session cookie (app.useSession()). Use a different value in production.\nSESSION_SECRET=${randomBytes(32).toString("hex")}\n`,
  );
  project.addToApp({
    has: /\.useInertia\(/,
    describe: "useInertia()",
    code:
      `// Results.Inertia('Home', props) renders frontend/pages/Home${f.ext}.\n` +
      `app.useInertia();\napp.shareInertia('appName', '${appTitleOf(project).replace(/'/g, "\\'")}');`,
  });
  project.addPackages({}, f.devDependencies);
}

/** Does any view load `entry` with @vite? */
function viewsReference(project: Project, entry: string): boolean {
  const dir = project.abs("views");
  for (const item of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!item.isFile() || !item.name.endsWith(".megh.html")) continue;
    const parent = (item as any).parentPath ?? (item as any).path;
    if (fs.readFileSync(path.join(parent, item.name), "utf8").includes(entry)) return true;
  }
  return false;
}

/** `megh add inertia [framework]`: Inertia pages in frontend/pages. Adds Vite if missing. */
export function addInertia(opts: AddInertiaOptions = {}): string[] {
  const framework = parseFramework(opts.framework ?? true)!;
  const project = new Project(opts.cwd ?? process.cwd(), opts);
  inertia(project, framework);
  project.finish([
    "npx megh serve",
    "return Results.Inertia('Home', props) from a route",
    "npx megh make:page Users/Show",
  ]);
  return project.changed;
}

/** `megh add <feature>`. */
export function add(feature: string, framework: string | undefined, opts: AddOptions): string[] {
  if (feature === "views") return addViews(opts);
  if (feature === "vite") return addVite(opts);
  if (feature === "inertia") return addInertia({ ...opts, framework });
  throw new CliError(`Unknown feature "${feature}". Choose from: ${ADD_FEATURES.join(", ")}.`);
}
