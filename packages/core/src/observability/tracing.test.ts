import "reflect-metadata";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeghApplication } from "../core/application";
import { Controller } from "../http/controller";
import { Get } from "../http/route-methods";
import { setOtelApiForTesting } from "./tracing";

// @opentelemetry/api is a dev dependency; pretend it's missing when asked.
const peer = vi.hoisted(() => ({ missing: false }));
vi.mock("../common/utils/optional-peer", async (importActual) => {
  const actual =
    await importActual<typeof import("../common/utils/optional-peer")>();
  return {
    ...actual,
    requireOptional: (pkg: string, options?: any) =>
      peer.missing && pkg === "@opentelemetry/api"
        ? actual.requireOptional(
            "@opentelemetry/api-not-installed-" + Date.now(),
            {
              ...options,
              install: ["@opentelemetry/api"],
            },
          )
        : actual.requireOptional(pkg, options),
  };
});

interface FakeSpan {
  name: string;
  options: any;
  parent: any;
  attributes: Record<string, unknown>;
  status?: { code: number; message?: string };
  exceptions: Error[];
  ended: boolean;
}

function fakeOtel() {
  const spans: FakeSpan[] = [];
  const api = {
    trace: {
      getTracer: () => ({
        startSpan(name: string, options: any, parent: any) {
          const span: FakeSpan = {
            name,
            options,
            parent,
            attributes: { ...options?.attributes },
            exceptions: [],
            ended: false,
          };
          spans.push(span);
          return {
            setAttribute: (k: string, v: unknown) =>
              void (span.attributes[k] = v),
            setStatus: (s: any) => void (span.status = s),
            recordException: (e: Error) => void span.exceptions.push(e),
            updateName: (n: string) => void (span.name = n),
            end: () => void (span.ended = true),
          };
        },
      }),
      setSpan: (c: any) => c,
    },
    context: { active: () => ({ root: true }) },
    propagation: {
      extract: (_c: any, carrier: Record<string, unknown>) => ({
        traceparent: carrier.traceparent,
      }),
    },
    SpanKind: { SERVER: 1 },
    SpanStatusCode: { OK: 1, ERROR: 2 },
  };
  return { api, spans };
}

@Controller("/orders")
class OrderController {
  @Get("/:id")
  show() {
    return { ok: true };
  }

  @Get("/boom/now")
  boom() {
    throw new Error("kaboom");
  }
}

const apps: MeghApplication[] = [];

async function boot(setup: (app: MeghApplication) => void) {
  const app = MeghApplication.getInternalApp({ autoloadPlugins: false });
  app.useErrorLogger(false);
  setup(app);
  app.useControllers([OrderController]);
  apps.push(app);
  await app.run(0);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  setOtelApiForTesting(undefined);
  peer.missing = false;
  vi.restoreAllMocks();
});

describe("useTracing", () => {
  it("creates one ended SERVER span per request, named after the route", async () => {
    const { api, spans } = fakeOtel();
    setOtelApiForTesting(api);
    const app = await boot((a) => a.useTracing());

    const res = await app.inject({ url: "/orders/42?x=1" });
    expect(res.statusCode).toBe(200);

    expect(spans).toHaveLength(1);
    const [span] = spans;
    expect(span.name).toBe("GET /orders/:id");
    expect(span.options.kind).toBe(1);
    expect(span.attributes["http.route"]).toBe("/orders/:id");
    expect(span.attributes["url.path"]).toBe("/orders/42");
    expect(span.attributes["http.request.method"]).toBe("GET");
    expect(span.attributes["http.response.status_code"]).toBe(200);
    expect(span.status).toBeUndefined();
    expect(span.ended).toBe(true);
  });

  it("continues the caller's trace from traceparent", async () => {
    const { api, spans } = fakeOtel();
    setOtelApiForTesting(api);
    const app = await boot((a) => a.useTracing());
    const traceparent =
      "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

    await app.inject({ url: "/orders/1", headers: { traceparent } });

    expect(spans[0].parent).toEqual({ traceparent });
  });

  it("marks thrown errors and 5xx responses as errors", async () => {
    const { api, spans } = fakeOtel();
    setOtelApiForTesting(api);
    const app = await boot((a) => a.useTracing());

    const res = await app.inject({ url: "/orders/boom/now" });
    expect(res.statusCode).toBe(500);

    const [span] = spans;
    expect(span.status?.code).toBe(2);
    expect(span.attributes["http.response.status_code"]).toBe(500);
    expect(span.ended).toBe(true);
  });

  it("skips ignored paths", async () => {
    const { api, spans } = fakeOtel();
    setOtelApiForTesting(api);
    const app = await boot((a) =>
      a.useTracing({ ignore: ["/orders/1", /^\/orders\/9/] }),
    );

    await app.inject({ url: "/orders/1" });
    await app.inject({ url: "/orders/99" });
    await app.inject({ url: "/orders/2" });

    expect(spans.map((s) => s.attributes["url.path"])).toEqual(["/orders/2"]);
  });

  it("refuses a second call", async () => {
    const { api } = fakeOtel();
    setOtelApiForTesting(api);
    await expect(
      boot((a) => {
        a.useTracing();
        a.useTracing();
      }),
    ).rejects.toThrow(/already on/);
  });

  it("says what to install when @opentelemetry/api is missing", async () => {
    peer.missing = true;
    await expect(boot((a) => a.useTracing())).rejects.toThrow(
      /not installed\.\nRun: npm install @opentelemetry\/api/,
    );
  });
});
