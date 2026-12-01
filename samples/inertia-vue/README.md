# inertia-vue

A small contacts app built with Megh on the server and Vue pages rendered by
the official [Inertia.js](https://inertiajs.com) client. It shows:

- `Results.Inertia()` pages from a controller, with a root view that uses `@inertia`
- shared props (`appName`, and a per-request `flash` read from the session)
- navigation between pages without a full page reload
- a form whose validation errors are flashed to the session, followed by a
  redirect back to the form
- a `DELETE` link whose `302` reaches the client as `303`
- a partial reload (`Refresh stats`) that runs only the lazy `stats` prop
- asset versioning from the Vite manifest: open tabs reload after a new build

## Run it

```bash
npm install
npm run build:client   # Vite builds views/app.ts into public/build
npm run start:dev      # http://localhost:4000
npm run test:e2e
```

While working on the frontend, run `npm run watch:client` in a second
terminal. The server reads the manifest when it starts, so restart it to
pick up a new asset version.

## Layout

| Path                           | What it is                                              |
| ------------------------------ | ------------------------------------------------------- |
| `src/app.ts`                   | `useSession`, `useViews`, `useInertia`, `shareInertia`  |
| `src/assets.ts`                | Reads the Vite manifest: asset URLs and the version     |
| `src/controllers/`             | Routes returning `Results.Inertia(...)` and redirects   |
| `views/app.megh.html`          | The root view                                           |
| `views/app.ts`                 | `createInertiaApp()` for Vue                            |
| `views/pages/`                 | Page components, named like `Contacts/Index`            |

See the [Inertia.js guide](../../docs/content/advanced/inertia.md) for the
API and the list of supported protocol features.
