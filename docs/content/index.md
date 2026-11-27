---
layout: home

hero:
  name: MEGH
  text: TypeScript-first web framework built on Fastify
  tagline: Decorator-based routing, dependency injection, validation and OpenAPI docs, with minimal boilerplate.
  image:
    src: /megh-logo.svg
    alt: Megh
  actions:
    - theme: brand
      text: Get Started
      link: /getting-started/introduction
    - theme: alt
      text: Moving from Avleon
      link: /getting-started/upgrading-megh
    - theme: alt
      text: GitHub
      link: https://github.com/meghjs/megh

features:
  - title: Decorator-based routing
    details: Controllers, route methods and parameter decorators, with DTOs validated and whitelisted by compiled, class-validator-compatible decorators.
  - title: Secure by default
    details: Deny-by-default authorization, confined file storage and production-safe error responses.
  - title: Batteries included
    details: MeghORM type-safe models and migrations, server-rendered views, events and messaging over Redis or RabbitMQ, queues, scheduling, caching, Socket.IO and structured logging.
  - title: Ready for AI assistants
    details: The Megh MCP server gives Claude Code, Cursor and VS Code the Megh docs, a view of your project and the CLI generators.
    link: /ai/mcp
    linkText: Set it up
---

## Hello, Megh

::: code-group
```ts [welcome.controller.ts]
import { ApiController, Get } from '@meghjs/core';

@ApiController
export class WelcomeController {
  @Get()
  sayHello() {
    return 'Hello, Megh!';
  }
}
```

```ts [app.ts]
import { Megh } from '@meghjs/core';
import { WelcomeController } from './welcome.controller';

const app = Megh.createApplication();
app.useControllers([WelcomeController]);
app.run(); // or app.run(4000)
```
:::
