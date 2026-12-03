import { MeghApp, RedisRateLimitStore } from "@meghjs/core";

export function configure(app: MeghApp) {
  app.useCache({ provider: "redis", redis: { host: "127.0.0.1", port: 6379 } });
  app.useRateLimit({ redis: { url: process.env.REDIS_URL } });
  app.useRateLimit({
    store: new RedisRateLimitStore({ url: "redis://cache:6379" }, { prefix: "rl:" }),
  });
}
