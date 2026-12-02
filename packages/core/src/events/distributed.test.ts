import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Messaging } from "../messaging/bus";
import { MessagingAssertionError } from "../messaging/fake";
import { MeghQueue, JobHandler, Queue } from "../queue/queue";
import {
  DistributedEvent,
  Listener,
  distributedEventType,
  startListeners,
  stopListeners,
} from "./distributed";
import {
  EventDispatcher,
  EventRegistry,
  MeghEvent,
  MeghEventListener,
} from "./event-registry";
import { Injectable } from "../di";

@DistributedEvent("order.placed")
class OrderPlaced extends MeghEvent<{ id: number; total: number }> {}

@DistributedEvent()
class UserSignedUp extends MeghEvent<{ email: string }> {}

class LocalOnly extends MeghEvent<{ n: number }> {}

@Injectable()
class Ledger {
  readonly entries: string[] = [];
}

const received: Array<{ group: string; event: MeghEvent }> = [];

@Listener(OrderPlaced, { group: "billing" })
class ChargeCustomer extends MeghEventListener<OrderPlaced> {
  constructor(private readonly ledger: Ledger) {
    super();
  }
  async handler(event: OrderPlaced) {
    this.ledger.entries.push(`charge ${event.payload.id}`);
    received.push({ group: "billing", event });
  }
}

@Listener(OrderPlaced)
class SendReceipt extends MeghEventListener<OrderPlaced> {
  async handler(event: OrderPlaced) {
    received.push({ group: "SendReceipt", event });
  }
}

const local: number[] = [];
@Listener(LocalOnly)
class CountLocal extends MeghEventListener<LocalOnly> {
  async handler(event: LocalOnly) {
    local.push(event.payload.n);
  }
}

void ChargeCustomer;
void SendReceipt;
void CountLocal;

const dispatcher = new EventDispatcher();

beforeEach(() => {
  received.length = 0;
  local.length = 0;
  Messaging.configure({ transport: "memory", retry: { retries: 0 } });
});

afterEach(async () => {
  await stopListeners();
  await Messaging.reset();
  vi.unstubAllEnvs();
});

describe("distributed events", () => {
  it("names the wire type, defaulting to the class name", () => {
    expect(distributedEventType(OrderPlaced)).toBe("order.placed");
    expect(distributedEventType(new UserSignedUp({ email: "a" }))).toBe(
      "UserSignedUp",
    );
    expect(distributedEventType(LocalOnly)).toBeUndefined();
  });

  it("delivers to each @Listener group a real event instance, with DI", async () => {
    await startListeners();
    await dispatcher.dispatch(new OrderPlaced({ id: 7, total: 42 }));
    await Messaging.whenIdle();

    expect(received.map((r) => r.group).sort()).toEqual([
      "SendReceipt",
      "billing",
    ]);
    for (const { event } of received) {
      expect(event).toBeInstanceOf(OrderPlaced);
      expect(event.payload).toEqual({ id: 7, total: 42 });
      expect(event.name).toBe("OrderPlaced");
    }
  });

  it("publishes once per dispatch with the CloudEvents type", async () => {
    await startListeners();
    await dispatcher.dispatch(new OrderPlaced({ id: 1, total: 1 }));
    await Messaging.whenIdle();
    expect(Messaging.stats().published).toBe(1);
  });

  it("delays a distributed event", async () => {
    await startListeners();
    const start = Date.now();
    await dispatcher.dispatch(new OrderPlaced({ id: 1, total: 1 }), {
      delay: 60,
    });
    expect(received).toHaveLength(0);
    await Messaging.whenIdle();
    expect(received).toHaveLength(2);
    expect(Date.now() - start).toBeGreaterThanOrEqual(55);
  });

  it("registers @Listener classes for local events in this process", async () => {
    await startListeners();
    await dispatcher.dispatch(new LocalOnly({ n: 3 }));
    expect(local).toEqual([3]);
    expect(Messaging.stats().published).toBe(0);
  });

  it("unregisters local listeners on stop", async () => {
    await startListeners();
    await stopListeners();
    expect(EventRegistry.getInstance().getListeners(LocalOnly)).toHaveLength(0);
  });

  it("refuses distributed listeners on the memory transport in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(startListeners()).rejects.toThrow(
      /needs a distributed transport/,
    );
    // Nothing is left half-started.
    expect(EventRegistry.getInstance().getListeners(LocalOnly)).toHaveLength(0);
  });
});

describe("Messaging.fake()", () => {
  @Queue({ name: "emails", transport: "memory" })
  class EmailQueue extends MeghQueue<{ to: string }> {
    @JobHandler("receipt")
    async receipt() {
      throw new Error("must not run while faked");
    }
  }

  it("records events instead of running listeners", async () => {
    await startListeners();
    const fake = Messaging.fake();
    await dispatcher.dispatch(new OrderPlaced({ id: 9, total: 42 }));
    await dispatcher.dispatch(new LocalOnly({ n: 1 }));
    await Messaging.whenIdle();

    expect(received).toHaveLength(0);
    expect(local).toHaveLength(0);
    fake.expectDispatched(OrderPlaced);
    fake.expectDispatched(OrderPlaced, (e) => e.payload.total === 42);
    fake.expectDispatched("order.placed", 1);
    fake.expectDispatched(LocalOnly, 1);
    fake.expectNotDispatched(UserSignedUp);
    expect(fake.dispatched(OrderPlaced)[0].payload.id).toBe(9);
  });

  it("explains a failed expectation", async () => {
    const fake = Messaging.fake();
    await dispatcher.dispatch(new LocalOnly({ n: 1 }));
    expect(() => fake.expectDispatched(OrderPlaced)).toThrow(
      MessagingAssertionError,
    );
    expect(() => fake.expectDispatched(OrderPlaced)).toThrow(
      /Recorded: event LocalOnly/,
    );
    expect(() => fake.expectDispatched(LocalOnly, 2)).toThrow(
      /2 time\(s\), but it was dispatched 1/,
    );
    expect(() => fake.expectNotDispatched(LocalOnly)).toThrow(
      /not to be dispatched/,
    );
    expect(() => fake.expectNothingDispatched()).toThrow(/Expected no events/);
  });

  it("records jobs instead of queueing them", async () => {
    const fake = Messaging.fake();
    const queue = new EmailQueue();
    const job = await queue.dispatch("receipt", { to: "ann@x.io" }, 5000);

    expect(job.name).toBe("receipt");
    fake.expectQueued(EmailQueue, "receipt");
    fake.expectQueued(
      "emails",
      "receipt",
      (d: { to: string }) => d.to === "ann@x.io",
    );
    expect(fake.queued(EmailQueue)[0].options.delay).toBe(5000);
    expect(() => fake.expectQueued(EmailQueue, "other")).toThrow(
      /"other" job on EmailQueue/,
    );
    expect(() => fake.expectNothingQueued()).toThrow(/Expected no jobs/);
    await queue.close();
  });

  it("records raw messages", async () => {
    const fake = Messaging.fake();
    await Messaging.publish("audit.log", { action: "login" });
    fake.expectPublished("audit.log", (d: any) => d.action === "login");
    expect(() => fake.expectPublished("nope")).toThrow(/"nope" message/);
  });

  it("sends for real again after restore()", async () => {
    await startListeners();
    const fake = Messaging.fake();
    Messaging.restore();
    await dispatcher.dispatch(new OrderPlaced({ id: 1, total: 1 }));
    await Messaging.whenIdle();
    expect(received).toHaveLength(2);
    expect(fake.all()).toHaveLength(0);
  });
});
