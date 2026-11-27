import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { Queue as BullQueue, Worker as BullWorker } from "bullmq";
import { internalLogger } from "../observability/internal-logger";
import { Messaging } from "../messaging/bus";
import {
  assertSecureHost,
  assertSecureUrl,
  isProduction,
} from "../messaging/config";
import { createRedisClient } from "../messaging/redis-client";
import type {
  RedisConnectionOptions,
  Subscription,
  TransportName,
} from "../messaging/types";
import { MemoryQueue, MemoryWorker } from "./memory-driver";
import type {
  Job,
  JobOptions,
  JobProcessor,
  JobState,
  QueueBackend,
  QueueTransportOptions,
} from "./types";

const logger = internalLogger("queue");

const TRANSPORTS: TransportName[] = ["memory", "redis", "rabbitmq"];

let globalTransport: { transport: TransportName; sync?: boolean } | undefined;

/**
 * Set the transport for queues and workers created afterwards, over the
 * environment. Pass `undefined` to reset. Handy in tests:
 * `setQueueTransport("memory", { sync: true })`.
 */
export function setQueueTransport(
  transport: TransportName | undefined,
  options: { sync?: boolean } = {},
): void {
  if (transport !== undefined && !TRANSPORTS.includes(transport)) {
    throw new Error(
      `[Megh] Unknown queue transport "${transport}". Use one of: ${TRANSPORTS.join(", ")}.`,
    );
  }
  globalTransport = transport ? { transport, sync: options.sync } : undefined;
}

/** Resolve: explicit option, `setQueueTransport`, `MEGH_QUEUE_TRANSPORT`, `MEGH_MESSAGING_TRANSPORT`, `"memory"`. */
export function resolveQueueTransport(explicit?: TransportName): TransportName {
  const env = process.env;
  const transport = (explicit ??
    globalTransport?.transport ??
    (env.MEGH_QUEUE_TRANSPORT || undefined) ??
    (env.MEGH_MESSAGING_TRANSPORT || undefined) ??
    "memory") as TransportName;
  if (!TRANSPORTS.includes(transport)) {
    throw new Error(
      `[Megh] Unknown queue transport "${transport}". Use one of: ${TRANSPORTS.join(", ")}.`,
    );
  }
  return transport;
}

function resolveRedis(
  options?: RedisConnectionOptions,
): RedisConnectionOptions {
  const env = process.env;
  const resolved: RedisConnectionOptions = options ?? {
    url:
      env.MEGH_REDIS_URL ||
      (env.MEGH_MESSAGING_TRANSPORT === "redis"
        ? env.MEGH_MESSAGING_URL
        : undefined) ||
      undefined,
  };
  // The same production TLS rule as messaging connections.
  if (resolved.url) assertSecureUrl(resolved.url);
  else if (resolved.host) assertSecureHost(resolved.host, !!resolved.tls);
  return resolved;
}

/** Translate Megh's job options to BullMQ's. Same shape, kept separate on purpose. */
function toBullOptions(options: JobOptions = {}): Record<string, unknown> {
  return { ...options };
}

/** Pick the backend for a queue. */
export function createQueueBackend<T>(
  name: string,
  options: QueueTransportOptions,
  explicit: boolean,
): QueueBackend<T> {
  const transport = resolveQueueTransport(options.transport);

  if (transport === "memory") {
    // Jobs in memory vanish on restart and never reach other replicas. In
    // production that must be a deliberate choice.
    if (isProduction() && !explicit && !globalTransport) {
      throw new Error(
        `[Megh] Queue "${name}" would run in memory in production, losing jobs on restart. ` +
          "Set MEGH_QUEUE_TRANSPORT (or MEGH_MESSAGING_TRANSPORT) to \"redis\" or \"rabbitmq\", or pass transport: \"memory\" to accept that.",
      );
    }
    const sync = options.sync ?? globalTransport?.sync ?? false;
    return new MemoryBackend<T>(name, sync);
  }
  if (transport === "redis")
    return new BullMqBackend<T>(name, resolveRedis(options.redis));
  return new BusBackend<T>(name);
}

// ─── Memory ─────────────────────────────────────────────────────────────────

class MemoryBackend<T> implements QueueBackend<T> {
  readonly transport = "memory" as const;
  private readonly queue: MemoryQueue<T>;
  private worker?: MemoryWorker;

  constructor(
    private readonly name: string,
    sync: boolean,
  ) {
    this.queue = new MemoryQueue<T>(name, sync ? "sync" : "memory");
  }

