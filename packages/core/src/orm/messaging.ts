/**
 * Megh ORM's side of messaging: the tables, and the `MessagingStore` that
 * messaging uses for the outbox, scheduler locks and dedupe. Registered when
 * the ORM gets a connection (see `setConnection`).
 */
import { DB } from "./db";
import { activeTransaction, getConnection, hasConnection } from "./connection";
import { Schema } from "./schema";
import {
  DEDUPE_TABLE,
  LOCKS_TABLE,
  OUTBOX_TABLE,
  type MessagingStore,
  type MessagingTable,
  type OutboxRecord,
} from "./core";

const TABLES: Record<MessagingTable, string> = {
  outbox: OUTBOX_TABLE,
  locks: LOCKS_TABLE,
  dedupe: DEDUPE_TABLE,
};

/** Create the outbox, locks and dedupe tables. For a migration's `up`. */
export async function createMessagingTables(schema: Schema): Promise<void> {
  await schema.create(OUTBOX_TABLE, (table) => {
    table.string("id", 64).primary();
    table.string("type", 255);
    // The full CloudEvents envelope, as published.
    table.text("envelope");
    table.integer("delay").nullable();
    table.bigInteger("created_at");
    table.integer("attempts").default(0);
    table.text("last_error").nullable();
    // A relay publishing the row holds it until then (ms since epoch).
    table.bigInteger("claimed_until").nullable();
    table.index("created_at");
  });
  await schema.create(LOCKS_TABLE, (table) => {
    table.string("key", 255).primary();
    table.string("owner", 255);
    table.bigInteger("expires_at");
    table.index("expires_at");
  });
  await schema.create(DEDUPE_TABLE, (table) => {
    // sha256 of group + message ID.
    table.string("key", 64).primary();
    table.string("state", 16);
    table.bigInteger("expires_at");
    table.index("expires_at");
  });
}

/** Drop the messaging tables. For a migration's `down`. */
export async function dropMessagingTables(schema: Schema): Promise<void> {
  await schema.dropIfExists(DEDUPE_TABLE);
  await schema.dropIfExists(LOCKS_TABLE);
  await schema.dropIfExists(OUTBOX_TABLE);
}

/**
 * Insert a row whose primary key is the lock. A failed insert means "taken"
 * only when the row is really there; anything else (a missing table, a
 * dropped connection) is rethrown, so it can't pass for "already done".
 */
async function insertUnique(
  table: string,
  key: string,
  row: Record<string, unknown>,
): Promise<boolean> {
  try {
    await DB.table(table).insert(row);
    return true;
  } catch (err) {
    const exists = await DB.table(table)
      .where("key", key)
      .first()
      .catch(() => undefined);
    if (exists) return false;
    throw err;
  }
}

const FREE = "(claimed_until IS NULL OR claimed_until < ?)";

export const ormMessagingStore: MessagingStore = {
  inTransaction: () => !!activeTransaction(),

  async hasTable(table) {
    if (!hasConnection()) return false;
    return new Schema(getConnection()).hasTable(TABLES[table]);
  },

  async outboxInsert(row) {
    await DB.table(OUTBOX_TABLE).insert({
      id: row.id,
      type: row.type,
      envelope: row.envelope,
      delay: row.delay,
      created_at: row.createdAt,
      attempts: 0,
      last_error: null,
      claimed_until: null,
    });
  },

  async outboxDue(now, limit) {
    const rows = await DB.table(OUTBOX_TABLE)
      .whereRaw(FREE, [now])
      .orderBy("created_at")
      .limit(limit)
      .get();
    return rows.map((r: any): OutboxRecord => ({
      id: String(r.id),
      envelope: String(r.envelope),
      delay: r.delay == null ? null : Number(r.delay),
      attempts: Number(r.attempts ?? 0),
    }));
  },

  async outboxClaim(id, now, until) {
    // Conditional UPDATE instead of FOR UPDATE SKIP LOCKED: it works the same
    // on every dialect, SQLite and SQL Server included.
    const changed = await DB.table(OUTBOX_TABLE)
      .where("id", id)
      .whereRaw(FREE, [now])
      .update({ claimed_until: until });
    return changed === 1;
  },

  async outboxDelete(id) {
    await DB.table(OUTBOX_TABLE).where("id", id).delete();
  },

  async outboxFailed(id, attempts, error, retryAt) {
    await DB.table(OUTBOX_TABLE)
      .where("id", id)
      .update({ attempts, last_error: error, claimed_until: retryAt });
  },

  async lockAcquire(key, owner, now, expiresAt) {
    await DB.table(LOCKS_TABLE)
      .where("key", key)
      .where("expires_at", "<", now)
      .delete();
    return insertUnique(LOCKS_TABLE, key, {
      key,
      owner,
      expires_at: expiresAt,
    });
  },

  async lockSweep(now) {
    await DB.table(LOCKS_TABLE).where("expires_at", "<", now).delete();
  },

  async dedupeClaim(key, now, expiresAt) {
    // An expired entry (a crashed claim, or past the window) no longer counts.
    await DB.table(DEDUPE_TABLE)
      .where("key", key)
      .where("expires_at", "<", now)
      .delete();
    return insertUnique(DEDUPE_TABLE, key, {
      key,
      state: "processing",
      expires_at: expiresAt,
    });
  },

  async dedupeComplete(key, expiresAt) {
    await DB.table(DEDUPE_TABLE)
      .where("key", key)
      .update({ state: "done", expires_at: expiresAt });
  },

  async dedupeRelease(key) {
    await DB.table(DEDUPE_TABLE).where("key", key).delete();
  },
};
