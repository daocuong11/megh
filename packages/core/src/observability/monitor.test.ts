import "reflect-metadata";
import http from "http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeghApplication } from "../core/application";
import { Controller } from "../http/controller";
import { Get } from "../http/route-methods";
import { LoggerService } from "./logger";

@Controller("/ping")
class PingController {
  @Get("/")
  ping() {
    new LoggerService().info("pinged");
    return { ok: true };
  }

  @Get("/fail")
  fail() {
    throw new Error("nope");
  }
}

const apps: MeghApplication[] = [];
const savedEnv = process.env.NODE_ENV;

async function boot(
  options: Parameters<MeghApplication["useMonitor"]>[0] = {},
) {
  const app = MeghApplication.getInternalApp({ autoloadPlugins: false });
  app.useErrorLogger(false);
  app.useHealth();
  app.useMonitor(options);
  app.useControllers([PingController]);
  apps.push(app);
  await app.run(0);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  process.env.NODE_ENV = savedEnv;
  delete process.env.MEGH_MONITOR_TOKEN;
  vi.restoreAllMocks();
});

describe("useMonitor", () => {
  it("serves a snapshot with app info, services, routes and health", async () => {
    const app = await boot();
    await app.inject({ url: "/ping" });
    await app.inject({ url: "/ping" });
    await app.inject({ url: "/ping/fail" });

    const res = await app.inject({
      url: "/_megh/monitor",
      remoteAddress: "127.0.0.1",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.app.pid).toBe(process.pid);
    expect(
      body.services.find((s: any) => s.name === "Health checks"),
    ).toBeDefined();
    const ping = body.routes.find(
      (r: any) => r.url === "/ping/" || r.url === "/ping",
    );
    expect(ping).toMatchObject({ method: "GET", count: 2, errors: 0 });
    const fail = body.routes.find((r: any) => r.url === "/ping/fail");
    expect(fail).toMatchObject({ count: 1, errors: 1 });
    expect(body.routes.some((r: any) => r.url.startsWith("/_megh"))).toBe(
      false,
    );
    expect(body.health.status).toBe("ok");
    expect(body.logs.some((l: any) => l.msg.startsWith("GET /ping 200"))).toBe(
      true,
    );
    expect(body.logs.some((l: any) => l.msg === "pinged")).toBe(true);
  });

  it("refuses other machines without a token", async () => {
    const app = await boot();
    const res = await app.inject({
      url: "/_megh/monitor",
      remoteAddress: "10.0.0.5",
    });
    expect(res.statusCode).toBe(403);
  });

  it("checks the bearer token when one is set", async () => {
    const app = await boot({ token: "s3cret" });
    const none = await app.inject({
      url: "/_megh/monitor",
      remoteAddress: "127.0.0.1",
    });
    expect(none.statusCode).toBe(401);
    const wrong = await app.inject({
      url: "/_megh/monitor",
      headers: { authorization: "Bearer nope" },
    });
    expect(wrong.statusCode).toBe(401);
    const ok = await app.inject({
      url: "/_megh/monitor",
      remoteAddress: "10.0.0.5",
      headers: { authorization: "Bearer s3cret" },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("refuses to start in production without a token", () => {
    process.env.NODE_ENV = "production";
    const app = MeghApplication.getInternalApp({ autoloadPlugins: false });
    apps.push(app);
    expect(() => app.useMonitor()).toThrow(/needs a token in production/);
  });

  it("streams metrics and logs over SSE", async () => {
    const app = await boot();
    const address = (app as any).fastify.server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const text = await new Promise<string>((resolve, reject) => {
      let buf = "";
      const req = http.get(
        { host: "127.0.0.1", port, path: "/_megh/monitor/stream" },
        (res) => {
          expect(res.headers["content-type"]).toContain("text/event-stream");
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            buf += chunk;
            if (buf.includes("event: metrics") && buf.includes("event: log")) {
              req.destroy();
              resolve(buf);
            }
          });
        },
      );
      req.on("error", (e) =>
        e.message.includes("aborted") || (e as any).code === "ECONNRESET"
          ? resolve(buf)
          : reject(e),
      );
      setTimeout(
        () => http.get({ host: "127.0.0.1", port, path: "/ping" }),
        100,
      );
      setTimeout(() => {
        req.destroy();
        resolve(buf);
      }, 2500);
    });

    expect(text).toContain("event: log");
    expect(text).toContain("event: metrics");
    const metrics = JSON.parse(
      text.split("event: metrics\ndata: ")[1].split("\n")[0],
    );
    expect(metrics).toHaveProperty("heapUsed");
    expect(metrics).toHaveProperty("p95");
  });
});
