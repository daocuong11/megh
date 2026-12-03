import { Node, SyntaxKind } from "ts-morph";
import type {
  CallExpression,
  ClassDeclaration,
  MethodDeclaration,
  ObjectLiteralExpression,
  SourceFile,
} from "ts-morph";
import {
  addSpecifierAfter,
  CoreImports,
  coreImports,
  decoratorCallee,
  importsCore,
  isCoreRef,
  prop,
  quoteLike,
  referencesTo,
  removeSpecifier,
  renameCoreImport,
  stringValue,
  unwrap,
} from "../ast";
import type { Codemod, FileContext } from "../codemod";

/**
 * Codemods for 0.8.0. Each one follows a section of the upgrade guide
 * (docs/content/getting-started/upgrading-next.md, which becomes the 0.8
 * guide at release).
 */

export const GUIDE_080 = "https://meghjs.github.io/next/getting-started/upgrading-next";

const ROUTE_DECORATORS = ["Get", "Post", "Put", "Delete", "Patch", "Options", "All", "Route"];
/** `Results` that render a page: they need a web `@Controller`. */
const VIEW_RESULTS = ["View", "Inertia"];
/** `Results` that are fine in both kinds of controller. */
const NEUTRAL_RESULTS = ["Redirect", "NoContent", "OkStream", "NotFound"];

/** `Results.<name>(...)` with `Results` from `@meghjs/core` (also `megh.Results.<name>`). */
function resultsCall(node: Node, imports: CoreImports): string | null {
  if (!Node.isCallExpression(node)) return null;
  const callee = node.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) return null;
  return isCoreRef(callee.getExpression(), "Results", imports) ? callee.getName() : null;
}

function isRouteMethod(method: MethodDeclaration, imports: CoreImports): boolean {
  return method.getDecorators().some((d) => ROUTE_DECORATORS.some((n) => isCoreRef(decoratorCallee(d), n, imports)));
}

function rendersView(method: MethodDeclaration, imports: CoreImports): boolean {
  return method
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .some((call) => VIEW_RESULTS.includes(resultsCall(call, imports) ?? ""));
}

/** True when the method returns something other than a redirect, status result or nothing: JSON. */
function returnsJson(method: MethodDeclaration, imports: CoreImports): boolean {
  const neutral = (expr: Node): boolean => {
    const e = unwrap(expr);
    if (Node.isConditionalExpression(e)) return neutral(e.getWhenTrue()) && neutral(e.getWhenFalse());
    return NEUTRAL_RESULTS.includes(resultsCall(e, imports) ?? "");
  };
  return method.getDescendantsOfKind(SyntaxKind.ReturnStatement).some((ret) => {
    const owner = ret.getFirstAncestor((a) => Node.isFunctionLikeDeclaration(a) || Node.isArrowFunction(a));
    if (owner !== method) return false;
    const expr = ret.getExpression();
    return expr !== undefined && !neutral(expr);
  });
}

/** True when `Controller` in this file means something other than Megh's. */
function controllerTaken(sf: SourceFile, imports: CoreImports): boolean {
  if (imports.named.has("Controller")) return imports.named.get("Controller") !== "Controller";
  const imported = sf
    .getImportDeclarations()
    .some(
      (d) =>
        d.getDefaultImport()?.getText() === "Controller" ||
        d.getNamespaceImport()?.getText() === "Controller" ||
        d.getNamedImports().some((s) => (s.getAliasNode() ?? s.getNameNode()).getText() === "Controller"),
    );
  return imported || sf.getDescendantsOfKind(SyntaxKind.ClassDeclaration).some((c) => c.getName() === "Controller");
}

