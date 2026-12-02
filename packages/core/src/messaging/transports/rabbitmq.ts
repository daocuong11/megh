import { connect } from "amqplib";
import type {
  Channel,
  ChannelModel,
  ConfirmChannel,
  ConsumeMessage,
  Message,
} from "amqplib";
import { randomUUID } from "node:crypto";
import { internalLogger } from "../../observability/internal-logger";
import { decodeEnvelope, encodeEnvelope } from "../envelope";
import { redactUrl } from "../redis-client";
import type {
  DeadLetter,
  DeliveryHandler,
  MessageEnvelope,
  PublishOptions,
  RabbitMqConnectionOptions,
  SubscribeOptions,
  Subscription,
  Transport,
  TransportCapabilities,
} from "../types";

const logger = internalLogger("messaging:rabbitmq");

export interface RabbitMqTransportOptions extends RabbitMqConnectionOptions {
  /** Encoded-size limit for one message. Set by the bus. */
  maxPayloadBytes?: number;
}

type ConsumerSpec = {
  type: string;
  options: SubscribeOptions;
  handler: DeliveryHandler;
  channel?: Channel;
  tag?: string;
  closed: boolean;
};

const DLQ = "megh.dlq";

/**
 * RabbitMQ transport.
 *
 * Events go to one durable topic exchange, routed by type. Each group gets a
 * durable queue bound to the types it handles, so every group receives each
 * message once and replicas in a group share it. Delays use a per-delay TTL
 * queue that dead-letters back into the exchange, so no broker plugin is
 * needed. Connections and consumers are restored after a reconnect.
 */
export class RabbitMqTransport implements Transport {
  readonly name = "rabbitmq";
  readonly capabilities: TransportCapabilities = {
    durable: true,
    distributed: true,
    delay: true,
    replay: false,
    ordering: "none",
  };

  private model?: any;
  private publisher?: ConfirmChannel;
  private readonly consumers = new Set<ConsumerSpec>();
  private readonly delayQueues = new Set<string>();
  private connected?: Promise<void>;
  private readonly exchange: string;

  constructor(private readonly options: RabbitMqTransportOptions) {
    if (!options?.url) {
      throw new Error(
        "[Megh Messaging] The rabbitmq transport needs a url, e.g. MEGH_MESSAGING_URL=amqp://localhost.",
      );
    }
    this.exchange = options.exchange ?? "megh.events";
  }

  private queueName(group: string, type: string) {
    return `megh.${group}.${type}`;
  }

  connect(): Promise<void> {
    this.connected ??= (async () => {
      const model = await connect(this.options.url, {
        heartbeat: this.options.heartbeat ?? 30,
        recovery: {
          initialDelay: 200,
          maxDelay: 5000,
          // Fail startup fast; once connected, keep retrying forever.
          initialMaxRetries: 5,
          maxRetries: Infinity,
          setup: (m: ChannelModel) => this.setup(m),
        },
      } as any);
      model.on("error", (err: Error) =>
        logger.error(
          { err, url: redactUrl(this.options.url) },
          "RabbitMQ connection error",
        ),
      );
      model.on("disconnect", (err: Error) =>
        logger.warn(
          { err: err?.message },
          "RabbitMQ disconnected; reconnecting",
        ),
      );
      this.model = model;
      logger.debug(
        { url: redactUrl(this.options.url) },
        "RabbitMQ transport connected",
      );
    })();
    return this.connected;
  }

  /** Runs after every (re)connect: topology, publisher, then consumers. */
  private async setup(model: ChannelModel): Promise<void> {
    this.publisher = await model.createConfirmChannel();
    await this.publisher.assertExchange(this.exchange, "topic", {
      durable: true,
    });
    await this.publisher.assertQueue(DLQ, { durable: true });
    this.delayQueues.clear();
    for (const spec of this.consumers) {
      if (!spec.closed) await this.attach(model, spec);
    }
  }

  async ensureGroup(type: string, group: string): Promise<void> {
    await this.connect();
    const publisher = this.requirePublisher();
    const queue = this.queueName(group, type);
    await publisher.assertQueue(queue, { durable: true });
    await publisher.bindQueue(queue, this.exchange, type);
  }

  private async attach(model: ChannelModel, spec: ConsumerSpec) {
    const channel = await model.createChannel();
    const queue = this.queueName(spec.options.group, spec.type);
    await channel.assertQueue(queue, { durable: true });
    await channel.bindQueue(queue, this.exchange, spec.type);
    await channel.prefetch(
      spec.options.concurrency ?? this.options.prefetch ?? 10,
    );

    const { consumerTag } = await channel.consume(
      queue,
      (msg: ConsumeMessage | null) => {
        if (!msg) return; // consumer cancelled by the broker
        void this.deliver(channel, spec, msg);
      },
    );
    spec.channel = channel;
    spec.tag = consumerTag;
  }

  private async deliver(
    channel: Channel,
    spec: ConsumerSpec,
    msg: ConsumeMessage,
  ) {
    let envelope: MessageEnvelope;
    try {
      envelope = decodeEnvelope(msg.content);
    } catch (err) {
      logger.error(
        { err, queue: this.queueName(spec.options.group, spec.type) },
        "Dropping malformed message",
      );
      channel.ack(msg);
      return;
    }
    if (envelope.meghtarget && envelope.meghtarget !== spec.options.group) {
      channel.ack(msg);
      return;
    }
    try {
      await spec.handler(envelope);
      channel.ack(msg);
    } catch {
      // The bus could not even dead-letter it: put it back.
      try {
        channel.nack(msg, false, true);
      } catch {
        // channel gone; the broker redelivers on reconnect
      }
    }
  }

