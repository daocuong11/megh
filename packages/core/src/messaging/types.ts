/**
 * Megh Messaging: shared types.
 *
 * One transport layer carries both events (`dispatch` / `@Listener`) and, on
 * RabbitMQ, jobs (`MeghQueue`). Adapters only move envelopes; retries, dead
 * letters, dedupe and tracing live in the `MessageBus`.
 */

/** Built-in transports. */
export type TransportName = "memory" | "redis" | "rabbitmq";

/**
 * The CloudEvents 1.0 envelope every message travels in. Non-Megh services
 * can produce and consume it with any CloudEvents library.
 */
export interface MessageEnvelope<T = unknown> {
  /** Unique per message. Dedupe and the outbox key off it. */
  id: string;
  /** The event or job type, e.g. `"OrderPlaced"` or `"job:email:welcome"`. */
  type: string;
  /** Who produced it, e.g. `"megh://billing-api"`. */
  source: string;
  /** ISO 8601 time the message was created. */
  time: string;
  specversion: "1.0";
  datacontenttype: "application/json";
  /** W3C trace context of the code that published it, when known. */
  traceparent?: string;
  /** Request ID of the code that published it, when known (Megh extension). */
  meghrequestid?: string;
  /**
   * Set only on a retried dead letter: the one consumer group that should
   * handle it. Other groups skip it (Megh extension).
   */
  meghtarget?: string;
  data: T;
}

/** What a transport can do. Megh refuses, at startup, to use what it can't. */
export interface TransportCapabilities {
  /** Survives a restart of the app (and of the broker, if it persists). */
  durable: boolean;
  /** Reaches other processes and replicas. */
  distributed: boolean;
  /** Supports `publish(..., { delay })`. */
  delay: boolean;
  /** Messages can be read again after they were processed. */
  replay: boolean;
  /** Ordering guarantee between messages of one type. */
  ordering: "none" | "per-type";
}

export interface PublishOptions {
  /** Wait this many ms before the message is delivered. */
  delay?: number;
}

/**
 * Called once per delivery. Resolve to acknowledge. Rejecting means the
 * message could not be handled; the bus decides whether to retry or
 * dead-letter, so a transport only sees a rejection for crashes it should
 * redeliver.
 */
export type DeliveryHandler = (envelope: MessageEnvelope) => Promise<void>;

export interface SubscribeOptions {
  /**
   * Consumer group. Every group receives each message once; replicas that
   * share a group compete for it. Usually the listener class name.
   */
  group: string;
  /** How many messages this subscription handles at once. Default 1. */
  concurrency?: number;
}

/** A message that kept failing after its retries. */
export interface DeadLetter {
  /** ID of the dead letter itself (transport specific). */
  id: string;
  /** The group whose handler failed. */
  group: string;
  envelope: MessageEnvelope;
  error: { message: string; stack?: string };
  attempts: number;
  failedAt: string;
}

/** A live subscription. */
export interface Subscription {
  close(): Promise<void>;
}

/**
 * A messaging adapter. It moves envelopes between processes and nothing
 * else: retries, dedupe, validation and tracing are the bus's job.
 */
export interface Transport {
  readonly name: string;
  readonly capabilities: TransportCapabilities;

  /** Open connections. Called once, before the first publish or subscribe. */
  connect(): Promise<void>;
  publish(envelope: MessageEnvelope, options?: PublishOptions): Promise<void>;
  subscribe(
    type: string,
    options: SubscribeOptions,
    handler: DeliveryHandler,
  ): Promise<Subscription>;
  /**
   * Make sure `group` exists for `type` and keeps messages even before any
   * consumer subscribes. Work queues need this: a job published before its
   * worker starts must wait for it, not vanish.
   */
  ensureGroup(type: string, group: string): Promise<void>;

  /** Store a message that exhausted its retries. */
  deadLetter(letter: Omit<DeadLetter, "id">): Promise<void>;
  /** Dead letters, oldest first. */
  listDeadLetters(limit?: number): Promise<DeadLetter[]>;
  /** Remove a dead letter and publish its message again to its group's type. */
  retryDeadLetter(id: string): Promise<boolean>;
  /** Remove a dead letter for good. */
  discardDeadLetter(id: string): Promise<boolean>;

  /** Resolve when connected; reject with the reason otherwise. */
  ping(): Promise<void>;
  close(): Promise<void>;

  /** The underlying client, for features Megh does not wrap. */
  raw(): unknown;
}

/** Connection settings for Redis, owned by Megh so the client can change. */
export interface RedisConnectionOptions {
  /** `redis://` or `rediss://` URL. Takes precedence over host/port. */
  url?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  /** Database index. */
  db?: number;
  /** Use TLS. Implied by a `rediss://` URL. */
  tls?: boolean;
  /** Prefix for every key Megh writes. Default `"megh"`. */
  prefix?: string;
}

/** Connection settings for RabbitMQ. */
export interface RabbitMqConnectionOptions {
  /** `amqp://` or `amqps://` URL. */
  url: string;
  /** Topic exchange events are published to. Default `"megh.events"`. */
  exchange?: string;
  /** Messages fetched ahead per subscription. Default 10. */
  prefetch?: number;
  /** Heartbeat in seconds. Default 30. */
  heartbeat?: number;
}

export interface RetryPolicy {
  /** Extra attempts after the first. Default 3. */
  retries?: number;
  /** First wait in ms; doubles each attempt. Default 1000. */
  backoff?: number;
  /** Upper bound for one wait in ms. Default 60000. */
  maxBackoff?: number;
}

export interface DedupeOptions {
  /** How long a processed message ID is remembered, in ms. Default 24h. */
  window?: number;
  /**
   * Where processed IDs are kept. `"auto"` (the default): Redis with the
   * redis transport, else the `megh_dedupe` table when the outbox is on,
   * else memory (one process only).
   */
  store?: "auto" | "memory" | "redis" | "database";
}

export interface OutboxOptions {
  /** How often the relay looks for unsent messages, in ms. Default 1000. */
  pollInterval?: number;
  /** Messages the relay publishes per round. Default 100. */
  batchSize?: number;
}