const webController: Codemod = {
  id: "web-controller",
  version: "0.8.0",
  title: "@ApiController that renders views or Inertia pages → @Controller",
  guide: `${GUIDE_080}#views-and-inertia-need-controller`,
  transform(sf, ctx) {
    const imports = coreImports(sf);
    const candidates: { cls: ClassDeclaration; callee: Node; decorator: Node }[] = [];
    for (const cls of sf.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
      const decorator = cls.getDecorators().find((d) => isCoreRef(decoratorCallee(d), "ApiController", imports));
      if (!decorator) continue;
      const methods = cls.getMethods();
      const views = methods.filter((m) => rendersView(m, imports));
      if (!views.length) continue;
      const json = methods.filter((m) => !views.includes(m) && isRouteMethod(m, imports) && returnsJson(m, imports));
      const name = cls.getName() ?? "This class";
      if (json.length) {
        ctx.manual(
          decorator,
          `${name} has views (${views.map((m) => m.getName()).join(", ")}) and JSON routes ` +
            `(${json.map((m) => m.getName()).join(", ")}). Move the views to a class with @Controller; ` +
            `@ApiController answers JSON only.`,
        );
        continue;
      }
      candidates.push({ cls, callee: decoratorCallee(decorator), decorator });
    }
    if (!candidates.length) return;

    const named = candidates.filter((c) => Node.isIdentifier(c.callee));
    const aliased = named.filter((c) => c.callee.getText() !== "ApiController");
    if (aliased.length || (named.length && controllerTaken(sf, imports))) {
      for (const c of named) {
        ctx.manual(
          c.decorator,
          `${c.cls.getName() ?? "This class"} renders views: change @${c.callee.getText()} to Megh's @Controller ` +
            `(this file imports ApiController under another name, or already uses the name Controller).`,
        );
      }
      return;
    }

    for (const c of candidates) {
      ctx.replace(Node.isPropertyAccessExpression(c.callee) ? c.callee.getNameNode() : c.callee, "Controller");
    }
    const spec = imports.specifiers.get("ApiController");
    if (!named.length || !spec) return;
    const remaining = referencesTo(sf, "ApiController").length - named.length;
    const hasController = imports.named.get("Controller") === "Controller";
    if (remaining > 0) {
      if (!hasController) addSpecifierAfter(spec, "Controller", ctx);
    } else if (hasController) removeSpecifier(spec, ctx);
    else ctx.replace(spec.getNameNode(), "Controller");
  },
};

// ── Queues ──────────────────────────────────────────────────────────────────

type QueueOptions = { obj: ObjectLiteralExpression; kind: "queue" | "worker" | "mail" };

/**
 * The option objects of queues in a file: `@Queue({...})`, `@MeghWorker({...})`
 * and the `queue` of `app.useMail({ queue: {...} })`. A config that isn't an
 * object literal is reported, because what it holds can't be seen here.
 */
function queueOptions(sf: SourceFile, ctx: FileContext, report: boolean): QueueOptions[] {
  const imports = coreImports(sf);
  const out: QueueOptions[] = [];
  for (const d of sf.getDescendantsOfKind(SyntaxKind.Decorator)) {
    const callee = decoratorCallee(d);
    const kind = isCoreRef(callee, "Queue", imports) ? "queue" : isCoreRef(callee, "MeghWorker", imports) ? "worker" : null;
    const call = d.getExpression();
    if (!kind || !Node.isCallExpression(call)) continue;
    const arg = call.getArguments()[0];
    if (arg && Node.isObjectLiteralExpression(arg)) out.push({ obj: arg, kind });
    else if (arg && report) {
      ctx.manual(d, `Check this @${callee.getText()} config: driver, adapter and connection changed in 0.8.0.`);
    }
  }
  if (importsCore(sf)) {
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "useMail") continue;
      const arg = call.getArguments()[0];
      if (!arg || !Node.isObjectLiteralExpression(arg)) continue;
      const queue = prop(arg, "queue")?.getInitializer();
      if (queue && Node.isObjectLiteralExpression(queue)) out.push({ obj: queue, kind: "mail" });
    }
  }
  return out;
}

const DRIVERS: Record<string, string[]> = {
  bullmq: ["redis"],
  memory: ["memory"],
  sync: ["memory", "sync"],
};

