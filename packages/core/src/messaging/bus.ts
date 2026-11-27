import { internalLogger } from "../observability/internal-logger";
import { createEnvelope } from "./envelope";
import {
  isProduction,
  resolveMessagingConfig,
  type MessagingConfig,
  type ResolvedMessagingConfig,
} from "./config";
import {
  MemoryDedupeStore,
  RedisDedupeStore,
  type DedupeStore,
} from "./dedupe";
import { DatabaseDedupeStore } from "./database";
import { MessagingFake } from "./fake";
import { OutboxRelay, storeInOutbox } from "./outbox";
import { getMessagingStore } from "./store";
import { MemoryTransport } from "./transports/memory";
import { RedisTransport } from "./transports/redis";
import type {
  DeadLetter,
  DedupeOptions,
  MessageEnvelope,
  RetryPolicy,
  Subscription,
  Transport,
} from "./types";

const logger = internalLogger("messaging");

export interface PublishMessageOptions {
  /** Deliver after this many ms. */
  delay?: number;
  /** Use this message ID instead of a new one. */
  id?: string;
  /**
   * Store the message in the outbox (`megh_outbox`) instead of publishing it
   * now, so it commits or rolls back with the current transaction. Defaults
   * to on inside a transaction when `messaging.outbox` is set; `false`
   * publishes directly.
   */
  outbox?: boolean;
}

export interface ListenOptions {
  /** Consumer group; replicas in one group share the work. */
  group: string;
  /** Retry policy for this listener, over the bus default. */
  retry?: RetryPolicy;
  /** Dedupe for this listener, or `false` for naturally idempotent handlers. */
  dedupe?: false | DedupeOptions;
  /** Messages handled at once. Default 1. */
  concurrency?: number;
}

export type MessageHandler<T = any> = (
  data: T,
  envelope: MessageEnvelope<T>,
) => void | Promise<void>;

/** Counters since start. */
export interface MessagingStats {
  published: number;
  processed: number;
  retried: number;
  failed: number;
  duplicates: number;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorInfo(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) return { message: err.message, stack: err.stack };
  return { message: String(err) };
}

/**
 * The messaging core. Every message goes through here, whatever the
 * transport: the bus builds the envelope, retries failing handlers with
 * exponential backoff, dead-letters what still fails, skips duplicates and
 * keeps counters. Transports only move envelopes.
 */
export class MessageBus {
  private config?: ResolvedMessagingConfig;
  private dedupeStore?: DedupeStore;
  private readonly subscriptions = new Set<Subscription>();
  private connecting?: Promise<void>;
  private relay?: OutboxRelay;
  private faked?: MessagingFake;
  private readonly counters: MessagingStats = {
    published: 0,
    processed: 0,
    retried: 0,
    failed: 0,
    duplicates: 0,
  };

  /** Set the transport and defaults. Call before the first publish or listen. */
  configure(config: MessagingConfig = {}): this {
    if (this.connecting) {
      throw new Error(
        "[Megh Messaging] configure() must run before the first publish or listen.",
      );
    }
    this.config = resolveMessagingConfig(config);
    this.dedupeStore = undefined;
    return this;
  }

  /** True once `configure()` ran (or a publish/listen configured defaults). */
  get isConfigured(): boolean {
    return !!this.config;
  }

  private resolved(): ResolvedMessagingConfig {
    this.config ??= resolveMessagingConfig();
    return this.config;
  }

  /** The active transport. */
  get transport(): Transport {
    return this.resolved().transport;
  }

  /** Connect the transport. Publishing and listening call this for you. */
  connect(): Promise<void> {
    this.connecting ??= this.transport.connect().catch((err) => {
      this.connecting = undefined;
      throw err;
    });
    return this.connecting;
  }

  /**
   * Fail when the app relies on reaching other replicas but runs on a
   * transport that can't. Only enforced in production, where the memory
   * transport would silently lose messages between instances.
   */
  assertDistributed(what: string): void {
    if (isProduction() && !this.transport.capabilities.distributed) {
      throw new Error(
        `[Megh Messaging] ${what} needs a distributed transport, but "${this.transport.name}" only works inside one process. ` +
          "Set MEGH_MESSAGING_TRANSPORT=redis or rabbitmq (and MEGH_MESSAGING_URL) for production.",
      );
    }
  }

