import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { monitorEventLoopDelay, type IntervalHistogram } from "perf_hooks";
import { timingSafeEqual } from "crypto";
import pino from "pino";
import { SKIP_GLOBAL_MIDDLEWARE } from "./health";
import { LoggerService } from "./logger";

/** Options for `app.useMonitor()`. */
export interface MonitorOptions {
  /** Where the monitor endpoints live. Defaults to `/_megh/monitor`. */
  path?: string;
  /**
   * Bearer token `megh monit` must send. Defaults to `MEGH_MONITOR_TOKEN`.
   * Without one, only requests from this machine (loopback) are answered,
   * and production refuses to start.
   */
  token?: string;
  /** Seconds of metrics kept for the charts. Defaults to 300. */
  history?: number;
  /** Log lines kept for clients that connect later. Defaults to 500. */
  logBuffer?: number;
  /** Also send each request as a log line. Defaults to `true`. */
  logRequests?: boolean;
}

/** One second of metrics. */
export interface MonitorSample {
  /** Unix ms. */
  t: number;
  requests: number;
  errors: number;
  /** Latency in ms; 0 when there were no requests. */
  p50: number;
  p95: number;
  /** MB */
  heapUsed: number;
  rss: number;
  /** % of one core. */
  cpu: number;
  /** Mean event loop delay in ms. */
  loopLag: number;
  /** Open monitor streams. */
  clients: number;
}

export interface MonitorLog {
  t: number;
  level: "trace" | "debug" | "info" | "warn" | "error" | "fatal";
  msg: string;
  /** The rest of the log object, without pid/hostname/time/level/msg. */
  data?: Record<string, unknown>;
}

export interface MonitorService {
  name: string;
  enabled: boolean;
  detail?: string;
}

export interface MonitorRoute {
  method: string;
  url: string;
  count: number;
  errors: number;
  avgMs: number;
}

/** What the app reports about itself; supplied by `MeghApplication`. */
export interface MonitorSource {
  name: string;
  services(): MonitorService[];
  health(): Promise<unknown>;
}

const LEVELS: Record<number, MonitorLog["level"]> = {
  10: "trace",
  20: "debug",
  30: "info",
  40: "warn",
  50: "error",
  60: "fatal",
};

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return Math.round(sorted[Math.max(0, i)] * 100) / 100;
}

const mb = (n: number) => Math.round((n / 1048576) * 10) / 10;

