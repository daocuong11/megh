import "reflect-metadata";
import {
  propagation,
  trace,
  SpanKind,
  SpanStatusCode,
} from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MeghApplication } from "../core/application";
import { Controller } from "../http/controller";
import { Get } from "../http/route-methods";

// Real @opentelemetry/api and SDK, spans kept in memory.

@Controller("/items")
class ItemController {
  @Get("/:id")
  show() {
    return { ok: true };
  }

  @Get("/fail/now")
  fail() {
    throw new Error("kaboom");
  }
}

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({
  spanProcessors: [new SimpleSpanProcessor(exporter)],
});
const apps: MeghApplication[] = [];

beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
});
afterAll(async () => {
  trace.disable();
  propagation.disable();
  await provider.shutdown();
});
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  exporter.reset();
});

async function boot() {
  const app = MeghApplication.getInternalApp({ autoloadPlugins: false });
  app.useErrorLogger(false);
  app.useTracing({ name: "test", ignore: ["/items/skip"] });
  app.useControllers([ItemController]);
  apps.push(app);
  await app.run(0);
  return app;
}

describe("useTracing with the OpenTelemetry SDK", () => {
  it("exports a SERVER span named after the route", async () => {
    const app = await boot();
    await app.inject({ url: "/items/7?q=1" });

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const [span] = spans;
    expect(span.name).toBe("GET /items/:id");
    expect(span.kind).toBe(SpanKind.SERVER);
    expect(span.instrumentationScope.name).toBe("test");
    expect(span.attributes).toMatchObject({
      "http.request.method": "GET",
      "http.route": "/items/:id",
      "url.path": "/items/7",
      "http.response.status_code": 200,
    });
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("joins the incoming trace from traceparent", async () => {
    const app = await boot();
    const traceId = "0af7651916cd43dd8448eb211c80319c";
    const parentId = "b7ad6b7169203331";
    await app.inject({
      url: "/items/1",
      headers: { traceparent: `00-${traceId}-${parentId}-01` },
    });

    const [span] = exporter.getFinishedSpans();
    expect(span.spanContext().traceId).toBe(traceId);
    expect(span.parentSpanContext?.spanId).toBe(parentId);
  });

  it("records the exception and an ERROR status", async () => {
    const app = await boot();
    const res = await app.inject({ url: "/items/fail/now" });
    expect(res.statusCode).toBe(500);

    const [span] = exporter.getFinishedSpans();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes["http.response.status_code"]).toBe(500);
    expect(span.events.some((e) => e.name === "exception")).toBe(true);
  });

  it("does not trace ignored paths", async () => {
    const app = await boot();
    await app.inject({ url: "/items/skip" });
    expect(exporter.getFinishedSpans()).toHaveLength(0);
  });
});
