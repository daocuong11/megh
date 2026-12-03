---
title: Plugins
description: Add features to a Megh app with plugins, write your own, and publish them as packages. With worked examples for maintenance mode, a Redis client and an audit log.
---

# Plugins

A plugin adds a feature to a Megh app: a new `app.use*` method, a service in
the container, lifecycle hooks, health checks, or Fastify hooks that run on
every request. `@meghjs/ai` (`app.useMcp()`, `app.useAgents()`) is a plugin,
and so is the ORM.

Write a plugin when the feature has to hook into the app itself. For code your
routes call, a [service](/core-concept/dependency-injection) is enough, and for
code that runs before some routes, [middleware](/core-concept/middleware) is.

| You want to... | Use |
|---|---|
| Share logic between routes | A service |
| Run code before the routes of one controller | Middleware |
| Add `app.useX()`, run on every request, react to every route, or ship it as a package | A plugin |

## Using a plugin

Install it. Megh finds plugins among the app's dependencies when the app is
created, so there's nothing to register:

```sh
npm install @acme/megh-redis
```

```ts [src/app.ts]
const app = Megh.createApplication();

app.useRedis({ url: process.env.REDIS_URL });
```

`app.getPlugins()` lists the registered plugins, in the order they registered.
To pass plugins yourself, see [Registering plugins explicitly](#registering-plugins-explicitly).

## How a plugin works

A plugin is an object with a `name` and a `register(ctx)` function, made with
`definePlugin`:

```ts
import { definePlugin } from '@meghjs/core';

export default definePlugin({
  name: '@acme/hello',
  register(ctx) {
    ctx.extend('useHello', function (name: string) {
      ctx.onReady(() => ctx.logger.info(`Hello, ${name}`));
      return ctx.app;
    });
  },
});
```

`register(ctx)` runs once, when the app is created. It has to be synchronous,
so the methods it adds exist as soon as `createApplication()` returns. Do async
work, such as connecting to a server, in `ctx.onInit`.

The context gives you:

| Member | Use |
|--------|-----|
| `ctx.extend(name, fn)` | Add `app[name]`. Throws if core or another plugin already defines it. |
| `ctx.container` | The app's container: `get`, `set`, `has` |
| `ctx.onInit` | Run during `app.run()`, before the server listens. Connect here. |
| `ctx.onReady` | Run once the server is listening |
| `ctx.onClose` | Run on shutdown, in reverse order. Disconnect here. |
| `ctx.addHealthCheck(name, check)` | A readiness check, reported by [`GET /ready`](/advanced/health) |
| `ctx.http` | The Fastify instance, for Fastify hooks such as `onRequest`, `onRoute` and `onResponse` |
| `ctx.logger` | A logger tagged with the plugin's name |
| `ctx.app` | The application |

The rest of this page builds three plugins, from a file in your app to a
published package.

## Example: maintenance mode

A plugin doesn't have to be a package. This one lives in the app and turns
every request into a 503 while you migrate the database, except for the paths
you allow.

```ts [src/plugins/maintenance.plugin.ts]
import { definePlugin } from '@meghjs/core';

export type MaintenanceOptions = {
  /** Defaults to MAINTENANCE=true in the environment. */
  enabled?: boolean;
  /** Paths that keep working, and everything under them. */
  allow?: string[];
  /** Seconds, sent as Retry-After. */
  retryAfter?: number;
  message?: string;
};

declare module '@meghjs/core' {
  interface MeghApplication {
    /** Answer 503 to every request except `allow`, while maintenance is on. */
    useMaintenance(options?: MaintenanceOptions): this;
  }
}

export const maintenancePlugin = definePlugin({
  name: 'maintenance',
  register(ctx) {
    let settings: Required<MaintenanceOptions> | undefined;

    // Runs before routing, authentication and body parsing.
    ctx.http.addHook('onRequest', async (request, reply) => {
      if (!settings?.enabled) return;
      const path = request.url.split('?')[0];
      if (settings.allow.some((p) => path === p || path.startsWith(`${p}/`))) return;
      return reply
        .code(503)
        .header('Retry-After', settings.retryAfter)
        .send({ code: 503, status: 'Error', message: settings.message });
    });

    ctx.extend('useMaintenance', function (options: MaintenanceOptions = {}) {
      settings = {
        enabled: options.enabled ?? process.env.MAINTENANCE === 'true',
        allow: options.allow ?? ['/health', '/ready'],
        retryAfter: options.retryAfter ?? 300,
        message: options.message ?? "We're down for maintenance. Back soon.",
      };
      if (settings.enabled) ctx.logger.warn('Maintenance mode is on');
      return ctx.app;
    });
  },
});
```

The app isn't a package that Megh discovers, so pass the plugin to
`createApplication`:

```ts [src/app.ts]
import { Megh } from '@meghjs/core';
import { maintenancePlugin } from './plugins/maintenance.plugin';

const app = Megh.createApplication({ plugins: [maintenancePlugin] });

app.useMaintenance({ allow: ['/health', '/ready', '/admin'] });
```

```sh
MAINTENANCE=true npm start
curl -i localhost:3000/orders   # 503, Retry-After: 300
```

Things to notice:

- The hook is added in `register`, but it does nothing until `useMaintenance()`
  turns it on. Plugins should do nothing until the app asks for them.
- The 503 uses the same body as Megh's errors (`{ code, status, message }`),
  so clients handle it like any other error.
- `declare module '@meghjs/core'` gives `app.useMaintenance()` its types.
  Return `this` from the declared method so calls chain.

## Example: a Redis client package

This plugin connects to Redis when the app starts, makes the client
injectable, reports it in `/ready`, and closes it on shutdown. It's a package,
`@acme/megh-redis`, so any app can install it.

```
megh-redis/
├── src/
│   ├── index.ts     # what apps import: the token and the types
│   ├── token.ts
│   └── plugin.ts    # what Megh loads
└── package.json
```

The client is a value, not a class, so services inject it with a
[`Token`](/core-concept/dependency-injection#tokens):

```ts [src/token.ts]
import { Token } from '@meghjs/core';
import type { createClient } from 'redis';

export type RedisClient = ReturnType<typeof createClient>;

/** Inject with @Inject(REDIS). */
export const REDIS = new Token<RedisClient>('REDIS');
```

```ts [src/plugin.ts]
import { definePlugin } from '@meghjs/core';
import { createClient } from 'redis';
import { REDIS } from './token';

export type RedisOptions = {
  /** Defaults to REDIS_URL, else redis://localhost:6379. */
  url?: string;
};

declare module '@meghjs/core' {
  interface MeghApplication {
    /** Connect to Redis on start, and make the client injectable as REDIS. */
    useRedis(options?: RedisOptions): this;
  }
}

export default definePlugin({
  name: '@acme/megh-redis',
  register(ctx) {
    ctx.extend('useRedis', function (options: RedisOptions = {}) {
      const client = createClient({
        url: options.url ?? process.env.REDIS_URL ?? 'redis://localhost:6379',
      });
      client.on('error', (err) => ctx.logger.error({ err }, 'Redis error'));

      // Set now, so services can be built before the app starts.
      ctx.container.set(REDIS, client);

      ctx.onInit(async () => {
        await client.connect();
        ctx.logger.info('Connected to Redis');
      });
      ctx.addHealthCheck('redis', () => client.ping());
      ctx.onClose(() => client.close());
      return ctx.app;
    });
  },
});
```

```ts [src/index.ts]
export { REDIS, type RedisClient } from './token';
export type { RedisOptions } from './plugin';
```

`megh.plugin` in `package.json` tells Megh where the plugin is:

```json [package.json]
{
  "name": "@acme/megh-redis",
  "version": "1.0.0",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "exports": {
    ".": "./dist/index.js",
    "./plugin": "./dist/plugin.js"
  },
  "megh": { "plugin": "./dist/plugin.js" },
  "dependencies": { "redis": "^6.0.0" },
  "peerDependencies": { "@meghjs/core": "^0.8.0" }
}
```

List `@meghjs/core` as a **peer dependency**, not a dependency. The plugin then
uses the app's copy of core, and so the app's container. With its own copy,
the token it sets would be in a container the app never reads.

In an app, install it, call `useRedis()`, and inject the client:

```ts [src/app.ts]
app.useRedis();
```

```ts [src/services/visit-counter.service.ts]
import { AppService, Inject } from '@meghjs/core';
import { REDIS, type RedisClient } from '@acme/megh-redis';

@AppService
export class VisitCounter {
  constructor(@Inject(REDIS) private readonly redis: RedisClient) {}

  hit(page: string) {
    return this.redis.incr(`visits:${page}`);
  }
}
```

`GET /ready` now includes `redis`, and the app answers 503 there while Redis
is down, so a load balancer stops sending it traffic.

## Example: an audit log for chosen routes

A plugin can see every route as it's registered. This one adds an `@Audited`
decorator and records who called those routes, with what result. It shows how
a plugin reads route metadata with `getRouteDescriptor`, and how it lets the
app choose where entries go.

```ts [src/audit.ts]
import 'reflect-metadata';
import { Token } from '@meghjs/core';

export type AuditEntry = {
  action: string;
  userId: string | null;
  status: number;
  requestId: string;
  durationMs: number;
  at: Date;
};

/** Where entries go: a table, a queue, a log service. */
export interface AuditSink {
  write(entry: AuditEntry): Promise<void>;
}

export const AUDIT_SINK = new Token<AuditSink>('AUDIT_SINK');
export const AUDITED = Symbol.for('acme:audited');

/** Record each call of this route as `action`. */
export function Audited(action: string): MethodDecorator {
  return (target, key) => Reflect.defineMetadata(AUDITED, action, target, key);
}
```

```ts [src/plugin.ts]
import { definePlugin, getRouteDescriptor } from '@meghjs/core';
import { AUDITED, AUDIT_SINK, type AuditEntry, type AuditSink } from './audit';

declare module '@meghjs/core' {
  interface MeghApplication {
    /** Record @Audited routes. Without a sink, entries are logged. */
    useAudit(options?: { sink?: AuditSink }): this;
  }
}

export default definePlugin({
  name: '@acme/megh-audit',
  register(ctx) {
    // "POST /orders/:id/refund" → "order.refund"
    const actions = new Map<string, string>();

    // Called for every route, as the app registers it.
    ctx.http.addHook('onRoute', (route) => {
      const descriptor = getRouteDescriptor(route); // undefined for mapGet() routes
      if (!descriptor) return;
      const action = Reflect.getMetadata(
        AUDITED,
        descriptor.controller.prototype,
        descriptor.handler,
      );
      if (!action) return;
      for (const method of [route.method].flat()) {
        actions.set(`${method} ${route.url}`, action);
      }
    });

    // Called after each response is sent, so it never slows the response down.
    ctx.http.addHook('onResponse', async (request, reply) => {
      const action = actions.get(`${request.method} ${request.routeOptions.url}`);
      if (!action || !ctx.container.has(AUDIT_SINK)) return;
      const user = (request as { user?: { id?: string } }).user;
      const entry: AuditEntry = {
        action,
        userId: user?.id ?? null,
        status: reply.statusCode,
        requestId: request.id,
        durationMs: Math.round(reply.elapsedTime),
        at: new Date(),
      };
      try {
        await ctx.container.get(AUDIT_SINK).write(entry);
      } catch (err) {
        // A failed audit write mustn't break the app; log it instead.
        ctx.logger.error({ err, action }, 'Could not write the audit entry');
      }
    });

    ctx.extend('useAudit', function (options: { sink?: AuditSink } = {}) {
      ctx.container.set(
        AUDIT_SINK,
        options.sink ?? {
          async write(entry) {
            ctx.logger.info({ audit: entry }, entry.action);
          },
        },
      );
      return ctx.app;
    });
  },
});
```

The app marks the routes and decides where entries go. Here they go to a
Megh ORM model:

```ts [src/controllers/orders.controller.ts]
import { Controller, Post, Param, Authorized } from '@meghjs/core';
import { Audited } from '@acme/megh-audit';

@Controller('/orders')
export class OrdersController {
  @Post('/:id/refund')
  @Authorized()
  @Audited('order.refund')
  refund(@Param('id') id: string) {
    return this.orders.refund(id);
  }
}
```

```ts [src/app.ts]
import { AuditLog } from './models/audit-log.model';

app.useAudit({
  sink: { write: (entry) => AuditLog.create(entry).then(() => undefined) },
});
```

`request.user` is the user from [`useAuthentication()`](/core-concept/authentication),
so the entry says who refunded the order, even when the refund was refused
(`status: 403`).

## Plugins that need other plugins

If a plugin needs another one to register first, name it in `dependsOn`. Megh
registers plugins in dependency order, and `createApplication()` throws when
one isn't installed:

```ts
definePlugin({
  name: '@acme/megh-rate-counter',
  dependsOn: ['@acme/megh-redis'],
  register(ctx) {
    // @acme/megh-redis has registered, so app.useRedis exists.
  },
});
```

## Testing a plugin

Pass the plugin explicitly, turn off discovery so other installed plugins stay
out, and send requests with [`MeghTest.from`](/advanced/testing):

```ts [tests/maintenance.test.ts]
import { Megh, MeghTest } from '@meghjs/core';
import { maintenancePlugin } from '../src/plugins/maintenance.plugin';
import { OrdersController } from '../src/controllers/orders.controller';

it('answers 503 during maintenance, except /health', async () => {
  const app = Megh.createApplication({
    plugins: [maintenancePlugin],
    autoloadPlugins: false,
  });
  app.useMaintenance({ enabled: true });
  app.useControllers([OrdersController]);

  const http = MeghTest.from(app);
  expect((await http.get('/orders')).statusCode).toBe(503);
  expect((await http.get('/health')).statusCode).not.toBe(503);
});
```

For a plugin that connects to something, test it against the real service in
a container, or pass a fake through its options (like the audit `sink`).

## Guidelines

- **Name it after its npm package**, such as `@acme/megh-redis`. Names have to
  be unique among an app's plugins.
- **Keep `register` synchronous and quiet.** Add methods and hooks there, and
  wait for `app.use*()` before doing anything. Connect in `onInit`, never at
  import time.
- **Close what you open** in `onClose`, so tests and graceful shutdown don't
  hang.
- **Don't throw while handling a request** for something that isn't the
  request's fault, such as a failed audit write. Log it with `ctx.logger`.
- **Answer errors with Megh's body**, `{ code, status: "Error", message }`.
- **Type your methods** with `declare module '@meghjs/core'`, and return `this`.
- **Use `@meghjs/core` as a peer dependency** that matches the Megh versions
  you support, such as `^0.8.0`.

## Registering plugins explicitly

Discovery reads the app's `package.json`, which a bundled app doesn't have at
runtime. Pass plugins yourself in that case, for plugins that live in the app,
and in tests:

```ts
import redis from '@acme/megh-redis/plugin';
import { maintenancePlugin } from './plugins/maintenance.plugin';

const app = Megh.createApplication({
  plugins: [redis, maintenancePlugin],
  autoloadPlugins: false, // optional: skip discovery
});
```

An explicit plugin replaces a discovered one with the same name.
