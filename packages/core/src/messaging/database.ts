/**
 * Locks and dedupe kept in the app's database (through the registered
 * `MessagingStore`, which Megh ORM provides), plus Redis and in-memory locks.
 *
 * The tables come from a migration; `megh make:messaging` writes it:
 *
 * ```ts
 * import { defineMigration, createMessagingTables, dropMessagingTables } from "@meghjs/core";
 *
 * export default defineMigration({
 *   up: (schema) => createMessagingTables(schema),
 *   down: (schema) => dropMessagingTables(schema),
 * });
 * ```
 */
import { createHash } from "node:crypto";
import type { DedupeStore } from "./dedupe";
import {
  getMessagingStore,
  requireMessagingStore,
  type MessagingTable,
} from "./store";

export {
  OUTBOX_TABLE,
  LOCKS_TABLE,
  DEDUPE_TABLE,
  setMessagingStore,
  getMessagingStore,
} from "./store";
export type { MessagingStore, OutboxRecord, MessagingTable } from "./store";

/** Whether a database is connected and has the messaging `table`. */
export async function databaseHasTable(
  table: MessagingTable,
): Promise<boolean> {
  const store = getMessagingStore();
  if (!store) return false;
  try {
    return await store.hasTable(table);
  } catch {
    return false;
  }
}

// ─── Dedupe ─────────────────────────────────────────────────────────────────

/** An in-progress claim expires after this long, in case the process died. */
const CLAIM_TTL = 5 * 60_000;

/** Processed message IDs in `megh_dedupe`, shared by every replica. */
export class DatabaseDedupeStore implements DedupeStore {
  constructor(private readonly window: number) {}

  private key(group: string, id: string) {
    // Fixed length, whatever the group and ID.
    return createHash("sha256").update(`${group}\u0000${id}`).digest("hex");
  }

  private get store() {
    return requireMessagingStore("dedupe.store \"database\"");
  }

  async claim(group: string, id: string): Promise<boolean> {
    const now = Date.now();
    return this.store.dedupeClaim(this.key(group, id), now, now + CLAIM_TTL);
  }

  async complete(group: string, id: string): Promise<void> {
    await this.store.dedupeComplete(
      this.key(group, id),
      Date.now() + this.window,
    );
  }

  async release(group: string, id: string): Promise<void> {
    await this.store.dedupeRelease(this.key(group, id));
  }
}

// ─── Locks ──────────────────────────────────────────────────────────────────

/** A lock that at most one process holds until it expires. */
export interface LockStore {
  readonly name: string;
  /** Take `key` for `ttlMs`. False when someone else holds it. */
  acquire(key: string, ttlMs: number, owner: string): Promise<boolean>;
}

/** Locks in this process only: right for a single instance. */
export class MemoryLockStore implements LockStore {
  readonly name = "memory";
  private readonly held = new Map<string, number>();

  async acquire(key: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    for (const [k, expires] of this.held) {
      if (expires <= now) this.held.delete(k);
    }
    if (this.held.has(key)) return false;
    this.held.set(key, now + ttlMs);
    return true;
  }
}

/** Locks as rows in `megh_locks`: inserting the key is taking the lock. */
export class DatabaseLockStore implements LockStore {
  readonly name = "database";
  private lastSweep = 0;

  async acquire(key: string, ttlMs: number, owner: string): Promise<boolean> {
    const store = requireMessagingStore("Database scheduler locks");
    const now = Date.now();
    if (now - this.lastSweep > 60_000) {
      this.lastSweep = now;
      await store.lockSweep(now);
    }
    return store.lockAcquire(key, owner, now, now + ttlMs);
  }
}

/** Locks in Redis: `SET key owner NX PX ttl`. */
export class RedisLockStore implements LockStore {
  readonly name = "redis";

  constructor(
    private readonly client: () => Promise<any>,
    private readonly prefix = "megh",
  ) {}

  async acquire(key: string, ttlMs: number, owner: string): Promise<boolean> {
    const client = await this.client();
    const result = await client.set(`${this.prefix}:lock:${key}`, owner, {
      NX: true,
      PX: ttlMs,
    });
    return result === "OK";
  }
}