/** `transport: 'redis'` (and `, sync: true`) for a driver name, quoted like `like`. */
function transportFor(driver: string, like: Node): string {
  const [transport, sync] = DRIVERS[driver];
  return `transport: ${quoteLike(like, transport)}${sync ? ", sync: true" : ""}`;
}

/** Map `setQueueDriver(...)` / `resolveQueueDriver(...)` arguments, or null when not exact. */
function driverCallArgs(call: CallExpression, allowSync: boolean): string | null {
  const args = call.getArguments();
  if (args.length === 0) return "";
  if (args.length > 1) return null;
  const arg = args[0];
  if (Node.isIdentifier(arg) && arg.getText() === "undefined") return "undefined";
  const value = stringValue(arg);
  if (!value || !DRIVERS[value]) return null;
  if (value === "sync") return allowSync ? `${quoteLike(arg, "memory")}, { sync: true }` : null;
  return quoteLike(arg, DRIVERS[value][0]);
}

/** Rename a function imported from core whose calls take a driver, mapping the arguments. */
function renameDriverFunction(sf: SourceFile, ctx: FileContext, from: string, to: string, allowSync: boolean) {
  const imports = coreImports(sf);
  const local = [...imports.named].find(([, exported]) => exported === from)?.[0];
  const uses: Node[] = local ? referencesTo(sf, local) : [];
  for (const access of sf.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (isCoreRef(access, from, imports)) uses.push(access);
  }
  if (!uses.length) return;
  const edits: { node: Node; text: string }[] = [];
  const bad: Node[] = [];
  for (const use of uses) {
    const call = use.getParent();
    if (!call || !Node.isCallExpression(call) || call.getExpression() !== use) {
      bad.push(use);
      continue;
    }
    const parent = call.getParent();
    if (!allowSync && parent && (Node.isBinaryExpression(parent) || Node.isSwitchStatement(parent))) {
      bad.push(use); // the result changes too: 'bullmq' is now 'redis'
      continue;
    }
    const args = driverCallArgs(call, allowSync);
    if (args === null) bad.push(use);
    else if (call.getArguments().length) edits.push({ node: call.getArguments()[0], text: args });
  }
  if (bad.length) {
    for (const node of bad) {
      ctx.manual(node, `${from}() is now ${to}(): bullmq → 'redis', sync → 'memory' with { sync: true }.`);
    }
    return;
  }
  for (const e of edits) ctx.replace(e.node, e.text);
  renameCoreImport(sf, ctx, from, to);
}

