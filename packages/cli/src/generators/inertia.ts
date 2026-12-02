import fs from "fs";
import path from "path";
import { CliError } from "../errors";
import { log } from "../utils/log";
import { pascalCase, titleCase } from "../utils/names";
import { requireProjectRoot, writeFileSafe } from "../utils/project";
import { renderStub } from "../utils/stubs";

export const INERTIA_FRAMEWORKS = ["vue", "react", "svelte"] as const;
export type InertiaFramework = (typeof INERTIA_FRAMEWORKS)[number];

type FrameworkSetup = {
  /** The Inertia client package; also how an existing project is detected. */
  client: string;
  /** Entry file in frontend/. */
  entry: string;
  /** Page component extension. */
  ext: string;
  pluginImport: string;
  plugin: string;
  /** Extra `types` for frontend/tsconfig.json. */
  extraTypes: string;
  devDependencies: Record<string, string>;
};

export const FRAMEWORKS: Record<InertiaFramework, FrameworkSetup> = {
  vue: {
    client: "@inertiajs/vue3",
    entry: "app.ts",
    ext: ".vue",
    pluginImport: "import vue from '@vitejs/plugin-vue';",
    plugin: "vue()",
    extraTypes: "",
    devDependencies: {
      "@inertiajs/vue3": "^3.11.0",
      "@vitejs/plugin-vue": "^6.0.0",
      vue: "^3.5.0",
    },
  },
  react: {
    client: "@inertiajs/react",
    entry: "app.tsx",
    ext: ".tsx",
    pluginImport: "import react from '@vitejs/plugin-react';",
    plugin: "react()",
    extraTypes: "",
    devDependencies: {
      "@inertiajs/react": "^3.11.0",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "@vitejs/plugin-react": "^6.0.0",
      react: "^19.0.0",
      "react-dom": "^19.0.0",
    },
  },
  svelte: {
    client: "@inertiajs/svelte",
    entry: "app.ts",
    ext: ".svelte",
    pluginImport: "import { svelte } from '@sveltejs/vite-plugin-svelte';",
    plugin: "svelte()",
    extraTypes: ', "svelte"',
    devDependencies: {
      "@inertiajs/svelte": "^3.11.0",
      "@sveltejs/vite-plugin-svelte": "^7.0.0",
      svelte: "^5.46.4",
    },
  },
};

/** Accepts `--inertia` alone (Vue) or `--inertia react`. */
export function parseFramework(value: string | boolean | undefined): InertiaFramework | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true) return "vue";
  const name = value.toLowerCase();
  if (!(INERTIA_FRAMEWORKS as readonly string[]).includes(name)) {
    throw new CliError(`Unknown Inertia framework "${value}". Choose from: ${INERTIA_FRAMEWORKS.join(", ")}.`);
  }
  return name as InertiaFramework;
}

/** The Inertia framework a project uses, from its dependencies. */
export function detectFramework(projectRoot: string): InertiaFramework | undefined {
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  return INERTIA_FRAMEWORKS.find((name) => FRAMEWORKS[name].client in deps);
}

export type MakePageOptions = {
  cwd?: string;
  force?: boolean;
  /** Overrides the framework detected from package.json. */
  framework?: string;
};

/**
 * `megh make:page Users/Show`: a page component in frontend/pages/, rendered
 * with `Results.Inertia('Users/Show', props)`. Names take slashes or dots;
 * each part becomes PascalCase.
 */
export function makePage(name: string, opts: MakePageOptions = {}): string {
  const projectRoot = requireProjectRoot(opts.cwd ?? process.cwd());
  const framework = opts.framework ? parseFramework(opts.framework) : detectFramework(projectRoot);
  if (!framework) {
    throw new CliError(
      "No Inertia client found in package.json. Install @inertiajs/vue3, @inertiajs/react or " +
        "@inertiajs/svelte, or pass --framework.",
    );
  }
  const parts = name
    .replace(/\.(vue|tsx|jsx|svelte)$/, "")
    .split(/[./\\]+/)
    .filter(Boolean)
    .map((p) => pascalCase(p));
  if (!parts.length || parts.some((p) => !p || !/^[A-Za-z]/.test(p))) {
    throw new CliError(`Invalid page name "${name}". Use a name like Users/Show.`);
  }
  if (parts[0] === "Pages") parts.shift();
  if (!parts.length) throw new CliError(`Invalid page name "${name}". Use a name like Users/Show.`);

  const component = parts.join("/");
  const base = parts[parts.length - 1];
  const f = FRAMEWORKS[framework];
  const file = path.join(projectRoot, "frontend", "pages", ...parts) + f.ext;
  const content = renderStub(`inertia/page.${framework}.stub`, {
    Component: component,
    Name: base,
    Title: titleCase(base) || base,
  });
  writeFileSafe(file, content, opts.force);
  log.success(`Page created: ${path.relative(projectRoot, file).split(path.sep).join("/")}`);
  log.info(`  Render it with Results.Inertia('${component}', { ... }).`);
  return file;
}
