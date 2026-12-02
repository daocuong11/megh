import "reflect-metadata";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeghApplication } from "../core/application";
import { Results } from "../http/results";
import { ViewEngine, setViewEngine } from "../view";
import { inertia } from "../inertia";
import { Vite } from "./vite";
import { megh } from "./plugin";

function writeHot(content: string) {
  fs.mkdirSync(buildDir, { recursive: true });
  const file = path.join(buildDir, "hot");
  fs.writeFileSync(file, content);
  const t = new Date(Date.now() + Math.random() * 100000);
  fs.utimesSync(file, t, t);
}

let tmp: string;
let buildDir: string;
let viewsDir: string;

const MANIFEST = {
  "frontend/app.ts": {
    file: "assets/app-1.js",
    src: "frontend/app.ts",
    isEntry: true,
    css: ["assets/app-1.css"],
    imports: ["_vendor.js"],
  },
  "_vendor.js": { file: "assets/vendor-2.js", css: ["assets/vendor-2.css"] },
  "frontend/admin.ts": {
    file: "assets/admin-3.js",
    isEntry: true,
    imports: ["_vendor.js"],
  },
  "frontend/print.css": { file: "assets/print-4.css", isEntry: true },
};

function writeManifest(manifest: object = MANIFEST) {
  fs.mkdirSync(path.join(buildDir, ".vite"), { recursive: true });
  const file = path.join(buildDir, ".vite", "manifest.json");
  fs.writeFileSync(file, JSON.stringify(manifest));
  // Make sure the mtime moves even on coarse file systems.
  const t = new Date(Date.now() + Math.random() * 100000);
  fs.utimesSync(file, t, t);
}

function view(name: string, source: string) {
  const file = path.join(viewsDir, ...name.split(".")) + ".megh.html";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "megh-vite-"));
  buildDir = path.join(tmp, "public", "build");
  viewsDir = path.join(tmp, "views");
});

const apps: MeghApplication[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(apps.splice(0).map((a) => a.close()));
  setViewEngine(undefined);
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function boot(setup: (app: MeghApplication) => void) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const app = MeghApplication.getInternalApp();
  app.useErrorLogger(false);
  app.useViews(new ViewEngine({ root: viewsDir, cache: false }));
  setup(app);
  apps.push(app);
  const before = process.listeners("SIGTERM");
  await app.run(0, { host: "127.0.0.1" });
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    for (const l of process.listeners(sig)) {
      if (!before.includes(l)) process.removeListener(sig, l);
    }
  }
  return app;
}

describe("Vite manifest", () => {
  it("prints CSS, preloads and the entry script", () => {
    writeManifest();
    const vite = new Vite({ buildDir });
    expect(vite.tags(["frontend/app.ts"]).split("\n")).toEqual([
      "<link rel=\"stylesheet\" href=\"/build/assets/app-1.css\" />",
      "<link rel=\"stylesheet\" href=\"/build/assets/vendor-2.css\" />",
      "<link rel=\"modulepreload\" href=\"/build/assets/vendor-2.js\" />",
      "<script type=\"module\" src=\"/build/assets/app-1.js\"></script>",
    ]);
  });

  it("dedupes shared chunks and handles CSS entries", () => {
    writeManifest();
    const tags = new Vite({ buildDir, base: "/assets" }).tags([
      "frontend/app.ts",
      "frontend/admin.ts",
      "frontend/print.css",
    ]);
    expect(tags.match(/vendor-2\.js/g)).toHaveLength(1);
    expect(tags).toContain(
      "<link rel=\"stylesheet\" href=\"/assets/assets/print-4.css\" />",
    );
    expect(tags).toContain(
      "<script type=\"module\" src=\"/assets/assets/admin-3.js\"></script>",
    );
  });

  it("uses the default entry and reports a missing build or entry", () => {
    const vite = new Vite({ buildDir, entry: "frontend/app.ts" });
    expect(() => vite.tags()).toThrow(/No Vite build/);
    expect(vite.version()).toBe("");
    writeManifest();
    expect(vite.tags()).toContain("app-1.js");
    expect(() => vite.tags(["frontend/nope.ts"])).toThrow(
      /not in the Vite manifest/,
    );
    expect(() => new Vite({ buildDir }).tags()).toThrow(/needs an entry/);
  });

  it("changes the version when a new build replaces the manifest", () => {
    writeManifest();
    const vite = new Vite({ buildDir });
    const first = vite.version();
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    writeManifest({
      ...MANIFEST,
      "frontend/app.ts": {
        ...MANIFEST["frontend/app.ts"],
        file: "assets/app-9.js",
      },
    });
    expect(vite.version()).not.toBe(first);
    expect(vite.tags(["frontend/app.ts"])).toContain("app-9.js");
  });
});

