import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { internalLogger } from "../../observability/internal-logger";
import { decodeEnvelope, encodeEnvelope } from "../envelope";
import {
  createRedisClient,
  redactRedis,
  type NodeRedisClient,
} from "../redis-client";
import type {
  DeadLetter,
  DeliveryHandler,
  MessageEnvelope,
  PublishOptions,
  RedisConnectionOptions,
  SubscribeOptions,
  Subscription,
  Transport,
  TransportCapabilities,
} from "../types";

const logger = internalLogger("messaging:redis");

export interface RedisTransportOptions extends RedisConnectionOptions {
  /** Approximate number of messages kept per type stream. Default 100000. */
  maxStreamLength?: number;
  /** A message unacknowledged this long (ms) is redelivered. Default 60000. */
  claimAfter?: number;
  /** How long one read blocks waiting for messages (ms). Default 5000. */
  blockFor?: number;
  /** How often delayed messages are checked (ms). Default 1000. */
  delayPollInterval?: number;
  /** Encoded-size limit for one message. Set by the bus. */
  maxPayloadBytes?: number;
}

/**
 * Moves due delayed messages to their streams atomically, so two replicas
 * polling at once can never both publish the same one.
 */
const MOVE_DUE = `
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 100)
for _, item in ipairs(due) do
  local sep = string.find(item, '\\n', 1, true)
  local stream = string.sub(item, 1, sep - 1)
  local payload = string.sub(item, sep + 1)
  redis.call('XADD', stream, 'MAXLEN', '~', ARGV[2], '*', 'm', payload)
  redis.call('ZREM', KEYS[1], item)
end
return #due
`;

/**
 * Redis Streams transport.
 *
 * Each message type is a stream; each subscription group is a consumer
 * group on it, so every group gets each message once and replicas in a group
 * share the work. Unacknowledged messages (a crashed consumer) are claimed
 * again after `claimAfter`. Delays use a sorted set polled once a second.
 */
export class RedisTransport implements Transport {
  readonly name = "redis";
  readonly capabilities: TransportCapabilities = {
    durable: true,
    distributed: true,
    delay: true,
    replay: true,
    ordering: "per-type",
  };

  private client!: NodeRedisClient;
  private readonly prefix: string;
  private readonly consumer = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private readonly subscriptions = new Set<RedisSubscription>();
  private delayTimer?: ReturnType<typeof setInterval>;
  private connected?: Promise<void>;

  constructor(private readonly options: RedisTransportOptions = {}) {
    this.prefix = options.prefix ?? "megh";
  }

  private key(...parts: string[]) {
    return [this.prefix, ...parts].join(":");
  }

  streamKey(type: string) {
    return this.key("stream", type);
  }

  connect(): Promise<void> {
    this.connected ??= (async () => {
      this.client = createRedisClient(this.options);
      this.client.on("error", (err: Error) =>
        logger.error(
          { err, redis: redactRedis(this.options) },
          "Redis connection error",
        ),
      );
      await this.client.connect();
      this.delayTimer = setInterval(
        () =>
          void this.moveDue().catch((err) =>
            logger.error({ err }, "Moving delayed messages failed"),
          ),
        this.options.delayPollInterval ?? 1000,
      );
      this.delayTimer.unref();
      logger.debug(
        { redis: redactRedis(this.options) },
        "Redis transport connected",
      );
    })();
    return this.connected;
  }

  async publish(
    envelope: MessageEnvelope,
    options: PublishOptions = {},
  ): Promise<void> {
    await this.connect();
    const payload = encodeEnvelope(envelope, this.options.maxPayloadBytes);
    const stream = this.streamKey(envelope.type);
    const delay = options.delay ?? 0;
    if (delay > 0) {
      await this.client.zAdd(this.key("delayed"), {
        score: Date.now() + delay,
        value: `${stream}\n${payload}`,
      });
      return;
    }
    await this.client.xAdd(
      stream,
      "*",
      { m: payload },
      {
        TRIM: {
          strategy: "MAXLEN",
          strategyModifier: "~",
          threshold: this.options.maxStreamLength ?? 100_000,
        },
      },
    );
  }

  private async moveDue(): Promise<void> {
    await this.client.eval(MOVE_DUE, {
      keys: [this.key("delayed")],
      arguments: [
        String(Date.now()),
        String(this.options.maxStreamLength ?? 100_000),
      ],
    });
  }

  /** Create the consumer group if missing. `from` is where a new group starts reading. */
  private async createGroup(stream: string, group: string, from: "$" | "0") {
    try {
      await this.client.xGroupCreate(stream, group, from, { MKSTREAM: true });
    } catch (err: any) {
      if (!String(err?.message).includes("BUSYGROUP")) throw err;
    }
  }

  async ensureGroup(type: string, group: string): Promise<void> {
    await this.connect();
    // A producer creating the group: nothing in the stream predates it.
    await this.createGroup(this.streamKey(type), group, "$");
  }

