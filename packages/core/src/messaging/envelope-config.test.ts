import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEnvelope,
  decodeEnvelope,
  encodeEnvelope,
  DEFAULT_MAX_PAYLOAD_BYTES,
} from "./envelope";
import { resolveMessagingConfig, DEFAULT_RETRY } from "./config";
import { MemoryTransport } from "./transports/memory";
import { RedisTransport } from "./transports/redis";
import { RabbitMqTransport } from "./transports/rabbitmq";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("envelope", () => {
  it("builds a CloudEvents 1.0 envelope", () => {
    const e = createEnvelope({
      type: "order.placed",
      data: { id: 1 },
      source: "megh://shop",
    });
    expect(e).toMatchObject({
      type: "order.placed",
      source: "megh://shop",
      specversion: "1.0",
      datacontenttype: "application/json",
      data: { id: 1 },
    });
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Date(e.time).toISOString()).toBe(e.time);
  });

  it("keeps a given ID", () => {
    expect(
      createEnvelope({ type: "t", data: 1, source: "s", id: "fixed" }).id,
    ).toBe("fixed");
  });

  it("round-trips through the wire format", () => {
    const e = createEnvelope({ type: "t", data: { a: [1, 2] }, source: "s" });
    expect(decodeEnvelope(encodeEnvelope(e))).toEqual(e);
    expect(decodeEnvelope(Buffer.from(encodeEnvelope(e)))).toEqual(e);
  });

  it("refuses messages over the size limit", () => {
    const e = createEnvelope({
      type: "big",
      data: "x".repeat(100),
      source: "s",
    });
    expect(() => encodeEnvelope(e, 50)).toThrow(
      /"big" is \d+ bytes, over the 50-byte limit/,
    );
    expect(DEFAULT_MAX_PAYLOAD_BYTES).toBe(256 * 1024);
  });

  it("rejects anything that isn't a CloudEvents 1.0 message", () => {
    expect(() => decodeEnvelope("{}")).toThrow(/Not a CloudEvents 1.0 message/);
    expect(() =>
      decodeEnvelope("{\"id\":\"1\",\"type\":\"t\",\"specversion\":\"0.3\"}"),
    ).toThrow();
    expect(() => decodeEnvelope("not json")).toThrow();
  });
});

describe("resolveMessagingConfig", () => {
  it("defaults to the memory transport with retries and dedupe on", () => {
    vi.stubEnv("MEGH_MESSAGING_TRANSPORT", "");
    const config = resolveMessagingConfig();
    expect(config.transport).toBeInstanceOf(MemoryTransport);
    expect(config.retry).toEqual(DEFAULT_RETRY);
    expect(config.dedupe).toEqual({
      window: 24 * 60 * 60 * 1000,
      store: "auto",
    });
    expect(config.outbox).toBe(false);
  });

  it("reads the transport and URL from the environment", () => {
    vi.stubEnv("MEGH_MESSAGING_TRANSPORT", "redis");
    vi.stubEnv("MEGH_MESSAGING_URL", "redis://cache:6379");
    expect(resolveMessagingConfig().transport).toBeInstanceOf(RedisTransport);

    vi.stubEnv("MEGH_MESSAGING_TRANSPORT", "rabbitmq");
    vi.stubEnv("MEGH_MESSAGING_URL", "amqp://broker");
    expect(resolveMessagingConfig().transport).toBeInstanceOf(
      RabbitMqTransport,
    );
  });

  it("rejects an unknown transport", () => {
    expect(() => resolveMessagingConfig({ transport: "kafka" as any })).toThrow(
      /Unknown transport "kafka"/,
    );
  });

  it("needs a URL for rabbitmq", () => {
    vi.stubEnv("MEGH_MESSAGING_URL", "");
    expect(() => resolveMessagingConfig({ transport: "rabbitmq" })).toThrow(
      /needs a URL/,
    );
  });

  it("refuses a clear-text remote broker in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        url: "redis://cache.internal:6379",
      }),
    ).toThrow(/Refusing a non-TLS broker connection/);
    expect(() =>
      resolveMessagingConfig({
        transport: "rabbitmq",
        url: "amqp://u:p@mq.example.com",
      }),
    ).toThrow(/Refusing a non-TLS/);
  });

  it("allows TLS, localhost, or an explicit opt-out in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        url: "rediss://cache:6380",
      }),
    ).not.toThrow();
    expect(() =>
      resolveMessagingConfig({ transport: "rabbitmq", url: "amqps://mq" }),
    ).not.toThrow();
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        url: "redis://localhost:6379",
      }),
    ).not.toThrow();
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        url: "redis://cache:6379",
        allowInsecure: true,
      }),
    ).not.toThrow();
  });

  it("checks transport-specific URLs and hosts too", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MEGH_MESSAGING_URL", "");
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        redis: { url: "redis://cache.internal" },
      }),
    ).toThrow(/Refusing a non-TLS/);
    expect(() =>
      resolveMessagingConfig({
        transport: "rabbitmq",
        rabbitmq: { url: "amqp://mq.internal" },
      }),
    ).toThrow(/Refusing a non-TLS/);
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        redis: { host: "cache.internal" },
      }),
    ).toThrow(/Refusing a non-TLS connection to cache.internal/);
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        redis: { host: "cache.internal", tls: true },
      }),
    ).not.toThrow();
  });

  it("accepts MEGH_ALLOW_INSECURE_BROKER=true for a private network", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MEGH_ALLOW_INSECURE_BROKER", "true");
    expect(() =>
      resolveMessagingConfig({
        transport: "redis",
        url: "redis://cache.internal",
      }),
    ).not.toThrow();
  });

  it("merges retry, dedupe and outbox options", () => {
    const config = resolveMessagingConfig({
      retry: { retries: 5 },
      dedupe: { window: 1000, store: "database" },
      outbox: { pollInterval: 250 },
      source: "megh://billing",
    });
    expect(config.retry).toEqual({ ...DEFAULT_RETRY, retries: 5 });
    expect(config.dedupe).toEqual({ window: 1000, store: "database" });
    expect(config.outbox).toEqual({ pollInterval: 250, batchSize: 100 });
    expect(config.source).toBe("megh://billing");
    expect(resolveMessagingConfig({ dedupe: false }).dedupe).toBe(false);
  });
});
