import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { runCli } from "../src/program";
import { createApplication } from "../src/commands/new";
import { makePage } from "../src/generators/inertia";
import { detectProfile, renderAgentsMd } from "../src/generators/agents";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "megh-inertia-"));
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubEnv("MEGH_SKIP_GIT", "1");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const read = (...p: string[]) => fs.readFileSync(path.join(tmp, ...p), "utf8");
const exists = (...p: string[]) => fs.existsSync(path.join(tmp, ...p));
const pkgOf = (name: string) => JSON.parse(read(name, "package.json"));

describe("new --inertia", () => {
  it("scaffolds a Vue app by default", async () => {
    await createApplication("shop", { cwd: tmp, yes: true, skipInstall: true, inertia: true });

    const app = read("shop", "src", "app.ts");
    expect(app).toContain("import { viteAssets } from './vite';");
    expect(app).toContain("app.useSession();");
    expect(app).toContain("prefix: '/build/'");
    expect(app).toContain("app.getViews().share('vite', viteAssets);");
    expect(app).toContain("app.useInertia({ version: () => viteAssets()?.version ?? '' });");
    expect(app).toContain("app.shareInertia('appName', 'Shop');");
    expect(app).toContain("useOpenApi"); // default features kept
    expect(app).not.toContain("useMethodOverride");

    expect(read("shop", "src", "controllers", "home.controller.ts")).toContain("Results.Inertia('Home'");
    expect(read("shop", "src", "controllers", "home.controller.spec.ts")).toContain("InertiaResult");
    expect(read("shop", "src", "vite.ts")).toContain("const ENTRY = 'views/app.ts';");
    expect(read("shop", "views", "app.megh.html")).toContain("@inertia");
    expect(read("shop", "views", "app.ts")).toContain("@inertiajs/vue3");
    expect(read("shop", "views", "pages", "Home.vue")).toContain("defineProps<{ message: string; appName: string }>");
    expect(read("shop", "vite.config.mts")).toContain("import vue from '@vitejs/plugin-vue';");
    expect(read("shop", "vite.config.mts")).toContain("input: 'views/app.ts'");
    expect(exists("shop", "views", "tsconfig.json")).toBe(true);

    const pkg = pkgOf("shop");
    expect(pkg.description).toBe("Shop app built with Megh");
    expect(pkg.dependencies["@fastify/static"]).toBeDefined();
    expect(Object.keys(pkg.devDependencies)).toEqual(
      expect.arrayContaining(["vite", "vue", "@vitejs/plugin-vue", "@inertiajs/vue3"]),
    );
    expect(pkg.scripts.build).toBe("vite build && megh build");

    expect(read("shop", ".env")).toMatch(/^SESSION_SECRET=[0-9a-f]{64}$/m);
    expect(read("shop", ".gitignore")).toContain("public/build/");
    expect(read("shop", "README.md")).toContain("app.megh.html  # HTML document");
    expect(read("shop", "AGENTS.md")).toContain("`make:page`");
    expect(read("shop", "AGENTS.md")).toContain("views/pages/**/*.vue");
  });

  it("scaffolds React pages", async () => {
    await createApplication("web", { cwd: tmp, yes: true, skipInstall: true, inertia: "react" });
    expect(read("web", "views", "app.tsx")).toContain("createRoot(el).render(<App {...props} />)");
    expect(read("web", "views", "pages", "Home.tsx")).toContain("export default function Home");
    expect(read("web", "vite.config.mts")).toContain("input: 'views/app.tsx'");
    expect(read("web", "src", "vite.ts")).toContain("const ENTRY = 'views/app.tsx';");
    expect(Object.keys(pkgOf("web").devDependencies)).toEqual(
      expect.arrayContaining(["react", "react-dom", "@vitejs/plugin-react", "@inertiajs/react", "@types/react"]),
    );
  });

  it("scaffolds Svelte pages", async () => {
    await createApplication("web", { cwd: tmp, yes: true, skipInstall: true, inertia: "svelte" });
    expect(read("web", "views", "app.ts")).toContain("if (el) mount(App, { target: el, props })");
    expect(read("web", "views", "pages", "Home.svelte")).toContain("$props()");
    expect(read("web", "views", "tsconfig.json")).toContain('"types": ["vite/client", "svelte"]');
    expect(Object.keys(pkgOf("web").devDependencies)).toEqual(
      expect.arrayContaining(["svelte", "@sveltejs/vite-plugin-svelte", "@inertiajs/svelte"]),
    );
  });

  it("parses --inertia from the command line", async () => {
    expect(await runCli(["new", "cli-app", "--inertia", "react", "-y", "--skip-install"], { cwd: tmp })).toBe(0);
    expect(exists("cli-app", "views", "app.tsx")).toBe(true);
    expect(await runCli(["new", "vue-app", "--inertia", "-y", "--skip-install"], { cwd: tmp })).toBe(0);
    expect(exists("vue-app", "views", "pages", "Home.vue")).toBe(true);
  });

  it("rejects bad combinations and frameworks", async () => {
    const make = (opts: object) => createApplication("bad", { cwd: tmp, yes: true, skipInstall: true, ...opts });
    await expect(make({ inertia: true, minimal: true })).rejects.toThrow(/--inertia .* Leave out --minimal/);
    await expect(make({ inertia: true, mvc: true })).rejects.toThrow(/--mvc .* or --inertia/);
    await expect(make({ inertia: "angular" })).rejects.toThrow(/Unknown Inertia framework "angular"/);
    expect(exists("bad")).toBe(false);
  });
});

