# Admin dashboard (Megh views + ORM)

A server-rendered admin panel: sign up, log in, a dashboard, and screens to
manage users and roles. Built with Megh views (`.megh.html`), cookie
sessions, the Megh ORM on SQLite, and [Bulma](https://bulma.io) from a CDN, in light and dark themes.
No front-end build step.

## Run it

```bash
npm install
cp .env.example .env   # then set SESSION_SECRET (the file says how)
npm run db:migrate     # creates database.sqlite
npm run db:seed        # roles and demo users
npm run start:dev
```

Open http://localhost:4000. Every demo account's password is `password`:

| Email | Roles | Sees |
|---|---|---|
| `admin@example.com` | Administrator, User | Everything: users, roles and permissions |
| `editor@example.com` | Editor, User | The user list, read-only (`users.view`) |
| `user@example.com` | User | Dashboard and own profile |

New sign-ups get the `user` role. Sessions live in memory, so restarting the
server logs everyone out.

```bash
npm test               # e2e tests against an in-memory database
```

## Routes

| Route | Needs |
|---|---|
| `GET/POST /login`, `GET/POST /register`, `POST /logout` | Nothing (`@Public()`) |
| `GET /dashboard`, `GET/PUT /profile` | A logged-in user |
| `GET /users` | `users.view` (`gate.authorize()` in the handler) |
| `/users/create`, `POST /users` | `users.create` |
| `/users/:id/edit`, `PUT /users/:id` | `users.update` |
| `DELETE /users/:id` | `users.delete`, and not yourself |
| `/roles/**` | `roles.manage` (on the controller) |
| `/permissions/**` | `permissions.manage` (on the controller) |

## Permissions

Users have roles, and roles grant permissions. Routes and views check
permissions, not role names:

```ts
@Authorized({ permissions: ["users.create"] })   // on a route or controller
gate.authorize("users.view");                    // in a handler
```

```html
@can('users.create') <a href="/users/create">New user</a> @endcan
```

- The permissions the code checks are listed in `src/auth/permissions.ts`.
  The seeder writes them to the `permissions` table, and each one is also a
  gate of the same name (`src/auth/gates.ts`). The UI marks them **System**:
  they can be renamed, but their slug can't change and they can't be deleted.
- Admins can add their own permissions on the Permissions page (for example
  `reports.export`, before building that feature) and grant them to roles.
- A role's permissions are the checkboxes on its edit page, grouped by the
  part of the slug before the dot.
- The **Administrator** role has every permission, whatever is ticked, so
  nobody can lock the admins out.
- The logged-in user is loaded with `User.with("roles.permissions")` once per
  request, and `hasPermission()` in `src/auth/current-user.ts` checks it.

## What to look at

| Feature | Where |
|---|---|
| Sessions, login redirect, method override, auth wiring | `src/app.ts` |
| Who is logged in (user id in the session, roles eager-loaded) | `src/auth/session.authentication.ts` |
| The permission list the code checks | `src/auth/permissions.ts` |
| Permission and role checks behind `@Authorized({ permissions, roles })` | `src/auth/role.authorization.ts` |
| Gates for `@can(...)` in views and `gate.authorize()` in code | `src/auth/gates.ts` |
| Login with `session.regenerate()` and `session.intended()` | `src/controllers/auth.controller.ts` |
| Password hashing (scrypt, built into Node) | `src/auth/password.ts` |
| Form validation with DTOs, errors and old input flashed back | `src/forms.ts`, `src/dtos/` |
| Per-request helpers in every view (`auth.user`, `form.error()`) | `src/view-helpers.ts` |
| `belongsToMany` with `sync()` / `attach()` / `detach()`, nested eager loading | `src/models/`, `src/services/user.service.ts`, `role.service.ts` |
| `withCount`, `whereHas`, search, `paginate()` | `src/services/user.service.ts`, `role.service.ts` |
| HTML 403/404 pages for browsers, JSON for APIs | `src/filters/html-error.filter.ts` |
| CSRF check on form posts | `src/middlewares/same-origin.middleware.ts` |
| Layouts, partials, a `<x-field>` component, `@auth`, `@can`, `@session`, `@method` | `views/` |
| Light / dark / system theme, Megh logo colours | `public/css/app.css`, `public/js/app.js`, `views/partials/head.megh.html` |
| Static files (logo, CSS, JS) at `/static/*` | `app.useStaticFiles()` in `src/app.ts` |

## Look and feel

Bulma 1 from a CDN, themed with the Megh logo colours: the cloud blues
(`#016AD3` → `#3AB3F4`) for primary buttons, links and charts, and the
logo's red (`#E40205`) for accents. The layout is a plain admin layout: a
navbar on top, a sidebar on the left (a row of links on phones) and the
content. The components borrow from big storefront UIs: flat bordered cards,
pill buttons, inset inputs with a blue focus ring, compact tables and tags.

The navbar's theme button cycles **System → Light → Dark**. The choice is
kept in `localStorage`, and a small script in `<head>` applies it before the
page paints, so dark mode doesn't flash white. "System" follows the OS
setting. Bulma switches on `<html data-theme>`, and `app.css` defines its own
tokens for both themes.

## Notes

- **Forms and validation.** A JSON API would take `@Body() body: LoginForm`
  and let Megh answer 400. A form wants the page back with messages next to
  the fields, so the controllers take the raw body and call
  `validateForm(LoginForm, body)`, which runs the same DTO decorators. On
  failure, `backWithErrors()` flashes the errors and what was typed
  (never passwords), and redirects to the form.
- **CSRF.** The session cookie is `SameSite=Lax`, so other sites' forms
  don't send it. As a second layer, `SameOriginMiddleware` refuses POSTs whose
  `Origin` (or `Referer`) is another site. The forms don't use `@csrf`: Megh
  renders that token but doesn't verify it yet, and `useMethodOverride()`
  drops the `_token` field before a middleware could check it.
- **Guard rails.** Admins can't delete themselves, remove their own admin role
  or deactivate themselves. The `admin` and `user` roles can't be deleted and
  keep their slugs, because the code looks them up by slug.
- **Production.** Use a Redis session store (`useSession({ redis })`), serve
  over HTTPS, and add rate limiting to `/login`.

## Using it outside this repo

Copy the folder, then in `package.json` replace the `file:` versions of
`@meghjs/core` and `@meghjs/cli` with a published version, and drop the
`baseUrl` / `paths` entries from `tsconfig.json`.
