import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeghScheduler, resolveLockStore } from "./scheduler";
import { Cron, Interval, ScheduledTask } from "./schedule-decorator";
import { MemoryLockStore } from "../messaging/database";
import { Messaging } from "../messaging/bus";

const runs = { shared: 0, mine: 0, init: 0 };

@ScheduledTask()
class Reports {
  @Interval(1000)
  async shared() {
    runs.shared++;
  }

  @Interval(1000, { perInstance: true })
  async mine() {
    runs.mine++;
  }
}

@ScheduledTask()
class Startup {
  @Cron("0 0 * * *", { runOnInit: true })
  async warm() {
    runs.init++;
  }
}

/** Two "replicas": separate schedulers agreeing through one lock store. */
function replicas(tasks: any[]) {
  const store = new MemoryLockStore();
  return [new MeghScheduler(), new MeghScheduler()].map((s) => {
    s.setLockStore(store);
    s.addTaskClasses(tasks);
    return s;
  });
}

let started: MeghScheduler[] = [];

beforeEach(() => {
  runs.shared = runs.mine = runs.init = 0;
  vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00.500Z") });
});

afterEach(async () => {
  await Promise.all(started.map((s) => s.stopAll()));
  started = [];
  vi.useRealTimers();
});

describe("scheduler locks across replicas", () => {
  it("runs an @Interval job once per tick across replicas", async () => {
    started = replicas([Reports]);
    started.forEach((s) => s.start());

    await vi.advanceTimersByTimeAsync(5000);

    expect(runs.shared).toBe(5); // not 10
  });

  it("runs a perInstance job on every replica", async () => {
    started = replicas([Reports]);
    started.forEach((s) => s.start());

    await vi.advanceTimersByTimeAsync(5000);

    expect(runs.mine).toBe(10);
  });

  it("runs a @Cron job's tick once across replicas", async () => {
    started = replicas([Startup]);
    started.forEach((s) => s.start());

    await vi.advanceTimersByTimeAsync(0);

    expect(runs.init).toBe(1);
  });

  it("runs on its own with no other replica", async () => {
    started = [new MeghScheduler()];
    started[0].setLockStore(new MemoryLockStore());
    started[0].addTaskClasses([Reports]);
    started[0].start();

    await vi.advanceTimersByTimeAsync(3000);

    expect(runs.shared).toBe(3);
    expect(runs.mine).toBe(3);
  });
});

describe("resolveLockStore", () => {
  afterEach(async () => {
    await Messaging.reset();
    vi.unstubAllEnvs();
  });

  it("falls back to memory without Redis or the locks table", async () => {
    Messaging.configure({ transport: "memory" });
    expect((await resolveLockStore()).name).toBe("memory");
  });

  it("uses Redis when only the environment picks it", async () => {
    vi.stubEnv("MEGH_MESSAGING_TRANSPORT", "redis");
    vi.stubEnv("MEGH_MESSAGING_URL", "redis://127.0.0.1:1");
    expect((await resolveLockStore()).name).toBe("redis");
  });

  it("uses Redis with the redis messaging transport", async () => {
    Messaging.configure({ transport: "redis", url: "redis://127.0.0.1:1" });
    expect((await resolveLockStore()).name).toBe("redis");
  });
});
