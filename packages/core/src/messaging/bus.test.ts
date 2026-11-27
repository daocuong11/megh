import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageBus } from "./bus";
import { MemoryTransport } from "./transports/memory";
import type { MessageEnvelope, Transport } from "./types";

const buses: MessageBus[] = [];
function bus(config: Parameters<MessageBus["configure"]>[0] = {}) {
  const b = new MessageBus().configure({
    transport: "memory",
    retry: { retries: 0, backoff: 1 },
    ...config,
  });
  buses.push(b);
  return b;
}

afterEach(async () => {
  await Promise.all(buses.splice(0).map((b) => b.reset()));
  vi.unstubAllEnvs();
});

describe("MessageBus", () => {
  it("delivers a message to every group, once each", async () => {
    const b = bus();
    const billing: unknown[] = [];
    const shipping: unknown[] = [];
    await b.listen("order.placed", (data) => void billing.push(data), {
      group: "billing",
    });
    await b.listen("order.placed", (data) => void shipping.push(data), {
      group: "shipping",
    });

    const sent = await b.publish("order.placed", { id: 1 });
    await b.whenIdle();

    expect(billing).toEqual([{ id: 1 }]);
    expect(shipping).toEqual([{ id: 1 }]);
    expect(sent.type).toBe("order.placed");
    expect(b.stats()).toMatchObject({ published: 1, processed: 2, failed: 0 });
  });

  it("shares a group's messages between its consumers", async () => {
    const b = bus();
    const seen: string[] = [];
    await b.listen("job", () => void seen.push("a"), { group: "workers" });
    await b.listen("job", () => void seen.push("b"), { group: "workers" });
    for (let i = 0; i < 4; i++) await b.publish("job", i);
    await b.whenIdle();
    expect(seen.sort()).toEqual(["a", "a", "b", "b"]);
  });

  it("hands the handler the envelope too", async () => {
    const b = bus({ source: "megh://test" });
    let envelope: MessageEnvelope | undefined;
    await b.listen("t", (_data, e) => void (envelope = e), { group: "g" });
    await b.publish("t", 1, { id: "msg-1" });
    await b.whenIdle();
    expect(envelope).toMatchObject({
      id: "msg-1",
      source: "megh://test",
      data: 1,
    });
  });

  it("delays delivery", async () => {
    const b = bus();
    const at: number[] = [];
    await b.listen("later", () => void at.push(Date.now()), { group: "g" });
    const start = Date.now();
    await b.publish("later", 1, { delay: 60 });
    await b.whenIdle();
    expect(at[0] - start).toBeGreaterThanOrEqual(55);
  });

  it("retries with backoff, then dead-letters", async () => {
    const b = bus({ retry: { retries: 2, backoff: 5 } });
    let calls = 0;
    await b.listen(
      "flaky",
      () => {
        calls++;
        throw new Error("boom");
      },
      { group: "g" },
    );
    await b.publish("flaky", { n: 1 });
    await b.whenIdle();

    expect(calls).toBe(3);
    const [dead] = await b.deadLetters();
    expect(dead).toMatchObject({
      group: "g",
      attempts: 3,
      error: { message: "boom" },
      envelope: { type: "flaky", data: { n: 1 } },
    });
    expect(b.stats()).toMatchObject({ retried: 2, failed: 1, processed: 0 });
  });

  it("succeeds on a retry without dead-lettering", async () => {
    const b = bus({ retry: { retries: 2, backoff: 1 } });
    let calls = 0;
    await b.listen(
      "t",
      () => {
        if (++calls < 2) throw new Error("once");
      },
      { group: "g" },
    );
    await b.publish("t", 1);
    await b.whenIdle();
    expect(calls).toBe(2);
    expect(await b.deadLetters()).toEqual([]);
  });

  it("uses a listener's own retry policy over the default", async () => {
    const b = bus({ retry: { retries: 5, backoff: 1 } });
    let calls = 0;
    await b.listen(
      "t",
      () => {
        calls++;
        throw new Error("x");
      },
      { group: "g", retry: { retries: 0 } },
    );
    await b.publish("t", 1);
    await b.whenIdle();
    expect(calls).toBe(1);
  });

  it("retries a dead letter for the failed group only", async () => {
    const b = bus();
    let fail = true;
    const ok: unknown[] = [];
    const other: unknown[] = [];
    await b.listen(
      "t",
      (data) => {
        if (fail) throw new Error("down");
        ok.push(data);
      },
      { group: "flaky" },
    );
    await b.listen("t", (data) => void other.push(data), { group: "steady" });
    await b.publish("t", "hello");
    await b.whenIdle();
    expect(other).toEqual(["hello"]);

    fail = false;
    const [dead] = await b.deadLetters();
    expect(await b.retryDeadLetter(dead.id)).toBe(true);
    await b.whenIdle();
    await new Promise((r) => setTimeout(r, 10));

    expect(ok).toEqual(["hello"]);
    expect(other).toEqual(["hello"]); // not delivered twice
    expect(await b.deadLetters()).toEqual([]);
    expect(await b.retryDeadLetter(dead.id)).toBe(false);
  });

  it("discards a dead letter", async () => {
    const b = bus();
    await b.listen("t", () => Promise.reject(new Error("x")), { group: "g" });
    await b.publish("t", 1);
    await b.whenIdle();
    const [dead] = await b.deadLetters();
    expect(await b.discardDeadLetter(dead.id)).toBe(true);
    expect(await b.deadLetters()).toEqual([]);
    expect(await b.discardDeadLetter(dead.id)).toBe(false);
  });

  it("skips a redelivered copy of a message already handled", async () => {
    const b = bus();
    let calls = 0;
    await b.listen("t", () => void calls++, { group: "g" });
    await b.publish("t", 1, { id: "same" });
    await b.whenIdle();
    await b.publish("t", 1, { id: "same" });
    await b.whenIdle();
    expect(calls).toBe(1);
    expect(b.stats().duplicates).toBe(1);
  });

  it("handles duplicates again with dedupe off", async () => {
    const b = bus();
    let calls = 0;
    await b.listen("t", () => void calls++, { group: "g", dedupe: false });
    await b.publish("t", 1, { id: "same" });
    await b.publish("t", 1, { id: "same" });
    await b.whenIdle();
    expect(calls).toBe(2);
  });

  it("keeps dedupe per group", async () => {
    const b = bus();
    const seen: string[] = [];
    await b.listen("t", () => void seen.push("a"), { group: "a" });
    await b.listen("t", () => void seen.push("b"), { group: "b" });
    await b.publish("t", 1, { id: "one" });
    await b.whenIdle();
    expect(seen.sort()).toEqual(["a", "b"]);
  });

  it("stops delivering once a subscription closes", async () => {
    const b = bus();
    let calls = 0;
    const sub = await b.listen("t", () => void calls++, { group: "g" });
    await sub.close();
    await b.publish("t", 1);
    await b.whenIdle();
    expect(calls).toBe(0);
  });

  it("refuses a delay the transport can't do", async () => {
    const noDelay: Transport = Object.assign(new MemoryTransport(), {
      capabilities: { ...new MemoryTransport().capabilities, delay: false },
    });
    const b = bus({ transport: noDelay });
    await expect(b.publish("t", 1, { delay: 10 })).rejects.toThrow(
      /does not support delayed messages/,
    );
  });

  it("refuses the memory transport for distributed work in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => bus().assertDistributed("A listener")).toThrow(
      /A listener needs a distributed transport, but "memory"/,
    );
    vi.stubEnv("NODE_ENV", "development");
    expect(() => bus().assertDistributed("A listener")).not.toThrow();
  });

  it("can't be reconfigured once connected", async () => {
    const b = bus();
    await b.publish("t", 1);
    expect(() => b.configure({})).toThrow(/must run before the first publish/);
  });

  it("pings the transport", async () => {
    await expect(bus().ping()).resolves.toBeUndefined();
  });

  it("delivers inside publish() with the sync memory transport", async () => {
    const b = bus({ memory: { sync: true } });
    const seen: unknown[] = [];
    await b.listen("t", (d) => void seen.push(d), { group: "g" });
    await b.publish("t", 1);
    expect(seen).toEqual([1]);
  });
});
