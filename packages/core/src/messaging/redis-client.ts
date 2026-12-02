import { createClient } from "@redis/client";
import type { RedisConnectionOptions } from "./types";

/**
 * A node-redis client. Typed loosely on purpose: node-redis's generic client
 * type changes between majors, and Megh never exposes it publicly.
 */
export type NodeRedisClient = any;

/** Build (but do not connect) a node-redis client from Megh's options. */
export function createRedisClient(
  options: RedisConnectionOptions = {},
): NodeRedisClient {
  const tls = options.tls ?? options.url?.startsWith("rediss://") ?? false;
  return createClient({
    url: options.url,
    username: options.username,
    password: options.password,
    database: options.db,
    socket: {
      ...(options.url
        ? {}
        : { host: options.host ?? "127.0.0.1", port: options.port ?? 6379 }),
      ...(tls ? { tls: true } : {}),
      // Back off up to 5s between reconnect attempts, forever.
      reconnectStrategy: (retries: number) => Math.min(2 ** retries * 50, 5000),
    },
  } as any);
}

/**
 * A node-redis client that connects on first use and can be closed once.
 * node-redis (unlike ioredis) rejects commands sent before `connect()`, so
 * every Megh feature that talks to Redis goes through this.
 */
export class LazyRedis {
  private ready?: Promise<NodeRedisClient>;

  constructor(
    private readonly options: RedisConnectionOptions = {},
    private readonly onError?: (err: Error) => void,
  ) {}

  /** The connected client. */
  get(): Promise<NodeRedisClient> {
    this.ready ??= (async () => {
      const client = createRedisClient(this.options);
      // Without a listener, a connection error would crash the process.
      client.on("error", (err: Error) => this.onError?.(err));
      await client.connect();
      return client;
    })().catch((err) => {
      this.ready = undefined;
      throw err;
    });
    return this.ready;
  }

  async close(): Promise<void> {
    const pending = this.ready;
    this.ready = undefined;
    const client = await pending?.catch(() => undefined);
    if (client?.isOpen) {
      try {
        await client.close();
      } catch {
        client.destroy();
      }
    }
  }
}

/** A Redis URL with the password removed, safe to log. */
export function redactRedis(options: RedisConnectionOptions): string {
  if (options.url) return redactUrl(options.url);
  return `redis://${options.host ?? "127.0.0.1"}:${options.port ?? 6379}`;
}

/** Remove the password from a connection URL, for logs. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return "<invalid url>";
  }
}
