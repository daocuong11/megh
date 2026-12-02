import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BullMQ is the Redis engine behind MeghQueue. Replace it with fakes so these
// tests exercise Megh's own wiring without a Redis server.
const { queueInstances, workerInstances, FakeQueue, FakeWorker } = vi.hoisted(
  () => {
    const queueInstances: any[] = [];
    const workerInstances: any[] = [];

    class FakeQueue {
      name: string;
      opts: any;
      added: Array<{ name: string; data: any; options: any }> = [];
      closed = false;

      constructor(name: string, opts?: any) {
        this.name = name;
        this.opts = opts;
        queueInstances.push(this);
      }

      on() {
        return this;
      }
      add(name: string, data: any, options?: any) {
        const job = { name, data, options };
        this.added.push(job);
        return Promise.resolve(job);
      }
      async pause() {}
      async resume() {}
      async close() {
        this.closed = true;
      }
      async getJob() {
        return undefined;
      }
      async getJobs() {
        return [];
      }
      async clean() {
        return [];
      }
    }

    class FakeWorker {
      name: string;
      processor: (job: any) => Promise<any>;
      opts: any;
      listeners: Record<string, Function[]> = {};
      closed = false;

      constructor(
        name: string,
        processor: (job: any) => Promise<any>,
        opts?: any,
      ) {
        this.name = name;
        this.processor = processor;
        this.opts = opts;
        workerInstances.push(this);
      }

      on(event: string, fn: Function) {
        (this.listeners[event] ??= []).push(fn);
        return this;
      }

      async close() {
        this.closed = true;
      }
    }

    return { queueInstances, workerInstances, FakeQueue, FakeWorker };
  },
);

vi.mock("bullmq", () => ({ Queue: FakeQueue, Worker: FakeWorker }));

import { MeghQueue, JobHandler, Queue } from "./queue";
import { setQueueTransport } from "./backends";

beforeEach(() => {
  queueInstances.length = 0;
  workerInstances.length = 0;
  // These tests cover the BullMQ (redis) backend; memory is the default.
  setQueueTransport("redis");
});

afterEach(() => {
  setQueueTransport(undefined);
  vi.unstubAllEnvs();
});