  add(name: string, data: T, options?: JobOptions) {
    return this.queue.add(name, data, options as any) as Promise<Job<T>>;
  }
  startWorker(processor: JobProcessor<T>, concurrency?: number) {
    this.worker = new MemoryWorker(this.name, processor as any, {
      concurrency,
    });
  }
  hasWorker() {
    return !!this.worker;
  }
  on(event: string, listener: (...args: any[]) => void) {
    this.requireWorker(event).on(event, listener);
  }
  private requireWorker(event: string) {
    if (!this.worker) {
      throw new Error(
        `[MeghQueue] Cannot listen for "${event}" before the worker has started. Call startWorker() first.`,
      );
    }
    return this.worker;
  }
  getJob(id: string) {
    return this.queue.getJob(id) as Promise<Job<T> | undefined>;
  }
  getJobs(states: JobState[], start?: number, end?: number) {
    return this.queue.getJobs(states as any, start, end) as Promise<Job<T>[]>;
  }
  clean(grace: number, limit: number, state: string) {
    return this.queue.clean(grace, limit, state as any);
  }
  pause() {
    return this.queue.pause();
  }
  resume() {
    return this.queue.resume();
  }
  async close() {
    await this.worker?.close();
    await this.queue.close();
  }
  raw() {
    return this.queue;
  }
}

// ─── Redis (BullMQ) ─────────────────────────────────────────────────────────

/**
 * Redis jobs run on BullMQ, through node-redis clients. BullMQ is an
 * implementation detail: none of its types reach Megh's public API.
 */
class BullMqBackend<T> implements QueueBackend<T> {
  readonly transport = "redis" as const;
  private readonly queue: BullQueue;
  private worker?: BullWorker;
  private readonly prefix: string;

  constructor(
    private readonly name: string,
    private readonly redis: RedisConnectionOptions,
  ) {
    // BullMQ's own default ("bull"), so jobs queued before upgrading are
    // still found; a custom prefix namespaces them under it.
    this.prefix = redis.prefix ? `${redis.prefix}:bull` : "bull";
    this.queue = new BullQueue(name, {
      connection: this.client(),
      prefix: this.prefix,
    } as any);
    this.queue.on("error", (err) =>
      logger.error(
        { err, queue: name },
        `[Megh Queue] Queue error on "${name}"`,
      ),
    );
  }

  /** A fresh node-redis client: BullMQ needs one per queue and per worker. */
  private client() {
    const client = createRedisClient(this.redis);
    client.on("error", () => undefined); // reported by BullMQ's own error events
    return client;
  }

  add(name: string, data: T, options?: JobOptions) {
    return this.queue.add(
      name as any,
      data as any,
      toBullOptions(options),
    ) as unknown as Promise<Job<T>>;
  }

  startWorker(processor: JobProcessor<T>, concurrency?: number) {
    // BullMQ counts finished attempts; Megh's Job counts the current one too
    // (1 on the first run), the same as the memory and rabbitmq backends.
    // A proxy, so BullMQ's own bookkeeping on the job is left alone.
    const wrapped = (job: any) =>
      processor(
        new Proxy(job, {
          get: (target, key, receiver) =>
            key === "attemptsMade"
              ? (target.attemptsMade ?? 0) + 1
              : Reflect.get(target, key, receiver),
        }),
      );
    this.worker = new BullWorker(
      this.name,
      wrapped as any,
      {
        connection: this.client(),
        prefix: this.prefix,
        concurrency: concurrency ?? 1,
      } as any,
    );
  }
  hasWorker() {
    return !!this.worker;
  }
  on(event: string, listener: (...args: any[]) => void) {
    if (!this.worker) {
      throw new Error(
        `[MeghQueue] Cannot listen for "${event}" before the worker has started. Call startWorker() first.`,
      );
    }
    this.worker.on(event as any, listener as any);
  }
  async getJob(id: string) {
    return (await this.queue.getJob(id)) as unknown as Job<T> | undefined;
  }
  async getJobs(states: JobState[], start?: number, end?: number) {
    return (await this.queue.getJobs(
      states as any,
      start,
      end,
    )) as unknown as Job<T>[];
  }
  clean(grace: number, limit: number, state: string) {
    return this.queue.clean(grace, limit, state as any);
  }
  pause() {
    return this.queue.pause();
  }
  resume() {
    return this.queue.resume();
  }
  async close() {
    await this.worker?.close();
    await this.queue.close();
  }
  raw() {
    return this.queue;
  }
}

// ─── RabbitMQ (through the messaging bus) ───────────────────────────────────

type WireJob<T> = {
  id: string;
  name: string;
  data: T;
  opts: JobOptions;
  timestamp: number;
};

