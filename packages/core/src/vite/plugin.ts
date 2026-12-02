/**
 * The Megh Vite plugin, imported in vite.config from `@meghjs/core/vite`.
 * It has no other Megh imports, so loading it doesn't start the framework.
 *
 *   import { megh } from '@meghjs/core/vite';
 *   export default defineConfig({ plugins: [megh({ input: ['frontend/app.ts'] })] });
 */
import fs from "fs";
import path from "path";

export type MeghVitePluginOptions = {
  /** Entry files, e.g. `['frontend/app.ts']`. Each one is loaded with `@vite('...')`. */
  input: string | string[];
  /** Where the build goes; must match `useVite({ buildDir })`. Defaults to `"public/build"`. */
  buildDir?: string;
  /** URL the build is served at; must match `useVite({ base })`. Defaults to `"/build/"`. */
  base?: string;
};

/** The file holding the dev server's origin while `vite` (dev) runs. */
export const HOT_FILE = "hot";

// Loose types, so @meghjs/core needs no dependency on vite.
type UserConfig = {
  publicDir?: string | false;
  server?: {
    host?: string | boolean;
    port?: number;
    strictPort?: boolean;
    origin?: string;
  };
};
type DevServer = {
  config: { root: string; server: { origin?: string } };
  httpServer: {
    once(event: "listening", cb: () => void): void;
    on(event: "close", cb: () => void): void;
  } | null;
};

/**
 * Builds the entries into `public/build` with a manifest (for `@vite` and
 * the Inertia asset version), served at `/build/`. Under `vite` (the dev
 * server that `megh serve` runs) it writes `public/build/hot` with the dev
 * server's origin, so `@vite` loads modules from it with hot module
 * replacement, and removes the file when the server stops.
 */
export function megh(options: MeghVitePluginOptions) {
  const input = Array.isArray(options.input) ? options.input : [options.input];
  if (!input.length)
    throw new Error(
      "[Megh] megh({ input }) needs at least one entry, e.g. 'frontend/app.ts'.",
    );
  const buildDir = options.buildDir ?? "public/build";
  const base = options.base ?? "/build/";

  return {
    name: "megh",
    config(user: UserConfig) {
      const port = user.server?.port ?? 5173;
      const host =
        typeof user.server?.host === "string" && user.server.host !== "0.0.0.0"
          ? user.server.host
          : "localhost";
      return {
        base,
        // public/ is served by Megh; Vite only writes into public/build.
        publicDir: user.publicDir ?? false,
        build: {
          outDir: buildDir,
          emptyOutDir: true,
          manifest: true,
          rollupOptions: { input },
        },
        server: {
          port,
          // The page is served by Megh, so asset URLs must name the dev server,
          // and its port must not move to one the hot file doesn't say.
          strictPort: user.server?.strictPort ?? true,
          origin: user.server?.origin ?? `http://${host}:${port}`,
        },
      };
    },
    configureServer(server: DevServer) {
      const hotFile = path.resolve(server.config.root, buildDir, HOT_FILE);
      const clean = () => {
        try {
          fs.rmSync(hotFile, { force: true });
        } catch {
          // Already gone.
        }
      };
      server.httpServer?.once("listening", () => {
        fs.mkdirSync(path.dirname(hotFile), { recursive: true });
        fs.writeFileSync(
          hotFile,
          String(server.config.server.origin ?? "").replace(/\/$/, ""),
        );
      });
      server.httpServer?.on("close", clean);
      process.once("exit", clean);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
        process.once(signal, () => {
          clean();
          process.exit();
        });
      }
    },
  };
}
