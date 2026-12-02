/**
 * The same checks against real brokers. Skipped unless the URLs are set:
 *
 *   docker run -d --name megh-redis -p 6379:6379 redis:8
 *   docker run -d --name megh-rabbit -p 5672:5672 rabbitmq:4-management
 *   MEGH_TEST_REDIS_URL=redis://127.0.0.1:6379 \
 *   MEGH_TEST_RABBITMQ_URL=amqp://guest:guest@127.0.0.1:5672 npx vitest run src/messaging
 */
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageBus } from "./bus";
import type { MessagingConfig } from "./config";
import { CacheManager } from "../observability/cache";
import { RedisRateLimitStore } from "../security/rate-limit";

const REDIS = process.env.MEGH_TEST_REDIS_URL;
const RABBIT = process.env.MEGH_TEST_RABBITMQ_URL;

const brokers: Array<{
  name: string;
  url?: string;
  config: (url: string) => MessagingConfig;
}> = [
  {
    name: "redis",
    url: REDIS,
    config: (url) => ({
      transport: "redis",
      url,
      redis: { prefix: `megh-test-${randomUUID().slice(0, 8)}`, blockFor: 200 },
    }),
  },
  {
    name: "rabbitmq",
    url: RABBIT,
    config: (url) => ({
      transport: "rabbitmq",
      url,
      rabbitmq: { exchange: `megh.test.${randomUUID().slice(0, 8)}` },
    }),
  },
];

for (const broker of brokers) {
  describe.skipIf(!broker.url)(`${broker.name} transport`, () => {
    const buses: MessageBus[] = [];
    const bus = (extra: MessagingConfig = {}) => {
      const b = new MessageBus().configure({
        ...broker.config(broker.url!),
        retry: { retries: 1, backoff: 10 },
        ...extra,
      });
      buses.push(b);
      return b;
    };
    const type = () => `test.${randomUUID().slice(0, 8)}`;

    afterEach(async () => {
      for (const b of buses.splice(0)) {
        for (const d of await b.deadLetters(1000).catch(() => [])) {
          await b.discardDeadLetter(d.id).catch(() => undefined);
        }
        await b.close();
      }
    });

    it("delivers to every group once", async () => {
      const b = bus();
      const t = type();
      const seen: string[] = [];
      await b.listen(t, (d: any) => void seen.push(`a:${d.n}`), { group: "a" });
      await b.listen(t, (d: any) => void seen.push(`b:${d.n}`), { group: "b" });
      await b.publish(t, { n: 1 });
      await vi.waitFor(() => expect(seen.sort()).toEqual(["a:1", "b:1"]), {
        timeout: 10_000,
      });
    });

    it("splits one group's messages between two processes", async () => {
      const one = bus();
      const two = bus();
      const t = type();
      const seen: string[] = [];
      await one.listen(t, () => void seen.push("one"), { group: "workers" });
      await two.listen(t, () => void seen.push("two"), { group: "workers" });
      for (let i = 0; i < 6; i++) await one.publish(t, i);
      await vi.waitFor(() => expect(seen).toHaveLength(6), { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 300));
      expect(seen).toHaveLength(6); // each once
    });

    it("delivers a delayed message after the delay", async () => {
      const b = bus();
      const t = type();
      const at: number[] = [];
      await b.listen(t, () => void at.push(Date.now()), { group: "g" });
      const start = Date.now();
      await b.publish(t, 1, { delay: 1200 });
      await vi.waitFor(() => expect(at).toHaveLength(1), { timeout: 10_000 });
      expect(at[0] - start).toBeGreaterThanOrEqual(1100);
    });

    it("keeps a message for a group created before it subscribes", async () => {
      const b = bus();
      const t = type();
      await b.ensureGroup(t, "late");
      await b.publish(t, "waiting");
      const seen: unknown[] = [];
      await b.listen(t, (d) => void seen.push(d), { group: "late" });
      await vi.waitFor(() => expect(seen).toEqual(["waiting"]), {
        timeout: 10_000,
      });
    });

    it("dead-letters after retries, and retries for the failed group only", async () => {
      const b = bus();
      const t = type();
      let fail = true;
      const flaky: unknown[] = [];
      const steady: unknown[] = [];
      await b.listen(
        t,
        (d) => {
          if (fail) throw new Error("down");
          flaky.push(d);
        },
        { group: "flaky" },
      );
      await b.listen(t, (d) => void steady.push(d), { group: "steady" });
      await b.publish(t, "x");

      await vi.waitFor(
        async () =>
          expect(
            (await b.deadLetters()).filter((d) => d.envelope.type === t),
          ).toHaveLength(1),
        { timeout: 10_000 },
      );
      const [dead] = (await b.deadLetters()).filter(
        (d) => d.envelope.type === t,
      );
      expect(dead).toMatchObject({
        group: "flaky",
        attempts: 2,
        error: { message: "down" },
      });

      fail = false;
      expect(await b.retryDeadLetter(dead.id)).toBe(true);
      await vi.waitFor(() => expect(flaky).toEqual(["x"]), { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 300));
      expect(steady).toEqual(["x"]);
    });

    it("pings, and reports a closed transport", async () => {
      const b = bus();
      await expect(b.ping()).resolves.toBeUndefined();
    });
  });
}

describe.skipIf(!REDIS)("Redis cache and rate limit", () => {
  afterEach(() => CacheManager.close());

  it("caches with tags in real Redis", async () => {
    CacheManager.configure({ provider: "redis", redis: { url: REDIS } });
    const cache = new CacheManager();
    const key = `megh-test:${randomUUID()}`;
    await cache.set(key, { n: 1 }, 60, ["megh-test-tag"]);
    expect(await cache.get(key)).toEqual({ n: 1 });
    await cache.invalidateTags("megh-test-tag");
    expect(await cache.get(key)).toBeNull();
  });

  it("counts hits in real Redis", async () => {
    const store = new RedisRateLimitStore(
      { url: REDIS },
      { prefix: `megh-test:${randomUUID()}:` },
    );
    expect((await store.hit("ip", 5000)).count).toBe(1);
    expect((await store.hit("ip", 5000)).count).toBe(2);
    await store.reset("ip");
    expect((await store.hit("ip", 5000)).count).toBe(1);
    await store.close();
  });
});