const queueTransport: Codemod = {
  id: "queue-transport",
  version: "0.8.0",
  title: "Queue driver → transport",
  guide: `${GUIDE_080}#driver-is-now-transport`,
  transform(sf, ctx) {
    for (const { obj } of queueOptions(sf, ctx, true)) {
      const p = obj.getProperty("driver");
      if (!p) continue;
      const assignment = prop(obj, "driver");
      const value = stringValue(assignment?.getInitializer());
      if (!assignment || !value || !DRIVERS[value]) {
        ctx.manual(p, "`driver` is now `transport`: bullmq → 'redis', memory → 'memory', sync → 'memory' with sync: true.");
      } else if (obj.getProperty("transport") || (value === "sync" && obj.getProperty("sync"))) {
        ctx.manual(p, "Remove `driver`: queues take `transport` now, and this config already sets it.");
      } else {
        ctx.replace(assignment, transportFor(value, assignment.getInitializer()!));
      }
    }

    renameDriverFunction(sf, ctx, "setQueueDriver", "setQueueTransport", true);
    renameDriverFunction(sf, ctx, "resolveQueueDriver", "resolveQueueTransport", false);
    renameCoreImport(sf, ctx, "QueueDriver", "TransportName");

    for (const node of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (node.getText() === "MEGH_QUEUE_DRIVER") {
        ctx.manual(node, "MEGH_QUEUE_DRIVER is ignored now: use MEGH_QUEUE_TRANSPORT (redis or memory).");
      }
    }
    for (const node of sf.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
      if (node.getLiteralValue() === "MEGH_QUEUE_DRIVER") {
        ctx.manual(node, "MEGH_QUEUE_DRIVER is ignored now: use MEGH_QUEUE_TRANSPORT (redis or memory).");
      }
    }

    // Subclasses of MeghQueue that pass the old positional arguments.
    const imports = coreImports(sf);
    for (const cls of sf.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
      const base = cls.getHeritageClauseByKind(SyntaxKind.ExtendsKeyword)?.getTypeNodes()[0]?.getExpression();
      if (!base || !isCoreRef(base, "MeghQueue", imports)) continue;
      for (const call of cls.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        if (call.getExpression().getKind() === SyntaxKind.SuperKeyword && call.getArguments().length > 1) {
          ctx.manual(
            call,
            "MeghQueue's constructor takes (name, options) now: super('email', { transport, redis, worker: { concurrency } }).",
          );
        }
      }
    }
    for (const expr of sf.getDescendantsOfKind(SyntaxKind.NewExpression)) {
      if (isCoreRef(expr.getExpression(), "MeghQueue", imports) && (expr.getArguments().length ?? 0) > 1) {
        ctx.manual(expr, "MeghQueue's constructor takes (name, options) now: new MeghQueue('email', { transport, redis }).");
      }
    }
  },
};

