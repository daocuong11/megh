import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireOptional } from "../common/utils/optional-peer";

/**
 * Options for `app.useTracing()`. Megh only creates spans through
 * `@opentelemetry/api`; set up the SDK and exporter yourself (e.g.
 * `@opentelemetry/sdk-node`) before the app starts.
 */
export interface TracingOptions {
  /** Tracer name. Defaults to `"megh"`. */
  name?: string;
  /** Paths not traced, e.g. `["/health", "/ready"]`. */
  ignore?: (string | RegExp)[];
}

/** The parts of `@opentelemetry/api` Megh uses. */
interface OtelApi {
  trace: {
    getTracer(name: string): {
      startSpan(name: string, options?: any, context?: any): OtelSpan;
    };
    setSpan(context: any, span: OtelSpan): any;
  };
  context: { active(): any };
  propagation: {
    extract(context: any, carrier: Record<string, unknown>): any;
  };
  SpanKind: { SERVER: number };
  SpanStatusCode: { ERROR: number; OK: number };
}

interface OtelSpan {
  setAttribute(key: string, value: string | number | boolean): void;
  setStatus(status: { code: number; message?: string }): void;
  recordException(error: Error): void;
  updateName(name: string): void;
  end(): void;
}

const SPAN = Symbol("megh.span");

let apiOverride: OtelApi | undefined;

/** Tests only: use this object instead of loading `@opentelemetry/api`. */
export function setOtelApiForTesting(api: unknown): void {
  apiOverride = api as OtelApi | undefined;
}

function ignored(url: string, ignore: (string | RegExp)[]): boolean {
  const path = url.split("?")[0];
  return ignore.some((p) =>
    typeof p === "string" ? p === path : p.test(path),
  );
}

/**
 * One SERVER span per request, continuing the caller's trace from the
 * `traceparent` header. Span name is `METHOD /route/:pattern`.
 */
export function registerTracing(
  fastify: FastifyInstance,
  options: TracingOptions = {},
): void {
  const otel = apiOverride ?? requireOptional<OtelApi>("@opentelemetry/api");
  const tracer = otel.trace.getTracer(options.name ?? "megh");
  const ignore = options.ignore ?? [];

  fastify.addHook("onRequest", async (req: FastifyRequest) => {
    if (ignored(req.url, ignore)) return;
    const parent = otel.propagation.extract(
      otel.context.active(),
      req.headers as Record<string, unknown>,
    );
    const span = tracer.startSpan(
      `${req.method} ${req.url.split("?")[0]}`,
      {
        kind: otel.SpanKind.SERVER,
        attributes: {
          "http.request.method": req.method,
          "url.path": req.url.split("?")[0],
          "server.address": req.hostname,
          "user_agent.original": String(req.headers["user-agent"] ?? ""),
        },
      },
      parent,
    );
    (req as any)[SPAN] = span;
  });

  fastify.addHook("onError", async (req: FastifyRequest, _reply, error) => {
    const span: OtelSpan | undefined = (req as any)[SPAN];
    if (!span) return;
    span.recordException(error);
    span.setStatus({ code: otel.SpanStatusCode.ERROR, message: error.message });
  });

  fastify.addHook(
    "onResponse",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const span: OtelSpan | undefined = (req as any)[SPAN];
      if (!span) return;
      const route = req.routeOptions?.url;
      if (route) {
        span.updateName(`${req.method} ${route}`);
        span.setAttribute("http.route", route);
      }
      span.setAttribute("http.response.status_code", reply.statusCode);
      if (reply.statusCode >= 500) {
        span.setStatus({ code: otel.SpanStatusCode.ERROR });
      }
      span.end();
    },
  );
}
