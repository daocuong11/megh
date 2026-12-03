import Redis from "ioredis";
import { CacheManager, MeghApp } from "@meghjs/core";

const client = new Redis({ host: "cache", lazyConnect: true });

export function configure(app: MeghApp) {
  app.useCache({ provider: "redis", redisOptions: client.options });
  app.useRateLimit({ redis: new Redis() });
  return new CacheManager({ provider: "redis", redis: new Redis(6380) });
}