const ENV_LINE = /^(\s*(?:export\s+)?)MEGH_QUEUE_DRIVER(\s*=\s*)(["']?)([^"'#\s]*)\3(.*)$/;

const queueEnv: Codemod = {
  id: "queue-env",
  version: "0.8.0",
  title: "MEGH_QUEUE_DRIVER → MEGH_QUEUE_TRANSPORT in .env files",
  guide: `${GUIDE_080}#driver-is-now-transport`,
  text: {
    match: (rel) => /^\.env(\..+)?$/.test(rel),
    transform(text, manual) {
      const lines = text.split("\n");
      const hasTransport = lines.some((l) => /^\s*(?:export\s+)?MEGH_QUEUE_TRANSPORT\s*=/.test(l));
      return lines
        .map((line, i) => {
          const m = ENV_LINE.exec(line.replace(/\r$/, ""));
          if (!m) return line;
          const [, lead, eq, quote, value, rest] = m;
          const transport = { bullmq: "redis", memory: "memory" }[value];
          if (!transport || hasTransport) {
            manual(
              i + 1,
              hasTransport
                ? "MEGH_QUEUE_DRIVER is ignored now: remove it (MEGH_QUEUE_TRANSPORT is set)."
                : value === "sync"
                  ? "MEGH_QUEUE_DRIVER=sync has no environment equivalent: call setQueueTransport('memory', { sync: true }) in your test setup."
                  : `MEGH_QUEUE_DRIVER=${value} is ignored now: set MEGH_QUEUE_TRANSPORT.`,
            );
            return line;
          }
          const cr = line.endsWith("\r") ? "\r" : "";
          return `${lead}MEGH_QUEUE_TRANSPORT${eq}${quote}${transport}${quote}${rest}${cr}`;
        })
        .join("\n");
    },
  },
};

/** Connection keys BullMQ's (ioredis) and Megh's Redis options share with the same meaning. */
const SHARED_REDIS_KEYS = new Set(["host", "port", "username", "password", "db"]);

/** True when `node` is an object literal that only sets shared Redis keys. */
function plainConnection(node: Node | undefined): boolean {
  if (!node || !Node.isObjectLiteralExpression(node)) return false;
  return node
    .getProperties()
    .every(
      (p) => (Node.isPropertyAssignment(p) || Node.isShorthandPropertyAssignment(p)) && SHARED_REDIS_KEYS.has(p.getName()),
    );
}

const queueRedis: Codemod = {
  id: "queue-redis",
  version: "0.8.0",
  title: "Queue adapter / connection → redis",
  guide: `${GUIDE_080}#adapter-and-connection-are-now-redis`,
  transform(sf, ctx) {
    for (const { obj, kind } of queueOptions(sf, ctx, false)) {
      const where = kind === "mail" ? "useMail({ queue })" : kind === "queue" ? "@Queue" : "@MeghWorker";
      const hasRedis = obj.getProperty("redis") !== undefined;
      const adapter = obj.getProperty("adapter");
      if (adapter) {
        const init = prop(obj, "adapter")?.getInitializer();
        const connection = init && Node.isObjectLiteralExpression(init) ? prop(init, "connection") : undefined;
        const exact =
          !hasRedis &&
          init &&
          Node.isObjectLiteralExpression(init) &&
          init.getProperties().length === 1 &&
          connection &&
          plainConnection(connection.getInitializer());
        if (exact) ctx.replace(adapter, `redis: ${connection!.getInitializer()!.getText()}`);
        else {
          ctx.manual(
            adapter,
            `${where} takes Megh's Redis options as \`redis\` ({ url, host, port, username, password, db, tls, prefix }) instead of \`adapter\`.`,
          );
        }
      }
      if (kind !== "worker") continue;
      const connection = obj.getProperty("connection");
      if (connection) {
        const init = prop(obj, "connection")?.getInitializer();
        if (!hasRedis && !adapter && plainConnection(init)) ctx.replace(connection, `redis: ${init!.getText()}`);
        else ctx.manual(connection, "@MeghWorker takes `redis` ({ url, host, port, ... }) instead of `connection`.");
      }
      const options = obj.getProperty("options");
      if (options) {
        ctx.manual(options, "@MeghWorker no longer takes BullMQ worker `options`; set `concurrency` on the worker.");
      }
    }
  },
};

const jobOptions: Codemod = {
  id: "job-options",
  version: "0.8.0",
  title: "JobsOptions → JobOptions",
  guide: `${GUIDE_080}#megh-s-own-job-types`,
  transform(sf, ctx) {
    renameCoreImport(sf, ctx, "JobsOptions", "JobOptions");
  },
};

const queueApi: Codemod = {
  id: "queue-api",
  version: "0.8.0",
  title: "getQueue(), getWorker() and attemptsMade",
  guide: `${GUIDE_080}#getqueue-and-getworker-are-gone`,
  transform(sf, ctx) {
    if (!importsCore(sf)) return;
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee) || call.getArguments().length) continue;
      if (callee.getName() === "getQueue") {
        ctx.manual(call, "getQueue() is gone: use raw() for BullMQ's Queue (outside Megh's compatibility promise).");
      } else if (callee.getName() === "getWorker") {
        ctx.manual(call, "getWorker() is gone: use hasWorker() on a queue, or isRunning() on a MeghWorkerBase.");
      }
    }
    const imports = coreImports(sf);
    for (const cls of sf.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
      const base = cls.getHeritageClauseByKind(SyntaxKind.ExtendsKeyword)?.getTypeNodes()[0]?.getExpression();
      if (!base || !isCoreRef(base, "MeghWorkerBase", imports)) continue;
      for (const access of cls.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        if (access.getExpression().getKind() === SyntaxKind.ThisKeyword && access.getName() === "worker") {
          ctx.manual(access, "this.worker is gone from MeghWorkerBase, with no replacement.");
        }
      }
    }
    for (const access of sf.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
      if (access.getName() !== "attemptsMade" || !Node.isBinaryExpression(access.getParent())) continue;
      ctx.manual(
        access,
        "attemptsMade now counts the current attempt (1 on the first run): check this comparison.",
        { guide: `${GUIDE_080}#attemptsmade-counts-the-current-attempt` },
      );
    }
  },
};

// ── Redis clients: cache and rate limits ────────────────────────────────────