  async subscribe(
    type: string,
    options: SubscribeOptions,
    handler: DeliveryHandler,
  ): Promise<Subscription> {
    await this.connect();
    const stream = this.streamKey(type);
    // "$": a new group starts with messages published from now on.
    await this.createGroup(stream, options.group, "$");

    // Blocking reads need their own connection.
    const reader = this.client.duplicate();
    reader.on("error", (err: Error) =>
      logger.error({ err, stream, group: options.group }, "Redis reader error"),
    );
    await reader.connect();

    const sub = new RedisSubscription(
      reader,
      stream,
      options,
      this.consumer,
      handler,
      this.options,
      () => this.subscriptions.delete(sub),
    );
    this.subscriptions.add(sub);
    sub.start();
    return sub;
  }

  async deadLetter(letter: Omit<DeadLetter, "id">): Promise<void> {
    await this.connect();
    await this.client.xAdd(this.key("dlq"), "*", {
      letter: JSON.stringify(letter),
    });
  }

  async listDeadLetters(limit = 100): Promise<DeadLetter[]> {
    await this.connect();
    const entries = await this.client.xRange(this.key("dlq"), "-", "+", {
      COUNT: limit,
    });
    return entries.map((e: any) => ({
      ...JSON.parse(e.message.letter),
      id: e.id,
    }));
  }

  async retryDeadLetter(id: string): Promise<boolean> {
    await this.connect();
    const [entry] = await this.client.xRange(this.key("dlq"), id, id);
    if (!entry) return false;
    const letter = JSON.parse(entry.message.letter) as DeadLetter;
    await this.publish({ ...letter.envelope, meghtarget: letter.group });
    await this.client.xDel(this.key("dlq"), id);
    return true;
  }

  async discardDeadLetter(id: string): Promise<boolean> {
    await this.connect();
    return (await this.client.xDel(this.key("dlq"), id)) > 0;
  }

  async ping(): Promise<void> {
    await this.connect();
    await this.client.ping();
  }

  async close(): Promise<void> {
    if (this.delayTimer) clearInterval(this.delayTimer);
    await Promise.all([...this.subscriptions].map((s) => s.close()));
    if (this.client?.isOpen) await this.client.close();
    this.connected = undefined;
  }

  raw(): unknown {
    return this.client;
  }
}

class RedisSubscription implements Subscription {
  private running = true;
  private loop?: Promise<void>;
  private lastClaim = 0;

  constructor(
    private readonly reader: NodeRedisClient,
    private readonly stream: string,
    private readonly options: SubscribeOptions,
    private readonly consumer: string,
    private readonly handler: DeliveryHandler,
    private readonly transport: RedisTransportOptions,
    private readonly onClose: () => void,
  ) {}

  start() {
    this.loop = this.run();
  }

  private async run() {
    const count = Math.max(1, this.options.concurrency ?? 1);
    const claimAfter = this.transport.claimAfter ?? 60_000;

    while (this.running) {
      try {
        // Messages a crashed consumer left unacknowledged.
        if (Date.now() - this.lastClaim > claimAfter / 2) {
          this.lastClaim = Date.now();
          const claimed = await this.reader.xAutoClaim(
            this.stream,
            this.options.group,
            this.consumer,
            claimAfter,
            "0-0",
            { COUNT: count },
          );
          const messages = (claimed?.messages ?? []).filter(Boolean);
          if (messages.length > 0) {
            await this.handleBatch(messages);
            continue;
          }
        }

        const reply = await this.reader.xReadGroup(
          this.options.group,
          this.consumer,
          { key: this.stream, id: ">" },
          { COUNT: count, BLOCK: this.transport.blockFor ?? 5000 },
        );
        if (!reply) continue;
        for (const stream of reply) await this.handleBatch(stream.messages);
      } catch (err) {
        if (!this.running) break;
        logger.error(
          { err, stream: this.stream, group: this.options.group },
          "Reading messages failed",
        );
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  private async handleBatch(
    messages: Array<{ id: string; message: Record<string, string> }>,
  ) {
    await Promise.all(messages.map((m) => this.handleOne(m)));
  }

  private async handleOne(entry: {
    id: string;
    message: Record<string, string>;
  }) {
    let envelope: MessageEnvelope;
    try {
      envelope = decodeEnvelope(entry.message.m);
    } catch (err) {
      // Never redeliver what can't be parsed; it would fail forever.
      logger.error(
        { err, stream: this.stream, id: entry.id },
        "Dropping malformed message",
      );
      await this.reader.xAck(this.stream, this.options.group, entry.id);
      return;
    }
    if (envelope.meghtarget && envelope.meghtarget !== this.options.group) {
      await this.reader.xAck(this.stream, this.options.group, entry.id);
      return;
    }
    try {
      await this.handler(envelope);
      await this.reader.xAck(this.stream, this.options.group, entry.id);
    } catch {
      // Left pending: claimed and redelivered after `claimAfter`.
    }
  }

  async close(): Promise<void> {
    this.running = false;
    this.onClose();
    // Ends the blocking read; the loop exits on its next turn.
    try {
      this.reader.destroy();
    } catch {
      // already closed
    }
    await this.loop?.catch(() => undefined);
  }
}