  async publish(
    envelope: MessageEnvelope,
    options: PublishOptions = {},
  ): Promise<void> {
    await this.connect();
    const publisher = this.requirePublisher();
    const content = Buffer.from(
      encodeEnvelope(envelope, this.options.maxPayloadBytes),
    );
    const props = {
      persistent: true,
      contentType: "application/cloudevents+json",
      messageId: envelope.id,
      type: envelope.type,
      timestamp: Math.floor(Date.now() / 1000),
    };
    const delay = Math.round(options.delay ?? 0);

    if (delay > 0) {
      const queue = await this.delayQueue(envelope.type, delay);
      publisher.sendToQueue(queue, content, props);
      await publisher.waitForConfirms();
      return;
    }

    publisher.publish(this.exchange, envelope.type, content, props);
    await publisher.waitForConfirms();
  }

  /**
   * A queue nobody consumes: messages wait out its TTL, then dead-letter into
   * the exchange under `type`, reaching every group's queue. One per
   * (type, delay) pair; RabbitMQ deletes it after a minute of disuse.
   */
  private async delayQueue(type: string, ms: number): Promise<string> {
    const name = `megh.delay.${type}.${ms}`;
    if (!this.delayQueues.has(name)) {
      await this.requirePublisher().assertQueue(name, {
        durable: true,
        arguments: {
          "x-message-ttl": ms,
          "x-dead-letter-exchange": this.exchange,
          "x-dead-letter-routing-key": type,
          "x-expires": ms + 60_000,
        },
      });
      this.delayQueues.add(name);
    }
    return name;
  }

  async subscribe(
    type: string,
    options: SubscribeOptions,
    handler: DeliveryHandler,
  ): Promise<Subscription> {
    await this.connect();
    const spec: ConsumerSpec = { type, options, handler, closed: false };
    this.consumers.add(spec);
    await this.attach(this.model, spec);
    return {
      close: async () => {
        spec.closed = true;
        this.consumers.delete(spec);
        try {
          if (spec.tag) await spec.channel?.cancel(spec.tag);
          await spec.channel?.close();
        } catch {
          // already closed
        }
      },
    };
  }

  async deadLetter(letter: Omit<DeadLetter, "id">): Promise<void> {
    await this.connect();
    const publisher = this.requirePublisher();
    const id = randomUUID();
    publisher.sendToQueue(DLQ, Buffer.from(JSON.stringify({ ...letter, id })), {
      persistent: true,
      messageId: id,
      contentType: "application/json",
    });
    await publisher.waitForConfirms();
  }

  /**
   * Read dead letters without removing them: fetch, then put each back.
   * Fine for an operator's CLI; not meant for hot paths.
   */
  async listDeadLetters(limit = 100): Promise<DeadLetter[]> {
    return this.scanDeadLetters(limit, () => "keep");
  }

  async retryDeadLetter(id: string): Promise<boolean> {
    let found: DeadLetter | undefined;
    await this.scanDeadLetters(Infinity, (letter) => {
      if (letter.id !== id) return "keep";
      found = letter;
      return "remove";
    });
    if (!found) return false;
    // Straight to the failed group's queue: other groups already handled it.
    const publisher = this.requirePublisher();
    publisher.sendToQueue(
      this.queueName(found.group, found.envelope.type),
      Buffer.from(
        encodeEnvelope(
          { ...found.envelope, meghtarget: found.group },
          this.options.maxPayloadBytes,
        ),
      ),
      {
        persistent: true,
        messageId: found.envelope.id,
        type: found.envelope.type,
      },
    );
    await publisher.waitForConfirms();
    return true;
  }

  async discardDeadLetter(id: string): Promise<boolean> {
    let removed = false;
    await this.scanDeadLetters(Infinity, (letter) => {
      if (letter.id !== id) return "keep";
      removed = true;
      return "remove";
    });
    return removed;
  }

  private async scanDeadLetters(
    limit: number,
    decide: (letter: DeadLetter) => "keep" | "remove",
  ): Promise<DeadLetter[]> {
    await this.connect();
    const channel: Channel = await this.model.createChannel();
    const seen: DeadLetter[] = [];
    const held: Message[] = [];
    try {
      while (seen.length < limit) {
        const msg = await channel.get(DLQ, { noAck: false });
        if (!msg) break;
        const letter = JSON.parse(msg.content.toString("utf8")) as DeadLetter;
        if (decide(letter) === "remove") {
          channel.ack(msg);
          break;
        }
        seen.push(letter);
        held.push(msg);
      }
    } finally {
      // Unacked messages go back to the queue, in order, when the channel closes.
      for (const msg of held) channel.nack(msg, false, true);
      await channel.close().catch(() => undefined);
    }
    return seen;
  }

  async ping(): Promise<void> {
    await this.connect();
    this.requirePublisher();
  }

  private requirePublisher(): ConfirmChannel {
    if (!this.publisher) {
      throw new Error("[Megh Messaging] RabbitMQ is not connected.");
    }
    return this.publisher;
  }

  async close(): Promise<void> {
    for (const spec of [...this.consumers]) spec.closed = true;
    this.consumers.clear();
    await this.model?.close().catch(() => undefined);
    this.model = undefined;
    this.publisher = undefined;
    this.connected = undefined;
  }

  raw(): unknown {
    return this.model;
  }
}
