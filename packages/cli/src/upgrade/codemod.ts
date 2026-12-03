import fs from "fs";
import path from "path";
import type { Node, Project, SourceFile } from "ts-morph";

/**
 * Codemods: small, tested transforms that `megh upgrade` runs for each
 * version between the project's and the target.
 *
 * Rules:
 * - Exact or nothing. Change only code that is fully understood (the name
 *   is imported from `@meghjs/core`, the call has the expected shape). The
 *   rest becomes a manual step, with a `// TODO(megh-upgrade):` comment.
 * - Keep formatting. Codemods read the AST but edit the text: each change
 *   replaces a node's exact range, so the rest of the file stays byte for byte.
 * - Idempotent. A second run changes nothing (and adds no second TODO).
 */

/** One text replacement in a file: `[start, end)` becomes `text`. */
export type Edit = { start: number; end: number; text: string };

/** A change the user has to make by hand. */
export type ManualStep = {
  /** The codemod that found it. */
  codemod: string;
  message: string;
  /** Link to the upgrade-guide section that explains the change. */
  guide: string;
  /** Absolute path, when the step is about one spot. */
  file?: string;
  /** 1-based line in the upgraded file. */
  line?: number;
};

export type FileContext = {
  /** Absolute path of the file. */
  file: string;
  /** Path relative to the project root, with `/`. */
  rel: string;
  /** Replace a node (from its first token, without leading comments) with `text`. */
  replace(node: Node, text: string): void;
  /** Replace the range `[start, end)` with `text`. */
  edit(start: number, end: number, text: string): void;
  /**
   * Report a manual step at `node`, and leave a `// TODO(megh-upgrade):`
   * comment on the line above it unless `todo` is false.
   */
  manual(node: Node, message: string, opts?: { todo?: boolean; guide?: string }): void;
};

/** What a codemod sees of the whole project, after every file transform. */
export type ProjectContext = {
  root: string;
  /** TypeScript files by path relative to the root, with their upgraded text. */
  sources: Map<string, string>;
  /** `.env` files by name, with their upgraded text. */
  envFiles: Map<string, string>;
  /** Report a manual step that isn't about one spot. */
  manual(message: string): void;
};

export type Codemod = {
  /** Short, unique id, e.g. `controller-rename`. */
  id: string;
  /** The release that made this change necessary. */
  version: string;
  title: string;
  /** Upgrade-guide section for the change. */
  guide: string;
  /** Transform one TypeScript file by recording edits on `ctx`. */
  transform?: (file: SourceFile, ctx: FileContext) => void;
  /** Transform other text files (such as `.env`), matched by relative path. */
  text?: {
    match: (rel: string) => boolean;
    /** Return the new text. Report steps with `manual(line, message)`. */
    transform: (text: string, manual: (line: number, message: string) => void) => string;
  };
  /** Look at the project as a whole once the files are transformed. */
  project?: (ctx: ProjectContext) => void;
};

/** One file the codemods changed. */
export type FileChange = { file: string; before: string; after: string; codemods: string[] };

export type CodemodResult = { changes: FileChange[]; manual: ManualStep[] };

export const TODO = "// TODO(megh-upgrade):";

const TS_EXT = /\.(c|m)?tsx?$/;
const SOURCE_DIRS = ["src", "tests", "test", "config", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".megh", ".git", "coverage"]);
/** Text files the text transforms may change: `.env`, `.env.example`, ... */
const TEXT_FILE = /^\.env(\..+)?$/;

/** The project's TypeScript sources: the usual source folders plus root-level `.ts` files. */
export function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && TS_EXT.test(entry.name) && !/\.d\.(c|m)?ts$/.test(entry.name)) out.push(full);
    }
  };
  for (const dir of SOURCE_DIRS) walk(path.join(root, dir));
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && TS_EXT.test(entry.name) && !/\.d\.(c|m)?ts$/.test(entry.name)) {
      out.push(path.join(root, entry.name));
    }
  }
  return out.sort();
}

function textFiles(root: string): string[] {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile() && TEXT_FILE.test(e.name))
    .map((e) => path.join(root, e.name))
    .sort();
}

/** Apply non-overlapping edits to `text`. */
export function applyEdits(text: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let limit = Infinity;
  for (const e of sorted) {
    if (e.end > limit) {
      throw new Error(`Overlapping codemod edits at ${e.start}-${e.end}`);
    }
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    limit = e.start;
  }
  return out;
}