  /**
   * Publish a message of `type`. Resolves once the transport accepted it,
   * or, through the outbox, once it is stored in the current transaction.
   */
  async publish<T>(
    type: string,
    data: T,
    options: PublishMessageOptions = {},
  ): Promise<MessageEnvelope<T>> {
    const config = this.resolved();
    const envelope = createEnvelope({
      type,
      data,
      source: config.source,
      id: options.id,
    });

    if (this.faked) {
      this.faked.record({ kind: "message", envelope, delay: options.delay });
      return envelope;
    }
    if (options.delay && !this.transport.capabilities.delay) {
      throw new Error(
        `[Megh Messaging] The "${this.transport.name}" transport does not support delayed messages.`,
      );
    }

    if (this.useOutbox(options.outbox)) {
      await storeInOutbox(envelope, options.delay);
      // Outside a transaction the row is visible now: no need to wait for the poll.
      if (!getMessagingStore()?.inTransaction()) this.relay?.nudge();
      return envelope;
    }

    await this.connect();
    await this.transport.publish(envelope, { delay: options.delay });
    this.counters.published++;
    return envelope;
  }

  private useOutbox(requested: boolean | undefined): boolean {
    if (requested === false) return false;
    if (requested === true) {
      if (!getMessagingStore()) {
        throw new Error(
          "[Megh Messaging] The outbox needs Megh ORM: call app.useMeghORM() and create the messaging tables (megh make:messaging).",
        );
      }
      return true;
    }
    return !!this.resolved().outbox && !!getMessagingStore()?.inTransaction();
  }

  // ── Outbox ───────────────────────────────────────────────────────────────

  /**
   * Start publishing what the outbox holds. The app does this at boot when
   * `messaging.outbox` is set; replicas can all run it.
   */
  startOutboxRelay(): void {
    const outbox = this.resolved().outbox;
    if (!outbox || this.relay) return;
    this.relay = new OutboxRelay(async (envelope, delay) => {
      await this.connect();
      await this.transport.publish(envelope, { delay });
      this.counters.published++;
    }, outbox);
    this.relay.start();
  }

  /** Publish one batch from the outbox now. For tests and scripts. */
  async flushOutbox(): Promise<number> {
    if (!this.relay) {
      const outbox = this.resolved().outbox || {
        pollInterval: 1000,
        batchSize: 100,
      };
      return new OutboxRelay(async (envelope, delay) => {
        await this.connect();
        await this.transport.publish(envelope, { delay });
        this.counters.published++;
      }, outbox).flush();
    }
    return this.relay.flush();
  }

  // ── Testing ──────────────────────────────────────────────────────────────

  /**
   * Record messages, events and jobs instead of sending them, and return
   * the recorder to assert on. Listeners and workers don't run. Undo with
   * `Messaging.restore()`.
   *
   * ```ts
   * const messaging = Messaging.fake();
   * await orders.place(cart);
   * messaging.expectDispatched(OrderPlaced, (e) => e.payload.total === 42);
   * messaging.expectQueued(EmailQueue, "receipt");
   * ```
   */
  fake(): MessagingFake {
    this.faked = new MessagingFake();
    return this.faked;
  }

  /** Stop faking: messages go to the transport again. */
  restore(): void {
    this.faked = undefined;
  }

  /** The active fake, when `fake()` is on. */
  get fakeRecorder(): MessagingFake | undefined {
    return this.faked;
  }

  /** Make sure `group` keeps messages of `type` before it subscribes. */
  async ensureGroup(type: string, group: string): Promise<void> {
    await this.connect();
    await this.transport.ensureGroup(type, group);
  }

  /** Publish an envelope built elsewhere (the outbox relay, a retry). */
  async publishEnvelope(envelope: MessageEnvelope): Promise<void> {
    await this.connect();
    await this.transport.publish(envelope);
    this.counters.published++;
  }

