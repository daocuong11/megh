import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import type { FastifyInstance } from "fastify";
import { SystemUseError } from "../common/exceptions/system-exception";
import { requestContext } from "../observability/request-context";
import { TemplateError } from "../view/errors";
import { escapeHtml } from "../view/runtime";
import { VITE_CONTEXT_KEY } from "./key";

export type ViteOptions = {
  /** Vite's `build.outDir`, relative to the working directory. Defaults to `"public/build"`. */
  buildDir?: string;
  /** The URL the build is served at: Vite's `base`. Defaults to `"/build/"`. */
  base?: string;
  /** Entry (or entries) `@vite` loads when given no arguments. */
  entry?: string | string[];
  /** Serve `buildDir` at `base` with `@fastify/static`. Defaults to `true`. */
  serve?: boolean;
};

/** One chunk of `.vite/manifest.json`. */
type ManifestChunk = {
  file: string;
  src?: string;
  isEntry?: boolean;
  css?: string[];
  imports?: string[];
};
type Manifest = Record<string, ManifestChunk>;

/**
 * The frontend built by Vite: reads the build manifest for the tags `@vite`
 * prints and for the asset version. The manifest is read again only when a
 * new build replaces it, so `vite build --watch` needs no server restart.
 */
export class Vite {
  readonly buildDir: string;
  readonly base: string;
  readonly manifestPath: string;
  readonly entries: string[];
  readonly serve: boolean;
  private cached?: { mtimeMs: number; manifest: Manifest; version: string };

  constructor(options: ViteOptions = {}) {
    const {
      buildDir = "public/build",
      base = "/build/",
      entry = [],
      serve = true,
    } = options;
    if (typeof base !== "string" || !base.startsWith("/")) {
      throw new SystemUseError(
        `[Megh] useVite() base must be a path such as "/build/"; got ${JSON.stringify(base)}.`,
      );
    }
    this.buildDir = path.resolve(buildDir);
    this.base = base.endsWith("/") ? base : base + "/";
    this.manifestPath = path.join(this.buildDir, ".vite", "manifest.json");
    this.entries = Array.isArray(entry) ? entry : [entry];
    this.serve = serve;
  }

  /** The manifest and its hash, or null before the first build. */
  private load() {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.manifestPath);
    } catch {
      return null;
    }
    if (this.cached?.mtimeMs === stat.mtimeMs) return this.cached;
    const raw = fs.readFileSync(this.manifestPath, "utf8");
    this.cached = {
      mtimeMs: stat.mtimeMs,
      manifest: JSON.parse(raw) as Manifest,
      version: createHash("sha256").update(raw).digest("hex").slice(0, 16),
    };
    return this.cached;
  }

  /** A hash of the current build; `""` before the first build. */
  version(): string {
    return this.load()?.version ?? "";
  }

  /** Is there a build to serve? */
  built(): boolean {
    return this.load() !== null;
  }

  /**
   * The `<link>` and `<script>` tags for `entries`: their CSS (including the
   * CSS of chunks they import), module preloads, and the entry scripts.
   */
  tags(entries: string[] = this.entries): string {
    if (!entries.length) {
      throw new TemplateError(
        "@vite needs an entry, e.g. @vite('frontend/app.ts'), or useVite({ entry }).",
      );
    }
    const loaded = this.load();
    if (!loaded) {
      throw new TemplateError(
        `No Vite build at ${this.manifestPath}. Run \`vite build\` (\`megh serve\` runs it for you).`,
      );
    }
    const { manifest } = loaded;
    const css = new Set<string>();
    const preload = new Set<string>();
    const scripts: string[] = [];
    const seen = new Set<string>();

    const walk = (key: string, isEntry: boolean) => {
      if (seen.has(key)) return;
      seen.add(key);
      const chunk = manifest[key];
      if (!chunk) return;
      for (const file of chunk.css ?? []) css.add(file);
      for (const imported of chunk.imports ?? []) walk(imported, false);
      if (!isEntry) preload.add(chunk.file);
    };

    for (const entry of entries) {
      const chunk = manifest[entry];
      if (!chunk) {
        throw new TemplateError(
          `"${entry}" is not in the Vite manifest. Add it to build.rollupOptions.input in vite.config.`,
        );
      }
      walk(entry, true);
      if (chunk.file.endsWith(".css")) css.add(chunk.file);
      else scripts.push(chunk.file);
    }

    const url = (file: string) => escapeHtml(this.base + file);
    return [
      ...[...css].map((f) => `<link rel="stylesheet" href="${url(f)}" />`),
      ...[...preload]
        .filter((f) => !f.endsWith(".css"))
        .map((f) => `<link rel="modulepreload" href="${url(f)}" />`),
      ...scripts.map((f) => `<script type="module" src="${url(f)}"></script>`),
    ].join("\n");
  }
}

const DECORATION = "meghVite";

/** @internal The `Vite` `useVite()` installed, if any. */
export function viteOf(instance: FastifyInstance): Vite | undefined {
  return (instance as unknown as Record<string, Vite | undefined>)[DECORATION];
}

/** @internal The `Vite` for the request being rendered, for `@vite`. */
export function currentVite(): Vite {
  const vite = requestContext.active
    ? requestContext.get(VITE_CONTEXT_KEY)
    : undefined;
  if (!vite)
    throw new TemplateError(
      "@vite needs app.useVite() and works while rendering a request.",
    );
  return vite;
}

/** @internal Make `vite` available to `@vite` and to `useInertia()`'s version. */
export function installVite(app: FastifyInstance, vite: Vite) {
  app.decorate(DECORATION, vite);
  app.addHook("onRequest", async () => {
    if (requestContext.active) requestContext.set(VITE_CONTEXT_KEY, vite);
  });
}
