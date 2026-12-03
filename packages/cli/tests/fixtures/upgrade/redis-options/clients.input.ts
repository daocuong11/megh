import Redis from "ioredis";
import { MeghApp, RedisRateLimitStore } from "@meghjs/core";

export function configure(app: MeghApp) {
  app.useCache({ provider: "redis", redisOptions: { host: "127.0.0.1", port: 6379 } });
  app.useRateLimit({ redis: new Redis(process.env.REDIS_URL!) });
  app.useRateLimit({
    store: new RedisRateLimitStore(new Redis("redis://cache:6379"), { prefix: "rl:" }),
  });
}