  /**
   * Handle every message of `type` for `options.group`. The handler is
   * retried on failure; once retries run out the message is dead-lettered.
   */
  async listen<T = any>(
    type: string,
    handler: MessageHandler<T>,
    options: ListenOptions,
  ): Promise<Subscription> {
    const config = this.resolved();
    await this.connect();

    const retry = { ...config.retry, ...options.retry };
    const dedupe =
      options.dedupe === false || config.dedupe === false
        ? false
        : { ...config.dedupe, ...options.dedupe };
    const store = dedupe ? this.getDedupeStore(dedupe.window!) : undefined;
    const group = options.group;

    const subscription = await this.transport.subscribe(
      type,
      { group, concurrency: options.concurrency },
      async (envelope) => {
        if (store && !(await store.claim(group, envelope.id))) {
          this.counters.duplicates++;
          logger.debug(
            { type, group, id: envelope.id },
            "Skipping duplicate message",
          );
          return;
        }

        let lastError: unknown;
        for (let attempt = 1; attempt <= retry.retries + 1; attempt++) {
          try {
            await handler(envelope.data as T, envelope as MessageEnvelope<T>);
            this.counters.processed++;
            await store?.complete(group, envelope.id);
            return;
          } catch (err) {
            lastError = err;
            if (attempt <= retry.retries) {
              this.counters.retried++;
              await sleep(
                Math.min(retry.backoff * 2 ** (attempt - 1), retry.maxBackoff),
              );
            }
          }
        }

        this.counters.failed++;
        logger.error(
          {
            err: lastError,
            type,
            group,
            id: envelope.id,
            attempts: retry.retries + 1,
          },
          `[Megh Messaging] "${type}" failed in ${group} after ${retry.retries + 1} attempt(s); dead-lettered`,
        );
        // If this throws, the transport redelivers the message later.
        await this.transport.deadLetter({
          group,
          envelope,
          error: errorInfo(lastError),
          attempts: retry.retries + 1,
          failedAt: new Date().toISOString(),
        });
        // Forget it, so retrying the dead letter actually runs the handler.
        await store?.release(group, envelope.id);
      },
    );

    this.subscriptions.add(subscription);
    return {
      close: async () => {
        this.subscriptions.delete(subscription);
        await subscription.close();
      },
    };
  }

  private getDedupeStore(window: number): DedupeStore {
    if (!this.dedupeStore) {
      const config = this.resolved();
      const transport = this.transport;
      const wanted = (config.dedupe && config.dedupe.store) || "auto";
      const store =
        wanted !== "auto"
          ? wanted
          : transport instanceof RedisTransport
            ? "redis"
            : config.outbox
              ? "database"
              : "memory";
      if (store === "redis") {
        if (!(transport instanceof RedisTransport)) {
          throw new Error(
            "[Megh Messaging] dedupe.store \"redis\" needs the redis transport. Use \"database\" (Megh ORM) instead.",
          );
        }
        this.dedupeStore = new RedisDedupeStore(() => transport.raw(), window);
      } else if (store === "database") {
        this.dedupeStore = new DatabaseDedupeStore(window);
      } else {
        if (isProduction() && transport.capabilities.distributed) {
          logger.warn(
            `[Megh Messaging] Dedupe on "${transport.name}" is kept in memory, so it only catches duplicates within one process. ` +
              "Set messaging.dedupe.store to \"database\" (with the messaging tables) to share it between replicas.",
          );
        }
        this.dedupeStore = new MemoryDedupeStore(window);
      }
    }
    return this.dedupeStore;
  }

  // ── Dead letters ─────────────────────────────────────────────────────────

  async deadLetters(limit?: number): Promise<DeadLetter[]> {
    await this.connect();
    return this.transport.listDeadLetters(limit);
  }

  async retryDeadLetter(id: string): Promise<boolean> {
    await this.connect();
    return this.transport.retryDeadLetter(id);
  }

  async discardDeadLetter(id: string): Promise<boolean> {
    await this.connect();
    return this.transport.discardDeadLetter(id);
  }

  // ── Observability and lifecycle ──────────────────────────────────────────

  stats(): MessagingStats {
    return { ...this.counters };
  }

  /** For health checks: resolves when the transport is reachable. */
  async ping(): Promise<void> {
    await this.connect();
    await this.transport.ping();
  }

  /** Resolve once the memory transport has nothing pending. For tests. */
  async whenIdle(): Promise<void> {
    const transport = this.config?.transport;
    if (transport instanceof MemoryTransport) await transport.whenIdle();
  }

  /** Stop every listener and close the transport. */
  async close(): Promise<void> {
    await this.relay?.stop();
    this.relay = undefined;
    await Promise.all(
      [...this.subscriptions].map((s) => s.close().catch(() => undefined)),
    );
    this.subscriptions.clear();
    if (this.connecting) {
      await this.transport.close();
    }
    this.connecting = undefined;
  }

  /** Close and forget the configuration. For tests. */
  async reset(): Promise<void> {
    await this.close();
    this.config = undefined;
    this.dedupeStore = undefined;
    this.faked = undefined;
    for (const key of Object.keys(this.counters) as (keyof MessagingStats)[]) {
      this.counters[key] = 0;
    }
  }
}

/** The app-wide bus. */
export const Messaging = new MessageBus();