describe("Vite dev server (HMR)", () => {
  it("loads entries from the dev server while the hot file exists", () => {
    writeManifest();
    writeHot("http://localhost:5173\n");
    const vite = new Vite({ buildDir });
    expect(
      vite.tags(["frontend/app.ts", "frontend/print.css"]).split("\n"),
    ).toEqual([
      "<script type=\"module\" src=\"http://localhost:5173/build/@vite/client\"></script>",
      "<script type=\"module\" src=\"http://localhost:5173/build/frontend/app.ts\"></script>",
      "<link rel=\"stylesheet\" href=\"http://localhost:5173/build/frontend/print.css\" />",
    ]);
    expect(vite.version()).toBe("hot");

    // The dev server stopped: back to the build.
    fs.rmSync(path.join(buildDir, "hot"));
    expect(vite.tags(["frontend/app.ts"])).toContain("/build/assets/app-1.js");
    expect(vite.version()).not.toBe("hot");
  });

  it("installs React Fast Refresh before a .tsx entry", () => {
    writeHot("http://localhost:5173");
    const tags = new Vite({ buildDir }).tags(["frontend/app.tsx"]).split("\n");
    expect(tags[0]).toBe(
      "<script type=\"module\">import { injectIntoGlobalHook } from \"http://localhost:5173/build/@react-refresh\";" +
        "injectIntoGlobalHook(window);window.$RefreshReg$ = () => {};window.$RefreshSig$ = () => (type) => type;</script>",
    );
    expect(tags.slice(1)).toEqual([
      "<script type=\"module\" src=\"http://localhost:5173/build/@vite/client\"></script>",
      "<script type=\"module\" src=\"http://localhost:5173/build/frontend/app.tsx\"></script>",
    ]);
    expect(new Vite({ buildDir }).tags(["frontend/app.ts"])).not.toContain(
      "react-refresh",
    );
  });

  it("ignores the hot file in production", () => {
    writeManifest();
    writeHot("http://localhost:5173");
    vi.stubEnv("NODE_ENV", "production");
    try {
      const vite = new Vite({ buildDir });
      expect(vite.tags(["frontend/app.ts"])).toContain(
        "/build/assets/app-1.js",
      );
      expect(vite.version()).not.toBe("hot");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("needs no build while the dev server runs, and ignores a bad hot file", () => {
    writeHot("http://127.0.0.1:5174/");
    const vite = new Vite({ buildDir, base: "/assets/" });
    expect(vite.tags(["frontend/app.ts"])).toContain(
      "src=\"http://127.0.0.1:5174/assets/frontend/app.ts\"",
    );
    writeHot("javascript:alert(1)\"");
    expect(() => vite.tags(["frontend/app.ts"])).toThrow(
      /no dev server running/,
    );
  });

  it("the megh() plugin configures the build and the dev server origin", () => {
    const plugin = megh({ input: "frontend/app.ts" });
    expect(plugin.config({})).toEqual({
      base: "/build/",
      publicDir: false,
      build: {
        outDir: "public/build",
        emptyOutDir: true,
        manifest: true,
        rollupOptions: { input: ["frontend/app.ts"] },
      },
      server: { port: 5173, strictPort: true, origin: "http://localhost:5173" },
    });
    const custom = megh({
      input: ["a.ts"],
      buildDir: "dist/client",
      base: "/assets/",
    }).config({
      server: { port: 6000, host: "127.0.0.1" },
    });
    expect(custom.server.origin).toBe("http://127.0.0.1:6000");
    expect(custom.base).toBe("/assets/");
    expect(() => megh({ input: [] })).toThrow(/at least one entry/);
  });

  it("the megh() plugin writes the hot file while the dev server listens", () => {
    let listening = () => {};
    let close = () => {};
    const exitHandlers = process.listeners("exit").length;
    megh({ input: "frontend/app.ts", buildDir }).configureServer({
      config: { root: tmp, server: { origin: "http://localhost:5173" } },
      httpServer: {
        once: (_e, cb) => (listening = cb),
        on: (_e, cb) => (close = cb),
      },
    });
    listening();
    expect(fs.readFileSync(path.join(buildDir, "hot"), "utf8")).toBe(
      "http://localhost:5173",
    );
    close();
    expect(fs.existsSync(path.join(buildDir, "hot"))).toBe(false);
    // Drop the process handlers the plugin added.
    for (const l of process.listeners("exit").slice(exitHandlers))
      process.removeListener("exit", l);
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      const ls = process.listeners(sig);
      process.removeListener(sig, ls[ls.length - 1]);
    }
  });
});

describe("@vite in views", () => {
  it("renders in layouts and components, and serves the build", async () => {
    writeManifest();
    fs.mkdirSync(path.join(buildDir, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(buildDir, "assets", "app-1.js"),
      "console.log(1)",
    );
    view(
      "layouts.app",
      "<head>@vite('frontend/app.ts')</head>@yield('content')",
    );
    view("components.chart", "@vite('frontend/admin.ts')");
    view(
      "pages.home",
      "@extends('layouts.app')\n@section('content')<x-chart />@endsection",
    );
    const app = await boot((a) => {
      a.useVite({ buildDir });
      a.mapGet("/", () => Results.View("pages.home"));
    });

    const res = await app.inject("/");
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(
      "<script type=\"module\" src=\"/build/assets/app-1.js\"></script>",
    );
    expect(res.body).toContain(
      "<script type=\"module\" src=\"/build/assets/admin-3.js\"></script>",
    );

    const asset = await app.inject("/build/assets/app-1.js");
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toBe("console.log(1)");
  });

  it("answers 500 when the build is missing or useVite() is off", async () => {
    view("page", "@vite('frontend/app.ts')");
    const withVite = await boot((a) => {
      a.useVite({ buildDir });
      a.mapGet("/", () => Results.View("page"));
    });
    expect((await withVite.inject("/")).statusCode).toBe(500);

    const without = await boot((a) =>
      a.mapGet("/", () => Results.View("page")),
    );
    expect((await without.inject("/")).statusCode).toBe(500);
  });

  it("rejects a second useVite() and a bad base", () => {
    const app = MeghApplication.getInternalApp();
    app.useVite({ buildDir, serve: false });
    expect(() => app.useVite()).toThrow(/already on/);
    expect(() => new Vite({ base: "build/" })).toThrow(/base/);
  });
});

describe("useInertia() with useVite()", () => {
  it("takes the asset version from the build", async () => {
    writeManifest();
    view("app", "<head>@vite('frontend/app.ts')</head>@inertia");
    const app = await boot((a) => {
      a.useVite({ buildDir });
      a.useInertia();
      a.mapGet("/", () => inertia("Home"));
    });
    const version = new Vite({ buildDir }).version();

    const html = await app.inject("/");
    expect(html.body).toContain("app-1.js");
    expect(html.body).toContain(`"version":"${version}"`);

    const current = await app.inject({
      url: "/",
      headers: { "x-inertia": "true", "x-inertia-version": version },
    });
    expect(current.statusCode).toBe(200);

    writeManifest({
      ...MANIFEST,
      "frontend/app.ts": {
        ...MANIFEST["frontend/app.ts"],
        file: "assets/app-9.js",
      },
    });
    const stale = await app.inject({
      url: "/",
      headers: { "x-inertia": "true", "x-inertia-version": version },
    });
    expect(stale.statusCode).toBe(409);
  });
});
