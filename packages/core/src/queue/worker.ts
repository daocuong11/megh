/**
 * @copyright 2024
 * @author Tareq Hossain
 * @email xtrinsic96@gmail.com
 * @url https://github.com/xtareq
 */
import { Container, Injectable } from "../di";
import { internalLogger } from "../observability/internal-logger";
import { createQueueBackend } from "./backends";
import type { Job, QueueBackend, QueueTransportOptions } from "./types";

const logger = internalLogger("worker");

export interface WorkerConfig extends QueueTransportOptions {
  /** Name of the queue this worker consumes. */
  queue: string;
  /** How many jobs this worker processes at once. */
  concurrency?: number;
  /**
   * Whether `startRegisteredWorkers()` (called by the application at boot)
   * starts this worker. Defaults to `true`. Set `false` to start it only
   * through `app.useWorker([...])` or an explicit `start()`.
   *
   * The worker never starts on import.
   */
  autoStart?: boolean;
}

const WORKER_CONFIG = Symbol.for("megh:worker:config");

const workerRegistry = new Set<Function>();

/**
 * Base class for a standalone queue worker.
 *
 * Use this when the consumer lives apart from the producer — a separate worker
 * process, say. For a queue that produces and consumes in one place, prefer
 * `MeghQueue` with `@JobHandler`.
 *
 * ```ts
 * @MeghWorker({ queue: "email", concurrency: 5 })
 * class EmailWorker extends MeghWorkerBase<EmailPayload> {
 *   async process(job: Job<EmailPayload>) {
 *     await sendMail(job.data);
 *   }
 * }
 * ```
 */
export abstract class MeghWorkerBase<T = any> {
  protected backend?: QueueBackend<T>;

  /** Process a single job. */
  abstract process(job: Job<T>): Promise<any>;

  /** Called when a job completes successfully. */
  onCompleted?(job: Job<T>, result: any): void | Promise<void>;

  /** Called when a job throws. `job` is undefined if the failure had no job. */
  onFailed?(job: Job<T> | undefined, error: Error): void | Promise<void>;

  /** Called on worker-level errors. */
  onError?(error: Error): void | Promise<void>;

  /**
   * Start consuming. Reads the config supplied by `@MeghWorker`; calling this
   * twice is a no-op.
   */
  start(): this {
    if (this.backend) return this;

    const config: WorkerConfig | undefined = (this.constructor as any)[
      WORKER_CONFIG
    ];
    if (!config) {
      throw new Error(
        `[MeghWorker] ${this.constructor.name} is missing its @MeghWorker({ queue }) decorator.`,
      );
    }

    const processor = async (job: Job<T>) => this.process(job);
    const backend = createQueueBackend<T>(
      config.queue,
      config,
      config.transport !== undefined,
    );
    backend.startWorker(processor, config.concurrency);
    this.backend = backend;

    const queue = config.queue;
    backend.on("completed", (job: Job<T>, result: unknown) => {
      if (this.onCompleted)
        this.safeCall(
          () => this.onCompleted!(job as Job<T>, result),
          "onCompleted",
        );
    });
    backend.on("failed", (job: Job<T> | undefined, err: Error) => {
      logger.error(
        {
          err,
          queue,
          jobId: job?.id,
          jobName: job?.name,
          attempts: job?.attemptsMade,
        },
        `[Megh Worker] Job "${job?.name ?? "?"}" on "${queue}" failed`,
      );
      if (this.onFailed)
        this.safeCall(
          () => this.onFailed!(job as Job<T> | undefined, err),
          "onFailed",
        );
    });
    backend.on("error", (err: Error) => {
      if (this.onError) this.safeCall(() => this.onError!(err), "onError");
      else
        logger.error(
          { err, queue },
          `[Megh Worker] Worker error on "${queue}"`,
        );
    });

    return this;
  }

  /** Whether the worker has started. */
  isRunning(): boolean {
    return !!this.backend;
  }

  /** Stop consuming and release the connection. */
  async close(): Promise<void> {
    await this.backend?.close();
    this.backend = undefined;
  }

  /** Run a lifecycle hook so neither a throw nor a rejection escapes. */
  private safeCall(fn: () => void | Promise<void>, hook: string) {
    try {
      const result = fn();
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch((err) =>
          logger.error(
            { err },
            `[Megh Worker] ${this.constructor.name}.${hook} threw`,
          ),
        );
      }
    } catch (err) {
      logger.error(
        { err },
        `[Megh Worker] ${this.constructor.name}.${hook} threw`,
      );
    }
  }
}

/**
 * Register a worker class with the DI container and bind it to a queue.
 *
 * Decorating does not start the worker. It starts when the application boots
 * (`startRegisteredWorkers()`), when passed to `app.useWorker([...])`, or on an
 * explicit `start()`, so configuration and DI are ready first.
 *
 * The transport comes from the config, then `setQueueTransport()`, then the
 * environment, as for `MeghQueue`.
 */
export function MeghWorker(config: WorkerConfig): ClassDecorator {
  return function (target: any) {
    if (!config?.queue) {
      throw new Error(
        "[MeghWorker] A queue name is required, e.g. @MeghWorker({ queue: \"email\" }).",
      );
    }

    Object.defineProperty(target, WORKER_CONFIG, {
      value: config,
      enumerable: false,
      configurable: true,
    });

    Injectable()(target);
    workerRegistry.add(target);

    return target;
  } as ClassDecorator;
}

/** Every class decorated with `@MeghWorker`, in declaration order. */
export function getRegisteredWorkers(): Function[] {
  return [...workerRegistry];
}

/**
 * Resolve and start every `@MeghWorker` class whose `autoStart` is not
 * `false`. Workers already started are returned as they are. The application
 * calls this once at boot and closes the returned workers on shutdown.
 */
export function startRegisteredWorkers(): MeghWorkerBase[] {
  const started: MeghWorkerBase[] = [];
  for (const target of workerRegistry) {
    const config: WorkerConfig = (target as any)[WORKER_CONFIG];
    if (config?.autoStart === false) continue;
    const instance = Container.get(target as any) as MeghWorkerBase;
    if (!instance.isRunning()) instance.start();
    started.push(instance);
  }
  return started;
}
