import { spawn } from "child_process";
import http from "http";
import { Readable } from "stream";
import { CliError } from "../errors";
import { MONIT_PAGE } from "./monit-page";

export interface MonitOptions {
  /** The app's base URL. Defaults to `MEGH_MONITOR_URL`, then `http://localhost:$PORT` (4000). */
  url?: string;
  /** Port for the dashboard. Defaults to 4545. */
  port?: number;
  /** Interface the dashboard listens on. Defaults to 127.0.0.1. */
  host?: string;
  /** The app's monitor token. Defaults to `MEGH_MONITOR_TOKEN`. */
  token?: string;
  /** The app's monitor path. Defaults to `/_megh/monitor`. */
  path?: string;
  /** Open the dashboard in the browser. */
  open?: boolean;
  print?: (line: string) => void;
}

function resolveTarget(opts: MonitOptions): string {
  const raw =
    opts.url ??
    process.env.MEGH_MONITOR_URL ??
    `http://localhost:${process.env.PORT ?? 4000}`;
  const withScheme = /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
  let base: URL;
  try {
    base = new URL(withScheme);
  } catch {
    throw new CliError(`"${raw}" is not a URL. Pass the app's address, e.g. --url http://localhost:4000.`);
  }
  const path = (opts.path ?? "/_megh/monitor").replace(/\/+$/, "");
  return base.origin + path;
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // The URL is printed anyway.
  }
}

/**
 * `megh monit`: serve the monitoring dashboard and forward its requests to
 * the app's `app.useMonitor()` endpoints, adding the token. Runs until
 * Ctrl+C.
 */
export async function monit(opts: MonitOptions = {}): Promise<void> {
  const print = opts.print ?? ((line: string) => console.log(line));
  const target = resolveTarget(opts);
  const token = opts.token ?? process.env.MEGH_MONITOR_TOKEN;
  const port = opts.port ?? 4545;
  const host = opts.host ?? "127.0.0.1";
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};

  const server = http.createServer(async (req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    try {
      if (url === "/" || url === "/index.html") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
        });
        res.end(MONIT_PAGE.replace("__MEGH_TARGET__", escapeHtml(target)));
        return;
      }

      if (url === "/api/snapshot") {
        const upstream = await fetch(target, { headers });
        res.writeHead(upstream.status, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(await upstream.text());
        return;
      }

      if (url === "/api/stream") {
        const controller = new AbortController();
        req.on("close", () => controller.abort());
        const upstream = await fetch(`${target}/stream`, { headers, signal: controller.signal });
        if (!upstream.ok || !upstream.body) {
          res.writeHead(upstream.status || 502, { "content-type": "application/json" });
          res.end(await upstream.text().catch(() => ""));
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        Readable.fromWeb(upstream.body as any)
          .on("error", () => res.end())
          .pipe(res);
        return;
      }

      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(502, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          code: 502,
          message: `Can't reach the app at ${target}: ${(err as Error).message}`,
        }),
      );
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) =>
      reject(
        err.code === "EADDRINUSE"
          ? new CliError(`Port ${port} is in use. Pick another with --port.`)
          : err,
      ),
    );
    server.listen(port, host, () => resolve());
  });

  const local = `http://${host === "0.0.0.0" ? "localhost" : host}:${port}`;
  print(`Megh monitor: ${local}`);
  print(`Watching ${target}${token ? " (with token)" : ""}. Press Ctrl+C to stop.`);
  if (!token) {
    print("No MEGH_MONITOR_TOKEN set: the app only answers the monitor from its own machine.");
  }
  if (opts.open) openBrowser(local);

  await new Promise<void>((resolve) => {
    const stop = () => {
      server.close(() => resolve());
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
