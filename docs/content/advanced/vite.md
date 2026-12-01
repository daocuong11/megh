---
title: Vite
description: Browser code in frontend/, built by Vite and loaded in views with @vite.
---

# Vite

<!-- v-pre: the page shows {{ }} template syntax, which Vue would otherwise evaluate. -->

:::: v-pre

Megh serves browser code built by [Vite](https://vite.dev). The code lives in
`frontend/`, Vite builds it into `public/build/`, and `@vite` in a view prints
the tags that load it. [Inertia](/advanced/inertia) apps use the same setup.

## Setup

```sh
npx megh add vite
npm install
```

This adds:

| File | Purpose |
| --- | --- |
| `frontend/app.ts` | An entry: browser code for your pages |
| `frontend/css/app.css` | Styles, imported by the entry |
| `frontend/tsconfig.json` | Editor settings for browser code (the server's `tsconfig.json` covers `src/` only) |
| `vite.config.mts` | Builds `frontend/` into `public/build`, with a manifest |

It also adds `app.useVite()` to `src/app.ts`, `vite` and `@fastify/static` to
`package.json`, and `public/build/` to `.gitignore`. If
`views/layouts/app.megh.html` exists, its `<head>` gets
`@vite('frontend/app.ts')`.

## Folders

| Folder | Holds | Run by |
| --- | --- | --- |
| `src/` | Server TypeScript | Node, compiled by `megh` |
| `views/` | `.megh.html` templates only | Megh's view engine |
| `frontend/` | Browser code: `.ts`, `.css`, `.vue`, `.tsx`, `.svelte` | The browser, built by Vite |
| `public/build/` | Vite's output | Served at `/build/` |

## Loading an entry

```html [views/layouts/app.megh.html]
<head>
  @vite('frontend/app.ts')
</head>
```

`@vite` reads `public/build/.vite/manifest.json` and prints the entry's CSS
(including CSS of the chunks it imports), `modulepreload` links for those
chunks, and the entry's `<script type="module">`. Pass several entries to
load them together: `@vite('frontend/app.ts', 'frontend/admin.ts')`. Every
entry must be listed in `build.rollupOptions.input` in `vite.config.mts`.

`@vite` works in pages, layouts, includes and components. It needs
`app.useVite()`. Rendering fails with a clear error if the build is missing or
the entry isn't in it.

## Development and builds

`megh serve` runs `vite build --watch` alongside the server whenever the
project has a `vite.config` file. Its output is prefixed with `[VITE]`.
Megh reads the manifest again after each rebuild, so the server doesn't
restart for frontend changes. Reload the page to see them. Pass `--no-vite`
to run Vite yourself.

`npm run build` runs `vite build && megh build`, so a deployment ships a
current `public/build`.

Vite's dev server and hot module replacement are not used: pages always
load the built files.

## Options

```ts
app.useVite({ buildDir: "public/build", base: "/build/" });
```

| Option | Default | Meaning |
| --- | --- | --- |
| `buildDir` | `"public/build"` | Vite's `build.outDir` |
| `base` | `"/build/"` | URL the build is served at: Vite's `base` |
| `entry` | none | Entry used by `@vite` with no arguments |
| `serve` | `true` | Serve `buildDir` at `base`. Set `false` when a CDN or proxy serves it |

Keep `buildDir` and `base` in step with `vite.config.mts`.

## Asset version

`useVite()` hashes the manifest, so the version changes with each build.
`useInertia()` uses it as the Inertia asset version unless you pass one.

::::
