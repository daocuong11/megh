import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tiny in-memory stand-in for a node-redis client: just the commands the
 * cache sends, with node-redis's reply shapes (`multi().exec()` returns plain
 * replies, not ioredis's `[err, value]` pairs). TTLs are tracked, not timed.
 */
const fake = vi.hoisted(() => {
  const state = {
    strings: new Map<string, string>(),
    sets: new Map<string, Set<string>>(),
    ttls: new Map<string, number>(),
    clients: [] as any[],
    reset() {
      state.strings.clear();
      state.sets.clear();
      state.ttls.clear();
      state.clients.length = 0;
    },
  };

  const has = (k: string) => state.strings.has(k) || state.sets.has(k);
  const commands = {
    get: (k: string) => state.strings.get(k) ?? null,
    set: (k: string, v: string, opts?: { EX?: number }) => {
      state.strings.set(k, v);
      if (opts?.EX) state.ttls.set(k, opts.EX);
      else state.ttls.delete(k);
      return "OK";
    },
    del: (keys: string | string[]) => {
      let n = 0;
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (state.strings.delete(k) || state.sets.delete(k)) n++;
        state.ttls.delete(k);
      }
      return n;
    },
    exists: (k: string) => (has(k) ? 1 : 0),
    sAdd: (k: string, member: string) => {
      const set = state.sets.get(k) ?? new Set<string>();
      state.sets.set(k, set);
      const added = set.has(member) ? 0 : 1;
      set.add(member);
      return added;
    },
    sMembers: (k: string) => [...(state.sets.get(k) ?? [])],
    ttl: (k: string) => (!has(k) ? -2 : (state.ttls.get(k) ?? -1)),
    expire: (k: string, s: number) => {
      state.ttls.set(k, s);
      return 1;
    },
    persist: (k: string) => (state.ttls.delete(k) ? 1 : 0),
  };

  const createClient = (options: any) => {
    const client: any = {
      options,
      isOpen: false,
      on: () => client,
      connect: async () => {
        client.isOpen = true;
      },
      close: async () => {
        client.isOpen = false;
      },
      destroy: () => {
        client.isOpen = false;
      },
      multi() {
        const queued: Array<() => unknown> = [];
        const chain: any = {
          exec: async () => queued.map((run) => run()),
        };
        for (const [name, fn] of Object.entries(commands)) {
          chain[name] = (...args: any[]) => {
            queued.push(() => (fn as any)(...args));
            return chain;
          };
        }
        return chain;
      },
    };
    for (const [name, fn] of Object.entries(commands)) {
      client[name] = async (...args: any[]) => {
        if (!client.isOpen) throw new Error("The client is closed");
        return (fn as any)(...args);
      };
    }
    state.clients.push(client);
    return client;
  };

  return { state, createClient };
});

vi.mock("@redis/client", () => ({ createClient: fake.createClient }));

import { CacheManager } from "./cache";

describe("CacheManager (redis)", () => {
  beforeEach(() => {
    fake.state.reset();
  });

  afterEach(async () => {
    await CacheManager.close();
  });

  it("stores JSON values with an expiry, through one lazily opened connection", async () => {
    CacheManager.configure({
      provider: "redis",
      redis: { url: "redis://cache:6379" },
    });
    // configure() only prepares the connection; no client exists yet.
    expect(fake.state.clients).toHaveLength(0);

    const cache = new CacheManager();
    await cache.set("user:1", { name: "Ann" }, 120);

    expect(fake.state.clients).toHaveLength(1);
    expect(fake.state.clients[0].options.url).toBe("redis://cache:6379");
    expect(fake.state.strings.get("user:1")).toBe("{\"name\":\"Ann\"}");
    expect(fake.state.ttls.get("user:1")).toBe(120);
    expect(await cache.get("user:1")).toEqual({ name: "Ann" });
  });

  it("returns null for a missing key and deletes keys", async () => {
    CacheManager.configure({ provider: "redis" });
    const cache = new CacheManager();
    expect(await cache.get("nope")).toBeNull();
    await cache.set("k", 1);
    await cache.delete("k");
    expect(await cache.get("k")).toBeNull();
  });

  it("stores without expiry when the ttl is 0", async () => {
    CacheManager.configure({ provider: "redis" });
    await new CacheManager().set("forever", "x", 0);
    expect(fake.state.ttls.has("forever")).toBe(false);
  });

  it("invalidates every key of a tag, and the tag set itself", async () => {
    CacheManager.configure({ provider: "redis" });
    const cache = new CacheManager();
    await cache.set("a", 1, 60, ["users"]);
    await cache.set("b", 2, 60, ["users", "admins"]);
    await cache.set("c", 3, 60, ["admins"]);

    await cache.invalidateTags("users");

    expect(await cache.get("a")).toBeNull();
    expect(await cache.get("b")).toBeNull();
    expect(await cache.get("c")).toBe(3);
    expect(fake.state.sets.has("tag:users")).toBe(false);
  });

  it("keeps a tag set alive as long as its longest-lived key", async () => {
    CacheManager.configure({ provider: "redis" });
    const cache = new CacheManager();
    await cache.set("short", 1, 10, ["t"]);
    expect(fake.state.ttls.get("tag:t")).toBe(10);

    await cache.set("long", 1, 300, ["t"]);
    expect(fake.state.ttls.get("tag:t")).toBe(300);

    // Never shortened by a shorter-lived member.
    await cache.set("short2", 1, 5, ["t"]);
    expect(fake.state.ttls.get("tag:t")).toBe(300);

    // A member without expiry makes the tag set persistent.
    await cache.set("forever", 1, 0, ["t"]);
    expect(fake.state.ttls.has("tag:t")).toBe(false);
  });

  it("closes the shared connection on CacheManager.close()", async () => {
    CacheManager.configure({ provider: "redis" });
    await new CacheManager().set("k", 1);
    const client = fake.state.clients[0];
    expect(client.isOpen).toBe(true);

    await CacheManager.close();
    expect(client.isOpen).toBe(false);
  });

  it("gives an instance with its own options its own connection, closed with it", async () => {
    const cache = new CacheManager({
      provider: "redis",
      redis: { host: "other", port: 6390 },
    });
    await cache.set("k", 1);
    const client = fake.state.clients[0];
    expect(client.options.socket).toMatchObject({ host: "other", port: 6390 });

    await cache.close();
    expect(client.isOpen).toBe(false);
  });
});