function isLoopback(ip: string | undefined): boolean {
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Collects live metrics, logs and route stats, and serves them for
 * `megh monit`:
 *
 * - `GET {path}`: a snapshot (app, services, routes, health, history, logs)
 * - `GET {path}/stream`: Server-Sent Events, `metrics` every second and `log`
 *   for each log line
 */
export class Monitor {
  private readonly path: string;
  private readonly token: string | undefined;
  private readonly historySize: number;
  private readonly logSize: number;
  private readonly logRequests: boolean;
  private readonly startedAt = Date.now();

  private readonly history: MonitorSample[] = [];
  private readonly logs: MonitorLog[] = [];
  private readonly routes = new Map<string, MonitorRoute>();
  private readonly routeList: { method: string; url: string }[] = [];
  private readonly clients = new Set<FastifyReply>();

  private window: number[] = [];
  private windowErrors = 0;
  private lastCpu = process.cpuUsage();
  private lastTick = process.hrtime.bigint();
  private loop: IntervalHistogram | undefined;
  private timer: NodeJS.Timeout | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private untap: (() => void) | undefined;

  constructor(
    private readonly source: MonitorSource,
    options: MonitorOptions = {},
  ) {
    this.path = (options.path ?? "/_megh/monitor").replace(/\/+$/, "");
    this.token = (options.token ?? process.env.MEGH_MONITOR_TOKEN) || undefined;
    this.historySize = options.history ?? 300;
    this.logSize = options.logBuffer ?? 500;
    this.logRequests = options.logRequests ?? true;
  }

  get hasToken(): boolean {
    return Boolean(this.token);
  }

  install(fastify: FastifyInstance): void {
    const config = { [SKIP_GLOBAL_MIDDLEWARE]: true };
    const own = (url: string) => url.startsWith(this.path);

    fastify.addHook("onRoute", (route) => {
      if (own(route.url) || route.method === "HEAD") return;
      const methods = Array.isArray(route.method)
        ? route.method
        : [route.method];
      for (const method of methods) {
        if (method !== "HEAD") this.routeList.push({ method, url: route.url });
      }
    });

    fastify.addHook(
      "onResponse",
      async (req: FastifyRequest, reply: FastifyReply) => {
        if (own(req.url)) return;
        this.record(req, reply);
      },
    );

    fastify.addHook("onReady", async () => this.start());
    fastify.addHook("onClose", async () => this.stop());

    fastify.get(this.path, { config }, async (req, reply) => {
      if (!this.authorize(req, reply)) return;
      return this.snapshot();
    });

    fastify.get(`${this.path}/stream`, { config }, (req, reply) => {
      if (!this.authorize(req, reply)) return;
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      reply.raw.write("retry: 2000\n\n");
      this.clients.add(reply);
      req.raw.on("close", () => this.clients.delete(reply));
    });
  }

  private authorize(req: FastifyRequest, reply: FastifyReply): boolean {
    if (this.token) {
      const header = String(req.headers.authorization ?? "");
      const given = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (given && safeEqual(given, this.token)) return true;
      reply
        .code(401)
        .send({ code: 401, status: "Error", message: "Unauthorized" });
      return false;
    }
    if (isLoopback(req.socket.remoteAddress)) return true;
    reply.code(403).send({
      code: 403,
      status: "Error",
      message:
        "The monitor only answers this machine. Set MEGH_MONITOR_TOKEN to allow others.",
    });
    return false;
  }

  private record(req: FastifyRequest, reply: FastifyReply): void {
    const ms = reply.elapsedTime;
    const error = reply.statusCode >= 500;
    this.window.push(ms);
    if (error) this.windowErrors++;

    const url = req.routeOptions?.url ?? "(not found)";
    const key = `${req.method} ${url}`;
    const stat = this.routes.get(key) ?? {
      method: req.method,
      url,
      count: 0,
      errors: 0,
      avgMs: 0,
    };
    stat.count++;
    if (error) stat.errors++;
    stat.avgMs =
      Math.round((stat.avgMs + (ms - stat.avgMs) / stat.count) * 100) / 100;
    this.routes.set(key, stat);

    if (this.logRequests) {
      this.pushLog({
        t: Date.now(),
        level: error ? "error" : reply.statusCode >= 400 ? "warn" : "info",
        msg: `${req.method} ${req.url.split("?")[0]} ${reply.statusCode} ${ms.toFixed(1)}ms`,
        data: { reqId: req.id, route: url },
      });
    }
  }

  private start(): void {
    if (this.timer) return;
    try {
      this.loop = monitorEventLoopDelay({ resolution: 20 });
      this.loop.enable();
    } catch {
      this.loop = undefined;
    }
    this.untap = this.tapLogger();
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
    this.heartbeat = setInterval(() => this.broadcast(": ping\n\n"), 15000);
    this.heartbeat.unref();
  }

  private stop(): void {
    clearInterval(this.timer);
    clearInterval(this.heartbeat);
    this.timer = this.heartbeat = undefined;
    this.loop?.disable();
    this.untap?.();
    for (const client of this.clients) client.raw.end();
    this.clients.clear();
  }

  private tick(): void {
    const now = process.hrtime.bigint();
    const elapsedUs = Number(now - this.lastTick) / 1000;
    const cpu = process.cpuUsage(this.lastCpu);
    this.lastCpu = process.cpuUsage();
    this.lastTick = now;

    const sorted = this.window.sort((a, b) => a - b);
    const mem = process.memoryUsage();
    const sample: MonitorSample = {
      t: Date.now(),
      requests: sorted.length,
      errors: this.windowErrors,
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      heapUsed: mb(mem.heapUsed),
      rss: mb(mem.rss),
      cpu:
        elapsedUs > 0
          ? Math.round(((cpu.user + cpu.system) / elapsedUs) * 1000) / 10
          : 0,
      loopLag: this.loop ? Math.round((this.loop.mean / 1e6) * 100) / 100 : 0,
      clients: this.clients.size,
    };
    this.window = [];
    this.windowErrors = 0;
    this.loop?.reset();

    this.history.push(sample);
    if (this.history.length > this.historySize) this.history.shift();
    this.send("metrics", sample);
  }

  private pushLog(entry: MonitorLog): void {
    this.logs.push(entry);
    if (this.logs.length > this.logSize) this.logs.shift();
    this.send("log", entry);
  }

  /**
   * Copy every line the shared pino logger writes. Child loggers inherit the
   * root's stream, so replacing it on the root covers them too.
   */
  private tapLogger(): () => void {
    const root = LoggerService.getPino() as any;
    const sym = pino.symbols.streamSym;
    const original = root[sym];
    if (!original || typeof original.write !== "function") return () => {};
    const monitor = this;
    const tee = Object.create(original);
    tee.write = function (chunk: string) {
      try {
        monitor.captureLine(String(chunk));
      } catch {
        // A line the monitor can't read is still written.
      }
      return original.write(chunk);
    };
    root[sym] = tee;
    return () => {
      if (root[sym] === tee) root[sym] = original;
    };
  }

  private captureLine(line: string): void {
    for (const part of line.split("\n")) {
      if (!part.trim()) continue;
      const obj = JSON.parse(part) as Record<string, unknown>;
      const { level, time, msg, pid, hostname, ...data } = obj;
      void pid;
      void hostname;
      this.pushLog({
        t: typeof time === "number" ? time : Date.now(),
        level: LEVELS[Number(level)] ?? "info",
        msg: String(msg ?? ""),
        data: Object.keys(data).length ? data : undefined,
      });
    }
  }

  private send(event: string, data: unknown): void {
    if (this.clients.size === 0) return;
    this.broadcast(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private broadcast(text: string): void {
    for (const client of this.clients) {
      if (client.raw.destroyed) {
        this.clients.delete(client);
        continue;
      }
      client.raw.write(text);
    }
  }

  async snapshot() {
    let health: unknown;
    try {
      health = await this.source.health();
    } catch (err) {
      health = { status: "error", message: (err as Error).message };
    }
    const stats = this.routes;
    return {
      app: {
        name: this.source.name,
        pid: process.pid,
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
        env: process.env.NODE_ENV ?? "development",
        startedAt: this.startedAt,
        uptime: Math.round(process.uptime()),
      },
      services: this.source.services(),
      routes: this.routeList.map((r) => {
        const s = stats.get(`${r.method} ${r.url}`);
        return {
          ...r,
          count: s?.count ?? 0,
          errors: s?.errors ?? 0,
          avgMs: s?.avgMs ?? 0,
        };
      }),
      health,
      history: this.history,
      logs: this.logs,
    };
  }
}
