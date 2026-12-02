import type { RedisConnectionOptions, TransportName } from "../messaging/types";

/** Options for one job. Megh's own type: the engine behind it can change. */
export interface JobOptions {
  /** Run after this many ms. */
  delay?: number;
  /** Total attempts, including the first. Default 1. */
  attempts?: number;
  /** Wait between attempts: ms (fixed), or a strategy. */
  backoff?: number | { type: "fixed" | "exponential"; delay: number };
  /** Your own job ID. Adding a second job with the same ID is a no-op on Redis. */
  jobId?: string;
  /** Lower runs first (Redis only). */
  priority?: number;
  /** Remove the job once it completes, or keep only the newest N. Redis and memory. */
  removeOnComplete?: boolean | number;
  /** Remove the job once it fails, or keep only the newest N. Redis and memory. */
  removeOnFail?: boolean | number;
}

/** A job as handlers see it. */
export interface Job<T = any> {
  id?: string;
  name: string;
  data: T;
  queueName: string;
  /** Attempts so far, including the current one once it started. */
  attemptsMade: number;
  /** When the job was created (ms since epoch). */
  timestamp: number;
  opts: JobOptions;
  updateProgress(progress: unknown): Promise<void>;
  log(line: string): Promise<unknown>;
}

export type JobState =
  "completed" | "waiting" | "active" | "delayed" | "failed" | "paused";

/** Which transport a queue runs on, plus options for it. */
export interface QueueTransportOptions {
  /**
   * Defaults to `setQueueTransport()`, then `MEGH_QUEUE_TRANSPORT`, then
   * `MEGH_MESSAGING_TRANSPORT`, then `"memory"`.
   */
  transport?: TransportName;
  /**
   * Memory transport only: run each job inside `add()`, ignoring `delay`.
   * For tests.
   */
  sync?: boolean;
  /**
   * Redis connection. Defaults to `MEGH_REDIS_URL`, then (with the redis
   * messaging transport) `MEGH_MESSAGING_URL`, then localhost:6379.
   */
  redis?: RedisConnectionOptions;
}

export type JobProcessor<T = any> = (job: Job<T>) => Promise<any>;

/**
 * The engine behind a queue. Internal: `MeghQueue` and `MeghWorkerBase`
 * talk to this, so swapping BullMQ (or adding a backend) changes no public API.
 */
export interface QueueBackend<T = any> {
  readonly transport: TransportName;
  add(name: string, data: T, options?: JobOptions): Promise<Job<T>>;
  startWorker(processor: JobProcessor<T>, concurrency?: number): void;
  hasWorker(): boolean;
  /** Worker events: `completed`, `failed`, `error`, `active`. */
  on(event: string, listener: (...args: any[]) => void): void;
  getJob(id: string): Promise<Job<T> | undefined>;
  getJobs(states: JobState[], start?: number, end?: number): Promise<Job<T>[]>;
  clean(grace: number, limit: number, state: string): Promise<string[]>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  close(): Promise<void>;
  /** The engine's own queue object, for features Megh does not wrap. */
  raw(): unknown;
}
