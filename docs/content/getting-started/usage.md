---
title: Quick Start
description: Writing your first routes, with a controller or inline, returning responses and running the app.
---

# Quick Start

There are two ways to design your application: `Controller based` and
`Route method based`. They can be mixed in the same app.

## Using a controller

Controllers group related routes and can take dependencies through the
constructor. This is the approach the CLI scaffolds.

::: code-group
```ts [app.ts]
import { Megh } from '@meghjs/core';
import { WelcomeController } from './controllers/welcome.controller';

const app = Megh.createApplication();
app.useControllers([ WelcomeController ]);

app.run();
```

```ts [controllers/welcome.controller.ts]
import { Controller, Get } from '@meghjs/core';

@Controller
export class WelcomeController {

    @Get()
    sayHello(){
        return 'Hello world!.';
    }
}
```
:::

See [Controller](/core-concept/controller) for parameters, REST resources and
error handling.

## Using inline routes

For small apps, register handlers directly on the app with `mapGet`, `mapPost`,
`mapPut`, `mapPatch` and `mapDelete`:

::: code-group
```ts [app.ts]
import { Megh } from '@meghjs/core';

const app = Megh.createApplication();

app.mapGet('/', () => 'Welcome to Megh.');

app.run(); // PORT from the environment, else :4000
```
:::

Handlers receive the request and response, and returning an object sends JSON:

```ts
app.mapGet('/users/:id', (req) => ({ id: req.params.id }));

app.mapPost('/users', (req) => {
  return { created: req.body };
});
```

Inline routes return a chainable object for middleware, authorization and
OpenAPI metadata:

```ts
app.mapGet('/secret', handler)
  .useMiddleware([ApiKeyMiddleware])  // classes (resolved through DI) or instances
  .authorized()                       // like @Authorized(); .authorized('jwt') picks a handler
  .useOpenApi({ tags: ['internal'] });
```

They run the same pipeline as controller routes: middleware, then the
authentication handler (`request.user`), then `.authorized()`. Return
`Results.*` to set the status code; thrown errors go through the
[error handler](/core-concept/error-handling).

## Returning responses

Returning an object or array sends JSON; returning a string sends it as-is.

Set the status code with `@HttpCode`, or return a result that carries one:

```ts
import { Post, Get, HttpCode, Results, HttpResponse } from '@meghjs/core';

@Post('/')
@HttpCode(201)
create(@Body() dto: CreateUserDto) {
  return this.users.create(dto);          // 201 with the user as JSON
}

@Get('/:id')
async findOne(@Param('id') id: number) {
  const user = await this.users.find(id);
  return user ? Results.Ok(user)          // 200 { data: user }
              : Results.NotFound('nope'); // 404 { code, status, message }
}
```

| Result | Status | Body |
|--------|--------|------|
| `Results.Ok(x)` | 200 | `{ data: x }` |
| `Results.Created(x, location?)` | 201 | `{ data: x }`, and `Location` when given |
| `Results.Accepted(x?)` | 202 | `{ data: x }`, or empty |
| `Results.NoContent()` | 204 | empty |
| `Results.Json(x, status?)` | 200 or `status` | `x` as it is, no `{ data }` wrapper |
| `Results.Text(text, status?)` | 200 or `status` | `text/plain` |
| `Results.Html(html, status?)` | 200 or `status` | `text/html` (for templates, use [`Results.View`](/advanced/views)) |
| `Results.Status(code)` | `code` | empty |
| `Results.File(source, options?)` | 200 | a path, Buffer or stream, shown in the browser |
| `Results.Download(source, filename?)` | 200 | a path, Buffer or stream, downloaded |
| `Results.OkStream(stream, { contentType, filename })` | 200 | the stream |
| `Results.Redirect(url, status?)` | 302 (or 301, 303, 307, 308) | empty, `Location: url` |
| `HttpResponse.Created(x)` | 201 | `{ message, data }` |
| `HttpResponse.NoContent()` | 204 | empty |

A returned result's status wins over `@HttpCode`.

### Returning errors

