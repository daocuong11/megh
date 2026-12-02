/**
 * Where messaging keeps durable state in the app's database: the outbox,
 * scheduler locks and the dedupe store.
 *
 * Core defines only this contract. Megh ORM implements it and registers
 * itself when it connects, so core never imports the ORM (which is moving
 * to its own package) and another database layer could plug in the same way.
 */

export const OUTBOX_TABLE = "megh_outbox";
export const LOCKS_TABLE = "megh_locks";
export const DEDUPE_TABLE = "megh_dedupe";

export type MessagingTable = "outbox" | "locks" | "dedupe";

/** One message waiting in the outbox. */
export interface OutboxRecord {
  id: string;
  /** The full CloudEvents envelope, as JSON. */
  envelope: string;
  delay: number | null;
  attempts: number;
}

export interface MessagingStore {
  /** Whether the calling code runs inside a database transaction. */
  inTransaction(): boolean;
  /** Whether the table exists (the messaging migration ran). */
  hasTable(table: MessagingTable): Promise<boolean>;

  /** Insert, in the current transaction when there is one. */
  outboxInsert(row: {
    id: string;
    type: string;
    envelope: string;
    delay: number | null;
    createdAt: number;
  }): Promise<void>;
  /** Rows nobody holds at `now`, oldest first. */
  outboxDue(now: number, limit: number): Promise<OutboxRecord[]>;
  /** Hold a row until `until` if nobody holds it at `now`. True when this caller got it. */
  outboxClaim(id: string, now: number, until: number): Promise<boolean>;
  outboxDelete(id: string): Promise<void>;
  /** Record a failed publish; the row is due again at `retryAt`. */
  outboxFailed(
    id: string,
    attempts: number,
    error: string,
    retryAt: number,
  ): Promise<void>;

  /** Take `key` until `expiresAt`, replacing a lock that expired before `now`. */
  lockAcquire(
    key: string,
    owner: string,
    now: number,
    expiresAt: number,
  ): Promise<boolean>;
  /** Delete locks that expired before `now`. */
  lockSweep(now: number): Promise<void>;

  /** Insert `key` as in progress, replacing one that expired before `now`. */
  dedupeClaim(key: string, now: number, expiresAt: number): Promise<boolean>;
  dedupeComplete(key: string, expiresAt: number): Promise<void>;
  dedupeRelease(key: string): Promise<void>;
}

let current: MessagingStore | undefined;

/** Register the database messaging uses. Megh ORM calls this when it connects. */
export function setMessagingStore(store: MessagingStore | undefined): void {
  current = store;
}

/** The registered store, if a database is connected. */
export function getMessagingStore(): MessagingStore | undefined {
  return current;
}

/** The registered store, or a clear error naming what needed it. */
export function requireMessagingStore(what: string): MessagingStore {
  if (!current) {
    throw new Error(
      `[Megh Messaging] ${what} needs Megh ORM: call app.useMeghORM() and create the messaging tables (megh make:messaging).`,
    );
  }
  return current;
}