describe("MeghQueue", () => {
  class PlainQueue extends MeghQueue<{ id: number }> {}

  it("creates the BullMQ queue with a node-redis connection and Megh's prefix", () => {
    const q = new PlainQueue("emails", {
      redis: { url: "redis://cache:6380", prefix: "shop" },
    });

    const raw = q.raw() as any;
    expect(q.transport).toBe("redis");
    expect(raw).toBeInstanceOf(FakeQueue);
    expect(raw.name).toBe("emails");
    expect(raw.opts.prefix).toBe("shop:bull");
    // A node-redis client (not ioredis): BullMQ detects it by sendCommand + isOpen.
    expect(typeof raw.opts.connection.sendCommand).toBe("function");
    expect("isOpen" in raw.opts.connection).toBe(true);
  });

  it("does not start a worker when there is nothing to process", () => {
    new PlainQueue("emails").startWorker();
    expect(workerInstances).toHaveLength(0);
  });

  describe("producing jobs", () => {
    it("adds an unnamed job under the queue name", async () => {
      const q = new PlainQueue("emails");
      await q.add({ id: 1 });

      const [job] = (q.raw() as any).added;
      expect(job.name).toBe("emails");
      expect(job.data).toEqual({ id: 1 });
    });

    it("adds a named job", async () => {
      const q = new PlainQueue("emails");
      await q.add("welcome", { id: 1 });

      const [job] = (q.raw() as any).added;
      expect(job.name).toBe("welcome");
      expect(job.data).toEqual({ id: 1 });
    });

    it("applies a delay", async () => {
      const q = new PlainQueue("emails");
      await q.delay({ id: 1 }, 500);

      expect((q.raw() as any).added[0].options.delay).toBe(500);
    });

    it("applies a delay to a named job", async () => {
      const q = new PlainQueue("emails");
      await q.delay("welcome", { id: 1 }, 500);

      const [job] = (q.raw() as any).added;
      expect(job.name).toBe("welcome");
      expect(job.options.delay).toBe(500);
    });

    it("dispatches a named job, with and without delay", async () => {
      const q = new PlainQueue("emails");
      await q.dispatch("welcome", { id: 1 });
      await q.dispatch("reminder", { id: 2 }, 1000);

      const added = (q.raw() as any).added;
      expect(added[0].name).toBe("welcome");
      expect(added[0].options?.delay).toBeUndefined();
      expect(added[1].options.delay).toBe(1000);
    });
  });

  describe("@JobHandler", () => {
    it("routes each named job to its handler", async () => {
      const seen: string[] = [];

      class NamedQueue extends MeghQueue<any> {
        @JobHandler("welcome")
        async welcome() {
          seen.push("welcome");
          return "welcomed";
        }

        @JobHandler("reminder")
        async reminder() {
          seen.push("reminder");
        }
      }

      const q = new NamedQueue("emails").startWorker();
      const worker = workerInstances[0];

      await expect(
        worker.processor({ name: "welcome", data: {} }),
      ).resolves.toBe("welcomed");
      await worker.processor({ name: "reminder", data: {} });

      expect(seen).toEqual(["welcome", "reminder"]);
      expect(q.hasWorker()).toBe(true);
    });

    // Regression: metadata was written to the declaring prototype but read from
    // Object.getPrototypeOf(this), so handlers on a base class were dropped.
    it("inherits handlers declared on a base class", async () => {
      const seen: string[] = [];

      class BaseQueue extends MeghQueue<any> {
        @JobHandler("base-job")
        async baseJob() {
          seen.push("base");
        }
      }

      class ChildQueue extends BaseQueue {
        @JobHandler("child-job")
        async childJob() {
          seen.push("child");
        }
      }

      new ChildQueue("emails").startWorker();
      const worker = workerInstances[0];

      await worker.processor({ name: "base-job", data: {} });
      await worker.processor({ name: "child-job", data: {} });

      expect(seen).toEqual(["base", "child"]);
    });

    it("lets a subclass override a base handler of the same name", async () => {
      const seen: string[] = [];

      class BaseQueue extends MeghQueue<any> {
        @JobHandler("run")
        async run() {
          seen.push("base");
        }
      }

      class ChildQueue extends BaseQueue {
        @JobHandler("run")
        async runOverride() {
          seen.push("child");
        }
      }

      new ChildQueue("jobs").startWorker();
      await workerInstances[0].processor({ name: "run", data: {} });

      expect(seen).toEqual(["child"]);
    });

    it("does not leak handlers between sibling classes", async () => {
      class QueueA extends MeghQueue<any> {
        @JobHandler("a-job")
        async a() {}
      }
      class QueueB extends MeghQueue<any> {
        @JobHandler("b-job")
        async b() {}
      }

      new QueueA("a").startWorker();
      new QueueB("b").startWorker();

      await expect(
        workerInstances[1].processor({ name: "a-job", data: {} }),
      ).rejects.toThrow(/No handler registered for job "a-job"/);
    });
  });

  describe("fallback handler", () => {
    it("uses handler() for jobs with no named match", async () => {
      const seen: string[] = [];

      class FallbackQueue extends MeghQueue<any> {
        async handler(job: any) {
          seen.push(job.name);
          return "handled";
        }
      }

      new FallbackQueue("emails").startWorker();
      await expect(
        workerInstances[0].processor({ name: "anything", data: {} }),
      ).resolves.toBe("handled");
      expect(seen).toEqual(["anything"]);
    });

    it("prefers a named handler over the fallback", async () => {
      const seen: string[] = [];

      class MixedQueue extends MeghQueue<any> {
        @JobHandler("named")
        async named() {
          seen.push("named");
        }
        async handler() {
          seen.push("fallback");
        }
      }

      new MixedQueue("emails").startWorker();
      const worker = workerInstances[0];

      await worker.processor({ name: "named", data: {} });
      await worker.processor({ name: "other", data: {} });

      expect(seen).toEqual(["named", "fallback"]);
    });

    it("throws for an unmatched job when there is no fallback", async () => {
      class NamedOnly extends MeghQueue<any> {
        @JobHandler("known")
        async known() {}
      }

      new NamedOnly("emails").startWorker();

      await expect(
        workerInstances[0].processor({ name: "unknown", data: {} }),
      ).rejects.toThrow(/No handler registered for job "unknown"/);
    });
  });

  describe("lifecycle", () => {
    it("starts the worker at most once", () => {
      class Q extends MeghQueue<any> {
        async handler() {}
      }

      const q = new Q("emails");
      q.startWorker();
      q.startWorker();

      expect(workerInstances).toHaveLength(1);
    });

    it("refuses event listeners before the worker starts", () => {
      const q = new PlainQueue("emails");
      expect(() => q.on("completed", () => {})).toThrow(
        /before the worker has started/,
      );
    });

    it("registers listeners once started", () => {
      class Q extends MeghQueue<any> {
        async handler() {}
      }

      const q = new Q("emails").startWorker();
      q.on("completed", () => {});

      expect(workerInstances[0].listeners.completed).toHaveLength(1);
    });

    it("closes both the worker and the queue", async () => {
      class Q extends MeghQueue<any> {
        async handler() {}
      }

      const q = new Q("emails").startWorker();
      await q.close();

      expect(workerInstances[0].closed).toBe(true);
      expect((q.raw() as any).closed).toBe(true);
    });
  });

  describe("@Queue", () => {
    it("configures the queue and starts its worker", () => {
      @Queue({ name: "decorated" })
      class DecoratedQueue extends MeghQueue<any> {
        @JobHandler("go")
        async go() {}
      }

      const q = new DecoratedQueue();

      expect((q.raw() as any).name).toBe("decorated");
      expect(q.hasWorker()).toBe(true);
    });

    it("keeps the original class name", () => {
      @Queue({ name: "named" })
      class MyQueue extends MeghQueue<any> {}

      expect(MyQueue.name).toBe("MyQueue");
    });

    it("uses the decorator's handler when the class defines none", async () => {
      const handler = vi.fn().mockResolvedValue("from-config");

      @Queue({ name: "cfg", handler })
      class ConfigQueue extends MeghQueue<any> {}

      new ConfigQueue();
      await expect(
        workerInstances[0].processor({ name: "any", data: {} }),
      ).resolves.toBe("from-config");
      expect(handler).toHaveBeenCalled();
    });
  });

  describe("transport", () => {
    it("reports attemptsMade counting the current attempt", async () => {
      let seen = -1;
      class Q extends MeghQueue<any> {
        async handler(job: any) {
          seen = job.attemptsMade;
        }
      }
      new Q("emails").startWorker();
      // BullMQ passes 0 on the first run; handlers see 1, as on every transport.
      await workerInstances[0].processor({
        name: "x",
        data: {},
        attemptsMade: 0,
      });
      expect(seen).toBe(1);
    });

    it("defaults to memory when nothing picks a transport", () => {
      setQueueTransport(undefined);
      vi.stubEnv("MEGH_QUEUE_TRANSPORT", "");
      vi.stubEnv("MEGH_MESSAGING_TRANSPORT", "");
      const q = new PlainQueue("emails");
      expect(q.transport).toBe("memory");
      expect(queueInstances).toHaveLength(0);
    });

    it("reads MEGH_QUEUE_TRANSPORT", () => {
      setQueueTransport(undefined);
      vi.stubEnv("MEGH_QUEUE_TRANSPORT", "redis");
      expect(new PlainQueue("emails").transport).toBe("redis");
    });

    it("refuses an implicit memory queue in production", () => {
      setQueueTransport(undefined);
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("MEGH_QUEUE_TRANSPORT", "");
      vi.stubEnv("MEGH_MESSAGING_TRANSPORT", "");
      expect(() => new PlainQueue("emails")).toThrow(
        /would run in memory in production/,
      );
    });

    it("allows memory in production when chosen explicitly", () => {
      setQueueTransport(undefined);
      vi.stubEnv("NODE_ENV", "production");
      expect(new PlainQueue("emails", { transport: "memory" }).transport).toBe(
        "memory",
      );
    });

    it("keeps BullMQ's default key prefix, so queued jobs survive an upgrade", () => {
      const q = new PlainQueue("emails");
      expect((q.raw() as any).opts.prefix).toBe("bull");
    });

    it("refuses a clear-text remote Redis for queues in production", () => {
      setQueueTransport(undefined);
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("MEGH_QUEUE_TRANSPORT", "redis");
      vi.stubEnv("MEGH_REDIS_URL", "redis://cache.internal:6379");
      expect(() => new PlainQueue("emails")).toThrow(/Refusing a non-TLS/);
      vi.stubEnv("MEGH_REDIS_URL", "rediss://cache.internal:6380");
      expect(new PlainQueue("emails").transport).toBe("redis");
    });

    it("rejects an unknown transport", () => {
      expect(() => setQueueTransport("kafka" as any)).toThrow(
        /Unknown queue transport "kafka"/,
      );
    });
  });
});
