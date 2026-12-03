import Redis from "ioredis";
import { CacheManager, MeghApp } from "@meghjs/core";

const client = new Redis({ host: "cache", lazyConnect: true });

export function configure(app: MeghApp) {
  // TODO(megh-upgrade): useCache() takes `redis` ({ url, host, port, ... }) instead of `redisOptions`. See https://meghjs.github.io/next/getting-started/upgrading-next#cache-redisoptions-is-now-redis
  app.useCache({ provider: "redis", redisOptions: client.options });
  // TODO(megh-upgrade): useRateLimit() takes Redis connection options ({ url, host, port, ... }) instead of an ioredis client. See https://meghjs.github.io/next/getting-started/upgrading-next#rate-limits-redis-takes-connection-options
  app.useRateLimit({ redis: new Redis() });
  // TODO(megh-upgrade): CacheManager takes Redis connection options ({ url, host, port, ... }) instead of an ioredis client. See https://meghjs.github.io/next/getting-started/upgrading-next#cache-redisoptions-is-now-redis
  return new CacheManager({ provider: "redis", redis: new Redis(6380) });
}
