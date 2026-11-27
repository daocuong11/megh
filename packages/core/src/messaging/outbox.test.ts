import "reflect-metadata";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import Database from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { Model } from "../orm/model";
import { DB } from "../orm/db";
import { Schema } from "../orm/schema";
import { MessageBus } from "./bus";
import { createMessagingTables, dropMessagingTables } from "../orm/messaging";
import {
  DatabaseDedupeStore,
  DatabaseLockStore,
  OUTBOX_TABLE,
  LOCKS_TABLE,
  DEDUPE_TABLE,
  databaseHasTable,
} from "./database";
import { MemoryTransport } from "./transports/memory";

let db: Kysely<any>;

beforeAll(async () => {
  db = new Kysely<any>({
    dialect: new SqliteDialect({ database: new Database(":memory:") }),
  });
  Model.useConnection(db);
  await createMessagingTables(new Schema(db));
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  for (const t of [OUTBOX_TABLE, LOCKS_TABLE, DEDUPE_TABLE])
    await DB.table(t).delete();
});

const buses: MessageBus[] = [];
afterEach(async () => {
  await Promise.all(buses.splice(0).map((b) => b.reset()));
});

function outboxBus(outbox: boolean | object = true) {
  const transport = new MemoryTransport();
  const published: unknown[] = [];
  const b = new MessageBus().configure({
    transport,
    outbox: outbox as any,
    retry: { retries: 0 },
  });
  buses.push(b);
  return { b, transport, published };
}

describe("messaging tables", () => {
  it("creates and drops the outbox, locks and dedupe tables", async () => {
    expect(await databaseHasTable("outbox")).toBe(true);
    expect(await databaseHasTable("locks")).toBe(true);
    expect(await databaseHasTable("dedupe")).toBe(true);

    const other = new Kysely<any>({
      dialect: new SqliteDialect({ database: new Database(":memory:") }),
    });
    const schema = new Schema(other);
    await createMessagingTables(schema);
    await dropMessagingTables(schema);
    expect(await schema.hasTable(OUTBOX_TABLE)).toBe(false);
    await other.destroy();
  });
});

