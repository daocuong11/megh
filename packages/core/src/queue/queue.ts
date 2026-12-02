/**
 * @copyright 2024
 * @author Tareq Hossain
 * @email xtrinsic96@gmail.com
 * @url https://github.com/xtareq
 */
import { Injectable } from "../di";
import { internalLogger } from "../observability/internal-logger";
import type { TransportName } from "../messaging/types";
import { createQueueBackend } from "./backends";
import { Messaging } from "../messaging/bus";
import type {
  Job,
  JobOptions,
  JobState,
  QueueBackend,
  QueueTransportOptions,
} from "./types";

const logger = internalLogger("queue");
const QUEUE_CONFIG = Symbol.for("megh:queue:config");

export type { Job, JobOptions, JobState };

/**
 * Metadata key for `@JobHandler`. Stored on the prototype that declares the
 * method, then collected across the whole prototype chain so that handlers
 * declared on a base class are inherited by subclasses.
 */
const JOBS_META = Symbol.for("megh:jobs");

type JobMeta = {
  /** Named job this method processes. */
  name: string;
  /** Method on the queue class that handles it. */
  method: string;
};

/**
 * Mark a method as the processor for a named job.
 *
 * ```ts
 * @Queue({ name: "email" })
 * class EmailQueue extends MeghQueue<EmailPayload> {
 *   @JobHandler("welcome")
 *   async sendWelcome(job: Job<EmailPayload>) { ... }
 * }
 * ```
 */
export function JobHandler(name: string): MethodDecorator {
  return function (target: any, key: string | symbol) {
    // Own-property check: without it, `jobs` would resolve through the
    // prototype chain and a subclass would append into its parent's array.
    if (!Object.prototype.hasOwnProperty.call(target, JOBS_META)) {
      Object.defineProperty(target, JOBS_META, {
        value: [] as JobMeta[],
        enumerable: false,
        configurable: true,
        writable: true,
      });
    }
    (target[JOBS_META] as JobMeta[]).push({ name, method: String(key) });
  };
}

/** Collect `@JobHandler` metadata across the full prototype chain. */
function collectJobMeta(instance: object): JobMeta[] {
  const seen = new Map<string, JobMeta>();
  let proto = Object.getPrototypeOf(instance);

  while (proto && proto !== Object.prototype) {
    if (Object.prototype.hasOwnProperty.call(proto, JOBS_META)) {
      for (const meta of proto[JOBS_META] as JobMeta[]) {
        // Nearest definition wins, so a subclass can override a base handler.
        if (!seen.has(meta.name)) seen.set(meta.name, meta);
      }
    }
    proto = Object.getPrototypeOf(proto);
  }

  return [...seen.values()];
}

export interface QueueConfig extends QueueTransportOptions {
  /** Queue name. */
  name: string;
  /**
   * Options for the worker that processes this queue, or `false` for a
   * producer-only queue that never starts a worker (the jobs are consumed
   * elsewhere, e.g. by an `@MeghWorker` in another process).
   */
  worker?: false | { concurrency?: number };
  /** Fallback processor used when the class defines no `handler`/`@JobHandler`. */
  handler?: (job: Job) => Promise<any>;
  /** Options applied to every job added to this queue. */
  defaultJobOptions?: JobOptions;
}

// ─── Base Class ──────────────────────────────────────────────────────────────

/**
 * Base class for a queue.
 *
 * A subclass both *produces* jobs (`add`, `dispatch`) and *consumes* them, via
 * either a single `handler` method or several `@JobHandler("name")` methods.
 * The worker starts lazily on `startWorker()`, which `@Queue` calls for you.
 *
 * The transport decides where jobs live: `memory` (in-process), `redis`
 * (BullMQ on node-redis) or `rabbitmq` (the messaging bus). Handlers are the
 * same on all three.
 */
export abstract class MeghQueue<T = any> {
  private readonly _name: string;
  private readonly _backend: QueueBackend<T>;
  private readonly _concurrency?: number;
  private readonly _defaultJobOptions: JobOptions;
  private _fallbackHandler?: (job: Job<T>) => Promise<any>;

  /**
   * Every argument is optional for a `@Queue`-decorated class: missing values
   * come from the decorator config, so a subclass constructor can take its own
   * injected dependencies and call `super()` with no arguments.
   */
  constructor(name?: string, options?: Omit<QueueConfig, "name">) {
    const config: QueueConfig | undefined = (this.constructor as any)[
      QUEUE_CONFIG
    ];
    const resolvedName = name ?? config?.name;
    if (!resolvedName) {
      throw new Error(
        "[MeghQueue] A queue name is required. Pass one to super(), or decorate the class with @Queue({ name }).",
      );
    }
    const merged: Omit<QueueConfig, "name"> = { ...config, ...options };

    this._name = resolvedName;
    this._concurrency = merged.worker ? merged.worker.concurrency : undefined;
    this._defaultJobOptions = merged.defaultJobOptions ?? {};
    this._backend = createQueueBackend<T>(
      resolvedName,
      merged,
      merged.transport !== undefined,
    );
  }

