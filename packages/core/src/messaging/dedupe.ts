import type { NodeRedisClient } from "./redis-client";

/**
 * Remembers which messages a group already handled, so a redelivered copy
 * (at-least-once) does not run twice.
 *
 * `claim` marks a message as in progress and returns false when it is done or
 * already in progress. `complete` marks it done for the window; `release`
 * forgets it, so a later redelivery (or a dead-letter retry) can run.
 */
export interface DedupeStore {
  claim(group: string, id: string): Promise<boolean>;
  complete(group: string, id: string): Promise<void>;
  release(group: string, id: string): Promise<void>;
}

/** An in-progress claim expires after this long, in case the process died. */
const CLAIM_TTL = 5 * 60_000;

export class MemoryDedupeStore implements DedupeStore {
  private readonly entries = new Map<string, number>();
  private lastSweep = Date.now();

  constructor(private readonly window: number) {}

  async claim(group: string, id: string): Promise<boolean> {
    this.sweep();
    const key = `${group}\u0000${id}`;
    const expires = this.entries.get(key);
    if (expires && expires > Date.now()) return false;
    this.entries.set(key, Date.now() + CLAIM_TTL);
    return true;
  }

  async complete(group: string, id: string): Promise<void> {
    this.entries.set(`${group}\u0000${id}`, Date.now() + this.window);
  }

  async release(group: string, id: string): Promise<void> {
    this.entries.delete(`${group}\u0000${id}`);
  }

  private sweep() {
    const now = Date.now();
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, expires] of this.entries) {
      if (expires <= now) this.entries.delete(key);
    }
  }
}

export class RedisDedupeStore implements DedupeStore {
  constructor(
    private readonly client: () => NodeRedisClient,
    private readonly window: number,
    private readonly prefix = "megh",
  ) {}

  private key(group: string, id: string) {
    return `${this.prefix}:dedupe:${group}:${id}`;
  }

  async claim(group: string, id: string): Promise<boolean> {
    const result = await this.client().set(this.key(group, id), "processing", {
      NX: true,
      PX: CLAIM_TTL,
    });
    return result === "OK";
  }

  async complete(group: string, id: string): Promise<void> {
    await this.client().set(this.key(group, id), "done", { PX: this.window });
  }

  async release(group: string, id: string): Promise<void> {
    await this.client().del(this.key(group, id));
  }
}