describe("outbox", () => {
  it("stores a message inside a transaction and publishes it after commit", async () => {
    const { b } = outboxBus();
    const seen: unknown[] = [];
    await b.listen("order.placed", (d) => void seen.push(d), { group: "g" });

    await DB.transaction(async () => {
      await b.publish("order.placed", { id: 1 });
      // Stored, not sent: it commits with the transaction.
      expect(await DB.table(OUTBOX_TABLE).count()).toBe(1);
    });
    expect(seen).toEqual([]);

    expect(await b.flushOutbox()).toBe(1);
    await b.whenIdle();
    expect(seen).toEqual([{ id: 1 }]);
    expect(await DB.table(OUTBOX_TABLE).count()).toBe(0);
  });

  it("keeps nothing when the transaction rolls back", async () => {
    const { b } = outboxBus();
    await expect(
      DB.transaction(async () => {
        await b.publish("order.placed", { id: 2 });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await DB.table(OUTBOX_TABLE).count()).toBe(0);
  });

  it("publishes directly outside a transaction, unless outbox: true", async () => {
    const { b } = outboxBus();
    await b.publish("t", 1);
    expect(await DB.table(OUTBOX_TABLE).count()).toBe(0);

    await b.publish("t", 2, { outbox: true });
    expect(await DB.table(OUTBOX_TABLE).count()).toBe(1);
  });

  it("publishes directly in a transaction with outbox: false", async () => {
    const { b } = outboxBus();
    await DB.transaction(async () => {
      await b.publish("t", 1, { outbox: false });
    });
    expect(await DB.table(OUTBOX_TABLE).count()).toBe(0);
  });

  it("is off in transactions unless messaging.outbox is set", async () => {
    const { b } = outboxBus(false);
    await DB.transaction(async () => {
      await b.publish("t", 1);
    });
    expect(await DB.table(OUTBOX_TABLE).count()).toBe(0);
  });

  it("keeps the envelope (ID and time) it was created with", async () => {
    const { b } = outboxBus();
    let delivered: any;
    await b.listen("t", (_d, e) => void (delivered = e), { group: "g" });
    const sent = await b.publish("t", 1, { outbox: true });
    await b.flushOutbox();
    await b.whenIdle();
    expect(delivered.id).toBe(sent.id);
    expect(delivered.time).toBe(sent.time);
  });

  it("keeps a failed publish for a later retry, with backoff", async () => {
    const { b, transport } = outboxBus();
    await b.publish("t", 1, { outbox: true });
    const spy = vi
      .spyOn(transport, "publish")
      .mockRejectedValueOnce(new Error("broker down"));

    expect(await b.flushOutbox()).toBe(0);
    const [row] = (await DB.table(OUTBOX_TABLE).get()) as any[];
    expect(Number(row.attempts)).toBe(1);
    expect(row.last_error).toBe("broker down");
    expect(Number(row.claimed_until)).toBeGreaterThan(Date.now());

    // Not due yet.
    expect(await b.flushOutbox()).toBe(0);
    // Once due, it goes out.
    await DB.table(OUTBOX_TABLE).update({ claimed_until: 0 });
    expect(await b.flushOutbox()).toBe(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("lets only one relay publish a row", async () => {
    const one = outboxBus();
    const two = outboxBus();
    await one.b.publish("t", 1, { outbox: true });
    const [a, c] = await Promise.all([
      one.b.flushOutbox(),
      two.b.flushOutbox(),
    ]);
    expect(a + c).toBe(1);
  });

  it("publishes in the background once the relay runs", async () => {
    const { b } = outboxBus({ pollInterval: 20 });
    const seen: unknown[] = [];
    await b.listen("t", (d) => void seen.push(d), { group: "g" });
    b.startOutboxRelay();
    await DB.transaction(async () => {
      await b.publish("t", "bg");
    });
    await vi.waitFor(() => expect(seen).toEqual(["bg"]), { timeout: 2000 });
  });
});

describe("DatabaseLockStore", () => {
  it("gives a key to one owner until it expires", async () => {
    const locks = new DatabaseLockStore();
    expect(await locks.acquire("job:1", 60_000, "a")).toBe(true);
    expect(await locks.acquire("job:1", 60_000, "b")).toBe(false);
    expect(await locks.acquire("job:2", 60_000, "b")).toBe(true);

    await DB.table(LOCKS_TABLE).where("key", "job:1").update({ expires_at: 0 });
    expect(await locks.acquire("job:1", 60_000, "b")).toBe(true);
  });
});

describe("DatabaseDedupeStore", () => {
  it("claims once, completes, and releases", async () => {
    const store = new DatabaseDedupeStore(60_000);
    expect(await store.claim("g", "m1")).toBe(true);
    expect(await store.claim("g", "m1")).toBe(false); // in progress
    expect(await store.claim("other", "m1")).toBe(true); // per group

    await store.complete("g", "m1");
    expect(await store.claim("g", "m1")).toBe(false); // done

    await store.release("g", "m1");
    expect(await store.claim("g", "m1")).toBe(true);
  });

  it("forgets an ID once the window passed", async () => {
    const store = new DatabaseDedupeStore(60_000);
    await store.claim("g", "m2");
    await store.complete("g", "m2");
    await DB.table(DEDUPE_TABLE).update({ expires_at: 0 });
    expect(await store.claim("g", "m2")).toBe(true);
  });

  it("is the bus's store when the outbox is on", async () => {
    const { b } = outboxBus();
    let calls = 0;
    await b.listen("t", () => void calls++, { group: "g" });
    await b.publish("t", 1, { id: "dup" });
    await b.whenIdle();
    await b.publish("t", 1, { id: "dup" });
    await b.whenIdle();
    expect(calls).toBe(1);
    expect(await DB.table(DEDUPE_TABLE).count()).toBe(1);
  });
});

describe("ORM messaging store", () => {
  it("refuses to pass a missing table off as a taken lock", async () => {
    const { ormMessagingStore } = await import("../orm/messaging");
    await db.schema.dropTable(LOCKS_TABLE).execute();
    try {
      await expect(
        ormMessagingStore.lockAcquire("k", "me", Date.now(), Date.now() + 1000),
      ).rejects.toThrow();
    } finally {
      await db.schema
        .createTable(LOCKS_TABLE)
        .addColumn("key", "varchar(255)", (c) => c.primaryKey())
        .addColumn("owner", "varchar(255)")
        .addColumn("expires_at", "bigint")
        .execute();
    }
  });
});