describe("make:page", () => {
  const project = (devDependencies: Record<string, string>) =>
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "x", devDependencies }));

  it("writes a page for the framework in package.json", () => {
    project({ "@inertiajs/vue3": "^3.0.0" });
    const file = makePage("users/show", { cwd: tmp });
    expect(file).toBe(path.join(tmp, "views", "pages", "Users", "Show.vue"));
    const page = read("views", "pages", "Users", "Show.vue");
    expect(page).toContain("Results.Inertia('Users/Show'");
    expect(page).toContain("<h1>Show</h1>");
  });

  it("names React components after the page", () => {
    project({ "@inertiajs/react": "^3.0.0" });
    makePage("Admin.user-settings", { cwd: tmp });
    const page = read("views", "pages", "Admin", "UserSettings.tsx");
    expect(page).toContain("export default function UserSettings");
    expect(page).toContain("Results.Inertia('Admin/UserSettings'");
    expect(page).toContain("<h1>User Settings</h1>");
  });

  it("writes Svelte pages and accepts a pages/ prefix", () => {
    project({ "@inertiajs/svelte": "^3.0.0" });
    makePage("pages/Dashboard", { cwd: tmp });
    expect(read("views", "pages", "Dashboard.svelte")).toContain("$props()");
  });

  it("refuses to overwrite, and needs an Inertia client", () => {
    project({ "@inertiajs/vue3": "^3.0.0" });
    makePage("Home", { cwd: tmp });
    expect(() => makePage("Home", { cwd: tmp })).toThrow(/already exists/);
    project({});
    expect(() => makePage("About", { cwd: tmp })).toThrow(/No Inertia client/);
    expect(makePage("About", { cwd: tmp, framework: "react" })).toMatch(/About\.tsx$/);
  });

  it("runs from the command line", async () => {
    project({ "@inertiajs/vue3": "^3.0.0" });
    expect(await runCli(["make:page", "Users/Index"], { cwd: tmp })).toBe(0);
    expect(await runCli(["m:p", "Users/Edit"], { cwd: tmp })).toBe(0);
    expect(exists("views", "pages", "Users", "Index.vue")).toBe(true);
    expect(exists("views", "pages", "Users", "Edit.vue")).toBe(true);
  });
});

describe("AGENTS.md for an existing Inertia project", () => {
  it("detects the framework instead of MVC views", () => {
    fs.writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({ name: "x", scripts: { test: "vitest" }, devDependencies: { "@inertiajs/react": "^3" } }),
    );
    fs.mkdirSync(path.join(tmp, "views"));
    const profile = detectProfile(tmp);
    expect(profile.inertia).toBe("react");
    expect(profile.mvc).toBe(false);
    expect(renderAgentsMd(profile)).toContain("views/pages/**/*.tsx");
  });
});