class BusJob<T> implements Job<T> {
  attemptsMade = 0;
  constructor(
    readonly id: string,
    readonly name: string,
    readonly data: T,
    readonly queueName: string,
    readonly timestamp: number,
    readonly opts: JobOptions,
  ) {}
  async updateProgress(): Promise<void> {}
  async log(line: string): Promise<unknown> {
    logger.info({ queue: this.queueName, jobId: this.id }, line);
    return undefined;
  }
}

function backoffFor(options: JobOptions, attempt: number): number {
  const b = options.backoff;
  if (b == null) return 0;
  if (typeof b === "number") return b;
  return b.type === "exponential" ? b.delay * 2 ** (attempt - 1) : b.delay;
}

/**
 * Jobs on the messaging transport (RabbitMQ). Each queue is one message type
 * with one consumer group, so replicas compete for jobs. Attempts and
 * backoff follow each job's options; a job that still fails is
 * dead-lettered and shows up in `megh messaging:failed`.
 *
 * RabbitMQ is a message broker, not a job store: looking jobs up, listing
 * them by state, cleaning and pausing are Redis features and throw here.
 */
class BusBackend<T> implements QueueBackend<T> {
  readonly transport = "rabbitmq" as const;
  private readonly events = new EventEmitter();
  private subscription?: Promise<Subscription>;

  constructor(private readonly name: string) {
    this.events.on("error", () => undefined);
    if (Messaging.transport.name !== "rabbitmq") {
      throw new Error(
        `[Megh] Queue "${name}" uses the rabbitmq transport, but messaging is configured for "${Messaging.transport.name}". ` +
          "Set MEGH_MESSAGING_TRANSPORT=rabbitmq and MEGH_MESSAGING_URL, or app.useMessaging({ transport: \"rabbitmq\", url }).",
      );
    }
  }

  private get type() {
    return `job:${this.name}`;
  }

  private get group() {
    return `queue:${this.name}`;
  }

  private ensured?: Promise<void>;

  async add(name: string, data: T, options: JobOptions = {}) {
    // The worker's queue must exist before the first job, or the broker drops
    // it: a producer-only process may never start a worker at all.
    this.ensured ??= Messaging.ensureGroup(this.type, this.group).catch(
      (err) => {
        this.ensured = undefined;
        throw err;
      },
    );
    await this.ensured;
    const wire: WireJob<T> = {
      id: options.jobId ?? randomUUID(),
      name,
      data,
      opts: options,
      timestamp: Date.now(),
    };
    await Messaging.publish(this.type, wire, {
      delay: options.delay,
      id: wire.id,
    });
    return new BusJob<T>(
      wire.id,
      name,
      data,
      this.name,
      wire.timestamp,
      options,
    );
  }

  startWorker(processor: JobProcessor<T>, concurrency?: number) {
    this.subscription = Messaging.listen<WireJob<T>>(
      this.type,
      async (wire) => {
        const job = new BusJob<T>(
          wire.id,
          wire.name,
          wire.data,
          this.name,
          wire.timestamp,
          wire.opts ?? {},
        );
        const attempts = Math.max(1, Number(job.opts.attempts) || 1);
        let lastError: unknown;
        while (job.attemptsMade < attempts) {
          job.attemptsMade++;
          this.events.emit("active", job);
          try {
            const result = await processor(job);
            this.events.emit("completed", job, result);
            return;
          } catch (err) {
            lastError = err;
            if (job.attemptsMade < attempts) {
              await new Promise((r) =>
                setTimeout(r, backoffFor(job.opts, job.attemptsMade)),
              );
            }
          }
        }
        this.events.emit("failed", job, lastError);
        throw lastError; // the bus dead-letters it (retries: 0 below)
      },
      { group: this.group, retry: { retries: 0 }, concurrency },
    );
    this.subscription.catch((err) => this.events.emit("error", err));
  }
  hasWorker() {
    return !!this.subscription;
  }
  on(event: string, listener: (...args: any[]) => void) {
    this.events.on(event, listener);
  }
  private unsupported(what: string): never {
    throw new Error(
      `[MeghQueue] ${what} is not available on the rabbitmq transport. Use the redis transport, or the messaging dead-letter tools.`,
    );
  }
  async getJob(): Promise<Job<T> | undefined> {
    this.unsupported("getJob()");
  }
  async getJobs(): Promise<Job<T>[]> {
    this.unsupported("getJobs()");
  }
  async clean(): Promise<string[]> {
    this.unsupported("clean()");
  }
  async pause(): Promise<void> {
    this.unsupported("pause()");
  }
  async resume(): Promise<void> {
    this.unsupported("resume()");
  }
  async close() {
    const sub = await this.subscription?.catch(() => undefined);
    await sub?.close();
    this.subscription = undefined;
  }
  raw() {
    return Messaging.transport.raw();
  }
}