  /** The queue name. */
  get name(): string {
    return this._name;
  }

  /** The transport this queue runs on. */
  get transport(): TransportName {
    return this._backend.transport;
  }

  /** Subclasses may override this to process every job on the queue. */
  handler?(job: Job<T>): Promise<any>;

  /** @internal Used by `@Queue` to supply a processor from the decorator config. */
  protected _setFallbackHandler(fn: (job: Job<T>) => Promise<any>) {
    this._fallbackHandler = fn;
  }

  // ── Worker ───────────────────────────────────────────────────────────────

  /**
   * Start the worker that consumes this queue.
   *
   * Dispatches by job name to `@JobHandler` methods, falling back to `handler`
   * (or the decorator's handler) for unnamed or unmatched jobs. Calling this
   * more than once is a no-op.
   */
  startWorker(): this {
    if (this._backend.hasWorker()) return this;

    const jobs = collectJobMeta(this);
    const named = new Map<string, (job: Job<T>) => Promise<any>>();

    for (const meta of jobs) {
      const fn = (this as any)[meta.method];
      if (typeof fn !== "function") {
        throw new Error(
          `[MeghQueue] @JobHandler("${meta.name}") refers to "${meta.method}", which is not a method on ${this.constructor.name}.`,
        );
      }
      named.set(meta.name, fn.bind(this));
    }

    const fallback =
      (typeof this.handler === "function"
        ? this.handler.bind(this)
        : undefined) ?? this._fallbackHandler;

    // Nothing to process: stay a producer-only queue rather than holding an
    // idle connection open.
    if (named.size === 0 && !fallback) return this;

    const processor = async (job: Job<T>) => {
      const handler = named.get(job.name) ?? fallback;
      if (!handler) {
        throw new Error(
          `[MeghQueue] No handler registered for job "${job.name}" on queue "${this._name}".`,
        );
      }
      return handler(job);
    };

    this._backend.startWorker(processor, this._concurrency);
    if (this._backend.transport !== "memory") {
      // The memory backend keeps and logs failed jobs itself.
      attachWorkerLogging(this._backend, this._name);
    }
    return this;
  }

  // ── Producing jobs ───────────────────────────────────────────────────────

  private withDefaults(extra?: JobOptions): JobOptions {
    return { ...this._defaultJobOptions, ...extra };
  }

  /** Every add goes through here, so Messaging.fake() sees each job. */
  private _enqueue(
    name: string,
    data: T,
    options: JobOptions,
  ): Promise<Job<T>> {
    const fake = Messaging.fakeRecorder;
    if (fake) {
      fake.record({
        kind: "job",
        queue: this._name,
        instance: this,
        name,
        data,
        options: options as Record<string, unknown>,
      });
      return Promise.resolve({
        id: options.jobId,
        name,
        data,
        queueName: this._name,
        attemptsMade: 0,
        timestamp: Date.now(),
        opts: options,
        updateProgress: async () => undefined,
        log: async () => undefined,
      });
    }
    return this._backend.add(name, data, options);
  }

  /** Add a job to the queue. */
  add(data: T, options?: JobOptions): Promise<Job<T>>;
  /** Add a named job, routed to the matching `@JobHandler`. */
  add(name: string, data: T, options?: JobOptions): Promise<Job<T>>;
  add(arg1: any, arg2?: any, arg3?: any): Promise<Job<T>> {
    if (typeof arg1 === "string" && arguments.length >= 2) {
      return this._enqueue(arg1, arg2, this.withDefaults(arg3));
    }
    return this._enqueue(this._name, arg1, this.withDefaults(arg2));
  }

  /** Add a job to run after `delayMs` milliseconds. */
  delay(data: T, delayMs: number, options?: JobOptions): Promise<Job<T>>;
  delay(
    name: string,
    data: T,
    delayMs: number,
    options?: JobOptions,
  ): Promise<Job<T>>;
  delay(arg1: any, arg2: any, arg3?: any, arg4?: any): Promise<Job<T>> {
    if (typeof arg1 === "string" && typeof arg3 === "number") {
      return this._enqueue(
        arg1,
        arg2,
        this.withDefaults({ ...arg4, delay: arg3 }),
      );
    }
    return this._enqueue(
      this._name,
      arg1,
      this.withDefaults({ ...arg3, delay: arg2 as number }),
    );
  }

