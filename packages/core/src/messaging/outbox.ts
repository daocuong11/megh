/**
 * The transactional outbox.
 *
 * Writing a row and publishing an event are two systems: without help, a
 * crash between them loses the event (or publishes one for a rolled-back
 * write). With the outbox, the event is stored in `megh_outbox` in the same
 * transaction as the data. It exists exactly when the data does, and the
 * relay publishes it afterwards, retrying until the transport takes it.
 */
import { hostname } from "node:os";
import { internalLogger } from "../observability/internal-logger";
import { requireMessagingStore } from "./store";
import type { MessageEnvelope, OutboxOptions } from "./types";

const logger = internalLogger("messaging:outbox");

/** How long a relay holds a row it is publishing before another may take it. */
const CLAIM_MS = 60_000;

/** Store `envelope` in the outbox, in the current transaction if any. */
export async function storeInOutbox(
  envelope: MessageEnvelope,
  delay?: number,
): Promise<void> {
  await requireMessagingStore("The outbox").outboxInsert({
    id: envelope.id,
    type: envelope.type,
    envelope: JSON.stringify(envelope),
    delay: delay && delay > 0 ? Math.round(delay) : null,
    createdAt: Date.now(),
  });
}

/**
 * Publishes what the outbox holds. Every replica can run one: rows are
 * claimed with a conditional UPDATE before they're published, so each is
 * published by one relay at a time. A failed publish is retried with
 * backoff; delivery is at-least-once, so listeners dedupe by message ID.
 */
export class OutboxRelay {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<number>;
  private stopped = true;
  private readonly owner = `${hostname()}:${process.pid}`;

  constructor(
    private readonly publish: (
      envelope: MessageEnvelope,
      delay?: number,
    ) => Promise<void>,
    private readonly options: Required<OutboxOptions>,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(0);
  }

  /** Look for work now instead of at the next poll. */
  nudge(): void {
    if (this.stopped || this.running) return;
    this.schedule(0);
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref?.();
  }

  private async tick() {
    this.timer = undefined;
    let published = 0;
    try {
      published = await this.flush();
    } catch (err) {
      logger.error({ err }, "Outbox relay round failed");
    }
    if (this.stopped) return;
    // A full batch means more may be waiting: go again at once.
    this.schedule(
      published >= this.options.batchSize ? 0 : this.options.pollInterval,
    );
  }

  /** Publish one batch of due rows. Resolves with how many were published. */
  flush(): Promise<number> {
    this.running ??= this.flushOnce().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async flushOnce(): Promise<number> {
    const store = requireMessagingStore("The outbox");
    const now = Date.now();
    const rows = await store.outboxDue(now, this.options.batchSize);

    let published = 0;
    for (const row of rows) {
      // Claim it; another relay may have been quicker.
      if (!(await store.outboxClaim(row.id, now, now + CLAIM_MS))) continue;

      try {
        await this.publish(
          JSON.parse(row.envelope) as MessageEnvelope,
          row.delay ?? undefined,
        );
        await store.outboxDelete(row.id);
        published++;
      } catch (err) {
        const attempts = Number(row.attempts) + 1;
        // 2s, 4s, 8s … up to 5 minutes between tries.
        const wait = Math.min(2 ** attempts * 1000, 5 * 60_000);
        await store.outboxFailed(
          row.id,
          attempts,
          String((err as Error)?.message ?? err).slice(0, 2000),
          Date.now() + wait,
        );
        logger.error(
          { err, id: row.id, attempts, owner: this.owner },
          `[Megh Messaging] Publishing outbox message ${row.id} failed; retrying in ${wait}ms`,
        );
      }
    }
    return published;
  }

  /** Stop polling and wait for the round in progress. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running?.catch(() => undefined);
  }
}
