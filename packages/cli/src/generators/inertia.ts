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
  /** Entry file in views/. */
  entry: string;
  /** Page component extension. */
  ext: string;
  pluginImport: string;
  plugin: string;
  /** Extra `types` for views/tsconfig.json. */
  extraTypes: string;
  devDependencies: Record<string, string>;
};

const VITE = { vite: "^8.0.0" };

export const FRAMEWORKS: Record<InertiaFramework, FrameworkSetup> = {
  vue: {
    client: "@inertiajs/vue3",
    entry: "app.ts",
    ext: ".vue",
    pluginImport: "import vue from '@vitejs/plugin-vue';",
    plugin: "vue()",
    extraTypes: "",
    devDependencies: {
      ...VITE,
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
      ...VITE,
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
      ...VITE,
      "@inertiajs/svelte": "^3.11.0",
      "@sveltejs/vite-plugin-svelte": "^7.0.0",
      svelte: "^5.46.4",
    },
  },
};

/** `@fastify/static` serves the Vite build; it matches core's peer range. */
export const INERTIA_DEPENDENCIES: Record<string, string> = { "@fastify/static": "^10.1.2" };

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

/** The files `megh new --inertia` writes, beside the usual project files. */
export function inertiaProjectFiles(framework: InertiaFramework, appTitle: string): Array<[string, string]> {
  const f = FRAMEWORKS[framework];
  return [
    ["src/controllers/home.controller.ts", renderStub("inertia/home.controller.stub", { PageExt: f.ext })],
    ["src/controllers/home.controller.spec.ts", renderStub("inertia/home.controller.spec.stub")],
    ["src/vite.ts", renderStub("inertia/vite-assets.stub", { Entry: `views/${f.entry}` })],
    ["views/app.megh.html", renderStub("inertia/root.view.stub", { AppTitle: appTitle })],
    [`views/${f.entry}`, renderStub(`inertia/app.${framework}.stub`)],
    ["views/app.css", renderStub("inertia/app.css.stub")],
    [`views/pages/Home${f.ext}`, renderStub(`inertia/home.${framework}.stub`)],
    ["views/tsconfig.json", renderStub("inertia/views.tsconfig.stub", { ExtraTypes: f.extraTypes })],
    [
      "vite.config.mts",
      renderStub("inertia/vite.config.stub", { PluginImport: f.pluginImport, Plugin: f.plugin, Entry: f.entry }),
    ],
  ];
}

/** The setup lines `src/app.ts` gets for `--inertia`. */
export function inertiaAppSetup(appTitle: string): { imports: string[]; setup: string } {
  return {
    imports: [`import path from 'path';`, `import { viteAssets } from './vite';`],
    setup:
      `// Sessions carry validation errors and flash messages to the next page.\n` +
      `// The secret comes from SESSION_SECRET in .env.\n` +
      `app.useSession();\n` +
      `// The frontend build (views/ -> public/build) at /build/.\n` +
      `app.useStaticFiles({ root: path.join(process.cwd(), 'public', 'build'), prefix: '/build/' });\n` +
      `// views/app.megh.html is the HTML document for first visits.\n` +
      `app.useViews();\n` +
      `app.getViews().share('vite', viteAssets);\n` +
      `// Results.Inertia('Home', props) renders views/pages/Home with props.\n` +
      `app.useInertia({ version: () => viteAssets()?.version ?? '' });\n` +
      `app.shareInertia('appName', ${JSON.stringify(appTitle).replace(/^"|"$/g, "'")});`,
  };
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
 * `megh make:page Users/Show`: a page component in views/pages/, rendered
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
  const file = path.join(projectRoot, "views", "pages", ...parts) + f.ext;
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