  /**
   * Dispatch a named job.
   *
   * ```ts
   * emailQueue.dispatch("welcome", { userId: 1 });
   * emailQueue.dispatch("welcome", { userId: 1 }, 5000); // in 5s
   * ```
   */
  dispatch(
    name: string,
    data: T,
    delayMs?: number,
    options?: JobOptions,
  ): Promise<Job<T>> {
    return this._enqueue(
      name,
      data,
      this.withDefaults(
        delayMs && delayMs > 0 ? { ...options, delay: delayMs } : options,
      ),
    );
  }

  // ── Introspection and lifecycle ──────────────────────────────────────────

  /** Whether the worker has started. */
  hasWorker(): boolean {
    return this._backend.hasWorker();
  }

  /**
   * The engine's own queue object (BullMQ `Queue`, the in-memory queue, or
   * the AMQP connection), for features Megh does not wrap. Not covered by
   * Megh's compatibility promise.
   */
  raw(): unknown {
    return this._backend.raw();
  }

  /** Subscribe to worker events (`completed`, `failed`, `error`, `active`). */
  on(event: string, listener: (...args: any[]) => void): this {
    this._backend.on(event, listener);
    return this;
  }

  getJob(jobId: string): Promise<Job<T> | undefined> {
    return this._backend.getJob(jobId);
  }

  getJobs(types: JobState[], start?: number, end?: number): Promise<Job<T>[]> {
    return this._backend.getJobs(types, start, end);
  }

  clean(
    grace: number,
    limit = 1000,
    status:
      | "completed"
      | "wait"
      | "active"
      | "delayed"
      | "failed"
      | "paused" = "completed",
  ): Promise<string[]> {
    return this._backend.clean(grace, limit, status);
  }

  pause(): Promise<void> {
    return this._backend.pause();
  }

  resume(): Promise<void> {
    return this._backend.resume();
  }

  /** Stop the worker and release the queue's connections. */
  close(): Promise<void> {
    return this._backend.close();
  }
}

/**
 * Log failed jobs and worker errors. BullMQ keeps failed jobs by default
 * (`removeOnFail: false`); the "error" listener also stops an unhandled
 * EventEmitter error from crashing the process.
 */
export function attachWorkerLogging(
  worker: { on(event: string, fn: (...args: any[]) => void): any },
  queue: string,
): void {
  worker.on("failed", (job: Job | undefined, err: Error) => {
    logger.error(
      {
        err,
        queue,
        jobId: job?.id,
        jobName: job?.name,
        attempts: job?.attemptsMade,
      },
      `[Megh Queue] Job "${job?.name ?? "?"}" on "${queue}" failed`,
    );
  });
  worker.on("error", (err: Error) => {
    logger.error({ err, queue }, `[Megh Queue] Worker error on "${queue}"`);
  });
}

// ─── Decorator ───────────────────────────────────────────────────────────────

/**
 * Register a queue class with the DI container and, unless `worker: false`,
 * start its worker once the instance is constructed.
 *
 * The class keeps its own constructor, so it can inject services; call
 * `super()` with no arguments.
 *
 * ```ts
 * @Queue({ name: "email", transport: "redis", redis: { url: process.env.REDIS_URL } })
 * class EmailQueue extends MeghQueue<EmailPayload> {
 *   constructor(private readonly mailer: Mailer) { super(); }
 *
 *   @JobHandler("welcome")
 *   async welcome(job: Job<EmailPayload>) { ... }
 * }
 *
 * // Producer only: adds jobs, never consumes them.
 * @Queue({ name: "email", worker: false })
 * class EmailProducer extends MeghQueue<EmailPayload> {}
 * ```
 */
export function Queue(config: QueueConfig) {
  return function <T extends new (...args: any[]) => MeghQueue>(Base: T): T {
    Object.defineProperty(Base, QUEUE_CONFIG, {
      value: config,
      enumerable: false,
      configurable: true,
      writable: true,
    });

    // Forward constructor arguments untouched, so the decorated class's own
    // constructor receives its injected dependencies. The worker starts after
    // the whole constructor chain has run.
    const QueueClass = class extends Base {
      constructor(...args: any[]) {
        super(...args);

        if (config.handler) {
          (this as any)._setFallbackHandler(config.handler);
        }

        if (config.worker !== false) {
          (this as any).startWorker();
        }
      }
    };

    // Applied as a call, not `@Injectable()`, so TypeScript emits no
    // `design:paramtypes` for the wrapper; the container then reads the decorated
    // class's own parameter types through the prototype chain.
    Injectable()(QueueClass);

    // Preserve the original class name for debugging and container token lookup.
    Object.defineProperty(QueueClass, "name", {
      value: Base.name,
      writable: false,
    });

    return QueueClass as unknown as T;
  };
}