/** Where `offset` ends up after `edits` (an offset inside a replaced range moves to its start). */
function moveOffset(offset: number, edits: Edit[]): number {
  let shift = 0;
  for (const e of edits) {
    if (e.end <= offset) shift += e.text.length - (e.end - e.start);
  }
  return offset + shift;
}

const lineOf = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

let projectPromise: Promise<Project> | null = null;
/** ts-morph is large: load it only when codemods run. */
async function tsProject(): Promise<Project> {
  projectPromise ??= import("ts-morph").then(
    ({ Project }) => new Project({ useInMemoryFileSystem: true, skipFileDependencyResolution: true }),
  );
  return projectPromise;
}

/**
 * Run `codemods` over the project at `root`, in order, without writing
 * anything. Returns every changed file with its text before and after, and the
 * manual steps.
 */
export async function runCodemods(root: string, codemods: Codemod[]): Promise<CodemodResult> {
  const manual: ManualStep[] = [];
  const changes: FileChange[] = [];
  const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
  const sources = new Map<string, string>();

  const transforms = codemods.filter((m) => m.transform);
  const files = transforms.length || codemods.some((m) => m.project) ? sourceFiles(root) : [];
  const project = transforms.length ? await tsProject() : null;

  for (const file of files) {
    const before = fs.readFileSync(file, "utf8");
    let text = before;
    const applied: string[] = [];
    // Manual steps found in this file, as offsets into the current text.
    const spots: { step: ManualStep; offset: number }[] = [];
    for (const mod of transforms) {
      const sf = project!.createSourceFile(`/upgrade${path.extname(file)}`, text, { overwrite: true });
      const edits: Edit[] = [];
      const found: { step: ManualStep; offset: number }[] = [];
      const todoLines = new Set<number>();
      const ctx: FileContext = {
        file,
        rel: rel(file),
        replace: (node, newText) => edits.push({ start: node.getStart(), end: node.getEnd(), text: newText }),
        edit: (start, end, newText) => edits.push({ start, end, text: newText }),
        manual: (node, message, opts = {}) => {
          const lineStart = text.lastIndexOf("\n", node.getStart() - 1) + 1;
          const guide = opts.guide ?? mod.guide;
          found.push({ step: { codemod: mod.id, message, guide, file }, offset: lineStart });
          if (opts.todo === false || todoLines.has(lineStart)) return;
          todoLines.add(lineStart);
          const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
          const comment = `${TODO} ${message} See ${guide}`;
          const previous = text.slice(text.lastIndexOf("\n", lineStart - 2) + 1, Math.max(0, lineStart - 1));
          if (previous.trim() === comment) return; // left by an earlier run
          edits.push({ start: lineStart, end: lineStart, text: `${indent}${comment}${eol(text)}` });
        },
      };
      mod.transform!(sf, ctx);
      if (!edits.length) {
        spots.push(...found);
        continue;
      }
      const next = applyEdits(text, edits);
      for (const s of [...spots, ...found]) s.offset = moveOffset(s.offset, edits);
      spots.push(...found);
      if (next !== text) applied.push(mod.id);
      text = next;
    }
    for (const s of spots) manual.push({ ...s.step, line: lineOf(text, s.offset) });
    sources.set(rel(file), text);
    if (text !== before) changes.push({ file, before, after: text, codemods: applied });
  }

  for (const mod of codemods.filter((m) => m.text)) {
    for (const file of textFiles(root).filter((f) => mod.text!.match(rel(f)))) {
      const existing = changes.find((ch) => ch.file === file);
      const before = existing?.after ?? fs.readFileSync(file, "utf8");
      const after = mod.text!.transform(before, (line, message) =>
        manual.push({ codemod: mod.id, message, guide: mod.guide, file, line }),
      );
      if (after === before) continue;
      if (existing) {
        existing.after = after;
        existing.codemods.push(mod.id);
      } else changes.push({ file, before, after, codemods: [mod.id] });
    }
  }

  const envFiles = new Map<string, string>();
  for (const file of textFiles(root)) {
    envFiles.set(rel(file), changes.find((ch) => ch.file === file)?.after ?? fs.readFileSync(file, "utf8"));
  }
  for (const mod of codemods.filter((m) => m.project)) {
    mod.project!({
      root,
      sources,
      envFiles,
      manual: (message) => manual.push({ codemod: mod.id, message, guide: mod.guide }),
    });
  }

  return { changes, manual };
}

const eol = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");
