import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { runCli } from "../src/program";
import { createApplication } from "../src/commands/new";
import { addInertia, addViews, addVite } from "../src/generators/add";

let tmp: string;
let root: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "megh-add-"));
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubEnv("MEGH_SKIP_GIT", "1");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), "utf8");
const write = (rel: string, content: string) => fs.writeFileSync(path.join(root, rel), content);
const exists = (...p: string[]) => fs.existsSync(path.join(root, ...p));
const pkg = () => JSON.parse(read("package.json"));

async function project(opts: { minimal?: boolean } = {}) {
  root = await createApplication("app", { cwd: tmp, yes: true, skipInstall: true, ...opts });
}

describe("megh add views", () => {
  it("turns a minimal app into one with views", async () => {
    await project({ minimal: true });
    const changed = addViews({ cwd: root });
    expect(changed).toEqual(["views/layouts/app.megh.html", "src/app.ts"]);
    const app = read("src", "app.ts");
    // Placed before the first route, so routes can return views.
    expect(app.indexOf("app.useViews();")).toBeLessThan(app.indexOf("app.mapGet("));
    expect(app).toContain("app.useMethodOverride();");
  });

  it("changes nothing the second time", async () => {
    await project();
    addViews({ cwd: root });
    const app = read("src", "app.ts");
    expect(addViews({ cwd: root })).toEqual([]);
    expect(read("src", "app.ts")).toBe(app);
  });
});

describe("megh add vite", () => {
  it("adds frontend/, vite.config and useVite() to an API project", async () => {
    await project();
    addVite({ cwd: root });
    expect(read("src", "app.ts")).toContain("app.useVite();");
    expect(read("frontend", "app.ts")).toContain("import './css/app.css';");
    expect(exists("frontend", "css", "app.css")).toBe(true);
    expect(exists("frontend", "tsconfig.json")).toBe(true);
    expect(read("vite.config.mts")).toContain("input: ['frontend/app.ts']");
    expect(read("vite.config.mts")).toContain("import { megh } from '@meghjs/core/vite';");
    expect(read("vite.config.mts")).toContain("megh({ input: ['frontend/app.ts'] }),\n  ],");
    expect(pkg().devDependencies.vite).toBeDefined();
    expect(pkg().dependencies["@fastify/static"]).toBeDefined();
    expect(pkg().scripts.build).toBe("vite build && megh build");
    expect(read(".gitignore")).toContain("public/build/");
    expect(exists("views")).toBe(false);
  });

  it("links the layout to the frontend, in either order", async () => {
    await project();
    addViews({ cwd: root });
    addVite({ cwd: root });
    expect(read("views", "layouts", "app.megh.html")).toContain("  @vite('frontend/app.ts')\n</head>");

    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp);
    await project();
    addVite({ cwd: root });
    addViews({ cwd: root });
    expect(read("views", "layouts", "app.megh.html")).toContain("@vite('frontend/app.ts')");
  });

  it("keeps a custom build script", async () => {
    await project();
    const p = pkg();
    p.scripts.build = "tsc -p . && cp -r assets dist";
    write("package.json", JSON.stringify(p));
    addVite({ cwd: root });
    expect(pkg().scripts.build).toBe("tsc -p . && cp -r assets dist");
  });
});

describe("megh add inertia", () => {
  it("goes from an API project to Inertia in one step", async () => {
    await project();
    addInertia({ cwd: root, framework: "svelte" });
    const app = read("src", "app.ts");
    for (const call of ["useViews()", "useVite()", "useSession()", "useInertia()"]) expect(app).toContain(`app.${call};`);
    expect(read("frontend", "app.ts")).toContain("@inertiajs/svelte");
    expect(read("vite.config.mts")).toContain("megh({ input: ['frontend/app.ts'] }),\n    svelte(),");
    expect(exists("frontend", "pages", "Home.svelte")).toBe(true);
    expect(read("views", "app.megh.html")).toContain("@vite('frontend/app.ts')");
    expect(read(".env")).toMatch(/^SESSION_SECRET=/m);
  });

  it("replaces the plain frontend entry Megh generated", async () => {
    await project();
    addVite({ cwd: root });
    addInertia({ cwd: root, framework: "react" });
    // The plain entry was untouched and unused, so it goes.
    expect(exists("frontend", "app.ts")).toBe(false);
    expect(read("frontend", "app.tsx")).toContain("@inertiajs/react");
    expect(read("vite.config.mts")).toContain("import react from '@vitejs/plugin-react';");
    expect(read("vite.config.mts")).toContain("input: ['frontend/app.tsx']");
  });

  it("keeps a plain entry the views still load", async () => {
    await project();
    addViews({ cwd: root });
    addVite({ cwd: root });
    addInertia({ cwd: root, framework: "react" });
    expect(exists("frontend", "app.ts")).toBe(true);
    expect(read("vite.config.mts")).toContain("input: ['frontend/app.ts', 'frontend/app.tsx']");
  });

  it("patches a vite.config the user changed", async () => {
    await project();
    addVite({ cwd: root });
    write(
      "vite.config.mts",
      read("vite.config.mts").replace("export default defineConfig({", "export default defineConfig({\n  server: { port: 5174 },"),
    );
    write("frontend/app.ts", "import './css/app.css';\nconsole.log('mine');\n");
    expect(() => addInertia({ cwd: root, framework: "vue" })).toThrow(/frontend\/app\.ts has your code/);

    addInertia({ cwd: root, framework: "react" });
    const config = read("vite.config.mts");
    expect(config).toContain("server: { port: 5174 }");
    expect(config).toContain("import react from '@vitejs/plugin-react';");
    expect(config).toContain("plugins: [react(), ");
    expect(config).toContain("input: ['frontend/app.tsx', 'frontend/app.ts']");
    expect(read("frontend", "app.ts")).toContain("console.log('mine')"); // kept
  });

  it("is idempotent, and refuses a second framework", async () => {
    await project();
    addInertia({ cwd: root });
    const app = read("src", "app.ts");
    const env = read(".env");
    expect(addInertia({ cwd: root })).toEqual([]);
    expect(read("src", "app.ts")).toBe(app);
    expect(read(".env")).toBe(env);
    expect(() => addInertia({ cwd: root, framework: "react" })).toThrow(/already uses Inertia with vue/);
  });
});

describe("megh add (command line)", () => {
  it("adds features and validates arguments", async () => {
    await project();
    expect(await runCli(["add", "inertia", "react", "-y"], { cwd: root })).toBe(0);
    expect(exists("frontend", "app.tsx")).toBe(true);
    expect(await runCli(["add", "views", "react"], { cwd: root })).not.toBe(0);
    expect(await runCli(["add", "graphql"], { cwd: root })).not.toBe(0);
  });

  it("--dry-run shows the changes without keeping them", async () => {
    await project();
    const app = read("src", "app.ts");
    expect(await runCli(["add", "vite", "--dry-run"], { cwd: root })).toBe(0);
    expect(read("src", "app.ts")).toBe(app);
    expect(exists("frontend")).toBe(false);
  });
});
