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
  it("scaffolds a Vue app by default, with views/ and frontend/ kept apart", async () => {
    await createApplication("shop", { cwd: tmp, yes: true, skipInstall: true, inertia: true });

    const app = read("shop", "src", "app.ts");
    expect(app).toContain("app.useViews();");
    expect(app).toContain("app.useVite();");
    expect(app).toContain("app.useSession();");
    expect(app).toContain("app.useInertia();");
    expect(app).toContain("app.shareInertia('appName', 'Shop');");
    expect(app).toContain("useOpenApi"); // default features kept
    expect(app).not.toContain("useMethodOverride");
    // Setup sits before the controllers are registered.
    expect(app.indexOf("app.useInertia();")).toBeLessThan(app.indexOf("app.useControllers("));

    expect(read("shop", "src", "controllers", "home.controller.ts")).toContain("Results.Inertia('Home'");
    expect(read("shop", "src", "controllers", "home.controller.spec.ts")).toContain("InertiaResult");
    expect(exists("shop", "src", "vite.ts")).toBe(false);

    // views/: server templates only.
    expect(fs.readdirSync(path.join(tmp, "shop", "views"))).toEqual(["app.megh.html"]);
    const root = read("shop", "views", "app.megh.html");
    expect(root).toContain("@vite('frontend/app.ts')");
    expect(root).toContain("@inertia");

    // frontend/: browser code.
    expect(read("shop", "frontend", "app.ts")).toContain("@inertiajs/vue3");
    expect(read("shop", "frontend", "app.ts")).toContain("import './css/app.css';");
    expect(exists("shop", "frontend", "css", "app.css")).toBe(true);
    expect(read("shop", "frontend", "pages", "Home.vue")).toContain("defineProps<{ message: string; appName: string }>");
    expect(read("shop", "vite.config.mts")).toContain("import vue from '@vitejs/plugin-vue';");
    expect(read("shop", "vite.config.mts")).toContain("megh({ input: ['frontend/app.ts'] }),\n    vue(),");
    expect(read("shop", "vite.config.mts")).toContain("input: ['frontend/app.ts']");

    const pkg = pkgOf("shop");
    expect(pkg.dependencies["@fastify/static"]).toBeDefined();
    expect(Object.keys(pkg.devDependencies)).toEqual(
      expect.arrayContaining(["vite", "vue", "@vitejs/plugin-vue", "@inertiajs/vue3"]),
    );
    expect(pkg.scripts.build).toBe("vite build && megh build");
    expect(pkg.scripts["build:frontend"]).toBe("vite build");

    expect(read("shop", ".env")).toMatch(/^SESSION_SECRET=[0-9a-f]{64}$/m);
    expect(read("shop", ".gitignore")).toContain("public/build/");
    expect(read("shop", "README.md")).toContain("frontend/");
    expect(read("shop", "AGENTS.md")).toContain("frontend/pages/**/*.vue");
    expect(read("shop", "AGENTS.md")).toContain("npx megh add");
  });

  it("scaffolds React pages", async () => {
    await createApplication("web", { cwd: tmp, yes: true, skipInstall: true, inertia: "react" });
    expect(read("web", "frontend", "app.tsx")).toContain("createRoot(el).render(<App {...props} />)");
    expect(exists("web", "frontend", "app.ts")).toBe(false);
    expect(read("web", "frontend", "pages", "Home.tsx")).toContain("export default function Home");
    expect(read("web", "vite.config.mts")).toContain("input: ['frontend/app.tsx']");
    expect(read("web", "views", "app.megh.html")).toContain("@vite('frontend/app.tsx')");
    expect(Object.keys(pkgOf("web").devDependencies)).toEqual(
      expect.arrayContaining(["react", "react-dom", "@vitejs/plugin-react", "@inertiajs/react", "@types/react"]),
    );
  });

  it("scaffolds Svelte pages", async () => {
    await createApplication("web", { cwd: tmp, yes: true, skipInstall: true, inertia: "svelte" });
    expect(read("web", "frontend", "app.ts")).toContain("if (el) mount(App, { target: el, props })");
    expect(read("web", "frontend", "pages", "Home.svelte")).toContain("$props()");
    expect(read("web", "frontend", "tsconfig.json")).toContain('"types": ["vite/client", "svelte"]');
    expect(Object.keys(pkgOf("web").devDependencies)).toEqual(
      expect.arrayContaining(["svelte", "@sveltejs/vite-plugin-svelte", "@inertiajs/svelte"]),
    );
  });

  it("parses --inertia from the command line", async () => {
    expect(await runCli(["new", "cli-app", "--inertia", "react", "-y", "--skip-install"], { cwd: tmp })).toBe(0);
    expect(exists("cli-app", "frontend", "app.tsx")).toBe(true);
    expect(await runCli(["new", "vue-app", "--inertia", "-y", "--skip-install"], { cwd: tmp })).toBe(0);
    expect(exists("vue-app", "frontend", "pages", "Home.vue")).toBe(true);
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
    expect(file).toBe(path.join(tmp, "frontend", "pages", "Users", "Show.vue"));
    const page = read("frontend", "pages", "Users", "Show.vue");
    expect(page).toContain("Results.Inertia('Users/Show'");
    expect(page).toContain("<h1>Show</h1>");
  });

  it("names React components after the page", () => {
    project({ "@inertiajs/react": "^3.0.0" });
    makePage("Admin.user-settings", { cwd: tmp });
    const page = read("frontend", "pages", "Admin", "UserSettings.tsx");
    expect(page).toContain("export default function UserSettings");
    expect(page).toContain("Results.Inertia('Admin/UserSettings'");
    expect(page).toContain("<h1>User Settings</h1>");
  });

  it("writes Svelte pages and accepts a pages/ prefix", () => {
    project({ "@inertiajs/svelte": "^3.0.0" });
    makePage("pages/Dashboard", { cwd: tmp });
    expect(read("frontend", "pages", "Dashboard.svelte")).toContain("$props()");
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
    expect(exists("frontend", "pages", "Users", "Index.vue")).toBe(true);
    expect(exists("frontend", "pages", "Users", "Edit.vue")).toBe(true);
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
    expect(renderAgentsMd(profile)).toContain("frontend/pages/**/*.tsx");
  });
});
