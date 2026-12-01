# inertia-vue

A small contacts app built with Megh on the server and Vue pages rendered by
the official [Inertia.js](https://inertiajs.com) client. It shows:

- `Results.Inertia()` pages from a controller, with a root view that uses `@vite` and `@inertia`
- `app.useVite()`: the Vite build served at `/build/`, and the Inertia asset version taken from it
- shared props (`appName`, and a per-request `flash` read from the session)
- navigation between pages without a full page reload
- a form whose validation errors are flashed to the session, followed by a
  redirect back to the form
- a `DELETE` link whose `302` reaches the client as `303`
- a partial reload (`Refresh stats`) that runs only the lazy `stats` prop
- asset versioning: open tabs reload after a new build

## Run it

```bash
npm install
npm run start:dev      # http://localhost:4000; also runs the Vite dev server (HMR)
npm run test:e2e       # needs a build: npm run build:frontend
```

Edits in `frontend/` show up in the open page without a reload (hot module
replacement). `npm run build:frontend` makes the production build.

## Layout

| Path                    | What it is                                                     |
| ----------------------- | -------------------------------------------------------------- |
| `src/app.ts`            | `useSession`, `useViews`, `useVite`, `useInertia`, `shareInertia` |
| `src/controllers/`      | Routes returning `Results.Inertia(...)` and redirects          |
| `views/app.megh.html`   | The root view: server template only                            |
| `frontend/app.ts`       | `createInertiaApp()` for Vue                                   |
| `frontend/pages/`       | Page components, named like `Contacts/Index`                   |
| `frontend/css/`         | Styles, imported by `frontend/app.ts`                          |
| `public/build/`         | Vite's output (not committed)                                  |

See the [Inertia.js guide](../../docs/content/advanced/inertia.md) for the
API and the list of supported protocol features.