/** `new Redis(url)` from ioredis → `{ url }`, when the one argument is clearly a URL. */
function urlOf(node: Node | undefined, ioredis: Set<string>): string | null {
  if (!node || !Node.isNewExpression(node)) return null;
  const callee = node.getExpression();
  if (!Node.isIdentifier(callee) || !ioredis.has(callee.getText())) return null;
  const args = node.getArguments();
  if (args.length !== 1) return null;
  let arg: Node = args[0];
  if (Node.isNonNullExpression(arg)) arg = arg.getExpression();
  const env =
    Node.isPropertyAccessExpression(arg) &&
    Node.isPropertyAccessExpression(arg.getExpression()) &&
    arg.getExpression().getText() === "process.env";
  if (stringValue(arg) === undefined && !Node.isTemplateExpression(arg) && !env) return null;
  return `{ url: ${arg.getText()} }`;
}

function isIoredisClient(node: Node | undefined, ioredis: Set<string>): boolean {
  return !!node && Node.isNewExpression(node) && ioredis.has(node.getExpression().getText());
}

const redisClients: Codemod = {
  id: "redis-options",
  version: "0.8.0",
  title: "Redis cache and rate limits take connection options",
  guide: `${GUIDE_080}#cache-redisoptions-is-now-redis`,
  transform(sf, ctx) {
    if (!importsCore(sf)) return;
    const imports = coreImports(sf);
    const ioredisDecls = sf.getImportDeclarations().filter((d) => d.getModuleSpecifierValue() === "ioredis");
    const ioredis = new Set<string>();
    for (const d of ioredisDecls) {
      const def = d.getDefaultImport();
      if (def) ioredis.add(def.getText());
      for (const s of d.getNamedImports()) {
        if (["Redis", "default"].includes(s.getNameNode().getText())) ioredis.add((s.getAliasNode() ?? s.getNameNode()).getText());
      }
    }
    const rateLimitGuide = `${GUIDE_080}#rate-limits-redis-takes-connection-options`;
    let converted = 0;
    const client = (node: Node, where: string, guide?: string) => {
      const url = urlOf(node, ioredis);
      if (url) {
        ctx.replace(node, url);
        converted++;
      } else if (isIoredisClient(node, ioredis)) {
        ctx.manual(node, `${where} takes Redis connection options ({ url, host, port, ... }) instead of an ioredis client.`, {
          guide,
        });
      }
    };

    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee)) continue;
      const name = callee.getName();
      const arg = call.getArguments()[0];
      if (!["useCache", "useRateLimit"].includes(name) || !arg || !Node.isObjectLiteralExpression(arg)) continue;
      const redis = prop(arg, "redis");
      if (redis) client(redis.getInitializer()!, `${name}()`, name === "useRateLimit" ? rateLimitGuide : undefined);
      if (name !== "useCache") continue;
      const legacy = arg.getProperty("redisOptions");
      if (!legacy) continue;
      const init = prop(arg, "redisOptions")?.getInitializer();
      if (!redis && plainConnection(init)) ctx.replace(legacy, `redis: ${init!.getText()}`);
      else ctx.manual(legacy, "useCache() takes `redis` ({ url, host, port, ... }) instead of `redisOptions`.");
    }
    for (const expr of sf.getDescendantsOfKind(SyntaxKind.NewExpression)) {
      const callee = expr.getExpression();
      const first = expr.getArguments()[0];
      if (isCoreRef(callee, "CacheManager", imports) && first && Node.isObjectLiteralExpression(first)) {
        const redis = prop(first, "redis");
        if (redis) client(redis.getInitializer()!, "CacheManager");
      } else if (isCoreRef(callee, "RedisRateLimitStore", imports) && first) {
        client(first, "RedisRateLimitStore", rateLimitGuide);
      }
    }
    if (imports.specifiers.has("RedisEvalClient")) {
      ctx.manual(imports.specifiers.get("RedisEvalClient")!, "RedisEvalClient is gone.", { guide: rateLimitGuide });
    }

    // Drop `import Redis from "ioredis"` once nothing uses it.
    if (converted && ioredisDecls.length === 1) {
      const decl = ioredisDecls[0];
      const names = [...ioredis];
      const others = decl.getNamedImports().length + (decl.getDefaultImport() ? 1 : 0) + (decl.getNamespaceImport() ? 1 : 0);
      const uses = names.reduce((n, local) => n + referencesTo(sf, local).length, 0);
      if (others === names.length && uses === converted) {
        const text = sf.getFullText();
        let end = decl.getEnd();
        if (text.startsWith("\r\n", end)) end += 2;
        else if (text[end] === "\n") end += 1;
        ctx.edit(decl.getStart(), end, "");
      }
    }
  },
};