Throwing an exception (`throw new NotFoundException()`) and returning an error
result send the same body: `{ code, status: "Error", message }`, plus
`errors` or `data` when given. Return one when the error is an expected
outcome, not an exception:

```ts
@Post('/')
async register(@Body() dto: RegisterDto) {
  if (await this.users.exists(dto.email)) {
    return Results.Conflict('That email is already registered.');
  }
  return Results.Created(await this.users.create(dto));
}
```

| Result | Status |
|--------|--------|
| `Results.BadRequest(message?, errors?)` | 400 |
| `Results.Unauthorized(message?)` | 401 |
| `Results.Forbidden(message?)` | 403 |
| `Results.NotFound(message?)` | 404 |
| `Results.Conflict(message?)` | 409 |
| `Results.UnprocessableEntity(message?, errors?)` | 422 |
| `Results.TooManyRequests(message?, retryAfter?)` | 429, and `Retry-After` in seconds when given |
| `Results.Error(status, message, data?)` | any 4xx or 5xx |

Each one has a default message, such as `Not Found`.

### Files

`Results.File` shows a file in the browser and `Results.Download` downloads
it. Both take a path, a Buffer or a stream. The content type comes from the
file name, and a path that doesn't exist answers 404:

```ts
@Get('/invoices/:id.pdf')
async invoice(@Param('id') id: string) {
  return Results.File(`storage/invoices/${await this.invoices.fileOf(id)}`);
}

@Get('/export')
async export() {
  return Results.Download(await this.reports.csv(), 'export.csv');
}

@Get('/avatars/:key')
async avatar(@Param('key') key: string) {
  const disk = Storage.disk('s3');
  return Results.File(await disk.getStream(key), { filename: key });
}
```

A path is read as it is, so never build one from request input without
checking it. For files on a [storage disk](/advanced/storage), pass the disk's
stream as above.

### Headers on a result

Every result takes `.header(name, value)` and `.withHeaders({ ... })`:

```ts
return Results.Ok(report)
  .header('Cache-Control', 'no-store')
  .withHeaders({ 'X-Report-Id': report.id });
```

### Redirects and headers

`@Redirect(url, status?)` redirects instead of sending the return value. The
handler can pick another target by returning `{ url, statusCode }`:

```ts
import { Get, Redirect, ResponseHeader, Results } from '@meghjs/core';

@Get('/docs')
@Redirect('https://docs.example.com', 301)
docs() {}

@Get('/latest')
@Redirect('/releases')
latest() {
  return { url: `/releases/${this.releases.latestId()}` }; // 302 there
}

@Get('/me')
me(@AuthUser() user?: User) {
  return user ?? Results.Redirect('/login');
}
```

`@ResponseHeader(name, value)` sets a header on every response from the
route. Stack it for several; a header a returned `Results.*` sets wins:

```ts
@Get('/report')
@ResponseHeader('Cache-Control', 'no-store')
report() { ... }
```

`@Header()` is the parameter decorator that reads a *request* header.

To send an error status, throw an HTTP exception:

```ts
import { HttpExceptions } from '@meghjs/core';

throw HttpExceptions.notFound('User not found');
```

Error responses have the shape `{ code, status: "Error", message, data? }`.
Outside development, 5xx responses hide the message and data. See
[Error Handling](/core-concept/error-handling).

Inline routes don't validate DTOs; use a controller when you need that.

## Running the app

`run` takes an optional port. Without one it uses the `PORT` environment
variable, else `4000`:

```ts
app.run();      // PORT, else :4000
app.run(3000);  // :3000
app.run(3000, { host: '127.0.0.1' });
```

Set `NODE_ENV=development` locally to get detailed errors and pretty logs. An
unset `NODE_ENV` counts as production.

See [Application](/getting-started/application) for the app options, the
`use*` methods, what `run()` does, lifecycle hooks and shutdown.

## Next steps

- [Application](/getting-started/application) — options, lifecycle and shutdown
- [Controller](/core-concept/controller) — routes, parameters, REST resources
- [Middleware](/core-concept/middleware) — request pipeline
- [MeghORM](/advanced/orm) — models, queries, relations and migrations
- [OpenAPI](/microservices/openapi) — API documentation
