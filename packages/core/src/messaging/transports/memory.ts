import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  DeadLetter,
  DeliveryHandler,
  MessageEnvelope,
  PublishOptions,
  SubscribeOptions,
  Subscription,
  Transport,
  TransportCapabilities,
} from "../types";

type Group = {
  name: string;
  handlers: DeliveryHandler[];
  next: number;
};

export interface MemoryTransportOptions {
  /**
   * Deliver inside `publish()`, so it resolves after the handlers ran and
   * ignores `delay`. For tests.
   */
  sync?: boolean;
}

/**
 * In-process transport. The default, so `npm run start:dev` needs no
 * broker. Messages never leave the process and are lost on restart.
 */
export class MemoryTransport implements Transport {
  readonly name = "memory";
  readonly capabilities: TransportCapabilities = {
    durable: false,
    distributed: false,
    delay: true,
    replay: false,
    ordering: "per-type",
  };

  private readonly groups = new Map<string, Map<string, Group>>();
  private readonly dead: DeadLetter[] = [];
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly options: MemoryTransportOptions = {}) {}

  async connect(): Promise<void> {}

  async publish(
    envelope: MessageEnvelope,
    options: PublishOptions = {},
  ): Promise<void> {
    // Copy, so a handler mutating the message can't affect other groups.
    const copy = () => JSON.parse(JSON.stringify(envelope)) as MessageEnvelope;

    if (this.options.sync) {
      await Promise.all(
        this.pick(envelope.type).map((handler) => handler(copy())),
      );
      return;
    }

    const deliver = AsyncLocalStorage.bind(() => {
      for (const handler of this.pick(envelope.type)) {
        const run = handler(copy())
          // The bus already logged and dead-lettered; nothing to redeliver in memory.
          .catch(() => undefined)
          .finally(() => this.inFlight.delete(run));
        this.inFlight.add(run);
      }
    });

    // Always defer, so the publishing call stack clears first. Tracked as a
    // timer so whenIdle() sees it.
    const timer = setTimeout(
      () => {
        this.timers.delete(timer);
        deliver();
      },
      Math.max(0, options.delay ?? 0),
    );
    this.timers.add(timer);
  }

  /** Nothing outlives the process here, so there is nothing to keep. */
  async ensureGroup(): Promise<void> {}

  async subscribe(
    type: string,
    options: SubscribeOptions,
    handler: DeliveryHandler,
  ): Promise<Subscription> {
    let byGroup = this.groups.get(type);
    if (!byGroup) this.groups.set(type, (byGroup = new Map()));
    let group = byGroup.get(options.group);
    if (!group) {
      group = { name: options.group, handlers: [], next: 0 };
      byGroup.set(options.group, group);
    }
    group.handlers.push(handler);

    const g = group;
    return {
      close: async () => {
        g.handlers = g.handlers.filter((h) => h !== handler);
        if (g.handlers.length === 0) byGroup!.delete(options.group);
      },
    };
  }

  /** One handler per group, round-robin, like competing consumers. */
  private pick(type: string): DeliveryHandler[] {
    const byGroup = this.groups.get(type);
    if (!byGroup) return [];
    const picked: DeliveryHandler[] = [];
    for (const group of byGroup.values()) {
      if (group.handlers.length === 0) continue;
      picked.push(group.handlers[group.next % group.handlers.length]);
      group.next++;
    }
    return picked;
  }

  async deadLetter(letter: Omit<DeadLetter, "id">): Promise<void> {
    this.dead.push({ ...letter, id: randomUUID() });
    if (this.dead.length > 1000) this.dead.shift();
  }

  async listDeadLetters(limit = 100): Promise<DeadLetter[]> {
    return this.dead.slice(0, limit);
  }

  async retryDeadLetter(id: string): Promise<boolean> {
    const index = this.dead.findIndex((d) => d.id === id);
    if (index < 0) return false;
    const [letter] = this.dead.splice(index, 1);
    const handlers = this.groups.get(letter.envelope.type)?.get(letter.group);
    const handler = handlers?.handlers[0];
    if (handler)
      setImmediate(() => void handler(letter.envelope).catch(() => undefined));
    return true;
  }

  async discardDeadLetter(id: string): Promise<boolean> {
    const index = this.dead.findIndex((d) => d.id === id);
    if (index < 0) return false;
    this.dead.splice(index, 1);
    return true;
  }

  /** Resolve once nothing is delayed or being handled. */
  async whenIdle(): Promise<void> {
    while (this.timers.size > 0 || this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
      if (this.timers.size > 0) await new Promise((r) => setTimeout(r, 5));
    }
  }

  async ping(): Promise<void> {}

  async close(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.groups.clear();
  }

  raw(): unknown {
    return undefined;
  }
}