const broadcast: Codemod = {
  id: "broadcast",
  version: "0.8.0",
  title: "Kafka and RabbitMQ broadcast",
  guide: `${GUIDE_080}#events-kafka-and-rabbitmq-broadcast`,
  transform(sf, ctx) {
    if (!importsCore(sf)) return;
    for (const p of sf.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
      if (p.getName() !== "broadcast") continue;
      const init = p.getInitializer();
      if (!init || !Node.isObjectLiteralExpression(init)) continue;
      const type = stringValue(prop(init, "type")?.getInitializer());
      if (type === "kafka" || type === "rabbitmq") {
        ctx.manual(p, `broadcast type '${type}' isn't supported: use @DistributedEvent with the rabbitmq or redis messaging transport.`);
      }
    }
  },
};

/** Project-wide checks that point at a guide section without a single spot to fix. */
const coreSources = (sources: Map<string, string>) =>
  [...sources.values()].filter((text) => /from\s+["']@meghjs\/core["']/.test(text));

const queueDefault: Codemod = {
  id: "queue-default",
  version: "0.8.0",
  title: "Queues default to memory",
  guide: `${GUIDE_080}#the-default-is-memory-and-production-refuses-it`,
  project({ sources, envFiles, manual }) {
    const code = coreSources(sources);
    const usesQueues = code.some((t) => /@Queue\(|@MeghWorker\(|\bMeghQueue\b/.test(t));
    if (!usesQueues) return;
    const setsTransport =
      code.some((t) => /\btransport\s*:/.test(t)) ||
      [...envFiles.values()].some((t) => /^\s*(?:export\s+)?MEGH_(QUEUE|MESSAGING)_TRANSPORT\s*=/m.test(t));
    if (!setsTransport) {
      manual(
        "Queues now default to the memory transport, and production refuses it. " +
          "If production relied on the BullMQ default, set MEGH_QUEUE_TRANSPORT=redis and MEGH_REDIS_URL there.",
      );
    }
  },
};

const schedulerReplicas: Codemod = {
  id: "scheduler-replicas",
  version: "0.8.0",
  title: "Scheduler jobs run once across replicas",
  guide: `${GUIDE_080}#scheduler-jobs-run-once-across-replicas`,
  project({ sources, manual }) {
    if (coreSources(sources).some((t) => /@(Cron|Interval)\(/.test(t))) {
      manual(
        "@Cron and @Interval jobs now run once per tick across replicas. If you run several, " +
          "give jobs that must run in each replica { perInstance: true }, and drop any RUN_SCHEDULER flag once a lock store is set up.",
      );
    }
  },
};

export const codemods080: Codemod[] = [
  webController,
  queueTransport,
  queueEnv,
  queueRedis,
  jobOptions,
  queueApi,
  redisClients,
  broadcast,
  queueDefault,
  schedulerReplicas,
];

/** Packages 0.8.0 no longer needs: removed unless the project's own code imports them. */
export const dependencies080 = {
  version: "0.8.0",
  remove: ["ioredis", "bullmq", "kafkajs"],
  guide: `${GUIDE_080}#dependencies`,
};
